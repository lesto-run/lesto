// A fake Cloudflare account for the operator commands: the REST routes setup and deploy call, D1 on node:sqlite,
// the site Worker's admin routes, and the commands they run (wrangler, git).
import { DatabaseSync } from "node:sqlite";

import type { CliDeps } from "../src/cli/deps";
import { parseWranglerConfig } from "../src/cli/wrangler-config";
import { sha256Hex } from "../src/passkey";

export const OAUTH = "oauth-token";
export const SCOPED_TOKEN = "scoped-token";
export const WIDE_TOKEN = "account-wide-token";
export const BLIND_TOKEN = "token-for-another-worker";
export const ACCOUNT = { id: "acc123", name: "Owner account" };
const CONFIG_PATH = "/site/wrangler.jsonc";
const BUNDLE_COMMAND = "--dry-run";
const UPLOAD_COMMAND = ["wrangler", "deploy", "/site/dist/worker.js"].join(" ");

export const TEMPLATE_CONFIG = `// One Worker per site.
{
	"name": "my-site",
	"main": "src/worker.ts",
	"compatibility_date": "2026-06-01",
	"compatibility_flags": ["nodejs_compat", "global_fetch_strictly_public"],
	"d1_databases": [{ "binding": "DB", "database_name": "my-site", "database_id": "<D1 database id>" }],
	"kv_namespaces": [{ "binding": "OAUTH_KV", "id": "<KV namespace id>" }],
	"vars": {
		"SITE_ORIGIN": "https://my-site.<workers.dev subdomain>.workers.dev",
		"CF_ACCOUNT_ID": "<account id>",
		"SITE_WORKER_NAME": "my-site",
		"SITE_SUBDOMAIN": "<workers.dev subdomain>"
	}
}
`;

interface Worker {
  readonly d1Id: string;
  readonly deployed: boolean;
}

interface Answer {
  readonly status: number;
  readonly json: unknown;
}

const ok = (result: unknown): Answer => ({
  status: 200,
  json: { success: true, result, errors: [] },
});
const fail = (status: number, code: number, message: string): Answer => ({
  status,
  json: { success: false, result: null, errors: [{ code, message }] },
});

export class FakeAccount {
  accounts = [ACCOUNT];
  subdomain: string | null = null;
  readonly databases = new Map<string, { name: string; db: DatabaseSync }>();
  readonly namespaces = new Map<string, string>();
  readonly workers = new Map<string, Worker>();
  readonly created: string[] = [];
  readonly bootstraps: unknown[] = [];
  readonly files = new Map<string, string>([[CONFIG_PATH, TEMPLATE_CONFIG]]);
  readonly logs: string[] = [];
  answers: string[] = [];
  failStatementWith: string | null = null;
  siteAnswersBeforeDeploy = false;
  dirtyFiles: string[] = [];
  settingsFailsWith500 = false;
  scopeProbeFailsWith500 = false;

  database(id: string): DatabaseSync {
    const found = this.databases.get(id);
    if (found === undefined) throw new Error(`no database ${id}`);
    return found.db;
  }

  config() {
    return parseWranglerConfig(this.files.get(CONFIG_PATH) ?? "");
  }

  settings(): Map<string, string> {
    const id = this.config().d1_databases[0]?.database_id ?? "";
    const rows = this.database(id).prepare("SELECT name, value FROM settings").all() as {
      name: string;
      value: string;
    }[];
    return new Map(rows.map((row) => [row.name, row.value]));
  }

  pinPasskey(): void {
    const db = this.database(this.config().d1_databases[0]?.database_id ?? "");
    db.exec("CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    db.prepare("INSERT OR REPLACE INTO kv (key, value) VALUES ('state', ?)").run(
      JSON.stringify({ credentials: [{ id: "x" }] }),
    );
  }

