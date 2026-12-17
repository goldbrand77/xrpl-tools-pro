// Every request to Xaman runs through this wrapper.
// A sign request is valid for one minute. After that the app stops asking Xaman for its result.

export const XAMAN_REQUEST_MINUTES = 1;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const XAMAN_BUSY_MESSAGE = "Xaman is not available at the moment. Please try again in a few minutes.";

const errorCode = (err) => Number(/Error code (\d+)/.exec(String(err?.message || ""))?.[1] || 0);

export function createXamanRequests(client, options = {}) {
  const {
    now = Date.now,
    requestMs = XAMAN_REQUEST_MINUTES * 60_000,
    graceMs = 2_000,
    minGapMs = 2_500,
    checkGapMs = 10_000,
    maxChecks = 10,
    maxRefreshes = 10,
    keepMs = 15 * 60_000,
    callsPerMinute = 50,
    pauseMs = 60_000,
    onPause = () => {}
  } = options;
  const entries = new Map();
  let recentCalls = [];
  let pausedUntil = 0;
  let failures = 0;

  const cleanup = () => {
    for (const [uuid, entry] of entries) if (now() - entry.createdAt > keepMs) entries.delete(uuid);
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

  const isResolved = (payload) => payload?.meta?.resolved === true;
  const isOpened = (payload) => payload?.meta?.app_opened === true || payload?.meta?.opened_by_deeplink === true;
  const isFinal = (payload) => isResolved(payload)
    && (payload.meta.signed === false || !!payload.response?.dispatched_result);

  const view = (entry) => {
    if (isResolved(entry.payload)) return entry.payload;
    if (!entry.closed) return entry.payload || { meta: { resolved: false } };
    return {
      meta: { ...entry.payload?.meta, resolved: false },
      timeout: { opened: entry.opened }
    };
  };

  const fetchEntry = async (uuid, entry) => {
    const timeUp = now() - entry.createdAt >= requestMs + graceMs;
    entry.lastCallAt = now();
    try {
      entry.payload = await call(() => client.payload.get(uuid, true));
      entry.opened = isOpened(entry.payload);
      const created = Date.parse(entry.payload.payload?.created_at || "");
      if (entry.unknown && created) entry.createdAt = Math.min(entry.createdAt, created);
      entry.unknown = false;
      const meta = entry.payload.meta || {};
      if (!isResolved(entry.payload)) {
        entry.closed = timeUp || meta.expired === true || meta.cancelled === true
          || now() - entry.createdAt >= requestMs + graceMs;
      }
    } catch {
      // Without an answer we can't say that nothing was signed.
      if (timeUp || entry.unknown) {
        entry.closed = true;
        entry.opened = true;
      }
    }
  };

  const get = async (rawUuid, { check = false } = {}) => {
    const uuid = String(rawUuid || "").trim().toLowerCase();
    if (!UUID.test(uuid)) throw new Error("invalid Xaman request id");
    cleanup();
    let entry = entries.get(uuid);
    if (!entry) {
      entry = { createdAt: now(), lastCallAt: -Infinity, checks: 0, refreshes: 0, opened: false, closed: false, unknown: true };
      entries.set(uuid, entry);
    }
    if (entry.running) await entry.running;
    const gap = now() - entry.lastCallAt;
    let due;
    if (isFinal(entry.payload)) due = false;
    else if (isResolved(entry.payload)) due = gap >= minGapMs && entry.refreshes++ < maxRefreshes;
    else if (entry.closed) due = check && entry.opened && gap >= checkGapMs && entry.checks++ < maxChecks;
    else due = gap >= minGapMs;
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
    if (uuid) {
      entries.set(uuid, {
        createdAt: now(), lastCallAt: now(), checks: 0, refreshes: 0, opened: false, closed: false, unknown: false
      });
    }
    return payload;
  };

  const cancel = async (uuid) => call(() => client.payload.cancel(uuid, true));

  return { payload: { create, get, cancel } };
}
