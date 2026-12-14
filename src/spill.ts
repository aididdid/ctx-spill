/**
 * Recovering the full output.
 *
 * OpenCode caps what reaches the model, but it also spills the complete output to
 * a file and leaves a pointer in the truncated text:
 *
 *   [showing lines 1-799 of 923 (last line cut); full output saved to /home/…/tool-output/tool_abc]
 *
 * That file is the thing worth indexing. Without this step the plugin only ever
 * sees what the host already cut down, which is the same information the model
 * already has — search over it adds little.
 */
import { readFileSync, statSync } from "node:fs";

/** Matches the host's spill notice. Wording may drift, so the path is what we key on. */
const SPILL = /full output saved to\s+(\S+?)[\]\s]*$/im;

/** Hard ceiling so a pathological file cannot eat memory. */
const MAX_SPILL_BYTES = 32 * 1024 * 1024;

export interface Spill {
  path: string;
  text: string;
  bytes: number;
}

/** Find and read the full output behind a truncated result, if there is one. */
export function recover(text: string): Spill | null {
  const m = SPILL.exec(text);
  if (!m) return null;

  const path = m[1].replace(/[.,;:)\]]+$/, "");
  try {
    const stat = statSync(path);
    if (!stat.isFile() || stat.size > MAX_SPILL_BYTES) return null;
    const full = readFileSync(path, "utf8");
    // A spill smaller than what we already hold is not worth the read.
    if (Buffer.byteLength(full, "utf8") <= Buffer.byteLength(text, "utf8")) return null;
    return { path, text: full, bytes: Buffer.byteLength(full, "utf8") };
  } catch {
    return null;
  }
}
