#!/usr/bin/env node
// Version-agnostic upstream sync: pulls the latest iso3d pipeline
// (scripts/iso3d_batch.mjs + scripts/lib/*.mjs) from ayeeff/imageschedule2 or
// ayeeff/imageschedule, picks the candidate whose scripts/iso3d_batch.mjs
// commit is newest, copies it into ./pipeline and applies the R2-native patch.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { applyR2Patch } from "./lib/r2_patch.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const PATCH_FILE = path.join(REPO_ROOT, "scripts", "patches", "r2-native.patch.json");
export const R2_STORE_FILE = path.join(REPO_ROOT, "scripts", "lib", "r2_store.mjs");
export const CF_CONCURRENCY_FILE = path.join(REPO_ROOT, "scripts", "lib", "cf_ai_concurrency.mjs");
export const DEFAULT_DEST = path.join(REPO_ROOT, "pipeline");
export const UPSTREAM_REPOS = { imageschedule2: "ayeeff/imageschedule2", imageschedule: "ayeeff/imageschedule" };

const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

function git(args) {
  return execFileSync("git", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  }).trim();
}

function inspectLocal(dir, label, repo) {
  const batchPath = path.join(dir, "scripts", "iso3d_batch.mjs");
  if (!fs.existsSync(batchPath)) return null;
  let commit = "";
  let date = "";
  let subject = "";
  try { commit = git(["-C", dir, "rev-parse", "HEAD"]); } catch {}
  try { date = git(["-C", dir, "log", "-1", "--format=%cI", "--", "scripts/iso3d_batch.mjs"]); } catch {}
  try { subject = git(["-C", dir, "log", "-1", "--pretty=%s", "--", "scripts/iso3d_batch.mjs"]); } catch {}
  if (!date) date = fs.statSync(batchPath).mtime.toISOString();
  return { label, repo, dir, commit, date, subject, batchPath };
}

function cloneCandidate(repo, ref, tmpRoot) {
  const dir = path.join(tmpRoot, repo.replace(/[^a-z0-9]+/gi, "__"));
  const url = "https://github.com/" + repo + ".git";
  try {
    git(["clone", "--depth", "1", "--filter=blob:none", "--sparse", "--branch", ref, url, dir]);
  } catch {
    fs.rmSync(dir, { recursive: true, force: true });
    git(["clone", "--depth", "1", "--sparse", "--branch", ref, url, dir]);
  }
  try {
    git(["-C", dir, "sparse-checkout", "set", "--no-cone", "/scripts", "/*_ref*.jpg"]);
  } catch {
    git(["-C", dir, "sparse-checkout", "set", "scripts"]);
  }
  return inspectLocal(dir, repo, repo);
}

export async function syncPipeline({ from = "", upstream = "auto", ref = "main", dest = DEFAULT_DEST, log = console.log } = {}) {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "r2airender-up-"));
  try {
    let source = null;
    if (from) {
      const dir = path.resolve(from);
      source = inspectLocal(dir, "local:" + dir, "local");
      if (!source) throw new Error("upstream scripts/iso3d_batch.mjs not found under " + dir);
    } else {
      const keys = upstream === "auto" ? Object.keys(UPSTREAM_REPOS) : [upstream];
      for (const k of keys) if (!UPSTREAM_REPOS[k]) throw new Error("unknown --upstream " + upstream + " (use auto|" + Object.keys(UPSTREAM_REPOS).join("|") + ")");
      const candidates = [];
      const notes = [];
      for (const k of keys) {
        try {
          const c = cloneCandidate(UPSTREAM_REPOS[k], ref, tmpRoot);
          if (c) candidates.push(c);
          else notes.push(k + ": scripts/iso3d_batch.mjs absent on " + ref);
        } catch (err) {
          const msg = String((err && (err.stderr || err.message)) || err).trim().split(/\r?\n/)[0];
          notes.push(k + ": " + msg);
        }
      }
      if (!candidates.length) throw new Error("no upstream with scripts/iso3d_batch.mjs found (" + notes.join("; ") + ")");
      candidates.sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
      source = candidates[0];
      if (candidates.length > 1) for (const c of candidates) log("r2airender-sync: candidate " + c.label + " " + String(c.commit || "").slice(0, 8) + " " + c.date);
      if (notes.length) for (const n of notes) log("r2airender-sync: skipped " + n);
    }

    fs.rmSync(dest, { recursive: true, force: true });
    fs.mkdirSync(path.join(dest, "lib"), { recursive: true });
    const srcLib = path.join(source.dir, "scripts", "lib");
    let libCount = 0;
    for (const name of fs.readdirSync(srcLib)) {
      if (!name.endsWith(".mjs")) continue;
      fs.copyFileSync(path.join(srcLib, name), path.join(dest, "lib", name));
      libCount++;
    }
    for (const name of fs.readdirSync(source.dir)) {
      if (!/_ref.*\.jpg$/i.test(name)) continue;
      fs.copyFileSync(path.join(source.dir, name), path.join(dest, name));
    }
    // Our R2 store and auto-scaling concurrency controller always win over any same-named file from upstream.
    fs.copyFileSync(R2_STORE_FILE, path.join(dest, "lib", "r2_store.mjs"));
    fs.copyFileSync(CF_CONCURRENCY_FILE, path.join(dest, "lib", "cf_ai_concurrency.mjs"));

    const raw = fs.readFileSync(source.batchPath, "utf8").replace(/\r\n/g, "\n");
    const ops = JSON.parse(fs.readFileSync(PATCH_FILE, "utf8"));
    let patched;
    let applied;
    try {
      const res = applyR2Patch(raw, ops);
      patched = res.source;
      applied = res.applied.length;
    } catch (e) {
      throw new Error("R2 patch failed on upstream " + source.label + " " + String(source.commit || "").slice(0, 8) + ": " + e.message + " — update scripts/patches/r2-native.patch.json");
    }
    fs.writeFileSync(path.join(dest, "iso3d_batch.mjs"), patched);
    const meta = {
      syncedAt: new Date().toISOString(),
      upstream: { label: source.label, repo: source.repo, commit: source.commit, commitDate: source.date, subject: source.subject },
      sourceSha256: sha256(raw),
      patchedSha256: sha256(patched),
      patchOps: applied,
      libFiles: libCount,
      pipelineFile: "iso3d_batch.mjs",
    };
    fs.writeFileSync(path.join(dest, "meta.json"), JSON.stringify(meta, null, 2) + "\n");
    log("r2airender-sync: " + source.label + " " + String(source.commit || "").slice(0, 8) + " (" + source.date + ") patchOps=" + applied + " libs=" + libCount + " -> " + dest);
    return meta;
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

function parseCli(argv) {
  const arg = (name, def) => { const i = argv.indexOf("--" + name); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : def; };
  return { from: arg("from", ""), upstream: arg("upstream", "auto"), ref: arg("ref", "main"), dest: arg("dest", DEFAULT_DEST) };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const opts = parseCli(process.argv.slice(2));
  syncPipeline(opts).catch((e) => { console.error("r2airender-sync: " + e.message); process.exit(1); });
}
