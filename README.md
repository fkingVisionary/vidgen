# Documentary Engine

See the [private studio guide](docs/STUDIO_WORKSPACES.md) for the Operations dashboard,
individual accounts, dedicated workers, review links and direct MP4 delivery.
The [prepaid studio guide](docs/PREPAID_STUDIO.md) covers client orders, quotes,
reservations, test subscriptions and account closure. Billing is disabled by default.
The [order automation guide](docs/ORDER_AUTOMATION.md) covers the customer project builder,
cost forecasts, optional adaptive quotes, personalised samples, single-film production,
spending limits, private downloads and owner reporting.
The [studio operations guide](docs/STUDIO_OPERATIONS.md) covers scheduling, reserved capacity,
spending stops, recovery, daily reports, project updates and reusable creative profiles.
The [series and capacity guide](docs/STUDIO_SERIES.md) covers recurring quotes, brand assignments,
business simulations, support cases and offline recovery drills.
The [customer growth guide](docs/STUDIO_GROWTH.md) covers the opt-in storefront, beta access,
sample conversion, membership rehearsals, campaign reporting and retention.
Use the [owner command centre](docs/STUDIO_COMMAND.md) for revenue, production alerts,
provider stops and personal deadlines. The [offline continuity benchmark](docs/STUDIO_BENCHMARK.md)
compares two sets of independent judge results on 18 controlled clips.
The [full episode checks](docs/STUDIO_EPISODE.md) cover anthology exports and revisions.
[Studio economics](docs/STUDIO_ECONOMICS.md) uses receipts to estimate costs, prices and available capacity.
[Production readiness](docs/STUDIO_PILOT.md) checks a variable-length anthology against
its approved master and receipts, then rehearses spending, revisions and delivery offline.
[Audience insights](docs/STUDIO_AUDIENCE.md) compares same-age performance and retention
on published cuts and keeps reversible, evidence-backed experiments in a private workbook.
Run a [local studio rehearsal](docs/STUDIO_REHEARSAL.md) after building to test buyer
and owner flows with simulated credit, temporary storage and no external generation.

AI-assisted production system for premium historical & economic documentaries
(10–15 minutes, YouTube). Research → story → script → narration → storyboard →
visuals & infographics → edit → QA → render → publish, with a human approving
every important step.

