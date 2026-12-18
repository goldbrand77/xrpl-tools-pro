// Every request to Xaman runs through this wrapper.
// A request is valid for one minute. Its state comes from Xaman's WebSocket (wss://xumm.app/sign/<uuid>),
// so Xaman's API is not asked while a request waits: one call creates it, one call reads the signed result.
// Only without a WebSocket (no connection, or after a restart of our server) the API is asked, every 10 seconds at most.

export const XAMAN_REQUEST_MINUTES = 1;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const XAMAN_TIMEOUT_MESSAGE =
  "The Xaman request timed out after 60 seconds. Nothing was sent. Please start again.";
export const XAMAN_TIMEOUT_OPENED_MESSAGE =
  "We stopped waiting after 60 seconds. If you sign the open request in Xaman, it is still sent. Check the result before you start again.";
export const XAMAN_BUSY_MESSAGE = "Xaman is not available at the moment. Please try again in a few minutes.";

const errorCode = (err) => Number(/Error code (\d+)/.exec(String(err?.message || ""))?.[1] || 0);

// Xaman's WebSocket for one request, as { onMessage(fn), onClose(fn), close() }.
async function openXamanSocket(url) {
  const { default: WebSocket } = await import("ws");
  const socket = new WebSocket(url, { handshakeTimeout: 10_000 });
  return {
    onMessage: (fn) => socket.on("message", (data) => fn(String(data))),
    onClose: (fn) => {
      socket.on("error", () => {}); // "close" follows
      socket.on("close", fn);
    },
    close: () => { try { socket.terminate(); } catch {} }
  };
}

