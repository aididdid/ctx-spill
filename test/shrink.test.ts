import assert from "node:assert/strict";
import { test } from "node:test";

import { resolve } from "../src/config.ts";
import { human, shrink } from "../src/shrink.ts";

const bytes = (s) => Buffer.byteLength(s, "utf8");

const buildLog = (n = 4000) =>
  Array.from({ length: n }, (_, i) => {
    if (i === 2100) return "ERROR: build failed — permission denied for /opt/app/dist";
    if (i === 2400) return "npm ERR! code EACCES";
    return `${String(i).padStart(5)}  compiling module ${i} ... ok`;
  }).join("\n");

test("human: formats byte counts", () => {
  assert.equal(human(512), "512 B");
  assert.equal(human(2048), "2.0 KB");
  assert.equal(human(5 * 1024 * 1024), "5.0 MB");
});

test("shrink: keeps head and tail, drops the middle", () => {
  const text = buildLog();
  const out = shrink(text, resolve().policyFor("bash"), "abc12345");

  assert.ok(out.total > 100_000, `expected a big input, got ${out.total}`);
  assert.ok(out.kept < out.total * 0.2, `kept ${out.kept} of ${out.total} — not enough reduction`);

  assert.ok(out.text.startsWith("    0  compiling module 0"), "head missing");
  assert.ok(out.text.trimEnd().endsWith("ok"), "tail missing");
  assert.ok(out.text.includes("[context-keeper]"), "notice missing");
  assert.ok(out.text.includes("abc12345"), "pointer missing");
  assert.ok(out.text.includes("ctx_search"), "retrieval hint missing");
});

test("shrink: rescues error lines from the omitted middle", () => {
  const text = buildLog();
  const out = shrink(text, resolve().policyFor("bash"), "abc12345");

  assert.ok(out.text.includes("permission denied"), "the actual failure was dropped");
  assert.ok(out.text.includes("EACCES"), "the second failure was dropped");
});

test("shrink: shell keeps more tail than head, so the failure survives", () => {
  const policy = resolve().policyFor("bash");
  assert.ok(policy.tail > policy.head, "shell policy should favour the tail");

  // a realistic build log: everything compiles, then the last lines fail
  const lines = Array.from({ length: 4000 }, (_, i) => `${String(i).padStart(5)}  compiling module ${i} ... ok`);
  lines.push("ERROR: build failed — permission denied for /opt/app/dist");
  lines.push("npm ERR! code EACCES");
  const out = shrink(lines.join("\n"), policy, "id");

  assert.ok(out.text.includes("permission denied"), "the final failure must survive verbatim");
  assert.ok(out.text.includes("EACCES"), "the last line must survive verbatim");
  assert.ok(
    out.text.trimEnd().endsWith("npm ERR! code EACCES"),
    "the tail should end on the real last line",
  );
});

test("shrink: read policy keeps more head, since a file starts at the top", () => {
  const policy = resolve().policyFor("read");
  assert.ok(policy.head > policy.tail, "read policy should favour the head");
});

test("shrink: nothing is lost when input is under budget", () => {
  const small = "just a small result";
  const out = shrink(small, resolve().policyFor("bash"), "id");
  assert.equal(out.text, small);
});

test("shrink: multibyte text is cut on a character boundary", () => {
  const text = "kopi ".repeat(5000) + "☕ selesai";
  const out = shrink(text, { threshold: 100, head: 200, tail: 100 }, "id");
  assert.ok(!out.text.includes("\uFFFD"), "replacement character appeared");
  assert.ok(out.text.includes("☕"), "emoji should survive in the tail");
});

test("shrink: notice reports real numbers", () => {
  const text = buildLog(1000);
  const out = shrink(text, resolve().policyFor("bash"), "id");
  const lines = text.split("\n").length;
  assert.ok(out.text.includes(lines.toLocaleString()), `notice should mention ${lines} lines`);
});

test("resolve: our own tools are ignored to avoid recursion", () => {
  const cfg = resolve();
  for (const name of ["ctx_search", "ctx_stats", "ctx_purge"]) {
    assert.ok(cfg.ignore.has(name), `${name} should be ignored`);
  }
});

test("resolve: per-tool options override defaults", () => {
  const cfg = resolve({ tools: { bash: { tail: 1 } } });
  assert.equal(cfg.policyFor("bash").tail, 1);
  assert.equal(cfg.policyFor("webfetch").tail, 1500);
});

test("resolve: enabled can be turned off", () => {
  assert.equal(resolve({ enabled: false }).enabled, false);
});
