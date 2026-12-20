// Address book: saved recipients for Send, private to the signed-in user (user_account_id).
// Only names, addresses and notes are stored; nothing is signed or sent from here.
import { Router } from "express";
import { isValidClassicAddress } from "xrpl";
import { query } from "../db/mysql.js";
import { rateLimit, requireSession } from "../middleware/security.js";

export const BOOK_MAX = 500; // entries per user

const CONTROL = /[\u0000-\u001f\u007f]/;
const text = (v) => String(v ?? "").trim();

/** Validate one entry. Returns { entry } or { error, field }. */
export function parseEntry(body, ownAddress) {
  const name = text(body?.name).replace(/\s+/g, " ");
  if (!name) return { error: "Enter a name.", field: "name" };
  if (name.length > 80 || CONTROL.test(name)) return { error: "The name can have up to 80 characters.", field: "name" };
  const address = text(body?.address);
  if (!isValidClassicAddress(address) || !address.startsWith("r")) return { error: "Enter a valid XRPL address (r…).", field: "address" };
  if (address === ownAddress) return { error: "This is your own address.", field: "address" };
  const tagRaw = text(body?.destination_tag);
  let destination_tag = null;
  if (tagRaw) {
    const tag = /^\d{1,10}$/.test(tagRaw) ? Number(tagRaw) : NaN;
    if (!Number.isInteger(tag) || tag > 4294967295) return { error: "The tag is a whole number from 0 to 4294967295.", field: "destination_tag" };
    destination_tag = tag;
  }
  const group = text(body?.group).replace(/\s+/g, " ");
  if (group.length > 40 || CONTROL.test(group)) return { error: "The group can have up to 40 characters.", field: "group" };
  const note = text(body?.note);
  if (note.length > 500 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(note)) return { error: "The note can have up to 500 characters.", field: "note" };
  return { entry: { name, address, destination_tag, group: group || null, note: note || null } };
}

const publicEntry = (r) => ({
  id: Number(r.id),
  name: r.name,
  address: r.address,
  destination_tag: r.destination_tag == null ? null : Number(r.destination_tag),
  group: r.group_name || null,
  note: r.note || null
});

async function listFor(userId) {
  const rows = await query("SELECT id, name, address, destination_tag, group_name, note FROM address_book WHERE user_id = ? ORDER BY name, id", [userId]);
  return rows.map(publicEntry);
}

async function duplicateOf(userId, e, exceptId = 0) {
  const [row] = await query(
    "SELECT name FROM address_book WHERE user_id = ? AND address = ? AND destination_tag <=> ? AND id <> ? LIMIT 1",
    [userId, e.address, e.destination_tag, exceptId]
  );
  return row?.name || null;
}

const invalid = (res, p) => res.status(400).json({ ok: false, error: p.error, code: "INVALID_ENTRY", field: p.field });
const duplicate = (res, name) => res.status(409).json({ ok: false, error: `This address and tag are already saved as "${name}".`, code: "DUPLICATE_ENTRY", field: "address" });
const idOf = (req) => (/^\d{1,18}$/.test(req.params.id) ? Number(req.params.id) : 0);
const notFound = (res) => res.status(404).json({ ok: false, error: "entry not found", code: "NOT_FOUND" });

export function addressBookRouter() {
  const r = Router();
  const uid = (req) => req.owner.user_account_id;

  r.get("/address-book", requireSession, rateLimit("book:read", 60, 60), async (req, res, next) => {
    try {
      res.set("Cache-Control", "no-store");
      res.json({ ok: true, entries: await listFor(uid(req)), max: BOOK_MAX });
    } catch (err) { next(err); }
  });

  r.post("/address-book", requireSession, rateLimit("book:write", 60, 60), async (req, res, next) => {
    try {
      const p = parseEntry(req.body, req.owner.wallet_address);
      if (p.error) return invalid(res, p);
      const [{ n }] = await query("SELECT COUNT(*) AS n FROM address_book WHERE user_id = ?", [uid(req)]);
      if (Number(n) >= BOOK_MAX) return res.status(409).json({ ok: false, error: `Your address book is full (${BOOK_MAX} entries).`, code: "BOOK_FULL" });
      const dup = await duplicateOf(uid(req), p.entry);
      if (dup) return duplicate(res, dup);
      const e = p.entry;
      const out = await query(
        "INSERT INTO address_book (user_id, name, address, destination_tag, group_name, note) VALUES (?, ?, ?, ?, ?, ?)",
        [uid(req), e.name, e.address, e.destination_tag, e.group, e.note]
      );
      res.status(201).json({ ok: true, entry: { id: Number(out.insertId), ...e } });
    } catch (err) { next(err); }
  });

  r.post("/address-book/:id", requireSession, rateLimit("book:write", 60, 60), async (req, res, next) => {
    try {
      const p = parseEntry(req.body, req.owner.wallet_address);
      if (p.error) return invalid(res, p);
      const id = idOf(req);
      if (!id) return notFound(res);
      const dup = await duplicateOf(uid(req), p.entry, id);
      if (dup) return duplicate(res, dup);
      const e = p.entry;
      const out = await query(
        "UPDATE address_book SET name = ?, address = ?, destination_tag = ?, group_name = ?, note = ? WHERE id = ? AND user_id = ?",
        [e.name, e.address, e.destination_tag, e.group, e.note, id, uid(req)]
      );
      if (!out.affectedRows) return notFound(res);
      res.json({ ok: true, entry: { id, ...e } });
    } catch (err) { next(err); }
  });

  r.post("/address-book/:id/delete", requireSession, rateLimit("book:write", 60, 60), async (req, res, next) => {
    try {
      const id = idOf(req);
      if (!id) return notFound(res);
      const out = await query("DELETE FROM address_book WHERE id = ? AND user_id = ?", [id, uid(req)]);
      if (!out.affectedRows) return notFound(res);
      res.json({ ok: true });
    } catch (err) { next(err); }
  });

  return r;
}
