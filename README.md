# r2airender

R2-native runner for the **latest** `imageschedule2` / `imageschedule` v12+ Stage-2 2.5D AI render pipeline (`scripts/iso3d_batch.mjs` + `scripts/lib/`).

It is **version agnostic**: nothing from the pipeline is vendored here. Every run syncs the newest upstream pipeline code (the candidate whose `scripts/iso3d_batch.mjs` commit is newest across `ayeeff/imageschedule2` and `ayeeff/imageschedule`), applies the R2-native overlay, and then runs it. `pipeline/` is generated and gitignored.

## Zero local disk (R2 in → RAM → R2 out)

In R2 mode nothing is written to the work dir:

- `--r2-prefix <prefix[,prefix...]>` lists the base tiles under the R2 run prefix(es), or `--tiles r2:<key>[::CLASS],...` selects explicit tiles. Every tile is fetched with `GetObject` straight into a RAM `Buffer`.
- Analysis, prompt routing, FLUX calls, style transfer, water composite, light-normalize and gate/pair composition all run in memory.
- Renders, reference pairs, light-normalized siblings, proxy/infill artifacts and `report.json` are encoded in RAM and uploaded with `PutObjectCommand` to `--r2-out-prefix`. No `mkdir`, no `writeFileSync`, no `sharp().toFile` runs in R2 mode.
- Caveat: tile bytes still transit the runner's RAM (Workers AI FLUX takes multipart image bytes; it cannot read an R2 URL). "No local disk" is guaranteed; "no network transfer" is not.

Output layout under `<r2-out-prefix>`:

```
renders/<style>/z<z>/<x>_<y>.png
pairs/<style>/z<z>/<x>_<y>.png           # ORIGINAL SAT | AI RENDER
renders-light/<style>/z<z>/<x>_<y>.png  # with --light-normalize
pairs-light/<style>/z<z>/<x>_<y>.png
proxy/z<z>/<x>_<y>/{proxy_rgb,building_mask,proxy_input,cue_plate,proxy_input_vegetation}.png
infilled/z<z>/<x>_<y>-<style>.png
report.json                             # checkpointed after every call
```

Source tiles are expected at the base-tile run layout `tmp/base-tiles/<city>/<run>/shard-N/z14-3d/<x>_<y>.png` / `z15-3d/` (512×512 PNG). The shard manifests/audits (`*.json`) are ignored.

## Upstream sync

```
node scripts/r2airender.mjs ...flags...            # always syncs newest upstream first
node scripts/r2airender.mjs --sync-only            # sync and print the chosen upstream
node scripts/r2airender.mjs --from D:/github/imageschedule2 --no-sync? (from implies local sync)
node scripts/r2airender.mjs --no-sync ...flags...  # reuse existing ./pipeline (offline)
```

Wrapper-only flags (stripped before forwarding to the pipeline): `--upstream auto|imageschedule2|imageschedule`, `--ref <branch>` (default `main`), `--from <local checkout>`, `--dest <dir>` (default `./pipeline`), `--no-sync`, `--sync-only`, `--quiet-sync`.

How it works: `scripts/sync_pipeline.mjs` shallow-clones the candidate repos (sparse `scripts/` checkout), inspects which has `scripts/iso3d_batch.mjs` and picks the newest commit touching it, copies `iso3d_batch.mjs` + `scripts/lib/*.mjs` into `pipeline/`, applies `scripts/patches/r2-native.patch.json` (exact-once anchor replacements; fails loudly with the op index if upstream drifted), drops in `scripts/lib/r2_store.mjs`, and writes `pipeline/meta.json` with the upstream repo/commit/hashes. If the newest upstream adds flags or new pipeline behavior, r2airender picks them up automatically as long as the R2 patch anchors still apply.

## Usage

Dry-run one prefix (no FLUX calls, nothing uploaded, no local files):

```powershell
node scripts/r2airender.mjs --r2-prefix "tmp/base-tiles/newyork/50057068061/" --max-tiles 2 --styles all --dry-run
```

Standard paid batch (requires explicit approval, credentials and a raised `--max-calls`):

