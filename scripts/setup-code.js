// Prints a new one-time setup code while no admin exists (used by the installer and `xrpl-tools setup-code`).
//   ENV_FILE=/etc/xrpl-tools/env node scripts/setup-code.js
// Exit codes: 0 code printed, 2 setup already finished, 1 error.
const { getEnv } = await import("../src/config/env.js");
try {
  getEnv();
} catch (err) {
  console.error(err.message);
  process.exit(1);
}
const { issueSetupCode } = await import("../src/services/setup.js");
const { closePool } = await import("../src/db/mysql.js");
let exitCode = 0;
try {
  const { code, expiresAt } = await issueSetupCode();
  if (process.argv.includes("--plain")) console.log(code);
  else console.log(`Setup code: ${code}\nValid until: ${expiresAt.toISOString().replace("T", " ").slice(0, 16)} UTC`);
} catch (err) {
  if (err.code === "SETUP_CLOSED") {
    console.error("Setup is already finished: an admin exists. Manage admins in the admin panel (Admins).");
    exitCode = 2;
  } else {
    console.error(`Could not create a setup code: ${err.message}`);
    exitCode = 1;
  }
}
await closePool().catch(() => {});
process.exit(exitCode);
