// Personal mode (install.sh --local): only this computer's own address gets an answer.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import supertest from "supertest";
import { localHostOnly } from "../src/app.js";

function app() {
  const a = express();
  a.use(localHostOnly({ publicOrigin: "http://localhost:5890" }));
  a.get("/healthz", (req, res) => res.json({ ok: true }));
  a.all("/{*rest}", (req, res) => res.send("page"));
  return supertest(a);
}

describe("personal mode", () => {
  test("localhost:PORT is served", async () => {
    const res = await app().get("/account").set("Host", "localhost:5890");
    assert.equal(res.status, 200);
    assert.equal(res.text, "page");
  });

  test("127.0.0.1 and [::1] are sent to localhost (passkeys need the name); health checks answer there", async () => {
    let res = await app().get("/account?x=1").set("Host", "127.0.0.1:5890");
    assert.equal(res.status, 302);
    assert.equal(res.headers.location, "http://localhost:5890/account?x=1");
    res = await app().get("/").set("Host", "[::1]:5890");
    assert.equal(res.headers.location, "http://localhost:5890/");
    assert.equal((await app().get("/healthz").set("Host", "127.0.0.1:5890")).status, 200);
    assert.equal((await app().post("/api/v1/send/start").set("Host", "127.0.0.1:5890")).status, 421);
  });

  test("other names are refused (DNS rebinding), also with the right port", async () => {
    for (const host of ["evil.example:5890", "localhost", "localhost:80", "localhost.evil.example:5890", ""]) {
      const res = await app().get("/api/v1/wallet/summary").set("Host", host);
      assert.equal(res.status, 421, host);
      assert.match(res.text, /this computer only/);
    }
  });
});
