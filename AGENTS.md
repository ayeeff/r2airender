# AGENTS.md — r2airender

R2-native, version-agnostic runner for the latest `imageschedule2` / `imageschedule` v12+ Stage-2 2.5D AI render pipeline.

## Invariants (do not break)

- **No vendored pipeline code.** `scripts/iso3d_batch.mjs` and the upstream `scripts/lib/*.mjs` are NOT tracked here. `pipeline/` is generated at run time by `scripts/sync_pipeline.mjs` from the newest upstream commit touching `scripts/iso3d_batch.mjs` across `ayeeff/imageschedule2` and `ayeeff/imageschedule`. Never commit `pipeline/`.
- **R2 overlay only.** `scripts/lib/r2_store.mjs` is ours (always copied last into `pipeline/lib/`); `scripts/patches/r2-native.patch.json` holds the exact-once anchor replacements applied to upstream `iso3d_batch.mjs`. If upstream drifts, sync fails loudly naming the op index — update the patch ops, do not hand-edit `pipeline/`.
- **Zero local disk in R2 mode.** Any new output path in the patch must branch on `R2_MODE` and encode to a Buffer + `r2Store.putBuffer`; never `fs.mkdirSync` / `fs.writeFileSync` / `sharp().toFile` when `R2_MODE` is true. Local mode (no `--r2-out-prefix`) must keep working unchanged.
- **R2 bucket `globe` only.** Credentials come from repo `.env` (gitignored), `R2A_ENV_FILE`, or process env. Never print secrets or commit `.env`.
- **Tile keys.** Source base tiles live at `tmp/base-tiles/<city>/<run>/shard-N/z{14,15}-3d/<x>_<y>.png` (512×512 PNG). Only `*.png` matching `z<z>(-3d)?/<x>_<y>.png` are enumerated; shard manifests/audits are ignored.
- **Input tile path regex** must keep accepting both `z<z>/` and `z<z>-3d/`.
- **Paid-run gate.** FLUX calls cost money. Before any non-dry run: state repo/workflow, prefix(es), style count, tile count, shard count, estimated cost (~$0.00193/tile base floor, ~1.2–1.5x with gate attempts; `--two-stage` keeps one paid base call per tile) and wait for explicit approval. `--dry-run` makes zero paid calls and persists nothing. `--max-calls` caps paid calls; the workflow refuses non-dry runs unless `confirm_paid=true`.
- **Never claim success without evidence.** Dry-run against the real prefix (with no new local files) plus `npm run smoke` are the minimum offline checks; paid outputs must be verified in R2 before reporting.

## Verification

```powershell
npm run smoke
node scripts/r2airender.mjs --sync-only
node scripts/r2airender.mjs --r2-prefix "tmp/base-tiles/newyork/50057068061/" --max-tiles 2 --styles isometric --dry-run
```