  private siteTokenApi(method: string, pathname: string, token: string): Answer {
    const base = `/accounts/${ACCOUNT.id}`;
    const deployments = pathname.match(/\/workers\/scripts\/([^/]+)\/deployments$/);
    const isMissing = deployments !== null && !this.workers.has(deployments[1] ?? "");
    if (method === "GET" && isMissing && this.scopeProbeFailsWith500)
      return fail(500, 10013, "An unknown error has occurred");
    if (method === "GET" && isMissing && token === WIDE_TOKEN)
      return fail(404, 10007, "This Worker does not exist on your account.");
    if (method === "GET" && pathname === `${base}/workers/scripts`)
      return ok([...this.workers.keys()].map((id) => ({ id })));
    const canSee =
      method === "GET" &&
      deployments !== null &&
      token !== BLIND_TOKEN &&
      this.workers.get(deployments[1] ?? "")?.deployed === true;
    return canSee ? ok({ deployments: [] }) : fail(403, 10000, "Authentication error");
  }

  private api(method: string, url: URL, token: string, body: Record<string, unknown>): Answer {
    const base = `/accounts/${ACCOUNT.id}`;
    const route = `${method} ${url.pathname}`;
    const isSiteToken = [SCOPED_TOKEN, WIDE_TOKEN, BLIND_TOKEN].includes(token);
    if (route === `GET ${base}/tokens/verify` || route === "GET /user/tokens/verify")
      return isSiteToken ? ok({ status: "active" }) : fail(401, 1000, "Invalid API Token");
    if (isSiteToken) return this.siteTokenApi(method, url.pathname, token);
    if (token !== OAUTH) return fail(401, 1000, "Invalid API Token");
    if (route === "GET /accounts") return ok(this.accounts);
    if (route === `GET ${base}/d1/database`) {
      const name = url.searchParams.get("name") ?? "";
      return ok(
        [...this.databases.values()]
          .filter((database) => database.name.includes(name))
          .map((database) => ({ name: database.name })),
      );
    }
    if (route === `POST ${base}/d1/database`) {
      const uuid = `d1-${this.databases.size + 1}`;
      this.databases.set(uuid, { name: String(body.name), db: new DatabaseSync(":memory:") });
      this.created.push(`d1 ${String(body.name)}`);
      return ok({ uuid });
    }
    const d1 = url.pathname.match(/\/d1\/database\/([^/]+)(\/query)?$/);
    if (d1 !== null) return this.d1(d1[1] ?? "", d1[2] !== undefined, body);
    if (route === `GET ${base}/storage/kv/namespaces`)
      return ok([...this.namespaces].map(([id, title]) => ({ id, title })));
    if (route === `POST ${base}/storage/kv/namespaces`) {
      const id = `kv-${this.namespaces.size + 1}`;
      this.namespaces.set(id, String(body.title));
      this.created.push(`kv ${String(body.title)}`);
      return ok({ id });
    }
    const settings = url.pathname.match(/\/workers\/scripts\/([^/]+)\/settings$/);
    if (settings !== null && this.settingsFailsWith500)
      return fail(500, 10013, "An unknown error has occurred");
    if (settings !== null) {
      const worker = this.workers.get(settings[1] ?? "");
      return worker === undefined
        ? fail(404, 10007, "workers.api.error.script_not_found")
        : ok({ bindings: [{ type: "d1", id: worker.d1Id }] });
    }
    if (route === `GET ${base}/workers/subdomain`)
      return this.subdomain === null
        ? fail(404, 10007, "This subdomain does not exist")
        : ok({ subdomain: this.subdomain });
    if (route === `PUT ${base}/workers/subdomain`) {
      this.subdomain = String(body.subdomain);
      this.created.push(`subdomain ${this.subdomain}`);
      return ok({ subdomain: this.subdomain });
    }
    return fail(404, 0, `no fake route ${route}`);
  }

