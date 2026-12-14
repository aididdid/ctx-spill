/**
 * Configuration for context-keeper.
 *
 * Everything is optional. The defaults are tuned for OpenCode's own behaviour:
 * the host already caps tool output at 16,384 B, so anything under that is
 * cheap enough to leave alone.
 */

export type RetentionMode = "head-tail" | "head" | "tail";

export interface ToolPolicy {
  /** Index and shrink output larger than this many bytes. */
  threshold: number;
  /** Keep this many bytes from the start. */
  head: number;
  /** Keep this many bytes from the end. Shell output puts errors last. */
  tail: number;
  /** Also keep up to this many matching lines from the omitted middle. */
  rescue?: number;
  /** Lines matching this are rescued from the omitted middle. */
  rescuePattern?: RegExp;
}

export interface Options {
  /** Master switch. */
  enabled?: boolean;
  /** Global default threshold in bytes. */
  threshold?: number;
  /** Default bytes kept from the start. */
  head?: number;
  /** Default bytes kept from the end. */
  tail?: number;
  /** Per-tool overrides, keyed by tool name. */
  tools?: Record<string, Partial<ToolPolicy>>;
  /** Tool names never touched. */
  ignore?: string[];
  /** Directory for the index. Defaults to ~/.context-keeper */
  directory?: string;
  /** Max bytes per indexed chunk. */
  chunkSize?: number;
  /** How many chunks ctx_search returns by default. */
  searchLimit?: number;
  /** Log decisions to stderr. */
  debug?: boolean;
}

const ERROR_LINES =
  /(^|\s)(error|errors|err!|failed|failure|fatal|exception|traceback|cannot|can't|could not|not found|denied|refused|abort(ed)?|panic|✗|✖|FAIL|EACCES|ENOENT|ECONNREFUSED|ETIMEDOUT)(\s|:|!|$)/i;

/** Shell output puts the failure at the bottom; keep more of the tail. */
const SHELL: ToolPolicy = {
  threshold: 8192,
  head: 1200,
  tail: 6000,
  rescue: 40,
  rescuePattern: ERROR_LINES,
};

/** A file is read top-down; the agent usually wants the start and the shape. */
const READ: ToolPolicy = {
  threshold: 16384,
  head: 6000,
  tail: 2000,
  rescue: 20,
  rescuePattern: /^(export |class |def |function |interface |type |const |import )/,
};

/** A fetched page: the point is usually near the top, plus the last section. */
const FETCH: ToolPolicy = {
  threshold: 16384,
  head: 5000,
  tail: 1500,
};

/** Search results are lists; the head is what matters. */
const LIST: ToolPolicy = {
  threshold: 8192,
  head: 3000,
  tail: 800,
};

const DEFAULTS: Record<string, ToolPolicy> = {
  bash: SHELL,
  shell: SHELL,
  execute: SHELL,
  read: READ,
  webfetch: FETCH,
  grep: LIST,
  glob: LIST,
  list: LIST,
};

export const DEFAULTS_POLICY: ToolPolicy = {
  threshold: 16384,
  head: 4000,
  tail: 2000,
  rescue: 20,
  rescuePattern: ERROR_LINES,
};

export interface Resolved {
  enabled: boolean;
  directory: string;
  chunkSize: number;
  searchLimit: number;
  debug: boolean;
  ignore: Set<string>;
  policyFor(tool: string): ToolPolicy;
}

export function resolve(options: Options = {}): Resolved {
  const ignore = new Set([
    // never touch our own tools, or we recurse
    "ctx_search",
    "ctx_stats",
    "ctx_purge",
    "context_keeper_search",
    "context_keeper_stats",
    "context_keeper_purge",
    ...(options.ignore ?? []),
  ]);

  const base: ToolPolicy = {
    threshold: options.threshold ?? DEFAULTS_POLICY.threshold,
    head: options.head ?? DEFAULTS_POLICY.head,
    tail: options.tail ?? DEFAULTS_POLICY.tail,
    rescue: DEFAULTS_POLICY.rescue,
    rescuePattern: DEFAULTS_POLICY.rescuePattern,
  };

  return {
    enabled: options.enabled !== false,
    directory:
      options.directory ??
      `${process.env.HOME ?? process.env.USERPROFILE ?? "."}/.context-keeper`,
    chunkSize: options.chunkSize ?? 4096,
    searchLimit: options.searchLimit ?? 5,
    debug: options.debug === true,
    ignore,
    policyFor(tool: string): ToolPolicy {
      const named = DEFAULTS[tool] ?? {};
      const custom = options.tools?.[tool] ?? {};
      return { ...base, ...named, ...custom };
    },
  };
}
