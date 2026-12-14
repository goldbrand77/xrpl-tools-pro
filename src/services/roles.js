// Role model: role levels and the access flags derived from them.
// Root-stack rule (decision D9): everyone is `user`; wallets in env ADMIN_WALLETS are `admin`.
import { getEnv } from "../config/env.js";

export const ROLE_LEVELS = Object.freeze({
  guest: 0,
  user: 1,
  enterprise: 2,
  moderator: 3,
  admin: 4
});

export function normalizeOwnerRole(rawRole, connected = false) {
  if (!connected) return "guest";
  const role = String(rawRole || "").trim().toLowerCase();
  if (!role) return "user";
  if (role === "admin" || role === "superadmin") return "admin";
  if (role === "moderator" || role === "mod") return "moderator";
  if (role === "enterprise" || role === "business" || role === "pro") return "enterprise";
  if (role === "user" || role === "member") return "user";
  return "user";
}

export function isAdminWallet(walletAddress) {
  const addr = String(walletAddress || "").trim();
  return !!addr && getEnv().adminWallets.includes(addr);
}

/** Effective role: ADMIN_WALLETS wins; otherwise the stored user_account.role (default user). */
export function resolveRole(walletAddress, storedRole, connected = true) {
  if (!connected) return "guest";
  if (isAdminWallet(walletAddress)) return "admin";
  return normalizeOwnerRole(storedRole, true);
}

export function buildRoleAccess(rawRole, connected = false) {
  const role = normalizeOwnerRole(rawRole, connected);
  const level = ROLE_LEVELS[role] ?? ROLE_LEVELS.user;
  const hasAtLeast = (targetRole) => level >= (ROLE_LEVELS[targetRole] ?? ROLE_LEVELS.user);
  const isAdmin = hasAtLeast("admin");
  return {
    role,
    level,
    connected: !!connected,
    isGuest: role === "guest",
    isUser: role === "user",
    isEnterprise: hasAtLeast("enterprise"),
    isModerator: hasAtLeast("moderator"),
    isAdmin,
    nav: { showAdmin: isAdmin }
  };
}

/** JSON-safe version (no functions). */
export function publicAccess(access) {
  const { hasAtLeast, ...rest } = access;
  return rest;
}
