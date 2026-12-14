# ctx-spill

Keeps large tool output out of a coding agent's context window. The full output
is indexed on your machine; the agent gets a head, the interesting middle, a tail
and a pointer, then searches for the rest.

The name is the idea: when a host truncates a result it usually *spills* the
complete output to a file and leaves a pointer in the text. Most truncation tools
only ever see the truncated copy — which is the same information the model
already has. This one follows the pointer and indexes the whole thing, so search
covers the output, not the summary of it.

Built for [OpenCode](https://opencode.ai) as a V2 plugin. No dependencies, no
telemetry, no network.

---

## The problem

A coding agent reads a file, runs a build, fetches a page. The whole result lands
in the context window. A single `flutter build` log or a 900-line documentation
page can consume more context than the task itself, and when the window fills,
the host compacts — and the details you needed are gone.

## What this does

```
tool runs → result arrives → over threshold?
  yes → index it locally, replace with head + rescued lines + tail + pointer
  no  → leave it alone
```

The agent then calls `ctx_search` to pull back only the part it needs:

```
… [ctx-spill] 3,812 line(s) / 168.4 KB omitted from 171.2 KB (4,001 lines).
… 2 relevant line(s) rescued from the omitted middle:
ERROR: build failed — permission denied for /opt/app/dist
npm ERR! code EACCES
Full output is indexed as 7f3a91c2 — retrieve only what you need:
  ctx_search({ query: "the thing you are looking for" })
  ctx_search({ source: "7f3a91c2", query: "..." })
```

The tool call still runs. Nothing is blocked or rewritten before execution —
the hook only changes what reaches the model afterwards.

---

## Why per-tool policy matters

Truncation is not one problem. A build log's failure is at the **bottom**. A
file's shape is at the **top**. A fetched page's answer is usually near the
**top**. Cutting everything the same way is why truncated output gets re-fetched,
which costs more context than not truncating at all.

| Tool | Keeps | Rescues | Why |
|---|---|---|---|
| `bash` / `shell` | head 1.2 KB, **tail 6 KB** | error lines | failures print last |
| `read` | **head 6 KB**, tail 2 KB | declarations | a file starts at the top |
| `webfetch` | head 5 KB, tail 1.5 KB | — | the answer is near the top |
| `grep` / `glob` | head 3 KB, tail 0.8 KB | — | results are a list |
| everything else | head 4 KB, tail 2 KB | error lines | safe default |

All of it is configurable per tool.

---

## Install

Local, for one project:

```bash
git clone https://github.com/aididdid/ctx-spill.git ~/ctx-spill
```

Then in the project's `opencode.json`:

```jsonc
{
  "plugins": ["~/ctx-spill"]
}
```

Or drop it into `.opencode/plugins/ctx-spill/` and it loads automatically.

Restart OpenCode. Verify with `ctx_stats`:

```
ctx_stats()
```

---

## Tools

| Tool | Does |
|---|---|
| `ctx_search` | Search indexed output. `{ query, source?, limit? }` |
| `ctx_stats` | How much has been kept out of context, and the recent sources |
| `ctx_purge` | Delete one source, or clear the project |

## Configuration

```jsonc
{
  "plugins": [
    {
      "package": "~/ctx-spill",
      "options": {
        "threshold": 8192,
        "tools": {
          "bash": { "tail": 12000, "rescue": 80 },
          "read": { "threshold": 32768 }
        },
        "ignore": ["webfetch"],
        "directory": "~/.ctx-spill",
        "debug": true
      }
    }
  ]
}
```

| Option | Default | Meaning |
|---|---|---|
| `enabled` | `true` | Master switch |
| `threshold` | `16384` | Bytes before output is indexed |
| `head` / `tail` | `4096` / `2048` | Bytes kept from each end |
| `tools` | — | Per-tool overrides |
| `ignore` | `[]` | Tool names to leave alone |
| `directory` | `~/.ctx-spill` | Where the index lives |
| `chunkSize` | `4096` | Max bytes per indexed chunk |
| `searchLimit` | `5` | Default results from `ctx_search` |
| `debug` | `false` | Log decisions to stderr |

---

## Storage

One directory per project, keyed by a hash of the project path:

```
~/.ctx-spill/<hash>/
  sources.jsonl     one line per indexed result (tool, bytes, lines, preview)
  chunks.jsonl      the searchable text, one chunk per line
  index.db          SQLite FTS5, when the runtime provides it
```

JSONL is the source of truth, so this works with no native module and no build
step. SQLite FTS5 (BM25 ranking) is used when `node:sqlite` or `bun:sqlite` is
available, and search falls back to a scored scan when it is not — plenty for the
few hundred chunks a project accumulates.

`ctx_purge()` with no argument deletes the whole directory.

---

## Tests

```bash
node --test test/
```

31 tests over chunking, shrink policy, and the store: fence-aware splitting,
multibyte boundaries, error-line rescue, source scoping, project isolation,
purge across both the JSONL and the FTS index, and a malformed-line guard.

Three bugs the tests caught during the first build, kept as regression tests:

1. `purge` deleted chunks but left the metadata line, so `ctx_stats` still counted it.
2. `purge` never touched the FTS table, so a purged chunk stayed searchable.
3. The error-line pattern missed `npm ERR!` and OS codes like `EACCES`, so the
   actual build failure was dropped from a log that otherwise looked healthy.

---

## Limits

- Chunking is text-based; a JSON blob can split mid-value.
- Search is keyword-based, not semantic. It finds words, not meanings.
- If a `read` result is truncated and the agent then edits using byte offsets,
  the offsets refer to the indexed copy, not the file. Read with a line range
  when editing.
- Not a security sandbox. Nothing is executed.

## License

MIT
