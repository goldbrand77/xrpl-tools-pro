// New Ed25519 key pair for a registry hub. Put REGISTRY_SIGNING_KEY into the hub's env file (secret)
// and publish the public key (installations trust it via src/registry/trusted_keys.js or the admin panel).
import { generateRegistryKeyPair } from "../src/registry/sign.js";
const { privateKey, publicKey, keyId } = generateRegistryKeyPair();
if (process.argv.includes("--env")) {
  console.log(`REGISTRY_SIGNING_KEY=${privateKey}`);
} else {
  console.log(`REGISTRY_SIGNING_KEY=${privateKey}`);
  console.log(`# public key (key id ${keyId}): ${publicKey}`);
}
