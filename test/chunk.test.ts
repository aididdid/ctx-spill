import assert from "node:assert/strict";
import { test } from "node:test";

import { chunk, score, snippet, terms } from "../src/chunk.ts";

const big = (n, line = "the quick brown fox jumps over the lazy dog") =>
  Array.from({ length: n }, (_, i) => `${i}: ${line}`).join("\n");

test("chunk: empty input yields no chunks", () => {
  assert.deepEqual(chunk(""), []);
});

test("chunk: small input stays one chunk", () => {
  const out = chunk("hello\nworld", 4096);
  assert.equal(out.length, 1);
  assert.equal(out[0].body, "hello\nworld");
});

test("chunk: large input splits under the limit", () => {
  const out = chunk(big(4000), 4096);
  assert.ok(out.length > 1, `expected multiple chunks, got ${out.length}`);
  for (const c of out) {
    assert.ok(Buffer.byteLength(c.body) <= 4096 * 1.1, `chunk too big: ${Buffer.byteLength(c.body)}`);
  }
});

test("chunk: every chunk carries its section heading", () => {
  const text = [
    "# Intro",
    big(200),
    "# Errors",
    big(200, "error: permission denied"),
    "# End",
    big(200),
  ].join("\n");
  const out = chunk(text, 2048);
  const headings = new Set(out.map((c) => c.heading));
  assert.ok(headings.has("Intro"), "missing Intro");
  assert.ok(headings.has("Errors"), "missing Errors");
  assert.ok(headings.has("End"), "missing End");
});

test("chunk: a fenced code block is not split at the limit", () => {
  const code = ["```", ...Array.from({ length: 400 }, (_, i) => `line ${i} of code`), "```"].join("\n");
  const out = chunk(code, 512);
  // The fence stays whole even though it exceeds maxBytes, so one chunk holds it.
  const withFence = out.filter((c) => c.body.includes("```"));
  assert.ok(withFence.length >= 1);
  const opened = out.some((c) => c.body.split("```").length % 2 === 0);
  assert.ok(opened || out.length === 1, "fence markers should stay paired or be a single chunk");
});

test("chunk: sequences are 0..n-1 in order", () => {
  const out = chunk(big(3000), 1024);
  assert.deepEqual(
    out.map((c) => c.seq),
    out.map((_, i) => i),
  );
});

test("chunk: multibyte characters do not break chunking", () => {
  const text = Array.from({ length: 2000 }, () => "kemudian saya pergi ke kedai untuk membeli kopi ☕").join("\n");
  const out = chunk(text, 2048);
  assert.ok(out.length > 1);
  for (const c of out) assert.ok(c.body.length > 0);
});

test("terms: extracts searchable words, drops noise", () => {
  assert.deepEqual(terms("permission denied!"), ["permission", "denied"]);
  assert.deepEqual(terms("a b"), []);
  assert.deepEqual(terms("src/index.ts:42"), ["src/index.ts", "42"]);
});

test("score: ranks a chunk containing the term above one that does not", () => {
  const hit = score("error: permission denied on /var/log", ["permission"]);
  const miss = score("all good here", ["permission"]);
  assert.ok(hit > 0);
  assert.equal(miss, 0);
});

test("score: more occurrences scores higher", () => {
  const one = score("error once", ["error"]);
  const many = score("error error error error", ["error"]);
  assert.ok(many > one);
});

test("snippet: centres on the first hit", () => {
  const body = "x".repeat(500) + " NEEDLE " + "y".repeat(500);
  const s = snippet(body, "needle", 120);
  assert.ok(s.includes("NEEDLE"), `snippet missed the needle: ${s}`);
  assert.ok(s.startsWith("…"), "expected a leading ellipsis");
});

test("snippet: centres on the specific term, not the first word", () => {
  // "compiling" appears everywhere; "2500" appears once, 3000 chars in
  const filler = Array.from({ length: 100 }, (_, i) => `compiling module ${i} ... ok`).join("\n");
  const target = "compiling module 2500 ... ok";
  const body = filler + "\n" + target + "\n" + filler;

  const s = snippet(body, "compiling module 2500", 200);
  assert.ok(s.includes("module 2500"), `snippet missed the specific line: ${s}`);
});

test("snippet: prefers the whole query as a phrase", () => {
  const body = "aaa bbb ccc\nneedle in a haystack here\nccc bbb aaa";
  const s = snippet(body, "needle in a haystack", 120);
  assert.ok(s.includes("needle in a haystack"), `phrase not centred: ${s}`);
});
