import pino from "pino";

const level = process.env.LOG_LEVEL || (process.env.NODE_ENV === "test" ? "silent" : "info");

// Never log cookies, auth headers, seeds, secrets or WebAuthn private material.
export const logger = pino({
  level,
  base: { app: "xrpl-tools" },
  redact: {
    paths: [
      "req.headers.cookie",
      "req.headers.authorization",
      "req.headers['x-csrf-token']",
      "*.seed",
      "*.secret",
      "*.api_secret",
      "*.password",
      "*.value_json",
      "*.signed_tx_blob"
    ],
    censor: "[redacted]"
  }
});
