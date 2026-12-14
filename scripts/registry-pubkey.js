// Prints the public key of this registry hub (REGISTRY_HUB=1), for installations to trust.
//   ENV_FILE=/etc/xrpl-tools/env node scripts/registry-pubkey.js [--plain]
// Exit codes: 0 printed, 2 not a hub, 1 error.
const { getEnv } = await import("../src/config/env.js");
try {
  getEnv();
} catch (err) {
  console.error(err.message);
  process.exit(1);
}
const { hubIdentity } = await import("../src/registry/hub.js");
const id = hubIdentity();
if (!id) {
  console.error("This install is not a registry hub (REGISTRY_HUB is not 1).");
  process.exit(2);
}
if (process.argv.includes("--plain")) console.log(id.publicKey);
else console.log(`public key: ${id.publicKey}\nkey id:     ${id.keyId}`);
