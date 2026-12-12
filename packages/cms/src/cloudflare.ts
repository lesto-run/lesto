import { CLOUDFLARE_CALL_TIMEOUT_MS, MAX_VERSION_MESSAGE_CHARS } from "./config";

// The Worker's own built modules (dist/self-modules.txt), so each plan uploads this exact code with new content.
export interface SelfCode {
  readonly mainModule: string;
  readonly compatibilityDate: string;
  readonly compatibilityFlags: readonly string[];
  readonly modules: readonly {
    readonly name: string;
    readonly contentType: string;
    readonly text: string;
  }[];
}

export interface UploadedVersion {
  readonly versionId: string;
  readonly previewUrl: string;
}

export interface CloudflareApi {
  uploadVersion(input: {
    readonly contentJson: string;
    readonly message: string;
    readonly tag: string;
  }): Promise<UploadedVersion>;
  deploy(versionId: string, message: string): Promise<void>;
  liveVersionId(): Promise<string | null>;
}

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export interface CloudflareConfig {
  readonly accountId: string;
  readonly apiToken: string;
  readonly workerName: string;
  readonly subdomain: string;
  readonly selfModulesText: string;
  readonly fetch?: Fetch;
  readonly timeoutMs?: number;
}

// Called through a wrapper: the Workers runtime throws "Illegal invocation" when its fetch is called off globalThis.
const globalFetch: Fetch = (input, init) => fetch(input, init);

export const CONTENT_MODULE = "content.txt";
export const SELF_MODULES = "self-modules.txt";
const TEXT_MODULE_TYPE = "text/plain";
// Every binding (secrets, D1, KV, vars, version metadata) is carried from the previous version, never re-sent.
const KEPT_BINDING_TYPES = [
  "secret_text",
  "plain_text",
  "json",
  "d1",
  "kv_namespace",
  "version_metadata",
  "ai",
  "r2_bucket",
  "images",
  "send_email",
];

interface ApiEnvelope<T> {
  readonly success: boolean;
  readonly errors?: readonly { readonly message?: string }[];
  readonly result: T;
}

export function versionMessage(text: string): string {
  return text.slice(0, MAX_VERSION_MESSAGE_CHARS);
}

export function parseSelfCode(text: string): SelfCode {
  try {
    return JSON.parse(text) as SelfCode;
  } catch {
    throw new Error(
      `${SELF_MODULES} is not built: deploy with bun run deploy, which writes the Worker's own modules.`,
    );
  }
}

export function cloudflareApi(config: CloudflareConfig): CloudflareApi {
  const scriptUrl = `https://api.cloudflare.com/client/v4/accounts/${config.accountId}/workers/scripts/${config.workerName}`;

  const send = config.fetch ?? globalFetch;
  const timeoutMs = config.timeoutMs ?? CLOUDFLARE_CALL_TIMEOUT_MS;

  async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
    const response = await send(`${scriptUrl}${path}`, {
      ...init,
      signal: AbortSignal.timeout(timeoutMs),
      headers: { Authorization: `Bearer ${config.apiToken}`, ...init.headers },
    });
    const body = (await response.json()) as ApiEnvelope<T>;
    if (!body.success) {
      const reasons = (body.errors ?? []).map((error) => error.message ?? "unknown").join("; ");
      throw new Error(
        `Cloudflare API ${init.method ?? "GET"} ${path} failed (${response.status}): ${reasons}`,
      );
    }
    return body.result;
  }

  return {
    async uploadVersion({ contentJson, message, tag }) {
      const self = parseSelfCode(config.selfModulesText);
      const form = new FormData();
      const metadata = {
        main_module: self.mainModule,
        compatibility_date: self.compatibilityDate,
        compatibility_flags: self.compatibilityFlags,
        bindings: [],
        keep_bindings: KEPT_BINDING_TYPES,
        annotations: { "workers/message": versionMessage(message), "workers/tag": tag },
      };
      form.append("metadata", new Blob([JSON.stringify(metadata)], { type: "application/json" }));
      for (const module of self.modules) {
        form.append(
          module.name,
          new Blob([module.text], { type: module.contentType }),
          module.name,
        );
      }
      form.append(
        SELF_MODULES,
        new Blob([config.selfModulesText], { type: TEXT_MODULE_TYPE }),
        SELF_MODULES,
      );
      form.append(
        CONTENT_MODULE,
        new Blob([contentJson], { type: TEXT_MODULE_TYPE }),
        CONTENT_MODULE,
      );
      const result = await call<{ id: string }>("/versions", { method: "POST", body: form });
      return {
        versionId: result.id,
        previewUrl: `https://${result.id.split("-")[0]}-${config.workerName}.${config.subdomain}.workers.dev`,
      };
    },

    async deploy(versionId, message) {
      await call("/deployments", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          strategy: "percentage",
          versions: [{ version_id: versionId, percentage: 100 }],
          annotations: { "workers/message": versionMessage(message) },
        }),
      });
    },

    async liveVersionId() {
      const result = await call<{
        deployments: readonly { versions: readonly { version_id: string; percentage: number }[] }[];
      }>("/deployments");
      const latest = result.deployments[0];
      return latest?.versions.find((version) => version.percentage === 100)?.version_id ?? null;
    },
  };
}
