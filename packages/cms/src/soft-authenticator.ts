import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";

const FLAG_USER_PRESENT = 0x01;
const FLAG_USER_VERIFIED = 0x04;

function b64url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

function coseP256PublicKey(x: Buffer, y: Buffer): Buffer {
  const COSE_MAP_OF_5 = 0xa5;
  const BYTES_32 = [0x58, 0x20];
  return Buffer.from([
    COSE_MAP_OF_5,
    0x01,
    0x02,
    0x03,
    0x26,
    0x20,
    0x01,
    0x21,
    ...BYTES_32,
    ...x,
    0x22,
    ...BYTES_32,
    ...y,
  ]);
}

export class SoftAuthenticator {
  readonly credentialId: string;
  readonly publicKeyCose: string;
  private readonly privateKey: KeyObject;
  private counter = 0;

  constructor() {
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const jwk = publicKey.export({ format: "jwk" });
    this.privateKey = privateKey;
    this.credentialId = b64url(randomBytes(16));
    this.publicKeyCose = b64url(
      coseP256PublicKey(
        Buffer.from(jwk.x ?? "", "base64url"),
        Buffer.from(jwk.y ?? "", "base64url"),
      ),
    );
  }

  register(input: { challenge: string; origin: string; rpId: string }): unknown {
    const FLAG_ATTESTED_CREDENTIAL = 0x40;
    const flags = FLAG_USER_PRESENT | FLAG_USER_VERIFIED | FLAG_ATTESTED_CREDENTIAL;
    const credentialId = Buffer.from(this.credentialId, "base64url");
    const credentialIdLength = Buffer.alloc(2);
    credentialIdLength.writeUInt16BE(credentialId.length);
    const authData = Buffer.concat([
      createHash("sha256").update(input.rpId).digest(),
      Buffer.from([flags]),
      Buffer.alloc(4),
      Buffer.alloc(16),
      credentialIdLength,
      credentialId,
      Buffer.from(this.publicKeyCose, "base64url"),
    ]);
    const authDataHeader =
      authData.length < 256
        ? Buffer.from([0x58, authData.length])
        : Buffer.from([0x59, authData.length >> 8, authData.length & 0xff]);
    const attestationObject = Buffer.concat([
      Buffer.from([
        0xa3,
        0x63,
        ...Buffer.from("fmt"),
        0x64,
        ...Buffer.from("none"),
        0x67,
        ...Buffer.from("attStmt"),
        0xa0,
        0x68,
        ...Buffer.from("authData"),
      ]),
      authDataHeader,
      authData,
    ]);
    const clientDataJSON = Buffer.from(
      JSON.stringify({
        type: "webauthn.create",
        challenge: input.challenge,
        origin: input.origin,
        crossOrigin: false,
      }),
    );
    return {
      id: this.credentialId,
      rawId: this.credentialId,
      type: "public-key",
      response: {
        attestationObject: b64url(attestationObject),
        clientDataJSON: b64url(clientDataJSON),
        transports: ["internal"],
      },
      clientExtensionResults: {},
    };
  }

  assert(input: {
    challenge: string;
    origin: string;
    rpId: string;
    userVerified?: boolean;
  }): unknown {
    this.counter += 1;
    const flags = FLAG_USER_PRESENT | (input.userVerified === false ? 0 : FLAG_USER_VERIFIED);
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(this.counter);
    const authenticatorData = Buffer.concat([
      createHash("sha256").update(input.rpId).digest(),
      Buffer.from([flags]),
      counter,
    ]);
    const clientDataJSON = Buffer.from(
      JSON.stringify({
        type: "webauthn.get",
        challenge: input.challenge,
        origin: input.origin,
        crossOrigin: false,
      }),
    );
    const signature = sign(
      "sha256",
      Buffer.concat([authenticatorData, createHash("sha256").update(clientDataJSON).digest()]),
      this.privateKey,
    );
    return {
      id: this.credentialId,
      rawId: this.credentialId,
      type: "public-key",
      response: {
        authenticatorData: b64url(authenticatorData),
        clientDataJSON: b64url(clientDataJSON),
        signature: b64url(signature),
      },
      clientExtensionResults: {},
    };
  }
}