  private d1(id: string, isQuery: boolean, body: Record<string, unknown>): Answer {
    if (!this.databases.has(id)) return fail(404, 7404, "database not found");
    if (!isQuery) return ok({ uuid: id });
    if (this.failStatementWith !== null)
      return ok([{ success: false, error: this.failStatementWith }]);
    const statement = this.database(id).prepare(String(body.sql));
    const params = (body.params as string[] | undefined) ?? [];
    if (statement.columns().length > 0)
      return ok([{ success: true, results: statement.all(...params) }]);
    statement.run(...params);
    return ok([{ success: true, results: [] }]);
  }

  private site(path: string, authorization: string, body: Record<string, unknown>): Answer {
    const worker = this.workers.get(this.config().name);
    const answers = worker?.deployed === true || this.siteAnswersBeforeDeploy;
    if (!answers) return { status: 404, json: "<html>nothing here</html>" };
    const presented = authorization.replace("Bearer ", "");
    if (sha256Hex(presented) !== this.settings().get("SETUP_SECRET_SHA256"))
      return { status: 401, json: { refused: "SETUP_SECRET_REQUIRED" } };
    if (path === "/admin/bootstrap") {
      this.bootstraps.push(body);
      return this.bootstraps.length === 1
        ? { status: 200, json: { versionId: "v1" } }
        : { status: 403, json: { refused: "ALREADY_SET_UP" } };
    }
    if (path === "/admin/setup-link")
      return { status: 200, json: { setupUrl: `${this.config().vars.SITE_ORIGIN}/setup#token` } };
    return { status: 200, json: { versionId: "v1", contentJson: "{}" } };
  }

  private command(line: string): string {
    if (line === "npx wrangler auth token") return `${OAUTH}\n`;
    if (line === "git rev-parse --short HEAD") return "abc1234\n";
    if (line.startsWith("git status"))
      return this.dirtyFiles.map((file) => ` M ${file}`).join("\n");
    if (line.includes("secret list")) throw new Error("This Worker does not exist");
    if (line.includes(BUNDLE_COMMAND)) {
      this.files.set("/site/dist/worker.js", "export default {}");
      this.files.set("/site/dist/content.txt", "{}");
      return "";
    }
    if (line.includes(UPLOAD_COMMAND)) {
      const config = this.config();
      this.workers.set(config.name, {
        d1Id: config.d1_databases[0]?.database_id ?? "",
        deployed: true,
      });
      this.created.push(`worker ${config.name}`);
      return "Deployed";
    }
    throw new Error(`no fake command ${line}`);
  }

  deps(): CliDeps {
    return {
      root: "/site",
      configPath: CONFIG_PATH,
      fetch: async (input, init = {}) => {
        const url = new URL(input);
        const method = init.method ?? "GET";
        const headers = new Headers(init.headers);
        const body =
          typeof init.body === "string" && init.body !== ""
            ? (JSON.parse(init.body) as Record<string, unknown>)
            : {};
        const answer =
          url.host === "api.cloudflare.com"
            ? this.api(
                method,
                new URL(url.pathname.replace("/client/v4", "") + url.search, "https://x"),
                (headers.get("authorization") ?? "").replace("Bearer ", ""),
                body,
              )
            : this.site(url.pathname, headers.get("authorization") ?? "", body);
        const text = typeof answer.json === "string" ? answer.json : JSON.stringify(answer.json);
        return new Response(text, { status: answer.status });
      },
      exec: (command, args) => this.command([command, ...args].join(" ")),
      readText: (path) => this.files.get(path) ?? null,
      writeText: (path, text) => void this.files.set(path, text),
      listDir: (path) =>
        [...this.files.keys()]
          .filter((name) => name.startsWith(`${path}/`))
          .map((name) => name.slice(path.length + 1)),
      prompt: async () => this.answers.shift() ?? "",
      log: (line) => void this.logs.push(line),
      randomToken: (bytes) => `r${bytes}-${Math.random().toString(36).slice(2, 10)}`,
      sleep: async () => undefined,
      now: () => Date.parse("2026-12-11T12:00:00Z"),
    };
  }
}
