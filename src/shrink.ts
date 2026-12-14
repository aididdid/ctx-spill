/**
 * Turning a large result into the small one the agent actually needs.
 *
 * This is the part a generic plugin cannot do well: what matters differs per
 * tool. A build log's failure is at the bottom. A file's shape is at the top.
 * Getting that wrong is why truncated output gets re-fetched, which costs more
 * than not truncating at all.
 */
import type { ToolPolicy } from "./config.ts";

const bytes = (s: string) => Buffer.byteLength(s, "utf8");

export function human(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** Cut to a byte budget without splitting a multi-byte character. */
function sliceBytes(text: string, budget: number, fromEnd = false): string {
  if (budget <= 0) return "";
  if (bytes(text) <= budget) return text;

  if (!fromEnd) {
    let lo = 0;
    let hi = text.length;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (bytes(text.slice(0, mid)) <= budget) lo = mid;
      else hi = mid - 1;
    }
    return text.slice(0, lo);
  }

  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (bytes(text.slice(text.length - mid)) <= budget) lo = mid;
    else hi = mid - 1;
  }
  return text.slice(text.length - lo);
}

export interface Shrink {
  text: string;
  kept: number;
  total: number;
}

/**
 * Build the replacement text: head, rescued lines from the middle, tail, and a
 * pointer that tells the agent exactly how to get the rest.
 */
export function shrink(text: string, policy: ToolPolicy, pointer: string): Shrink {
  const total = bytes(text);
  const lines = text.split("\n");

  // Nothing to gain: head + tail already cover the whole thing.
  if (total <= policy.head + policy.tail) return { text, kept: total, total };

  const head = sliceBytes(text, policy.head);
  const tail = policy.tail > 0 ? sliceBytes(text, policy.tail, true) : "";

  // Rescue interesting lines that would otherwise be lost in the middle.
  let rescued = "";
  if (policy.rescue && policy.rescuePattern) {
    const headLines = head.split("\n").length;
    const tailLines = tail.split("\n").length;
    const middle = lines.slice(headLines, Math.max(headLines, lines.length - tailLines));
    const picked: string[] = [];
    for (const line of middle) {
      if (picked.length >= policy.rescue) break;
      if (policy.rescuePattern.test(line) && line.trim().length > 3) {
        picked.push(line.length > 300 ? line.slice(0, 300) + "…" : line);
      }
    }
    if (picked.length) {
      rescued = `\n… ${picked.length} relevant line(s) rescued from the omitted middle:\n${picked.join("\n")}\n`;
    }
  }

  const omittedBytes = total - bytes(head) - bytes(tail);
  const omittedLines = Math.max(0, lines.length - head.split("\n").length - tail.split("\n").length);

  const notice =
    `\n\n… [context-keeper] ${omittedLines.toLocaleString()} line(s) / ${human(omittedBytes)} omitted ` +
    `from ${human(total)} (${lines.length.toLocaleString()} lines).\n` +
    `${rescued}` +
    `Full output is indexed as ${pointer} — retrieve only what you need:\n` +
    `  ctx_search({ query: "the thing you are looking for" })\n` +
    `  ctx_search({ source: "${pointer}", query: "..." })\n\n`;

  const out = head + notice + tail;
  return { text: out, kept: bytes(out), total };
}
