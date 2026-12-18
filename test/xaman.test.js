// Xaman sign requests: valid for 60 seconds, then Xaman is not asked any more. Xaman itself is replaced, nothing leaves the test.
import { test, before, after, describe, mock } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resetDatabase, newAgent, teardown } from "./helpers/setup.js";
import { saveGroup } from "../src/services/settings.js";
import { advanceRequest } from "../src/services/wallet_requests.js";
import * as xaman from "../src/providers/xaman.js";
import { createXamanRequests, XAMAN_BUSY_MESSAGE } from "../src/providers/xaman_requests.js";

const { Payload } = createRequire(import.meta.url)("xumm-sdk/dist/src/Payload.js");
const KEY = "00000000-0000-4000-8000-000000000000";
const TX = { TransactionType: "Payment", Account: "rA", LastLedgerSequence: 300 };
let answer; // what Xaman says
let gets = 0;
let created;
let count = 0;

mock.method(Payload.prototype, "create", async (body) => {
  created = body;
  count += 1;
  return { uuid: `00000000-0000-4000-8000-${String(count).padStart(12, "0")}`, refs: { qr_png: "qr" }, next: { always: "x" } };
});
mock.method(Payload.prototype, "get", async () => { gets += 1; return answer; });

const waiting = (type, meta = {}) => ({ meta: { resolved: false, ...meta }, payload: { tx_type: type }, response: {} });
const later = (sec) => mock.timers.tick(sec * 1000);

before(async () => {
  await resetDatabase();
  await saveGroup("xaman", { "xaman.enabled": "1", "xaman.api_key": KEY, "xaman.api_secret": KEY }, { actor: "t" });
  mock.timers.enable({ apis: ["Date"], now: Date.now() });
});
after(async () => {
  mock.timers.reset();
  await teardown();
});

describe("sign-in", () => {
  test("ends after 60 seconds, however long the page stays open", async () => {
    const agent = await newAgent();
    answer = waiting("SignIn");
    const start = await agent.postJson("/api/v1/connect/xaman");
    assert.equal(start.status, 200);
    assert.equal(created.options.expire, 1);
    const url = `/api/v1/connect/xaman/${start.body.uuid}`;
    gets = 0;
    later(3);
    assert.equal((await agent.get(url)).body.pending, true);
    later(60);
    assert.equal((await agent.get(url)).body.expired, true);
    const calls = gets;
    for (let i = 0; i < 20; i += 1) { later(3); await agent.get(url); }
    assert.equal(gets, calls);
  });
});

describe("transactions", () => {
  const kind = (found) => {
    const seen = { saved: null, finds: 0 };
    return {
      seen,
      save: async (row) => { seen.saved = row; },
      finish: async (row, status, extra) => ({ ...row, status, ...extra }),
      verify: async () => ({ state: "pending" }),
      find: async () => { seen.finds += 1; return found(); },
      mismatch: "x"
    };
  };
  const start = async () => {
    const out = await xaman.createTransaction(TX);
    return { provider: "XAMAN", status: "pending", xaman_uuid: out.uuid, expected: TX, start_ledger: 1, created_at: Date.now() + 3_600_000 };
  };

  test("never opened in Xaman: expired, nothing was sent", async () => {
    answer = waiting("Payment");
    const row = await start();
    later(63);
    const done = await advanceRequest(row, kind(() => ({ state: "pending" })));
    assert.equal(done.status, "expired");
    assert.equal(done.code, "PAYLOAD_EXPIRED");
  });

  test("opened before the timeout: the ledger is asked instead of Xaman", async () => {
    answer = waiting("Payment", { app_opened: true });
    let row = await start();
    let result = { state: "pending" };
    const k = kind(() => result);
    later(63);
    row = await advanceRequest(row, k);
    assert.equal(row.status, "pending");
    assert.equal(row.late, true);
    assert.equal(k.seen.saved.late, true);
    const calls = gets;
    later(5);
    row = await advanceRequest(row, k);
    result = { state: "success", hash: "B".repeat(64), ledger_index: 9 };
    later(5);
    row = await advanceRequest(row, k);
    assert.equal(row.status, "success");
    assert.equal(row.tx_hash, "B".repeat(64));
    assert.equal(gets, calls);
  });

  test("no answer from Xaman is not a failed payment", async () => {
    answer = null;
    const row = await start();
    later(3);
    assert.equal((await advanceRequest(row, kind(() => ({ state: "pending" })))).status, "pending");
  });
});

describe("limits for all requests to Xaman", () => {
  test("a refusal pauses everything, a limit per minute holds", async () => {
    let calls = 0;
    const paused = [];
    const refused = createXamanRequests({ payload: { get: async () => { calls += 1; throw new Error("Error code 429, see XUMM Dev Console"); } } }, { onPause: (i) => paused.push(i), socketUrl: process.env.XAMAN_SOCKET_URL });
    await refused.payload.get(KEY);
    await refused.payload.get(KEY.replace(/0$/, "1"));
    assert.equal(calls, 1);
    assert.equal(paused.length, 1);
    await assert.rejects(refused.payload.create({ txjson: {} }), { message: XAMAN_BUSY_MESSAGE });

    calls = 0;
    const many = createXamanRequests({ payload: { get: async () => { calls += 1; return waiting("SignIn"); } } }, { callsPerMinute: 50, socketUrl: process.env.XAMAN_SOCKET_URL });
    for (let i = 0; i < 100; i += 1) await many.payload.get(KEY.slice(0, -3) + String(i).padStart(3, "0"));
    assert.equal(calls, 50);
  });
});