**Current state: V1 — research, story, script, Writing Engine 2 and the
Voice Engine (deployed), and Storyboard Engine V1 (built and tested; its
acceptance on the narrated opening is pending).** The
pipeline, database, job system, provider abstractions and dashboard are real
and tested (milestone 1). The **Research** stage is real when Anthropic
(Claude) and Tavily are configured: it builds a versioned dossier of claims
with verdicts and verbatim-verified citations, and stops for human review
(milestone 2). **Story mining** turns the approved dossier into a ranked pool
of evidence-backed story units, which the editor curates; **story
architecture** turns the editor's selection into a documentary blueprint
(premise, central question, spine, sequences), which a human approves
(milestone 3; real when Claude is configured). **Story Engine 2.0** makes that
blueprint cinematic inside the same evidence boundary — human stakes, narrative
modes, a point of view, beats labelled documented / reconstruction / uncertain
/ fiction, setting, visual thinking, continuity — and identifies content
opportunities (shorts and long-form threads) for the editor to approve one by
one; nothing is generated from them yet. The editor can **reconsider** an
architecture — say what is not working and the architect revises it into a new
version, every earlier version kept — and **explore alternative angles** (2–3
materially different approaches to the same units) before committing to one,
always from the same story pack and approved evidence. The **Script Engine**
turns the approved architecture into a structured spoken script — sections of
narration blocks, each with its information class, the claims behind it,
delivery, semantic pauses, emphasis, pronunciation notes and visual intent —
reviewed by a script editor and a fact checker and checked by deterministic
rules — including generic Script Quality Rules for the craft of a told story
(said once, facts that earn their place, pacing, speech rather than page,
no meta-narration, people and devices introduced plainly, what is said about
a person resting on a claim about them, deliberate repetition kept, where to
cut when it runs long); the editor edits, approves or rejects sections,
regenerates single sections, refines the narration and approves the whole
script; then narrates the approved script — in small chunks of natural
speech with ElevenLabs Eleven v4 (audio tags, never SSML), an opening
audition first, every take kept and reviewed on its own, numbers and names
given a checked spoken form, performance directions translated from the
script (restrained by default), timestamps mapped back to the script's words,
the takes assembled on the clock of the audio itself, and a human approval of
the whole narration. The **Storyboard Engine** then plans what the viewer
sees — visual beats and shots timed to the narration's real audio, each with
a provider-neutral treatment, the words, claims and sources it rests on, its
information class, continuity requirements and a cost forecast with its
sources — as immutable versions a person edits shot by shot and approves; it
generates no picture, video or audio. On the project's status machine,
visual generation is **held** and edit, render, QA and publish are **MOCK**
placeholders, so a real project stops at *Storyboard approved*. The only
real video comes from the animated render, a side job that turns an approved
storyboard into a cut-out cartoon MP4 (Remotion and FFmpeg) without moving the
project's status. After it, a Judge gate, a packager (titles, description,
thumbnail) and a person's approval at Gate 2 lead to a YouTube publisher; none
of these has a live run recorded. See [docs/STATUS.md](docs/STATUS.md) for
what is real, mocked, held or missing. First test episode: *Tulip Mania —
The Bubble That Became a Legend*.

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — design, data model, providers, jobs, decisions
- [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) — Railway, environment variables, operations
- [docs/STATUS.md](docs/STATUS.md) — implemented vs mocked vs planned vs not built
- [docs/IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md) — the staged plan for the Say What? channel, with owner inputs
- [docs/PRODUCTION_READINESS.md](docs/PRODUCTION_READINESS.md) — readiness stage by stage, environment variables, ceilings, go-live checklist
- [docs/KNOWN_ISSUES.md](docs/KNOWN_ISSUES.md) — bugs and risks with evidence and severity
- [docs/DECISIONS.md](docs/DECISIONS.md) — decisions since the Stage 1 audit (earlier ones in ARCHITECTURE.md §19)
- [docs/STUDIO_PLAN.md](docs/STUDIO_PLAN.md) — the Judge, autopilot levels, ideas, packaging and publishing
- [docs/ANIMATION_ENGINE.md](docs/ANIMATION_ENGINE.md) — the animated render, cast and music libraries, quality system
- [docs/channels/SAY_WHAT.md](docs/channels/SAY_WHAT.md) — the Say What? channel bible (target, not yet built)

## Stack

TypeScript (Node 22) · Fastify 5 · PostgreSQL 16 + Prisma 7 · React 19 + Vite 8
+ Tailwind 4 · zod · pino · Vitest · Docker · Railway · Anthropic (Claude) ·
Tavily (search + extraction) · ElevenLabs (voice) · Runware (images) ·
Remotion + FFmpeg (animated render) · YouTube Data API (publishing, not yet
run live) · S3-compatible storage (a Railway bucket). Planned: Higgsfield
(video).

## Repository

```
apps/api           Fastify API + dashboard host + embedded job worker (bundled with esbuild)
apps/web           Dashboard shell
packages/core      Domain: statuses, pipeline/state machine, contracts, cost math (browser-safe)
packages/database  Prisma schema, migrations, client
packages/providers Provider interfaces, MOCK implementations, registry, contract tests
packages/pipeline  Project state service, job queue & runner, stage handler contract
modules/research   The RESEARCH stage: plan → search → retrieve → read → synthesise → quality gate
modules/story      STORY_MINING (mine → evidence rules → critic → rank → proposed selection → gate)
                   and STORY_ARCHITECTURE (architect → evidence rules → reviewer → gate)
modules/script     SCRIPT (planner → writer → rules → script editor → fact checker → performance → gate)
modules/writing    Writing Engine 2: house-style corpus, diagnostics, the Human Narration Pass (a library)
modules/voice      VOICE: chunks → takes → assembly on the measured clock → VOICE gate; saved voice profiles
modules/storyboard VISUAL_PLAN / STORYBOARD_PREVIEW: narration spine → beats → shots → QA → versions; visual profiles
docs/  scripts/  test/
```

## Local setup

Prerequisites: **Node 22.12+**, **pnpm 10** (`corepack enable` picks the pinned
version, or `npm i -g pnpm@10.28.0`), and **PostgreSQL 16** — via Docker
(below) or any local install.

```bash
git clone https://github.com/fkingVisionary/vidgen.git && cd vidgen
pnpm install
cp .env.example .env               # defaults work with docker-compose; all providers = mock

docker compose up -d postgres      # Postgres on :5432 (+ docengine_test DB for integration tests)

pnpm db:generate                   # generate the Prisma client
pnpm db:deploy                     # apply migrations
pnpm db:seed                       # create the Tulip Mania demo project (idempotent)

pnpm dev                           # API on :3000 + dashboard on :5173 (proxying /api)
```

