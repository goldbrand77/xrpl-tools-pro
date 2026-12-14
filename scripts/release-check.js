// Print the commit a release tag must have, from the hub's signed release list (R-402).
// Used by `xrpl-tools update` and the root updater before they install anything.
//   node scripts/release-check.js vX.Y.Z
// Exit 0: commit printed. Exit 3: the tag is not in the signed list. Exit 1: the list could not be read.
const tag = process.argv[2] || "";
if (!/^v\d{1,4}\.\d{1,4}\.\d{1,4}(-rc\.\d{1,4})?$/.test(tag)) {
  console.error("usage: release-check.js vX.Y.Z");
  process.exit(1);
}
process.env.LOG_LEVEL ??= "silent";

const { refreshReleases } = await import("../src/registry/updates.js");
const { query, closePool } = await import("../src/db/mysql.js");
const { closeRedis } = await import("../src/db/redis.js");
const { validateReleasesDocument } = await import("../src/registry/releases.js");

let code = 1;
try {
  // Fresh copy when the hub answers; otherwise the last list that passed verification.
  const fresh = await refreshReleases();
  const rows = await query("SELECT document FROM registry_cache WHERE id = 2");
  if (!rows[0]?.document) throw new Error(fresh.error || "no release list available");
  const { releases } = validateReleasesDocument(JSON.parse(rows[0].document));
  const rel = releases.find((r) => r.tag === tag);
  if (rel) {
    console.log(rel.commit);
    code = 0;
  } else {
    console.error(`${tag} is not in the signed release list${fresh.ok ? "" : ` (hub: ${fresh.error}; using the last verified list)`}`);
    code = 3;
  }
} catch (err) {
  console.error(`release list unavailable: ${err.message}`);
} finally {
  await Promise.allSettled([closePool(), closeRedis()]);
}
process.exit(code);
