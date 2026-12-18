import test from "node:test";
import assert from "node:assert/strict";
import { createXamanRequests, xamanWaiting, XAMAN_BUSY_MESSAGE } from "../src/providers/xaman_requests.js";

const UUID = "00000000-0000-4000-8000-000000000001";

// A fake Xaman: API calls are counted, WebSockets and timers are driven by the test. Nothing goes out.
function setup(options = {}, { socketFails = false, greet = true } = {}) {
  let time = 1_000_000;
  let timers = [];
  const state = { answer: { meta: { resolved: false } }, gets: 0, created: null, sockets: [] };
  const client = {
    payload: {
      create: async (body) => { state.created = body; return { uuid: UUID, refs: {} }; },
      get: async () => {
        state.gets += 1;
        if (state.answer instanceof Error) throw state.answer;
        return state.answer;
      },
      cancel: async () => ({ result: { cancelled: true } })
    }
  };
  const openSocket = async (url) => {
    if (socketFails) throw new Error("no connection");
    const socket = { url, closed: false, handlers: {} };
    socket.api = {
      onMessage: (fn) => { socket.handlers.message = fn; if (greet) fn(JSON.stringify({ message: "Welcome" })); },
      onClose: (fn) => { socket.handlers.close = fn; },
      close: () => { if (!socket.closed) { socket.closed = true; socket.handlers.close?.(); } }
    };
    socket.send = (message) => socket.handlers.message?.(JSON.stringify(message));
    socket.drop = () => socket.api.close();
    state.sockets.push(socket);
    return socket.api;
  };
  const setTimer = (fn, ms) => { timers.push({ at: time + ms, fn }); };
  const xaman = createXamanRequests(client, { now: () => time, openSocket, setTimer, ...options });
  const wait = (ms) => {
    time += ms;
    const due = timers.filter((t) => t.at <= time);
    timers = timers.filter((t) => t.at > time);
    due.forEach((t) => t.fn());
  };
  const socket = () => state.sockets.at(-1);
  return { xaman, state, wait, socket };
}

const poll = async (ctx, seconds, opts) => {
  let last;
  for (let i = 0; i < seconds; i += 3) { ctx.wait(3_000); last = await ctx.xaman.payload.get(UUID, opts); }
  return last;
};

test("every request expires after one minute and is followed by WebSocket", async () => {
  const { xaman, state, socket } = setup();
  await xaman.payload.create({ txjson: { TransactionType: "SignIn" } });
  assert.deepEqual(state.created, { txjson: { TransactionType: "SignIn" }, options: { expire: 1 } });
  assert.equal(socket().url, `wss://xumm.app/sign/${UUID}`);
});

test("while a request waits, Xaman's API is not asked at all", async () => {
  const ctx = setup();
  await ctx.xaman.payload.create({ txjson: {} });
  const waiting = await poll(ctx, 57);
  assert.equal(xamanWaiting(waiting).status, "pending");
  const result = await poll(ctx, 9);
  assert.equal(ctx.state.gets, 0);
  assert.equal(xamanWaiting(result).status, "timeout");
  assert.equal(result.timeout.opened, false);
  assert.ok(ctx.socket().closed, "the WebSocket is closed after the minute");
  assert.equal(ctx.xaman.openSockets(), 0);
  ctx.wait(20_000);
  await ctx.xaman.payload.get(UUID, { check: true });
  assert.equal(ctx.state.gets, 0, "a request nobody opened is dead");
});

test("Xaman's expired message ends a request nobody opened", async () => {
  const ctx = setup();
  await ctx.xaman.payload.create({ txjson: {} });
  ctx.wait(59_000);
  ctx.socket().send({ expired: true });
  const result = await ctx.xaman.payload.get(UUID);
  assert.equal(result.timeout.opened, false);
  assert.equal(ctx.state.gets, 0);
  assert.equal(ctx.state.sockets.length, 1);
});

test("a signed request costs one call, shared by all tabs", async () => {
  const ctx = setup();
  await ctx.xaman.payload.create({ txjson: {} });
  await poll(ctx, 9);
  ctx.socket().send({ opened: true });
  assert.equal((await ctx.xaman.payload.get(UUID)).meta.app_opened, true);
  ctx.socket().send({ signed: true, txid: "AB" });
  assert.ok(ctx.socket().closed);
  ctx.state.answer = { meta: { resolved: true, signed: true }, response: { txid: "AB", dispatched_result: "tesSUCCESS" } };
  const results = await Promise.all([1, 2, 3, 4, 5].map(() => ctx.xaman.payload.get(UUID)));
  assert.equal(results[4].response.txid, "AB");
  await poll(ctx, 300);
  assert.equal(ctx.state.gets, 1);
});

test("a declined request costs one call", async () => {
  const ctx = setup();
  await ctx.xaman.payload.create({ txjson: {} });
  ctx.socket().send({ signed: false });
  ctx.state.answer = { meta: { resolved: true, signed: false } };
  assert.equal((await poll(ctx, 60)).meta.signed, false);
  assert.equal(ctx.state.gets, 1);
});

test("a signed result without the ledger answer is read again, a few times only", async () => {
  const ctx = setup();
  await ctx.xaman.payload.create({ txjson: {} });
  ctx.socket().send({ signed: true });
  ctx.state.answer = { meta: { resolved: true, signed: true }, response: { txid: "AB" } };
  await poll(ctx, 600);
  assert.equal(ctx.state.gets, 11);
});