Open <http://localhost:5173>. No credentials are needed locally unless you set
`DASHBOARD_PASSWORD` in `.env`.

Using your own Postgres instead of Docker: create a database, point
`DATABASE_URL` at it, and (for integration tests) create a second database
whose name contains `test` for `TEST_DATABASE_URL`.

### Commands

| Command | What it does |
|---|---|
| `pnpm dev` | API (tsx watch) + dashboard (Vite) |
| `pnpm test` | Unit tests — no database, no network |
| `pnpm test:int` | Integration tests against `TEST_DATABASE_URL` (migrated automatically; tables are truncated) |
| `pnpm typecheck` | Strict type check of every package |
| `pnpm build` | Prisma client + dashboard + API bundle (`apps/api/dist`) |
| `pnpm release` | Production pre-deploy step: migrate + seed |
| `pnpm research:run [slug]` | Run real research for a project (default `tulip-mania`) to completion and print the evidence report |
| `pnpm start` | Run the production build on `PORT` (default 3000), serving the dashboard |
| `pnpm start:worker` | Standalone worker (optional; normally embedded) |
| `pnpm db:migrate` | Create/apply a migration after editing `schema.prisma` |
| `pnpm db:studio` | Browse the database |

### Production build locally

```bash
pnpm build && pnpm release && pnpm start      # http://localhost:3000
# or the exact image Railway runs:
docker build -t docengine .
docker run --rm -e DATABASE_URL=… docengine sh scripts/release.sh
docker run --rm -p 3000:3000 -e DATABASE_URL=… -e NODE_ENV=production -e DASHBOARD_PASSWORD=… docengine
```

(From inside a container, a Postgres on your machine is `host.docker.internal`,
not `localhost`.)

## Trying the pipeline

With mock providers, **Run Research** on a project page starts the research
phase; the MOCK job finishes in milliseconds and the project waits at *Research review*. Approve,
reject or flag with notes, then continue stage by stage. Every job, provider
call and decision is recorded (Jobs, Cost, Approvals, Activity panels). A mock
publish deliberately leaves the project at *Approved*. There is no real
publishing provider, so no project reaches *Published*; the YouTube publisher
records uploads in `publications` without changing the project's status. Use a throwaway project for this — the
seeded Tulip Mania project is meant for the real episode.

## Running real research

Set in `.env` (or Railway Variables — never in code):

```bash
AI_PROVIDER=anthropic
ANTHROPIC_API_KEY=…
RESEARCH_PROVIDER=tavily
TAVILY_API_KEY=…              # or TAVILY_ACCESS_MODE=keyless for Tavily's free, rate-limited access
TAVILY_USD_PER_CREDIT=0.008   # your plan's price, for cost estimates
RESEARCH_MAX_COST_USD=40      # a run stops once its recorded cost passes this
```

Then either click **Run Research** on the project page, or from a shell:

```bash
pnpm research:run tulip-mania                   # development
node apps/api/dist/research.js tulip-mania      # production image / Railway shell
```

## Story mining and architecture

With `AI_PROVIDER=anthropic`, once a research dossier is approved:

1. Project page or Story page → **Run Story Mining**. The pack lists 15–30
   ranked candidates with their human stakes, cold open (labelled by
   information class), story value and historical value (shown separately,
   with reasons), story appeal, historical status and evidence, plus
   candidates the evidence rules removed and why.
