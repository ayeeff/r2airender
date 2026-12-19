#!/usr/bin/env node
// R2-native runner for the latest upstream imageschedule2/imageschedule v12+
// iso3d pipeline. Syncs latest upstream code into ./pipeline (patched for direct
// R2 tile reads and R2 render/pair writes), then forwards every pipeline flag.
//
//   node scripts/r2airender.mjs --r2-prefix tmp/base-tiles/newyork/50057068061/ \
//     --r2-out-prefix tmp/renders/newyork/50057068061/ --styles all --dry-run
//
// Wrapper-only flags (stripped before forwarding):
//   --from <dir>        sync from a local imageschedule2/imageschedule checkout
//   --upstream <name>   auto | imageschedule2 | imageschedule (default auto = newest)
//   --ref <branch>      upstream branch (default main)
//   --dest <dir>        sync destination (default ./pipeline)
//   --no-sync           reuse existing ./pipeline without checking upstream
//   --sync-only         sync and exit
//   --quiet-sync        suppress sync log lines
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { syncPipeline, DEFAULT_DEST } from "./sync_pipeline.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const opts = { from: "", upstream: "auto", ref: "main", dest: DEFAULT_DEST, noSync: false, syncOnly: false, quiet: false };
const forward = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  const next = () => (argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : "");
  if (a === "--from") { opts.from = next(); continue; }
  if (a === "--upstream") { opts.upstream = next() || "auto"; continue; }
  if (a === "--ref") { opts.ref = next() || "main"; continue; }
  if (a === "--dest") { opts.dest = next() || DEFAULT_DEST; continue; }
  if (a === "--no-sync") { opts.noSync = true; continue; }
  if (a === "--sync-only") { opts.syncOnly = true; continue; }
  if (a === "--quiet-sync") { opts.quiet = true; continue; }
  forward.push(a);
}

const pipelineScript = path.join(opts.dest, "iso3d_batch.mjs");
try {
  if (!opts.noSync) {
    await syncPipeline({
      from: opts.from,
      upstream: opts.upstream,
      ref: opts.ref,
      dest: opts.dest,
      log: opts.quiet ? () => {} : (m) => console.error(m),
    });
  } else if (!fs.existsSync(pipelineScript)) {
    throw new Error("--no-sync given but " + pipelineScript + " does not exist; run sync first");
  }
} catch (e) {
  console.error("r2airender: " + e.message);
  process.exit(2);
}
if (opts.syncOnly) process.exit(0);
if (!fs.existsSync(pipelineScript)) {
  console.error("r2airender: pipeline script missing: " + pipelineScript);
  process.exit(2);
}
const res = spawnSync(process.execPath, [pipelineScript, ...forward], {
  stdio: "inherit",
  cwd: process.cwd(),
  env: process.env,
});
process.exit(res.status === null ? 1 : res.status);
