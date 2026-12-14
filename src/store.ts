/**
 * Local store: one directory per project, JSONL as the source of truth, SQLite
 * FTS5 as an optional index.
 *
 * JSONL first because it always works: no native module, no runtime SQLite, no
 * build step. FTS5 is a fast path that is used when the host runtime exposes
 * `node:sqlite` or `bun:sqlite`; otherwise search falls back to a scan, which is
 * plenty for the few hundred chunks a project accumulates.
 */
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { chunk, score, snippet, terms, type Chunk } from "./chunk.ts";

export interface SourceMeta {
  id: string;
  tool: string;
  session: string;
  created: string;
  bytes: number;
  lines: number;
  chunks: number;
  preview: string;
}

export interface Hit {
  id: string;
  tool: string;
  heading: string;
  seq: number;
  text: string;
  score: number;
}

const bytes = (s: string) => Buffer.byteLength(s, "utf8");

function shortId(): string {
  return createHash("sha256")
    .update(`${Date.now()}:${Math.random()}`)
    .digest("hex")
    .slice(0, 8);
}

type Db = {
  exec(sql: string): void;
  prepare(sql: string): { run(...a: any[]): unknown; all(...a: any[]): any[] };
};

/** Try the two runtimes OpenCode may be running under. Returns null if neither. */
async function openDb(file: string): Promise<Db | null> {
  for (const mod of ["node:sqlite", "bun:sqlite"]) {
    try {
      const m: any = await import(/* @vite-ignore */ mod);
      const db = m.DatabaseSync ? new m.DatabaseSync(file) : new m.Database(file);
      db.exec(`
        CREATE VIRTUAL TABLE IF NOT EXISTS chunks
        USING fts5(body, source UNINDEXED, tool UNINDEXED, heading UNINDEXED, seq UNINDEXED);
      `);
      return db as Db;
    } catch {
      continue;
    }
  }
  return null;
}

export class Store {
  readonly root: string;
  readonly #dir: string;
  readonly #chunkSize: number;
  #db: Db | null = null;
  #dbReady = false;

  constructor(root: string, projectDir: string, chunkSize: number) {
    this.root = root;
    this.#chunkSize = chunkSize;
    const key = createHash("sha256").update(projectDir).digest("hex").slice(0, 12);
    this.#dir = join(root, key);
    mkdirSync(this.#dir, { recursive: true });
  }

  get directory(): string {
    return this.#dir;
  }

  #file(name: string): string {
    return join(this.#dir, name);
  }

  async #index(): Promise<Db | null> {
    if (!this.#dbReady) {
      this.#dbReady = true;
      this.#db = await openDb(this.#file("index.db"));
    }
    return this.#db;
  }