```powershell
node scripts/r2airender.mjs `
  --r2-prefix "tmp/base-tiles/newyork/50057068061/" `
  --r2-out-prefix "tmp/renders/newyork/50057068061/" `
  --styles all --two-stage --base-style isometric --geometry-proxy `
  --deterministic-sparse --deterministic-max-built 0.08 `
  --water-composite --light-normalize --infill-houses --infill-trees --pre-grain `
  --seed 42 --max-calls 200 --skip-existing
```

Active seven source prefixes:

| City | R2 source prefix |
|---|---|
| New York | `tmp/base-tiles/newyork/50057068061/` |
| Los Angeles | `tmp/base-tiles/losangeles/50057087745/` |
| Jakarta | `tmp/base-tiles/jakarta/50057127727/` |
| London | `tmp/base-tiles/london/50063980486/` |
| Tokyo | `tmp/base-tiles/tokyo/50063989730/` |
| Cairo | `tmp/base-tiles/cairo/50063999021/` |
| Mexico City | `tmp/base-tiles/mexicocity/50064009975/` |

Other R2-native flags:

- `--tiles r2:<key>[::CLASS],...` — explicit tile list (class override supported).
- `--r2-bucket <name>` — default `globe` (or `R2_BUCKET`).
- `--r2-out-prefix <prefix>` — enables R2 output mode.
- `--skip-existing` — skip cells whose `renders/<style>/z<z>/<x>_<y>.png` already exists (safe resume; populates the base cache when the base style was already rendered).
- `--shard-index N --shard-count M` — deterministic whole-tile sharding (every style of a tile stays together) for parallel jobs.
- `--max-tiles N` — cap the tile list (after sharding/sorting).
- `--retry-from r2:<report-key>` — re-run only gate-failed cells from an R2 report.
- `--base-renders r2:<prefix>` — two-stage style stage reusing base renders from R2 (0 paid calls).
- `--no-r2-artifacts` — skip uploading proxy/infill QA artifacts (renders, pairs, light variants and report still upload).

All other flags (styles, prompt/gate/photo/proxy/two-stage/deterministic options) are forwarded unchanged to the latest upstream `iso3d_batch.mjs`; run `node scripts/r2airender.mjs --help` to see the current upstream help.

Memory note: source tiles are cached in RAM per run (same as upstream local mode). For very large prefixes use `--shard-index/--shard-count` or `--max-tiles` to bound memory.

## Credentials

Never commit `.env`. Loaded from `<repo>/.env` if present, plus `R2A_ENV_FILE` pointing at another env file, plus process env:

- R2 account id: `R2_ACCOUNT_ID` | `R2_DATALAKE_ACCOUNT_ID` | `CLOUDFLARE_ACCOUNT_ID`
- R2 keys: `R2_ACCESS_KEY_ID` + `R2_SECRET_ACCESS_KEY` | `R2_DATALAKE_ACCESS_KEY_ID` + `R2_DATALAKE_SECRET_ACCESS_KEY` | `Access_Key_ID` + `Secret_Access_Key`
- Workers AI (FLUX): `workers_ai` or `CLOUDFLARE_API_TOKEN`; account from `CLOUDFLARE_ACCOUNT_ID` (fallback to the workers_ai account)

Bucket `globe` only.

## GitHub Actions

`.github/workflows/render-r2.yml` dispatches a run: it checks out this repo, syncs the latest upstream at run time, and executes the R2-native batch. `dry_run` defaults to `true`; a non-dry run is refused unless `confirm_paid` is `true`. Required repository secrets: R2 credentials + `CLOUDFLARE_ACCOUNT_ID` + `CLOUDFLARE_API_TOKEN`.

## Tests

```powershell
npm run smoke        # offline: R2 store helpers + patch applier
node scripts/r2airender.mjs --r2-prefix "tmp/base-tiles/newyork/50057068061/" --max-tiles 1 --dry-run
```

Paid-run gate: FLUX calls cost money (~$0.00193/tile base floor; two-stage keeps one paid base call per tile). Do not launch a non-dry run without explicit approval and a stated `--max-calls` budget.