test("a request opened before the timeout is still followed, and the check costs a call only once signed", async () => {
  const ctx = setup();
  await ctx.xaman.payload.create({ txjson: {} });
  ctx.socket().send({ opened: true });
  const waiting = await poll(ctx, 66);
  assert.equal(waiting.timeout.opened, true);
  assert.equal(ctx.socket().closed, false);
  ctx.wait(15_000);
  assert.ok((await ctx.xaman.payload.get(UUID, { check: true })).timeout);
  assert.equal(ctx.state.gets, 0);
  ctx.socket().send({ signed: true });
  ctx.state.answer = { meta: { resolved: true, signed: true }, response: { txid: "CD", dispatched_result: "tesSUCCESS" } };
  const result = await ctx.xaman.payload.get(UUID, { check: true });
  assert.equal(result.response.txid, "CD");
  assert.equal(ctx.state.gets, 1);
});

test("an opened request is followed for 15 minutes, then the WebSocket closes", async () => {
  const ctx = setup();
  await ctx.xaman.payload.create({ txjson: {} });
  ctx.socket().send({ opened: true });
  ctx.wait(15 * 60_000);
  assert.ok(ctx.socket().closed);
  assert.equal(ctx.xaman.openSockets(), 0);
});

test("without a WebSocket the API is asked every 10 seconds at most, and stops after the minute", async () => {
  const ctx = setup({}, { socketFails: true });
  await ctx.xaman.payload.create({ txjson: {} });
  const result = await poll(ctx, 90);
  assert.ok(ctx.state.gets <= 7, `${ctx.state.gets} calls`);
  assert.equal(result.timeout.opened, false);
});

test("a lost WebSocket is opened again a few times, then polling takes over", async () => {
  const ctx = setup();
  await ctx.xaman.payload.create({ txjson: {} });
  ctx.socket().drop();
  ctx.wait(3_000);
  await ctx.xaman.payload.get(UUID);
  assert.equal(ctx.state.sockets.length, 2);
  ctx.socket().drop();
  ctx.wait(3_000);
  await ctx.xaman.payload.get(UUID);
  ctx.socket().drop();
  await poll(ctx, 30);
  assert.equal(ctx.state.sockets.length, 3);
  assert.ok(ctx.state.gets >= 1 && ctx.state.gets <= 4, `${ctx.state.gets} calls`);
});

test("checks by hand without a WebSocket are limited", async () => {
  const ctx = setup({}, { socketFails: true });
  await ctx.xaman.payload.create({ txjson: {} });
  ctx.state.answer = { meta: { resolved: false, app_opened: true } };
  await poll(ctx, 66);
  const calls = ctx.state.gets;
  for (let i = 0; i < 60; i += 1) { ctx.wait(1_000); await ctx.xaman.payload.get(UUID, { check: true }); }
  assert.ok(ctx.state.gets - calls <= 6, `${ctx.state.gets - calls} checks`);
});

test("after a refusal all calls pause, also new requests", async () => {
  const paused = [];
  const ctx = setup({ onPause: (info) => paused.push(info) }, { socketFails: true });
  await ctx.xaman.payload.create({ txjson: {} });
  ctx.state.answer = new Error("Error code 429, see XUMM Dev Console, reference: x");
  await poll(ctx, 57);
  assert.equal(ctx.state.gets, 1);
  assert.equal(paused.length, 1);
  await assert.rejects(ctx.xaman.payload.create({ txjson: {} }), { message: XAMAN_BUSY_MESSAGE });
  const result = await poll(ctx, 9);
  assert.equal(result.timeout.opened, true, "without an answer we don't claim that nothing was sent");
});

test("after a restart an old request is asked once", async () => {
  const ctx = setup();
  ctx.state.answer = { meta: { resolved: false, expired: true } };
  assert.equal((await ctx.xaman.payload.get(UUID)).timeout.opened, false);
  await poll(ctx, 300);
  assert.equal(ctx.state.gets, 1);
  assert.equal(ctx.state.sockets.length, 0);
});

test("after a restart a waiting request is asked once, then followed by WebSocket", async () => {
  const ctx = setup();
  ctx.state.answer = { meta: { resolved: false }, payload: { created_at: new Date(1_000_000 - 20_000).toISOString() } };
  await ctx.xaman.payload.get(UUID);
  await poll(ctx, 30);
  assert.equal(ctx.state.gets, 1);
  assert.equal(ctx.state.sockets.length, 1);
});

test("the app never sends more calls per minute than its share", async () => {
  const ctx = setup({ callsPerMinute: 20 });
  for (let i = 0; i < 200; i += 1) {
    await ctx.xaman.payload.get(UUID.slice(0, -3) + String(i).padStart(3, "0"));
  }
  assert.equal(ctx.state.gets, 20);
  await assert.rejects(ctx.xaman.payload.get("../ping"));
});

test("the number of open WebSockets is capped", async () => {
  const ctx = setup({ maxSockets: 2 });
  let n = 0;
  for (let i = 0; i < 5; i += 1) {
    n += 1;
    await ctx.xaman.payload.get(UUID.slice(0, -3) + String(n).padStart(3, "0"));
  }
  assert.ok(ctx.xaman.openSockets() <= 2);
});

test("a socket that never connected does not count: one last look at the end", async () => {
  const ctx = setup({}, { greet: false });
  await ctx.xaman.payload.create({ txjson: {} });
  await poll(ctx, 57);
  assert.equal(ctx.state.gets, 0);
  ctx.state.answer = { meta: { resolved: false, app_opened: true } };
  const result = await poll(ctx, 9);
  assert.equal(ctx.state.gets, 1);
  assert.equal(result.timeout.opened, true, "the last look found that it was opened");
});