  /** Index one tool result. Returns the source id and the chunks written. */
  async put(tool: string, session: string, text: string): Promise<{ id: string; chunks: number }> {
    const id = shortId();
    const parts: Chunk[] = chunk(text, this.#chunkSize);
    const meta: SourceMeta = {
      id,
      tool,
      session,
      created: new Date().toISOString(),
      bytes: bytes(text),
      lines: text.split("\n").length,
      chunks: parts.length,
      preview: text.slice(0, 200).replace(/\s+/g, " ").trim(),
    };

    // The directory can disappear between construction and a write (a purge from
    // another session, a cleanup script). Re-create it rather than lose the output.
    mkdirSync(this.#dir, { recursive: true });
    appendFileSync(this.#file("sources.jsonl"), JSON.stringify(meta) + "\n");
    const lines = parts.map((p) =>
      JSON.stringify({ id, tool, heading: p.heading, seq: p.seq, body: p.body }),
    );
    appendFileSync(this.#file("chunks.jsonl"), lines.join("\n") + "\n");

    const db = await this.#index();
    if (db) {
      const stmt = db.prepare(
        "INSERT INTO chunks(body, source, tool, heading, seq) VALUES (?, ?, ?, ?, ?)",
      );
      for (const p of parts) stmt.run(p.body, id, tool, p.heading, String(p.seq));
    }

    return { id, chunks: parts.length };
  }

  async search(query: string, limit: number, source?: string, full = false): Promise<Hit[]> {
    const db = await this.#index();
    if (db) {
      try {
        const q = terms(query)
          .map((t) => `"${t.replace(/"/g, "")}"`)
          .join(" OR ");
        if (q) {
          const rows = db
            .prepare(
              `SELECT source, tool, heading, seq, body, bm25(chunks) AS rank
               FROM chunks WHERE chunks MATCH ? ${source ? "AND source = ?" : ""}
               ORDER BY rank LIMIT ?`,
            )
            .all(...(source ? [q, source, limit] : [q, limit])) as any[];
          if (rows.length) {
            return rows.map((r) => ({
              id: r.source,
              tool: r.tool,
              heading: r.heading,
              seq: Number(r.seq),
              text: full ? r.body : snippet(r.body, query),
              score: -Number(r.rank),
            }));
          }
        }
      } catch {
        // fall through to the scan
      }
    }
    return this.#scan(query, limit, source, full);
  }

  #scan(query: string, limit: number, source?: string, full = false): Hit[] {
    const file = this.#file("chunks.jsonl");
    if (!existsSync(file)) return [];
    const qs = terms(query);
    const hits: Hit[] = [];
    for (const line of readFileSync(file, "utf8").split("\n")) {
      if (!line) continue;
      let row: any;
      try {
        row = JSON.parse(line);
      } catch {
        continue;
      }
      if (source && row.id !== source) continue;
      const s = score(row.body, qs);
      if (s <= 0) continue;
      hits.push({
        id: row.id,
        tool: row.tool,
        heading: row.heading,
        seq: row.seq,
        text: full ? row.body : snippet(row.body, query),
        score: s,
      });
    }
    return hits.sort((a, b) => b.score - a.score).slice(0, limit);
  }

  sources(): SourceMeta[] {
    const file = this.#file("sources.jsonl");
    if (!existsSync(file)) return [];
    return readFileSync(file, "utf8")
      .split("\n")
      .filter(Boolean)
      .flatMap((l) => {
        try {
          return [JSON.parse(l) as SourceMeta];
        } catch {
          return [];
        }
      });
  }

  /** Bytes kept out of context, across every indexed source. */
  stats(): { sources: number; bytes: number; chunks: number } {
    const all = this.sources();
    return {
      sources: all.length,
      bytes: all.reduce((n, s) => n + s.bytes, 0),
      chunks: all.reduce((n, s) => n + s.chunks, 0),
    };
  }

  async purge(source?: string): Promise<number> {
    const file = this.#file("chunks.jsonl");
    if (!source) {
      try {
        (this.#db as Db | null)?.exec("DELETE FROM chunks");
      } catch {
        // ignore: the directory is about to be removed
      }
      rmSync(this.#dir, { recursive: true, force: true });
      mkdirSync(this.#dir, { recursive: true });
      this.#db = null;
      this.#dbReady = false;
      return -1;
    }
    if (!existsSync(file)) return 0;

    // drop the metadata entry too, or stats and sources() keep reporting it
    const metaFile = this.#file("sources.jsonl");
    if (existsSync(metaFile)) {
      const kept = readFileSync(metaFile, "utf8")
        .split("\n")
        .filter(Boolean)
        .filter((line) => {
          try {
            return JSON.parse(line).id !== source;
          } catch {
            return false;
          }
        });
      writeFileSync(metaFile, kept.join("\n") + (kept.length ? "\n" : ""));
    }

    const keep: string[] = [];
    let removed = 0;
    for (const line of readFileSync(file, "utf8").split("\n")) {
      if (!line) continue;
      try {
        if (JSON.parse(line).id === source) {
          removed++;
          continue;
        }
      } catch {
        // keep unparseable lines out of the rewrite
        continue;
      }
      keep.push(line);
    }
    writeFileSync(file, keep.join("\n") + (keep.length ? "\n" : ""));

    // the FTS index is a second copy; purge has to reach it too
    const db = await this.#index();
    if (db) {
      try {
        db.prepare("DELETE FROM chunks WHERE source = ?").run(source);
      } catch {
        // a broken index is rebuilt by the next put(); never fail a purge on it
      }
    }
    return removed;
  }
}
