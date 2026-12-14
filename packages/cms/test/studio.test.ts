import { describe, expect, it } from "vitest";

import { sha256Hex } from "../src/passkey";
import {
  renderStudioAppPage,
  renderStudioLoginPage,
  STUDIO_SESSION_COOKIE,
  STUDIO_SESSION_TTL_MS,
  StudioService,
} from "../src/studio";
import { SqliteD1 } from "./sqlite-d1";

function validSiteFiles(overrides: Record<string, string> = {}): Record<string, string> {
  return {
    "content/site/site.md": [
      "---",
      "name: Harbor Electric",
      "tagline: Reliable commercial & residential electrical service",
      "seoTitle: Harbor Electric — Licensed Electricians",
      "seoDescription: Licensed residential and commercial electrical contractors serving Snohomish County with upfront pricing.",
      "---",
      "Welcome to Harbor Electric.",
    ].join("\n"),
    "content/business.json": JSON.stringify(
      {
        schemaVersion: 1,
        businessType: "Electrician",
        phone: "(360) 555-0148",
        email: "hello@harborelectric.example",
        address: {
          street: "412 Cedar Ave",
          city: "Marysville",
          region: "WA",
          postalCode: "98270",
        },
        hours: [{ days: ["Mo", "Tu", "We", "Th", "Fr"], opens: "08:00", closes: "17:00" }],
        serviceAreas: ["Marysville", "Everett"],
        services: [{ name: "Panel Upgrades", summary: "200A residential & commercial panels." }],
      },
      null,
      2,
    ),
    "content/theme.json": JSON.stringify(
      {
        schemaVersion: 1,
        kit: "craft-trades",
      },
      null,
      2,
    ),
    "content/nav.json": JSON.stringify(
      {
        schemaVersion: 1,
        header: [{ label: "Home", href: "/" }],
        headerCta: { label: "Call (360) 555-0148", href: "tel:+13605550148", style: "phone" },
        footerColumns: [{ heading: "Company", links: [{ label: "Home", href: "/" }] }],
      },
      null,
      2,
    ),
    "content/pages/home.json": JSON.stringify(
      {
        schemaVersion: 1,
        title: "Harbor Electric — Licensed Electricians",
        description:
          "Licensed residential and commercial electrical contractors serving Snohomish County with upfront pricing.",
        sections: [
          {
            type: "hero",
            variant: "split",
            surface: "dark",
            headline: "Dependable electrical work done right",
            subheadline: "Panel upgrades, EV chargers, and commercial troubleshooting.",
            primaryCta: { label: "Call (360) 555-0148", href: "tel:+13605550148" },
          },
          {
            type: "proof-band",
            heading: "Licensed, bonded, and local",
            stats: [{ value: "18+", label: "Years in business" }],
          },
          {
            type: "contact",
            heading: "Request a quote",
            submitLabel: "Send request",
          },
        ],
      },
      null,
      2,
    ),
    ...overrides,
  };
}

function extractModuleScript(html: string): string {
  const match = html.match(/<script type="module">([\s\S]*?)<\/script>/);
  return match?.[1] ?? "";
}