export function createXamanRequests(client, options = {}) {
  const {
    now = Date.now,
    requestMs = XAMAN_REQUEST_MINUTES * 60_000,
    graceMs = 2_000,
    pollGapMs = 10_000, // only without a WebSocket
    refreshGapMs = 2_500,
    checkGapMs = 10_000,
    maxChecks = 10,
    maxRefreshes = 10,
    keepMs = 15 * 60_000, // how long a request that was opened in Xaman is followed
    callsPerMinute = 20, // this app's share of the budget that all our apps keep together
    pauseMs = 60_000,
    maxSockets = 200,
    socketTries = 3,
    socketUrl = "wss://xumm.app/sign/",
    openSocket = openXamanSocket,
    setTimer = (fn, ms) => setTimeout(fn, ms).unref?.(),
    onPause = () => {}
  } = options;
  const entries = new Map();
  let recentCalls = [];
  let pausedUntil = 0;
  let failures = 0;
  let sockets = 0;

  const stopListening = (entry) => {
    const socket = entry.socket;
    entry.socket = null;
    if (socket) socket.close();
  };

  const cleanup = () => {
    for (const [uuid, entry] of entries) {
      if (now() - entry.createdAt > keepMs) {
        stopListening(entry);
        entries.delete(uuid);
      }
    }
  };

  // One gate for all calls: a limit per minute, and a pause when Xaman refuses us.
  const call = async (run) => {
    const at = now();
    recentCalls = recentCalls.filter((time) => at - time < 60_000);
    if (at < pausedUntil || recentCalls.length >= callsPerMinute) throw new Error(XAMAN_BUSY_MESSAGE);
    recentCalls.push(at);
    try {
      const result = await run();
      if (!result) throw new Error("empty answer from Xaman");
      failures = 0;
      return result;
    } catch (err) {
      const code = errorCode(err);
      if (code !== 404) failures += 1;
      if ([401, 403, 429].includes(code) || failures >= 3) {
        failures = 0;
        pausedUntil = now() + pauseMs;
        onPause({ code, pauseMs, message: String(err?.message || err) });
      }
      throw err;
    }
  };

  const timeUp = (entry) => now() - entry.createdAt >= requestMs + graceMs;

  // Xaman reports "opened", "signed" (true or false) and "expired" by itself.
  const listen = async (uuid, entry) => {
    if (entry.socket || entry.connecting || entry.answered || entry.tries >= socketTries || sockets >= maxSockets) return;
    if (timeUp(entry) && !entry.opened) return;
    entry.tries += 1;
    entry.connecting = true;
    sockets += 1;
    let socket;
    try {
      socket = await openSocket(socketUrl + uuid);
    } catch {
      sockets -= 1;
      return;
    } finally {
      entry.connecting = false;
    }
    let open = true;
    socket.onClose(() => {
      if (open) sockets -= 1;
      open = false;
      if (entry.socket === socket) entry.socket = null;
    });
    if (entry.answered || !entries.has(uuid)) {
      socket.close();
      return;
    }
    entry.socket = socket;
    socket.onMessage((text) => {
      let message;
      try { message = JSON.parse(text); } catch { return; }
      entry.watched = true; // Xaman greets every new connection, so the socket works
      if (message.opened === true) entry.opened = true;
      if (message.signed === true || message.signed === false) {
        entry.answered = true;
        entry.mustRead = true; // the next status question reads the result at once
        stopListening(entry);
      } else if (message.expired === true && !entry.opened) {
        entry.closed = true;
        stopListening(entry);
      }
    });
    const left = (ms) => Math.max(0, entry.createdAt + ms - now());
    setTimer(() => {
      if (entry.opened || entry.socket !== socket || !entry.watched) return;
      entry.closed = true; // watched until the end: nobody opened it
      stopListening(entry);
    }, left(requestMs + graceMs));
    setTimer(() => stopListening(entry), left(keepMs));
  };

  const isResolved = (payload) => payload?.meta?.resolved === true;
  const isOpened = (payload) => payload?.meta?.app_opened === true || payload?.meta?.opened_by_deeplink === true;
  const isFinal = (payload) => isResolved(payload)
    && (payload.meta.signed === false || !!payload.response?.dispatched_result);

  const view = (entry) => {
    if (isResolved(entry.payload)) return entry.payload;
    const meta = { ...entry.payload?.meta, resolved: false, ...(entry.opened && { app_opened: true }) };
    if (!entry.closed) return { ...entry.payload, meta };
    return {
      meta,
      timeout: {
        opened: entry.opened,
        message: entry.opened ? XAMAN_TIMEOUT_OPENED_MESSAGE : XAMAN_TIMEOUT_MESSAGE
      }
    };
  };

  const fetchEntry = async (uuid, entry) => {
    const late = timeUp(entry);
    entry.lastCallAt = now();
    entry.mustRead = false;
    entry.lastLook = false;
    try {
      entry.payload = await call(() => client.payload.get(uuid, true));
      entry.opened = entry.opened || isOpened(entry.payload);
      const created = Date.parse(entry.payload.payload?.created_at || "");
      if (entry.unknown && created) entry.createdAt = Math.min(entry.createdAt, created);
      entry.unknown = false;
      const meta = entry.payload.meta || {};
      if (isResolved(entry.payload)) {
        entry.answered = true;
        stopListening(entry);
      } else if (late || timeUp(entry) || meta.cancelled === true || (meta.expired === true && !entry.opened)) {
        entry.closed = true;
        if (!entry.opened || meta.cancelled === true) stopListening(entry);
        else listen(uuid, entry);
      } else {
        listen(uuid, entry);
      }
    } catch {
      // Without an answer we can't say that nothing was signed.
      if (late || entry.unknown) {
        entry.unknown = false;
        entry.closed = true;
        entry.opened = true;
      }
    }
  };

  const newEntry = (fields) => ({
    createdAt: now(), lastCallAt: -Infinity, checks: 0, refreshes: 0, tries: 0,
    opened: false, closed: false, answered: false, unknown: false, socket: null, ...fields
  });

  const get = async (rawUuid, { check = false } = {}) => {
    const uuid = String(rawUuid || "").trim().toLowerCase();
    if (!UUID.test(uuid)) throw new Error("invalid Xaman request id");
    cleanup();
    let entry = entries.get(uuid);
    if (!entry) {
      // Unknown here, for example after a restart of our server: asked once, then followed by WebSocket.
      entry = newEntry({ unknown: true });
      entries.set(uuid, entry);
    }
    if (entry.running) await entry.running;
    if (!entry.answered && !entry.closed && timeUp(entry)) {
      if (entry.socket && entry.watched) entry.closed = true;
      else entry.lastLook = true; // nobody watched the end: one last look before we say nothing was sent
    }
    const gap = now() - entry.lastCallAt;
    let due;
    if (isFinal(entry.payload)) due = false;
    else if (entry.unknown || entry.lastLook) due = true;
    else if (entry.mustRead) due = true;
    else if (entry.answered) due = gap >= refreshGapMs && entry.refreshes++ < maxRefreshes;
    else if (entry.socket || entry.connecting) due = false; // Xaman tells us by WebSocket
    else if (entry.closed) due = check && entry.opened && gap >= checkGapMs && entry.checks++ < maxChecks;
    else {
      listen(uuid, entry); // the WebSocket was lost: try again
      due = gap >= pollGapMs;
    }
    if (due) {
      entry.running = fetchEntry(uuid, entry).finally(() => { entry.running = null; });
      await entry.running;
    }
    return view(entry);
  };

  const create = async (body) => {
    cleanup();
    const payload = await call(() => client.payload.create({
      ...body,
      options: { ...body?.options, expire: XAMAN_REQUEST_MINUTES }
    }, true));
    const uuid = String(payload.uuid || "").toLowerCase();
    if (UUID.test(uuid)) {
      const entry = newEntry({ lastCallAt: now() });
      entries.set(uuid, entry);
      await listen(uuid, entry);
    }
    return payload;
  };

  const cancel = async (rawUuid) => {
    const uuid = String(rawUuid || "").trim().toLowerCase();
    const result = await call(() => client.payload.cancel(uuid, true));
    const entry = entries.get(uuid);
    if (entry && !entry.opened) stopListening(entry);
    return result;
  };

  return { payload: { create, get, cancel }, openSockets: () => sockets };
}

// The answer of a status route while there is no signature: still waiting, or timed out.
export function xamanWaiting(payload, stage = "") {
  if (!payload?.timeout) return { status: "pending", ...(stage && { stage }) };
  return { status: "timeout", stage: "timeout", ...payload.timeout };
}
