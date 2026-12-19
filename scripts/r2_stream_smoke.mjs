#!/usr/bin/env node
// Offline smoke tests for the R2 store helpers and the R2 patch applier.
import assert from "node:assert/strict";
import { createR2Store, normalizePrefix, stripR2Uri, r2Uri, resolveR2Config } from "./lib/r2_store.mjs";
import { applyR2Patch } from "./lib/r2_patch.mjs";

let passed = 0;
const test = async (name, fn) => { try { await fn(); passed++; console.log("ok " + name); } catch (e) { console.error("FAIL " + name + ": " + e.message); process.exit(1); } };

function fakeClient() {
  const objects = new Map();
  const calls = [];
  const notFound = () => { const e = new Error("not found"); e.name = "NoSuchKey"; e.$metadata = { httpStatusCode: 404 }; return e; };
  return {
    objects, calls,
    async send(cmd) {
      const name = cmd.constructor.name;
      const input = cmd.input;
      calls.push({ name, input });
      if (name === "ListObjectsV2Command") {
        const keys = [...objects.keys()].filter((k) => k.startsWith(input.Prefix || "")).sort();
        if (!input.ContinuationToken) return { Contents: keys.slice(0, 2).map((Key) => ({ Key })), IsTruncated: keys.length > 2, NextContinuationToken: "p2" };
        return { Contents: keys.slice(2).map((Key) => ({ Key })), IsTruncated: false };
      }
      if (name === "GetObjectCommand") {
        if (!objects.has(input.Key)) throw notFound();
        const buf = objects.get(input.Key);
        return { Body: { transformToByteArray: async () => new Uint8Array(buf) } };
      }
      if (name === "PutObjectCommand") { objects.set(input.Key, Buffer.from(input.Body)); return { ETag: "x" }; }
      if (name === "HeadObjectCommand") { if (!objects.has(input.Key)) throw notFound(); return { ContentLength: objects.get(input.Key).length }; }
      if (name === "DeleteObjectsCommand") { for (const o of input.Delete.Objects) objects.delete(o.Key); return {}; }
      throw new Error("unexpected command " + name);
    },
  };
}

await test("prefix/uri helpers", () => {
  assert.equal(normalizePrefix(" tmp/base-tiles/x "), "tmp/base-tiles/x/");
  assert.equal(normalizePrefix("tmp/x/"), "tmp/x/");
  assert.equal(stripR2Uri("r2://globe/tmp/a/b.png"), "tmp/a/b.png");
  assert.equal(stripR2Uri("r2:tmp/a/b.png"), "tmp/a/b.png");
  assert.equal(r2Uri("globe", "/tmp/a.png"), "r2://globe/tmp/a.png");
});

await test("config resolution maps env aliases", () => {
  const c = resolveR2Config({ CLOUDFLARE_ACCOUNT_ID: "acc1", Access_Key_ID: "ak", Secret_Access_Key: "sk" });
  assert.equal(c.endpoint, "https://acc1.r2.cloudflarestorage.com");
  assert.equal(c.bucket, "globe");
  assert.equal(c.accessKeyId, "ak");
  const d = resolveR2Config({ R2_ACCOUNT_ID: "acc2", R2_DATALAKE_ACCESS_KEY_ID: "ak2", R2_DATALAKE_SECRET_ACCESS_KEY: "sk2", R2_BUCKET: "other" });
  assert.equal(d.bucket, "other");
  assert.equal(d.secretAccessKey, "sk2");
});

await test("store list/get/put/head/delete with paginated fake client", async () => {
  const client = fakeClient();
  const s = createR2Store({ bucket: "globe", client });
  await s.putBuffer("tmp/a/1.png", Buffer.from("11"), "image/png");
  await s.putBuffer("tmp/a/2.png", Buffer.from("22"), "image/png");
  await s.putBuffer("tmp/a/3.png", Buffer.from("33"), "image/png");
  assert.equal(client.calls[0].input.ContentType, "image/png");
  assert.equal(client.calls[0].input.ContentLength, 2);
  const keys = await s.listKeys("tmp/a/");
  assert.deepEqual(keys, ["tmp/a/1.png", "tmp/a/2.png", "tmp/a/3.png"]);
  const buf = await s.getBuffer("tmp/a/2.png");
  assert.equal(buf.toString(), "22");
  assert.equal(await s.getBuffer("tmp/a/nope.png", { optional: true }), null);
  await assert.rejects(() => s.getBuffer("tmp/a/nope.png"));
  assert.equal(await s.exists("tmp/a/1.png"), true);
  assert.equal(await s.exists("tmp/a/nope.png"), false);
  await s.deleteKeys(["tmp/a/1.png", "tmp/a/2.png"]);
  assert.deepEqual(await s.listKeys("tmp/a/"), ["tmp/a/3.png"]);
});

await test("patch applier replaces exact anchors and rejects drift", () => {
  const res = applyR2Patch("a\nb\nc\n", [{ old: "b", new: "B1\nB2" }]);
  assert.equal(res.source, "a\nB1\nB2\nc\n");
  assert.equal(res.applied.length, 1);
  assert.throws(() => applyR2Patch("a\n", [{ old: "missing", new: "x" }]), /not found/);
  assert.throws(() => applyR2Patch("x\nx\n", [{ old: "x", new: "y" }]), /not unique/);
  assert.throws(() => applyR2Patch("a", [{ old: "", new: "b" }]), /invalid patch op/);
});

console.log("r2_stream_smoke: " + passed + " tests passed");
