// Address book (My Account → Send): private to each user, validated, sorted by name.
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import xrpl from "xrpl";
import { resetDatabase, newAgent, loginAs, teardown } from "./helpers/setup.js";
import { parseEntry } from "../src/routes/address_book.js";

const addr = () => xrpl.Wallet.generate().classicAddress;

before(resetDatabase);
after(teardown);

describe("address book", () => {
  test("parseEntry checks every field", () => {
    const me = addr();
    const to = addr();
    assert.equal(parseEntry({ name: " ", address: to }, me).field, "name");
    assert.equal(parseEntry({ name: "x".repeat(81), address: to }, me).field, "name");
    assert.equal(parseEntry({ name: "Anton", address: "rNope" }, me).field, "address");
    assert.equal(parseEntry({ name: "Anton", address: me }, me).field, "address");
    assert.equal(parseEntry({ name: "Anton", address: to, destination_tag: "-1" }, me).field, "destination_tag");
    assert.equal(parseEntry({ name: "Anton", address: to, destination_tag: "4294967296" }, me).field, "destination_tag");
    assert.equal(parseEntry({ name: "Anton", address: to, group: "g".repeat(41) }, me).field, "group");
    assert.equal(parseEntry({ name: "Anton", address: to, note: "n".repeat(501) }, me).field, "note");
    const ok = parseEntry({ name: "  Anton   Berg ", address: to, destination_tag: "0", group: " Exchanges ", note: "line 1\nline 2" }, me);
    assert.deepEqual(ok.entry, { name: "Anton Berg", address: to, destination_tag: 0, group: "Exchanges", note: "line 1\nline 2" });
  });

  test("add, list sorted by name, edit, refuse duplicates, delete", async () => {
    const a = await newAgent();
    await loginAs(a, addr());
    const bea = addr();
    const anton = addr();
    assert.equal((await a.postJson("/api/v1/address-book", { name: "Bea", address: bea })).status, 201);
    const add = await a.postJson("/api/v1/address-book", { name: "anton", address: anton, destination_tag: "42", group: "Friends" });
    assert.equal(add.status, 201);
    const id = add.body.entry.id;

    let list = (await a.get("/api/v1/address-book")).body.entries;
    assert.deepEqual(list.map((e) => e.name), ["anton", "Bea"]);
    assert.equal(list[0].destination_tag, 42);
    assert.equal(list[0].group, "Friends");

    const dup = await a.postJson("/api/v1/address-book", { name: "Other", address: anton, destination_tag: "42" });
    assert.equal(dup.status, 409);
    assert.equal(dup.body.code, "DUPLICATE_ENTRY");
    // The same address with another tag is a different recipient (an exchange account).
    assert.equal((await a.postJson("/api/v1/address-book", { name: "Anton 2", address: anton, destination_tag: "43" })).status, 201);

    const edit = await a.postJson(`/api/v1/address-book/${id}`, { name: "Anton", address: anton, destination_tag: "42", note: "rent" });
    assert.equal(edit.status, 200);
    assert.equal(edit.body.entry.note, "rent");
    assert.equal(edit.body.entry.group, null);
    assert.equal((await a.postJson(`/api/v1/address-book/${id}`, { name: "", address: anton })).body.field, "name");

    assert.equal((await a.postJson(`/api/v1/address-book/${id}/delete`)).status, 200);
    assert.equal((await a.postJson(`/api/v1/address-book/${id}/delete`)).status, 404);
    list = (await a.get("/api/v1/address-book")).body.entries;
    assert.deepEqual(list.map((e) => e.name), ["Anton 2", "Bea"]);
  });

  test("each user sees and changes only their own entries", async () => {
    const a = await newAgent();
    await loginAs(a, addr());
    const b = await newAgent();
    await loginAs(b, addr());
    const { id } = (await a.postJson("/api/v1/address-book", { name: "Mine", address: addr() })).body.entry;
    assert.deepEqual((await b.get("/api/v1/address-book")).body.entries, []);
    assert.equal((await b.postJson(`/api/v1/address-book/${id}`, { name: "Taken", address: addr() })).status, 404);
    assert.equal((await b.postJson(`/api/v1/address-book/${id}/delete`)).status, 404);
    assert.equal((await b.postJson("/api/v1/address-book/abc/delete")).status, 404);
    assert.equal((await a.get("/api/v1/address-book")).body.entries[0].name, "Mine");
  });

  test("signed-out requests and requests without the CSRF token are refused", async () => {
    const anon = await newAgent();
    assert.equal((await anon.get("/api/v1/address-book")).status, 401);
    const a = await newAgent();
    await loginAs(a, addr());
    const res = await a.post("/api/v1/address-book").set("Accept", "application/json").send({ name: "X", address: addr() });
    assert.equal(res.status, 403);
  });

  test("the account page opens on Swap and has the address book on the Send tab", async () => {
    const a = await newAgent();
    await loginAs(a, addr());
    const html = (await a.get("/account")).text;
    const tabs = [...html.matchAll(/data-tab="([a-z-]+)"/g)].map((m) => m[1]);
    assert.deepEqual(tabs.slice(0, 4), ["swap", "send", "receive", "history"]);
    assert.match(html, /id="tab-swap"[^>]*aria-selected="true"/);
    assert.match(html, /id="panel-swap" aria-labelledby="tab-swap">/);
    assert.match(html, /id="panel-send" aria-labelledby="tab-send" hidden>/);
    assert.match(html, /id="book-card"/);
  });
});
