import { mkdtemp, readFile, rm } from "node:fs/promises";
import { access, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  CMS_DEV_DEPS,
  cmsAgentsMd,
  cmsClaudeMd,
  cmsContentTxt,
  cmsDeployScript,
  cmsGitignore,
  cmsModulesDts,
  cmsPackageJson,
  cmsReadme,
  cmsSecretScript,
  cmsSelfModulesTxt,
  cmsSetupScript,
  cmsSkillMd,
  cmsTsconfig,
  cmsWorker,
  cmsWranglerConfig,
  create,
  CreateLestoError,
  fileColonPin,
  scaffold,
  toWorkerName,
} from "../src/index";
import type { ScaffoldIO } from "../src/index";

const EXAMPLE = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "examples", "cms");

const realIO: ScaffoldIO = {
  mkdir: async (dir) => void (await mkdir(dir, { recursive: true })),
  writeFile: (path, content) => writeFile(path, content),
  exists: (path) =>
    access(path).then(
      () => true,
      () => false,
    ),
};

let workspace: string;

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), "create-lesto-cms-"));
});

afterEach(async () => {
  await rm(workspace, { recursive: true, force: true });
});

describe("cms template — the same files as examples/cms", () => {
  const shared: ReadonlyArray<readonly [string, () => string]> = [
    ["src/worker.ts", cmsWorker],
    ["src/modules.d.ts", cmsModulesDts],
    ["src/content.txt", cmsContentTxt],
    ["src/self-modules.txt", cmsSelfModulesTxt],
    ["scripts/setup.ts", cmsSetupScript],
    ["scripts/deploy.ts", cmsDeployScript],
    ["scripts/secret.ts", cmsSecretScript],
    ["wrangler.jsonc", () => cmsWranglerConfig("my-site")],
    ["README.md", () => cmsReadme("my-site")],
  ];

  for (const [path, template] of shared) {
    it(`${path} matches the example byte for byte`, async () => {
      expect(template()).toBe(await readFile(join(EXAMPLE, path), "utf8"));
    });
  }

  it("pins the same wrangler and workers-types versions as the example", async () => {
    const example = JSON.parse(await readFile(join(EXAMPLE, "package.json"), "utf8")) as {
      devDependencies: Record<string, string>;
    };
    expect(CMS_DEV_DEPS.wrangler).toBe(example.devDependencies.wrangler);
    expect(CMS_DEV_DEPS["@cloudflare/workers-types"]).toBe(
      example.devDependencies["@cloudflare/workers-types"],
    );
  });
});

describe("cms template — files of its own", () => {
  it("names the Worker after the project, as a valid Worker name", () => {
    expect(toWorkerName("My_Bakery.Site")).toBe("my-bakery-site");
    expect(toWorkerName("___")).toBe("site");
    expect(toWorkerName("a".repeat(80))).toHaveLength(54);
    expect(toWorkerName(`${"a".repeat(53)}-b`)).toBe("a".repeat(53));
    expect(cmsWranglerConfig("bakery")).toContain('"database_name": "bakery"');
  });

  it("package.json depends on @lesto/cms and runs setup, deploy and secret with Bun", () => {
    const manifest = JSON.parse(cmsPackageJson("Bakery", fileColonPin)) as {
      name: string;
      scripts: Record<string, string>;
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    expect(manifest.name).toBe("bakery");
    expect(manifest.dependencies["@lesto/cms"]).toMatch(/^file:.*packages\/cms$/);
    expect(manifest.scripts).toMatchObject({
      setup: "bun scripts/setup.ts",
      deploy: "bun scripts/deploy.ts",
      secret: "bun scripts/secret.ts",
    });
    expect(manifest.devDependencies).toEqual(CMS_DEV_DEPS);
  });

  it("tsconfig covers the Worker and the scripts with Worker and Node types", () => {
    const config = JSON.parse(cmsTsconfig()) as {
      include: string[];
      compilerOptions: { types: string[]; strict: boolean };
    };
    expect(config.include).toEqual(["src", "scripts"]);
    expect(config.compilerOptions.types).toEqual(["node", "@cloudflare/workers-types"]);
    expect(config.compilerOptions.strict).toBe(true);
  });

  it("the agent files carry the deploy and settings rules", () => {
    expect(cmsAgentsMd("bakery")).toContain("never a plain `wrangler deploy`");
    expect(cmsAgentsMd("bakery")).toContain("bun run secret -- NAME");
    expect(cmsClaudeMd("bakery")).toContain("AGENTS.md");
    expect(cmsSkillMd()).toMatch(/^---\nname: lesto\n/);
    expect(cmsGitignore()).toContain("dist/");
  });
});

describe("cms template — scaffold and create", () => {
  it("scaffold writes the cms starter, not the app starter", async () => {
    const targetDir = join(workspace, "Bakery");
    const files = await scaffold({ name: "Bakery", targetDir, template: "cms" }, realIO);
    const relative = files.map((file) => file.slice(targetDir.length + 1));
    expect(relative).toEqual([
      ".claude/skills/lesto/SKILL.md",
      ".gitignore",
      "AGENTS.md",
      "CLAUDE.md",
      "README.md",
      "package.json",
      "scripts/deploy.ts",
      "scripts/secret.ts",
      "scripts/setup.ts",
      "src/content.txt",
      "src/modules.d.ts",
      "src/self-modules.txt",
      "src/worker.ts",
      "tsconfig.json",
      "wrangler.jsonc",
    ]);
    expect(await readFile(join(targetDir, "wrangler.jsonc"), "utf8")).toContain('"name": "bakery"');
  });

  it("create passes --template cms through and reports it", async () => {
    const result = await create(
      {
        cwd: workspace,
        name: "bakery",
        local: true,
        yes: true,
        install: false,
        git: false,
        template: "cms",
      },
      {
        io: realIO,
        prompt: async () => "",
        run: async () => ({ code: 0, stdout: "", stderr: "" }),
        log: () => undefined,
      },
    );
    expect(result.template).toBe("cms");
    expect(await readFile(join(result.targetDir, "package.json"), "utf8")).toContain("@lesto/cms");
  });

  it("create refuses a template that does not exist, before writing anything", async () => {
    const written: string[] = [];
    const attempt = create(
      {
        cwd: workspace,
        name: "bakery",
        local: false,
        yes: true,
        install: false,
        git: false,
        template: "blog",
      },
      {
        io: { ...realIO, writeFile: async (path) => void written.push(path) },
        prompt: async () => "",
        run: async () => ({ code: 0, stdout: "", stderr: "" }),
        log: () => undefined,
      },
    );
    await expect(attempt).rejects.toBeInstanceOf(CreateLestoError);
    await expect(attempt).rejects.toMatchObject({ code: "CREATE_LESTO_UNKNOWN_TEMPLATE" });
    expect(written).toEqual([]);
  });
});
