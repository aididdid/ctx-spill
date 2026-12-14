import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { recover } from "../src/spill.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "ctx-spill-"));

test("recover: returns null when there is no spill notice", () => {
  assert.equal(recover("just some output, nothing truncated"), null);
});

test("recover: reads the full file named in the notice", () => {
  const dir = tmp();
  try {
    const file = join(dir, "tool_abc");
    const full = Array.from({ length: 2000 }, (_, i) => `line ${i}`).join("\n");
    writeFileSync(file, full);

    const truncated =
      "line 0\nline 1\n[showing lines 1-2 of 2000; full output saved to " + file + "]";
    const spill = recover(truncated);

    assert.ok(spill, "expected a spill");
    assert.equal(spill.path, file);
    assert.ok(spill.bytes > 10_000, `bytes: ${spill.bytes}`);
    assert.ok(spill.text.includes("line 1999"), "full text should include the last line");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("recover: ignores a notice pointing at a missing file", () => {
  const truncated = "partial\n[full output saved to /nope/does/not/exist]";
  assert.equal(recover(truncated), null);
});

test("recover: ignores a spill no larger than the text already held", () => {
  const dir = tmp();
  try {
    const file = join(dir, "tiny");
    writeFileSync(file, "x");
    const truncated = "a much longer visible body than the file\n[full output saved to " + file + "]";
    assert.equal(recover(truncated), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
