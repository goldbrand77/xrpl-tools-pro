// Stand-in for OpenAI's sign-in (auth.openai.com): registration, code exchange with PKCE, rotating refresh tokens,
// signed ID tokens, revocation. `as` changes what the next sign-in does (who signs in, what is allowed, what is wrong).
import crypto from "node:crypto";
import http from "node:http";

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");

export async function startFakeChatgpt() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const other = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
  const state = { as: {}, codes: new Map(), refresh: null, access: null, requests: [], revoked: [], refreshes: 0, refreshError: null, expiresIn: 3600 };
  let n = 0;
  let url = "";

  const idToken = (c) => {
    const head = b64({ alg: "RS256", kid: "k1", typ: "JWT" });
    const body = b64({ iss: url, aud: c.client_id, sub: c.sub, email: c.email, nonce: c.nonce, iat: Date.now() / 1000, exp: Date.now() / 1000 + 3600, ...state.as.claims });
    return `${head}.${body}.${crypto.sign("RSA-SHA256", Buffer.from(`${head}.${body}`), state.as.forged ? other : privateKey).toString("base64url")}`;
  };
  const tokens = (c) => {
    state.access = `access-${++n}-${crypto.randomBytes(8).toString("hex")}`;
    state.refresh = `refresh-${n}-${crypto.randomBytes(8).toString("hex")}`;
    return { access_token: state.access, refresh_token: state.refresh, token_type: "Bearer", expires_in: state.expiresIn, scope: c.scope, earliest_refresh_at: 0 };
  };

  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => (raw += d));
    req.on("end", () => {
      const u = new URL(req.url, url);
      const f = Object.fromEntries(new URLSearchParams(raw));
      state.requests.push({ path: u.pathname, form: f });
      const json = (status, o) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(o));
      };
      if (u.pathname === "/.well-known/openid-configuration") return json(200, { issuer: url, jwks_uri: `${url}/.well-known/jwks.json`, revocation_endpoint: `${url}/api/accounts/oauth/revoke` });
      if (u.pathname === "/.well-known/jwks.json") return json(200, { keys: [{ ...publicKey.export({ format: "jwk" }), kid: "k1", use: "sig", alg: "RS256" }] });
      if (u.pathname === "/api/accounts/authorize") return res.writeHead(302, { location: state.signIn(u.href) }).end(); // signs in and allows at once
      if (u.pathname === "/api/accounts/oauth/revoke") {
        state.revoked.push(f.token);
        return res.writeHead(200).end();
      }
      if (u.pathname !== "/api/accounts/oauth/token") return json(404, {});
      if (f.resource !== "https://api.openai.com/v1") return json(400, { error: "invalid_target" });
      if (f.grant_type === "refresh_token") {
        state.refreshes++;
        if (state.refreshError) return json(400, { error: state.refreshError });
        if (f.refresh_token !== state.refresh) return json(400, { error: "refresh_token_reused" });
        return setTimeout(() => json(200, tokens({ scope: undefined })), 50);
      }
      const c = state.codes.get(f.code);
      state.codes.delete(f.code);
      const challenge = crypto.createHash("sha256").update(String(f.code_verifier)).digest("base64url");
      if (!c || challenge !== c.code_challenge || f.client_id !== c.client_id || f.redirect_uri !== c.redirect_uri) return json(400, { error: "invalid_grant" });
      return json(200, { ...tokens(c), id_token: idToken(c) });
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${server.address().port}`;

  /** What the person does in the browser: sign in, allow. Returns the address the browser is sent to. */
  state.signIn = (authorizeUrl) => {
    const q = Object.fromEntries(new URL(authorizeUrl).searchParams);
    if (state.as.error) return `${q.redirect_uri}?error=${state.as.error}&state=${q.state}`;
    const first = q.client_id === "dynamic_agent_client";
    const client_id = first ? `oaiapp_${++n}` : q.client_id;
    const code = crypto.randomBytes(12).toString("hex");
    const scope = state.as.scope || q.scope;
    state.codes.set(code, { ...q, client_id, scope, sub: state.as.sub || "user-1", email: state.as.email || "admin@example.test" });
    return `${q.redirect_uri}?${new URLSearchParams({ code, scope, state: q.state, ...(first ? { client_id } : {}) })}`;
  };
  return Object.assign(state, {
    url,
    stop: () => {
      server.close();
      server.closeAllConnections();
    }
  });
}