2. On the **Story** page, approve, reject or flag candidates, choose 5–10 for
   the documentary (the AI's proposal is preselected), set priorities, add
   notes, change a unit's title, narrative mode, central question or POV (the
   AI's values are kept), order the selection (▲▼ on the Selection tab) — or
   request another mining pass with a brief.
3. **Generate Story Architecture** (refused until 5–10 units are selected),
   optionally with preferences for the narrative mode, POV and central
   question.
4. Review it: logline, central question, cast (fictional devices are
   labelled), beats colour-coded by information class, presentation of
   uncertain material, setting, visual notes, continuity, the reconstruction
   level and the story editor's quality bar. **Approve Story Architecture**,
   **Reject → Rework** (back to the selection; the next version uses your
   notes) or **Flag**. Nothing moves on to the script automatically.
5. Not working yet? **Reconsider / Revise Architecture** (on the Story page,
   for the version shown): tick what is not working — angle, POV, emotional
   centre, opening, structure, pacing, narrative strategy, central question,
   human stakes — and write a brief. The architect may restructure
   substantially (reorder, merge, remove or replace sequences with units you
   approved, change the mode, POV, central question or opening) using only
   the story pack and the approved dossier, and must say what it changed and
   why. The Story Editor and the Fact Checker review the revision again. It
   becomes a new version; the one it revised is never changed. The
   Architecture tab shows every version, the brief, the architect's change
   log and the changes measured by code.
6. **Angles** tab → **Explore Alternative Angles** (during selection, review
   or after approval; the project's status does not change): 2–3 materially
   different approaches to the same units, each with its mode, POV, opening,
   human anchor, central question, movements, evidence, strengths and risks,
   and how they differ. **Develop this angle** builds an architecture on it
   (during selection) or revises the current version toward it.
7. On the **Opportunities** tab, approve or reject each short or long-form
   opportunity. `GET|POST /api/projects/:id/content-package` (e.g.
   `{"documentary": true, "shorts": 6, "languages": ["en","es","de"]}`)
   returns what a production request would use; it generates nothing.

`STORY_MAX_COST_USD=15` stops a mining, architecture, revision or angles job
whose recorded spend passes it. Like research, retries reuse completed model calls.

## Script

Once the story architecture is approved (Story Engine 2.0), the project's
**Script** page:

1. **Generate Script Draft** (optional instructions for the writer). Five
   model calls — planner, writer, script editor, fact checker, performance —
   then the deterministic quality gate, and the project stops in *Script
   review*. The script never reinterprets the research: every fact traces to
   a claim the approved architecture cites.
2. Read it as it will be heard: sections of narration blocks coloured by
   information class (documented, reconstruction, uncertain, fiction,
   framing), with the claims behind each block, pauses (‖), emphasis
   (underlined), pace / energy / emotion where they matter, duration and
   visual intent. The header shows the version, the architecture version,
   the runtime against the target with its variance, the word count, the
   gate and the cost.
3. **Edit** a block (text, class, delivery, pauses, emphasis, visual
   intent), reorder blocks (▲▼), **Approve section**, **Reject**, **Add
   note**. Each change re-runs the rules at once; the generated text is kept.
4. **Refine the narration…**: a new version whose writing is rewritten for
   the ear — meta-narration cut, strong lines kept, facts arriving through
   the story, uncertainty said naturally — with the story, structure,
   information classes and evidence unchanged. The house style is built in:
   nothing needs to be written. **Director's instructions** (optional) can
   steer tone, emphasis, pacing and creative direction for the film, never
   the facts, quotations or the line between fiction and history. The script
   editor answers a 13-question checklist against the version refined.
   **Regenerate section…** with a brief: a new version where only that
   section is rewritten (and reviewed); the others are copied unchanged, with
   no model calls. **Generate Revision** rewrites the whole script from a
   brief. **Versions** tab: every version, **compare** two (words, runtime,
   gate, cost, scores, words removed and added, evidence that moved, what
   changed and why, the checklist, the text), or make an earlier one current
   again.
5. **Approve Entire Script** — refused while the gate has blocking findings
   (fiction presented as documented fact, invented words for a real person,
   an unsupported figure, a myth told as fact, a missing sequence…) or a
   section is rejected. Nothing is voiced on the Script page: the
   **Pronunciation & voice** tab shows the pronunciation notes (every model
   pronunciation is flagged for a person to check).
6. **Voice** (once a version is approved; needs `VOICE_PROVIDER=elevenlabs`
   and a bucket for real audio — see DEPLOYMENT.md, otherwise every take is a
   labelled MOCK beep): **Plan** an opening audition (chunks of about 8–12 s,
   the exact text each would send, characters, estimated cost, what it
   covers), then generate it — or plan and generate the **acceptance
   experiment**, the opening narrated seven ways in one job (plain,
   restrained, expressive, over-directed, without neighbouring text, smaller
   and larger chunks). Each chunk: play, approve, reject, regenerate
   (optionally with your own directions, which add to the house style),
   compare and restore earlier takes, see what was sent; regenerate the
   selected chunks, a section or every chunk, or make an A/B of chosen
   chunks. Compare direction (plain / restrained / expressive, with an
   optional over-directed reference), continuity, or three chunk sizes on the
   same passage. Decide the pronunciation list, version the voice profile,
   ask "what is said at 02:43". Nothing is approved automatically: the whole
   narration (a full run, every take approved, nothing blocking) is approved
   at the VOICE gate.

`SCRIPT_MAX_COST_USD=15` stops a script job whose recorded spend passes it;
`SCRIPT_MODELS` (optional) sets a model per step.

**Writing Engine 2.** Every script job now runs a *Human Narration Pass*
between the writer and the script editor: the writing engine measures each
block (machine habits, rhythm, sums of money without context, narration
describing the picture), retrieves a few examples from the house-style corpus
for exactly those needs, and a narration editor edits only the blocks that
need it — each edit kept only if every figure, name, hedge, claim and strong
line survives. *Human Narration Pass on vN* on the Script page runs it alone on
a version (v N stays as it was); the **Editorial** tab shows the version through
the engine: the measurements before and after, the read-aloud rubric, money
context from the evidence, names (historical, display, spoken), the semantic
layers and, block by block, ORIGINAL → REVISED → WHY. The **House style** page
(top right) holds the style bible, the rubric, the AI-pattern glossary, the
corpus, and the candidates proposed from approved scripts, which join the
corpus only when you approve them.

`GET /api/health`, asked with the dashboard password, lists the stages that
are real (`realStages`); without it, it answers only `{"status":"ok"}`. Progress
appears in the project's Activity panel. (A full run with real Claude has not
been timed yet; expect tens of minutes — about 45 documents are read.) The
dossier opens at **Research dossier** on the project page: claims with
verdicts (ESTABLISHED / PROBABLE / DISPUTED / UNVERIFIED / MYTH), supporting
and contradicting citations with verified quotes, sources by type, open
questions, the quality gate and the run's cost. Approve, reject or flag it
there; nothing proceeds without a human decision.

## Storyboard

Once narration exists (an audition is enough for a preview), the project's
**Storyboard** page:

1. **Visual profile**: the inputs strip names the look the plan will use —
   the library default (Cinematic History until you choose another) or the
   project's choice, with its own overrides (*Change*). The *Visual profiles*
   page (top right) holds the library: five presets and your own, each a
   family of versions.
2. **Plan the storyboard**: choose the voice run and its assembly, tick the
   confirmation (model calls only, under `STORYBOARD_MAX_COST_USD`, default
   $5) and plan. On an audition this is a preview: the project's status does
   not move. A few model calls propose beats and shots; code times every cut
   on the audio, derives each shot's information class, checks evidence,
   fiction and likeness rules, routes each treatment to a production method
   and prices it, and saves v1 for review.
3. **Read it**: Overview (figures, treatment mix, approaches A/B/C with
   their cost, versions), Timeline (lanes on the narration's clock), Shots
   (every field, and *Why is this visual here?* down to the claim and its
   source), Costs (by treatment, method, provider, model, section and shot;
   cheaper alternatives; the prices used with their sources), Evidence,
   Continuity ("Requires … continuity asset") and QA.
4. **Change it**: approve or reject shots; edit, split, merge, move a cut,
   reorder, change a treatment or a recommendation, apply an alternative —
   each a new version with no model call, the old one kept exactly as it
   was; re-plan chosen beats or switch approach (paid, confirmed); re-time
   onto a newer assembly; restore an earlier version.
5. **Approve**: a version is approved by a person only when the takes it is
   timed on are approved and nothing blocks. A preview's approval is
   version-level; the project's STORYBOARD gate needs a whole-script
   storyboard on the narration the VOICE gate approved. Approving the gate
   starts nothing: visual generation is the next milestone.

`sh scripts/ui/storyboard-ui.sh` checks the page in a browser (every provider
MOCK; DEPLOYMENT.md, *Browser QA of the Storyboard page*).

## Deploying

See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md). Short version: a Railway
project with **two** services, PostgreSQL and **one** *Empty Service*
connected to this repository (not "+ New → GitHub Repository", which splits
the monorepo into one broken service per package). On the app service set the
pre-deploy command `sh scripts/release.sh`, healthcheck `/api/health`,
`DATABASE_URL=${{Postgres.DATABASE_URL}}` and `DASHBOARD_PASSWORD`; generate a
domain. Railway no longer reads `railway.json` for new services. Real
narration also needs a Railway bucket and the ElevenLabs variables
(DEPLOYMENT.md, *Enabling real narration*).