describe("StudioService sessions", () => {
  it("creates, hashes, validates, and expires sessions cleanly", async () => {
    let clock = 1_700_000_000_000;
    const sqlite = new SqliteD1();
    const service = new StudioService({ db: sqlite.asD1(), now: () => clock });

    const created = await service.createSession("cred-owner-1", 0);
    expect(created.token.length).toBeGreaterThanOrEqual(40);
    expect(created.expiresAt).toBe(clock + STUDIO_SESSION_TTL_MS);

    // Raw token must never be stored in D1 — only its SHA-256 hash.
    const storedRow = sqlite.db
      .prepare("SELECT token_hash, credential_id, generation FROM studio_sessions")
      .get() as { token_hash: string; credential_id: string; generation: number } | undefined;
    expect(storedRow).toBeDefined();
    expect(storedRow?.token_hash).toBe(sha256Hex(created.token));
    expect(storedRow?.token_hash).not.toBe(created.token);

    const valid = await service.validateSession(created.token, 0);
    expect(valid).toEqual({
      credentialId: "cred-owner-1",
      generation: 0,
      expiresAt: created.expiresAt,
    });

    // Null, empty, or unknown tokens fail closed.
    expect(await service.validateSession(null, 0)).toBeNull();
    expect(await service.validateSession("   ", 0)).toBeNull();
    expect(await service.validateSession("not-a-real-token", 0)).toBeNull();

    // Advance clock to exact expiry boundary: session must immediately reject.
    clock = created.expiresAt;
    expect(await service.validateSession(created.token, 0)).toBeNull();
  });

  it("immediately revokes sessions when passkey generation increments (passkey reset invariant)", async () => {
    const sqlite = new SqliteD1();
    const service = new StudioService({ db: sqlite.asD1(), now: () => 1_700_000_000_000 });

    const session = await service.createSession("cred-owner-1", 2);
    expect(await service.validateSession(session.token, 2)).not.toBeNull();

    // Passkey reset bumps generation from 2 -> 3: existing session must be rejected immediately.
    expect(await service.validateSession(session.token, 3)).toBeNull();

    // And the stale row is purged on check.
    const remaining = sqlite.db.prepare("SELECT COUNT(*) AS cnt FROM studio_sessions").get() as {
      cnt: number;
    };
    expect(remaining.cnt).toBe(0);
  });

  it("revokes all sessions via revokeAllSessions()", async () => {
    const sqlite = new SqliteD1();
    const service = new StudioService({ db: sqlite.asD1(), now: () => 1_700_000_000_000 });

    const s1 = await service.createSession("cred-1", 0);
    const s2 = await service.createSession("cred-2", 0);
    expect(await service.validateSession(s1.token, 0)).not.toBeNull();
    expect(await service.validateSession(s2.token, 0)).not.toBeNull();

    await service.revokeAllSessions();

    expect(await service.validateSession(s1.token, 0)).toBeNull();
    expect(await service.validateSession(s2.token, 0)).toBeNull();
  });

  it("formats Set-Cookie headers with HttpOnly/SameSite/Secure and reads cookies safely", () => {
    const sqlite = new SqliteD1();
    const service = new StudioService({ db: sqlite.asD1() });

    const secureHeader = service.sessionCookieHeader("tok-abc");
    expect(secureHeader).toContain(`${STUDIO_SESSION_COOKIE}=tok-abc`);
    expect(secureHeader).toContain("HttpOnly");
    expect(secureHeader).toContain("SameSite=Lax");
    expect(secureHeader).toContain("Secure");

    const localHeader = service.sessionCookieHeader("tok-abc", { secure: false });
    expect(localHeader).toContain(`${STUDIO_SESSION_COOKIE}=tok-abc`);
    expect(localHeader).toContain("HttpOnly");
    expect(localHeader).not.toContain("Secure");

    const req = new Request("https://example.com/studio", {
      headers: { cookie: `other=1; ${STUDIO_SESSION_COOKIE}=tok-xyz; theme=dark` },
    });
    expect(service.readSessionCookie(req)).toBe("tok-xyz");

    const missing = new Request("https://example.com/studio", {
      headers: { cookie: "other=1; theme=dark" },
    });
    expect(service.readSessionCookie(missing)).toBeNull();
  });
});

