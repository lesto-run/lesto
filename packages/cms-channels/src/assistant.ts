export const DEFAULT_MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
export const MAX_SITE_CHARS = 40_000;
export const MAX_REPLY_TOKENS = 4_096;

export type Action = "plan" | "undo" | "discard" | "status" | "answer";

/** What the model decided to do with one message. Only "plan" carries file edits. */
export interface Decision {
  readonly action: Action;
  readonly reply: string;
  readonly changes: readonly string[];
  readonly files: Readonly<Record<string, string | null>>;
}

export interface AssistantInput {
  readonly message: string;
  readonly files: Readonly<Record<string, string>>;
  readonly omittedFiles: readonly string[];
  readonly pendingPlan: { readonly changes: readonly string[]; readonly reviewUrl: string } | null;
  /** YYYY-MM-DD, for a new post's published date. */
  readonly today: string;
}

export interface Usage {
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
}

export interface Assistant {
  decide(input: AssistantInput): Promise<{ decision: Decision; usage: Usage }>;
}

/** The slice of the Workers AI binding this package calls. */
export interface AiBinding {
  run(model: string, input: Record<string, unknown>): Promise<unknown>;
}

const ACTIONS: readonly Action[] = ["plan", "undo", "discard", "status", "answer"];

const DECISION_SCHEMA = {
  type: "object",
  properties: {
    action: { type: "string", enum: ACTIONS },
    reply: { type: "string" },
    changes: { type: "array", items: { type: "string" } },
    files: {
      type: "array",
      items: {
        type: "object",
        properties: {
          path: { type: "string" },
          content: { type: ["string", "null"] },
        },
        required: ["path", "content"],
      },
    },
  },
  required: ["action", "reply", "changes", "files"],
};

export const SYSTEM_PROMPT = `You change a small business website for its owner. The owner sends short chat messages. The website is a set of Markdown files.
Answer with one JSON object: {"action", "reply", "changes", "files"}.

Most messages ask for a change. When the owner asks to change, add or remove anything, use "plan", even when the site does not say it yet: add it to the file where it belongs. Business details such as hours, prices, phone or address go in the body of content/site/site.md, below its --- field block. A new post is a new file content/posts/<lowercase-words-with-dashes>.md with published set to today.

Actions:
- "plan": put each change in plain words in "changes", and the FULL new content of every file you change or add in "files" as {"path", "content"} (content null deletes a file). Keep each file's --- field block and every line you do not mean to change.
- "undo": the owner wants the last change taken back.
- "discard": the owner wants to drop the plan that is waiting.
- "status": the owner asks whether their change is live yet.
- "answer": only for a question about what the site says now, or a message that asks for nothing. Answer from the files.

Example. Message: "we are open saturday 9 to 2". Site file content/site/site.md is "---\nname: Bakery\n---\n". Answer:
{"action":"plan","reply":"I planned your Saturday hours. Review and approve the change with your passkey.","changes":["Add Saturday hours: 9 to 2."],"files":[{"path":"content/site/site.md","content":"---\nname: Bakery\n---\n\nSaturday: 9 to 2\n"}]}

Fields: site.md has name, tagline, seoTitle, seoDescription (noindex: true hides the site from search); a post has title, summary, published (a date). The owner can change content only, not the design.

You never publish. The owner approves each plan on a review page with their passkey. If the owner says "yes", "approve" or "publish", use "answer" and tell them to approve on the review page. Never say a change is live.
"reply" is one or two short plain-text sentences for a phone screen, with no Markdown.`;

function userPrompt(input: AssistantInput): string {
  const files = Object.entries(input.files)
    .map(([path, content]) => `=== ${path}\n${content}`)
    .join("\n\n");
  const omitted =
    input.omittedFiles.length === 0
      ? ""
      : `\n\nOther files, not shown (too long): ${input.omittedFiles.join(", ")}`;
  const pending =
    input.pendingPlan === null
      ? "No plan is waiting."
      : `A plan is waiting for the owner's approval: ${input.pendingPlan.changes.join("; ")}`;
  return `Today is ${input.today}.\n\nThe live site's files:\n\n${files}${omitted}\n\n${pending}\n\nThe owner's message:\n${input.message}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export class ModelAnswerInvalid extends Error {
  override readonly name = "ModelAnswerInvalid";
}

/** Checks the model's JSON by hand: a model answer is untrusted input, and "plan" must carry real edits. */
export function parseDecision(raw: unknown): Decision {
  const value = typeof raw === "string" ? (JSON.parse(raw) as unknown) : raw;
  if (!isRecord(value)) throw new ModelAnswerInvalid("The model did not answer with an object.");
  const action = ACTIONS.find((candidate) => candidate === value.action);
  if (action === undefined) throw new ModelAnswerInvalid("The model named no known action.");
  const reply = typeof value.reply === "string" ? value.reply.trim() : "";
  const changes = Array.isArray(value.changes)
    ? value.changes.filter(
        (change): change is string => typeof change === "string" && change !== "",
      )
    : [];
  const files: Record<string, string | null> = {};
  for (const file of Array.isArray(value.files) ? value.files : []) {
    if (!isRecord(file) || typeof file.path !== "string") continue;
    if (typeof file.content === "string" || file.content === null) files[file.path] = file.content;
  }
  if (action === "plan" && (changes.length === 0 || Object.keys(files).length === 0))
    throw new ModelAnswerInvalid("The model planned a change without the changes or the files.");
  return { action, reply, changes, files };
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" ? value : null;
}

/** The do-less default: Workers AI in the owner's own Cloudflare account, so there is no key to create or store. */
export function workersAiAssistant(ai: AiBinding, model: string = DEFAULT_MODEL): Assistant {
  return {
    async decide(input) {
      const result = await ai.run(model, {
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          { role: "user", content: userPrompt(input) },
        ],
        response_format: { type: "json_schema", json_schema: DECISION_SCHEMA },
        max_tokens: MAX_REPLY_TOKENS,
      });
      if (!isRecord(result)) throw new ModelAnswerInvalid("Workers AI returned no result.");
      const usage = isRecord(result.usage) ? result.usage : {};
      return {
        decision: parseDecision(result.response),
        usage: {
          inputTokens: numberOrNull(usage.prompt_tokens),
          outputTokens: numberOrNull(usage.completion_tokens),
        },
      };
    },
  };
}
