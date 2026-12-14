#!/usr/bin/env node
/**
 * Bench: how much does context-keeper actually keep out?
 *
 * Runs realistic tool outputs through the same shrink path the hook uses, and
 * prints raw vs kept per case. No network, no fixtures to download.
 *
 *   node bench/run.mjs
 */
import { resolve } from "../src/config.ts";
import { shrink } from "../src/shrink.ts";

const bytes = (s) => Buffer.byteLength(s, "utf8");
const kb = (n) => `${(n / 1024).toFixed(1)} KB`;

// ------------------------------------------------------------------ fixtures
const flutterBuild = () => {
  const lines = [];
  for (let i = 0; i < 2600; i++) lines.push(`[${(i * 7) % 60}s] Building flutter_app_${i % 40}... done`);
  lines.push("FAILURE: Build failed with an exception.");
  lines.push("* What went wrong:");
  lines.push("Execution failed for task ':app:compileFlutterBuildRelease'.");
  lines.push("> A failure occurred while executing FlutterTask");
  lines.push("   > Gradle build failed to produce an .apk file.");
  return lines.join("\n");
};

const npmInstall = () => {
  const lines = [];
  for (let i = 0; i < 1800; i++) lines.push(`npm http fetch GET 200 https://registry.npmjs.org/pkg-${i} 24ms (cache miss)`);
  lines.push("npm ERR! code ERESOLVE");
  lines.push("npm ERR! ERESOLVE unable to resolve dependency tree");
  lines.push("npm ERR! peer dep missing: typescript@>=4.0.0");
  return lines.join("\n");
};

const sourceFile = () => {
  const lines = ["import { Database } from './db.ts';", ""];
  for (let i = 0; i < 30; i++) {
    lines.push(`export class Service${i} {`);
    for (let j = 0; j < 40; j++) lines.push(`  method${j}(input: Input${i}): Output${j} { return this.db.run(${j}); }`);
    lines.push("}");
    lines.push("");
  }
  return lines.join("\n");
};

const docsPage = () => {
  const lines = ["# Plugin API", "", "Plugins add tools, hooks and commands.", ""];
  for (let i = 0; i < 900; i++) lines.push(`Paragraph ${i}: the plugin lifecycle runs setup, then transforms, then hooks.`);
  lines.push("## Reference", "interface ToolHooks { 'execute.before': Before; 'execute.after': After }");
  return lines.join("\n");
};

const grepResults = () => {
  const lines = [];
  for (let i = 0; i < 1500; i++) lines.push(`src/module${i % 90}.ts:${i % 400}:  const value${i} = compute(${i});`);
  return lines.join("\n");
};

const CASES = [
  ["flutter build --release", "bash", flutterBuild()],
  ["npm install", "bash", npmInstall()],
  ["read src/services.ts", "read", sourceFile()],
  ["webfetch docs/plugins", "webfetch", docsPage()],
  ["grep -rn 'compute('", "grep", grepResults()],
];

// --------------------------------------------------------------------- run
const cfg = resolve();

console.log("context-keeper bench");
console.log("────────────────────────────────────────────────────────────────────────────");
console.log(
  "case".padEnd(30) + "tool".padEnd(10) + "raw".padStart(10) + "kept".padStart(10) + "saved".padStart(9),
);
console.log("────────────────────────────────────────────────────────────────────────────");

let rawTotal = 0;
let keptTotal = 0;

for (const [label, tool, text] of CASES) {
  const policy = cfg.policyFor(tool);
  const out = shrink(text, policy, "abcd1234");
  rawTotal += out.total;
  keptTotal += out.kept;
  const saved = ((1 - out.kept / out.total) * 100).toFixed(1) + "%";
  console.log(
    label.padEnd(30) + tool.padEnd(10) + kb(out.total).padStart(10) + kb(out.kept).padStart(10) + saved.padStart(9),
  );
}

console.log("────────────────────────────────────────────────────────────────────────────");
const pct = ((1 - keptTotal / rawTotal) * 100).toFixed(1);
console.log(
  "total".padEnd(40) + kb(rawTotal).padStart(10) + kb(keptTotal).padStart(10) + (pct + "%").padStart(9),
);
console.log(`\n${pct}% of tool output stayed out of the context window.`);
console.log("Each kept copy still points at the full indexed text.");