describe("StudioService drafts", () => {
  it("saves, loads, overwrites, and clears drafts in D1", async () => {
    let clock = Date.parse("2026-12-12T04:00:00.000Z");
    const sqlite = new SqliteD1();
    const service = new StudioService({ db: sqlite.asD1(), now: () => clock });

    expect(await service.getDraft()).toBeNull();

    const first = await service.saveDraft({
      baseRelease: 1,
      files: { "content/site/site.md": "v1" },
    });
    expect(first).toEqual({
      id: "default",
      baseRelease: 1,
      files: { "content/site/site.md": "v1" },
      updatedAt: "2026-12-12T04:00:00.000Z",
    });

    const loaded = await service.getDraft();
    expect(loaded).toEqual(first);

    // Overwrite default draft
    clock = Date.parse("2026-12-12T04:05:00.000Z");
    const updated = await service.saveDraft({
      baseRelease: 2,
      files: { "content/site/site.md": "v2", "content/theme.json": "{}" },
    });
    expect(updated.baseRelease).toBe(2);
    expect(updated.files["content/site/site.md"]).toBe("v2");
    expect(updated.updatedAt).toBe("2026-12-12T04:05:00.000Z");
    expect(await service.getDraft()).toEqual(updated);

    // Named draft does not collide with default
    await service.saveDraft({
      id: "alt",
      baseRelease: 2,
      files: { "content/site/site.md": "alt" },
    });
    expect((await service.getDraft("alt"))?.files["content/site/site.md"]).toBe("alt");

    // Clear default draft only
    await service.clearDraft();
    expect(await service.getDraft()).toBeNull();
    expect((await service.getDraft("alt"))?.files["content/site/site.md"]).toBe("alt");
  });
});

describe("StudioService.inspectDraft", () => {
  it("reports valid state, changed files count, WCAG AA checks, and site health", () => {
    const sqlite = new SqliteD1();
    const service = new StudioService({ db: sqlite.asD1() });

    const liveFiles = validSiteFiles();
    const draftFiles = validSiteFiles({
      "content/theme.json": JSON.stringify({ schemaVersion: 1, kit: "editorial-studio" }, null, 2),
    });

    const inspection = service.inspectDraft(draftFiles, liveFiles);
    expect(inspection.valid).toBe(true);
    expect(inspection.error).toBeUndefined();
    expect(inspection.changedCount).toBe(1);
    expect(inspection.changes).toEqual([{ path: "content/theme.json", change: "modified" }]);
    expect(inspection.palette).not.toBeNull();
    expect(inspection.checks.length).toBeGreaterThanOrEqual(6);
    expect(inspection.checks.every((check) => check.pass)).toBe(true);
    expect(inspection.checkReport.passed).toBe(true);
    expect(inspection.checkReport.score).toBeGreaterThanOrEqual(80);
  });

  it("returns structured error details and failing WCAG check without throwing when contrast fails", () => {
    const sqlite = new SqliteD1();
    const service = new StudioService({ db: sqlite.asD1() });

    const liveFiles = validSiteFiles();
    const badContrastDraft = validSiteFiles({
      "content/theme.json": JSON.stringify(
        {
          schemaVersion: 1,
          kit: "craft-trades",
          colors: {
            background: "#ffffff",
            foreground: "#cccccc",
          },
        },
        null,
        2,
      ),
    });

    const inspection = service.inspectDraft(badContrastDraft, liveFiles);
    expect(inspection.valid).toBe(false);
    expect(inspection.error).toContain("WCAG AA contrast");
    expect(inspection.jsonPath).toBe("colors.foreground");
    expect(inspection.errorPath).toBe("content/theme.json");
    expect(inspection.changedCount).toBe(1);

    const bodyCheck = inspection.checks.find(
      (check) => check.foregroundPath === "colors.foreground",
    );
    expect(bodyCheck).toBeDefined();
    expect(bodyCheck?.pass).toBe(false);
    expect(bodyCheck?.ratio).toBeLessThan(4.5);
    expect(inspection.checkReport.findings.some((f) => f.code === "CONTRAST_FAIL")).toBe(true);
  });

  it("returns structured refusal details when a page draft fails schema validation", () => {
    const sqlite = new SqliteD1();
    const service = new StudioService({ db: sqlite.asD1() });

    const liveFiles = validSiteFiles();
    const brokenPageDraft = validSiteFiles({
      "content/pages/home.json": JSON.stringify(
        {
          schemaVersion: 1,
          title: "Harbor Electric",
          description: "Valid description that is long enough to satisfy meta length rules.",
          sections: [],
        },
        null,
        2,
      ),
    });

    const inspection = service.inspectDraft(brokenPageDraft, liveFiles);
    expect(inspection.valid).toBe(false);
    expect(inspection.error).toBeTruthy();
    expect(inspection.jsonPath).toBe("sections");
    expect(inspection.errorPath).toBe("content/pages/home.json");
  });
});

