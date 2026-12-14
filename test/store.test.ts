import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { Store } from "../src/store.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "ctx-keeper-"));

const sample = (n = 3000, needle = "unique-token-here") =>
  Array.from({ length: n }, (_, i) =>
    i === Math.floor(n / 2) ? `${needle} at line ${i}` : `line ${i} filler text`,
  ).join("\n");

test("store: put indexes a result and returns an id", async () => {
  const root = tmp();
  try {
    const store = new Store(root, "/project/a", 2048);
    const { id, chunks } = await store.put("bash", "sess-1", sample());
    assert.match(id, /^[0-9a-f]{8}$/);
    assert.ok(chunks > 1, "expected multiple chunks");
    assert.equal(store.sources().length, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("store: search finds a token buried in the middle", async () => {
  const root = tmp();
  try {
    const store = new Store(root, "/project/a", 2048);
    const { id } = await store.put("bash", "sess-1", sample());
    const hits = await store.search("unique-token-here", 5);
    assert.ok(hits.length > 0, "no hits");
    assert.equal(hits[0].id, id);
    assert.ok(hits[0].text.includes("unique-token-here"), `snippet: ${hits[0].text}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("store: search scoped to a source ignores other sources", async () => {
  const root = tmp();
  try {
    const store = new Store(root, "/project/a", 2048);
    const a = await store.put("bash", "s", sample(500, "alpha-token"));
    const b = await store.put("read", "s", sample(500, "beta-token"));

    const scoped = await store.search("token", 10, a.id);
    assert.ok(scoped.length > 0);
    assert.ok(
      scoped.every((h) => h.id === a.id),
      `expected only ${a.id}, got ${scoped.map((h) => h.id).join(",")}`,
    );
    assert.ok(b.id !== a.id);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("store: search returns nothing for an absent term", async () => {
  const root = tmp();
  try {
    const store = new Store(root, "/project/a", 2048);
    await store.put("bash", "s", sample(200));
    assert.deepEqual(await store.search("zzzz-not-present", 5), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("store: projects are isolated from each other", async () => {
  const root = tmp();
  try {
    const a = new Store(root, "/project/a", 2048);
    const b = new Store(root, "/project/b", 2048);
    assert.notEqual(a.directory, b.directory);

    await a.put("bash", "s", sample(100, "only-in-a"));
    assert.equal(a.sources().length, 1);
    assert.equal(b.sources().length, 0, "project b should be empty");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("store: stats totals bytes and chunks", async () => {
  const root = tmp();
  try {
    const store = new Store(root, "/project/a", 2048);
    await store.put("bash", "s", sample(1000));
    await store.put("read", "s", sample(500));
    const s = store.stats();
    assert.equal(s.sources, 2);
    assert.ok(s.bytes > 10_000, `bytes: ${s.bytes}`);
    assert.ok(s.chunks >= 2, `chunks: ${s.chunks}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("store: purge removes one source and leaves the rest", async () => {
  const root = tmp();
  try {
    const store = new Store(root, "/project/a", 2048);
    const a = await store.put("bash", "s", sample(300, "keep-me"));
    await store.put("read", "s", sample(300, "delete-me"));

    const removed = await store.purge(a.id);
    assert.ok(removed > 0);
    assert.equal(store.sources().length, 1, "sources.jsonl should keep one entry");

    const hits = await store.search("keep-me", 5);
    assert.deepEqual(hits, [], "purged chunks should not be searchable");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("store: purge with no argument clears the project", async () => {
  const root = tmp();
  try {
    const store = new Store(root, "/project/a", 2048);
    await store.put("bash", "s", sample(300));
    await store.purge();
    assert.equal(store.stats().sources, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("store: survives a malformed line in the index", async () => {
  const root = tmp();
  try {
    const store = new Store(root, "/project/a", 2048);
    await store.put("bash", "s", sample(300, "survivor-token"));
    const { appendFileSync } = await import("node:fs");
    appendFileSync(join(store.directory, "chunks.jsonl"), "{not json\n");
    const hits = await store.search("survivor-token", 5);
    assert.ok(hits.length > 0, "one bad line should not break search");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("store: recreates its directory if it was removed after construction", async () => {
  const root = tmp();
  try {
    const store = new Store(root, "/project/a", 2048);
    // simulate a purge or cleanup racing the store
    rmSync(store.directory, { recursive: true, force: true });

    const { id } = await store.put("bash", "s", sample(400, "after-removal"));
    assert.match(id, /^[0-9a-f]{8}$/);

    const hits = await store.search("after-removal", 5);
    assert.ok(hits.length > 0, "a write after removal should still be searchable");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
