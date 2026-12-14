/**
 * Markdown- and code-aware chunking.
 *
 * The goal is that a chunk is a *readable unit*: a section, a stack trace, a
 * function. Splitting mid-token produces snippets that look like noise when
 * they come back from search, which is how these tools end up ignored.
 */

export interface Chunk {
  seq: number;
  heading: string;
  body: string;
}

const FENCE = /^\s{0,3}(```|~~~)/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/;

const bytes = (s: string) => Buffer.byteLength(s, "utf8");

export function chunk(text: string, maxBytes = 4096): Chunk[] {
  if (!text) return [];

  const lines = text.split("\n");
  const chunks: Chunk[] = [];
  let buf: string[] = [];
  let bufBytes = 0;
  let heading = "";
  let fence: string | null = null;

  const flush = () => {
    if (!buf.length) return;
    const body = buf.join("\n").replace(/^\n+|\n+$/g, "");
    if (body) chunks.push({ seq: chunks.length, heading, body });
    buf = [];
    bufBytes = 0;
  };

  for (const line of lines) {
    const fenceMatch = FENCE.exec(line);
    if (fenceMatch) {
      if (fence === null) fence = fenceMatch[1];
      else if (line.trimStart().startsWith(fence)) fence = null;
    } else if (fence === null) {
      const h = HEADING.exec(line);
      if (h) {
        // a new section is a natural boundary, but only once we have content
        if (bufBytes > maxBytes / 2) flush();
        heading = h[2].slice(0, 120);
      }
    }

    buf.push(line);
    bufBytes += bytes(line) + 1;

    // Overshoot inside a fence is allowed up to 2x so a code block stays whole.
    const limit = fence === null ? maxBytes : maxBytes * 2;
    if (bufBytes >= limit && fence === null) flush();
  }
  flush();

  return chunks;
}

/** Score a chunk for a query. Used only when SQLite FTS5 is unavailable. */
export function score(body: string, terms: string[]): number {
  if (!terms.length) return 0;
  const lower = body.toLowerCase();
  let total = 0;
  for (const term of terms) {
    let at = lower.indexOf(term);
    let hits = 0;
    while (at !== -1 && hits < 20) {
      hits++;
      at = lower.indexOf(term, at + term.length);
    }
    if (hits) total += 1 + Math.log(hits);
  }
  return total;
}

export function terms(query: string): string[] {
  return (query.toLowerCase().match(/[\p{L}\p{N}_\-./]{2,}/gu) ?? []).slice(0, 12);
}

function countOccurrences(haystack: string, needle: string, cap = 500): number {
  let n = 0;
  let at = haystack.indexOf(needle);
  while (at !== -1 && n < cap) {
    n++;
    at = haystack.indexOf(needle, at + needle.length);
  }
  return n;
}

/**
 * A snippet centred on the most *specific* match, not the first one.
 *
 * "compiling module 2500" contains three terms. "compiling" appears thousands of
 * times, "2500" once. Centring on the first term returns the top of the chunk and
 * misses the line that was asked for, which is how a search tool becomes useless.
 */
export function snippet(body: string, query: string, width = 300): string {
  const lower = body.toLowerCase();

  // 1. the whole query as a phrase is the strongest signal
  const phrase = query.trim().toLowerCase();
  let at = phrase.length > 2 ? lower.indexOf(phrase) : -1;

  // 2. otherwise the rarest term — the one that actually discriminates
  if (at === -1) {
    let rarest: { at: number; count: number } | null = null;
    for (const t of terms(query)) {
      const i = lower.indexOf(t);
      if (i === -1) continue;
      const c = countOccurrences(lower, t);
      if (!rarest || c < rarest.count) rarest = { at: i, count: c };
    }
    if (rarest) at = rarest.at;
  }

  if (at === -1) return body.slice(0, width).trim();

  const start = Math.max(0, at - Math.floor(width / 3));
  const end = Math.min(body.length, start + width);
  const cut = body.slice(start, end).trim();
  return (start > 0 ? "…" : "") + cut + (end < body.length ? "…" : "");
}
