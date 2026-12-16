// Public keys for module packages (base64, raw Ed25519). A module is only installed when its package is signed with one
// of these keys. The private keys are not on the hub: somebody who takes over the hub can't publish a module.
// The owner of a server can trust other keys with PACKAGE_PUBLIC_KEYS in the server's config file (comma separated).
export const TRUSTED_PACKAGE_KEYS = Object.freeze([
  "W4s7w2qrIOa4Ra/urhP/dDBmGHoFRJrCt+v6ZyY4Kaw=", // key id 40dc8701e0a6476f: signs the modules
  "mma1bwoOFSBdCZW7F2lS83i3wRG707H6st5NoLb1qlc=" // key id 88a1913de4df1c83: spare, kept offline, for the case that the first one is lost or stolen
]);

export function packageKeys(configured = process.env.PACKAGE_PUBLIC_KEYS) {
  const own = String(configured || "").split(/[\s,]+/).filter((k) => /^[A-Za-z0-9+/]{43}=$/.test(k));
  return own.length ? own : [...TRUSTED_PACKAGE_KEYS];
}