describe("Studio HTML pages", () => {
  it("renders passkey login page with safe escaping, sanitized returnTo, and valid JS", () => {
    const xssName = `Acme </script><script>alert("xss")</script> & Co`;
    const html = renderStudioLoginPage({
      siteName: xssName,
      returnTo: "//evil.example/steal",
    });

    expect(html).toContain("Lesto Design Studio");
    expect(html).toContain("/api/studio/auth/options");
    expect(html).toContain("/api/studio/auth/verify");
    expect(html).toContain("Sign in with Passkey");

    // XSS in siteName is escaped
    expect(html).not.toContain('<script>alert("xss")</script>');
    expect(html).toContain("&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;");

    // Unsafe protocol-relative returnTo is replaced with /studio
    expect(html).toContain('"returnTo":"/studio"');
    expect(html).not.toContain("evil.example");

    // Zero external resources
    expect(html).not.toMatch(/https?:\/\/cdn|fonts\.googleapis\.com/i);

    // Inline script compiles cleanly
    const script = extractModuleScript(html);
    expect(script.length).toBeGreaterThan(100);
    expect(() => new Function(script)).not.toThrow();
  });

  it("renders studio app page with viewport switcher, token studio, WCAG badges, block palette, stage modal, and XSS escaping", () => {
    const xssSite = `Harbor </script><img src=x onerror=alert(1)>`;
    const html = renderStudioAppPage({
      siteName: xssSite,
      productionUrl: "https://harbor.example",
      planId: "0123456789abcdef0123456789abcdef",
      demoMode: true,
    });

    // Core UI chrome & features
    expect(html).toContain("Mobile 390");
    expect(html).toContain("Desktop 1440");
    expect(html).toContain("Dual");
    expect(html).toContain("Stage Preview &amp; Approve");
    expect(html).toContain('id="wcag-badges"');
    expect(html).toContain('id="kit-grid"');
    expect(html).toContain('id="token-colors"');
    expect(html).toContain('id="block-palette"');
    expect(html).toContain('id="stage-modal"');
    expect(html).toContain("Approve with Passkey now");
    expect(html).toContain("/review/0123456789abcdef0123456789abcdef");

    // All 11 section types present in block palette templates
    for (const sectionType of [
      "hero",
      "intro",
      "services",
      "proof-band",
      "reviews",
      "values",
      "logos",
      "faq",
      "cta-band",
      "contact",
      "prose",
    ]) {
      expect(html).toContain(`type: "${sectionType}"`);
    }

    // All 4 art-direction kits embedded in bootstrap JSON
    for (const kit of [
      "craft-trades",
      "editorial-studio",
      "architectural-brutalist",
      "modern-atelier",
    ]) {
      expect(html).toContain(`"${kit}"`);
    }

    // XSS escaped in HTML and neutralized inside <script type="application/json">
    expect(html).not.toContain("<img src=x onerror=alert(1)>");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    const bootMatch = html.match(
      /<script id="studio-bootstrap" type="application\/json">([\s\S]*?)<\/script>/,
    );
    expect(bootMatch?.[1]).toBeDefined();
    expect(bootMatch?.[1]).not.toContain("</script>");
    expect(bootMatch?.[1]).toContain("\\u003c/script>");
    const parsedBoot = JSON.parse(bootMatch?.[1] ?? "{}") as {
      siteName: string;
      demoMode: boolean;
    };
    expect(parsedBoot.siteName).toBe(xssSite);
    expect(parsedBoot.demoMode).toBe(true);

    // Zero external resources
    expect(html).not.toMatch(/https?:\/\/cdn|fonts\.googleapis\.com/i);

    // Inline module script compiles cleanly
    const script = extractModuleScript(html);
    expect(script.length).toBeGreaterThan(500);
    expect(() => new Function(script)).not.toThrow();
  });
});
