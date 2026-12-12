import { tokenMatchesHash } from "./passkey";

export const MCP_PATH = "/mcp";
export const ADMIN_PREFIX = "/admin/";
const JSON_TYPE = "application/json";
const BEARER_PREFIX = "Bearer ";

export interface GateRequest {
  readonly method: string;
  readonly pathname: string;
  readonly host: string | null;
  readonly origin: string | null;
  readonly contentType: string | null;
  readonly authorization: string | null;
}

export interface GateConfig {
  readonly origin: string;
  readonly setupSecretSha256: string | null;
}

export interface GateRefusal {
  readonly status: 401 | 403 | 415 | 421;
  readonly code: string;
  readonly message: string;
}

function bearer(authorization: string | null): string | null {
  return authorization !== null && authorization.startsWith(BEARER_PREFIX)
    ? authorization.slice(BEARER_PREFIX.length)
    : null;
}

function isJson(contentType: string | null): boolean {
  return contentType?.split(";")[0]?.trim().toLowerCase() === JSON_TYPE;
}

function isMultipart(contentType: string | null): boolean {
  return contentType?.split(";")[0]?.trim().toLowerCase() === "multipart/form-data";
}

function allowsMultipartUpload(pathname: string): boolean {
  return pathname === "/api/studio/upload" || pathname.startsWith("/upload/");
}

export function gateRequestOf(request: Request): GateRequest {
  return {
    method: request.method,
    pathname: new URL(request.url).pathname,
    host: request.headers.get("host"),
    origin: request.headers.get("origin"),
    contentType: request.headers.get("content-type"),
    authorization: request.headers.get("authorization"),
  };
}

export function gateRefusal(request: GateRequest, config: GateConfig): GateRefusal | null {
  const allowedHost = new URL(config.origin).host;
  if (request.host !== allowedHost) {
    return {
      status: 421,
      code: "HOST_NOT_ALLOWED",
      message: `Requests must use Host ${allowedHost}.`,
    };
  }
  const isPost = request.method === "POST" || request.method === "PUT";
  const validUpload = allowsMultipartUpload(request.pathname) && isMultipart(request.contentType);
  if (isPost && !isJson(request.contentType) && !validUpload) {
    return { status: 415, code: "JSON_REQUIRED", message: "POST bodies must be application/json." };
  }
  if (request.pathname.startsWith(ADMIN_PREFIX)) {
    const presented = bearer(request.authorization);
    if (presented === null || !tokenMatchesHash(presented, config.setupSecretSha256)) {
      return {
        status: 401,
        code: "SETUP_SECRET_REQUIRED",
        message: "Admin routes need the setup secret.",
      };
    }
    return null;
  }
  const isMutation = isPost || request.method === "DELETE";
  if (isMutation && request.origin !== config.origin) {
    return {
      status: 403,
      code: "ORIGIN_NOT_ALLOWED",
      message: "Review, sign-in and passkey requests must come from the control plane's own pages.",
    };
  }
  return null;
}
