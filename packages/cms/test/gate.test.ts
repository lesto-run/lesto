import assert from "node:assert/strict";
import { test } from "vitest";

import { gateRefusal, type GateRequest } from "../src/gate";
import { sha256Hex } from "../src/passkey";

const ORIGIN = "https://control.example.test";
const SETUP_SECRET = "setup-secret-value";
const CONFIG = { origin: ORIGIN, setupSecretSha256: sha256Hex(SETUP_SECRET) };

function request(overrides: Partial<GateRequest>): GateRequest {
  return {
    method: "GET",
    pathname: "/review/x",
    host: "control.example.test",
    origin: null,
    contentType: null,
    authorization: null,
    ...overrides,
  };
}

test("a request for another host is refused", () => {
  assert.equal(gateRefusal(request({ host: "evil.example" }), CONFIG)?.status, 421);
  assert.equal(gateRefusal(request({ host: null }), CONFIG)?.status, 421);
});

test("POST bodies must be JSON, which stops plain HTML form posts", () => {
  const approve = request({
    method: "POST",
    pathname: "/api/plans/x/approve/verify",
    origin: ORIGIN,
  });
  assert.equal(gateRefusal({ ...approve, contentType: "text/plain" }, CONFIG)?.status, 415);
  assert.equal(
    gateRefusal({ ...approve, contentType: "application/x-www-form-urlencoded" }, CONFIG)?.status,
    415,
  );
});

test("review, sign-in and passkey POSTs must come from the control plane's own pages", () => {
  for (const pathname of [
    "/api/plans/x/approve/verify",
    "/api/oauth/x/verify",
    "/api/setup/verify",
  ]) {
    const post = request({ method: "POST", pathname, contentType: "application/json" });
    assert.equal(gateRefusal({ ...post, origin: ORIGIN }, CONFIG), null, pathname);
    assert.equal(gateRefusal(post, CONFIG)?.status, 403, pathname);
    assert.equal(
      gateRefusal({ ...post, origin: "https://evil.example" }, CONFIG)?.status,
      403,
      pathname,
    );
  }
});

test("admin routes need the setup secret", () => {
  const admin = request({
    method: "POST",
    pathname: "/admin/bootstrap",
    contentType: "application/json",
  });
  assert.equal(gateRefusal({ ...admin, authorization: `Bearer ${SETUP_SECRET}` }, CONFIG), null);
  assert.equal(gateRefusal(admin, CONFIG)?.status, 401);
  assert.equal(gateRefusal({ ...admin, authorization: "Bearer wrong" }, CONFIG)?.status, 401);
  assert.equal(
    gateRefusal({ ...admin, authorization: "Bearer " }, { ...CONFIG, setupSecretSha256: "" })
      ?.status,
    401,
  );
  assert.equal(
    gateRefusal(
      { ...admin, authorization: `Bearer ${SETUP_SECRET}` },
      { ...CONFIG, setupSecretSha256: null },
    )?.status,
    401,
  );
});

test("the stored hash is never accepted as the secret itself", () => {
  const admin = request({
    method: "POST",
    pathname: "/admin/bootstrap",
    contentType: "application/json",
  });
  assert.equal(
    gateRefusal({ ...admin, authorization: `Bearer ${CONFIG.setupSecretSha256}` }, CONFIG)?.status,
    401,
  );
});
