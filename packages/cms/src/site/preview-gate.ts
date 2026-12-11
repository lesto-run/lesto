// Preview gate for the site Worker: a version's own preview address needs a token signed for that exact version;
// the production address is never gated.
export const PREVIEW_PARAM = "preview";
export const PREVIEW_COOKIE = "owner_preview";

export interface PreviewEnv {
  readonly SITE_HOST: string;
  readonly PREVIEW_SECRET: string;
  readonly CF_VERSION_METADATA?: { readonly id: string };
}

function base64url(bytes: ArrayBuffer): string {
  let binary = "";
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

async function hmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
}

async function signature(secret: string, versionId: string, expiresAt: number): Promise<string> {
  return base64url(
    await crypto.subtle.sign(
      "HMAC",
      await hmacKey(secret),
      new TextEncoder().encode(`${versionId}.${expiresAt}`),
    ),
  );
}

function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let index = 0; index < a.length; index += 1)
    difference |= a.charCodeAt(index) ^ b.charCodeAt(index);
  return difference === 0;
}

export function isPreviewHost(hostname: string, siteHost: string): boolean {
  const host = hostname.replace(/\.$/, "").toLowerCase();
  const site = siteHost.toLowerCase();
  return host !== site && host.endsWith(`-${site}`);
}

export async function verifyPreviewToken(
  secret: string,
  versionId: string | undefined,
  token: string | null,
  now: number,
): Promise<boolean> {
  if (secret === "" || versionId === undefined || token === null) return false;
  const [tokenVersion, expiresText, presented] = token.split(".");
  const expiresAt = Number(expiresText);
  if (
    tokenVersion !== versionId ||
    !Number.isFinite(expiresAt) ||
    expiresAt <= now ||
    presented === undefined
  )
    return false;
  return sameText(presented, await signature(secret, versionId, expiresAt));
}

function cookieValue(request: Request, name: string): string | null {
  const pair = (request.headers.get("cookie") ?? "")
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${name}=`));
  return pair === undefined ? null : pair.slice(name.length + 1);
}

export async function previewGate(
  request: Request,
  env: PreviewEnv,
  now: number,
): Promise<Response | null> {
  const url = new URL(request.url);
  if (!isPreviewHost(url.hostname, env.SITE_HOST)) return null;
  const versionId = env.CF_VERSION_METADATA?.id;
  const linkToken = url.searchParams.get(PREVIEW_PARAM);
  const linkIsValid = await verifyPreviewToken(env.PREVIEW_SECRET, versionId, linkToken, now);
  const cookieIsValid =
    !linkIsValid &&
    (await verifyPreviewToken(
      env.PREVIEW_SECRET,
      versionId,
      cookieValue(request, PREVIEW_COOKIE),
      now,
    ));
  if (!linkIsValid && !cookieIsValid) {
    return new Response(
      "This preview is private, or its link expired. Reload your review page and tap See the preview again.",
      {
        status: 403,
        headers: {
          "content-type": "text/plain; charset=utf-8",
          "x-robots-tag": "noindex, nofollow",
          "cache-control": "no-store",
        },
      },
    );
  }
  if (!linkIsValid || linkToken === null) return null;
  url.searchParams.delete(PREVIEW_PARAM);
  const maxAge = Math.max(0, Math.floor((Number(linkToken.split(".")[1]) - now) / 1000));
  return new Response(null, {
    status: 302,
    headers: {
      location: url.pathname + url.search,
      "set-cookie": `${PREVIEW_COOKIE}=${linkToken}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`,
      "cache-control": "no-store",
    },
  });
}
