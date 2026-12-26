# Deployment — Railway

The app is one Docker image containing the API, the built dashboard and the
job worker. It needs one PostgreSQL database. With only that, every stage runs
in MOCK mode. Real research additionally needs an Anthropic API key and Tavily
access (see [Enabling real research](#enabling-real-research)).

## Services

Two Railway services, plus a bucket once narration is real:

| Service | What | Required now |
|---|---|---|
| **app** (e.g. `vidgen`) | This whole repository as **one** service, built from the root `Dockerfile` | Yes |
| **Postgres** | Railway PostgreSQL (Database → PostgreSQL) | Yes |
| worker | Same image, start command `node apps/api/dist/worker.js` | No — only when generation load justifies it |
| **Bucket** | A Railway Storage Bucket (S3-compatible, private) for narration audio; production: `media` | Yes for real narration (ElevenLabs): paid audio is never kept in memory |

`apps/api`, `apps/web`, `modules/research` and `packages/*` are parts of the
one application, **not** separate services.

> **Do not add the app with "+ New → GitHub Repository".** Railway's automatic
> import detects the pnpm workspace and stages one service per package
> (`@docengine/api`, `@docengine/research`, `@docengine/web`), each with its
> own build and start commands. None of them works on its own. Railway
> documents this auto-import and no repository setting turns it off. Create an
> **Empty Service** and connect the repository to it instead (below).

> **`railway.json` is not read.** Railway has deprecated Config as Code:
> new services cannot use `railway.json` / `railway.toml`, and existing ones
> stop reading them on 2026-12-01. The file stays in the repository only as a
> record of the same values; the settings below must be set on the service.

## Service settings (app)

| Setting (Railway → service → Settings) | Value |
|---|---|
| Source | GitHub repository, branch to deploy; **Root Directory empty** (repository root) |
| Builder | Dockerfile, path `Dockerfile` (Railway also auto-detects it at the root) |
| Start command | leave empty: the Dockerfile's `CMD` is `node apps/api/dist/server.js` |
| **Pre-deploy command** | `sh scripts/release.sh` |
| Healthcheck path | `/api/health`, timeout `120` s |
| Restart policy | On failure, max `5` retries |
| Draining seconds | `30` |

**The pre-deploy command is required.** Without it no migrations run: the app
starts against an empty database and logs `relation "jobs" does not exist`
every second, while Railway still shows the deployment as SUCCESS (the health
check only proves the database is reachable).

## What happens on each deploy

1. **Build** the `Dockerfile` (multi-stage: install → `prisma generate` →
   build dashboard → bundle API → production-only dependencies).
2. **Pre-deploy:** `sh scripts/release.sh`
   - `prisma migrate deploy` — applies new migrations, never resets data;
   - `node apps/api/dist/seed.js` — creates the *Tulip Mania* demo project,
     the *History & Economics* channel and the *Say What?* channel if they do
     not exist. Afterwards it never modifies them: it only fills in what is
     missing (Say What?'s brand files, its voice family, its presenter) and
     prints what it left as a person set it. Say What? needs durable object
     storage (`STORAGE_PROVIDER` other than `mock`): with MOCK storage, with
     storage configured wrong, or with storage that cannot take its brand
     files when the channel is made, it is not seeded that deploy (a
     `WARNING: the channel "Say What?" is not seeded this deploy: …` line
     says why; nothing of it is written, and the next deploy makes it). On a
     channel that exists, storage that fails is noted (`Say What?: Storage
     could not be checked or written …`) and what it could not do is left
     for the next deploy. The seed fails only on a defect of the code or the
     image (a brand file missing when the channel is made), never on
     storage or on a person's later edit.
   If this fails, the deploy stops and the previous version keeps serving.
3. **Start:** `node apps/api/dist/server.js` (listens on Railway's `PORT`).
4. **Health check:** waits for `GET /api/health` → 200 (database reachable)
   before routing traffic. Timeout 120 s.
5. On the next deploy the old container gets SIGTERM; it stops taking
   requests, returns in-flight jobs to the queue and exits (up to 30 s).
   **A deploy, restart or variable change interrupts a running research
   job.** It resumes from its saved progress, but the step that was running
   (for example synthesis) starts over and is paid again, so avoid changes
   while research runs.

Every push to the connected branch deploys automatically.

## Step by step (first deploy)

1. **Create an empty project.** Railway dashboard → *New Project* → *Empty
   project*.
2. **Add PostgreSQL.** *+ New* → *Database* → *PostgreSQL*. A service named
   `Postgres` appears.
3. **Add the app as one service.** *+ New* → *Empty Service*; rename it (e.g.
   `vidgen`). Then *Settings* → *Source* → *Connect Repo* → this repository →
   choose the branch. Leave *Root Directory* empty.
4. **Service settings:** set everything in the table above (pre-deploy
   command, healthcheck, restart policy, draining).
5. **Variables** on the app service (*Variables* tab):

   | Variable | Value |
   |---|---|
   | `DATABASE_URL` | `${{Postgres.DATABASE_URL}}` (reference variable — Railway's private network) |
   | `DASHBOARD_PASSWORD` | a strong secret, **≥ 12 characters** (the app refuses to start without it in production) |
   | `DASHBOARD_USER` | optional, default `admin` |

   `NODE_ENV=production` is already set in the image. Leave the `*_PROVIDER`
   variables unset (they default to `mock`) until you enable real research.
6. **Deploy:** Railway stages all of the above; press *Deploy* on the
   "Apply N changes" bar.
7. **Expose it.** App service → *Settings* → *Networking* → *Generate Domain*.
   Do not set `PORT`; Railway provides it.
8. **Verify.**
   - The deploy log shows `[release] applying database migrations` …
     `All migrations have been successfully applied.` … `[release] done`.
   - `https://<your-domain>/api/health` → `{"status":"ok"}`: all a request without the dashboard
     password is told (KI-920). With it (`curl -u <user>:<password> https://<your-domain>/api/health`;
     the dashboard reads it signed in) → `{"status":"ok","database":"ok","mockMode":true,…}`
   - `https://<your-domain>/` → browser asks for the dashboard user/password →
     project list shows **Tulip Mania** in status *Idea*.

## Enabling real research

1. **Anthropic:** create an API key in the Claude Console (console.anthropic.com
   → *API keys*). Make sure the organisation has credit or billing set up.
2. **Tavily:** create an API key at app.tavily.com. Note your plan's price per
   credit (pay-as-you-go: $0.008). Alternatively `TAVILY_ACCESS_MODE=keyless`
   uses Tavily's free, rate-limited access with no key (fine for trying it,
   not for production volumes).
3. **Set on the app service** (*Variables* tab — the keys stay server-side and
   never reach the dashboard):

   | Variable | Value |
   |---|---|
   | `AI_PROVIDER` | `anthropic` |
   | `ANTHROPIC_API_KEY` | your key |
   | `RESEARCH_PROVIDER` | `tavily` |
   | `TAVILY_API_KEY` | your key (or `TAVILY_ACCESS_MODE=keyless`) |
   | `TAVILY_USD_PER_CREDIT` | your plan's $/credit (for cost estimates) |
   | `RESEARCH_MAX_COST_USD` | optional, default `40` |
   | `STORY_MAX_COST_USD` | optional, default `15` (per story-mining, architecture, revision or angles job) |
   | `SCRIPT_MAX_COST_USD` | optional, default `15` (per script job: a draft, a section rewrite or a revision) |

4. **Verify:** `/api/health`, asked with the dashboard password (`curl -u <user>:<password> …`; without it only
   `status` is returned, KI-920) → `"realStages":["RESEARCH","STORY_MINING","STORY_ARCHITECTURE","STORY_ANGLES","SCRIPT"]` and the providers
   list shows `anthropic` and `tavily` with `"mock":false`. The project page
   says which stages are real and which are MOCK placeholders.
5. **Run:** project page → *Run Research*, or from a Railway shell on the app
   service (`railway ssh`, or *Service → ⋯ → Shell*):
   `node apps/api/dist/research.js tulip-mania` — runs the job to completion
   and prints the evidence report (sources by type, verdict counts, example
   disputed and myth claims with their quotes, quality gate, cost).

A run reads about 45 documents with Claude. First live run (Tulip Mania,
2026-10-04): 265 candidate sources → 44 selected → 41 documents read → 79
claims; synthesis alone took about 15 minutes. Cost per clean run is still an
estimate ($10–20 with the default model, mostly the output tokens of reading,
plus ~130 Tavily credits): that first run included failed attempts, so its
total on the project's Cost card is higher than a clean run. The run is stopped
and marked FAILED if its recorded spend passes `RESEARCH_MAX_COST_USD`
(checked between steps and before every document read). With `AI_BATCH` on,
the reads go first as one batch at half the price, sent only when all of it
could fit under that ceiling (SW-044).

**Retries do not repeat paid work.** Each completed step (plan, searches,
triage, retrieval, synthesis, review) is saved with the job, and per-source
readings are cached with the stored documents. An automatic retry, or the
dashboard's *Retry* on a failed job, resumes after the last completed step;
the Activity panel marks reused steps "reused from an earlier attempt". Use
*Retry* on the most recent failed job: it holds the saved progress.

The job runs in the embedded worker. A deploy, restart or variable change
during a run returns the job to the queue; the next container resumes it, but
the step that was running starts over.

## Deploying Story Engine 2.0

No new environment variables or services. The pre-deploy command applies
migration `20261004120000_story_engine_2`, which is additive only: four new
enums, nullable columns on `story_candidates`, `engine_version` (default 1) on
`story_packs` and `story_architectures`, and two new tables
(`content_opportunities`, `content_opportunity_claims`). Existing packs and
architectures are not changed: they keep `engine_version = 1` and stay
readable on the Story page. Research tables are untouched.

A saved checkpoint from a story job started before the deploy is ignored (the
prompt version changed), so a Retry of such a job starts its model calls
again. An architecture costs four model calls instead of two (story editor and
content opportunities added).

## Deploying the editorial revision loop and alternative angles

No new environment variables or services. The pre-deploy command applies
migration `20261004150000_story_revisions`, which is additive only: a new job
type value (`STORY_ANGLES`), three nullable columns on `story_architectures`
(`revision_of_id`, `exploration_id`, `angle_key`) and a new table
`story_explorations`. Existing architectures are not changed (they read as
"built from the selection"); research tables are untouched.

The story prompt version changed (`story-2.1-2026-10-04.1`), so a Retry of a
story job started before the deploy starts its model calls again. A revision
costs the same four calls as an architecture; an angle exploration costs one.

## Deploying Script Engine 1.0

No new services. Two optional variables: `SCRIPT_MAX_COST_USD` (default 15)
and `SCRIPT_MODELS` (per-step model overrides; unset = `AI_MODEL` for every
step). The pre-deploy command applies migration
`20261005010000_script_engine`, which is additive only: two new enums
(`ScriptBlockClass`, `SectionReviewStatus`), nullable or defaulted columns on
the milestone-1 tables `scripts` (engine version, content, quality report and
flag, stats, target duration, word count, `revision_of_id`, `job_id`) and
`scenes` (sequence number, plan, the editor's review status, notes, reviewer
and time), and two new tables `script_blocks` and `script_block_claims`.
No existing row is changed; research and story tables are untouched.

With `AI_PROVIDER=anthropic`, `/api/health` (asked with the dashboard
password) lists `SCRIPT` among the real
stages. A project whose architecture is approved shows a **Script** page:
*Generate Script Draft* runs five model calls (planner, writer, script editor,
fact checker, performance) and stops in *Script review*. Nothing is voiced;
approving the script does not start anything.

## Deploying Writing Engine 2

No new services, no new required variables. The pre-deploy command applies
migration `20261005130000_writing_engine_2`, which is additive only: one new
enum (`WritingExampleStatus`) and one new table (`writing_examples`, the house
candidates from approved scripts). No existing row is changed; the Voice
Engine's tables and code are untouched.

The script prompt version changed (`script-2.0-2026-10-05.2`) and the script
job has a new step, `narrate`: a Retry of a script job started before the
deploy starts its model calls again. A draft now makes six model calls
(planner, writer, narration pass, script editor, fact checker, performance);
a refinement or a section rewrite five; the stand-alone **narration pass** on
a version (Script page → *Human Narration Pass on vN*) four. Set
`SCRIPT_NARRATION_MODES=none` to keep drafts and refinements at their earlier
cost and run the pass only on demand.

The corpus is part of the build (`modules/writing/corpus`, bundled): nothing to
upload. The **House style** page (`/writing`) shows it.

## Deploying the narrative refinement

No migration, no new variables. The script prompt version changed
(`script-1.2-2026-10-05.1`), so a Retry of a script job started before the
deploy starts its model calls again. The refinement's house style is built
in; the *Director's instructions* field is optional. The writer step's output budget is now
the model's full 128k tokens (a model with a smaller output limit set for the
`write` step through `SCRIPT_MODELS` would be refused by the provider). A
refinement makes four model calls.

## Deploying the Script Quality Rules

No migration, no new variables, no new model calls. The script prompt version
changed (`script-1.3-2026-10-05.1`): a Retry of a script job started before the
deploy starts its model calls again. Saved versions keep the quality report
they were made with; the new rules apply to new versions and to a version
re-checked by an edit — where one new rule blocks approval (a documented or
uncertain block naming a real person that cites no claim about them). A
script job's log now has a line *Script quality rules on vN* when it starts
from a version, and *Script quality rules, vN → vM* before *saved for
review*, with the full digest in the event's data.

## Deploying granular review and the performance budget

No migration, no new variables. The reviewer-change record, the report's
measurements and judgments and the job option are new optional fields in JSON
columns that already exist; older versions read as before. The script prompt
version changed (`script-1.4-2026-10-05.1`), and the reviewers' patch format
now carries a reason per change: a Retry of a script job started before the
deploy starts its model calls again. The generate, revise and refine panels
have an option, off by default, to let the performance pass run past the
runtime maximum.

## Deploying Voice Engine V1 (ElevenLabs v4)

No new services beyond the bucket. The pre-deploy command applies two
migrations, both additive only:

- `20261005070000_voice_engine`: the voice tables (`voice_profiles`,
  `voice_runs`, `voice_chunks`, `voice_generations`, `voice_assemblies`,
  `voice_pronunciations`), the `VOICE_REVIEW` status, the VOICE gate and
  `approvals.voice_assembly_id`;
- `20261006090000_voice_v4_production`: the enum values `IN_REVIEW` (a take
  awaiting review) and `EXPRESSIVE` (a performance strategy), and two
  nullable columns on `voice_generations`, `performance_text_hash` and
  `variant` (an A/B take's label). The new values are not used inside the
  migration itself, as PostgreSQL requires.

No existing row is changed: a current take stored as `GENERATED` reads as
*To review*, and an assembly made before audio assets were recorded in its
entries gets them from its takes. Both migrations are applied in
production. The real VOICE stage runs when the script stage is real
(`AI_PROVIDER=anthropic`); with `VOICE_PROVIDER=mock` every take is a
labelled MOCK beep. Real voice needs real storage: see [Enabling real
narration](#enabling-real-narration-elevenlabs--a-railway-bucket).

## Deploying saved voice profiles (Voice Engine V1, final)

No new services or variables. The pre-deploy command applies one
migration, additive only:

- `20261006120000_voice_saved_profiles`: two tables,
  `voice_profile_families` (a saved profile: name, description, archived,
  library default) and `voice_selections` (a project's choice of profile
  per language version, its overrides and a revision); nullable columns
  `voice_profiles.family_id`, `based_on_id` and `origin`, with a unique
  index on `(family_id, version)`; and a nullable `config` on `voice_runs`
  and `voice_generations` (what each run and take was made with). The
  backfill makes one family per existing profile name, provider and
  language (versions keep their names and numbers; a name used for several
  gets "(provider, language)" after it), and for each provider and
  language makes the family of the newest active version — the one new runs
  used — the library default. No existing column value, row or enum
  changes.

In production after it: "House narrator" is one family, the library
default for `elevenlabs` / `en`, with v1 (`01a10ecc-…`) current. Its stored
config (the earlier shape) is untouched and read as before. Tulip Mania has
no selection row, so it narrates with the library default, exactly as
before. Runs 1–7 and their takes have no `config` and read as
reconstructed. The deploy generates nothing and saves no profile.

**Rollback.** Code from before ignores the new tables and columns. Versions
written since are `active = false`, so its `activeProfile` still finds House
narrator v1; runs still carry `strategy` and `settings`. Under the old code
a version saved in the new shape reads with the house voice settings (a
stated limit), and versions it writes have no family: new code adopts them
into a family the next time it plans. Never revert the migration by hand
(there is no down migration, and it changes no existing value).

### Post-deploy verification (read-only, nothing paid)

With the dashboard's credentials, against production. None of these calls
writes a row or reaches ElevenLabs (reads never create profiles).

1. `GET /api/health` (with the dashboard password; without it only `status`
   is returned): 200, `storage: ok`, `voice: ok`.
2. `GET /api/voice/profiles`: one family, "House narrator", `isDefault:
   true`, `archived: false`, provider `elevenlabs`, language `en`,
   `versions: 1`, `current.version: 1`, `current.origin.kind: LEGACY`,
   `runs: 7`; `settings` lists ElevenLabs' five descriptors and `provider.models`
   includes `eleven_v4`.
3. `GET /api/projects/tulip-mania/voice/selection`: `mode: DEFAULT`,
   `revision: 0`, `profile` House narrator v1, `problem: null`, `overrides:
   {}`, `effective.model: eleven_v4`.
4. `GET /api/projects/tulip-mania/voice?run=3`: `run.configuration.reconstructed:
   true`; `run.configuration.effective` EXPRESSIVE, chunking 20–30 words,
   context 200 / 120 without stitching, number style UK, `eleven_v4`,
   `mp3_44100_128`; `run.characters: 1577`; `run.cost.reported:
   [{ name: character-cost, quantity: 174 }]` and `run.cost.reestimated:
   true` (the estimate now from the characters sent: about $0.13 at $0.08
   per 1,000, where its ledger rows add up to $0.01392). The Run tab reads
   "sent 1,577 characters · provider reported 174 (character-cost header)".
5. The same view's `pronunciations`: "Meet Thijs" has `withdrawn: Thijs`
   (listed apart on the Pronunciation tab, no longer blocking); no row was
   changed.
6. The dashboard's *Voice profiles* page and the Voice page's *Production
   profile* tab load at 360 px with no console error.

Nothing is generated and nothing is saved as a profile here: saving run 3
and the regeneration test are the operator's (below).

### Operator runbook: the accepted configuration as Tulip's profile, then the regeneration test

In production steps 1 and 2 are done: run 3 was saved as "House
Documentary — Expressive", made the library default and used for Tulip.
Start at step 3 to check it.

1. **Save run 3.** Voice → pick *Run 3 · C expressive* in the run list at
   the top → *Save this run's configuration as a voice profile* → a name →
   *Save profile*. It is saved as v1 of a new profile (origin: voice run 3
   of tulip-mania, reconstructed), with EXPRESSIVE, 20–30 words, 200 / 120
   characters of context, `eleven_v4` and the House narrator v1 voice and
   settings. It becomes the library default only if you make it so.
2. **Use it for this project.** *Use for this project*. The *Production
   profile* tab shows it, following its current version; the project's
   events record the choice ("Voice profile for en: …, follows the current
   version (v1)…"). There were no project overrides to clear.
3. **Run 3 is now "your chosen run".** It is the run the project's voice
   profile was saved from, so every page treats it as the producer's
   choice: the run list reads "Run 3 · C expressive · a/11 approved · ★
   your chosen run" (every run shows how many of its takes are approved),
   the Voice page opens on it when you come from the tabs, and the
   Overview's *Next step* card, under the title, names it ("Approve the
   takes of Voice run 3 (C expressive): a of 11 approved." with *Approve
   run 3's takes →*, or, once they are, "Plan the storyboard for Voice run
   3 (C expressive)."). If another run carries the ★, the project's
   profile is no longer the version saved from run 3 (it was edited into a
   new version, or another profile is in use): the ★ then goes to the
   newest run with every take approved, else the newest run. Pick run 3 in
   the list anyway; *★ Go to your chosen run* returns to the starred one.
   Read-only check: `GET /api/projects/tulip-mania` has `narration.chosen`
   with `number: 3`, `variant: "C expressive"`, `reason: PROFILE` and its
   `takes`.
4. **The regeneration test.** On another run of the opening (pick *Run 2
   · B restrained* in the list), so that run 3 — the one to storyboard —
   keeps its takes and its assembly (a regenerated chunk re-assembles its
   run, and a storyboard planned on the earlier assembly no longer
   matches): a chunk card → *Regenerate with…* → *The production profile
   now* (or *A temporary override*, e.g. stability 0.3) → regenerate. One
   new take of one chunk, labelled "production profile · House
   Documentary — Expressive v1" (or "temporary override · stability 0.3"),
   *To review* (approve it on its card if you keep it); the profile is
   unchanged. The job's `voice regeneration summary` names the take's
   configuration (base, override, profile, differs) and its cost ("sent …
   characters; provider reported … (character-cost header)").

Lower on an audition's page, *Before this can be the final narration*
lists what only the film's final narration needs (*Narrate the whole
script*: "An audition run narrates 10 of 80 blocks…"; *Decide how names
are said*: "Pronunciations to decide: …"), each with a link to the tab
that does it. None of it stops approving takes or storyboarding this
audition.

## Deploying Storyboard Engine V1

No new services. Four optional variables (`STORYBOARD_MAX_COST_USD`,
`STORYBOARD_MODELS`, `VISUAL_PRICE_OVERRIDES`, `ARCHIVAL_USD_PER_ITEM`;
[Environment variables](#environment-variables)); unset, planning is held
under $5 per job and the forecasts use the published list prices in the
code, with archival items unpriced. The pre-deploy command applies one
migration, hand-written and additive only:

- `20261007090000_storyboard_engine`: the `STORYBOARD_APPROVED` status and
  the `STORYBOARD_PREVIEW` job type (added after `STORYBOARD_REVIEW` and
  `VISUAL_PLAN`, unused inside the migration); eight enums; the storyboard's
  pins and figures as new nullable or defaulted columns on `storyboards`
  and `shots` (`shots.visual_type` becomes optional); `storyboards.status`
  cast in place from `ArtifactStatus` to `StoryboardStatus` (every old value
  exists in the new type, so no row changes); eleven tables (`visual_beats`,
  `visual_beat_blocks`, `visual_beat_claims`, `shot_blocks`, `shot_claims`,
  `continuity_subjects`, `shot_subjects`, `storyboard_decisions`,
  `visual_profile_families`, `visual_profiles`, `visual_selections`). No
  column or row is dropped; nothing is backfilled; the five visual profile
  presets are made by the code the first time the library is read.

With `AI_PROVIDER=anthropic` the deploy registers the real VISUAL_PLAN and
STORYBOARD_PREVIEW stages (the mock VISUAL_PLAN, which called the model and
saved nothing, is gone), the STORYBOARD gate hook and the hard stop:
VISUAL_GENERATION and INFOGRAPHIC are refused on enqueue and on retry in
every status, and a job of either type already queued fails in the worker
without calling anything. The deploy generates nothing and plans nothing.

**Rollback.** Code from before never reads or writes storyboards, so it
ignores the new tables and columns; but it does not know the
STORYBOARD_APPROVED status or the STORYBOARD_PREVIEW job type (a project or
job in them would not load), and it brings back the mock VISUAL_PLAN (a
model call that saves nothing) and loses the hard stop. Roll back only while
no project is in STORYBOARD_APPROVED and no STORYBOARD_PREVIEW job exists.
Never revert the migration by hand (there is no down migration, and it
changes no existing value).

### Pre-flight (read-only, before the deploy)

Run against production with `psql` (nothing here writes):

```sql
SELECT count(*) FROM storyboards; SELECT count(*) FROM shots;            -- expected 0 (no code wrote them before)
SELECT status, count(*) FROM projects GROUP BY status;                   -- any project at or after VISUAL_PLANNING?
SELECT slug, status, phase_seq FROM projects WHERE slug = 'tulip-mania';  -- expected VOICE_REVIEW
SELECT type, status, count(*) FROM jobs WHERE type IN ('VISUAL_GENERATION','INFOGRAPHIC') GROUP BY 1, 2;  -- old jobs the retry guard holds
-- run 3 of Tulip: its newest assembly, and every current take with provider timings, no blocking QA finding
SELECT r.number, a.version, a.status, a.total_duration_ms, a.complete
  FROM voice_runs r JOIN voice_assemblies a ON a.run_id = r.id
 WHERE r.project_id = (SELECT id FROM projects WHERE slug = 'tulip-mania') AND r.number = 3 ORDER BY a.version DESC LIMIT 1;
SELECT c.chunk_index, g.status, g.alignment->>'source' AS timings,
       (SELECT count(*) FROM jsonb_array_elements(COALESCE(g.qa, '[]'::jsonb)) f WHERE f->>'severity' = 'BLOCKING') AS blocking
  FROM voice_chunks c JOIN voice_generations g ON g.id = c.current_generation_id
  JOIN voice_runs r ON r.id = c.run_id
 WHERE r.project_id = (SELECT id FROM projects WHERE slug = 'tulip-mania') AND r.number = 3 ORDER BY c.chunk_index;
-- the ceiling of "factual visuals traceable": claims of run 3's narrated blocks with a verified quote from a retrieved source
WITH run AS (
  SELECT r.script_id, r.language_version_id, ARRAY(SELECT jsonb_array_elements_text(r.scope->'blockKeys')) AS keys
    FROM voice_runs r WHERE r.project_id = (SELECT id FROM projects WHERE slug = 'tulip-mania') AND r.number = 3
)
SELECT count(DISTINCT b.id) AS blocks, count(DISTINCT cl.id) AS claims,
       count(DISTINCT cl.id) FILTER (WHERE cc.quote_verified AND s.retrieval_status = 'RETRIEVED') AS traceable
  FROM run JOIN script_blocks b ON b.script_id = run.script_id AND b.block_key = ANY (run.keys)
  JOIN scene_narrations n ON n.id = b.narration_id AND n.language_version_id = run.language_version_id
  LEFT JOIN script_block_claims sbc ON sbc.block_id = b.id
  LEFT JOIN research_claims cl ON cl.id = sbc.claim_id
  LEFT JOIN claim_citations cc ON cc.claim_id = cl.id
  LEFT JOIN sources s ON s.id = cc.source_id;
```

Expected: `storyboards` and `shots` empty (a pre-engine row
would fail the project page; delete nothing, report it), Tulip in
VOICE_REVIEW, run 3's newest assembly v1 IN_REVIEW of about 109.8 s, every
take IN_REVIEW with `PROVIDER` timings and no blocking finding ("Approve
all" skips a take that has one), 10 blocks, and `traceable` against `claims`
as the most "factual visuals traceable" can reach (fewer means expected
EVIDENCE_MISSING findings). Check the Anthropic credit balance.

### Post-deploy verification (read-only, nothing paid)

1. `GET /api/health` (with the dashboard password): `realStages` includes `VISUAL_PLAN` and
   `STORYBOARD_PREVIEW`.
2. `GET /api/visual/catalog`: `version` `2026-10-06.2` (with `+<8 hex>` when
   price overrides are set); every rate has a source, a check date and a
   confidence; archival and stock have no rate unless set.
3. `GET /api/visual/profiles`: the five presets, Cinematic History the
   library default, each with no provider preference. (This first read makes
   the presets; it writes nothing else.)
4. `GET /api/projects/tulip-mania/storyboard`: no versions, `realStage:
   true`, planning allowed; `…/storyboard/inputs`: `kind: PREVIEW`, run 3
   with its assembly and "takes 0/11 approved", the ceiling.
5. `POST /api/projects/tulip-mania/jobs {"type":"VISUAL_GENERATION"}`, sent with the header
   `x-studio-action: 1` (without it every write is answered 403, KI-917): 409
   "Visual generation is the next milestone; it starts only after the
   storyboard is reviewed and accepted". Nothing is queued.

### Operator runbook: the opening storyboard (preview), inspected, edited, approved

Nothing below generates a picture, a video or audio. The only paid step is
planning (step 3), a few model calls under the ceiling.

Follow the *Next step* card under the project's title (on the Overview,
Voice and Storyboard pages, visible on a phone without scrolling): one
sentence and one button, worked out from where the project stands, with
run 3 — "your chosen run", the run the project's voice profile was saved
from (★ in the Voice page's run list) — already picked. "→" on the button
opens another page; "↓" goes further down the page you are on, and the
part it opens is outlined for a moment.

1. **Visual profile.** *Visual profiles* (header): pick the library default
   if you want another, then on the Storyboard page's inputs strip *Change* →
   the profile for Tulip → save (or keep the library default, Cinematic
   History). The project's events record the choice.
2. **Approve run 3's takes** (recommended before planning; no spend). The
   card reads "Approve the takes of Voice run 3 (C expressive): a of 11
   approved." → *Approve run 3's takes →* opens the Voice page on run 3 at
   *Takes of run 3* → listen, then *Approve all takes without blocking
   findings*. The line under it says what happened: "Approved 11 takes",
   "All 11 takes were already approved", or "Approved 9; 2 need a look
   first (blocking findings on #4, #7)" — those chunks are listed under
   *What stops approving a take*: listen and approve each on its card, or
   regenerate it. When all are approved the box reads "11/11 takes approved
   — every take of this run is approved." and the approve button goes.
   Approving takes does not rebuild the assembly, so a storyboard planned
   before or after stays valid. Leave *Before this can be the final
   narration* lower down (the audition narrates 10 of 80 blocks;
   pronunciations to decide): it is for the film's final narration and
   stops neither this step nor the next.
3. **Plan.** *Storyboard this run →* in the same box (greyed, with "Approve
   this run's takes first", until every take is approved), or the card's
   *Plan the storyboard →* ("Plan the storyboard for Voice run 3 (C
   expressive).") opens the Storyboard page at *Plan the storyboard*, run 3
   chosen and named: "Voice run 3 · C expressive · 11/11 takes approved ·
   1:50 · ★ your chosen run" (its newest assembly; another run or
   approach under *Change the narration or the approach*, not needed here).
   Tick the confirmation (a paid planning job, at most the planning
   ceiling, $5.00 by default; nothing generated) → *Plan the storyboard
   (preview)*. A STORYBOARD_PREVIEW job runs and the card reads "In
   progress — The storyboard is being planned…"; the project stays in
   VOICE_REVIEW. (Planned while takes are still to review, the version is
   timed on real audio but provisional, and cannot be approved until they
   are.)
4. **The summary line.** In Railway's logs, filter by the job id: one line
   `storyboard summary: v1 PARTIAL run 3 assembly v1 fp=… 0–109.8 s · beats …
   · shots … · avg … · treatments {…} · relations {…} · cost $… (MIXED,
   unpriced n) · QA blocking b {…} / warnings w {…} · normalizations m ·
   evidence traced t/f · continuity subjects c (requires reference: r) ·
   narration takes a/11 approved · model calls k, $… planning spend · project
   status VOICE_REVIEW (unchanged)`, with the same figures as JSON fields.
5. **Inspect** v1 on the page and report each point as found:
   - timing from the audio: the runtime equals the assembly's; the Timeline's
     cuts sit at cut points; no UNALIGNED_TAKE, no gap or overlap;
   - factual visuals traceable: the Evidence tab's coverage `t/f`; an
     untraced factual shot is a blocking EVIDENCE_MISSING (fix it by an edit
     or report it open);
   - treatments varied: the Overview bar; TREATMENT_REPETITION /
     TREATMENT_DOMINANT warnings;
   - the forecast: MIXED or UNPRICED where nothing is verified, never $0 for
     an unpriced shot;
   - continuity: "Requires … continuity asset" on fictional and recurring
     subjects;
   - the model's output: the QA tab's normalization list, empty or explained.
6. **Approve v1** (if the takes are approved and nothing blocks): the card
   reads "Review storyboard v1 and approve it." → *Review storyboard v1*
   → *Your decision on v1 (a preview)* → *Approve v1*. Anything that still
   stops it is listed above the button under *Approval needs* (takes to
   approve, a blocking finding, a rejected shot), and the button stays
   greyed until it is dealt with (the server refuses it too: "the
   narration it is timed against is not approved (takes a/11 approved)").
   Approved, the card moves on to "Storyboard v1 is approved.
   Narrate the whole script…": that is the next milestone, not this
   runbook. The project's status does not change; this is not the film's
   storyboard approval (the STORYBOARD gate).
7. **v1's digest, before the edit** (read-only; repeat after step 8, the two
   must be equal — only v1's status columns may change):

   ```sql
   \set v1 '<v1 storyboard id>'
   SELECT md5(string_agg(row, E'\n' ORDER BY row)) AS v1_digest, count(*) AS rows FROM (
     SELECT 'storyboard ' || (to_jsonb(s) - 'status' - 'decided_by' - 'decided_at' - 'updated_at')::text AS row FROM storyboards s WHERE s.id = :'v1'
     UNION ALL SELECT 'shot ' || (to_jsonb(sh) - 'updated_at')::text FROM shots sh WHERE sh.storyboard_id = :'v1'
     UNION ALL SELECT 'beat ' || to_jsonb(b)::text FROM visual_beats b WHERE b.storyboard_id = :'v1'
     UNION ALL SELECT 'shot_block ' || to_jsonb(x)::text FROM shot_blocks x JOIN shots sh ON sh.id = x.shot_id WHERE sh.storyboard_id = :'v1'
     UNION ALL SELECT 'shot_claim ' || to_jsonb(x)::text FROM shot_claims x JOIN shots sh ON sh.id = x.shot_id WHERE sh.storyboard_id = :'v1'
     UNION ALL SELECT 'shot_subject ' || to_jsonb(x)::text FROM shot_subjects x JOIN shots sh ON sh.id = x.shot_id WHERE sh.storyboard_id = :'v1'
     UNION ALL SELECT 'beat_block ' || to_jsonb(x)::text FROM visual_beat_blocks x JOIN visual_beats b ON b.id = x.beat_id WHERE b.storyboard_id = :'v1'
     UNION ALL SELECT 'beat_claim ' || to_jsonb(x)::text FROM visual_beat_claims x JOIN visual_beats b ON b.id = x.beat_id WHERE b.storyboard_id = :'v1'
     UNION ALL SELECT 'subject ' || to_jsonb(c)::text FROM continuity_subjects c WHERE c.storyboard_id = :'v1'
   ) t;
   ```

   (`SELECT id, version, status FROM storyboards WHERE project_id = (SELECT id FROM projects WHERE slug = 'tulip-mania') ORDER BY version;`
   gives the id.)
8. **Edit one shot.** Shots → a shot → *Edit* (its treatment or description;
   preferably one that fixes a finding) → save. v2 is saved IN_REVIEW with no
   model call. If v1 was approved it stays APPROVED, and its page says "the
   approval applies to v1: v2 differs in 1 shot(s)"; shots you decided on v1
   and did not change carry their decision ("carried from v1"), the edited
   one is pending. If v1 was not approved it is SUPERSEDED. Run step 7's
   query again: the digest is unchanged.
9. **Approve v2** if it is clean and the takes are approved: v1 becomes
   SUPERSEDED, recorded as such.
10. **Report** (the brief's list): the version(s), shot and beat counts,
    treatment breakdown, runtime, the forecast (basis, unpriced), warnings,
    continuity findings, evidence coverage as measured, normalizations;
    state plainly that it is a preview of the opening (n of N blocks), the
    takes' approval level, which path was taken (v1 approved, or not and
    why), that the project gate was not passed and the status is unchanged,
    and that nothing was generated.
11. **HARD STOP.** No visual generation until the storyboard has been
    reviewed and accepted.

## Environment variables

`✓` = read by V1 code. Planned variables are documented now so the shape is
agreed, but they are not read yet.

| Variable | Default | V1 | Notes |
|---|---|---|---|
| `NODE_ENV` | `development` | ✓ | `production` on Railway |
| `PORT` | `3000` | ✓ | Injected by Railway |
| `HOST` | `0.0.0.0` | ✓ | |
| `LOG_LEVEL` | `info` | ✓ | `debug` also logs dashboard polling requests |
| `DATABASE_URL` | — | ✓ | **Required** |
| `DATABASE_POOL_SIZE` | `10` | ✓ | Connections per process |
| `DASHBOARD_USER` | `admin` | ✓ | |
| `DASHBOARD_PASSWORD` | — | ✓ | **Required in production**, ≥ 12 chars |
| `WORKER_ENABLED` | `true` | ✓ | Embedded worker in the web process |
| `WORKER_POLL_INTERVAL_MS` | `1000` | ✓ | |
| `WORKER_CONCURRENCY` | `1` | ✓ | Parallel jobs per process |
| `JOB_MAX_ATTEMPTS` | `3` | ✓ | |
| `JOB_LOCK_TIMEOUT_MS` | `900000` | ✓ | RUNNING job without heartbeat this long is recovered |
| `AI_PROVIDER` | `mock` | ✓ | `mock` or `anthropic` |
| `RESEARCH_PROVIDER` | `mock` | ✓ | `mock` or `tavily` |
| `VOICE_PROVIDER` | `mock` | ✓ | `mock` or `elevenlabs` |
| `STORAGE_PROVIDER` | `mock` | ✓ | `mock` (in memory, lost on restart) or `s3` |
| `VIDEO_PROVIDER`, `RENDER_PROVIDER`, `PUBLISHING_PROVIDER` | `mock` | ✓ | Only `mock` is implemented; other values fail at startup with a clear message |
| `ANTHROPIC_API_KEY` | — | ✓ | Required when `AI_PROVIDER=anthropic` |
| `AI_MODEL` | `claude-opus-5-5` | ✓ | Default model for every AI task (research, story, script); cost is estimated from the served model's published token prices |
| `AI_BATCH` | `on` | ✓ | `on` or `off` (SW-044). On: the research reads and the render's staging go through the AI provider's batch service at half the price; a step waits at most 60 minutes for its batch, then asks what it did not answer at the normal price. `off`: every call one by one at the normal price, as before. Not a secret; a malformed value stops the server at startup. The MOCK AI has no batch service |
| `TAVILY_API_KEY` | — | ✓ | Required when `RESEARCH_PROVIDER=tavily`, unless keyless |
| `TAVILY_ACCESS_MODE` | `api-key` | ✓ | `keyless` = Tavily's free, rate-limited access ($0) |
| `TAVILY_USD_PER_CREDIT` | `0.008` | ✓ | Your plan's price; Tavily reports credits, so dollar cost is an estimate |
| `RESEARCH_MAX_COST_USD` | `40` | ✓ | Per-run ceiling; the run stops (FAILED, not retried) once recorded spend passes it |
| `RESEARCH_MAX_SOURCES` | `45` | ✓ | Sources whose full text is retrieved and read per run |
| `STORY_MAX_COST_USD` | `15` | ✓ | Per-job ceiling for story mining, story architecture (and revisions) and angle explorations; the job stops (FAILED, not retried) once recorded spend passes it |
| `SCRIPT_MAX_COST_USD` | `15` | ✓ | Per-job ceiling for a script draft, section rewrite or revision; same behaviour |
| `SCRIPT_MODELS` | — | ✓ | Optional per-step models for the script, e.g. `perform=<model>,edit=<model>` (steps: plan, write, narrate, edit, factCheck, perform); unset steps use `AI_MODEL`. With the real AI provider, a malformed value stops the server at startup |
| `SCRIPT_NARRATION_MODES` | `all` | ✓ | Writing Engine 2: the script modes the Human Narration Pass runs in — `all`, `none` (only the stand-alone narration pass), or a list such as `DRAFT,REFINEMENT`. A malformed value stops the server at startup |
| `WEB_DIST_DIR` | `apps/web/dist` | ✓ | Override only for unusual layouts |
| `RAILWAY_GIT_COMMIT_SHA` | — | ✓ | Set by Railway; shown in `/api/health` (the full report, asked with the dashboard password) |
| `TEST_DATABASE_URL` | — | tests | Integration tests only; DB name must contain `test` |
| `ELEVENLABS_API_KEY` | — | ✓ | Required when `VOICE_PROVIDER=elevenlabs`; server-side only |
| `ELEVENLABS_VOICE_ID` | — | ✓ | The voice of the first voice profile (profiles are versioned in the dashboard; nothing is hard-coded) |
| `ELEVENLABS_MODEL_ID` | `eleven_v4` | ✓ | Production default; no automatic fallback to another model |
| `ELEVENLABS_OUTPUT_FORMAT` | `mp3_44100_128` | ✓ | `mp3_*`, `wav_*` or `pcm_*` (opus/µ-law cannot be measured or joined without transcoding). 192 kbps MP3 needs Creator+, 44.1 kHz PCM/WAV Pro+ |
| `ELEVENLABS_USD_PER_1K_CHARS` | — | ✓ | Your plan's price, used for every model; unset, the estimate uses the documented API list price per model (v4: $0.08). ElevenLabs reports characters, so dollar cost is an estimate |
| `VOICE_CONFIRM_CHARACTERS` | `3000` | ✓ | Above this a run or regeneration must be confirmed; the whole script, every comparison, every A/B and a regeneration of every chunk always are |
| `VOICE_MAX_CHARACTERS` | `40000` | ✓ | Ceiling on what one voice job may send: a plan above it is blocked, generating it is refused, a running job stops sending at it. Production: `12000` (the hard stop: the opening experiment fits, a full narration does not) |
| `VOICE_CONCURRENCY` | `2` | ✓ | Takes generated at once (1 when stitching) |
| `STORYBOARD_MAX_COST_USD` | `5` | ✓ | Per-job ceiling on a storyboard job's planning spend (its model calls only, never the visuals it forecasts); the job stops (FAILED, nothing saved) before a call that would pass it. 0.5–200 |
| `STORYBOARD_MODELS` | — | ✓ | Optional per-step models for the storyboard, e.g. `shots=<model>` (steps: beats, shots, repair); unset steps use `AI_MODEL`. A malformed value stops the server at startup |
| `VISUAL_PRICE_OVERRIDES` | — | ✓ | Optional: your plan's visual prices for the forecasts, JSON `[{"provider": "…", "checkedAt": "YYYY-MM-DD", "confidence": "PLAN_PRICE" \| "ASSUMPTION", "note": "…", "rates": [{"model": "…", "unit": "…", "usdPerUnit": …}]}]` (provider ids and units as `GET /api/visual/catalog` lists them; a rate without `model` applies to all the provider's models). An entry **replaces that provider's whole price list**: a model it leaves out becomes unpriced (never $0). An unknown provider or model, a unit its models are never billed in, a price set twice, a bad date or a negative price stops the server at startup |
| `ARCHIVAL_USD_PER_ITEM` | — | ✓ | Optional assumed licence price per archival or document item and the day you set it, `"<usd>@<YYYY-MM-DD>"` (e.g. `25@2026-10-07`); unset, archival items are unpriced |
| `ANIMATION_MAX_COST_USD` | `3` | ✓ | Ceiling on one animated render's spend (its choreographer calls and the cast images the channel's library lacks); a request above it, or whose estimate is above the request's own `maxCostUsd`, is refused, and a running render makes no paid call that would pass it (the section is simply staged, the image's elements left out, the report says so). 0.1–50 |
| `ANIMATION_MODEL`, `ANIMATION_RENDER_CONCURRENCY` | —, CPU count | ✓ | Optional: the choreographer's model (unset: `AI_MODEL`); Remotion browser tabs at once |
| `ANIMATION_GAP_READER_MODEL` | — (off) | ✓ | Optional, paid: the vision model a render asks, once per drawing, which of the white its free tests leave inside a cast drawing is paper seen through it (cleared) and which is a white thing (kept). About US$0.02 to 0.04 a question on a model of `AI_MODEL`'s class; at most 15% of a render's ceiling in one render, and never what the render's estimate says its other steps need. Unset: nobody is asked. `QA_MODEL` must differ from it |
| `ANIMATION_KEEP_CAST_FROM` | — (the story's last finished render) | ✓ | Optional (KEEP-1, KI-886): a story keeps its cast (its people, places and things) from one render to the next. Where it has none kept yet, the id of the finished render of that story whose cast its next render keeps. A render of another story, or unset: the story's last finished render. Once a render has kept the story's cast, the kept cast is taken and this is not read |
| `ANIMATION_KEY_GUARD` | `on` | ✓ | Optional (KEYGUARD-1, KI-895, SW-148): `on`, each story's drawings are its own: a story made from here on files every drawing under a key that ends in its own tag and sees only those rows of the channel's library; a story from before the tags (story 1) keeps its plain keys. `off`: a drawing is found by its key alone, as before. For an emergency only: a story whose cast plan was derived reads as from before the tags after three finished renders with it off |
| `ANIMATION_KEEP_STAGING` | `report` | ✓ | Optional (STAGEKEEP-1, KI-896, SW-151): `report`, a finished render keeps what it settled on for each shot (two small files in the story's storage), and the next render says how many shots it would take from that while every shot is still staged as before; nothing a render asks, builds or costs changes. `on`: a shot told nothing new is taken with no choreographer call; switch it on only while nothing renders, and see KI-896 for what is open. `off`: nothing is kept, read or said (a job carried on with Retry keeps the take it saved). In every mode a shot the render itself flagged (it still breaks a staging rule, or its look was scored broken) is not kept, a job carried on that did not note what its choreographer was told writes no file, and a file kept in an older format is said as that and every shot is staged (KI-896). A value other than these three stops the server at start-up, naming the variable |
| `ANIMATION_KEEP_STAGING_FROM` | — (the story's last finished render) | ✓ | Optional (STAGEKEEP-1): a render (its id) whose kept staging that render's own story reads on purpose in its next render, whatever its last finished render is. One setting for every story, naming a render of one of them: a render of any other story reads its own kept staging, as with nothing set, and so does every story where the id is of no render (KI-896). Where the named render has no kept copy, nothing is taken: every shot of its story is staged; a copy that cannot be read is said as that, and one kept in an older format is said as that and staged in full. Not yet run through a real render (KI-896) |
| `SFX_REUSE_ACROSS_VIDEOS` | `false` | ✓ | Sound effects (SW-030, a channel whose profile has `sfx`): `true` keeps each generated sound in the shared library, so every later video reuses it (about $0.25 for a five-minute story's first sounds, then less as the library fills); `false` (the default) generates each render's sounds for that render only (reused within the video, never by another). Off until the owner confirms that keeping the sounds is within the provider's sound-effects terms (KNOWN_ISSUES KI-322); switching it on is this one variable, no deploy of code |
| `RENDER_PROBE_AT_BOOT_SECONDS` | — | ✓ | Optional: the render-speed probe (`/api/ops/render-probe`) runs once about 90 s after startup, unless a render or assembly job runs, and logs its numbers ("render probe finished"). Set it to measure the instance without signing in; unset it after |
| `AUTOPILOT_ENABLED` | `false` | ✓ | The autopilot's kill switch. For a channel at autonomy level L1 the Judge scores every stage gate between Gate 1 (the research dossier) and Gate 2 (the finished render); `true`: the autopilot acts on its verdicts (approves as `judge`, sends work back with the fixes at most twice per gate — the narration's takes once — escalates), and starts the next stage after each approval; `false`: the Judge only advises (judgements recorded and shown on the project's Judge panel), nothing is approved, sent back or started. Channels are L0 (all human) until a person changes them |
| `STUDIO_MAX_VIDEO_COST_USD` | `15` | ✓ | Per-video budget across all stages: before the autopilot starts a paid step (a stage job, a revision, new takes, the render, the Judge's own call) it adds the step's estimate to the project's recorded spend (provider_calls) and escalates instead when that would pass it. It is a check before a step starts, on the step's usual estimate, and not a limit on what the step then spends: a started stage job runs under its own ceiling (`RESEARCH_MAX_COST_USD` and the like), so a video can end above this figure; only the render is given what is left of it as its ceiling. A step the owner starts by hand is not checked against it. 0.5–500 |
| `JUDGE_MODEL` | — | ✓ | Optional model for the Judge's calls (unset: `AI_MODEL`) |
| `REMOTION_BROWSER_EXECUTABLE` | — | ✓ | Optional: a Chrome Headless Shell for Remotion; unset, the one the image downloads at build time (`/app/node_modules/.remotion`) |
| `LOOK_BENCH_MAX_MINUTES` | `45` | ✓ | The look bench (`POST /api/animation/look-bench`): a run still going after this many minutes is stopped and recorded INTERRUPTED (a run can also be cancelled: `POST /api/animation/look-bench/:runId/cancel`). Up to 1440 |
| `HIGGSFIELD_API_KEY`, `HIGGSFIELD_API_SECRET` | — | planned | Exact credential format confirmed when integrated |
| `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | —, `auto`, — | ✓ | Required when `STORAGE_PROVIDER=s3`; reference a Railway bucket's `ENDPOINT`, `REGION`, `BUCKET`, `ACCESS_KEY_ID`, `SECRET_ACCESS_KEY` |
| `S3_FORCE_PATH_STYLE`, `S3_SIGNED_URL_TTL_SEC` | `false`, `3600` | ✓ | Path-style only for buckets whose Credentials tab says so (older Railway buckets, MinIO); production leaves path style unset (a virtual-hosted bucket). Narration streams through the API and uses no signed URLs |
| `YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET`, `YOUTUBE_REFRESH_TOKEN` | — | planned | |

## Enabling real narration (ElevenLabs + a Railway bucket)

Narration audio is paid for per character, so the app refuses real
narration while storage is in memory. Production (`vidgen`) is configured as
below; its health check reports storage and voice `ok` (2026-10-06). No real
narration has been generated yet.

1. **Bucket.** In the Railway project: *Create* → *Bucket*. Production uses
   the bucket **`media`**: S3-compatible and private, virtual-hosted-style
   URLs, endpoint `https://t3.storageapi.dev`, region `auto`. Do not create
   another one.
2. **Storage variables** on the app service, as variable references to the
   bucket (no secret is copied by hand):

   | Variable | Value |
   |---|---|
   | `STORAGE_PROVIDER` | `s3` |
   | `S3_ENDPOINT` | `${{media.ENDPOINT}}` |
   | `S3_REGION` | `${{media.REGION}}` |
   | `S3_BUCKET` | `${{media.BUCKET}}` |
   | `S3_ACCESS_KEY_ID` | `${{media.ACCESS_KEY_ID}}` |
   | `S3_SECRET_ACCESS_KEY` | `${{media.SECRET_ACCESS_KEY}}` |
   | `S3_FORCE_PATH_STYLE` | **unset** (`false`: virtual-hosted requests, which the bucket uses; `true` only for a bucket whose *Credentials* tab says path-style) |
   | `S3_SIGNED_URL_TTL_SEC` | unset (narration never uses signed URLs: the API streams the audio) |

   Do not use Railway's credential presets that inject `AWS_*` names: the app
   reads only the `S3_*` names above.
3. **Voice variables:** `VOICE_PROVIDER=elevenlabs`, `ELEVENLABS_API_KEY`,
   `ELEVENLABS_VOICE_ID` (a voice that works with Eleven v4 — voice clones
   made before v4 may need retraining for it), `ELEVENLABS_MODEL_ID=eleven_v4`
   (the default; set explicitly in production). Optional:
   `ELEVENLABS_OUTPUT_FORMAT` (default `mp3_44100_128`). A key limited by
   scope needs text to speech, reading voices (the startup check also reads
   the model list) and writing pronunciation dictionaries (approved
   phonemes); a 401, 402, 403 or 404 stops a voice job.
4. **Cost estimates:** ElevenLabs reports characters, not dollars. Unless
   `ELEVENLABS_USD_PER_1K_CHARS` is set, every estimate uses the documented
   API list price (`eleven_v4`: $0.08 per 1,000 characters, checked
   2026-10-05; the pricing page then gave v4 a launch price of $0.022 until
   2026-10-12). Set it to the account's actual rate to make the estimates
   match the bill; it then prices every model. Estimates are labelled
   ESTIMATED and use the characters sent (an upper bound); ElevenLabs'
   `character-cost` header is recorded raw beside them and never priced.
5. **Hard-stop guard:** `VOICE_MAX_CHARACTERS=12000` in production. One job
   (a run, an experiment, a regeneration) may not send more: a plan above
   it is shown as blocked, generating it is refused, and a running job stops
   sending at it. This allows the acceptance experiment (about 10,700
   characters for the seven variants of the opening) and refuses a full
   narration (about 13,500 characters). Raise it only when a full narration
   is wanted.
   `VOICE_CONFIRM_CHARACTERS` (default 3,000) and `VOICE_CONCURRENCY`
   (default 2; set 1 if ElevenLabs answers 429) stay at their defaults.
6. **Migrations:** the pre-deploy command applies them (see [Deploying Voice
   Engine V1](#deploying-voice-engine-v1-elevenlabs-v4)). Production has
   `20261006090000_voice_v4_production` applied.
7. **Verify:** after the deploy, `/api/health` (asked with the dashboard password) shows

   ```
   "providers": [… {"kind":"VOICE","name":"elevenlabs","mock":false}, … {"kind":"STORAGE","name":"s3","mock":false} …],
   "realStages": [… "SCRIPT", "VOICE"],
   "storage": "ok", "storageDetail": "wrote, read back and deleted healthchecks/probe-….txt, then streamed 4096 bytes up and back as healthchecks/probe-….bin and deleted it, in 730 ms",
   "voice": "ok", "voiceDetail": "voice \"…\" found; model eleven_v4 listed"
   ```

   Both checks run once at startup, spend nothing, and are logged once
   (`connectivity check passed`, or a warning naming what failed). A check
   still running reads `"error"` with "Startup check still running" for up
   to 15 s after a start. `storage: "error"` or `voice: "error"` never makes
   the health check fail (only the database does): read the detail, fix the
   variable, and the redeploy checks again. After the first take, the
   bucket's *Files* tab shows `projects/<project id>/<language>/narration_audio/…`.

The browser never sees a key or a bucket URL: audio is streamed by the API
(with byte ranges) behind the dashboard's authentication. Bucket storage is
$0.015 per GB-month; a 15-minute narration in MP3 is about 15 MB plus its
takes.

**Do not deploy or change variables while a voice job runs.** A restart
hands the job back to the queue: untried takes stay pending; a take caught
mid-request is closed as FAILED (its request may have been billed — see the
ledger) and the next attempt makes a new take for that chunk instead of
sending the same one again.

### Operator runbook: the opening audition and the regeneration test

The acceptance run is triggered by the operator in the dashboard; the
engineers check it from the Railway logs (app service, filtered by the
job's `jobId`; every line also carries `jobType: VOICE`). Nothing below approves anything: every take waits for a
human decision.

**Before.** `/api/health` as in step 7. The project (Tulip Mania) has an
approved script version and is in *Script approved* or a *Voice* status. No
other voice job is queued or running.

**1. Plan the acceptance experiment** (nothing is generated, nothing is
paid). Project page → the *Next step* card's *Audition voices →* (or the
**Voice** tab → *Audition & generate*) → the panel
*Acceptance experiment — eleven_v4* → **Plan the acceptance experiment
(nothing is generated)**. The first plan creates the ElevenLabs voice
profile ("House narrator", the library default) from the configured voice,
model and output format, with the house settings (restrained, 20–30 words,
neighbouring text), unless one exists; the *Production profile* tab shows
it. Check, for each of the seven
variants (A plain,
B restrained, C expressive, D over-directed, E no context, F 5–8 s chunks,
G 12–20 s chunks): the chunk count, the planned seconds per chunk (chunks
outside 5–20 s are counted), the characters and the estimated cost; open
*The N chunks* to read exactly what each chunk sends (C adds at most one
deliberate moment per chunk to B's directions; D has a bracket on every
sentence). The total should be about 10,700 characters. A red line instead
of the confirmation box says why it cannot be generated (for example over
`VOICE_MAX_CHARACTERS`): stop there.

Planning also fills the *Pronunciation* tab with the opening's names,
places and foreign words. Decide them there if wanted (terms still to check
do not block an audition, but they are reported in its QA and its log),
then come back and plan again, so the figures include the decisions.

**2. Generate it.** Tick *I confirm all 7 runs (each variant is generated in
full): … characters, … estimated* and press **Generate the acceptance
experiment (7 runs, one job)**. One VOICE job generates the seven runs one
after another, each chunk a separate request; the page shows "Generating
takes…" and fills in as chunks finish. The run picker lists the seven runs.

**3. Listen and read the results.** On any of the seven runs, the
*Comparison "Acceptance experiment" — 7 variants* panel shows each
variant's measured length, mean chunk, characters, cost and its assembled
audio to play whole; *Open run N to review its chunks* opens one. Each
chunk card plays its take and shows *what was sent*. Every take and every
assembly reads *To review*. In the logs, the job has a `voice chunk` line
per chunk, a `voice run summary` per variant and one `voice experiment
comparison` (ARCHITECTURE.md §16, *Acceptance logging*).

**4. Regenerate one chunk.** Pick *Run 2 · B restrained* (the house
default) in the run list at the top (the page opens on the run marked ★
your chosen run).
Note its assembly (*Assembled narration v1 — m:ss*) and pick one chunk.
Press **Regenerate** on that chunk's card: one new take of one chunk (a few
hundred characters, below the confirmation threshold, so no confirmation
is asked). When the job finishes:

- the chunk shows take 2 as current, *To review*, and take 1 under
  *Compare 1 earlier take* (still playable; *Use this take* would make it
  current again);
- the assembly heading reads v2 with the new length, and *Earlier versions
  (1)* still plays v1;
- every other chunk still shows its take 1;
- the log has a `voice regeneration summary`: the chunk's previous take
  and the new one (generation, duration, alignment, ledger row and cost),
  the assembly version and total duration before → after, and the other
  chunks with `othersIntact: true`.

**5. Stop.** This milestone ends with the audition: no full narration.
`VOICE_MAX_CHARACTERS=12000` refuses *The whole script* at planning.

### Browser QA of the Voice page (MOCK, local)

`sh scripts/ui/voice-ui.sh` builds the dashboard, seeds a throwaway
database with a MOCK fixture (`scripts/ui/voice-fixture.ts`: a project with
an approved script, a direction comparison, an audition with a take still
generating and a newer one failed), serves it with the job worker, and
clicks through the Voice page with Playwright at 1280, 412 and 360 px
(`scripts/ui/voice-ui.mjs`): plan, generate an audition, play the assembled
audio, regenerate one chunk, approve, use the previous take, compare takes
and variants; the profile library at every width (new profile from the
provider's settings form, edit as a new version with its changes, duplicate,
rename, archive and unarchive); at 1280 also directions, selected chunks, an
A/B, the acceptance experiment, a run made before saved profiles read as
reconstructed, a run's configuration saved as a profile and used for the
project, a project override, regeneration with the production profile and
with a temporary override, pinning a version, a comparison of saved
profiles, a library edit refused because another tab saved a version (the
edit kept, then saved on purpose), and a profile edited in another tab
(which a confirmed plan is not moved to) or an override changed there
(refused: "plan again"); on every width no horizontal overflow, every button
in a card or form at least 24 px tall, generation state visible and no
console errors. It prints `ok` / `FAIL` per check, ends with "every check
passed", and exits non-zero on any failure. MOCK voice and MOCK storage
only: nothing is paid and no key is read.

It needs PostgreSQL (`DATABASE_URL`, read from `.env` if present), `psql`,
and Playwright with Chromium. Options (environment variables):

| Variable | Default | What |
|---|---|---|
| `VOICE_UI_DB` | `docengine_voice_ui` | Database created next to `DATABASE_URL`'s, dropped first: its name must contain `ui` |
| `VOICE_UI_PORT` | `3102` | Port the fixture serves on |
| `VOICE_UI_OUT` | `$TMPDIR/voice-ui` (else `/tmp/voice-ui`) | Screenshots and the build, migration and server logs |
| `VOICE_UI_SKIP_BUILD` | — | `1` reuses `apps/web/dist` instead of building |
| `PLAYWRIGHT_MODULE` | — | Where to load Playwright from, if it is neither installed in the repository nor globally |

### Browser QA of the Storyboard page (MOCK, local)

`sh scripts/ui/storyboard-ui.sh` builds the dashboard, seeds a throwaway
database (`scripts/ui/storyboard-fixture.ts`: every provider MOCK and a
scripted model; two projects with an approved script and a narrated
audition, one with its takes approved and a preview storyboard v1 with no
blocking finding, one still to plan with an old failed placeholder
generation job; and two left as Tulip Mania was — seven auditions, run 3
saved as the production profile, its takes to review, a name to decide),
serves it with the job worker and clicks through
(`scripts/ui/storyboard-ui.mjs`): every tab at 1280, 412 and 360 px (no page
overflow — the timeline scrolls inside its own box, or is a list on
phones — 24 px targets, no console errors); at 1280 shot decisions, v1
approved, an edit saving v2 with v1 intact and still approved and the
decisions carried, a version race kept in the form and saved on purpose,
split, merge, move cut and reorder, request changes, restore, a cheaper
alternative applied, the profile changed and the version re-costed, a
switch of approach and a preview planned with its confirmation (which never
carries to another version), the held generation job (no Retry; the server
answers 409); edits on phones; the visual profile library at every width;
and, at 412 and 1280 px, the guided route a producer takes: the Overview's
*Next step* → the Voice page on the chosen run (★) at its takes → *Approve
all takes…* and what it says → *Storyboard this run →* → the Storyboard
page with that run named → planned → the next step to review and approve
v1 (screenshots of each step in `$STORYBOARD_UI_OUT/guided`).
It prints `ok` / `FAIL` per check, ends with "every check passed" and exits
non-zero on any failure. Nothing is paid, no key is read, no picture is
generated.

| Variable | Default | What |
|---|---|---|
| `STORYBOARD_UI_DB` | `docengine_storyboard_ui` | Database created next to `DATABASE_URL`'s, dropped first: its name must contain `ui` |
| `STORYBOARD_UI_PORT` | `3103` | Port the fixture serves on |
| `STORYBOARD_UI_OUT` | `$TMPDIR/storyboard-ui` (else `/tmp/storyboard-ui`) | Screenshots and the build, migration and server logs |
| `STORYBOARD_UI_SKIP_BUILD` | — | `1` reuses `apps/web/dist` instead of building |
| `STORYBOARD_UI_ONLY` | — | `guided` runs only the guided route |
| `GUIDED_OUT` | `$STORYBOARD_UI_OUT/guided` | Where the guided route's screenshots go |
| `PLAYWRIGHT_MODULE` | — | As for the Voice page |

## Scaling the worker

See the [private studio guide](STUDIO_WORKSPACES.md) for worker roles, accounts, backups and rollback.

1. Start a standalone worker with `node apps/api/dist/worker.js` using the same studio identity, database, storage, provider variables and feature flags as its API. Do not assign a domain or HTTP health check to the worker.
2. Verify the worker and scheduler heartbeats on Operations before disabling the embedded worker with `WORKER_ENABLED=false` on the API. Production workers elect one active scheduler per studio. A preview worker cannot take over scheduling.
3. Size `WORKER_CONCURRENCY` per process. A dedicated preview worker requires an explicit split across all processes in that studio. Keep a private database and separate worker capacity for each customer.

## Operations

- **Logs:** JSON lines; filter in Railway by `jobId`, `projectId`,
  `provider`, `level`.
- **Database UI:** locally `pnpm db:studio` with `DATABASE_URL` pointed at the
  Railway Postgres public URL (Postgres service → *Connect*).
- **Migrations:** create locally with `pnpm db:migrate` (commits a new folder
  under `packages/database/prisma/migrations`); Railway applies it on the next
  deploy.
- **The index migration of 2026-12-24**
  (`20261224090000_project_events_type_index`, KI-943): it adds one index to
  `project_events` and changes no column or row. A plain `CREATE INDEX` holds
  off writes to that table (not reads) while it builds, so deploy it only
  while no job runs. Where the table is large, build the same index by hand
  first with `CREATE INDEX CONCURRENTLY` under the same name
  (`project_events_project_id_type_created_at_idx`): the migration says `IF
  NOT EXISTS` and then does nothing.
- **Rollback:** redeploy the previous deployment in Railway. Migrations are
  forward-only: write a new migration to undo a schema change.
- **Backups:** the Postgres volume has no backup schedule (as checked on
  2026-12-24). It holds two backups made by hand: one of 2026-12-12, which
  expires on 2027-01-11, and one of 2026-12-19. Nothing made after 2026-12-19
  is in a backup (KI-944). Turning on Railway's Postgres backups for the
  project is the owner's decision (availability and price depend on the plan);
  proposed to them: a daily backup, and one taken by hand before the next
  deploy.
- **Putting a backup back** (never needed so far; found by a trial on a copy).
  A studio that starts on an old database begins at once with the work that
  was waiting or running when the backup was made: it knows nothing of the
  drawings, takes, approvals and spending since. So, in this order:
  1. Take a new backup of the database as it is now, however broken.
  2. Set `WORKER_ENABLED=false` on the app and let it deploy. No job, no
     schedule and no upload starts by itself then. Stop any separate worker
     service too.
  3. Put the backup back, best into a new Postgres service beside the old one
     (Railway: the volume's *Backups*), and point `DATABASE_URL` at it. The
     app's next deploy applies the migrations the backup does not have yet.
  4. Look before anything runs. Jobs that stand as `QUEUED` or `RUNNING` start
     when the worker does: set those that must not run again to `CANCELLED`.
     Compare the money spent with the providers' own pages: the caps count
     only what this database knows. Compare the publications with the channel
     on YouTube: a video that went up after the backup was made stands here
     as not sent, and would be sent again: also as soon as anything else is
     approved for YouTube, even with the worker off. Write the video's id and
     `PUBLISHED` on its publication, and approve nothing before that.
  5. Set `WORKER_ENABLED=true`, and watch the first job.

  Drawings and takes made after the backup are still in the bucket, but the
  old database does not know them, so they are made and paid for again. A
  render that was running in the backup may not pass on *Retry*, because its
  files were cleared when it finished: start a new one.
- **Sign-in across deploys** (KI-946): no new
  variable. A browser that has signed in holds a pass (the `studio_known`
  cookie, 30 days) that keeps it out of the wrong-password limit. The pass is
  signed from `TOKEN_ENCRYPTION_KEY` where that is set, else from
  `DATABASE_URL`, together with the user name and the password; it grants
  nothing by itself. `TOKEN_ENCRYPTION_KEY` stays optional and is not set on
  production (variable names checked on 2026-12-24; KI-950). At the deploy
  that carries this change every earlier pass is void once: each browser gets
  a new one at its first right password, and keeps it across later deploys. A
  changed `DASHBOARD_PASSWORD`, `DATABASE_URL` or `TOKEN_ENCRYPTION_KEY` voids
  every pass once.

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| Deploy fails at health check, log says `DASHBOARD_PASSWORD … is required in production` | Set `DASHBOARD_PASSWORD` (≥ 12 chars). |
| Startup fails with `VOICE_PROVIDER=elevenlabs needs ELEVENLABS_API_KEY` / `STORAGE_PROVIDER=s3 needs S3_ENDPOINT, S3_BUCKET…` | Set the missing variables (see [Enabling real narration](#enabling-real-narration-elevenlabs--a-railway-bucket)). |
| Planning a voice run says `Real narration needs durable storage` | Real voice with in-memory storage is refused: set up the bucket and `STORAGE_PROVIDER=s3`. |
| A voice job stops with `HTTP 401` / `HTTP 402` / `HTTP 403` / `HTTP 404` | Rejected key, no credits, no access (a key without the permission), or a voice/model the account cannot use — decided by the status code. The takes not tried yet stay pending, and *Retry* also asks again for the takes that were refused before any audio was made (KI-914), each once: fix the variable or the plan, then *Retry* the job. Before a narration starts, its plan now says when the account's plan may not be used for a published video or its credits are certainly too few (KI-913); where the provider does not say that the count is firm, the plan only warns. |
| A take fails with `HTTP 422` or `HTTP 400` | That chunk's request was refused (the error says why); the other takes went on. Regenerate the chunk. |
| A take is flagged `No timestamps came back` | The provider returned no alignment for it: it cannot be placed on the timeline. Regenerate it. |
| `/api/health` answers only `{"status":"ok"}` | Intended (KI-920): the full report (version, commit, providers, what failed at start-up) goes only to a request that carries the dashboard password (`curl -u <user>:<password> …/api/health`); the deploy health check needs no more than `status`. With the database down the same request is told `{"status":"degraded"}` with 503. |
| `/api/health` shows `"storage":"error"` | The startup probe could not write, read back or delete `healthchecks/probe-….txt`, or could not stream the 4 KB `healthchecks/probe-….bin` up and back (`putFile`/`getToFile`); `storageDetail` names the step and the bucket's answer. Check the `S3_*` references (and `S3_FORCE_PATH_STYLE`, unset for a virtual-hosted bucket); a variable change redeploys and checks again. |
| `/api/health` shows `"voice":"error"` | `voiceDetail` says whether the voice was not found (`ELEVENLABS_VOICE_ID`, or a key that cannot read voices) or the model is `NOT listed for this key` (`ELEVENLABS_MODEL_ID`). "Startup check still running" right after a start clears within 15 s. |
| A take fails with `Storage failed: …` (QA `STORAGE_FAILED`) | The audio came back (and was paid for) but the bucket did not take it after three tries; its ledger row is kept. Regenerate the chunk once storage works. A refusal (e.g. HTTP 403) stops the job before more audio is bought. |
| A take fails with `Interrupted mid-request …` | A deploy or restart caught it during its request: it may have been billed (see its ledger row) and is never sent again; the chunk's next take was generated in its place. |
| Planning or generating says the characters are `over the ceiling of …` (`VOICE_MAX_CHARACTERS`) | Intended: the per-job hard stop (production 12000 refuses a full narration). Plan a smaller scope, or raise the variable when a full narration is wanted. |
| `POST /api/projects/:id/jobs` with `type: VOICE` answers `Use POST /api/projects/:id/voice/runs` | Real narration starts from a planned run (Voice page, or the voice routes), never from a bare VOICE job. |
| `POST /api/projects/:id/jobs` (or a job's *Retry*) answers `Visual generation is the next milestone; it starts only after the storyboard is reviewed and accepted` | Intended: the hard stop. VISUAL_GENERATION and INFOGRAPHIC are held in every status while the storyboard stage is real. |
| `POST /api/projects/:id/jobs` with `type: VISUAL_PLAN` or `STORYBOARD_PREVIEW` answers `Use POST /api/projects/:id/storyboard/generate` | Storyboards are planned from the Storyboard page (or that route), with a confirmation, never as a bare job. |
| A storyboard job fails with `Storyboard planning stopped: estimated spend … exceeds the per-job ceiling` | Intended stop. Before each model call the job adds up what its calls so far have recorded, and it stops once that sum is over `STORYBOARD_MAX_COST_USD`: the call that took it over has been made and paid for, so the job can end a little above the ceiling, and the next call is not made. Raise it if the spend is justified, then *Retry* (completed calls are reused). |
| *Approve* on a storyboard version answers `cannot be approved yet: the narration it is timed against is not approved (takes a/n approved)` | Approve the takes on the Voice page first (or handle the skipped ones); the other reasons listed (a blocking finding, a rejected shot) are fixed by an edit or by clearing the shot's decision. |
| Planning answers `The project's visual profile or its overrides changed since this was requested` | The profile choice changed in another tab: reload the page and plan again. |
| The Storyboard page says the storyboard `is planned by the model, which is not configured here (MOCK)` | Planning needs `AI_PROVIDER=anthropic`. |
| Startup fails naming `VISUAL_PRICE_OVERRIDES` or `ARCHIVAL_USD_PER_ITEM` | The setting is refused, never ignored: the message names the provider, model, unit or date at fault (provider ids and units as `GET /api/visual/catalog` lists them). |
| Research job fails with `ANTHROPIC_API_KEY is not set` / `TAVILY_API_KEY is not set` | Set the key on the service (or `TAVILY_ACCESS_MODE=keyless`). |
| Research job fails with `Research stopped: estimated spend … exceeds the per-run ceiling` | Intended stop. Raise `RESEARCH_MAX_COST_USD` if the spend is justified, then *Retry* (stored documents and readings are reused). |
| Research job fails with `Research quality gate failed: …` | The dossier was saved as DRAFT; open it (Research dossier → Quality gate tab) to see which checks failed. Rewind and run again, possibly with a research brief. |
| `/api/health` shows `"realStages":[]` although keys are set | Both `AI_PROVIDER=anthropic` and `RESEARCH_PROVIDER=tavily` are needed for the real research stage. |
| *Generate Story Architecture* answers "Select at least 5 story units" | Intended check before any paid work: select 5–10 candidates on the Story page (rejected ones never count). |
| Story job fails with `Story mining quality gate failed` / `Story architecture quality gate failed` | The gate's report is on the Story page (*Quality gates*); the pack or architecture is kept as a DRAFT. *Retry* re-evaluates without new model calls; for different material, rewind to *Research complete* (mining) or *Story selection* (architecture) and run again, with a brief. |
| A revision fails with `Story architecture quality gate failed … Architecture vN is unchanged (…)` | The revision was saved as a DRAFT and the version it revised kept its status. *Retry*, revise again with another brief, or go back to the selection. |
| *Explore Alternative Angles* fails with `Fewer than two materially different angles survived the rules` | Only the side job failed; the project is unchanged. The exploration is saved (Angles tab) with the reasons each angle was removed. Retry, or explore again with a brief. |
| *Reconsider* or *Explore* answers `… is a MOCK stage here` | Revisions and angles need the real story engine (`AI_PROVIDER=anthropic`). |
| Pre-deploy fails with `P1001: Can't reach database server` | `DATABASE_URL` missing or not referencing the Postgres service. |
| Railway created services `@docengine/api`, `@docengine/research`, `@docengine/web` | The repository was added through "+ New → GitHub Repository" (monorepo auto-import). Discard those staged changes and use *Empty Service* → *Connect Repo* (step 3). |
| Deployment shows SUCCESS but the log repeats `relation "jobs" does not exist` | The pre-deploy command `sh scripts/release.sh` is not set, so migrations never ran. Set it and redeploy. |
| Research job fails with `invalid byte sequence for encoding "UTF8": 0x00` | Fixed in `cc69dd9` (extracted text is cleaned); deploy a newer commit and press Retry on the failed job. |
| `/api/health` returns 503 (`{"status":"degraded"}`; with the dashboard password also `database: "error"`) | Database down or credentials rotated; check the Postgres service. |
| Browser keeps asking for a password | Wrong `DASHBOARD_USER`/`DASHBOARD_PASSWORD`. After 20 wrong passwords from one network within 5 minutes (300 from all networks together) further ones are not compared until the window has passed, right or wrong: the answer is still 401, with a `Retry-After` header and "Too many wrong passwords from this network. Wait N minute(s), then try again." (KI-918). Wait that long, then enter the right one. A browser that has signed in before is not held up by other people's wrong guesses, also straight after a deploy (KI-946). A restart of the service clears the count. |
| A script's `POST`, `PUT`, `PATCH` or `DELETE` is answered 403 `This request did not come from the studio page. Reload the page and try again.` | Intended (KI-917): with the dashboard password alone a write is refused; it must also carry the header the studio's page sends. From a shell: `curl -u <user>:<password> -H 'x-studio-action: 1' -X POST …`. In a browser tab that was open before the deploy, reload the page once. |
| An episode's assembly fails with `The server does not have enough free disk space to put this episode together: N GB free, about M GB needed.` | Intended (KI-932): before it fetches anything the assembly removes what dead attempts of the episode left in its work directory (`EPISODE_WORK_DIR`, default `/var/tmp/episodes`), then checks the free space there. Too little is refused with nothing fetched and tried again as any failed attempt is; the cut fails only when the job's last attempt still finds the disk short. Free the disk or give the service more, then assemble the episode again. A 32-minute episode at 2160p is asked about 9.5 GB (an estimate until a real assembly is measured). |
| A render stops with `The AI account is out of credit or has reached its spending limit, so this render stopped. Everything it has made so far is kept. Add credit or raise the limit in the AI account, then retry it: it goes on from where it stopped.` | Intended stop (KI-938, KI-945, SW-173, SW-179): the AI provider answered that its account has no credit left, or that a spending limit is reached (one the account's admin set, or the monthly cap of its plan), and a render that went on would have been staged, reviewed and judged by nothing. Add credit or raise the limit, then *Retry* on the render's job: its saved steps and its finished parts are kept. No retry gets past a spending limit before it is raised or its month ends. An empty image account stops a render the same way, with `The image provider has no credit left: add credit, then press Retry on this render; …` (KI-893). |
| A render reads `The server making this render stopped before it finished, and the render had no tries left. What it has made so far is kept. Retry it: it goes on from where it stopped.` (or `This render stopped before it finished. What it has made so far is kept. Retry it: …`) | Intended (KI-938): the render's job failed for good without its own code closing the render (its worker died on the job's last try), and the job runner closed the render so that the pages stop waiting for it. A render whose episode was stopped, or whose project was archived, while it was being made says that instead. *Retry*, on the failed job in the project's Jobs list, goes on from the parts already made (SW-172). In the cost records, a call that was out when a job stopped reads `Interrupted: the job stopped before this call was answered. The provider may still have charged for it; if it did, that charge is not counted here.`: no cost is recorded for it, so compare with the provider's own bill where the figure matters. |
| A job fails with `<Step> took more than N minutes and was stopped.` or `… more than N hours …` (for example `Burning in the captions took more than 6 hours and was stopped.`) | Intended (KI-933, KI-939, SW-160, SW-174): a run of ffmpeg or ffprobe that did not end by its deadline was killed, and the job is tried again like any failed attempt. A run gets six times the length of what it reads, at least 30 minutes; the three encodes of an episode's whole picture (the caption burn, the enlargement, the copy to watch) get 24 times the cut's length, at most 6 hours. If the same step is stopped on every attempt, the server is too slow or too busy for it: give the service more processor, or assemble the cut while nothing else renders. The deadlines have no setting. |
| Jobs stay QUEUED | `WORKER_ENABLED=false` on the only service, or no worker service running. |

## Image notes

The runtime image is ~0.9 GB uncompressed. Most of it is the Prisma CLI's own
dependency tree (Prisma Studio, embedded Postgres used by `prisma dev`, etc.),
present because the image runs `prisma migrate deploy` in the pre-deploy step.
It does not affect runtime performance. A later optimisation is a separate,
slim migration image — not worth the complexity in V1.
