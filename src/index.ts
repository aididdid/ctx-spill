/**
 * context-keeper — keeps large tool output out of the agent's context window.
 *
 * How it works, in one paragraph: OpenCode calls a tool, the result arrives, and
 * the `execute.after` hook fires with a mutable result. If the text is over the
 * per-tool threshold, we index the whole thing locally (JSONL, plus SQLite FTS5
 * when the runtime has it) and replace the result with a head, a rescued slice of
 * the interesting middle, a tail, and a pointer. The agent then calls ctx_search
 * to pull back only the part it needs.
 *
 * Unlike a deny-and-rewrite approach, this never blocks a tool call: the call runs
 * normally, we just change what reaches the model afterwards.
 */
import { Plugin } from "@opencode/plugin";

import { resolve, type Options } from "./config.ts";
import { human, shrink } from "./shrink.ts";
import { recover } from "./spill.ts";
import { Store } from "./store.ts";

type TextPart = { type: "text"; text: string };
type AnyPart = TextPart | { type: string; [k: string]: unknown };

export default Plugin.define({
  id: "context-keeper",

  async setup(ctx) {
    const cfg = resolve((ctx.options ?? {}) as Options);
    if (!cfg.enabled) return;

    const store = new Store(cfg.directory, ctx.location.directory, cfg.chunkSize);
    const log = cfg.debug ? (...a: unknown[]) => console.error("[context-keeper]", ...a) : () => {};

    // ---------------------------------------------------------------- hook
    // Shrink completed tool results before they reach the model.
    const hook = await ctx.tool.hook("execute.after", async (event) => {
      if (event.status !== "completed") return;
      if (cfg.ignore.has(event.tool)) return;

      const policy = cfg.policyFor(event.tool);
      const result = event.result as { content?: string | readonly AnyPart[] };
      if (result?.content === undefined) return;

      const shrinkOne = async (text: string): Promise<string | null> => {
        // If the host truncated this result, index the full file it spilled
        // instead. Searching the truncated copy adds nothing the model lacks.
        const spill = recover(text);
        const subject = spill ? spill.text : text;

        if (!spill && Buffer.byteLength(text, "utf8") < policy.threshold) return null;

        const { id, chunks } = await store.put(event.tool, String(event.sessionID), subject);
        const out = shrink(subject, policy, id);
        log(
          `${event.tool}: ${spill ? "full spill " : ""}${human(out.total)} -> ${human(out.kept)} ` +
            `as ${id} (${chunks} chunks)`,
        );
        return out.text;
      };

      if (typeof result.content === "string") {
        const next = await shrinkOne(result.content);
        if (next !== null) (event.result as { content: string }).content = next;
        return;
      }

      // Array of parts: only text parts are ours to touch.
      const parts = result.content as readonly AnyPart[];
      const rebuilt: AnyPart[] = [];
      let changed = false;
      for (const part of parts) {
        if (part.type !== "text") {
          rebuilt.push(part);
          continue;
        }
        const next = await shrinkOne((part as TextPart).text);
        if (next === null) {
          rebuilt.push(part);
        } else {
          rebuilt.push({ ...part, text: next });
          changed = true;
        }
      }
      if (changed) (event.result as { content: AnyPart[] }).content = rebuilt;
    });

    // --------------------------------------------------------------- tools
    const registration = await ctx.tool.transform((editor) => {
      editor.namespace({
        name: "ctx",
        description: "Search and inspect the local index of large tool output.",
      });

      editor.add({
        name: "search",
        description:
          "Search the full text of large tool outputs that context-keeper kept out of the context window. " +
          "Use this instead of re-running an expensive command or re-reading a big file. " +
          "Pass `source` to search inside one indexed result.",
        input: {
          type: "object",
          properties: {
            query: { type: "string", description: "Words to look for. Plain text, not a query language." },
            source: { type: "string", description: "Optional source id from an omitted-output notice." },
            limit: { type: "number", description: "How many chunks to return (default 5)." },
            full: {
              type: "boolean",
              description: "Return whole chunks instead of a short snippet, when you need exact text.",
            },
          },
          required: ["query"],
          additionalProperties: false,
        },
        options: { namespace: "ctx", codemode: true },
        execute: async (input: unknown) => {
          const { query, source, limit, full } = input as {
            query: string;
            source?: string;
            limit?: number;
            full?: boolean;
          };
          const hits = await store.search(query, limit ?? cfg.searchLimit, source, full === true);
          if (!hits.length) {
            const known = store.sources();
            return {
              content:
                `No matches for "${query}".` +
                (known.length
                  ? `\nIndexed sources: ${known.map((s) => s.id).join(", ")}`
                  : "\nNothing has been indexed yet."),
            };
          }
          const body = hits
            .map((h) => {
              const where = h.heading ? ` · ${h.heading}` : "";
              return `── ${h.id} · ${h.tool}${where} · chunk ${h.seq}\n${h.text}`;
            })
            .join("\n\n");
          return { content: body, metadata: { hits: hits.length } };
        },
      });

      editor.add({
        name: "stats",
        description: "Show how much tool output context-keeper has kept out of the context window.",
        input: { type: "object", properties: {}, additionalProperties: false },
        options: { namespace: "ctx", codemode: true },
        execute: async () => {
          const s = store.stats();
          if (!s.sources) {
            return { content: `context-keeper: nothing indexed yet.\nIndex: ${store.directory}` };
          }
          const rows = store
            .sources()
            .slice(-10)
            .map((m) => `  ${m.id}  ${m.tool.padEnd(10)} ${human(m.bytes).padStart(9)}  ${m.chunks} chunks  ${m.preview.slice(0, 60)}`)
            .join("\n");
          return {
            content:
              `context-keeper\n` +
              `  sources   ${s.sources}\n` +
              `  bytes     ${human(s.bytes)} kept out of context\n` +
              `  chunks    ${s.chunks}\n` +
              `  index     ${store.directory}\n\n` +
              `recent:\n${rows}`,
          };
        },
      });

      editor.add({
        name: "purge",
        description: "Delete indexed output. Pass `source` for one entry, or omit it to clear this project.",
        input: {
          type: "object",
          properties: {
            source: { type: "string", description: "Source id to delete. Omit to clear everything." },
          },
          additionalProperties: false,
        },
        options: { namespace: "ctx", codemode: true },
        execute: async (input: unknown) => {
          const { source } = (input ?? {}) as { source?: string };
          const removed = await store.purge(source);
          return {
            content: source
              ? `Deleted ${removed} chunk(s) for ${source}.`
              : `Cleared the index at ${store.directory}.`,
          };
        },
      });
    });

    return async () => {
      await hook.dispose();
      await registration.dispose();
    };
  },
});
