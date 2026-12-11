import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

// Runs a command and returns its stdout; stderr goes to the operator's terminal. Throws on a non-zero exit.
export type Exec = (
  command: string,
  args: readonly string[],
  options?: { readonly input?: string },
) => string;

export interface CliDeps {
  readonly root: string;
  readonly configPath: string;
  readonly fetch: Fetch;
  readonly exec: Exec;
  readonly readText: (path: string) => string | null;
  readonly writeText: (path: string, text: string) => void;
  readonly listDir: (path: string) => readonly string[];
  readonly prompt: (question: string) => Promise<string>;
  readonly log: (line: string) => void;
  readonly randomToken: (bytes: number) => string;
  readonly sleep: (ms: number) => Promise<void>;
  readonly now: () => number;
}

export function nodeDeps(root: string): CliDeps {
  // Piped input (`pbpaste | bun run setup ...`) is read once and answers the prompts line by line; EOF answers "".
  let pipedLines: string[] | null = null;
  return {
    root,
    configPath: process.env.WRANGLER_CONFIG ?? join(root, "wrangler.jsonc"),
    fetch: (input, init) => fetch(input, init),
    exec: (command, args, options = {}) =>
      execFileSync(command, [...args], {
        cwd: root,
        encoding: "utf8",
        input: options.input,
        stdio: [options.input === undefined ? "ignore" : "pipe", "pipe", "inherit"],
      }),
    readText: (path) => (existsSync(path) ? readFileSync(path, "utf8") : null),
    writeText: (path, text) => writeFileSync(path, text),
    listDir: (path) => readdirSync(path),
    prompt: async (question) => {
      if (process.stdin.isTTY !== true) {
        pipedLines ??= readFileSync(0, "utf8").split(/\r?\n/);
        process.stdout.write(`${question}\n`);
        return pipedLines.shift() ?? "";
      }
      const lines = createInterface({ input: process.stdin, output: process.stdout });
      try {
        return await lines.question(question);
      } finally {
        lines.close();
      }
    },
    log: (line) => console.log(line),
    randomToken: (bytes) => randomBytes(bytes).toString("base64url"),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: Date.now,
  };
}
