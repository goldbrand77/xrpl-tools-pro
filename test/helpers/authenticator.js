// Minimal software WebAuthn authenticator (P-256, "none" attestation) for server-side tests.
// Produces the same JSON that @simplewebauthn/browser sends.
import crypto from "node:crypto";
import { isoCBOR, isoBase64URL } from "@simplewebauthn/server/helpers";

const b64u = (buf) => isoBase64URL.fromBuffer(new Uint8Array(buf));
const sha256 = (data) => crypto.createHash("sha256").update(data).digest();

export class SoftAuthenticator {
  constructor({ origin, rpId, userVerified = true }) {
    this.origin = origin;
    this.rpId = rpId;
    this.userVerified = userVerified;
    this.credentials = new Map(); // id(b64u) -> { privateKey, counter, userHandle }
  }

  flags({ attested = false } = {}) {
    let f = 0x01; // UP
    if (this.userVerified) f |= 0x04; // UV
    if (attested) f |= 0x40; // AT
    return f;
  }

  register(options) {
    const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
    const jwk = publicKey.export({ format: "jwk" });
    const credId = crypto.randomBytes(32);
    const cose = new Map([
      [1, 2],
      [3, -7],
      [-1, 1],
      [-2, new Uint8Array(Buffer.from(jwk.x, "base64url"))],
      [-3, new Uint8Array(Buffer.from(jwk.y, "base64url"))]
    ]);
    const coseBytes = isoCBOR.encode(cose);
    const authData = Buffer.concat([
      sha256(options.rp?.id || this.rpId),
      Buffer.from([this.flags({ attested: true })]),
      Buffer.from([0, 0, 0, 0]),
      Buffer.alloc(16), // AAGUID
      Buffer.from([credId.length >> 8, credId.length & 0xff]),
      credId,
      Buffer.from(coseBytes)
    ]);
    const clientData = Buffer.from(JSON.stringify({ type: "webauthn.create", challenge: options.challenge, origin: this.origin, crossOrigin: false }));
    const attestationObject = isoCBOR.encode(new Map([["fmt", "none"], ["attStmt", new Map()], ["authData", new Uint8Array(authData)]]));
    const id = b64u(credId);
    this.credentials.set(id, { privateKey, counter: 0, userHandle: options.user?.id });
    return {
      id,
      rawId: id,
      type: "public-key",
      response: { clientDataJSON: b64u(clientData), attestationObject: b64u(attestationObject), transports: ["internal"] },
      clientExtensionResults: {},
      authenticatorAttachment: "platform"
    };
  }

  /** Sign an assertion. credentialId optional: defaults to the first allowed / first known credential. */
  assert(options, credentialId) {
    const allowed = (options.allowCredentials || []).map((c) => c.id);
    const id = credentialId || allowed.find((a) => this.credentials.has(a)) || [...this.credentials.keys()][0];
    const cred = this.credentials.get(id);
    if (!cred) throw new Error("no credential");
    cred.counter += 1;
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(cred.counter);
    const authData = Buffer.concat([sha256(options.rpId || this.rpId), Buffer.from([this.flags()]), counter]);
    const clientData = Buffer.from(JSON.stringify({ type: "webauthn.get", challenge: options.challenge, origin: this.origin, crossOrigin: false }));
    const signature = crypto.sign("sha256", Buffer.concat([authData, sha256(clientData)]), cred.privateKey);
    return {
      id,
      rawId: id,
      type: "public-key",
      response: {
        clientDataJSON: b64u(clientData),
        authenticatorData: b64u(authData),
        signature: b64u(signature),
        userHandle: cred.userHandle
      },
      clientExtensionResults: {}
    };
  }
}
