import { createHmac } from "node:crypto";

import { PREVIEW_LINK_TTL_MS } from "./config";

const PREVIEW_PARAM = "preview";

export function signPreviewToken(secret: string, versionId: string, expiresAt: number): string {
  const signature = createHmac("sha256", secret)
    .update(`${versionId}.${expiresAt}`)
    .digest("base64url");
  return `${versionId}.${expiresAt}.${signature}`;
}

export function signedPreviewLink(
  previewUrl: string,
  secret: string,
  versionId: string,
  now: number,
): string {
  const link = new URL(previewUrl);
  link.searchParams.set(
    PREVIEW_PARAM,
    signPreviewToken(secret, versionId, now + PREVIEW_LINK_TTL_MS),
  );
  return link.toString();
}
