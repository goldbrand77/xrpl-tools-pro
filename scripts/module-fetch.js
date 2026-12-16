// Download one module package from the hub and write it to standard output. Runs as the app's user, started by the root
// updater (scripts/module-updater.js) or scripts/dev.js:   node scripts/module-fetch.js ID VERSION
// The hub's signed module list names version and checksum; a package that differs is not passed on. The package's own
// signature is checked afterwards by the updater, which trusts neither this script nor the hub.
process.env.LOG_LEVEL = "silent"; // standard output carries the package
const [id = "", version = ""] = process.argv.slice(2);
const { MODULE_ID_RE, MODULE_VERSION_RE, MAX_PACKAGE_BYTES, sha256 } = await import("../src/modules/package.js");
const { getModules } = await import("../src/registry/client.js");
const { closePool } = await import("../src/db/mysql.js");
const { closeRedis } = await import("../src/db/redis.js");

async function main() {
  if (!MODULE_ID_RE.test(id) || !MODULE_VERSION_RE.test(version)) throw new Error("module or version not valid");
  const list = await getModules({ force: true });
  const p = list.modules.find((m) => m.id === id)?.package;
  if (!p) throw new Error(`the module hub does not offer this module${list.lastError ? ` (${list.lastError})` : ""}`);
  if (p.version !== version) throw new Error(`the module hub offers version ${p.version}, not ${version}`);
  if (!/\/registry\/modules\/?$/.test(list.url)) throw new Error("the address of the module hub does not end in /registry/modules");
  const url = list.url.replace(/\/registry\/modules\/?$/, `/registry/packages/${id}/${version}`);
  const res = await fetch(url, { signal: AbortSignal.timeout(60_000), redirect: "error" }).catch(() => { throw new Error("the module hub could not be reached"); });
  if (!res.ok) throw new Error(`the module hub answered with ${res.status}`);
  const chunks = [];
  let size = 0;
  for await (const c of res.body) {
    size += c.length;
    if (size > MAX_PACKAGE_BYTES) throw new Error("package is too large");
    chunks.push(c);
  }
  const data = Buffer.concat(chunks);
  if (sha256(data) !== p.sha256) throw new Error("the package differs from the one in the signed module list");
  await new Promise((resolve, reject) => process.stdout.write(data, (err) => (err ? reject(err) : resolve())));
}

let code = 0;
try {
  await main();
} catch (err) {
  console.error(err.message);
  code = 1;
}
await Promise.allSettled([closePool(), closeRedis()]);
process.exit(code);
