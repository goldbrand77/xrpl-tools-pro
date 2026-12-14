// Ed25519 signing of the registry document (Sprint 2, IN-301).
// The hub signs the exact JSON string it serves; installations verify that string before parsing it,
// so no canonical-JSON rules are needed.
import crypto from "node:crypto";

const SPKI_ED25519_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

export function keyIdFor(publicKeyB64) {
  return crypto.createHash("sha256").update(Buffer.from(publicKeyB64, "base64")).digest("hex").slice(0, 16);
}

/** New key pair. privateKey: base64 PKCS#8 DER (goes into REGISTRY_SIGNING_KEY). publicKey: base64 raw 32 bytes. */
export function generateRegistryKeyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const pubRaw = publicKey.export({ format: "der", type: "spki" }).subarray(SPKI_ED25519_PREFIX.length);
  const pub = pubRaw.toString("base64");
  return { privateKey: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"), publicKey: pub, keyId: keyIdFor(pub) };
}

function privateKeyObject(privateKeyB64) {
  return crypto.createPrivateKey({ key: Buffer.from(privateKeyB64, "base64"), format: "der", type: "pkcs8" });
}

function publicKeyObject(publicKeyB64) {
  const raw = Buffer.from(String(publicKeyB64 || ""), "base64");
  if (raw.length !== 32) throw new Error("registry public key must be 32 bytes (base64)");
  return crypto.createPublicKey({ key: Buffer.concat([SPKI_ED25519_PREFIX, raw]), format: "der", type: "spki" });
}

export function publicKeyFromPrivate(privateKeyB64) {
  const pub = crypto.createPublicKey(privateKeyObject(privateKeyB64));
  return pub.export({ format: "der", type: "spki" }).subarray(SPKI_ED25519_PREFIX.length).toString("base64");
}

export function signDocument(documentString, privateKeyB64) {
  return crypto.sign(null, Buffer.from(documentString, "utf8"), privateKeyObject(privateKeyB64)).toString("base64");
}

export function verifyDocument(documentString, signatureB64, publicKeyB64) {
  try {
    const sig = Buffer.from(String(signatureB64 || ""), "base64");
    if (sig.length !== 64) return false;
    return crypto.verify(null, Buffer.from(String(documentString), "utf8"), publicKeyObject(publicKeyB64), sig);
  } catch {
    return false;
  }
}
