// Public keys for module packages (base64, raw Ed25519). A module is only installed when its package is signed with one
// of these keys. The private keys are not on the hub: somebody who takes over the hub can't publish a module.
// The owner of a server can trust other keys with PACKAGE_PUBLIC_KEYS in the server's config file (comma separated).
export const TRUSTED_PACKAGE_KEYS = Object.freeze([]);

export function packageKeys(configured = process.env.PACKAGE_PUBLIC_KEYS) {
  const own = String(configured || "").split(/[\s,]+/).filter((k) => /^[A-Za-z0-9+/]{43}=$/.test(k));
  return own.length ? own : [...TRUSTED_PACKAGE_KEYS];
}
