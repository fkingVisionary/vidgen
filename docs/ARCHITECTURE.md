# Architecture — Documentary Engine V1

> Status: V1 through **Storyboard Engine V1** (§18): research, story,
> script, writing, voice and the storyboard are real; visual generation,
> edit, render, QA and publishing are MOCK. What is real, mocked and planned
> is tracked in [STATUS.md](STATUS.md). Deployment is in
> [DEPLOYMENT.md](DEPLOYMENT.md).

## 1. Principles

1. **A modular monolith, not microservices.** One deployable (API + dashboard +
   embedded worker), one PostgreSQL database. Stages are isolated behind
   interfaces so any of them can later run as its own worker without a rewrite.
2. **The pipeline is data.** Every project status, which jobs run in it, which
   human gate guards it and where it goes next is declared once
   ([`packages/core/src/pipeline.ts`](../packages/core/src/pipeline.ts)).
   Transition rules, the dashboard stage view and the "what can I do next"
   actions are all *derived* from that table.
3. **Vendors are replaceable.** The app depends on seven provider interfaces,
   never on ElevenLabs/Higgsfield/etc. directly. A registry picks the
   implementation from environment variables.
4. **Mock mode is honest.** Everything runs without credentials, and every mock
   output is labelled `MOCK`. Mocks never claim success they did not have: a
   mock publish returns `published: false`, mock research returns URLs on the
   unresolvable `.invalid` domain, the mock LLM refuses to invent structured
   data.
5. **Humans approve.** Five review points (research, script, storyboard,
   generated visuals, final video) cannot be skipped by the state machine.
6. **Multilingual from day one.** A project has a master language and
   `LanguageVersion`s; the schema separates what is shared across languages
   from what is per language.

## 2. System overview

```mermaid
flowchart LR
  subgraph Browser
    UI[Dashboard<br/>React + Vite + Tailwind]
  end
  subgraph Railway["Railway service (one container)"]
    API[Fastify API<br/>+ static dashboard]
    W[Job runner<br/>embedded worker]
    PS[ProjectService<br/>state machine]
    REG[Provider registry]
  end
  DB[(PostgreSQL<br/>projects, jobs, ledger…)]
  subgraph Providers["Provider interfaces (V1: all MOCK)"]
    AI[AIProvider]
    RS[ResearchProvider]
    VO[VoiceProvider]
    VI[VideoProvider]
    ST[StorageProvider]
    RE[RenderProvider]
    PU[PublishingProvider]
  end
  UI -- "HTTPS + Basic auth<br/>/api/*" --> API
  API --> PS --> DB
  W -- "claim (SKIP LOCKED)" --> DB
  W --> PS
  W --> REG --> Providers
```

Request path: the dashboard calls the API; the API validates input (zod) and
calls `ProjectService`, which changes state inside a transaction that locks the
project row. Enqueued jobs are rows in `jobs`; the runner claims them, executes
the stage handler with a `StageContext`, records provider calls in the ledger
and reports success/failure back to `ProjectService`, which advances the
project when a phase completes.

## 3. Repository layout and dependency rules

```
apps/
  api/        Fastify server, composition root, worker & seed entry points, esbuild bundle
  web/        Dashboard shell (React 19, Vite 8, Tailwind 4, TanStack Query, React Router 7)
packages/
  core/       Domain: enums, pipeline/state machine, stage derivation, zod contracts, cost math. Browser-safe, no I/O.
  database/   Prisma 7 schema, migrations, client factory, test helpers
  providers/  Provider interfaces, MOCK implementations, registry, reusable contract test suites
  pipeline/   ProjectService (state changes), JobQueue, JobRunner, StageContext, stage handler contract, MOCK stage handlers
modules/      Real stage implementations: research (M2), story (M3: mining + architecture, revisions, angles), script (Script Engine 1.0), voice (Voice Engine V1), writing (Writing Engine 2, a library), storyboard (Storyboard Engine V1); later visual generation, infographics, editor, qa
docs/         Architecture, deployment, status
scripts/      release.sh (migrations + seed), test DB init, ui/ (browser QA of the Voice and Storyboard pages, every provider MOCK)
test/         Shared integration-test setup
```

Allowed dependencies (enforced by package.json declarations):

```
web ─────────────► core
api ──► pipeline ──► providers ──► core
          │  └─────► database  ──► core
          └────────► core
```

`core` imports nothing internal and nothing Node-specific, so the dashboard
shares the exact enums, labels, contracts and response types the API uses.
Only `apps/api/src/container.ts` chooses concrete implementations.

**Why a `pipeline` package rather than one package per stage now?** The stage
*logic* does not exist yet. Each real stage will become `modules/<stage>`
exporting a `StageHandler`, registered in `container.ts` in place of its mock.
Creating eight empty packages today would be ceremony without content.

## 4. Pipeline and state machine

The project `status` is the master pipeline phase (linear, as in the brief,
plus three added review statuses and one milestone — see §20, D5–D6, D77, D112). Dashboard stages are derived.

| Status | Dashboard stage | Jobs that run here | Leaves by |
|---|---|---|---|
| IDEA | Research (not started) | — | START → RESEARCHING (enqueue RESEARCH) |
| RESEARCHING | Research | RESEARCH | all jobs done → RESEARCH_REVIEW |
| RESEARCH_REVIEW | Research (awaiting approval) | — | **gate RESEARCH**: approve → RESEARCH_COMPLETE, reject → RESEARCHING |
| RESEARCH_COMPLETE | Research ✓ | — | START → STORY_MINING |
| STORY_MINING | Story | STORY_MINING | → STORY_SELECTION |
| STORY_SELECTION | Story (editor curates candidates) | — | START → STORY_ARCHITECTING (enqueue STORY_ARCHITECTURE; needs 5–10 selected units) |
| STORY_ARCHITECTING | Story | STORY_ARCHITECTURE | → STORY_REVIEW |
| STORY_REVIEW | Story (awaiting approval) | — | **gate STORY**: approve → STORY_APPROVED, reject → STORY_SELECTION |
| STORY_APPROVED | Story ✓ | — | START → SCRIPT_DRAFT (never automatic) |
| SCRIPT_DRAFT | Script | SCRIPT | → SCRIPT_REVIEW |
| SCRIPT_REVIEW | Script (awaiting approval) | — | **gate SCRIPT**: approve → SCRIPT_APPROVED, reject → SCRIPT_DRAFT |
| SCRIPT_APPROVED | Script ✓ | — | START → VOICE_GENERATING |
| VOICE_GENERATING | Voice | VOICE (a voice run, a comparison, or new takes) | → VOICE_REVIEW |
| VOICE_REVIEW | Voice (review takes; awaiting approval) | — | **gate VOICE** (a full run of the approved script, every current take approved, nothing blocking): approve → VOICE_COMPLETE, reject → VOICE_GENERATING. New takes re-enter VOICE_GENERATING by the reject path (no decision recorded). |
| VOICE_COMPLETE | Voice ✓ | — | START → VISUAL_PLANNING |
| VISUAL_PLANNING | Storyboard | VISUAL_PLAN | → STORYBOARD_REVIEW |
| STORYBOARD_REVIEW | Storyboard (awaiting approval) | — | **gate STORYBOARD** (a whole-script version on the narration the VOICE gate approved, nothing blocking, §18): approve → STORYBOARD_APPROVED, reject → VISUAL_PLANNING (a paid re-plan) |
| STORYBOARD_APPROVED | Storyboard ✓ | — | START → VISUAL_GENERATING — **held**: while the storyboard stage is real the server refuses VISUAL_GENERATION and INFOGRAPHIC (§18, *The hard stop*) |
| VISUAL_GENERATING | Assets | VISUAL_GENERATION, INFOGRAPHIC (parallel) | both done → VISUAL_REVIEW |
| VISUAL_REVIEW | Assets (awaiting approval) | — | **gate VISUAL_ASSETS**: approve → EDITING, reject → VISUAL_GENERATING |
| EDITING | Timeline | EDIT | → RENDERING |
| RENDERING | QA | RENDER | → QA |
| QA | QA (awaiting approval once QA job succeeded) | QA | **gate FINAL_VIDEO** (needs QA job): approve → APPROVED, reject → EDITING |
| APPROVED | Final | PUBLISH | → PUBLISHED, **only with a real (non-mock) publishing provider** |
| PUBLISHED | Final ✓ | — | terminal |
| FAILED | stage where it failed | — | RECOVER (retry the failed job) or REWIND |

Transition kinds: `START`, `COMPLETE`, `APPROVE`, `REJECT`, `FAIL`, `RECOVER`,
`REWIND`. `getTransitionKind(from, to)` is the single authority; anything it
returns `null` for is illegal (e.g. `SCRIPT_REVIEW → VOICE_GENERATING`).

**Side jobs (`SIDE_JOBS`).** A side job belongs to no phase: it runs while the
project is in one of its listed statuses and never starts, completes or fails
a phase. There are two: STORY_ANGLES (alternative narrative angles) runs
in STORY_SELECTION, STORY_REVIEW and STORY_APPROVED (§14), and
STORYBOARD_PREVIEW (a storyboard of narrated audition blocks) in VOICE_REVIEW
and VOICE_COMPLETE (§18). A failure shows on the job only; a retry runs where
it may run.

**Phase runs (`phase_seq`).** Each time a project enters a phase, its
`phase_seq` increments and queued jobs from the previous run are cancelled.
Jobs are stamped with the `phase_seq` they were enqueued under; only jobs of the
current run count towards completing a phase. This makes rewinds and
rejections safe: a job that finishes after the project moved on is recorded but
ignored (`JOB_IGNORED_STALE`). Failing and recovering do *not* start a new run,
so already-succeeded sibling jobs (e.g. INFOGRAPHIC when VISUAL_GENERATION
failed) are not thrown away.

## 5. Data model

50 tables. Fields that are filtered/joined/queried are typed columns; creative
payloads still evolving (story sequences, shot direction, infographic specs,
timeline tracks, QA findings) are JSONB validated by zod contracts in
`packages/core/src/contracts`. Primary keys are UUIDv7. Timestamps are
`timestamptz`. Money is `numeric(14,6)` USD.

```mermaid
erDiagram
  projects ||--|{ language_versions : "master + localizations"
  projects ||--o{ jobs : runs
  projects ||--o{ approvals : "human decisions"
  projects ||--o{ project_events : "audit log"
  projects ||--o{ provider_calls : "cost & observability ledger"
  projects ||--o{ media_assets : files
  projects ||--o{ sources : cites
  projects ||--o{ research_dossiers : versions
  research_dossiers ||--o{ research_claims : contains
  research_claims ||--o{ claim_citations : "supported / contradicted by"
  sources ||--o{ claim_citations : ""
  projects ||--o{ story_packs : "mining passes"
  story_packs ||--o{ story_candidates : ranks
  story_candidates ||--o{ story_candidate_claims : "built on"
  research_claims ||--o{ story_candidate_claims : ""
  story_packs ||--o{ story_architectures : "selection → blueprint"
  projects ||--o{ story_architectures : versions
  story_architectures ||--o{ content_opportunities : "shorts, long-form"
  content_opportunities ||--o{ content_opportunity_claims : "built on"
  research_claims ||--o{ content_opportunity_claims : ""
  projects ||--o{ scripts : versions
  scripts ||--o{ scenes : "language-neutral structure"
  scenes ||--o{ scene_narrations : "one per language"
  language_versions ||--o{ scene_narrations : ""
  scene_narrations ||--o{ script_blocks : "narration blocks"
  script_blocks ||--o{ script_block_claims : "cites"
  research_claims ||--o{ script_block_claims : ""
  story_architectures ||--o{ scripts : "told by"
  projects ||--o{ storyboards : versions
  storyboards ||--o{ visual_beats : "versioned plan"
  visual_beats ||--o{ shots : plans
  storyboards ||--o{ shots : ""
  scenes ||--o{ shots : ""
  shots ||--o{ shot_blocks : "narration words"
  script_blocks ||--o{ shot_blocks : ""
  shots ||--o{ shot_claims : "evidence"
  research_claims ||--o{ shot_claims : ""
  storyboards ||--o{ continuity_subjects : "recurring subjects"
  storyboards ||--o{ storyboard_decisions : "append-only"
  voice_assemblies ||--o{ storyboards : "timed on"
  visual_profiles ||--o{ storyboards : "planned with"
  shots ||--o{ provider_calls : "generation attempts (later)"
  projects ||--o{ infographics : "deterministic specs"
  language_versions ||--o{ timelines : "per-language edit"
  language_versions ||--o{ renders : outputs
  renders ||--o{ qa_reports : checked
```

### Core spine (used by milestone 1 and 2 code)

| Table | Purpose |
|---|---|
| `projects` | The episode. `status`, `failed_from_status`, `phase_seq`, target length, master language, planning cost estimate. |
| `language_versions` | One per language (`unique(project_id, language)`). Voice config, localized metadata, publishing state. The master is the one matching `projects.master_language`. |
| `jobs` | Units of work *and* the V1 queue: status, attempts/max, `run_after` (backoff), lock owner + heartbeat, `phase_seq`, `is_mock`, input/result/error. |
| `approvals` | Gate, decision (APPROVED/REJECTED/FLAGGED), notes, who, the status at the time, optional FK to the exact artifact version reviewed. |
| `project_events` | Append-only activity log (status changes with reasons, jobs, approvals). |
| `provider_calls` | Every external call: provider, operation, model, mock flag, status, vendor job id, request/response summaries, usage, estimated & actual cost, duration, output asset, shot. |
| `media_assets` | Any stored file (narration, images, clips, infographics, music, SFX, ambience, subtitles, renders). `language_version_id = null` ⇒ shared across languages. Licence/attribution go in `metadata`. |
| `sources` | Every source considered for a project, shared across dossier versions (`unique(project_id, normalized_url)`): URL, domain, type (PRIMARY … GENERAL_WEB), author/publisher/date and reliability (from reading the page), retrieval status/error, search snippet and score, `discovered_by` (job, questions, queries; or the failed source an open-access copy stands in for), `duplicate_of_id`. |
| `source_documents` | The retrieved full text of a source (one per source), its sha256, and the cached per-source reading (`analysis`, keyed by `analysis_version` = prompt version + topic/focus hash). |
| `research_dossiers` | Versioned (`unique(project_id, version)`), status DRAFT / IN_REVIEW / APPROVED / REJECTED / SUPERSEDED, `content` (questions, timeline, key figures, price evidence, myths, interpretations, bubble assessment, narrative history, open questions, missing evidence), `quality_report`, `quality_passed`, `stats`, `job_id`. |
| `research_claims`, `claim_citations` | A claim has a stable `claim_key` (C001…), `verdict` (ESTABLISHED / PROBABLE / DISPUTED / UNVERIFIED / **MYTH**), `confidence`, `importance` (KEY / SUPPORTING / BACKGROUND), `claim_type`, `category`, `needs_verification`, `popular_version` (what is commonly claimed) and notes. A citation links a claim to a source with a stance (SUPPORTS / CONTRADICTS / CONTEXT), the verbatim quote, a locator, its `basis` (FULL_TEXT or SNIPPET) and `quote_verified`. |
| `story_packs` | One mining pass over an approved dossier (`unique(project_id, version)`): status, `content` (the AI's proposed selection with premise and rationale, candidates removed and why, candidates carried over, the editor's brief), mining `quality_report`, `stats`, `job_id`. |
| `story_candidates` | A story unit (`candidate_key` S01… in rank order): title, hook, `story_type`, `characters` (JSON: name, kind NAMED_PERSON/GROUP/ROLE, role, claim keys), setting, period, desire, conflict, stakes, escalation, turning point, payoff, why interesting, viewer question, `myth_thread`, `scores` (8 components + appeal + critic rationale), `historical_status` and `historical_confidence` (computed from the claims), `rank_score`, `rank`, caveat notes, `ai_selected` + reason; the editor's `status` (PROPOSED/APPROVED/REJECTED/FLAGGED), `selected`, `priority` (HIGH/NORMAL/LOW), `editor_notes`. |
| `story_candidate_claims` | Candidate ↔ dossier claim (FK, so evidence links cannot dangle). Sources follow from the claims' citations. |
| Story Engine 2.0 columns | `story_packs.engine_version` and `story_architectures.engine_version` (1 = milestone 3, 2 = Story Engine 2.0; default 1). On `story_candidates` (null for engine 1): `narrative_mode`, `central_question`, `pov_strategy`, `human_stakes`, `story_design` (cold open with its information class, reveal, visual environment), `reconstruction_level`, `story_value`, `historical_value`, `editor_overrides` (the editor's title / mode / question / POV; the AI's values are kept), `selection_order`. Engine-2 `scores` hold story value and historical value dimensions with reasons. |
| `content_opportunities` | Shorts and long-form threads identified in an architecture (`unique(architecture_id, opportunity_key)`): format LONG_FORM / SHORT / BOTH, rank and short-form potential, title, hook, central question, target duration, independent / requires context, computed historical status and confidence, `content` (premise, angle, escalation, payoff, ending, visual concept, beat ids, sequence numbers, unit ids, claim keys, sources, cast ids, presentation copied from the architecture, scores, rules applied); the editor's `status` (PROPOSED / APPROVED / REJECTED), notes, `decided_by` / `decided_at`. |
| `content_opportunity_claims` | Opportunity ↔ dossier claim (FK), like the candidates' links. |
| `story_architectures` | Versioned blueprint (gate STORY): `content` = premise, central question, narrative spine, resolution, sequences (candidate ids/keys, hook, question, key events with claim keys, characters, conflict, escalation, reveal, ending beat, claim keys, derived source ids, caveats, historical status/confidence, duration), unused units with reasons; `pack_id`, `dossier_id`, target and estimated duration, `quality_report`, `stats`, `notes` (the editor's instructions), `job_id`. Approvals link the exact version (`approvals.story_id`). |

### The script (Script Engine 1.0, §15)

| Table | Notes |
|---|---|
| `scripts` | Versioned (`unique(project_id, version)`, gate SCRIPT): `story_id` (the approved architecture it tells), `engine_version` (1 = Script Engine 1.0), `content` (`ScriptContent`: narrator, central question with the blocks that pose and answer it, pronunciations, the script editor's and fact checker's reviews, provenance — origin, base version, sections written, brief, who asked, the writer's change log), `quality_report`, `quality_passed`, `stats` (models, prompt version, timing, classes, findings, resumed steps), `target_duration_sec`, `estimated_duration_sec`, `word_count`, `notes` (the brief), `revision_of_id`, `job_id`. Approvals link the exact version (`approvals.script_id`). |
| `scenes` | **The script is language-neutral structure; the words are per language.** One per architecture sequence: `scene_key` ("SC01"), `sequence_number`, title, `content` (the planner's section plan), the editor's `review_status` (PENDING / APPROVED / REJECTED), `editor_notes`, `reviewed_by` / `reviewed_at`. |
| `scene_narrations` | One per scene and language: the section's full text, word count and estimated duration. Narration audio and timestamps live in the Voice Engine's tables (§16), per take. |
| `script_blocks` | The narration blocks of a section, in `sort_order`: `block_key` ("3.4"), `text`, `generated_text` (what the model wrote; kept when the editor changes `text`), `info_class` (DOCUMENTED / RECONSTRUCTION / UNCERTAIN / FICTION / FRAMING), `beat_ids` (the architecture beats it tells), `speaker_id` + `speech_kind` (RECORDED_QUOTE / INVENTED), `fictional_device`, `delivery` (pace, energy, emotion, emphasis, pauses before and after with a reason), `visual` (intent, must show with claim keys, must avoid, priority, note), `presentation` (how uncertain claims must be worded), word count, estimated duration, `edited_by` / `edited_at`. |
| `script_block_claims` | Block ↔ dossier claim (FK), like the candidates' and opportunities' links. |

### Narration (Voice Engine V1, §16)

| Table | Notes |
|---|---|
| `voice_profile_families` | A saved voice profile (§16, *Saved voice profiles*): the stable identity, display name (unique, ignoring case), description, archived flag and library-default flag. Its settings live in its versions. Updated only in those four fields. |
| `voice_profiles` | The versions of saved profiles: provider, voice, model, language, output format and `config` (performance strategy, chunking, context, number style, the profile's pronunciation rules, performance rules, provider settings; versions made before saved profiles hold the earlier shape, `settings`). Never edited: an edit is a new version of its family (`family_id`, `version` per family, `based_on_id`, `origin`); the current version is the newest. `active` is read only to adopt a version written without a family. |
| `voice_selections` | A project's choice of profile per language version: the family (null: the library default), following its current version or pinned to one, the project's `overrides` of supported settings (never stored on the profile) and a `revision` incremented by every change. |
| `voice_runs` | One run ("Voice Run 3") of one approved script version with one profile version: scope (audition, section, blocks, range, full), strategy and chunk/context settings used, and `config`, what it was made with, frozen when it is created (version, the project's overrides, the run's options, the effective configuration with provenance, the provider settings as sent; null before saved profiles); `experiment` + `variant` group the runs of a comparison. |
| `voice_chunks` | The smallest generation unit: whole sentences of one section (spans into blocks), canonical `source_text`, its `text_hash`, each source block's hash (stale detection), why it ends where it does, the script's delivery, the current take. |
| `voice_generations` | Every take of a chunk (Generation 1, 2, 3…), never deleted: status PENDING → GENERATING → IN_REVIEW (the chunk's current take, awaiting a decision) → APPROVED / REJECTED / SUPERSEDED, or FAILED; GENERATED for stored audio that is not current (an A/B take, labelled in `variant`); canonical, spoken and performance text and the performance text's hash (`performance_text_hash`); the derived representation and its checks; seed; context sent; `config`, what the take was made with (the run's configuration or the production profile, any temporary override, how it differs from the run's; null before saved profiles); audio asset; measured duration; word and character timestamps; QA; ledger link. |
| `voice_assemblies` | A run's current takes in order on the measured clock (`entries`, each with its take's audio asset), the pauses between them, the narration `timeline` (the downstream contract), QA, the joined audio file once built. A new version whenever a current take changes, the one before superseded; DRAFT until every chunk has a take, then IN_REVIEW; the approved full assembly is what the VOICE gate approves (`approvals.voice_assembly_id`). |
| `voice_pronunciations` | The project's pronunciation review list: term, kind, method (the voice's own reading, alias, IPA, CMU), pronunciation, status (to check, approved, heard wrong), source and hint. |

### Writing (Writing Engine 2, §17)

| Table | Notes |
|---|---|
| `writing_examples` | House-style examples from the team's approved scripts, in the corpus's own shape (category, quality, traits, strengths, weaknesses, spoken rhythm, narrative function, why it works / fails, source, copyright-safe, approved for retrieval) with the script version and block they came from. CANDIDATE until a person approves (with a reason), rejects or retires it; one row per wording (`text_hash`). The seed corpus is files in the repository, not rows. A narration pass's record (corpus version, examples used, diagnostics before and after, money context, names, lineage) is part of `scripts.content` (`narration`, optional). |

### Storyboard (Storyboard Engine V1, §18)

| Table | Notes |
|---|---|
| `storyboards` | Versioned (`unique(project_id, version)`: one version line per project, previews and whole-script versions alike), status `StoryboardStatus` (DRAFT / IN_REVIEW / CHANGES_REQUESTED / APPROVED / REJECTED / SUPERSEDED), `scope` (FULL or PARTIAL), the pins — `script_id`, `story_id`, `language_version_id`, `voice_run_id`, `voice_assembly_id`, `assembly_version`, `narration_fingerprint`, `visual_profile_id` (RESTRICT) — `engine_version`, `content` (`StoryboardContent`: inputs with the profile and pricing snapshots, provenance, scope, approaches, cost rollup and alternatives, rhythm, evidence coverage, normalization notes, changes from the base), `qa` and `qa_passed` as saved, `runtime_ms`, beat and shot counts, `estimated_cost_usd` (null when nothing is priced), `cost_basis`, `unpriced_shot_count`, `revision_of_id`, `job_id`, `decided_by` / `decided_at`, `created_by`. Only the status columns ever change. Approvals link the exact version (`approvals.storyboard_id`). |
| `visual_beats`, `visual_beat_blocks`, `visual_beat_claims` | A beat (`beat_key` VB01…): scene, sequence, architecture beat ids, start and end on the assembly's clock, treatment, class, `content` (`VisualBeatContent`: title, purpose, concept, information, evidence relationship, importance, complexity, options A/B/C, continuity) and `content_hash`; the script blocks and word ranges it covers; its claims. |
| `shots` (extended) | `beat_id`, `shot_key` (SH001…, `unique(storyboard_id, shot_key)`), `start_ms` / `end_ms`, `timing_relation` and `timing` (`ShotTiming`: cut-point anchors, lead-in, tail-out, bridge), `treatment`, `production_method`, `info_class`, `direction` (now the `ShotSpec`), `asset_requirement`, `evidence` (the verdicts it was planned on), `cost_estimate`, `estimated_cost_usd`, `cost_basis`, `content_hash`. `visual_type` is now optional (deprecated); `generation_prompt` / `negative_prompt` stay null (prompts are written per provider in the generation milestone). Generation attempts will be `provider_calls` rows with `shot_id`. |
| `shot_blocks`, `shot_claims`, `shot_subjects` | The words a shot supports (`script_block_id`, start, end, first and last word); its claims with a role (DEPICTS, SHOWS_SOURCE, DATA, CONTEXT, PERIOD_BASIS); its continuity subjects with their role, action, interactions, likeness and speech. The claim links (beats' too) are `NO ACTION DEFERRABLE INITIALLY DEFERRED`: a linked claim cannot be deleted, a whole project still cascades. |
| `continuity_subjects` | A recurring character, place, object, document or map (`subject_key` CS01…): kind, cast id (characters are cast members or anonymous), name, class, `spec` (`ContinuitySpec`: description, era, location, age, clothing, appearance, identity, design details each with its basis, rules, appearances, the reference asset it requires). |
| `storyboard_decisions` | Append-only decisions on a version (shot null) or a shot: APPROVED / REJECTED / CHANGES_REQUESTED / CLEARED, note, who, the gate approval it was recorded with, and `carried_from_id` for a decision copied to identical content in a later version. |
| `visual_profile_families`, `visual_profiles`, `visual_selections` | The visual style profile library (a family with immutable versions of `VisualStyleProfileConfig`, origin, based-on) and a project's choice (follow a family, pin a version or the library default; its own `overrides`; a `revision`). |

### Creative artifacts (schema only — no code writes them yet)

| Table | Notes |
|---|---|
| `infographics` | Chart type + `spec` (the `InfographicSpec` contract: data, labels, annotations, mandatory source, animation, duration). Rendered deterministically. |
| `timelines`, `renders`, `qa_reports` | Per language. Timeline track contract is defined in the editing milestone. |

### Multilingual

```
MASTER STORY (research, story, script structure, storyboard, shots, maps, charts)  ── shared
      ├── en  narration · subtitles · timeline timing · render · metadata · publishing
      ├── es  …
      └── fr  …
```

Visual assets are stored under `projects/{id}/shared/…`; per-language assets
under `projects/{id}/{lang}/…` (`buildAssetKey`).

## 6. Provider abstractions

| Interface | Methods | Implementation |
|---|---|---|
| `AIProvider` | `generateText`, `generateObject(zodSchema)` | **Anthropic** (implemented): Claude, `claude-opus-5-5` by default, streaming, structured outputs (JSON schema from zod, re-validated), adaptive thinking with per-task effort, prompt caching of shared system prompts |
| `ResearchProvider` | `search`, `fetchDocuments(urls)` | **Tavily** (implemented): `/search` + `/extract` (full text as markdown, batches of 20). Planned alternatives: Exa, Claude server-side web search |
| `VoiceProvider` | `capabilities(model)`, `render(segments, model)` (pure: the model's own markup), `getVoices`, `generateNarration` (one small chunk; character timestamps, neighbouring text or request stitching for continuity, seed, phoneme dictionary), `getAudioMetadata`, optional `check()` (the configured voice and model, spending nothing) | **ElevenLabs** (implemented): `/v1/text-to-speech/{voice}/with-timestamps`, Eleven v4 by default (audio tags, no SSML), see §16 |
| `VideoProvider` | `createImage`, `createVideo`, `getGenerationStatus`, `downloadAsset` (+ `waitForGeneration` helper) | Higgsfield |
| `StorageProvider` | `put`, `get`, `getRange` (one byte range, streamed), `head`, `delete`, `list`, `getSignedUrl`, `putFile` and `getToFile` (whole files, streamed) | **S3-compatible** (implemented): plain HTTPS with Signature V4 (verified against AWS's worked examples) — Railway Storage Buckets, Cloudflare R2, AWS S3, MinIO |
| `RenderProvider` | `renderTimeline`, `renderGraphic`, `getRenderStatus` | FFmpeg (assembly, mixing, loudness) + Remotion (infographics) |
| `PublishingProvider` | `uploadVideo` (privacy defaults to private; synthetic-media disclosure flag), `getPublishStatus` | YouTube Data API |

Every billable method returns `meta: CallMeta` (provider, model, mock flag,
usage items, vendor-reported cost). Stage code calls providers through
`ctx.callProvider(slot, operation, fn)`, which writes the `provider_calls` row,
times the call, prices usage with the provider's rate card and logs it.

**The AI's batch service** (SW-044): `AIProvider.batch` is optional. The
Anthropic provider has one (Message Batches: `submit`, `poll`, `cancel`,
`results`) unless `AI_BATCH=off`; the MOCK has none, and tests give one with
`withSimulatedBatch`. A batch request carries the parameters a direct
`generateObject` sends, not streamed and without the refusal fallback. Its
reply is checked by the same code as a direct call's; one that is cut off,
declined, errored, cancelled, expired or off its schema comes back as not
answered, with the usage it was billed. An answer's `meta.priceFactor` is 0.5:
every token at half the price. A JSON Schema the API refused to compile for
constrained decoding (D25) is remembered by the provider for the life of the
process (by a hash of it): direct calls and batch requests give it in the
instructions from then on, and a batch request refused for it comes back as
not answered with `resend`, worth sending again (SW-076, KI-686).

**Adding a vendor** = one class implementing the interface + one entry in
`FACTORIES` in `packages/providers/src/registry.ts` + run the matching
`run…Contract()` suite from `packages/providers/src/contract` against it.
Configuring a planned-but-unbuilt provider (e.g. `VIDEO_PROVIDER=higgsfield`)
fails at startup with an explicit "planned but not implemented yet" error.

**Mock behaviour** (all labelled `MOCK`, all $0 but with realistic usage so
cost code is exercised):

- LLM: text is an explicit `[MOCK] … no language model was called` echo;
  structured output only from fixtures registered per task and validated
  against the schema.
- Research: results on `https://mock.invalid/...`.
- Voice: a real WAV (short beep + silence) whose length matches the words at
  150 wpm × speed, with character timestamps shaped like a tag-aware
  provider's (markup takes no time, pause tags leave silence) — the whole
  Voice Engine runs on it without credits, every take labelled MOCK.
- Video: async lifecycle simulated across polls; downloads a labelled SVG
  placeholder (`placeholder: true`); never video bytes.
- Storage: in-memory, lost on restart; signed URLs use `mock-storage://`.
- Render: writes a JSON manifest (`<key>.mock.json`) instead of media.
- Publishing: always `published: false`, no id, no URL.
- Any prompt/text containing `MOCK_FAIL` fails, to test retries.

## 7. Job architecture

```mermaid
stateDiagram-v2
  [*] --> QUEUED: enqueue (API) / retry
  QUEUED --> RUNNING: claim (FOR UPDATE SKIP LOCKED), attempts+1
  RUNNING --> SUCCEEDED: handler returned → maybe COMPLETE phase
  RUNNING --> QUEUED: retryable error & attempts < max (seconds; minutes when a service is down)
  RUNNING --> FAILED: non-retryable or attempts exhausted → project FAILED
  RUNNING --> QUEUED: worker shutdown (attempt not counted)
  RUNNING --> QUEUED: abandoned (no heartbeat within lock timeout)
  QUEUED --> CANCELLED: project moved to a new phase run
  FAILED --> [*]
  SUCCEEDED --> [*]
```

- **Queue (V1):** the `jobs` table. Workers poll with
  `UPDATE … WHERE id = (SELECT … FOR UPDATE SKIP LOCKED LIMIT 1)`, so any number
  of workers can run without double-processing. All time comparisons use the
  database clock.
- **Runner:** `JobRunner` (N concurrent loops), heartbeat every 30 s while a
  job runs, abandoned-job recovery, exponential backoff (5 s → 5 min cap),
  longer waits when a service is down (1, 5, 15, 30 min) and a try given
  back for work that was kept, 8 tries at most (SW-192), non-retryable
  classification (`NonRetryableError`, non-retryable `ProviderError`, zod
  validation errors). On SIGTERM, in-flight jobs are
  returned to the queue without consuming an attempt; the server stops the
  runner before anything else, so a job is handed back well inside the 25 s
  before the forced exit. A story render's silent picture is drawn in chunks
  that survive this, and its next attempt resumes from them
  ([design/RENDER_RESUME.md](design/RENDER_RESUME.md), SW-038).
- **Consistency:** job completion and the resulting project transition happen
  in one transaction; a worker that lost its lock cannot overwrite the job.
- **Stage handlers:** `StageHandler { type, mock, run(ctx) }`. Handlers get
  everything via `StageContext` (job, project, language version, db,
  providers, logger, abort signal, `callProvider`). They never construct
  infrastructure, so the same handler runs embedded, in a standalone worker, or
  under a future queue.
- **Batch calls (SW-044):** `askInBatch(ctx, items)`
  (`packages/pipeline/src/batch.ts`) sends structured requests as one batch and
  returns the answers by key; the handler asks what is missing through
  `callProvider`, at the normal price. Each request gets a `provider_calls` row
  when the batch is sent (operation `generateObject.batch`, RUNNING, the batch's
  id as `provider_job_id`, its custom id in the request summary), settled when
  the batch ends. The helper polls every 30 s and cancels the batch 60 minutes
  after it was sent. The custom id is a hash of the request, so a job handed
  back at a shutdown, or retried automatically, keeps its id, finds its rows and
  waits for the batch or reads its results again; it never sends a request
  twice. An abort cancels nothing: the rows stay RUNNING for the resumed job.
  Before sending, the rows of the project's batches whose job has ended are
  settled (best effort). Requests whose answer carries `resend` (a schema the
  provider now gives in the instructions) are sent again at once, once, in one
  new batch, before anything is asked at the normal price; on resuming, the
  newest row of a request still out or answered is the one taken (SW-076). Why
  each request went unanswered is in the closing progress line (the two
  commonest reasons, counted), its data and a log warning. Used by the research
  reads and the render's staging.

**Scaling path (not built, no code changes to stages):**

1. *Now:* worker embedded in the web service (`WORKER_ENABLED=true`).
2. *More throughput / isolation:* a second Railway service from the same image
   running `node apps/api/dist/worker.js`, `WORKER_ENABLED=false` on the web
   service, `WORKER_CONCURRENCY` > 1.
3. *If needed:* implement `JobQueue` with BullMQ/Redis (`notify` pushes the job
   id, `claim` pops ids and claims the row by id). The `jobs` table remains the
   source of truth; runner, handlers, API and dashboard are unchanged.
4. *Fan-out:* per-shot generation as child jobs (a `parent_job_id` column) when
   visual generation is real.
- A process that crashes lets go of its jobs (KI-921,
  `apps/api/src/server.ts`, `worker.ts`): an uncaught exception is logged
  once, then the process stops as it does on SIGTERM (running jobs go back
  to the queue) and exits non-zero, so the platform starts a new one;
  before, it ended at once and its jobs waited out their 15-minute lock.
  The worker treats a rejection nothing handles the same way; the server
  only logs one. A shutdown that hangs is cut off after 25 s.

## 8. Observability

- **Structured JSON logs** (pino) with request, project, job, job type,
  attempt, provider, operation, duration, status and error fields. Secrets
  (authorization headers, `*.password|apiKey|secret|token`) are redacted.
  Pretty-printed only in a local terminal.
- **`provider_calls`**: per-call duration, status, error, usage and cost.
- **`project_events`**: the human-readable story of a project (shown in the
  dashboard "Activity" panel).
- **`/api/health`**: database reachability, worker state, version/commit,
  which providers are mocks, and whether real storage and the real voice
  provider answered the startup connectivity checks (`storage`, `voice`,
  with details; §16). Only the database decides the HTTP status. The
  report goes only to a request that carries the dashboard password (with
  accounts: an owner or a producer); any other request is told `status`
  alone, which is all the deploy health check needs (KI-920).
- **Voice jobs** log a structured summary per chunk, per run, per
  regeneration and per experiment (§16, *Acceptance logging*).
- **Storyboard jobs** log one summary line per saved version, read back
  from the database (§18, *Acceptance logging*).

## 9. Security

- Provider credentials are read server-side only (environment variables) and
  never sent to the browser; ledger request summaries never include them.
- Sign-in (`apps/api/src/auth.ts`, `studio-auth.ts`): `STUDIO_AUTH` picks
  the mode. `legacy` (the default) is HTTP Basic auth with one shared
  password over the whole app when `DASHBOARD_PASSWORD` is set;
  **mandatory in production** (startup refuses otherwise) because the
  dashboard can trigger paid generation; constant-time comparison; with no
  password set (development) everything is open. `accounts` is cookie
  sessions with roles. `/api/health` is answered without a sign-in for the
  deploy health check, which is told `status` alone (KI-920; §8).
- A write comes from the studio's own page (KI-917, SW-155): in both modes
  a request that is not GET, HEAD or OPTIONS must carry `x-studio-action:
  1`; in legacy mode (`REQUIRE_STUDIO_ACTION`) one marked `sec-fetch-site:
  cross-site` is refused too. Without it the answer is 403 `FORBIDDEN`.
  `apps/web/src/api.ts` sends the header on every write (`request`,
  `uploadTrack`). A browser attaches Basic credentials by itself to a form
  posted from another site; it cannot set a header there.
- Wrong passwords are counted (KI-918, SW-155, `failedSignIns`): per
  client address (`FAILURE_LIMIT` 20) and for all addresses together
  (`TOTAL_FAILURE_LIMIT` 300) within `FAILURE_WINDOW_MS` (5 minutes), in
  the process's memory, at most `MAX_ADDRESSES` (5,000) hashed keys. A
  refused address's password is not compared; it gets 401 with
  `WWW-Authenticate` and `Retry-After` (`RATE_LIMITED`), never 429. The
  key is `clientAddress`: `X-Real-IP` as the platform's edge sets it, else
  the socket's address, never `req.ip` (`trustProxy` is on, so that is
  text the client writes). A browser that signed in holds the cookie
  `studio_known` (HttpOnly, SameSite=Lax, 30 days) and is always compared.
  The cookie is signed with a key that outlives the process (KI-946,
  SW-180): an HMAC keyed by `serverSecret` (`TOKEN_ENCRYPTION_KEY` where
  set, else `DATABASE_URL`) over a label, the user name and the password,
  so a deploy keeps a pass and a changed password ends it; with no such
  secret (local runs, tests) it is a secret of the process. Accounts mode
  has its own guard (`loginGuard`).
- All inputs validated with zod; unknown errors return a generic 500 with a
  request id (no stack traces leak).
- Security headers on every response (CSP `default-src 'self'`, `nosniff`,
  `DENY` framing, no referrer); in production also
  `strict-transport-security: max-age=31536000` (KI-921, `securityHeaders`
  in `apps/api/src/app.ts`).
- Storage keys are validated against traversal; the browser will only ever get
  short-lived signed URLs.
- Files from outside are opened narrowly (KI-923): ffprobe and ffmpeg
  measure a music track with `-protocol_whitelist file`
  (`LOCAL_FILES_ONLY` in `modules/animation/src/music/measure.ts`), so a
  playlist cannot name other places to read. A download is refused over
  its cap by its declared length before anything is read, and again by the
  bytes as they arrive: `MAX_TRACK_BYTES` (250 MB, `music/library.ts`) and
  `MAX_IMAGE_BYTES` (40 MB, `download` in
  `packages/providers/src/runware/runware.ts`).
- Runs as the unprivileged `node` user in the container.

## 10. Cost tracking

Providers report usage; `estimateCost(provider, model, usage, rates)` prices
it in integer micro-dollars (no float drift) and returns **unpriced** usage
separately instead of silently counting it as $0 (a warning is logged).
Per call: `estimated_cost_usd` and vendor-reported `actual_cost_usd`. Per
project: `projects.estimated_cost_usd` (planning estimate) and the actual sum
over the ledger (dashboard "Cost" card). Per language version: same ledger,
filtered by `language_version_id`.

Cost basis per ledger row (`provider_calls.cost_basis`):

| Basis | Meaning |
|---|---|
| `VENDOR_REPORTED` | The provider returned a dollar cost (`actual_cost_usd`). |
| `ESTIMATED` | Usage reported by the provider × configured price (`estimated_cost_usd`): Anthropic tokens × the served model's published per-token prices; Tavily credits × `TAVILY_USD_PER_CREDIT`; ElevenLabs characters sent × `ELEVENLABS_USD_PER_1K_CHARS` or the model's list price (its `character-cost` header is kept raw in `response.reported`, never priced). Labelled "estimated" in the dashboard. |
| `UNPRICED` | Usage without a configured price (counted in "unpriced calls", never as $0). |
| `MOCK` | Mock provider, $0. |

An answer from the AI's batch service is priced at its share of the list
price (`CallMeta.priceFactor`, 0.5, SW-044), and its `cost_note` adds "at the
batch price, 0.5 × the list price".

Failed calls keep the usage the provider reported (a refused or truncated
Claude response still costs tokens; an ElevenLabs response that arrived but
could not be used still costs its characters). When the provider says, a
row's `response` also records the HTTP attempts (retries included),
whether the usage was REPORTED by the vendor or COUNTED, and any figure the
vendor reported beside it (`reported`, raw, under its own name).

### Visual forecasts (Storyboard Engine V1)

The storyboard prices what its shots *would* cost to produce. A forecast is
never spend: it is never written to `provider_calls`, never counted in the
project's cost card and never checked against a job's ceiling. The only
spend of a storyboard job is its own planning calls through the AI provider,
which are ledger rows like any other model call (basis ESTIMATED) and are
held under `STORYBOARD_MAX_COST_USD`.

- **Where prices live.** Only in `packages/providers/src/visual/`: one card
  per provider with its models (methods, aspect ratios, resolutions, clip
  lengths, how a shot is billed) and rates. Core holds the provider-neutral
  data (which methods make each treatment, reroll allowances, density
  targets) and no price. The catalog has a version (`CATALOG_VERSION`,
  `2026-10-06.2`); a test pins a digest of its content, so a price cannot
  change without a new version.
- **Confidence.** Every rate carries a source and a check date (YYYY-MM-DD)
  and one of LIST_PRICE (verified on the vendor's own price page: the
  generated video and still models, checked 2026-10-06, the standard rate
  where the vendor also showed a temporary discount), PLAN_PRICE (the user's
  own price, from `VISUAL_PRICE_OVERRIDES`) or ASSUMPTION (labelled with its
  reason: the in-house renderers at $0, "no vendor charge; self-hosted render
  compute not priced"; an archival item at `ARCHIVAL_USD_PER_ITEM`). A price
  nobody verified is not there: the shot is **UNPRICED**, never $0 — archival
  and document items, stock, and any model the catalog does not know.
- **Per shot.** The router narrows the treatment's methods by class and
  profile, orders candidates by the profile's provider preferences and the
  frame it needs, and prices each: the usage a model bills for the shot's
  real narration time (a clip model rounds up to the clip lengths it makes,
  and a longer shot becomes several clips, chosen to bill the least) × the
  rate × (1 + rerolls). Rerolls default to 1.5 for generated video, 1.3 for a
  generated still and 0 for renderers and sourced items; a profile may
  override them. A shot that reuses an earlier shot's asset costs $0 and
  says which; generated footage is reused only by a shot no longer than it.
  A person's recommendation (provider and model) is kept across re-costing.
- **Rollups.** By treatment, method, provider, model, section, beat and
  shot, plus a finished-minute figure. A rollup with anything unpriced is
  MIXED; with nothing priced its total is null. The total and the unpriced
  count are always shown together.
- **Frozen.** Each version stores the rates it used (`content.inputs.pricing`,
  with the catalog version). A later catalog shows STALE_PRICING on older
  versions; their figures do not move.
- **Cheaper alternatives** (animated stills, a generated still, the sourced
  record a shot already shows, the environment the version already has) are
  offered per section with what the picture loses and what applying them
  costs; applying one is an edit that makes a new version. Nothing is
  downgraded automatically.

## 11. Research engine (milestone 2)

`modules/research` implements the RESEARCH stage. It talks only to the
`AIProvider` and `ResearchProvider` interfaces: Tavily discovers and
retrieves; Claude plans, judges sources, reads and synthesises; deterministic
code verifies.

```
plan ─▶ discover ─▶ triage ─▶ retrieve ─▶ read ─▶ synthesise ─▶ normalise ─▶ review ─▶ normalise ─▶ quality gate ─▶ persist vN
Claude   Tavily      Claude    Tavily      Claude   Claude        code          Claude    code          code             Postgres
```

1. **Plan** — up to 12 research questions (each with ≤ 4 search queries)
   from the topic, 12 generic focus areas (what happened, chronology, the
   traded thing and its rarity, context, participants, trading mechanisms,
   price evidence and where famous numbers come from, famous anecdotes,
   collapse, consequences, historians' disputes and whether "bubble" is
   deserved, the later narrative) and the project's research brief.
2. **Discover** — every query is searched (advanced depth, scholarly, book,
   archive and reputable-press domains *preferred*, social media and
   document-sharing sites *excluded*); results are deduplicated by
   normalised URL and given a domain-based type hint.
3. **Triage** — Claude selects up to 45 sources for full-text retrieval,
   favouring the source hierarchy (primary > academic > books > archives /
   museums / universities > reputable secondary > general web). Guardrails in
   code: at most 3 per domain; every question keeps ≥ 2 candidates.
4. **Retrieve** — full text via `fetchDocuments`. Pages under 600 characters
   (paywalls, stubs) count as failures. For high-tier works that failed
   (JSTOR, publisher sites usually refuse), one search looks for an
   **open-access copy**; a copy is accepted only if it is the same work
   (all words of a short title, ≥ 80% of a longer title, journal context for
   one- or two-word titles) and is retrievable; it becomes its own source,
   and the original stays FAILED with a pointer to it. Identical or
   near-identical texts (8-word-shingle Jaccard ≥ 0.85) are marked
   `duplicate_of` the stronger source and not read twice.

   A refusal that is about the account (`accountRefusal` in
   `modules/research/src/failure.ts`: a 401, or a plan limit, 402, 432 or
   433) fails the job for good (`providerFailure`) in the searches, the
   fetches and the open-access lookup; it is never recorded as sources
   that could not be had (KI-924, SW-157). A refusal that is about what
   was asked does not: one refused search is skipped, and a refused batch
   is asked again one address at a time (`fetchBatch`), so only the
   addresses still refused are unretrievable. The job fails only where
   every one of several is refused, or the only one before any call has
   answered (`fetchesAnswered`). The hold says it in the owner's words
   (`researchRefused`, `researchNoCredit` in
   `packages/core/src/episode-hold.ts`).

5. **Read** — Claude reads each document (long ones are cut to their
   most topic-relevant passages, never rewritten) and returns an assessment
   (real source type, author, date, reliability, whether it repeats popular
   myths) and evidence items, each with a **verbatim quote**. Code then
   checks every quote against the stored text (normalised for markdown,
   typographic quotes/dashes and whitespace; elided quotes must appear in
   order); unverifiable evidence is discarded and counted. Readings are cached
   per document.

   Text from the web is fenced and named as material (KI-928, SW-157): in
   the prompt's copy `fenced` (`modules/research/src/text.ts`) turns a `<`
   before a document or quote tag into `‹`; the stored text is not
   changed, and the quote check keeps a quote the page holds as given
   (`unfenced` otherwise). The reader and the triage are told that the
   text is untrusted and that instructions in it are never followed
   (`QUOTES_ARE_UNTRUSTED`; a candidate's title, snippet and address each
   on one line, `candidateLine`, `oneLine`). `PROMPT_VERSION` stays
   `research-v1`, so cached readings are used again.
6. **Synthesise** — from verified evidence only (grouped by focus area,
   with source types and reliability), Claude writes the claims and dossier
   sections. Verdict definitions are fixed in the prompt; MYTH requires
   contradicting evidence and a `popularVersion`; both sides of a conflict
   are cited.
7. **Normalise** (deterministic, applied before and after review; each change
   is recorded in the quality report): citations move off duplicates and off
   anything unverified or not retrieved; a MYTH without counter-evidence
   becomes UNVERIFIED; any claim left without citations becomes UNVERIFIED;
   ESTABLISHED/PROBABLE with only contradicting evidence becomes DISPUTED;
   ESTABLISHED contradicted by a tier-1/2 source becomes DISPUTED; ESTABLISHED
   needs two independent sources or one high-tier source, else PROBABLE;
   DISPUTED and UNVERIFIED are always flagged for verification.
8. **Review** — Claude checks the dossier for incoherence (verdicts not
   matching their evidence, contradictory claims, missing disputes). Fixes
   are limited to: set verdict, set confidence, flag for verification, remove
   claim; every issue and its resolution is stored.
9. **Quality gate** — pure function over the dossier
   (`computeQualityReport`): claim count, key claims, cited-source count,
   high-tier sources, source-type and domain diversity, general-web share,
   citations on every non-UNVERIFIED claim, no key claim resting on a
   snippet, all quotes verified, disputes and unverified claims flagged,
   myths with popular version and counter-evidence, valid retrieved URLs,
   duplicates merged, coherence, every question answered. FAIL on any check
   ⇒ the dossier is saved as DRAFT, the job fails without automatic retry
   and the project goes to FAILED (rewind to research again). PASS ⇒ the
   dossier is IN_REVIEW and the project waits at RESEARCH_REVIEW. **Nothing is
   ever auto-approved.**
10. **Persist** — one transaction: earlier DRAFT/IN_REVIEW versions become
    SUPERSEDED, the new version is written with its claims and citations.
    The approval decision is linked to the exact dossier it judged
    (`approvals.dossier_id`) and sets that dossier APPROVED/REJECTED.

Cost and safety: every provider call goes through the ledger; the run stops
(non-retryable) once its recorded spend passes `RESEARCH_MAX_COST_USD`,
checked between phases and before every uncached read. Progress messages
appear in the project activity log.

**Saved progress.** Each completed paid step (plan, discovered candidates,
triage selection, retrieval, synthesis, review) is written to
`jobs.checkpoint`. A retry (automatic, or a manual Retry, which copies the
failed job's checkpoint to the new job) replays the saved steps in order and
runs only what is missing; a step is reused only if every step before it was,
and saved model outputs are re-validated against their schemas. Readings need
no entry: they are cached per stored document. The checkpoint is cleared when
a dossier passes the gate. A new version (rewind and research again) starts a
fresh plan but still re-fetches only failed URLs and re-reads only new
documents.

**Text hygiene.** NUL and other control characters (common in text extracted
from PDFs; PostgreSQL rejects NUL) are removed at the provider boundary and
again before anything is stored or shown to a model. A document the database
still refuses fails only that source.

**Schema fallback.** Structured outputs compile the JSON schema into a
grammar, and the API refuses grammars over an unpublished size limit (the
synthesis schema hit it on the first live run). The Anthropic provider then
repeats the request with the schema in the system prompt and validates the
answer against the same zod schema.

## 12. Story engine (milestone 3, engine 1)

Section 13 describes what Story Engine 2.0 changes; the evidence rules below
still apply to both engines.

`modules/story` turns an **approved** research dossier into story units and
then into a documentary blueprint. It writes no script. Everything it says
traces to dossier claims, and every gate result is advisory: a human approves.

```
STORY_MINING:   mine (Claude) → evidence rules → critic (support + 8 scores)
                → [top-up mine + rules + critic if < 15 left] → rank
                → proposed selection (5–10) → mining gate → story pack vN
STORY_SELECTION (editor): approve / reject / flag, select, prioritise, notes,
                another mining pass with a brief
STORY_ARCHITECTURE: architect (Claude) → evidence rules → reviewer (may
                return a corrected version) → evidence rules → architecture
                gate → story architecture vN → STORY_REVIEW (human gate)
```

**Evidence rules** (`rules.ts`, `mining.ts`, `architecture.ts`; deterministic,
unit-tested). Claim keys must exist in the dossier. A named person must appear
in the evidence of the cited claims; if the dossier names them elsewhere, that
claim is linked (traceability), otherwise the candidate is removed (or, for a
side character, the character is dropped). Every figure (except years, which
need only appear in the dossier) must be in the cited evidence; a figure found
in another claim links that claim (one link, firmest verdict first, so a myth
or dispute is only pulled in when nothing firmer has the fact), a figure found
nowhere removes the candidate. A candidate using a MYTH claim must tell it as a
myth investigation (popular story → origin → who spread it → what happened →
why it survived). Candidates without a traceable source (a retrieved source with
a verified quote), without characters or an arc, duplicating another (claim-set
Jaccard, title overlap) or resembling one the editor rejected are removed —
each with its reason, kept in the pack for the editor to see.

**Historical status and confidence** are computed, never chosen by a model:
status from the weakest verdict (MYTH → myth investigation, DISPUTED →
contested, UNVERIFIED → uncertain, PROBABLE, ESTABLISHED); confidence 0–10 from
verdict strength × claim confidence, 60% mean / 40% weakest, discounted when
only one or two sources stand behind the story.

**Ranking** (`packages/core/src/story.ts`). The critic scores intrigue (0.20),
human drama (0.15), surprise (0.13), stakes (0.12), visual potential (0.12),
escalation (0.10), emotional weight (0.10) and economic significance (0.08),
0–10 each; appeal is the weighted sum. Rank score = appeal × (0.55 + 0.45 ×
confidence/10), so a sensational but weakly supported story does not
automatically beat a fascinating, well-supported one. The dashboard shows the
components, weights and the formula for every candidate.

**Story evidence vs background (architecture).** A sequence's story evidence
(`claimKeys`) is the selected units' own claims and nothing else: every key
event cites only those claims, every sequence tells at least one selected unit,
and every person, figure and date must come from the selected units' evidence
(a figure or person found in another selected unit's claim links that claim;
years count as figures here). Other claims of the approved dossier may appear
only as `contextClaims` — background with a stated purpose, their own derived
`contextSourceIds`, caveats when disputed — and cannot add a story, person,
event, figure, date or beat. The code checks this deterministically for
claims, events, figures and dates, for listed characters, and for the
dossier's key figures mentioned in the telling; whether prose smuggles in an
unnamed event is left to the reviewer and the editor. The architect sees the
units' claims as story evidence and the rest of the dossier only as a
one-line-per-claim background list.

**Links the rules add.** When a sequence uses a figure, a name or a character
that its cited claims do not cover, the rules link the single firmest claim of
the selected units that does (established before probable before disputed,
myth or unverified). A unit's character gets no link when the sequence already
cites one of their claims. (Linking every claim that names a character, as the
first version did, can pull a myth into a sequence that does not tell it, and
undo a reviewer's removal of it; this most likely failed the first live run.)
A linked claim that needs a caveat produces a finding that says what it was
linked for, so the reviewer can add the caveat or drop what needed it.

**Editorial control.** The AI's selection is a proposal (`ai_selected`); the
editor's `selected`, `status`, `priority` and notes are what the architect
gets. HIGH priority must be used (gate check); the architect must explain any
selected unit it leaves out. Candidates can only be changed in STORY_SELECTION
on the current pack. Another mining pass (from any later story status) rewinds
to STORY_MINING and enqueues the job in one transaction; approved and flagged
candidates are carried into the new pack, rejected ones are not proposed again.
Rejecting an architecture returns to STORY_SELECTION; the next version is
built with the rejection notes and the previous outline.

**Gates.** Mining: 15–30 candidates (fewer than 10 fails), evidence links,
traceable sources, named people and figures in the cited evidence, historical
status consistent with the verdicts, myth framing, no duplicates, complete
scores, story structure, variety, share of well-supported candidates, a 5–10
proposal. Architecture: central question, premise/spine, 3–12 sequences, every
sequence and key event cites claims, story evidence only from the selected
units' claims, every sequence tells a selected unit, other claims only as
labelled background (a warning if background outweighs story evidence),
sources derivable from the claims (story and background separately), HIGH
priority used, every disputed/unverified/myth claim used (story or background)
has a caveat (how the narration must present it), no invented or outside
people, figures and dates from the selected units' evidence, story rather than
a list of facts, runtime
within the project's range (±20% warns, beyond fails), sequence durations
consistent with their structure, no unresolved critical review issue. A failed
gate saves the artifact as DRAFT for inspection and fails the job without
retry; its saved progress is kept, so a retry re-evaluates without new model
calls.

**Cost control.** Each step's raw model output is saved in `jobs.checkpoint`
(`StepCheckpoint`); retries reuse completed steps. Every call goes through the
provider ledger (model, tokens, estimated cost, duration, failures); a job
stops once its recorded spend passes `STORY_MAX_COST_USD` (default $15). Typical
calls: mining 3–6 (mine, critic, selection; top-up only when needed),
architecture 2 (architect, reviewer).

## 13. Story Engine 2.0 (cinematic story layer, content opportunities)

Engine 1 finds story units; Story Engine 2.0 tells them as a story the viewer
experiences, inside the same evidence boundary. **Creative freedom applies to
presentation, never to historical truth.** The engine version is stored per
pack and architecture (`engine_version`: 1 = milestone 3, 2 = SE2); new jobs
write version 2, and engine-1 records stay readable through union contracts
(`AnyStoryScores`, `AnyStoryArchitectureContent`) — the dashboard and the API
render both.

```
STORY_MINING 2.0:  mine (human stakes, cold open labelled by information class, reveal,
                   central question, narrative mode, POV, reconstruction level)
                   → evidence rules → critic (9 story-value + 3 historical dimensions,
                   one reason each) → [top-up] → rank by STORY APPEAL
                   → proposed selection (+ central question, mode, POV) → mining gate
STORY_SELECTION:   + the editor's title / mode / central question / POV per unit,
                   and the editor's order of the selection
STORY_ARCHITECTURE 2.0: architect → rules → story editor (+ revision) → rules
                   → fact checker (+ revision) → rules → gate
                   → [content opportunities → rules] → architecture vN → STORY_REVIEW
```

**Information classes.** Every beat is DOCUMENTED (rests only on ESTABLISHED
claims), RECONSTRUCTION (a plausible scene built from documented
circumstances; cites its claims; never presented as a recorded event),
UNCERTAIN (probable, disputed, unverified or myth material, told with its
presentation) or FICTION (a declared device — the viewer's POV, a composite, an
invented line — that carries no facts). A MYTH claim may appear only in an
UNCERTAIN beat (myths are investigated). Every claim that is not ESTABLISHED
needs a presentation entry in each sequence using it: PROBABLE → HEDGE, and
the instruction must word the hedge ("records suggest", "contemporary accounts
indicate": `HEDGE_PATTERN`); DISPUTED → present as disputed; UNVERIFIED →
present as unconfirmed; MYTH → investigate as myth.

**Fiction boundary.** The cast declares everyone. Real people, groups and
roles must be grounded in the selected units' claims (an invented or outside
person is dropped and blocks the gate). Fictional devices: one viewer POV and
up to two composites before a warning. A composite needs claims showing people
like them existed, a justification, and a name nobody in the dossier has.
Fictional characters never take part in DOCUMENTED beats and never speak to,
touch or trade with real people (they may observe them); they never get a
recorded quotation, and real people never get invented lines. A
RECORDED_QUOTE must be a verified quotation of a claim the beat cites
(ellipses allowed); any words in quotation marks must be verified or a planned
invented line.

**Names, places, figures, dates.** The engine-1 rules, applied to everything a
viewer would see or hear — beats, speech, setting, visual notes, continuity,
and the framing (logline, thesis, cast descriptions): figures and years from
the selected units' evidence (a figure found in another selected unit's claim
links that claim, which then needs its presentation); no dossier person from
outside the selection; capitalised names that neither the dossier nor the
declared cast contains are flagged. A location or time of day presented as
DOCUMENTED must be in the sequence's evidence; otherwise it is a
RECONSTRUCTION.

**Continuity.** Q0 is the central question. Sequences open and resolve
questions (Q1…), carry objects and threads in and out, and mark time jumps
(flashback, parallel time). An unanswered Q0 fails the gate; unresolved or
unknown threads, things carried in that nothing carried out, unmarked jumps
back in time and missing transitions warn.

**Reconstruction budget — a warning only.** Reconstruction plus fiction above
40% of the beats, or fiction above 25%, warns; the level (none / low / medium
/ high) is shown. The editor decides.

**Dual scoring.** STORY VALUE (human stakes 0.16, conflict 0.12, mystery 0.12,
character potential 0.12, visual potential 0.12, escalation 0.10, emotional
potential 0.10, reveal potential 0.10, myth/investigation potential 0.06 —
only when the unit has myth or uncertain material; otherwise the others are
rescaled) and HISTORICAL VALUE (evidence quality = the computed historical
confidence 0.40, significance 0.25, relevance 0.20, uniqueness 0.15) are
scored and shown separately; STORY APPEAL = story value × (0.6 + 0.4 ×
historical value / 10) ranks the pack. A gripping story on weak evidence ranks
lower but is never hidden. Historical status and confidence are still
computed, never chosen by a model.

**Two reviewers.** The story editor asks whether it is a story (immersion,
human stakes, narrative drive, continuity, cinematic potential, clarity, and
the three quality-bar questions) and may revise for drama; the fact checker
then has the last word on the evidence and may revise. Each revision is kept
only if the rules find no more blocking problems in it than in the version it
revised. The story editor's verdict is recorded and never fails the gate; an
open CRITICAL fact issue does.

**Content opportunities.** Only for an architecture that passed its gate, a
third call identifies LONG_FORM, SHORT and BOTH opportunities (typically 4–8
strong shorts for a 10–15 minute film; never padded; at most 12). Each must
name existing beat ids; its claims must be claims of those beats or their
sequences (so only approved dossier claims, and only those in the
architecture); it may not add figures, years, people, names or quotations;
it copies the architecture's presentation for every claim that is not
ESTABLISHED. One that breaks a rule is removed with its reason (the job does
not fail). Shorts are ranked by SHORT-FORM POTENTIAL (hook 0.25, payoff 0.20,
standalone 0.20, visual 0.15, emotion 0.10, pace 0.10); durations are brought
within 15–180 s. All are stored PROPOSED with claim links; the editor approves
or rejects each one (on the latest architecture that passed its gate — a
failed revision's draft does not count — while it is in review or approved). `GET|POST /api/projects/:id/content-package` (`{"documentary": true,
"shorts": 6, "languages": ["en","es","de"]}`) resolves what a production
request would use — the latest approved architecture and its approved shorts
by rank — and generates nothing (`generated: false`; languages are only
recorded until localization exists).

**Editorial control.** Per unit the editor can override the title, narrative
mode, central question and POV (`editor_overrides`; the AI's values are kept;
`null` restores them) and order the selection (`selection_order`; the
architect works in that order and must explain a change in `orderNote`,
otherwise a warning). Generating the architecture accepts preferences
(narrative mode, POV, central question).

**Research boundary.** The story engine reads the approved dossier and never
writes to research tables; a static test guards the story code and the story
API, and an integration test compares the research tables before and after a
full story run. Production prompts use generic illustrations only, never facts
of a particular topic.

**Cost.** Mining makes the same 3–6 calls as engine 1 (larger outputs);
architecture makes four (architect, story editor, fact checker,
opportunities; the last only after the gate passes). `STORY_MAX_COST_USD`
still caps each job.

**Limits (heuristics, stated honestly).** Interaction and interiority are
detected by subject–verb–object patterns over the declared cast's name tokens:
prose that implies contact without such a pattern ("their hands meet over the
contract") is left to the fact checker and the editor, and interiority only
warns. Unknown names are detected by capitalisation against the dossier's
words and the cast: a capitalised common word the dossier lacks would be
flagged (a false positive that blocks until reworded) and a lower-case
invented place would not. An invented event in free prose cannot be detected
mechanically: the boundary rests on traceability (every beat and opportunity
cites claims; classes are checked) and on the reviewers and the editor.

## 14. Editorial revision loop and alternative angles

An architecture is a draft for an editor, not a verdict. Two capabilities let
the editor change how the story is told — never what the evidence says — and
both stay inside the same evidence boundary as §12–13: **the story pack's
units and their approved claims; no new research**. No research provider is
called (an integration test checks the provider ledger), and the research
tables are never written.

```
Reconsider / Revise:  POST /api/projects/:id/story/architecture/revise
                      { baseVersion, brief, aspects[], preferences?, angle? }
  → STORY_ARCHITECTURE job (input.revise)  → architect REVISES vN (task story.revise)
  → rules → story editor (+ the brief) → rules → fact checker (+ the brief) → rules
  → gate (+ revision checks) → [opportunities] → architecture vN+1 → STORY_REVIEW

Explore angles:       POST /api/projects/:id/story/angles { count: 2|3, notes?, basedOnVersion? }
  → STORY_ANGLES side job → one call (task story.angles) → angle rules
  → story_explorations vK (nothing committed; the project's status is unchanged)
  → the editor develops one: POST …/story/architecture { angle } (selection)
                         or …/story/architecture/revise { angle, … } (review / approved)
```

Both go through their own routes, which check the request (base version,
angle, pack, selection) and record it with the brief; the generic
`POST /api/projects/:id/jobs` refuses STORY_ANGLES and a revision input.

**The units a revision or an angle may use** are the latest pack's selection
(not rejected) plus units the editor *approved but did not select* — the
reserve, shown to the model as optional and marked in the prompt. A plain
new architecture still uses the selection only. Any other unit key the model
names is dropped with a note; claims outside those units are the existing
`CORE_OUTSIDE_SELECTION` / `BEAT_OUTSIDE_SELECTION` findings, and figures,
years, people, names and quotations follow the §12–13 rules.

**Revision.** The editor names what is not working on a checklist (angle,
POV, emotional centre, opening, structure, pacing, narrative strategy,
central question, human stakes) and writes a freeform brief (required, at
least a sentence). Any version of the current pack can be revised — under
review, approved, superseded, rejected, or a failed draft — from
STORY_SELECTION (START), STORY_REVIEW or STORY_APPROVED (REWIND), or after a
failed architecture run (RECOVER). The revision reuses the STORY_ARCHITECTURE
job type (`input.revise = { baseVersion, aspects }`, `input.notes` = the
brief). The architect receives the brief and checklist, the base version as
its own JSON, the base's gate findings, the story editor's verdict, the
editor's decisions and notes on it, the units and their claims. The prompt
explicitly permits substantial restructuring — reorder, merge or split,
remove, replace sequences with listed units (reserve units included), change
the narrative mode or POV where justified, strengthen the human stakes or
emotional centre, change the central question, rethink the opening — and
requires a change log: a summary, each change with its area, what and why,
and what was deliberately kept. Both reviewers then run again on the revision
and are told it is one, with the brief.

**What changed is measured, not taken on trust.** Code compares the final
revision with its base (`diffArchitectures`): units added, removed,
reordered, merged into one sequence or split apart; sequence count; opening;
central question; narrative mode; POV; logline; human stakes; cast; runtime;
beats; reconstruction level; and `substantial` (any structural change, new
opening, mode, POV or central question). Two checks are added to the gate,
both warnings: `revision_explained` (the architect gave a change log) and
`revision_brief` (an aspect the editor ticked shows no measurable change —
mapped heuristically, e.g. OPENING → the first sequence's units or opening
beat; PACING → structure, runtime or beat count). The editor sees the brief,
the architect's account and the measured changes side by side.

**Versions are never overwritten.** A revision is always a new version
(`revision_of_id` → the base; `content.provenance` = kind, base, brief,
aspects, angle, change log, diff, reserve keys). The base is never modified.
A revision that passes its gate supersedes the DRAFT / IN_REVIEW versions as
a new build does; one that fails is saved as a DRAFT, the project is FAILED,
and the base keeps its status (the error says so: "Architecture v1 is
unchanged (IN_REVIEW)"). An approved base stays APPROVED while its revision
is in review; approving the revision supersedes it (kept, with an
`ARCHITECTURE_SUPERSEDED` event). Events: `ARCHITECTURE_REVISION_REQUESTED`
(with the brief), `ARCHITECTURE_SUPERSEDED`.

**Alternative angles.** One call proposes 2–3 *materially different* treatments
of the same units (title, logline, central question, emotional centre, human
anchor, narrative mode, POV, opening with its information class, movements
over unit keys, resolution, units left out with reasons, strengths, risks).
The rules (`buildAngles`) then: keep only the pool's units (an angle telling
fewer than two is removed); label the opening honestly (second person →
RECONSTRUCTION; DOCUMENTED needs ESTABLISHED claims, otherwise UNCERTAIN);
derive the angle's claims from its units and compute its historical status
and confidence; remove an angle with a figure or year outside those claims,
a dossier person outside the units, an unknown name, or an unverified
quotation; flag a HIGH-priority unit left out. **Materially different** means
at least two core differences among narrative mode, POV, opening and human
anchor — or one, plus a different central question and structure; an angle
too close to one already kept (or to the architecture it is an alternative
to, `basedOnVersion`) is removed with the reason. At most `count` are kept,
keyed A1…; each pair's differences are recorded. Fewer than two surviving
angles fail the side job (the exploration is still saved for inspection; the
project is unaffected).

**Developing an angle.** During selection, `POST …/story/architecture
{ angle: { exploration, key } }` builds a new architecture on it (the pool
includes reserve units); in review or after approval the angle goes with a
revision. Either way the architecture records `exploration_id` / `angle_key`
and `provenance.angle`, and the exploration shows which versions developed
which angle. An exploration from an earlier pack can be read, not developed.

**Prompts and checkpoints.** `PROMPT_VERSION` is `story-2.1-2026-10-04.1`:
saved story checkpoints from earlier prompt versions are not reused. Prompts
still use generic illustrations only.

**Cost.** A revision makes the same four calls as an architecture (architect
→ revise, story editor, fact checker, opportunities); an exploration makes
one. `STORY_MAX_COST_USD` caps each job.

**Limits (heuristics, stated honestly).** "Materially different" compares
enum fields exactly and free text by word overlap (`titleSimilarity`); two
angles that differ in substance but share wording could be judged too close,
and two that differ only in labels pass — the editor compares them. The
brief-coverage check maps checklist aspects to measurable changes; an aspect
can be answered by a subtler change (tone within the same structure) that it
cannot see, which is why it only warns. A revision cannot add research: if
the brief needs facts the dossier does not have, the architect can only say
so (or leave it), and new evidence means a new research pass. After a failed
revision the project is FAILED; the way back is to retry, revise again, or go
back to the selection — there is no "return to reviewing vN" action yet.

## 15. Script Engine 1.0

`modules/script` turns the **approved** Story Engine 2.0 architecture into a
structured spoken script. It tells the architecture; it does not reinterpret
the research. Its evidence is exactly the architecture's: the claims its
sequences and beats cite (including labelled background claims), read from
the dossier the architecture was built on. It never writes to research or
story tables (a static test scans the stage, the API and the read models; the
integration tests compare those tables before and after) and calls no
research provider.

```
POST /api/projects/:id/script { notes? }            (STORY_APPROVED → SCRIPT_DRAFT, START;
                                                     or a fresh draft from SCRIPT_REVIEW / SCRIPT_APPROVED)
  → SCRIPT job:  planner → writer → rules → script editor (+ patch) → rules
                 → fact checker (+ patch) → rules → performance → gate
  → script vN (IN_REVIEW) → SCRIPT_REVIEW → the editor → gate SCRIPT → SCRIPT_APPROVED

POST /api/projects/:id/script/revise { baseVersion, sections: [3], brief }   one section (or several)
POST /api/projects/:id/script/revise { baseVersion, brief }                  the whole script
POST /api/projects/:id/script/refine { baseVersion, instructions? }          the narration refined, story unchanged
POST /api/projects/:id/script/restore { version }                            an earlier version, as a new one
PATCH /api/script-blocks/:id · PUT /api/script-sections/:id/order · PATCH /api/script-sections/:id
GET  /api/projects/:id/script[?version=N] · …/script/compare?a=&b= · …/script/voice-plan[?version=N]
```

The generic `POST /api/projects/:id/jobs` refuses a SCRIPT revision and, where
the stage is real, routes a SCRIPT job through the same service call (which
checks for an approved architecture first). Where the AI provider is a MOCK,
the script routes refuse to write (409): a script is never faked.

**The five steps** (each a structured-output call through the `AIProvider`
interface; tasks `script.plan`, `script.write` / `script.rewrite`,
`script.edit`, `script.factCheck`, `script.perform`):

1. **Planner** — the narrator (persona, tone, approach) and a plan per
   sequence: purpose, approach, what to show rather than say, the exposition
   it needs, tension, reveal, whether narration should be sparse, and a share
   of the target runtime.
2. **Writer** — the narration as blocks, each realising named beats, with its
   information class, the claim keys behind it, a speaker for quoted or
   invented lines, and visual intent. Code then derives the rest: block keys
   ("3.4"), word counts and durations, presentation instructions for
   uncertain claims (from the architecture), the fictional-device flag, and
   which blocks pose and answer the central question. Claim keys outside the
   architecture and beat ids it does not have are dropped with a note.
3. **Script editor** (craft) and 4. **fact checker** (the last word on
   facts) — each returns a verdict, issues (severity, kind, block, note) and a
   targeted patch: edits, removals and insertions by block reference. A patch
   is applied, the blocks renumbered, and the patch **kept only if the rules
   find no more blocking problems after it than before**; where blocks moved
   is tracked so every issue still points at the right block, and each issue
   records whether it was fixed. The editor's scores (narrative, audio flow,
   clarity, emotion, ending) are recorded and never block. A reviewer that
   cannot run (a permanent provider error) is reported on the gate, not fatal.
5. **Performance** — delivery only where it matters (pace SLOW / NORMAL /
   FAST, energy LOW / MEDIUM / HIGH, emotion NEUTRAL / TENSE / CURIOUS /
   SOMBER / EXCITED / REFLECTIVE), semantic pauses (MICRO / SHORT / MEDIUM /
   LONG, each with a reason: REVEAL, NUMBER, EMOTIONAL_TURN, TRANSITION,
   IMPACT, QUESTION, RHYTHM), emphasis on words that are in the block's text (others are
   dropped), and pronunciation notes (respelling, IPA when known, language,
   confidence). **Every model pronunciation is flagged for human review**;
   one an editor confirmed is never replaced by a model's.

**Information classes.** A block keeps the class of the beats it tells:
DOCUMENTED, RECONSTRUCTION, UNCERTAIN, FICTION — plus FRAMING for the
narrator's connective lines, which may carry no claim, figure or date. The
class is stored per block and shown in colour; fictional devices are flagged
and dashed.

**The rules** (`checkScript`, deterministic) run after every model step,
after every human edit and on the final version. *Blocking* findings:

| Area | Findings |
|---|---|
| Evidence | a claim the architecture does not cite; narration that realises no beat; documented / uncertain / reconstructed narration citing no claim; a figure or year in none of the block's claims (or the architecture's, which are then linked); a dossier person the architecture does not cite; a name nobody knows; documented or uncertain narration naming a real person that cites no claim about them (§15, Script Quality Rules) |
| Classes | a class that does not match the beats; DOCUMENTED resting on claims that are not ESTABLISHED; framing with facts; fiction where none was planned |
| Uncertainty | MYTH told as fact or outside uncertain narration; DISPUTED / UNVERIFIED without words saying so; PROBABLE without a hedge |
| Fiction | a fictional device in documented narration; fiction speaking to, touching or trading with a real person; fiction performing a documented or dated act (a year or calendar date in the same sentence); fiction carrying figures or dates |
| Speech | a speaker outside the cast; words given to a real person that are not a verified recorded quotation; a fictional character given a "recorded" quote; a recorded quote that is not verbatim in its claims' verified quotations; any quoted words that are not a verified quotation |
| Structure | a sequence with no narration; the central question never posed or not answered at the end; runtime more than 20% outside the target range; an open CRITICAL fact-checker issue on a block nobody has changed since |

*Warnings* (the editor decides): a beat told in another sequence; the question
posed late; runs of facts with nobody in them; exposition-heavy sections; low
human presence; the reconstruction budget (40% reconstruction + fiction, 25%
fiction); real people apparently given thoughts or feelings; written-for-the-
ear checks (long sentences or blocks, over 75 s without a pause or scene
change, repetitive openings, repeated phrases, stock AI phrases, rhetorical
questions, formulaic transitions, symbols a narrator cannot read); pause and
emphasis overuse; runtime near the edge; sections far from their planned
length; pronunciations to confirm or missing for a name; a visual detail to
show without its claims; and the Script Quality Rules below (retellings and
recaps, passenger facts, pacing, page syntax, meta-narration, introductions,
uncited assertions, where to cut). The wording, subject–verb and speech
patterns are heuristics and are documented as such: they catch the common
cases, the two reviewers and the editor the rest.

**The gate blocks approval, not review.** A script job that produces a script
always saves it IN_REVIEW and moves the project to SCRIPT_REVIEW, so the editor
can see and fix what failed. Approval at the SCRIPT gate is refused (409) while
the version has blocking findings or a REJECTED section. Approving supersedes
the earlier approved version (kept, `SCRIPT_SUPERSEDED`).

**Timing.** 150 spoken words a minute (years read as two words, "1,200" as
two, punctuation silent), divided by a pace factor (SLOW 0.88, NORMAL 1, FAST
1.12), plus pauses (MICRO 0.25 s, SHORT 0.6 s, MEDIUM 1.2 s, LONG 2 s). The
target is the project's runtime (`runtimeTarget`: the range and its
midpoint); the variance is shown, and the fit is WITHIN, NEAR (a warning) or
OFF (more than 20% outside the range: blocking). The prompts say not to pad to hit a number.

**Editing.** Only the version under review is changed, and only in
SCRIPT_REVIEW: a block's text, class, delivery (pace, energy, emotion,
pauses, emphasis) and visual intent; the order of a section's blocks; a
section's decision (approve / reject) and note. Each change re-runs the rules
at once (no model calls), keeps the generated text, and is logged with what it
was before (`SCRIPT_EDITED`, `SCRIPT_SECTION_REVIEWED`). A figure the editor
types that another claim of the architecture supports links that claim.

**Regeneration and versions.** "Regenerate section" makes a new version from
the base: only the chosen sections go to the writer (`script.rewrite`, with
the whole script for the joins, the editor's notes and brief, and the base
plan — no planner call); every other section is **copied unchanged** (text,
edits, order, decisions) with no model calls; the reviewers and the
performance pass see and may change only the rewritten sections. "Generate
revision" rewrites the whole script from a brief (planned again). "Restore"
copies an earlier version as a new one (rules re-run, no model calls). A new
version supersedes the DRAFT / IN_REVIEW ones; nothing is ever deleted or
changed after the fact. Each version records what changed and why (the
writer's change log), who asked, the brief, the architecture version, the
models that served each step, its cost (the job's ledger rows) and when;
`compare` shows two versions section by section (blocks same / removed /
added, words and durations). A revision must tell the currently approved
architecture: a script of an earlier architecture can be read and restored
only if that architecture is still the approved one, otherwise a new draft
is needed.

**Narrative refinement.** A script can be structurally right and still read
like an essay. "Refine the narration" makes a new version (origin
REFINEMENT) whose *telling* is rewritten for the ear while everything the
architecture decides stays: the story, angle, people, central question,
fictional companion, sequence order, every block's information class, beats
and claims, recorded quotations. It skips the planner (the base's plan and
narrator are kept) and calls `script.refine` with its own prompt — the voice
(one intelligent viewer, a confident, curious, restrained narrator), and the
craft: cut meta-narration that talks about the film, protect the strongest
lines word for word (returned as `keptLines`), information through story
(situation → curiosity → fact → consequence), no purple prose, trust the
viewer, rhythm, room for silence, facts with consequences, uncertainty said
naturally, the legend met first and overturned by the record, a fictional
companion as a lens, cuts only of what is weak, transitions through
consequence, sources as detective work, an earned turning point; the runtime
follows the story within the acceptable range, never padded — weak material
(retellings, recaps, passengers) is cut before anything is added, over the
maximum the ranked cuts come first, and slightly over is acceptable only when
what remains is strong (see Script Quality Rules). **This house style is built in**: a
refinement with no instructions gets all of it. The system prompt ranks what
the model follows — (1) evidence and safety, non-overridable; (2) the
refinement style, the defaults; (3) the architecture and the script's
constraints; (4) what the script editor, the fact checker and the rules said
about the base; (5) the director's instructions — and the user prompt is laid
out in that order, the director's optional instructions and section notes
last ("None. Apply the refinement style in full." when there are none).
**Director's instructions** (the optional field, `instructions`) may steer
style, emphasis, pacing and creative direction, adjusting the defaults and
the reviewers' craft notes; they never override factual integrity, the
architecture, information classes, quotation integrity or the boundaries of
fictional characters — the prompt says so, and the deterministic rules and
the gate enforce it whatever the model does (a test has the director ask for
an unhedged claim and a new number, the model comply, and the gate block
approval). The system prompt does not depend on the instructions. The
examples in it are generic, like every production prompt (a test checks for
topic terms). Then the usual chain: the
script editor — shown the base for comparison — answers a fixed 13-question
refinement checklist (`REFINEMENT_CHECKLIST`: curiosity in 30 seconds, the
companion useful, every section advancing, facts that matter, an earned
turning point, momentum, a person speaking, no needless explanation, strong
lines kept, the ending answering the question, legend versus record,
historically defensible, runtime in range — each YES / PARTLY / NO and
BETTER / SAME / WORSE than the base, with a note; recorded, never
blocking); the fact checker is told the version is a refinement (hedges,
numbers, quotations and fiction must not move); the performance pass marks
every block again; the gate decides as for any version. A section the
refinement returns empty is kept as it was (noted). Four model calls.

**Comparing versions** (`GET …/script/compare?a=&b=`): words and runtime;
blocks; each version's gate (FAIL and WARN checks), the cost of the job that
wrote it, the script editor's scores and the spoken words by information
class; sections changed; words removed and added (a longest-common-
subsequence diff over the words, per section); the evidence that moved —
claims cited and figures said that one version has and the other does not (a
refinement should show none); the newer version's change log and kept lines;
its refinement checklist; then the block diff per section. Choosing the
older version means restoring it (a new version; nothing is lost).

**Voice handoff (no audio).** The script is provider-neutral. A
`VoiceScriptAdapter` turns it into a read-only summary;
`ElevenLabsScriptAdapter` is now a legacy character estimate: the script's
text as written, one segment per run of blocks with the same pace in a
section, the neighbouring text, and a pronunciation dictionary of
**confirmed** entries only (the rest listed as pending). It writes no markup
(no `<break>`, no tags) and lists the pauses, emphasis, energy and emotion it
leaves out. The Script page shows it as "Voice estimate (legacy)", and `GET
…/script/voice-plan` still returns it. Narration itself is the Voice
Engine's (§16), which plans the real chunks, renders each model's own markup
(audio tags and no SSML for Eleven v4), and never changes the script.

**Visual handoff.** Each block carries visual intent (CINEMATIC_RECONSTRUCTION,
DOCUMENT, MAP, DATA, TIMELINE, ARCHIVAL, PORTRAIT, ENVIRONMENT,
ABSTRACT_METAPHOR, ON_SCREEN_TEXT, NONE), must-show details with the claim
keys behind them, must-avoid notes and a priority. Fiction's visuals are
marked fictional.

**Models, cost, checkpoints.** The model is the AI provider's default
(`AI_MODEL`) unless `SCRIPT_MODELS` names one per step
(`perform=…,edit=…`); per-step effort and token limits are in
`DEFAULT_SCRIPT_CONFIG` (the writer, which returns the whole script, has the
model's full 128k output budget: Tulip Mania's 15-minute draft used about
46k output tokens with thinking, and a truncated output fails the job). Every call is a `provider_calls` row with its
estimated cost; `SCRIPT_MAX_COST_USD` (default 15) stops a job (FAILED, not
retried) once its recorded spend passes it. Each step is checkpointed
(`PROMPT_VERSION` = `script-1.4-2026-10-05.1`): a retry resumes after the last
completed call. A section rewrite makes 4 calls (rewrite, editor, fact
checker, performance) over the chosen sections; a refinement 4 (refine,
editor, fact checker, performance) over the whole script; a draft or whole
revision 5.

**Uncertainty, said naturally.** The wording checks accept the ways a
narrator actually says a claim is uncertain — "it seems", "the accounts don't
agree", "the sources differ", "it's not clear", "there's no way to check",
"it comes from a single source", "we need to be careful here", "the famous
version", "you may have heard", "as it's usually told" — as well as the
formal ones; the hedge must still be in the block that tells the claim, and a
myth told plainly still fails.

**Script Quality Rules** (`craft.ts`; deterministic; any subject). The first
live refinement (Tulip Mania v1 → v2) read better, but it kept weaknesses no
rule measured: an ending that recapped earlier sections, facts along for the
ride, a fictional companion labelled clumsily, colon lists, a line about the
film itself, a runtime that grew past the maximum, and a change log that
misstated its own length. Rather than fix that film, the engine measures each
weakness for any documentary. The tests use synthetic films from five domains
(a start-up, a comet, a siege, a composer, a harbour fire), and one checks the
module names no documentary, person, place, date or claim.

| Area | Findings | What is measured |
|---|---|---|
| Said once | RETOLD_CONTENT, RECAP_SECTION, CLAIM_RETOLD | A block whose content words — the film's subject words (in 30% of blocks or more) aside — were mostly said by an earlier block (60%, or 45% over the same claims or beats; at least 4 shared words); a section spending a quarter of its time retelling earlier ones; one claim explained again in three or more sections |
| Deliberate repetition | REFRAIN_LOST; exempt from the rest | Repetition with a purpose. A refrain: a short line said again in a later section. A callback: a later passage that returns to an earlier section's material at a point that gives it meaning — the last section or the answer, a section's close, a turn, reveal or consequence, a bookend of the opening, or words that recall or reverse ("the same… that once… now") — either echoing a distinctive 3–8-word phrase or recalling the earlier idea in new words while mostly saying something new; its purpose is recorded (payoff, reversal, resolution, closure). Never a callback: uncertainty language ("historians disagree"), a recurring person, source, place or term (a phrase, or two content words of it, in three blocks or more), a repeat within one section, or blocks that otherwise retell each other or re-say a claim they share. An escalation: short sentences in a row opening the same way. Devices are kept out of the redundancy and repetition checks and never offered as cuts; a version that drops one, or says it once, is warned. A purposeful return that mostly says something new is good repetition, not a retelling; one that only says it again is not |
| Every fact earns its place | PASSENGER_FACT, SOURCE_CHATTER, NAME_LOAD | A passenger candidate is a factual block that gives the viewer nothing the story needs — no story beat (beyond orientation or transition), no key claim or central question, nobody, no cause and effect, no open question, no deliberate repetition, and nothing a later section builds on (its claim, two of its distinctive words, a name or a figure coming back later). Flagged for the writer and the editor with what it lacks, never cut automatically; a minor-looking fact a later section relies on is not disposable. Three or more authorities named once only to be cited; three or more new names in one block |
| Pacing | SECTION_OVER_BUDGET, ENDING_DRAG | Over the maximum: a section 15 s and 20% over its planned share of the maximum; an ending 1.5 times a typical section and 30% over its plan |
| For the ear | WRITTEN_SYNTAX, LIST_SENTENCE, NUMBER_DENSE, NOUN_HEAVY, MONOTONOUS_RHYTHM | Colons, semicolons, parentheses, written-register words; four or more items in one breath (a triple is rhetoric); three numbers in a sentence (the day of a date is part of it); essay nominalisations; a section of eight or more sentences of nearly one length |
| Meta-narration | META_NARRATION | The narrator talking about the film ("we're going to test", "as we'll see", "before we test it"); one framing line is allowed in the first section |
| Introductions | PERSON_UNINTRODUCED, DEVICE_UNINTRODUCED, DEVICE_RELABELLED, DEVICE_LABEL_STACKED | A real person first named without what they do; a fictional device not introduced as invented where it first appears (in the narration or an on-screen label), labelled again later, or labelled several ways at once |
| Assertion → evidence | **PERSON_WITHOUT_EVIDENCE** (blocking), PERSON_WITHOUT_EVIDENCE_SCENE, UNCITED_CLAIM_MATCH | Documented or uncertain narration naming a real person that cites no claim about them (in a reconstruction, a warning); a sentence that says most of what an uncited claim says |
| Runtime | RUNTIME_PLAN | Over the maximum: a ranked cut plan — retellings and passengers first, then meta-narration, name load, uncited assertions, page syntax, background-only blocks and blocks of sections over budget — covering one and a half times the excess; a block a later section builds on is ranked down ("compress, don't cut"); and what never to cut: the central question and its answer, the turn and the reveals, recorded quotations, each cast member's first appearance, refrains, callbacks and escalations, lines a refinement kept on purpose, the only telling of a KEY claim |

Names are runs of capitalised words ("Ada Brennan" is one name); at the start
of a sentence, a capital is a name only if the word is capitalised inside a
sentence elsewhere, the run has two words, or it "says" something ("Lindqvist
argues") and is never written in lower case.

*How the stage uses them.* The writer, a rewrite, the refinement and the script
editor carry the same STORY ECONOMY rules in their system prompts. Every
reviewer sees the findings — blocking ones first, then the story-level rules,
then the sentence-level warnings, a kind found in many places shown four times
and then listed — with the deliberate repetition to keep. The refiner sees them
for the base, with the base's cut plan when it runs long; the script editor
gets the cut plan when its version runs long (make the cuts the story can
afford, never a protected block); the fact checker starts with the evidence
rules; the performance pass is told the measured runtime and adds no pause the
story does not need when it already runs long. Models misjudge their own
length, so the writer no longer states it, and a change log that does — more
than a tenth off the measured whole-film words or runtime — is noted in the
report ("Length: …"). The job log records a digest of the rules (words,
runtime, findings by kind and where, the repetition kept, the cut plan) for
the version a run starts from, the versions it replaces and the one it makes —
"Script quality rules, v1 → v3: RETOLD_CONTENT 6 → 1, …" — so a version can be
judged against the one before it. A human edit is re-checked against the same
base and kept lines. In the gate the rules add the checks *what is said about a
person rests on a claim about them*, *said once*, *every fact earns its place*,
*the story, not the film about it*, *people and devices introduced once,
plainly* and *if it runs long: where to cut first*; a check fails only on a
blocking finding.

**Granular review: every reviewer change judged on its own.** The script
editor and the fact checker return patches of edits, removals and insertions,
each with its reason. Each change gets an identity (E1, E2… for the script
editor, F1… for the fact checker) and is tried on a copy of the script as it
stands, with the changes kept so far; the rules run, and the change is kept
only if it adds no blocking finding — compared by rule, block identity and
wording, so renumbering cannot hide a new problem — and drops no claim link.
A change that cannot apply (no such block, a block an earlier change removed,
a section the run may not change, no change at all) is skipped. One bad
change never costs the good ones; a final validation checks the kept changes
together. Every change is recorded with the version (`content.reviewChanges`:
id, reviewer, type, section, the block as seen and where it ended up, the
original and proposed text, the reason, ACCEPTED / REJECTED / SKIPPED, the
rules it resolved or broke, and why it was rejected or skipped) — "Violates
uncertainty presentation — Block 3.1: I3 is PROBABLE but the narration does
not hedge it [PROBABLE_UNHEDGED]". A reviewer's issue says whether its own
change fixed it or was rejected, and why.

*The invariants* no refinement, reviewer change or performance mark may
weaken, each guarded by blocking rules: evidence traceability, factual
defensibility, information-class integrity, claim relationships, fictional-
character and real-person boundaries, recorded-quote integrity, uncertainty
presentation, the architecture, the approved sequence, the central question —
and the runtime maximum for performance timing. The prompts say it plainly:
prefer slightly weaker prose with correct evidence over better prose that
blurs the evidence.

*Evidence beyond numbers* (blocking, `evidence.ts`): a sentence about a real
person that says what a claim about them carries — an action, a detail, by
word stem (bought / buy) — when the block does not cite that claim
(ASSERTION_UNCITED); a sentence kept from the version a run started from
(word for word, or 80% of its words) that no longer cites the claim behind it,
whose words are still in it and in no claim the block now cites
(CLAIM_LINK_LOST — also checked for every reviewer change against the script
just before it); probability wording ("probably", "most likely", "what
probably happened") for a myth, an unverified or disputed claim, a
reconstruction or a framing statement, with no PROBABLE claim behind it — a
truth status upgraded (UNCERTAINTY_UPGRADED; a question asks, it does not
assert).

*What the reviewers see.* The script editor and the fact checker see the
version the run started from, the writer's change log (its own account — the
measured figures are what count), the lines the writer removed on purpose (so
a deliberate cut is not taken for an accident), the lines a refinement kept,
and — for the fact checker — every change the script editor proposed and what
became of it: an accepted change is not to be undone unless it broke the
evidence, a rejected one not proposed again without fixing why.

**The performance budget.** Before the performance pass the stage measures the
narration with no performance timing in the sections it marks and gives the
pass its budget: "the narration runs 14:31, so your pauses and slower delivery
together may add at most 0:29". Whatever it marks is then held to the
maximum: if the full runtime passes it, the least valuable timing goes first
— rhythm, question and number pauses, then slower delivery, then transitions,
emotional turns, impact and, last, reveals — a pause reduced a step at a time
before it is removed; delivery is never sped up to make room. Each block whose
timing was reduced or removed is recorded as a performance change (P1, P2…).
Only the user lets a performance run past the maximum: the option on the
generate, revise and refine panels (`allowPerformanceOverMax`), off by
default. The runtime range is authoritative: the midpoint is a planning aid,
and a script anywhere inside the range is valid.

**Measured and judged.** The quality report keeps three things apart:
*checks* — the deterministic rules (the gate); *measurements* — computed from
the structured script, never estimated by a model: spoken words, the runtime
with and without performance timing, pauses, claims cited, words by
information class, assertions without the claim behind them, repeated
material, passenger candidates, lines about the film, reviewer changes kept /
rejected / skipped; and *judgments* — the script editor's verdict and scores,
its refinement checklist, the fact checker's verdict: opinions, recorded,
never presented as measurements and never failing the gate. The dashboard
labels them that way, and scores in the comparison are marked as model
judgments.

**Limits (stated honestly).** The rules see words, not meaning: a fictional
act phrased without one of the listed verbs, interiority without a listed
mental verb, or a hedge that is technically present but misleading will pass
them — the reviewers and the editor are the check. Pronunciations come from
the model and are never trusted until a person confirms them; confirming them
in the dashboard is not built yet (the voice plan lists them as pending).
Timing is an estimate from word counts, not a measurement of a voice; once
real narration exists, the audio timeline (§16) is authoritative. The
quality rules are heuristics over words and structure: a retelling in other
words, a passenger with a person in it, or meta-narration in a phrase they do
not list will pass them, and a deliberate echo they do not recognise can be
reported as a retelling — they point; the reviewers and the editor judge.
The fiction-act and interaction checks need the character's name next to the
verb ("Mira hands…"), so an appositive between them ("Mira, a dock worker,
hands…") passes them; assertion linking matches word stems, so a synonym
("purchased" for "bought") passes it; a recall callback needs words such as
"the same… that once… now"; a passenger is judged by its words, beats and
claims, not by what it means — the fact checker and the editor remain the
judges of meaning.

## 16. Voice Engine V1 (ElevenLabs v4)

Narration is the first temporal production layer: everything downstream is
timed against the audio it produces, not against a words-per-minute
estimate. A script is never sent to a voice as one request, nor a section as
one request: it is narrated in small chunks of natural speech, each
generated, stored, checked and reviewed on its own.

```
approved script version → sections → blocks → chunks (≈ 8–12 s of natural speech)
  → takes (generations): spoken forms → performance directions → provider markup → checks → TTS
  → stored audio + character timestamps → word timings → per-take QA → human review
  → assembly on the measured clock (+ scripted pauses) → narration timeline → VOICE gate
```

Module `modules/voice`; provider code in `packages/providers` (ElevenLabs,
S3 storage, MP3/WAV tools). Pages: the dashboard's Voice page and the Voice
profiles library (*Saved voice profiles*, below). Production uses Eleven v4
(`eleven_v4`) with the audio in a Railway bucket (DEPLOYMENT.md, *Enabling
real narration*).

### Chunks

`planChunks` cuts each section's sentences (exact character offsets; never
inside a sentence, never across a section, a change of speaker or blocks that
are not adjacent) by dynamic programming over every possible cut, so it is
deterministic and explained: each chunk records why it ends — section end,
change of speaker, change of information class (`PURPOSE`), scripted pause,
change of delivery, paragraph or sentence.

- **Size, in spoken words** (a figure counts as it is read: "1637" is two
  words). House default 20–30 words: `wordsForSeconds(8)`–`wordsForSeconds(12)`,
  about 8–12 s at the engine's 150 words a minute (`CHUNK_SECONDS.target`).
  A chunk may run from about 5 s to about 20 s (`CHUNK_SECONDS.natural`) when
  that keeps a thought whole: words under the minimum or over the maximum
  cost more the further out they are, and a fixed cost per chunk keeps a
  passage from shattering into tiny clips because the delivery shifts
  slightly. Ceiling: a chunk of several sentences never runs past 1.5 × the
  maximum, and never past about 20 s (50 spoken words) unless the maximum
  itself is larger — 45 words at the default, 50 for 30–50; a single
  sentence is never split, whatever its length. Natural boundaries come
  before duration.
- **Pauses that hold, pauses that cut.** A scripted pause whose reason is
  REVEAL, IMPACT, QUESTION or NUMBER holds the thought open (what follows
  completes it): it is not a cut, and cutting there costs as much as
  splitting a setup from its payoff. A TRANSITION, EMOTIONAL_TURN or RHYTHM
  pause, or one with no reason, is a preferred cut (long ≫ medium ≫ short).
  Each pause inside a chunk is recorded with its reason.
- **Information class.** A change of class between blocks is a cut: into or
  out of FICTION is a strong one (boundary `PURPOSE`, made even at the cost of
  short chunks); any other change of class only tips a close call.
- **Delivery.** A change in the script's delivery is a preferred cut — major
  (two steps in pace, energy or emotion, or one step in all three) far more
  than minor.
- **Kept together:** a question and its answer, a setup ("…", "—", ":") and
  its payoff, a very short sentence (usually a payoff) and the sentence
  before it, a sentence that continues the last ("And…", "But…",
  "Which…"); a cut inside a block costs more than one at its end.

A plan shows each chunk's estimated seconds (spoken words at the narration
rate and the chunk's pace, plus the pauses inside it) and flags chunks
outside 5–20 s; a take's measured duration replaces the estimate. Each chunk
keeps its spans (block, character range), canonical text, its SHA-256, and
each source block's whole-text hash, so the block → chunk(s) relation is
stored with every run.

### Spoken forms, performance, markup, checks

1. **Spoken forms** (`toSpoken`): years ("1637" → "sixteen thirty-seven"),
   decades, ranges (a season "1636/37" → "sixteen thirty-six to sixteen
   thirty-seven"), dates, ordinals, percentages, decimals, fractions ("1/3"
   → "one third", "2 1/2" → "two and a half": a slash is never sent for
   one), "c. 1610", amounts with currency signs ("ƒ5,500" → "five thousand
   five hundred guilders"), sums with a scale ("$1.5 million"), clock
   times, degrees, odds, flight, aircraft and room numbers, 911 (KI-973,
   SW-195) and numbers, in UK or US style; approved pronunciation aliases
   are spoken in place of their terms. A four-digit number is a year unless
   something shows that it is counted. Every replacement is recorded against
   the canonical range; a guess (a season, a bare fraction that could be a
   date, a sum before a word that may be verb or noun) is MEDIUM confidence
   and flagged for a listen. Values are never changed and no currency is
   converted.
2. **Performance** (`performanceMarks`): provider-neutral intents (emotion,
   delivery, intensity, pacing, vocal action — open words, not a closed
   list) translated from the script's own delivery marks and pause reasons.
   Nothing is invented and the script is never changed. Strategies:
   - **PLAIN**: no directions.
   - **RESTRAINED** (the house default): a direction only where the script's
     delivery changes — at the start of a chunk whose first block is marked,
     or where a later block's delivery differs; at most two per chunk, six
     words or more apart; low intensity, one emotion and at most one
     delivery word; a short reset to the plain register (`matter-of-fact`)
     when a marked passage is followed by plain narration in the same chunk,
     because a direction carries forward; no vocal action unless the
     director asks for one. Narration the script marks as plain gets no
     direction: v4-class models infer delivery from good writing.
   - **EXPRESSIVE**: the house style plus at most one deliberate moment per
     chunk, only where the script turns — the sentence after a REVEAL,
     IMPACT or EMOTIONAL_TURN pause (in that order; also a chunk's first
     sentence when the chunk starts after one), else the first sentence of a
     block the script marks with a delivery. The moment is one bracket of at
     most two cues from the script (the feeling, then energy, then pace:
     `[curious, quiet]`, `[quiet, deliberate]`); where the script marks the
     turn but no delivery, the manner alone (`deliberate` after a reveal or
     an impact, `quiet` after an emotional turn). It is six words or more
     from the house directions, recorded with source STRATEGY, and colours
     its block: the next block goes back to the direction the house style
     has in force there. No moment is added where it would say what the
     house style already says.
   - **DIRECTED**: a direction on every sentence, high intensity, a vocal
     action at the start of a somber or reflective block, every sentence
     break a pause — the over-directed reference, kept to hear what to
     avoid, never a default.

   **The director overlay.** A director's directions for one chunk (by
   sentence number: `2: curious`, `3: quiet, deliberate`) are laid over the
   strategy's, never instead of them: the director's wins on its sentence,
   the strategy's other directions stay, and the next sentence goes back to
   the strategy's direction in force there (or to the plain register). Every
   mark keeps its source (SCRIPT, STRATEGY, DIRECTOR) and its reason.

   **Emphasis and intensity are reported, never silently dropped.** The
   script's stressed words, and any intensity above low, cannot be given to
   a tag model without changing the words (v4 stresses with capitals or a
   delivery tag), so each is listed per sentence as not expressed and the
   words are sent as written.
3. **Markup** (`VoiceProvider.render`, pure): **tag models** (Eleven v4, v4
   turbo, v3) get one bracket of plain words before the sentence
   (`[curious]`, `[quiet, deliberate]`; a vocal action is its own bracket),
   `[pause]` for a medium pause, `[long pause]` for a long one and a line
   break for a short one — **no SSML**: `<break>` is never written for them,
   and the ElevenLabs provider refuses to send a text that contains one.
   **SSML models** (Multilingual v2, Flash v2/v2.5) get `<break time="…"/>`
   (≤ 3 s) and no tags; a model the provider does not know gets line breaks
   only. Provider settings are sent only where the model takes them
   (`sentSettings`; v4: stability and similarity, no speed or style). What
   a model cannot express is reported, not sent.
4. **Checks** (`checkTake`, before anything is sent; a FAIL means not sent):
   the spoken text is the canonical text plus recorded forms only; the sent
   text has exactly the spoken words in order; every sentence is verbatim;
   directions only before a sentence and pauses only between sentences;
   never inside a quotation; directions are a few lower-case words (no
   dialogue, numbers or names); only markup the model takes (an SSML break
   for a tag model fails); density within the strategy (the house limits on
   what is translated from the script, plus one moment for EXPRESSIVE; the
   director's own directions only warn when there is more than one in ten
   words); a warning when the strategy adds an emotion to narration the
   script marks as plain. Warnings when they apply: a heightened direction
   in force on an UNCERTAIN, RECONSTRUCTION or FICTION sentence; a forward
   slash in the text sent to a tag model (v4 reads text between slashes as
   inline IPA); what the model cannot express.

The canonical text, the spoken text and the performance text (exactly what
was sent, marked derived, with its SHA-256 in `performance_text_hash`) are
all stored with the take, with the spoken forms, marks, pauses, context,
settings (every provider setting with the chunk's pace applied, and what the
model was sent of them), seed, dictionary rules and checks.

### Takes, context, alignment, statuses

The VOICE job generates a run's pending takes (`VOICE_CONCURRENCY` at a
time, two by default; one at a time when stitching), each through
`ctx.callProvider` (ledger row linked to the take). Context: the
neighbouring chunks' last/first whole sentences of the same section within
the run's character limits (200 before and 120 after by default), sent in
their spoken form as `previous_text` / `next_text` — heard by the model,
never generated — or, when stitching is chosen and the model supports it,
the previous chunk's request id (taken within two hours, same model). The
seed is derived from the text hash and the take number: a take is
reproducible, a regeneration differs. Audio goes to the `StorageProvider`
under a new key per take (a `media_assets` row per file); duration is
measured from the file (MP3 frames, WAV samples).

`alignTake` maps the provider's character timestamps back through the
markup and the spoken forms to the canonical words ("1637" gets the time of
"sixteen thirty-seven"). It is right whether or not the provider's
alignment contains the characters of the audio tags: markup is blanked on
both sides before matching — the pieces that were sent, and any bracketed
or angle-bracketed span the spoken text does not contain — so the letters
of a tag are never matched to a word. Words it cannot find are counted,
never invented; a take without timestamps has no alignment.

`takeQa`: no audio, no timestamps (blocking: the timeline needs them),
unmatched words (blocking over 10%), a speaking rate (spoken words) outside
70–260 words a minute (blocking) or 100–200 (warning), silence over 1.2 s
before the first word, 1.5 s after the last, 2.5 s between words, spoken
forms to hear, performance-check warnings, MOCK audio.

**Statuses.** A take goes PENDING → GENERATING → **IN_REVIEW** (its audio
stored and made its chunk's current take, awaiting a human decision) →
APPROVED or REJECTED; a newer current take SUPERSEDES it; FAILED when it was
not sent (a failed check, the job's character ceiling), failed at the
provider, or could not be kept. **GENERATED** is stored audio that is not
current: an A/B variant (below). A current take stored as GENERATED before
IN_REVIEW existed reads as IN_REVIEW. Nothing is approved automatically:
approving needs the chunk's current take and no blocking finding on it
(MOCK audio aside); *approve all* approves the current takes that have no
blocking finding and leaves the rest. Restoring an earlier take makes it
current again — APPROVED if it was ever approved, else IN_REVIEW — and
supersedes the one before. Takes are never deleted or overwritten.

### Integrity

- **Approved script only.** A voice job refuses (not retried) a run whose
  script version is no longer the approved one, and such a run cannot be
  regenerated: a new run is made for the new script. With the real voice
  stage, the generic job route refuses a VOICE job ("Use POST
  /api/projects/:id/voice/runs"): narration always starts from a planned,
  priced run.
- **Paid audio is bought once.** The ledger row and the provider's request
  id are linked to the take as soon as the audio comes back. Storing it is
  retried inside the job (three attempts, 1 s × the attempt apart) on a
  transient error. A store that still fails makes the take FAILED ("Storage
  failed: …") with a blocking `STORAGE_FAILED` finding and its ledger row
  kept; storage that refuses outright (e.g. HTTP 403) stops the job before
  more audio is bought that could not be kept. Any other fault after the
  audio came back closes the take as FAILED ("Not kept after the audio came
  back (paid for; …)") and stops the job, so no retry of the job buys it
  again.
- **Interrupted takes.** A take left GENERATING by an attempt that did not
  finish (a shutdown, a crash) may have reached the provider and been
  billed, so it is never sent again on the same row: the next attempt closes
  it as FAILED ("Interrupted mid-request … see the ledger") and generates
  the chunk's next generation, with the same strategy, directions, note and
  variant, in its place. On a shutdown, untried takes stay PENDING and the
  job returns to the queue.
- **Errors.** A take the provider refuses fails alone and the run goes on.
  An HTTP status no other take would get past (401 rejected key, 402 no
  credits, 403 no access, 404 unknown voice or model) — read from the
  status, never from the wording — stops the job, leaving untried takes
  pending for a retry. Once a job has sent `VOICE_MAX_CHARACTERS`, its
  remaining takes are marked FAILED unsent. A job in which every take
  failed fails.
- **The assembly is rebuilt in a `finally`.** Whatever happened, each run's
  assembly is rebuilt from its current takes (those made before a stop are
  kept) and the run is logged.
- **`ASSEMBLY_MISMATCH`.** Live run QA compares the latest assembly's
  entries with the chunks' current usable takes: a chunk heard with another
  take, or a usable take left out (or no assembly at all), is blocking.
  Building the joined audio file records a warning of the same kind when a
  clip starts more than 50 ms from where the timeline puts it.
- Real (non-mock) narration is refused while storage is in memory.

### Assembly, timeline, gate

`assemble` puts the current takes in chunk order on their measured
durations; the silence between two takes is what the script asks for there
(a breath between sentences, a paragraph, a scripted pause, a section
change) minus the silence already at the end of one clip and the start of
the next, never below zero. Duplicate chunks (also two chunks narrating the
same words of a block), missing chunks and a take used twice are blocking.
A new assembly version is made whenever a run's current takes have
changed (checked at the end of every voice job and when a take is
restored); the version before is superseded and stays playable. An
assembly is DRAFT until every chunk of the run has a take to hear, then
IN_REVIEW; `complete` says whether it narrates the whole script, which only
the gate needs. The joined audio file
is built on first request (MP3 frames with silent frames for the pauses,
each gap rounded against the running clock so no clip drifts more than half
a frame; or WAV samples) and stored.

**The contract for later stages.** Once real narration exists, the audio
timeline — not the script's estimated runtime — is the authoritative
narrative clock: the storyboard and every later stage are timed against it.
`GET /api/projects/:id/voice/timeline?run=N` returns the latest assembly of
run N: run, script version, assembly version and status, `complete`, total
duration, its entries (chunk, take, the take's audio asset, section,
blocks, start, end, gap after) and, for each part of a script block:
section, block, chunk, take and audio asset, start and end on the assembled
clock, the words with their times, the script's performance (pace, energy,
emotion), the visual hints (intent, priority, must show, fictional) and
whether its take is approved — read when asked, so a decision made after
assembly counts. `GET …/voice/moment?run=N&at=02:43` answers "what is being
said at this exact moment?": section, block, chunk, take, the word, the
text, whether the moment falls in a pause, and that part of the timeline in
full.

Run QA (live): failed, rejected or unreviewed current takes (IN_REVIEW is
unreviewed); missing audio; a take of other text than its chunk; the run's
script no longer the approved one ("Audio generated from Script v4 —
current script is v5"); a source block changed (by its hash); blocks of the
script without narration; unresolved pronunciations; `ASSEMBLY_MISMATCH`.
The **VOICE gate** approves only the latest assembly of a full run of the
approved script with every current take approved and nothing blocking;
earlier approved narrations are kept, superseded. An audition is never the
narration.

The Voice page shows a run's QA in two kinds: what stops approving a take
(its blocking findings; takes still to review are a count) beside "Approve
all takes" — whose answer says what it did: approved, already approved,
left for a closer listen (with the chunks), and chunks with no take to
approve — and, apart under "Before this can be the final narration", the
blocking findings about the narration as a whole (blocks without
narration, an older script, pronunciations to decide, the assembly out of
date): they stop the VOICE gate, never approving a take or storyboarding an
audition; a take made with another voice is a warning, worth a listen. "Storyboard this run →" opens the Storyboard
page on the run once every current take is approved.

**The chosen run.** A project's next steps refer to one run unless another
is named (core `chosenRun`): the run its production profile was saved from
(the version's `origin`), when that run is the project's and narrates the
approved script; otherwise the newest run whose current takes are all
approved; otherwise the newest run (runs of an older script only when there
is no other). The project view carries it (`narration`: runs, the chosen
run with its takes approved and length, the newest full run); the Voice page
opens on it without `?run=N` and stars it in the run picker, which lists
every run's approved takes; the Storyboard page plans on it by default
(`?run=N` names another).

### Regeneration, A/B, experiments

Every cost-bearing request is one VOICE job (one per project at a time);
its characters are counted and priced before it is queued, and the
dashboard shows them wherever a confirmation is asked.

- **Regenerate** (`POST /api/voice/runs/:id/regenerate`): one chunk, the
  chunks selected, a section, chosen blocks, or every chunk — one new take
  per chunk, made current when it is ready; no other chunk changes and the
  assembly is rebuilt. Made with the run's own configuration (the
  default), the project's production profile as it is now, or either with a
  temporary override (*Saved voice profiles*, below); optionally a note kept
  with each take and, for exactly one chunk, a director's directions. The
  characters are counted as the stage will prepare them (spoken forms,
  aliases, markup); every chunk, or more than `VOICE_CONFIRM_CHARACTERS`,
  must be confirmed.
- **A/B** of chosen chunks: two or three variants (each its strategy and,
  for a single chunk, its directions; the request's override applies to
  every variant), one take per variant per chunk, kept
  beside the current take as GENERATED and never made current by itself;
  the editor compares and picks one with *Use this take*. Always confirmed.
- **Use a previous take**: any earlier take of the same text with audio can
  be made current again (above).
- **Experiments** (`POST /api/projects/:id/voice/experiments`): the same
  passage (never the whole script) narrated 2–8 ways in one job, each
  variant setting its own run options over the profile's (strategy,
  context, chunk size, number style, performance rules, the provider
  settings it lets be overridden) or narrating with another saved profile
  version (`profileId`, heard as saved), each its own run with its own
  assembly so it can be heard whole. Always confirmed, whatever the size; the total is held to
  `VOICE_MAX_CHARACTERS`. The Generate tab offers three: direction (A plain
  / B restrained / C expressive, and optionally D over-directed),
  continuity (no context / neighbouring text), chunk size (≈ 5–8 /
  8–12 / 12–20 s) and a comparison of 2–4 saved profiles.
- **The acceptance experiment** (`VOICE_ACCEPTANCE_EXPERIMENT`, its own
  panel on the Generate tab): the opening audition (whole blocks from the
  start until about 100 s of planned narration) narrated seven ways in one
  job behind one confirmation. Every variant spells out all three settings,
  so it does not depend on the profile; B is the house default the others
  are heard against. It narrates with the profile chosen on the Generate tab
  (the production profile unless another is chosen), so a new voice can be
  auditioned with the same seven variants and the winner saved from its
  variant card as a profile.

  | Variant | Strategy | Context | Chunk size | What it is there to hear |
  |---|---|---|---|---|
  | A plain | PLAIN | neighbouring text | 20–30 words | The voice with no direction |
  | B restrained | RESTRAINED | neighbouring text | 20–30 words | Whether the house style sounds like a documentary narrator |
  | C expressive | EXPRESSIVE | neighbouring text | 20–30 words | Whether the deliberate moments land, or over-act |
  | D over-directed | DIRECTED | neighbouring text | 20–30 words | What over-direction sounds like (the reference to avoid) |
  | E no context | RESTRAINED | none | 20–30 words | Whether neighbouring text helps continuity (B without it) |
  | F 5–8 s chunks | RESTRAINED | neighbouring text | 13–20 words | Whether smaller chunks are more natural, or choppy |
  | G 12–20 s chunks | RESTRAINED | neighbouring text | 30–50 words | Whether larger chunks stay natural, or flatten |

  Neighbouring text is 200 characters before and 120 after.

Plans are pinned to their profile version and to the project's selection
revision: the dashboard plans every variant on the version of the first
plan (or the variant's own) and generates on it with the revision it was
planned at. A profile version saved in the meantime (in another tab) cannot
change what was confirmed; a change of the project's profile choice or
overrides refuses it (409, "plan again"). A plan or a confirmation is
dropped as soon as the request it was made for changes.

### Saved voice profiles

A voice profile is everything that shapes a take beyond the script:
provider, voice, model, language, output format, performance strategy,
chunking, context, number style, the profile's own pronunciation rules,
performance rules and the provider's own settings. Profiles are a library
(`/voice-profiles` in the dashboard, global, not a project's); a project
chooses one, and may set some of its settings over it for itself.

**Families and versions.** A saved profile is a family
(`voice_profile_families`: stable id, display name, description, archived,
library default) with immutable versions (`voice_profiles`). An edit is
always a new version (the family's highest number plus one), based on the
current version or on any earlier one ("Edit from this version" is how to
go back); an edit that changes nothing is refused, and so is one made
against a version that is no longer current (`expectedCurrent`: "changed
since you opened it"; the dashboard keeps the edit, names the version saved
since, and saves over it only on purpose, "Save vN anyway"). The **current
version is the newest**; versions are not archived. Renaming or describing
a family makes no version: each version keeps the name it was made with. Provider and language are fixed per family: a voice for
another language is a duplicate (a new family with v1 from any version).
Each version records how it was made (`origin`: DEFAULTS, LIBRARY, EDIT,
DUPLICATE, or RUN with the run, project, experiment, variant and take;
LEGACY for versions from before), and the history shows what changed from
the version before it ("performance: restrained → expressive"). Names are
1–80 characters and unique among families ignoring case (a name still
carried by another family's versions is refused too). Every version is
checked: the configured provider, a voice id, an output format the engine
can measure and join (`mp3_*`, `wav_*`, `pcm_*`), provider settings the
provider accepts, and chunking, context, rules and pronunciation that parse.
Archiving a family hides it from choice lists and refuses new versions and
new selections of it; projects already using it keep it (with a notice);
the library default cannot be archived. Unarchiving restores it.

**Provider settings.** The profile schema is provider-neutral, plus one
open record, `providerSettings`, that only the provider understands. The
provider **describes** it (`VoiceProvider.settings`: per key a label, help,
kind NUMBER, BOOLEAN or CHOICE, default, range or choices, the models it is
sent to — `models`, or every model but those in `except` — whether a
project, a run or a take may override it, and `role: 'SPEED'` for the base
speaking rate), **checks and normalises** it (`normalizeSettings`: every
described key present with its default; unknown keys, wrong kinds and
out-of-range values are listed as problems, never clamped) and says **what
a model is sent** (`sentSettings`: a key is sent when `models ?
models.includes(model) : !except.includes(model)`, so a model the provider
does not know gets the keys sent to every model). ElevenLabs describes
stability (every model), similarity (every model but `eleven_v3`), style,
speaker boost and speed (Multilingual v2 and Flash; speed is the SPEED
role): Eleven v4 is sent stability and similarity only, as before. The mock
describes the same five for every model. The engine names no key: a
chunk's pace scales the SPEED-role setting where the model takes it, and
the dashboard builds its forms from the descriptors.

**Performance rules** are the house style's limits and words as a profile
sets them: directions per chunk, words between directions, the director's
words per direction before a warning, the word for each scripted feeling,
the four delivery words (also the manners of a turn), the reset word and
the pace speeds. A reset word that is also a delivery word is refused
(`performanceRulesProblems`: its directions would read as resets, exempt
from the spacing), for a version and for the rules a project's overrides,
a run's options or a take's override make with it. A new profile starts
from `DEFAULT_PERFORMANCE_RULES`.
`EARLIER_PERFORMANCE_RULES` (frozen, never edited) is what the engine
applied before saved profiles: versions in the earlier shape and runs made
before them are read with it, so tuning the default can never change what
an old run reads as. EXPRESSIVE's one moment of at most two cues is the
strategy's definition, not a rule. **Pronunciation**: a profile's own rules
(term, alias / IPA / CMU) cover the terms the project has not approved; the
project's approved list always applies and wins for a term it has decided.

**A project chooses per language version** (`voice_selections`, one row
per language version): a family, following its current version or pinned
to one, or the library default (no row, or no family); the project's
overrides; a revision. A run belongs to one language version, and so do
takes, assets and the timeline; a profile version has one language and one
voice, so a Spanish edition needs its own choice. The Voice page works on
the master language. **Resolution** (`resolveProduction`): FOLLOW gives the
family's current version, PIN the pinned one, DEFAULT the current version of
the unarchived library-default family for the configured provider and the
language (the most recently updated when several match). Problems that
stop a new run (another provider, another language, no voice id) and
notices (an archived profile, a newer version while pinned, no default yet)
are reported, not thrown. A read never writes. At plan or run time a
missing default is created from the configured defaults ("House narrator",
origin DEFAULTS: ELEVENLABS_VOICE_ID; ELEVENLABS_MODEL_ID, `eleven_v4`, with
no automatic fallback; ELEVENLABS_OUTPUT_FORMAT; the house default and the
provider's setting defaults), after any version written
without a family (by code from before this change, say after a rollback) has
been adopted into a family by the migration's rule. There is at most one
library default per provider and language: making a family the default
takes the flag from the other.

**Layers and provenance.** The effective configuration of a run is the
version, then the project's overrides (PROJECT), then the run's options
(RUN); a take may add a temporary override (TAKE). Strategy, chunking,
context and number style are replaced whole; performance rules and provider
settings are merged key by key. Provider settings may be overridden only
where the provider marks them overridable, and a take cannot change the
chunking (its chunk is the run's). Every path a layer sets is recorded with
its source, even at the profile's own value, so an override in force is
always visible. Overrides are checked when they are stored or used (a
problem is a 409); a read never throws. The PROJECT layer applies only to
versions of the **production family** — production's own version, or an
older version of that family a plan pinned before the profile was edited.
Another saved profile named for a run or a comparison variant is heard as
saved (mode EXPLICIT): an audition of a profile sounds like that profile.

**Snapshots: what was made is kept.** Every run stores what it was made
with (`voice_runs.config`: the version as `{family, version, name}`, how it
was chosen and at which selection revision, the project's overrides, the
run's options, the effective configuration, provenance, and the provider
settings as the model is sent them and those it does not take), and every
take stores its own (`voice_generations.config`: its base, any override,
the version, the effective configuration, provenance, and how it differs
from the run's). Both are written when the row is created and never after;
`voice_profiles` rows are never updated, and families only in name,
description, archived flag and default flag. A snapshot is **used
verbatim**: a take made with the run's configuration lays its override over
the stored effective configuration as it is, never re-read from the version
or re-normalised by today's descriptors. Only what the provider sends of
the settings follows its model table at the time (that follows the
vendor's API, not the profile). `voice_runs.strategy` and `settings` are
still written with the effective values, for code from before.
**Reconstruction.** Runs and takes made before saved profiles (no `config`)
are read back rebuilt and marked `reconstructed`: the run's version (voice,
model, output format, number style, provider settings), its strategy, its
chunking and context from `settings`, no profile pronunciation rules and
`EARLIER_PERFORMANCE_RULES` — exactly what the engine then did; `runOptions`
are where the run differs from its version. An old take is its run's with
its own strategy (an A/B variant), differing at most in that.

**Regeneration choices.** New takes are made with (a) the run's own
configuration (the default: its snapshot, stored or reconstructed), (b) the
**production profile** as it resolves now (its version with the project's
overrides), or either with (c) a **temporary override** of strategy,
context, number style, performance rules or overridable provider settings.
A PRODUCTION take is refused when production has a problem, when its output
format or language is not the run's (clips of one run share a format), or
when the project's selection changed since the request was made; another
voice or model is allowed, labelled, and gets a QA warning. A take's
chunking is always its run's: the chunk was cut by the run. Each take stores
its configuration and how it differs from the run's ("stability: 0.3 (run:
0.5)"), worked out once when it is made; live run QA adds the warning
`CONFIGURATION_DIFFERS` where a chunk's current take differs from its run in
voice identity (provider, voice, model, output format, provider settings,
number style, pronunciation rules). It reads only stored JSON, so the VOICE
gate (which has no providers) is unchanged, and a warning does not block.
Strategy, context and rule differences are labelled, not findings: they are
per-take performance choices (A/B, a director). An override is kept with its
take only; nothing reaches a profile unless it is saved.

**Save as a profile.** "Save this run's configuration as a voice profile"
(`POST /api/voice/runs/:id/save-profile`) saves the run's effective
configuration, or one take's (`generationId`, a temporary override that was
liked), as a new profile (`name`) or a new version of one (`familyId`, same
language). Its origin names the run, project, experiment, variant and take,
and whether the run was reconstructed; the notes default to "Saved from voice
run 3 of tulip-mania (Acceptance experiment — C expressive)". It never
becomes the library default. With `use`, the run's own language version
narrates with it from then on (FOLLOW) and **the project's overrides are
cleared**: where they applied to the run they are already in what was saved,
and a kept override (say a strategy) would make production differ from what
was heard. The cleared overrides are returned, written into the project
event and shown. Project events: `VOICE_PROFILE_CREATED` (a profile saved
from a run) and `VOICE_PROFILE_SELECTED` (every change of a selection or its
overrides). Library operations are global, write no project event, and are
logged by the API (actor, family, version).

**No global winner.** `DEFAULT_VOICE_PROFILE_CONFIG` (RESTRAINED, 20–30
words, 200/120 characters of context without stitching, UK numbers) is only
the starting point of a new profile. The acceptance result — Eleven v4, the
chosen voice, EXPRESSIVE, neighbouring context, 20–30 words, run 3 of Tulip
Mania — is Tulip's choice, made in the product ("Save this run's
configuration as a voice profile", a name, "Use for this project"). No code
default and no migration writes it, and another documentary keeps the
library default until it chooses.

### Pronunciation, cost

The pronunciation review list starts from the script's pronunciation notes
(an editor-confirmed note with IPA is approved; the rest are to check) and
adds foreign spellings, names with particles and abbreviations found in the
narration. Approved aliases are spoken by the engine; approved IPA/CMU
phonemes go to a provider pronunciation dictionary (ElevenLabs: phoneme
rules, IPA written between slashes, CMU as Arpabet), one per rule set, found
again by its name (a hash of the rules) or created once; a profile's own
phoneme rules reach the provider the same way. The whole narration is
generated only once every term is decided; auditions may run with terms
still to check (that is how they are heard).

Term detection keeps a sentence's ordinary first word out of a name: a run
of capitalised words that opens a sentence loses its first word when a
capitalised name follows ("Meet Thijs, a Haarlem craftsman." gives Thijs
and Haarlem), unless something says the word belongs to the name — a
foreign spelling ("Thijs Gaergoedt"), a particle after it ("Jan van
Goyen"), or the same word capitalised inside a sentence elsewhere in the
text. A detected entry nobody has decided or edited, which the detector no
longer finds while it finds a term the entry ends with, is **withdrawn**
("Meet Thijs", replaced by Thijs): it no longer blocks narration, the
Pronunciation tab lists it apart, and no row is rewritten or deleted; the
next plan adds the term that replaced it, to decide.

Cost: every request is a ledger row. ElevenLabs returns no dollars, so cost
is an ESTIMATE whose basis is the **characters sent** (spoken text and
markup: an upper bound), recorded as COUNTED, × ELEVENLABS_USD_PER_1K_CHARS
when it is set (one price for every model), else the documented list price
per model (v4: $0.08 per 1,000). What the provider reports about a call is
kept raw beside it, under its own name, and never priced: ElevenLabs'
`character-cost` header came back at about 0.11 of the characters sent in
the live acceptance run (run 3: 1,577 sent, 174 reported), and its unit
under v4 (characters, credits, a discount) is unverified. Views and logs
show both: "sent 1,577 characters; provider reported 174 (character-cost
header)". Ledger rows written before 2026-10-06 priced the reported figure
(REPORTED): voice views and logs re-estimate them from the characters sent
and say so (`reestimated`); the ledger itself is not rewritten. A model with
no price is UNPRICED; the mock is MOCK. A response that
arrived but could not be used (no audio, unreadable audio, invalid JSON)
keeps its usage, so a request that may have been billed is still costed. A
take's ledger row records:

- **request**: run (id and number), script id and version, section, block
  keys, chunk (id and number), take (id and generation), variant, model,
  voice id, characters sent, strategy, text hash, performance-text hash,
  the job attempt, the context sent (characters before and after, stitched
  or not), the profile (family and version) and the take's configuration
  (its base and any override);
- **response**: measured duration, MIME type, bytes, whether timestamps came
  back, the provider's request id, the pronunciation dictionary used, the
  HTTP attempts (retries included), how the characters were counted
  (COUNTED: the characters sent; REPORTED on rows before 2026-10-06) and
  the provider's reported figures (`reported`, raw);
- usage, cost basis and estimate, the provider's request id (`request-id`,
  else `x-trace-id`) and history item id (`history-item-id`) when returned.

Plans show characters and the estimate before generating. A run or a
regeneration above VOICE_CONFIRM_CHARACTERS (and the whole script) must be
confirmed, and so must every comparison, every A/B and a regeneration of
every chunk. VOICE_MAX_CHARACTERS caps one job: a plan over it is shown as
blocked, a run, comparison or regeneration over it is refused, and the
stage stops sending once a job reaches it.

### Connectivity checks and health

At startup, for providers that are not MOCK, the app checks once, in the
background, spending nothing: storage writes `healthchecks/probe-<uuid>.txt`,
checks that it is there, reads it back, compares it and deletes it
(`probeStorage`); the voice provider looks up the configured voice and the
model list (`VoiceProvider.check()`; for ElevenLabs `GET
/v1/voices/{voice_id}` and `GET /v1/models`, one attempt each). Each check has 15 s. The result is
logged once ("connectivity check passed", or a warning that a provider is
not reachable as configured), never with a secret, and cached. Startup is
never blocked and never fails on it.

`/api/health`, asked with the dashboard password (KI-920), reports
`storage` and `voice` (`ok`, `error` or `mock`) with
`storageDetail` and `voiceDetail` (what was written, read back and deleted
and how long it took; whether the voice was found and the model listed — or
the step that failed and why). A check still running reads as `error`
("Startup check still running"). Voice is `ok` when the configured voice is
found and the model is not missing from the account's list. The HTTP status
stays tied to the database.
- The account is read before a narration starts (KI-913, SW-165, SW-168,
  `accountLook` in `modules/voice/src/service.ts`): one lookup, `licence({
  quick: true })`, when a narration is planned. It blocks on a plan that
  is not commercial (`FREE_PLAN_BLOCK`) and where a firm count of credits
  is under `LEAST_CREDITS_PER_CHARACTER` (0.2) a character; short of
  `creditsPerCharacter(model)` with `CREDIT_MARGIN` (1.25) it only warns,
  in the estimate's `costNote`. `VoiceLicence` carries `creditsLeft`,
  `creditsUnsure` and `creditsResetAt`
  (`packages/providers/src/voice.ts`): a count is firm only when the
  provider's answer has `can_extend_character_limit: false`; with the
  field missing it is `creditsUnsure` and only warns, and with it true no
  number is given (`creditsOf` in
  `packages/providers/src/elevenlabs/elevenlabs.ts`). The Autopilot plans
  a blocked narration again every `VOICE_ACCOUNT_AGAIN_MS` (10 minutes;
  `lookAtAccountLater`, in memory only), with one card per cause
  (`voice-blocked:account-plan`, `voice-blocked:account-credits`).
- The licence lookup has two speeds (KI-867, KI-913,
  `packages/providers/src/elevenlabs/elevenlabs.ts`): `quick` is one
  attempt of 4 s (`LICENCE_TIMEOUT_MS`), for a page that waits; without it
  the lookup has 10 s and one retry, for the job's own guard
  (`requireCommercialLicence`, `modules/voice/src/stage.ts`) and the sound
  library (`commercialPlan`, `modules/animation/src/sfx/library.ts`).
- Retry asks again for refused takes (KI-914, `reopenRefused` in
  `modules/voice/src/stage.ts`): a take refused before any audio was made
  (`refusedUnmade`; statuses 401, 402, 403, 404, `FATAL_STATUS`) that no
  later take of its chunk and variant has replaced is opened again, for a
  run, for each variant of a comparison and for chosen chunks. Never
  beside an older take of the same chunk and variant that is still pending
  or generating; and a run's own Retry skips the variants of an A/B, which
  the job that asked for them retries. A take is marked `ACCOUNT_REFUSAL`
  or `PROVIDER_REFUSAL`; a run out of credit stops with `creditStop`.
- Out of credit is one status (KI-915, `saysOutOfCredits` in
  `packages/providers/src/elevenlabs/credits.ts`), for narration, sound
  effects and music (`elevenlabs.ts`, `sound-effects.ts`, `music.ts`): a
  402 always is; a 5xx, a 404 and a 422 never are, whatever their words;
  another refusal is by its words and is then carried as status 402, so a
  429 that speaks of a quota is not tried again.
- Dead air and pace (KI-915, SW-167, `modules/voice/src/qa.ts`,
  `runs.ts`): silence over `DEAD_AIR_LIMITS` (2,500 ms before the first
  timed word, 3,000 ms after the last, 5,000 ms between two) is blocking
  (`EXCESSIVE_SILENCE`), so the take is not approved until it is made
  again: at L0 the owner's tap on "Regenerate" or "Regenerate with…" on
  the take's card of the story's Voice page (`ChunkCard` in
  `apps/web/src/components/voice.tsx`), above L0 the Autopilot's
  regeneration (`REGENERABLE` in `modules/judge/src/verdict.ts`). A word
  with no timestamp in the stretch, and a tag the text opens with
  (`leadingTags`), each take `UNTIMED_WORD_MS` off it. A take whose pace
  differs from its run's by `PACE_LIMITS.differsBy` (0.35) is a warning
  only.

- Where a sentence ends (KI-916, KI-940, SW-169,
  `packages/core/src/sentence-end.ts`): `sentenceEndMarks`,
  `SENTENCE_ABBREVIATIONS`, `CAN_END` and `OPENS_A_SENTENCE` are the one
  rule, read by the captions
  (`packages/render/src/compositions/captions.ts`), the stage's spec
  (`stage/spec.ts`), the sound flair (`sfx/flair.ts`), the voice text
  (`modules/voice/src/text.ts`) and the Voice page
  (`apps/web/src/voice-plan.ts`). How the cues are cut is part of
  `CAPTION_BURN_VERSION` (`caption-burn.2`,
  `packages/render/src/caption-burn.ts`), so a picture burned under older
  breaks is not reused. `NOT_THE_ABBREVIATION`, `BARE_INITIAL` and
  `ONLY_BEFORE_A_NUMBER` tell a written form from the abbreviation its
  letters spell ("ms." in lower case, the name "Ed."), the word "I" from
  an initial before another initial, and "no", "nos" and "fig" as
  abbreviations before a number only.

### Acceptance logging

Every VOICE job writes structured lines on its job logger, read back from
the database once its takes are committed, so an acceptance run can be
checked from the production logs alone and every figure is what is stored,
never what was meant:

- **`voice chunk`**, one per chunk of each run: run id and number, chunk
  number and id, section, block keys, boundary, spoken words, estimated
  seconds, characters sent, and the chunk's current take (else its newest):
  id, generation, status, current or not, variant, strategy, what it was
  made with (`configuration`: base, override, the profile version as
  "Tulip narrator v2", its source — run configuration, production profile
  or temporary override — and how it differs from the run), the exact
  performance text, measured duration, alignment (source, number of the
  provider's character timestamps, timed words, unmatched words), cost
  (ledger row id, status, basis, estimated and reported USD, characters
  sent, the provider's reported figures, whether it was re-estimated,
  REPORTED or COUNTED, HTTP attempts), the provider's request id, error.
- **`voice run summary`**, one per run: run id and number, kind,
  experiment and variant, script id and version, strategy, chunking,
  context, profile (family id and name now, version id, version, the
  version's own name), `configuration` (reconstructed or not, how the
  version was chosen and at which selection revision, the project's
  overrides, the run's options, provenance, and both in words: "performance
  expressive, stability 0.4"), `effective` (provider settings, what the
  model is sent of them and what it does not take, number style,
  performance rules, pronunciation rules), provider, model, voice id,
  language, output format; chunk count; takes by status; regenerations;
  this job's takes, characters and estimated USD; the characters sent by
  every ledgered request of the run, the provider's reported figures summed
  per name (`providerReported`: name, total, requests), `costText` ("sent
  1,577 characters; provider reported 174 (character-cost header)"),
  estimated and reported USD, whether any row was re-estimated, cost
  bases; the measured durations of the
  current takes (total, shortest, longest, mean, median) and how many have
  timestamps; the latest assembly (id, version, status, total duration,
  complete); QA findings by kind (blocking, warning); pronunciation terms
  unresolved and used; why the run stopped, if it did.
- **`voice regeneration summary`**, for a regeneration: per chunk
  regenerated, the previous current take (id, generation, duration) and
  the new takes (as in `voice chunk`, with their configuration, ledger row
  and alignment); the new takes by what they were made with
  (`configurations`: run, production, overridden) and the profile versions
  they used; the assembly before and after (id, version, total duration); the number
  of chunks regenerated, the other chunks, how many of those kept their
  current take, and `othersIntact` (true when they all did).
- **`voice experiment comparison`**, for an experiment: its name, the
  number of variants, and one row per variant (label, run, profile version,
  strategy, context, chunking, any other override, chunks, total measured
  duration, mean chunk duration, characters, estimated USD), also as text
  rows to read straight from the log ("C expressive | House narrator v1 |
  EXPRESSIVE | context previous 200 / next 120 chars | 20–30 words | …").

A failure to read the log back never fails a job whose takes are kept. The
job's result carries the same run lines.

### API

```
GET   /api/projects/:id/voice[?run=N]                 the Voice page's view
POST  /api/projects/:id/voice/plan                     plan (nothing is generated)
POST  /api/projects/:id/voice/runs · …/experiments     generate (202, one VOICE job)
GET   /api/projects/:id/voice/timeline?run=N · …/voice/moment?run=N&at=mm:ss
POST  /api/voice/runs/:id/regenerate · …/approve-all   (regenerate: configuration RUN | PRODUCTION, override)
POST  /api/voice/generations/:id/decision              APPROVE | REJECT | RESTORE
PATCH /api/voice/pronunciations/:id
GET   /api/voice/voices · /api/voice/audio/:id · /api/voice/assemblies/:id/audio (byte ranges)

GET   /api/voice/profiles[?archived=true]              the library, with the provider's settings and defaults
POST  /api/voice/profiles                              a new profile, v1 (201)
GET   /api/voice/profiles/:id                          a profile and every version
PATCH /api/voice/profiles/:id                          rename, describe, archive, unarchive, make library default
POST  /api/voice/profiles/:id/versions                 an edit: a new version (201)
POST  /api/voice/profiles/:id/duplicate                a new profile from any version (201)
POST  /api/voice/runs/:id/save-profile                 a run's or a take's configuration as a profile (201; with `use`, the cleared overrides)
GET   /api/projects/:id/voice/selection[?language=]    what a language version narrates with now
PUT   /api/projects/:id/voice/selection                choose, follow or pin, and the project's overrides
```

Invalid input is a 400; an unknown project, profile, version, run, take or
language a 404; a profile rule (name taken, archived, another provider, an
unknown or not overridable provider setting, an unmeasurable output format,
nothing changed, a pinned version that is not the chosen profile's) or a
stale revision (`expectedCurrent`, the selection's `revision`, a plan's
`selectionRevision`) a 409. The earlier `POST
/api/projects/:id/voice/profiles` is gone (404): profiles are a library with
versions, not a project's list.

### Limits (stated)

- No transcoding: MP3, WAV or raw PCM output only; clips of one run share a
  format. Encoder delay leaves a few tens of milliseconds between joined MP3
  clips.
- Directions are translated from the script's delivery marks and pause
  reasons; there is no model pass that proposes directions yet. A version
  without delivery marks or pause reasons narrates the same under PLAIN,
  RESTRAINED and EXPRESSIVE.
- The term list detects foreign spellings and particles, not every name an
  English voice may stress wrongly; the script's notes cover the rest.
- Request ids for stitching are only kept two hours by ElevenLabs; older
  takes fall back to text context.
- The live acceptance experiment (2026-10-06, seven runs, 78 takes) showed
  that v4's alignment includes the characters of the audio tags (the
  alignment works either way) and that the `character-cost` and
  `request-id` headers come back. Not yet verified: what `character-cost`
  counts (above), whether tags are billed (the characters sent include
  them), whether dictionary phonemes should be written between slashes (no
  dictionary was used), and emphasis (reported as not expressed until it is
  tested).
- The audio route reads the whole object before answering a byte range;
  two first plays of the same assembly at the same moment can store its
  joined file twice (one is kept in use).
- The unit of ElevenLabs' `character-cost` under v4 is unverified: it is
  recorded raw and never priced, and the estimate (from the characters
  sent) is an upper bound. The project-wide ledger total keeps the earlier,
  understated estimates of the seven acceptance runs; voice views and logs
  re-estimate them, and the ledger is not rewritten.
- A sentence-opening first name with no other evidence is dropped from the
  term ("Wouter Bartholomeusz sold…" alone gives Bartholomeusz).
- Profiles are created and chosen for the configured voice provider only.
  Profiles of another provider are kept and listed (not offered for choice)
  and are usable again when that provider is configured.
- A regeneration with the run's configuration re-uses its stored settings
  verbatim; what the provider sends of them follows its model table at the
  time (the vendor's API), not the profile.
- Code from before saved profiles, if rolled back to, reads versions in the
  new shape with the house voice settings; versions it writes have no family
  and are adopted when new code next plans.
- Voice names are not looked up on reads (`voiceName` is null; the dashboard
  maps names from `/api/voice/voices`).
- Cut for V1: archiving single versions (a revert is an edit from an older
  version), external provider pronunciation dictionaries (a profile's
  dictionary is its own rules), switching the project's approved list off
  per profile, per-profile moment counts (EXPRESSIVE's one moment of two
  cues is the strategy's), and the earlier per-project profile route.

## 17. Documentary Writing Engine 2

The script engine's writing becomes an editorial system. Research decides
what happened; the story architecture decides what matters; the corpus
teaches what excellent narration sounds like; the Human Narration Pass turns
information into natural prose; evidence QA protects the truth; the visual
layer shows what the narrator does not need to describe; the Voice Engine
turns the finished writing into performance.

```
RESEARCH → EVIDENCE / CLAIMS → STORY STRUCTURE → DRAFT NARRATION (writer / refiner)
  → DOCUMENTARY STYLE CORPUS (targeted retrieval) → HUMAN NARRATION PASS (narrate)
  → EDITORIAL QA (script editor → fact checker → rules) → DELIVERY MARKS (performance)
  → script vN → VOICE ENGINE (unchanged)
```

Four questions are kept apart: what is historically true (the research and
its verdicts — never the writing), what is useful to say (information
density, the rules' passenger and retelling checks), what sounds natural
aloud (the pass, the rhythm diagnostics) and what the audience can simply see
(the visual layer; narration describing the picture is a signal).

Library `modules/writing` (`@docengine/writing`: no model calls, no stage);
the stage step lives in `modules/script` (`narration.ts`, `editorial.ts`).

### The corpus

`modules/writing/corpus/`: `README.md`, `STYLE_BIBLE.md`, `RUBRIC.md`,
`examples/{positive,negative,borderline,house_style}/<category>.json`,
`annotations/PATTERNS.md`, `evaluations/`, `manifest.json`, `index.ts`.

- An example is a `WritingCorpusExample` (`packages/core/src/contracts/writing.ts`):
  id + version, text, category (hook, explanation, transition, character,
  economics, numbers, uncertainty, scene, dialogue_adjacent, payoff, ending,
  context, other), quality (excellent, good, borderline, bad), traits (a
  shared vocabulary that includes the AI-pattern ids), strengths, weaknesses,
  spoken rhythm, narrative function, why it works / fails, the house rewrite
  of a bad or borderline example, source (house, public domain, licensed,
  user-provided, generated comparison), copyright-safe, approved for
  retrieval. The schema refuses a retrievable example that is not
  copyright-safe, a model to follow without why it works, a bad one without
  why it fails.
- The seed corpus is original house writing across many subjects and eras —
  no transcripts of other documentaries, no subject of a project in
  production (a test keeps the files free of the regression case's terms).
- Files are JSON imported by `corpus/index.ts` (generated): the production
  image ships only the esbuild bundle, so the corpus is bundled, not read
  from disk. `STYLE_BIBLE.md`, `RUBRIC.md` and `PATTERNS.md` are generated
  from `bible.ts`, `rubric.ts` and `docs.ts` (`pnpm --filter
  @docengine/writing corpus:docs`); a test fails when a document and its
  source differ.
- Version: the manifest's semver plus a hash of the exact wording
  (`1.0.0+3f2a…`), plus `+h…` when approved house examples joined. A
  narration record keeps the version and every example id@version a prompt
  was given.

### Retrieval

`retrieve(examples, needs)` is deterministic and targeted. Needs come from
the blocks in front of the writer: the opening (hook, tension, restraint),
section openings (transition), the ending (payoff), a sum of money (money,
numbers, spoken clarity), a person met for the first time (character,
context, rhythm), uncertain history (uncertainty), and every pattern the
diagnostics flag (bad examples of that pattern, with the house rewrite;
borderline examples when the pattern is a judgment call). Limits: 8 models
to follow (2 per category), 5 habits to avoid, 3 judgment calls. Examples
reach the user message only — never a system prompt — under a heading that
says they carry no facts; the evidence rules reject any name or figure that
leaks from one.

### Diagnostics (warnings, telemetry)

- **AI-pattern fingerprint** (`fingerprints.ts`): 18 patterns. HARD ones are
  wrong wherever they appear (stock phrases, fake dramatic beats, hype
  adverbs, "Imagine…", trailer and generic mystery language, explained
  emotion, teasing block endings, narration describing the picture); DENSITY
  ones are fine once and warn only past a threshold for the whole script
  ("not X, but Y", a question answered by a fragment, runs of fragments,
  em-dashes, stacked figures of speech, rhetorical questions, repeated
  endings, same-length sentence runs, "The truth is…"). A 0–100 score weighs
  HARD three times DENSITY. A heuristic indicator, not a detector of authors.
- **Spoken rhythm** (`rhythm.ts`): sentence lengths and their spread,
  fragment share and runs, long sentences, clauses and punctuation per
  sentence, repeated openings, same-length runs, endings that repeat,
  tongue-twisters.
- **Read-aloud rubric** (`rubric.ts`): Humanity, Clarity, Spoken Rhythm,
  Historical Context, Narrative Restraint, Information Density, Narrative
  Progression, Visual/Narration Separation, AI-Fingerprint Risk,
  Pronunciation Friendliness — each 0–10 by code, with its reasons. Never a
  gate; the script editor's scores stay judgments.
- In the rules: `AI_PATTERN`, `VISUAL_IN_NARRATION`, `MONEY_WITHOUT_CONTEXT`
  (warnings, group "Sounds written by a person" / "Sums of money carry the
  context the evidence gives"); `DIRECTION_IN_NARRATION` is **blocking**: a
  bracket, tag, production label or claim key in the narration would be
  spoken, or taken by the voice as a performance tag.

### The Human Narration Pass

A checkpointed step `narrate` (task `script.narrate`) between the writer and
the script editor, in every mode by default (`SCRIPT_NARRATION_MODES`), and
a mode of its own, `NARRATION` (`POST /api/projects/:id/script/narrate`):
from a base version, no planner, no writer — the pass, then the script
editor (with the narration checklist), the fact checker, the performance
pass, the gate, a new version. The base is never changed.

- **What it sees**: the house style bible (system prompt, generic); per
  block, what the diagnostics found (only those blocks may change — every
  other block is *settled*); the lines to keep and the deliberate
  repetition; the money context the evidence supports; the names as the
  evidence spells them; the retrieved examples; the script, architecture and
  evidence; the director's instructions last.
- **What it returns**: edits to block texts only — with the reason, the
  fixes, the money context ids it used and the picture description it moved
  out (`visualNote`). Code keeps every block's claims, beats, class, speaker,
  visual direction and delivery; cited money context adds the claims it
  rests on; moved description is written into the block's visual note.
- **How each edit is judged** (`reviewPatch` with a guard, reviewer
  `NARRATION`, changes `N1…`): tried on a copy and kept only if it adds no
  blocking finding (the evidence invariants) and breaks none of the pass's
  own: every figure kept (digits and number words), new figures and money
  comparisons only from the cited money context, names spelled as before,
  every hedge kept, lines to keep and refrains kept, no new machine habit,
  no speaker's line touched, a polish not a rewrite (a block grows by a
  third at most, more only with money context). An edit to a settled block
  is skipped.
- **Idempotent**: a fixed block has no need left, so a second pass has
  nothing to do; a density judgment call (a deliberate contrast, a kept
  line) is not raised again on a block an earlier pass handled. Tested with
  a narrator that tries to edit every block: nothing changes.
- The script editor sees the pass's changes ("do not undo an accepted
  change"); the fact checker keeps the last word on facts; the performance
  pass marks the final text.

### Historical money context

`moneyContexts(evidence, claimSet)` reads the sums the cited claims state
(statements and verified quotations, and the dossier's price evidence) and
sets a price beside, in order of preference, a contemporary wage, an income,
a household expense, an asset — in the same currency, from the same era
(within 25 years when both are dated), never a total beside a wage. A wage
or income with a period gives a ratio a narrator can say ("about four
years' pay for a skilled craftsman"); anything else is given in the
evidence's own words. A modern estimate only when the evidence itself gives
one for that sum — always approximate, LOW confidence. Each context
(`HistoricalMoneyContext`) records the claims it rests on, takes the weaker
verdict (which decides its wording) and its confidence, and says its
method. No exchange rates, no conversions, no assumed working year: where
the evidence has nothing, the honest line is "The surviving records don't
give us a reliable equivalent." Sums said without the context the evidence
offers are a `MONEY_WITHOUT_CONTEXT` warning; sums with none are recorded as
gaps.

### Names

`nameLayer` gives every name four layers: the historical name (the
evidence's or the cast's spelling — never westernised), the display name
(what the narration writes; also subtitles, citations and on-screen text),
the spoken form (a respelling from a pronunciation note — never invented
here) and the note itself. A name is a pronunciation candidate when its
spelling is one English readers stumble over (or it has a particle) and no
confident note says how to say it; the voice engine's approved lexicon
stays the authority. A cast member's own lines count as uses of their name.
The narration pass may not respell a name.

### Semantic layers and delivery marks

A block keeps NARRATION (its text — the only thing spoken), VISUAL_DIRECTION
(`visual`), DELIVERY_DIRECTION (`delivery`), EVIDENCE (claims and their
presentation) and EDITORIAL_NOTE (the change ledger's reasons) apart; the
Editorial tab shows them side by side. Delivery marks — [curious], [quiet],
[measured], [urgent], [reflective] — are read from the delivery the
performance pass sets, sparingly; a writing problem is never fixed with a
direction.

### Lineage and the change report

A narration pass edits and never renumbers, so the version records its exact
lineage (each base block → its block in the new version, through the script
editor's and fact checker's renumbering). `changeReport(base, revised)`
(`modules/writing/src/report.ts`) pairs blocks by that lineage (or, between
any other two versions, by evidence and wording) and gives, block by block,
ORIGINAL → REVISED → WHY: the reviewers' reasons, evidence preserved,
uncertainty preserved, money context added, AI patterns removed or added,
visual duplication removed, pronunciation candidates — and the totals (blocks
changed and unchanged, sentences removed and rewritten, AI-pattern warnings
before and after). Claim coverage between the versions is flagged, never
silently lost. Served at `GET /api/projects/:id/script/versions/:v/editorial`
and in the comparison; the job's final log carries the totals and
representative examples.

### House-style evolution

`writing_examples` (migration `20261005130000_writing_engine_2`): an approved
script proposes candidates (signal-free narrator lines at the places where
the house style matters, one per wording) —
`POST …/script/versions/:v/house-candidates`; a person approves each with
why it works (it teaches the writer), rejects it, or later retires it —
`POST /api/writing/examples/:id/decision`. Only approved examples are
retrieved. A generated script never feeds the corpus on its own. The House
style page (`/writing`) shows the style bible, the rubric, the pattern
glossary, every example and the candidates.

### Boundaries

The Voice Engine is unchanged: it reads the same script shapes (every new
field is optional), speaks only `block.text`, and its tests are untouched.
No model call is made by the writing module; no live voice is generated.

## 18. Storyboard Engine V1

The storyboard decides what is on screen, when, why and how it should be
produced. It turns approved narration into a visual blueprint of beats and
shots and generates nothing: no image, video, voice, render or edit, and no
call to a visual vendor. Its only paid calls are its own planning calls
through the AI provider, under a per-job ceiling.

```
approved script → approved narration (one pinned voice assembly) → word timings on the measured clock
  → narration spine (words, sentences, silences, cut points by id)
  → visual beats (model: ranges of cut points, approaches A/B/C, continuity subjects) → validated by code
  → shots per section (model: structured spec, treatment, claims, subjects) → normalized, timed, classed, routed, costed by code
  → one repair round for beats that still block → QA → an immutable version IN_REVIEW → a person decides
```

Module `modules/storyboard` (`@docengine/storyboard`): a pure core (spine,
timing, inheritance, rules, rhythm, routing, cost, approaches, edits, hashes,
staleness) and its I/O (inputs, prompts, stage, store, editing, decisions,
gate, profiles, views, summary log). Price cards live in
`packages/providers/src/visual/` (§10, *Visual forecasts*). Pages: the
Storyboard page and the Visual profiles library.

### Principles

- **Audio first.** Timing comes only from one pinned voice assembly: the
  takes' word timings on the assembled clock. There is no words-per-minute
  path. Blocks without audio are out of scope (counted, never estimated).
- **Treatment before provider.** A shot's primary field is its treatment
  (20, provider-neutral: CINEMATIC_RECONSTRUCTION … MOTION_GRAPHIC). The
  production method follows from it; a provider and model are only a
  recommendation from the catalog. The shot spec is structured fields, never
  a prompt: prompts are written per provider in the generation milestone.
- **Deterministic first.** The model proposes beats, concepts, treatments and
  shot content using cut-point ids and keys from its brief. Code computes
  every time, class, evidence link, cost, rhythm figure and blocking check,
  and records what it changed.
- **Read-only upstream.** Research, story, script and voice rows are read,
  never written (a boundary test). Inputs are read strictly: a stored JSON
  that does not parse fails loudly.
- **Nothing is approved automatically.** Versions are immutable, decisions
  are append-only rows, staleness is derived on read.

### Inputs and pins

A storyboard is planned from one voice run of the approved script in the
master language. The request names the run (and optionally an assembly);
everything is pinned on the version: script, architecture, language version,
run, assembly and its version, the narration fingerprint (sha256 of each
clip's chunk, take, start, end and gap — equal whenever the clips are, even
across a RESTORE), the take list, the visual profile version with the
project's overrides and their provenance, the price snapshot and the story
candidates' period and place (era context, never claims). The evidence is
loaded fresh, never from the cached script scope.

- A **preview** (STORYBOARD_PREVIEW, a side job) runs in VOICE_REVIEW or
  VOICE_COMPLETE on any run, by default the run's latest assembly; it never
  moves the project and is always scope PARTIAL.
- The **phase job** (VISUAL_PLAN) runs from VOICE_COMPLETE on the assembly
  the newest approving VOICE decision names, and nothing else. Its version is
  FULL when that assembly is complete and narrates every block.
- Refused at the request (409): a run not in the master language, a run of a
  script other than the approved one, another assembly than the VOICE gate's
  for the phase job, a profile choice changed since the page was read
  (`selectionRevision`), another storyboard job queued or running.
- **Narration approval**, snapshotted and recomputed live: GATE_APPROVED
  (the assembly the VOICE gate approved), TAKES_APPROVED (every pinned take
  approved) or UNREVIEWED ("provisional timing").

### The spine, cut points and timing

`buildSpine` reads the takes each assembly entry names (never a chunk's
current take), maps every timed word to its block by character offset, and
lists silences over 120 ms. Cut points have canonical ids — `"<block>:<word>"`
(before that word), `"<block>:end"`, `⟨start⟩`, `⟨end⟩` — and a kind: SCOPE_EDGE,
BLOCK, SECTION, SENTENCE, CLAUSE (a comma, semicolon, colon or dash with at
least three words after it) or PAUSE (400 ms or more). Both sides of a cut
point are timed words or a clip edge; a take without word timings offers only
its clip edges (UNALIGNED_TAKE). The spine is cross-checked against the
assembly's stored timeline; a mismatch refuses the job.

The model names ranges of cut points. Code turns them into time: the cut
between two shots falls in the middle of their shared silence, so **the
shots tile the clock by construction** (0 to the assembly's length, no gap,
no overlap), and every narrated word is in exactly one shot (and one beat).
Many shots on one block and one shot across blocks are both just ranges. A
lead-in or tail-out is requested by naming a cut point (at most one sentence
or 2 s, leaving the neighbour its minimum); a silence-only shot names the
silence it fills; a person's nudge of a cut is at most ±2 s. Each shot
records its relation (TIMED_TO_NARRATION, LEAD_IN, TAIL_OUT or BRIDGE) with
the numbers, its anchors, and the takes heard under it. Re-timing onto
another assembly of the same run recomputes the times from the same anchors.

### Classes, evidence and fiction

Two classes are kept apart: the narrative class of the words (the blocks'
classes and their beats' basis) and the shot's class (what the picture
asserts). **Code derives the shot's class**; a model's proposal is kept only
when it is less assertive. A generated picture that shows a person or
depicts a claim is depicted as a reconstruction whatever its treatment; a detail, object
or must-show resting on a claim that is not ESTABLISHED weighs like a
depicted claim. The treatment × class matrix (`TREATMENT_CLASS_RULES`, data in
core) refuses or conditions each cell. Blocking rules, all on structured
data:

- no generated records: archival, document, news and screen treatments need
  a sourcing method (GENERATED_RECORD);
- uncertain material is never shown as plain footage: a reconstruction of a
  claim worded as probable, disputed, unconfirmed or a myth needs a visible
  device that fits its presentation, and the device must be realized in the
  spec (DEVICE_UNREALIZED); NARRATOR_LED never covers a picture that depicts
  the uncertain claim (UNCERTAIN_AS_FACT);
- fiction: a fictional cast member never appears over documented narration
  (FICTION_IN_DOCUMENTED), only observes or stands near a real person
  (FICTION_REAL_INTERACTION), never carries facts (FICTION_WITH_FACTS);
  characters are cast members or anonymous figures (INVENTED_CHARACTER); a
  promised fiction label is present (FICTION_LABEL_MISSING);
- no generated likeness of a real person (REAL_LIKENESS): a documented,
  sourced likeness, a silhouette or a non-identifying framing;
- evidence: every factual visual's depicted claims are traceable to a source
  (EVIDENCE_MISSING); claims, figures, dates and places in data, overlays and
  details are found in their own claims (CLAIM_INVALID,
  OVERLAY_UNSUPPORTED); an invented detail in a documented shot blocks
  (INVENTED_DETAIL_DOCUMENTED).

Continuity subjects (characters, environments, places, buildings, objects,
documents, maps) are proposed by the beats call and checked by code; a
recurring subject or a fictional character requires a reference asset
("Requires ⟨name⟩ continuity asset"), which the generation milestone makes.

### QA

`checkStoryboard` runs at every save and, live, in every view, decision and
gate. Blocking kinds cover structure and timing (NARRATION_UNMAPPED,
TIMING_MISSING, SHOT_OVERLAP, TIMELINE_GAP, DURATION_IMPOSSIBLE,
TREATMENT_MISSING, ASSET_REQUIREMENT_MISSING, INFO_CLASS_MISSING,
SHOT_UNPLANNED), the rules above, MOCK_NARRATION, the stale rules
(STALE_SCRIPT, STALE_ARCHITECTURE, STALE_NARRATION, STALE_VERDICT when a
verdict now needs another presentation) and, at the gate only,
SCOPE_INCOMPLETE. Warnings cover rhythm and variety (repetition, a dominant
treatment, the generated-video share, density, shot counts, rapid cuts,
static or unchanging stretches, generic b-roll, uniform durations,
mid-sentence cuts, a repeated environment), cost (COST_HIGH against the
profile's ceilings, COST_UNPRICED), items for a person to check
(CONTINUITY_RISK, VISUAL_IMPLICATION, ANACHRONISM_RISK, MUST_SHOW_DROPPED,
FRAMING_FACTUAL_VISUAL) and the narration's state (PROVISIONAL_TIMING,
UNALIGNED_TAKE, SCOPE_PARTIAL, MODEL_REFERENCE_DROPPED, STALE_PROFILE,
STALE_PRICING). Findings have the voice QA's shape, so the dashboard renders
them with the same component. Rhythm statistics (durations, cuts per
minute, treatment changes, the longest same-treatment run, static share) are
stored with the version.

### The job (S0–S7)

One stage, `createStoryboardStage`, serves both job types. Steps are
checkpointed (a retry reuses completed model calls), the planning ceiling
is checked before every call, and progress is reported per step.

| Step | Kind | What it does |
|---|---|---|
| S0 Resolve | code | Reads and pins the inputs; refuses what cannot be planned (`NonRetryableError` with the reason) |
| S1 Briefs | code | Per block: class, beats, claims with verdict and presentation, the script's visual hint (a hint, never an output), delivery, times, the words with cut points marked; per section: setting with its basis, the architecture's visual thinking, continuity; the cast, data the evidence gives, era context, the treatments each class allows |
| S2 `storyboard.beats` | model | Beats as cut-point ranges with options A/B/C, and the continuity subjects (once, or once per section above 60 blocks) |
| S3 Validate beats | code | Resolves every reference, repairs the partition, checks options against the matrix, removes fictional subjects from documented beats, notes each drop |
| S4 `storyboard.shots` | model | One call per section: shots with ranges, lead-in and tail-out requests as cut points, treatment, spec, subjects, claims with roles, overlays, device, data |
| S5 Normalize | code | Partition repair, timing, class, depiction, automatic labels, routing and cost, asset requirements and reuse, continuity, evidence snapshot, hashes, rhythm, approaches, alternatives, QA |
| S6 `storyboard.repair` | model, at most one call | Only for beats with repairable blocking findings; a replacement is kept beat by beat only when it removes blocking findings and adds none. A beat still invalid gets one SHOT_UNPLANNED placeholder (blocking), never invented content |
| S7 Save | code, one transaction | Re-checks the pins (a changed narration or profile choice is saved as pinned and noted), saves an overtaken phase run as DRAFT, supersedes older unapproved versions, writes STORYBOARD_SAVED and the summary log line |

Model output is bounded zod (no milliseconds, prices, row ids, depiction or
final class); every reference is resolved by code and whatever does not
resolve is dropped and listed (`content.normalization`,
MODEL_REFERENCE_DROPPED). The job saves the version even with blocking
findings: it goes to review and approval is refused. Re-plans: BEATS
re-plans named beats with the editor's instructions; APPROACH re-plans only
the beats whose treatment the other approach changes. Other shots keep their
keys and content hashes, so their decisions carry. New shots never take a
key an earlier version used. Steps' models: the AI provider's default unless
`STORYBOARD_MODELS` names one (`beats`, `shots`, `repair`); prompts are
versioned (`storyboard-1.0-2026-12-24.1`) and name no vendor, model or
documentary.

Subjects proposed again by a later section are joined (KI-926,
`sameSubject` and `addSectionSubjects` in
`modules/storyboard/src/normalize.ts`): two proposals are one subject only
if they are not described apart, their eras are not more than 50 years
apart, and they are the same cast member, or of the same kind and name
with places that are not apart; every join writes a note. The beats prompt
asks for a subject's era as a year or a decade before the place (KI-929),
which is what `periodOf` reads at the render (§19).

### Approaches A/B/C

The beats call gives each beat three options: A cinematic reconstruction,
B evidence-led (documents, maps, archival, graphics), C hybrid. The version
plans one in full (the request's, else the profile's, else C); its card is
the version's own forecast (cost, shots, generated-video share and mix of
the planned shots). The other two are measured by the same rules (mix,
generated-video share, shots, cost, evidence share): the beats they keep are
counted from the version's shots, the beats they change are estimated at
the profile's density (a kept shot that reuses an asset made in a changed
beat still counts at $0, so a switch can be slightly under-estimated). A
version saved before this shows its planned card from its own forecast when
read, and its other two as saved: every beat at the profile's density, which
the page says (`content.approaches.keptAsPlanned` is absent). "Switch to
approach X" is a confirmed, paid job that re-plans only the beats it changes.

### Versions, edits and decisions

Every change is a new immutable version on the project's one version line:
an edit, a re-plan, a re-time, a restore or a re-costing with another
profile. Edits make no model call: `updateShot`, `setTreatment`, `moveCut`
(with a nudge), `splitShot`, `mergeShots`, `reorderShots`, `updateBeat`,
`setRecommendation` / `clearRecommendation`, `applyAlternative`,
`updateContinuity`, `setProfile`. Each runs the S5 normalization and QA
again. A version race is a 409 naming the newest version, so the page can
save over it on purpose; edits are refused while a storyboard job is queued
or running.

- **Hashes.** A shot's content hash covers its beat, treatment, method,
  class, spec, asset requirement, claims, subjects and anchors — not times,
  ids, costs, the recommended provider and model, or which earlier shot
  makes an asset it shares.
- **Carried decisions.** A shot with the same key and hash and a length
  within 10 % or 300 ms of its base gets its latest decision copied ("carried
  from vN"), never as a new approval; other shots start pending. Version
  decisions never carry, and a new version is always in review.
- **States.** DRAFT (an overtaken phase run), IN_REVIEW, CHANGES_REQUESTED,
  APPROVED, REJECTED, SUPERSEDED (a newer version was saved, or — for an
  approved one — a newer one was approved). Only status columns change.
- **Approving a version** needs every pinned take approved, no live blocking
  finding and no rejected shot. A preview's approval supersedes only earlier
  approved previews; it never passes the gate, and the project's status is
  unchanged. An approved version stays approved while newer ones are edited:
  its page says the approval applies to it and how many shots the newer one
  changes.
- **The STORYBOARD gate** decides the newest version under review and also
  needs scope FULL, a complete assembly and the narration the VOICE gate
  approved; the request's `artifactId` must be that version. Approving moves
  the project to STORYBOARD_APPROVED and queues nothing; Request changes keeps
  the gate open for edits; Reject sends the project back to planning (a paid
  re-plan). Editing an approved whole-script storyboard re-opens the gate.
- **Stale** (derived on read): STALE_SCRIPT (another script approved),
  STALE_ARCHITECTURE, STALE_NARRATION (a newer assembly, a superseded or
  rejected pinned assembly or take; recovered by re-timing, no model call),
  STALE_VERDICT, STALE_PROFILE, STALE_PRICING.

### Visual style profiles

A library like the voice profiles: families with immutable versions of a
provider-neutral `VisualStyleProfileConfig` (realism, camera language,
lenses, colour, lighting, grain, aspect ratio, resolution, motion intensity,
density, archival and graphics preference, generation preferences and reroll
allowances, approach, provider preferences, cost ceilings, notes). Five
presets are made once, lazily, under an advisory lock — Cinematic History
(the library default), Corporate Investigative, Dark True Crime, Clean
Business Explainer and Retro Documentary — each with no provider
preference. A project follows a family, pins a version or uses the library
default, with its own overrides (strict deep-partial, never stored on the
profile) and a revision that every planning request must match. A
storyboard version freezes the effective configuration it was planned with
and where each setting came from.

### The hard stop

While VISUAL_PLAN is real (the AI provider is real), the server refuses
VISUAL_GENERATION and INFOGRAPHIC on `POST /api/projects/:id/jobs` and on
`POST /api/jobs/:id/retry`, in every status ("Visual generation is the next
milestone; it starts only after the storyboard is reviewed and accepted"),
and the worker's handlers for both are replaced by held handlers that fail a
job already queued, calling nothing and storing nothing. The generic job
route also sends VISUAL_PLAN and STORYBOARD_PREVIEW to the Storyboard page's
route. The dashboard hides the generation buttons and their Retry. With
every provider mock, the placeholder pipeline still walks through generation.

### API

```
GET   /api/projects/:id/storyboard[?v=N]               the Storyboard page's view (versions, the version, live QA, editorial actions, the active job)
GET   /api/projects/:id/storyboard/inputs              what a plan would use: runs and assemblies, takes approved, the profile choice, the ceiling
POST  /api/projects/:id/storyboard/generate            {narration: {runId, assemblyId?}, approach?, selectionRevision, confirm: true} → 202 {job, kind PREVIEW | PHASE}
POST  /api/storyboards/:id/regenerate-beats            {beatKeys, instructions?, expectedVersion, confirm: true} → 202
POST  /api/storyboards/:id/approach                    {approach, expectedVersion, confirm: true} → 202
POST  /api/storyboards/:id/edits                       {expectedVersion, ops (1–50), note?} → 201, the new version
POST  /api/storyboards/:id/retime · …/restore          → 201, the new version (no model call)
POST  /api/storyboards/:id/decision                    APPROVED | CHANGES_REQUESTED | REJECTED (a whole-script version under review: the gate)
POST  /api/shots/:id/decision                          APPROVED | REJECTED | CLEARED, with a note

GET   /api/visual/catalog                              cards, models, rates with source, check date and confidence
GET   /api/visual/profiles[?archived=true]             the library (makes the presets once)
POST  /api/visual/profiles                             a new profile, v1 (201)
GET   /api/visual/profiles/:id · PATCH …               a profile and its versions; rename, describe, archive, make library default
POST  /api/visual/profiles/:id/versions · …/duplicate  an edit as a new version; a new profile from any version (201)
GET   /api/projects/:id/visual/selection · PUT …       the project's choice, overrides and revision
GET   /api/voice/assemblies/:id/timeline               the narration timeline of one assembly version
```

Invalid input is a 400, an unknown id a 404, a refusal or a stale revision
or version a 409 (a version race adds `latestVersion`). `GET /api/projects/:id`
carries the newest version's summary and the approved version it leaves
standing (`approved`); `/api/health`, asked with the dashboard password,
lists VISUAL_PLAN and STORYBOARD_PREVIEW in `realStages` when they are
real.

### Dashboard

The Storyboard page (`/projects/:id/storyboard?v=N&tab=…`): a header with the
version picker, the inputs strip (script, architecture, voice run and
assembly, takes approved, the profile — with a Change control — engine v1,
"Nothing is generated in this milestone"), the actions panel (plan with a
confirmation tied to the exact request, the running job, Retry, re-plan
beats, switch approach, re-time, restore, the decision panel with what blocks
approval) and seven tabs: Overview (figures, treatment bar, approaches,
versions with what changed and their decisions), Timeline (narration, beat,
shot, treatment and class lanes on the audio clock, a list on phones),
Shots (cards by beat with every field, "Why is this visual here?" — shot →
beat → narration → blocks → architecture → claims → sources — decisions and
every edit), Costs (rollups, alternatives, the frozen prices), Evidence,
Continuity and QA (live and saved findings, rhythm, normalization). The
Visual profiles library mirrors the voice library. The project page shows a
storyboard card, links the stage, and hides the generation buttons. With
nothing planned, the plan comes first: the voice run named in words
("Voice run 3 · C expressive · 11/11 takes approved · 1:50") — `?run=N`, the
gate's narration while the phase is open, else the project's chosen run —
the planning ceiling and the confirmation, the other choices folded.

**Next step.** The Overview, Voice and Storyboard pages carry a card under
their title: one sentence and one button that goes there, the run chosen
and the part of the page opened (`apps/web/src/next-step.ts`). From an
approved script to an approved storyboard: audition voices; approve the
chosen run's takes; plan the storyboard for it; review and approve the
version (or approve the takes it is timed on first); then the whole
narration, its takes and the VOICE gate (also after a rejected edit of an
approved preview: the approval stands); the whole storyboard; done; a
failed narration or planning job is started again from its page. A job
running says so; other stages, and a stage whose engine is a MOCK
placeholder, keep their own next actions. The project's tabs mark the page
the next step goes to; its button reads "↓" when that is further down the
same page, and the part it opens is ringed for a moment. The Voice page
stays on the run it opened on while the chosen run changes (the ★ moves).

### Acceptance logging

Every saved version logs one line, read back from the database after the
save:

```
storyboard summary: v1 PARTIAL run 3 assembly v1 fp=… 0–109.8 s · beats B · shots S · avg x.x s · treatments {…}
  · relations {…} · cost $… (MIXED, unpriced n) · QA blocking b {…} / warnings w {…} · normalizations m
  · evidence traced t/f · continuity subjects c (requires reference: r) · narration takes a/n approved
  · model calls k, $… planning spend · project status VOICE_REVIEW (unchanged)
```

with the same figures as JSON fields, and notes when the narration or the
profile choice changed while it was planned.

### Limits (stated)

- Only narrated blocks are storyboarded; nothing is estimated from word
  counts. A whole-script storyboard needs a full narration through the VOICE
  gate.
- A queued preview is cancelled when a new voice phase run starts (the VOICE
  gate deciding, new takes): request it again.
- A retried storyboard job re-uses its input without the request's checks;
  S0 and S7 check again.
- The summary line's spend is the job's own calls: a manual retry that
  re-uses an earlier job's paid calls does not count them again there (the
  ledger has them). A phase job's line shows the status at the save
  (VISUAL_PLANNING), just before the runner moves the project to review.
- Not enforced: twelve shots per beat (only per section and in repairs);
  sequence must-shows without claim keys are not checked for MUST_SHOW_DROPPED;
  stale verdicts are snapshotted for a shot's own claims, not for the claims
  behind its details (live QA re-derives those).
- The anachronism check is a short generic word list plus the scripts'
  must-avoid items, and only warns. A must-avoid item counts only where the
  shot does not negate it ("no electric light"); a period detail is one
  warning per sequence date, on the first shot showing it, naming the rest.
- Must-shows are compared by content words (plurals folded), against a
  shot's must-shows and any one sentence of what it shows (words spread
  over separate sentences name nothing; a paraphrase in other words, or
  words joined only by a comma, can still mislead). A sequence's must-show
  is one warning over all the blocks of its claims, none when a block's own
  must-show repeats it.
- The Shot form does not edit must-show, the data requirement or per-shot
  style overrides; "vN differs in k shots" counts added plus removed keys.
- The generic approvals route accepts a STORYBOARD decision without
  `artifactId` (as for every gate); the Storyboard page always sends the
  version.
- A pre-engine `storyboards` row (content `{}`) would fail the project page:
  production must hold none (the pre-flight check).
- The catalog has no web-app subscription prices and not every endpoint of
  the vendor (for example 4K image-to-video); a model the catalog does not
  know is UNPRICED. A price override replaces the provider's whole price
  list.

## 19. Channel profiles

A channel's guide version (`channel_style_guides`) also carries the channel
**profile** (`packages/core/src/contracts/channel-profile.ts`, column
`profile`): identity (descriptor, tagline, promise, audience, language,
personality, presenter), editorial (the formats with their parts and the
length of each, the default format, the commissioning criteria, optional
thresholds and hard failures, the research focus areas), narrative framing,
voice (whether a voice must be chosen, delivery), visual (medium, lighting,
shading, presence, period costume, the visual profile family, the render
style), brand (colours, fonts with weights and files, assets), thumbnail
(the layouts the packager may choose from, colours, font, words, mascot),
production caps and publishing (category, Gate 2's default privacy,
made-for-kids, the disclosure line). Writing rules and quality standards
are not profile fields: they are the guide's rules (by area, with the
review note each came from) and the Judge's rubrics.

**Reading and writing.** `ChannelProfile` (read) defaults every field to
History & Economics as it was made before profiles (`HISTORY_ECONOMICS_PROFILE`).
The defaults exist for versions stored before profiles (`{}`) and projects in
no channel, which therefore read exactly today's values. Creating a channel
or setting a profile goes through `NewChannelProfile` (write): the creative
fields listed in `PROFILE_FIELDS_WITHOUT_DEFAULT` (descriptor, audience,
formats, commissioning, focus areas, framing, medium, lighting, shading,
presence, period costume, thumbnail layouts, colours and font, category,
disclosure line) must be stated, so a new channel never inherits History &
Economics' identity unnoticed; the remaining defaults are neutral (none,
empty, off). A profile is strict: an unknown key, a format whose stories
and parts cannot fit its length, commissioning weights that do not sum to 1,
a threshold without its pair, a presenter-only stage or mascot thumbnail
without a presenter, or (once the brand registers them) a thumbnail or
render colour or font outside the brand, is a parse error.

**Versions.** Each new guide version copies the profile forward;
`setChannelProfile` (`PUT /api/channels/:ref/profile`) makes a version with
a new whole profile under the channel's lock, after checking what it names:
each brand asset a media asset of this channel's library of a type its role
allows (a font file for `font`), the visual profile family present and not
archived, the presenter the item imported from its vector master into the
channel's cast library (`checkProfileReferences`: none yet, or a painted row
under the presenter's key, is returned as `pending`; a rejected import is
refused). Versions are
stored expanded (every field written), so a changed default reaches only
`{}` rows, never a version written since, and removing or renaming a field
needs a data migration of `channel_style_guides.profile`.

**Live and pinned.** The channel row's autonomy level, voice
(`voice_profile_family_id`) and target minutes are live studio settings: a
change acts on what happens next and a pinned project does not keep them
(the narration records the voice version it used; a project keeps its own
target minutes). Everything in the guide version is pinned. The cast
library is one set of items per channel, shared by every version: a
project pinned to an older version reuses an item approved under a newer
one, and only a newer version than the one that rejected an item repaints
it (an older one never overwrites it).

**Pinning.** A project is pinned to the guide version that is its channel's
newest when it is put in the channel (`projects.channel_guide_id`, set by
`setProjectChannel` for the dashboard, the API, an approved idea and the
seed, recorded as a `CHANNEL_GUIDE_PINNED` event), and its format is fixed
then (`projects.format`: the version's default format; null only before it
is pinned). The pin is checked when it is made: a newest version that cannot
be read, or that lacks the project's format, refuses the bind. The project
keeps its version through newer ones until a person adopts the newest
(`POST /api/projects/:id/channel-guide/adopt`, a `CHANNEL_GUIDE_ADOPTED`
event naming who), which keeps its format and is refused when the newest
version lacks it; the project page shows the version and offers the
adoption. Once a project's work has started (from RESEARCHING on; a FAILED
project counts where it failed) it cannot move to another channel or leave
its own: it is rewound to IDEA first, and a move resets its format to the
new channel's. A project put in its channel before pinning is not pinned
and reads the newest version, as it always did.

**One project, one film.** A project is one film: a single film, or one
story of an anthology. `ChannelConfig.minutes` (`productionMinutes`) is its
own length: a single film's total, an anthology's minutes per story. The
anthology's episode (its parts, ordering and total length) belongs to the
episode that assembles approved stories (Stage 4), never to a story's
project.

**Resolution.** `@docengine/channel` (`modules/channel`, a library that
depends only on core and database) is the one place a production's channel
configuration is resolved: `resolveChannelConfig(db, projectId)` returns the
channel (live settings), the guide version read, its profile, the project's
format and its minutes; `channelConfigById` serves work outside a production
(the Ideas agent pitches with the channel's newest version). The script
stage (its provenance records the guide `{id, version}`, kept by a restored
copy), the story stages' script style, the Judge's rubric, the animation
render (its report records the guide `{id, version}`), the cast library the
render draws with, the packager (description disclosure line, thumbnail
colours and font) and the uploader (category, language, made-for-kids) read
through it. Nothing falls back silently: a version that cannot be read, a
pin to another channel's version or a format the profile does not have is
an error naming the project, and the Judge records such a guide (or a
channel with no guide version at all) as an ESCALATE judgement with the
reason instead of judging without it.

**Who reads what (Stage 2B).** Every stage reads its section from the
resolved profile:

- **Research:** `editorial.researchFocusAreas`, `researchLens` (a
  non-economic lens is not asked for price evidence or a bubble assessment),
  `narrative.framing`, and a config sized to the production's minutes. The
  resolved config is recorded in the dossier's provenance. A non-default
  framing keys the saved progress.
- **Story:** the framing; pack and selection sizes scale with the minutes
  (`packSelectionLimits`).
- **Script:** `narrative.fictionDevices` (Say What? forbids them) and the
  CURIOSITY_DOCUMENTARY style. INVENTED_INTERIORITY is judged sentence by
  sentence in the channel's phrasing. Approval re-runs the rules-only gate.
  A critical fact issue is carried across versions
  (`content.carriedFactIssues`, read through `factIssuesOf`).
  `POST /api/projects/:id/script/fact-check` fact-checks the version as it
  stands.
- **Voice:** `voice.requireExplicit`. The channel's voice (`CHANNEL`) ranks
  between the project's choice and the library default.
- **Ideas:** `editorial.commissioning`: six weighted criteria, strong /
  review / reject bands on the unrounded score, and hard failures. Each
  idea stores the guide version that scored it.
- **Packager:** `publishing.honestTitles`; a "pays off" check of the title
  and thumbnail against the approved claims; three thumbnail variants
  (`PUT /api/packages/:id/thumbnail` chooses one).
- **Budgets:** `production.videoCapUsd` and `animationCapUsd` (`capsFor`).
  These are bounded above by `STUDIO_MAX_VIDEO_COST_USD` and
  `ANIMATION_MAX_COST_USD`, so a channel can only lower them.
- **The Judge:** rubrics follow `visual.presence` (presenter or no figure)
  and the format. With the autopilot off, every finished render gets the
  Judge's advice; `POST /api/animation/renders/:id/judge` asks on demand.
  The room for the Judge's answer follows the rubric (KI-910, SW-163):
  `judgeMaxTokens(criteria)` in `modules/judge/src/prompts.ts` is
  min(16,000, max(4,000, 1,600 + 170 × criteria)). A rubric holds at most
  `RUBRIC_MAX_CRITERIA` (60) criteria, one per id; guide rules that do not
  fit are cut and the rubric's version is marked `+cut.N`
  (`modules/judge/src/rubrics.ts`).
- **Animation:**
  - `modules/animation/src/visual-policy.ts` turns the visual section
    into the prompts: descriptor, medium, lighting, shading, presence,
    period costume and presenter. The presenter is never painted or cast.
    Its predicates say which rules a channel gets: `flatLook`,
    `dramaticLight`, `guideInEveryScene`, `cutOutExamples` (History &
    Economics' own frozen wording), `cartoonWithoutGuide` (the flat cartoon
    with no guide in every scene: Say What?) and `anchorIsStyleOnly` (see
    "Say What?'s look" below).
  - `production.imageModel` and `lookThreshold` (4–9 for a new profile).
  - `visual.render`, the guide's caption preset and `visual.burnInCaptions`.
  - The brand fonts are bundled in `packages/render/fonts` and loaded with a
    fail-loud check.
- **Storyboard:** `visual.visualProfileFamilyId` (the CHANNEL selection mode;
  checked when a channel is created), `visual.framing`, and archival NEVER
  at shot level.

`POST /api/channels` creates a channel with its first guide version (a
duplicate slug is 409). A project can be created in a channel, which binds
and pins it in the creating transaction.

**The Say What? configuration (Stage 3).** The channel's configuration is
code: `modules/channel/src/channels/say-what.ts` states the decisions of
`docs/channels/SAY_WHAT.md` as the profile, the guide and the list of brand
files, and `say-what.test.ts` fails when the two disagree. The deploy seed
runs `seedSayWhat` (`modules/animation/src/channel/say-what-seed.ts`) after
History & Economics. It uploads the brand files under content-addressed keys
first, then in one transaction ensures the cut-out cartoon visual
profile, creates the channel at guide v1 and L0 (its profile names the brand
files and that family), registers the files, makes and binds the channel's
own voice profile family, and imports the presenter from the vector master.
When storage cannot take the files, nothing is written and the channel is
skipped for that deploy (`{skipped, reason}`; the deploy seed prints a
WARNING line, as it does for MOCK storage), and the next deploy makes it. A
brand file missing from the image refuses it: a defect of the build, which
a unit test of the Dockerfile's runtime stage guards against. On a channel
that exists (by its slug; or, when a person changed the slug, the one
channel holding the brand set's registered files: a second Say What? is
never made) it only fills in what is missing (a brand file not registered
yet, a registered file's stored copy that storage lost, the voice family,
the presenter), under the channel's lock, so two deploys at once fill it in
once. It reads only the files it needs then, and treats storage as
best-effort: a file missing from the image, or storage that cannot be
checked or written, is noted and left for the next deploy, and a file is
registered only once it is stored. It never writes a guide version but
the look's (below), changes the autonomy level, rebinds a voice a person
unbound, or takes the presenter's key from a painted row, and it notes what
it left, every reference of the profile that does not hold included
(`profileReferenceProblems`). A deploy fails on it only for a defect of the
code, never for an outside service or a person's later edit.

**The look's guide version (SW-021, 2026-12-04).** After either path the
seed gives the channel the cut-out cartoon look and the look's approved
style anchors once, as one new guide version whose note starts with
`SAY_WHAT_LOOK_NOTE`. A channel the seed has just made has the cartoon look
in version 1 already, so version 2 only adds the anchors (they need the
channel's library to exist). A channel seeded before the decision (version
1 has `SAY_WHAT_FIRST_LOOK` and no anchors) gets version 2 with the visual
medium, light and shading, the style pack's wording and banned looks, the
storyboard's visual family, short words allowed on the picture
(`SAY_WHAT_PACING`) and the anchors. Version 1 is never edited: whatever is
pinned to it keeps it. The anchors are the cartoon look's approved drawings
(`CARTOON_ANCHOR_FILES`, `channel/anchor-files.ts`), imported into the
channel's own library by checksum. A channel that already has a marked
version, one whose look is neither the first look nor the cartoon look (a
person's), and one a person made are left alone. Storage that cannot take
the anchors, or an anchor file missing from the image, is noted and left
for the next deploy.

**Modern anchors (MODERN-1, SW-043, 2026-12-07).** The style pack holds a
second pair, `modernAnchors` (a person and a place of today, none until the
owner picks them). The render and the cast library draw a story with
`storyAnchors(guide, period, chosen)`: the look its owner chose for the
story (SW-184), else the modern pair when the story's latest year
(or its "present day" wording) is within the channel's era `recentYears`
(else 50) and a modern person is set, the channel's anchors otherwise. The
seed never sets the pair. The channel page's "Modern look" block
(`apps/api/src/routes/modern-anchors.ts`: GET, POST `/draw`, PUT) draws
candidates through the cast's own painting, ledger and QA under a US$1 cap
(`drawModernCandidates`, `modules/animation/src/channel/modern-anchors.ts`),
kept as the channel's library images with `metadata.role:
'anchor-candidate'`; the owner's pick of one person and one place is a new
guide version (`setModernAnchors`), and the projects and episodes in
progress on the version before it move to it, each with a project event.

**Modern or period (KI-929, SW-158).** `periodOf`
(`modules/animation/src/stage/direction.ts`) gives the story's period from
its storyboard's subjects: the era most of them name stands if it says
when or names an age (`namesAnAge`); only when the most named era names
just a place are the dated eras weighed by how many subjects name them,
modern against period, and a tie stays period. `storyYear`
(`packages/core/src/contracts/channel.ts`) reads a four-digit year, a
decade in words or as "'90s", and a century, and takes no ages for
decades; `storyIsModern(period, recentYears, now)` and `anchorsFor` decide
on it.

**The brand asset registry.** A brand file is a library media asset of its
channel (kind VECTOR or FONT; no schema of its own). Its `metadata` carries
`registry: 'brand'`, its role, the brand set and version, the licence (with
a font's licence file), the source path, and its approval (`approved` with
the decision that approved it, `approvedBy`: SW-013 for the set, SW-014 for
the talking mouths; or `awaiting-owner` for a file registered ahead of its
approval, which none is today); `checksumSha256` holds its digest. A role names what the
file is (`mascot.master`, `mascot.head.<expression>`, `mascot.pose.<pose>`,
`mascot.mouth.<expression>_<state>`, `mascot.view.<view>`, `logo.<name>`,
`logo.outlined.<name>`, `font.<family>-<weight>`), so
`presenterMascotAssets(await channelBrandAssets(db, channelId))`
(`modules/channel/src/brand.ts`) gives the presenter rig's files under
`PresenterMascotFiles`' keys with no lookup table, each saying whether it
awaits the owner's approval. The profile's `brand.assets` names the
same files (its key is the role with hyphens).

**The imported presenter.** The presenter's cast item is imported from the
registered vector master (`importPresenterMaster`,
`modules/animation/src/cast/import.ts`): the master is its base and original
asset, with no provider call and no cost, APPROVED, and the master's
metadata carries the import marker (`castImport: 'vector-master'`). Only
such an item counts as the presenter (`isImportedVectorMaster`, KI-57), and
only while a person has not rejected or retired it. A painted row under the
key keeps it until a person deletes the row (retiring or rejecting it does
not free the key); the importer never takes it. The
animation stage drops the presenter from the cast it stages (`storyCast`),
so the SVG master is never staged, or offered to the Packager, as a sprite.

**Adding a section (or a field).** Define it in `channel-profile.ts` as a
strict zod object whose every field has a default equal to what the code does
today, add it to the profile shape with `.prefault({})` (in zod 4, `.default`
would return the raw `{}` without filling the inner defaults), and replace the
literal the code used with a reference to the default. If it is creative
(another channel would not share it), add it to
`PROFILE_FIELDS_WITHOUT_DEFAULT`. The unit test that `ChannelProfile.parse({})`
equals `HISTORY_ECONOMICS_PROFILE` and the test of today's literals then cover
it. No migration: the profile is one JSONB column, so every stored version
reads the new section as its defaults, and the next guide version written
through the channel service stores it. Add a section only when a stage reads
it: removing or renaming one later needs a data migration of every stored
version (strict parsing refuses an unknown key), and changing a default
later does not change versions already written. A stage reads the section
only from `resolveChannelConfig(...).profile`, never from the guide row or
the newest version.

### Say What?'s look in the animation engine

Say What? is the cut-out cartoon in flat even light with no guide in every
scene (`cartoonWithoutGuide`); its characters and places change with each
story. History & Economics is the same cartoon with a guide in every scene:
none of the wording or staging below reaches it, and its golden files
(`modules/animation/src/golden/`) hold its prompts and stagings to the
byte. The one exception is the camera's framing (below), which is the
shared build's and applies to every channel.

- **It acts.** The choreographer and the art director are told the look's
  devices (`stage/prompts.ts`, `stage/direction.ts`): a pose for what each
  person does, pops, a thought bubble, the scale for a comparison, and the
  insert card. A shot the choreographer did not stage still acts: the
  simple staging gives each person the pose its action asks for
  (`actionPose`, painted by the pose painter).
- **The insert card.** A shot about one object and nobody is the one scene
  without a set: the object large and centred on a sunburst
  (`INSERT_CARD`, `insertProp`, `isInsertCard` in `stage/rules.ts`), with a
  pop naming it. `withSets` and `settleProps` leave it as it is.
- **One build for a render and the bench.** `buildScenes`
  (`stage/build.ts`) is the one way planned scenes become rendered ones: no
  bare stage, only sprites the run has, the cast graded to its set's light,
  props settled, the prop precheck, actors kept in frame, motion at least
  every `maxStaticHoldMs`.
- **Nobody is cut off** (every channel: `keepActorsInFrame`,
  `stage/motion.ts`). At every camera key the window holds each actor
  whole: its feet, its head (with the lift of a hop and the room of a name
  label), and its real width, reckoned from the widest pose it takes
  (`spriteAspect`: a dancing pose is about as wide as tall, a standing
  figure 0.55; each pose as it is drawn: as wide as its picture at its
  scale, never narrower than the standing figure, before its sideways
  move, and as tall as its scale draws it, KI-820, `poseHalf`). The zoom
  is held to what fits them, then the window slides
  sideways and down inside the set; a pop or a thought bubble over the
  actors stays in it too. An actor whose widest pose would pass the set's
  edge stands further in. Before, only a standing figure's width was kept,
  so any push-in about the centre cut the feet (the window's bottom at 0.935
  for a zoom of 1.15, the feet at 0.95).
- **A lone object is never pasted in mid-air.** In the simple staging of
  the cartoon without a guide a lone object lands on a surface of the set
  (`landingProp`: the floor line until the set's surfaces are known) at the
  art director's size against a person (`plannedPropHeight`), or it is the
  insert card. The precheck (`propIssues`, `groundProps` in
  `stage/surfaces.ts`) runs in `buildScenes` after settling: a prop larger
  than `MAX_PROP_HEIGHT` is brought down to it and set down (sizes are
  checked only on this look), a prop that still hangs over the place is
  left out, and both are written in the scene's notes. A prop in a thought
  bubble (a large one too, KI-805), one riding a shape and one that leaves
  the frame are allowed.
- **Two large objects never stand in each other** (`largeApart` in
  `stage/scale.ts`, after the precheck, KI-790). The resting large objects
  of a shot (a vehicle; `LargeProps`) stand side by side in the plan's
  order, `LARGE_GAP` (0.02 of the frame) apart, the row centred where they
  stood and kept right of the narrator's corner; where it does not fit the
  plan's last ones are left out with a note (never a request to re-stage
  the shot), and a single one wider than the room stays where it is. The
  narrator corner's clearing (`clearProps`) pushes a large object along the
  row rather than into its neighbour. Story 1 rebuilt staged two copies of
  the abandoned helicopter in each other in four shots (SH018 to SH020,
  SH024): each now stands one, the second having no room beside it.
- **Never blank** (`stage/never-blank.ts`: `unshowableShots`,
  `NeverBlankError`). Before anything is rendered, and before the sets'
  surfaces are read (a run that stops pays for no surfaces call), a render
  and the look bench list the shots they cannot show. On every channel: a scene with no
  set at all, and a MOCK placeholder picture in a real run. Only where the
  anchors are style only (`ownPlaceOnly`: Say What?, whose places are each
  story's own): a shot whose own set could not be had for any reason (it
  failed the asset QA, it was never checked, the cost ceiling, a provider
  failure), and an insert card whose object could not be had. Such a shot
  is never shown in another shot's place on the look bench: a bench run
  whose image provider is not a mock stops, naming each shot and the
  reason. A render (KI-876, SW-134) stops, its job failing without a
  retry, only for a blank card or a MOCK picture. A shot that cannot be
  shown in its own place is staged again once (the `ownset` round,
  `ownPlaceRestaging`), told what was lost and why, from the plan without
  it: in a set the plan has, or a new one painted as a full scene. One the
  round cannot place stands in the nearest scene's set, and the render
  says so. Every later re-staging round is briefed without the lost set,
  and a re-staging that moves a scene from its set onto a plain colour
  keeps the staging it had (`lostItsSet`). A mock run carries on and notes
  what would have failed. On such a channel a set the QA rejected is
  painted again with the QA's reasons (`CastLibrary.ensureSetAgain`: up to
  three pictures in a run, and the next run starts from the stored
  reasons), and a set that is not APPROVED (DRAFT: unchecked) is not put
  on the stage. History & Economics is as it always was:
  `ensureSetAgain` is `ensureSet` there (a set rejected under a guide is
  never painted again under it), and a scene whose set is missing borrows
  the nearest scene's set, else the channel's own set anchor.
- No credit left stops the render (KI-893, SW-146, `outOfCredit` in
  `packages/providers/src/types.ts`, `creditStop` in `stage/job.ts`): an
  image provider reports an answer that its account has no money left as
  status 402, whatever its code or HTTP status (Runware: a credit or
  balance code, the balance words in the message, or HTTP 402; not
  retried). Every drawing step of a render (first drawings, redraws of
  reused drawings, defect redraws and their poses, the cast library's
  redraws for the model) stops the job on it with "add credit, then press
  Retry on this render"; Retry resumes from the saved steps. Any other
  refused picture fails on its own, as above.
- **The anchor gives style, not content** (`anchorIsStyleOnly`: a channel
  whose places and people change with each story). A set is asked for as
  ONE place, described first, with the reference named as a different
  place given only for its drawing style (`cast/prompts.ts`); characters
  and props are told the same about the reference. The set painter gets a
  square swatch cut from the middle of the anchor (`styleSwatch`,
  `cast/anchors.ts`) as its only reference, not the whole anchor at the
  set's own shape. The asset QA answers `rightPlace` for a set
  (`cast/qa.ts`): only `true` passes, `false` rejects the picture (it
  shows the reference's place), and no answer (null, or the key missing)
  leaves the set unchecked (DRAFT, `placeUnanswered`), to be painted and
  checked again by the next run. A pose, whose first reference is the
  character and whose second is the anchor, is told the second is for
  style only. The anchor set is never a stand-in set for such a channel.
- **Time of day is a grade.** On this look "night", "dusk", "candlelight"
  and "dawn" are a colour grade seen at a glance (`tintOf(text, true)`,
  `cast/prompts.ts`: night multiplies the picture to about 0.4 to 0.7,
  dusk keeps the red and takes the green and blue down), laid over the
  scene but under the pops (`set.tint.keepPops`, drawn inside the stage's
  world at `POP_Z - 1`), which keep their own colours as the captions do.
  The look judge's scene line names the time of day (`gradedLight`) and
  its rules say what a grade is. Every other channel keeps the plain tint
  over the whole stage.
- **A thought bubble needs a thinker** (`thoughtBubbles`, `stage/plan.ts`).
  In a scene with nobody on stage a bubble is dropped and what it held
  stays (a pop alone); with people it trails to just over the head of the
  one nearest to it. The choreographer is told so. What a bubble with a
  thinker holds is its picture of the thing, drawn in it (KI-805, below).
  The scene builder keeps the bubble with its thinker wherever it moves
  them (KI-806, below).
- **The honesty label is a tag.** The corner label ("Illustration", a
  fiction label) is drawn at 36 design px, upright, on a dark rounded tag
  (`labelStyle: 'tag'`, `SceneLabel` in `packages/render`): about 7 pt on a
  phone held upright, 16 pt sideways, readable over a bright set. The look
  judge of a channel that prints words is told the label is required and
  never an issue (`lookSystemPrompt`, `stage/look.ts`); History &
  Economics' judge is not (its prompt is frozen), and on a channel that
  prints no words the judge was already told the corner label is correct.
- **How a figure is built, and what it holds.** The character and pose
  prompts say the build (`STICK_BUILD`: a giant round head about as tall as
  the rest, a small body, arms and legs as thin as sticks), and a pose that
  whatever is held is gripped in the hand and nothing floats beside the
  figure (`HELD_IN_HAND`).
- **The cast QA checks a figure for its build and its drawing defects**
  (where the anchors are style only: `checksFigures`, `cast/qa.ts`). For a
  character or a pose the QA answers two more required keys:
  `matchesProportions` (built like the anchor's figure; null with no
  anchor) and `drawingDefects` (one pupil in every eye, the right number of
  eyes, arms, legs, hands and fingers, no doubled or merged features, no
  stray limbs, no extra head, no broken or melted outline, a held thing
  touches the hand, no text or watermark; the look's own simplifications
  are not defects). A defect, or a clear difference of build, is a
  rejection with its reason, so the next attempt is told what to avoid. The
  same call carries one more image, `FACE CLOSE-UP` (`faceCloseUp`): the
  top half of the keyed sprite enlarged on white to 768 px, since an eye is
  a dozen pixels at the size of the whole figure. Still one QA call a
  picture.
- **The look judge names a drawing defect by its cast item**
  (`judgesCast`, `stage/look.ts`: every channel but History & Economics).
  Each scene's line lists the cast pictures on screen in each of its two
  frames, left to right (`castOnScreen`: "pose the-dancer/dancing",
  "character the-physician", "prop red-shoes"), and the judge answers
  `castDefects` (item, defect). A defect that maps to an item on screen in
  that scene (`castDefectsOf`: by its line, its key, or the one key the
  judge's words contain) is marked on the library item
  (`CastLibrary.markDefect`: `lookDefects` on its QA record); the item
  stays approved for the render that showed it. The next call that asks
  for a marked character, pose or prop draws it again, told the defect, in
  one bounded round: a picture that passes replaces it, and when none does
  the approved picture stays and the mark is cleared. What cannot be mapped
  is never marked: it is a note on the run with the item it most likely
  belongs to.
- **Faults are fixed where they are made; the video is rendered once**
  (SW-049, FIX-AT-SOURCE). A person is painted alone (`personOnly`,
  `ALONE_AND_BLANK`) and its QA (1.9) fails anything else drawn
  (`otherThings`), counts hands arm by arm and adds a `BODY CLOSE-UP`.
  Before a render uses them, approved people are checked again alone, four
  to a sheet (`CastLibrary.recheck`, `RECHECK_VERSION`, task
  `animation.cast-recheck`): a failure is drawn again on the spot, and a
  person whose redraw fails is left out (one marked only for what its base
  drawing holds keeps the picture it had, KI-701). The render job then judges
  stills, not the video: `stillFrames` (`stage/stills.ts`) renders each
  scene's two sample frames as pictures (`renderStills`, scaled to the
  judge's width) for `look.1`. A cast defect named there goes to
  `fixDrawings` (`redraw.1`): a person is re-checked with what was seen as
  the claim (a drawing that has it is marked; one that does not was
  staging, and stays), a prop is marked, and `ensureCast` redraws the
  marked items and their poses before the scenes are built again. Failing
  scenes are re-staged once (`restage`, in chunks); only the scenes that
  changed (re-staged, narrator moved, or showing a redrawn drawing) are
  looked at again (`look.2`, then `redraw.2`). Then the silent video is
  rendered once (`render`) and mixed. A render begun before this does not
  reuse its saved steps (the look's prompt version changed); the progress
  bar still reads an older render's `render.2`. The Judge's pre-check of the finished
  render holds it for the owner with what is left (`RENDER_LEFT_LEAD`); the
  Autopilot never sends a render back (`SEND_BACK_LIMITS.ANIMATION` 0). At
  the episode's final check, faults whose route renders a picture again
  (`RENDERS_AGAIN`: a story's pictures or words, the frame's) go to Gate 2
  with them; only the owner's rejection there routes them.
- **The look review's scores are reported in tiers** (KI-900, SW-154;
  `packages/core/src/look-tiers.ts`). A scene's score is the lowest of the
  judge's five marks (style, legibility, composition, on brief, physics),
  and all five are kept with it (`LookSceneScore.physics`; a report from
  before has four). A scene under the channel's bar with a mark of
  `LOOK_BROKEN_MAX` (3) or lower is broken; the rest under the bar are
  short of it. The 'look' check's detail names the broken scenes with the
  mark that set each score and counts the rest (`lookTiersLine`). The
  Judge's digest marks a broken scene `BROKEN` and ranks it over the
  others in both scene lists, so a digest over its bound leaves it out
  last; its pre-check names the broken scenes first and puts their fixes
  first (`renderPrecheck`). The render's report and a sample's page say
  the split. What passes is unchanged: `ok` is the channel's bar (SW-050),
  and the check is red whenever a scene is under it.

### Look bench

`runLookBench` (`modules/animation/src/bench/look.ts`) draws a fixed
five-shot, 20-second story in a channel's look and asks the look judge for a
score per scene. It runs on a bench channel of its own, never the real one.
Two profiles (`LOOK_BENCH`, fixtures in `bench/fixtures.ts`):
`history-economics` (Tulip Mania, Haarlem 1637, on `look-bench`) and
`say-what` (the Dancing Plague, Strasbourg 1518, on `look-bench-say-what`,
from `sayWhatGuide()`). Both use the cartoon look's approved anchor files.

- **Say What? is directed.** Its fixture carries a fixed direction
  (`SAY_WHAT_BENCH_DIRECTION`: poses, pops, a thought bubble, the insert
  card, a prop resting in a set), planned through the same checks as a
  choreographer's answer, so a run paints the poses and devices a real
  video would, costs no direction call and is comparable between runs. It
  does not exercise the choreographer's own choices. There is no staging
  option.
- **Built as a render.** The scenes go through `buildScenes` with the
  channel's own render look, and the never-blank check runs before
  rendering. `staging.json` records, per shot, its source, set (or
  "insert card"), actors with their poses, props with size, place and
  placement, pops, shapes and notes; the contact sheet and
  `public/cast/...` hold every picture, the poses among them. A failed run
  keeps its files (what the QA rejected is under `rejected/`).
- **Cast defects.** The result and `scores.json` carry `castDefects`: each
  drawing defect the judge saw, mapped to its cast item, and whether the
  item was marked. A later run reuses the approved cast and draws a marked
  item again, with a note ("drawn again for the drawing defect the look
  judge saw"); what could not be mapped is in the notes.

- **Anchor candidates.** No longer what a run does: since SW-021 the
  Say What? profile uses the approved anchor files. The candidate flow is
  kept behind `anchorSource: 'candidates'` (its integration test uses it).
  With it, the bench paints two candidates before the cast
  (`CastLibrary.paintAnchorCandidate`: one full-body invented period figure
  on white, one illustrated street). Only a candidate its vision check
  APPROVED is imported (`importStyleAnchor`) and set (`setStyleAnchors`) on
  the bench channel, and the cast is drawn with it. A candidate that is
  REJECTED, or DRAFT (its check was refused by the cap or failed), is saved
  as `anchor-<role>-not-used.png` and never set; one that is OVER_BUDGET or
  FAILED (a provider error, a server stop among them) is not painted.
  Either way the role keeps the anchor it had, when that one is readable
  and was checked, and the result's `candidate` says what happened. Later
  runs reuse a checked anchor; one set unchecked is painted again, never
  reused; `fresh` paints new ones. Only anchors that changed make a new
  bench guide version and retire the cast, so runs stay comparable. Making
  a candidate the channel's anchor is the owner's decision (SW-016); the
  bench never touches the `say-what` channel or its guide.
- **The bench follows the channel's guide.** When `sayWhatGuide()`'s
  content changes (a stable hash of the content without the anchors), the
  next run publishes a new bench guide version with it, keeping the bench's
  anchors (`setGuideContent`), and draws the cast again. The
  `history-economics` profile stays the original fixture.
- **The cap.** One cap per run (`maxCostUsd`, a number above 0, else the
  run is refused) covers every paid call: the candidates, the cast
  pictures, their vision checks and the judge, all through the ledger
  (`libraryCaller`), each row tagged `request.lookBench` with the run id
  (`bench/cap.ts`). A call is made only when its estimate fits what is
  left, an unpriced one never, and a call's recorded cost counts instead of
  its estimate when it is higher. The look judge's estimate
  (`lookBenchJudgeEstimate`) is held back from the start, so the anchors
  and the cast never spend it and a run that fits its cap can be judged (a
  judge batch is refused, never overspent, when an earlier call was
  recorded above its estimate);
  a cap that cannot cover it at all is refused before anything is done,
  with the least cap that can (`LookBenchCapError`; 400 `CAP_TOO_LOW` from
  the route, 409 `JUDGE_UNPRICED` when the judge has no price). What the
  cap refuses: a picture is OVER_BUDGET (not painted); a vision check is not
  made, and the picture it was for stays DRAFT (unchecked), with a note
  counting them. On the `say-what` profile a real run whose cap leaves a
  shot's set unpainted or unchecked therefore stops before rendering
  (never blank, above), with the shots and "over the run's cap": give the
  run a cap that covers its cast. A call that failed with a provider error is FAILED; a
  failed vision check leaves its picture DRAFT, with a note.
- **No spending of their own.** Each run pins the bench channel PAUSED at
  L0, and it has no projects: the ideas scheduler, idea generation and the
  autopilot only pick ACTIVE channels above L0. `fresh` retires the bench
  channel's cast.
- **The trigger.** `POST /api/animation/look-bench` (`apps/api/src/routes/bench.ts`,
  behind Basic auth) takes `{profile, maxCostUsd? (default 1, at most 5),
  fresh?}` and answers 202 with the run id; the run goes on in the API
  process with the container's providers and the ANIMATION_RENDER settings,
  rendering with two browser tabs, one at a time (409), and never while a
  production ANIMATION_RENDER job is running (409 `RENDER_RUNNING`). MOCK
  providers run too, and the record says so. The outputs go to storage
  under `bench/look/<runId>/`: `run.json` (RUNNING, then DONE, FAILED or
  INTERRUPTED; cap, spend, ledger sums, timings, notes, scores, cast
  statuses, anchors, files; a run that fails keeps what it knew), the
  frames, `contact-sheet.png`, `silent.mp4`, `spec.json`, `scores.json`, the
  candidates and every cast picture. `GET /api/animation/look-bench` lists
  recent runs (a run.json that cannot be read is skipped, with a note),
  `GET …/:runId` returns the record with a URL per file and
  `GET …/:runId/files/<path>` streams one (ranged for the video); a path
  outside the run is refused. `POST …/:runId/cancel` stops the active run
  (202; 409 when it is not active, 404 for no such run). A run is also
  stopped at its time limit (`LOOK_BENCH_MAX_MINUTES`, default 45); a
  stopped run is recorded INTERRUPTED with why, and one that does not stop
  within a minute is abandoned so the bench is free again. A record a
  restarted server left RUNNING reads INTERRUPTED. The temp dirs a crash
  left behind are swept at startup and before each run once 6 hours old.
  No table: the records are storage objects.
- **CLI.** `pnpm --filter @docengine/animation bench:look` runs the same
  bench locally (BENCH_PROFILE, BENCH_FRESH=1, BENCH_MAX_COST_USD checked
  like the route's cap; MOCK unless BENCH_REAL=1).

### Model trial

`runModelTrial` (`modules/animation/src/bench/models.ts`, MODEL-1) draws
the same Say What? story 1 people, poses and sets
(`SAY_WHAT_MODEL_TRIAL`, 10 pictures) with each candidate drawing model
(`MODEL_TRIAL_MODELS`, priced in `RUNWARE_MODELS`), one lane per model side
by side. Each picture is made by `CastLibrary.trial`: the library's own
prompt, references and drawing check, drawn once, stored nowhere in the
library; a pose uses the same model's base drawing. Spend is tagged
`modelTrial` and capped (default and most US$5). Routes:
`POST /api/animation/model-trial`, `GET …` (runs, models, the model in
use), `GET …/:runId` (cells with URLs), `GET …/:runId/files/*` (only the
files a cell lists), `POST …/:runId/cancel`; records are storage objects
under `bench/models`. The page is `/channels/say-what/models`. Choosing a
model is the owner's; MODEL-2 then sets it on the guide.

### Drawing model change (MODEL-2)

A channel's drawing model is its guide's `production.imageModel` (Say
What?: `bytedance:seedream@5.5` and `lookThreshold` 8, SW-050, given to
production's channel by the once-only seed step `withDrawingModel`). Each
library picture's QA record names the model it was drawn with
(`qa.model`; before MODEL-2, its guide version's model or the provider's
default). `CastLibrary.owesModel` says an approved picture drawn with
another model is drawn again the first time a render asks for it (the
render's cast step and the `ensure*` calls); a redraw that fails its check
keeps the approved picture and is marked (`qa.modelRedraw`) so it is not
tried again for that model, and one the budget or the provider refuses
is tried again next time. MOCK pictures never owe a model. The render
estimate leaves what owes the model out of the library it prices
(`withoutOwed`, `stage/owed.ts`), so each is counted as a new picture,
and reports how many of the story's are redrawn (`modelRedraws`).

### Staging fixes after story 1's render 4 (STAGE-1)

Render 4's drawings were right; its staging was not (KI-689). Four rules
are now code:
- One drawing per person on stage. `stageFromChoreography` plays a
  character asked for again in a scene by another member of its crew or
  group not yet on stage (`otherMemberOf`: the crews' "-1", "-2", or the
  group it was requested in), asking for the first's pose for it where
  this render requested that pose (`borrowedPose`); with no other member
  the repeat is left out with a note. The staging prompt (staging-4)
  carries the rule (`ONE_DRAWING_RULE`). KI-690.
- One head size per person, whatever the pose. The render measures each
  pose sprite it downloads against its character's base drawing
  (`stage/pose-scale.ts`: the widest solid run across the top 30% of the
  figure, and the opaque area, each against the picture's height; the
  milder of the two, 0.5 to 1.3, noise under 0.06 ignored) and the scene
  builder writes it on the pose (`StagePose.scale`, 0.4 to 1.5;
  `withPoseScales`, a grown pose kept under the frame top). The renderer
  draws that pose at `height × scale`, feet where they were. The look
  bench measures its sprites the same way. KI-691.
- One head place per person, whatever the pose. The render also measures
  where each character drawing's head is across its picture
  (`headXOfAlpha`: in each row of the top 30% of the figure, the middle of
  its widest solid run; the median over the rows at least 0.85 as wide as
  the widest), and the scene builder moves each later pose of a person
  sideways so the head stays where the first upright pose had it
  (`withHeadsKept`; `StagePose.dx`, a share of the actor's height, -0.5 to
  0.5, mirrored with the actor; lying or flying poses wider than 1.2 times
  their height, unmeasured ones and moves over 0.25 stay put). The pose a
  person opens a shot in is never moved: a sideways move left on it
  (someone kept on from the cut opens in the pose they came on in, its
  head kept on a pose since taken off: KI-815) is folded into where they
  stand, where every step before stood them (KI-817, SW-079). The
  renderer draws the pose that far to the side (`poseShiftOf`) and keeps
  the name label over the head; staging's boxes (`figureAt`,
  `actorHalfWidth`, the spacing) count the move (where it is drawn, since
  KI-819: `drawnReach`, and the spacing's `reachesOf` for those already
  standing at a cut), and a place remembers each
  person by where their head was (`headPlaceOf`, `blockingAfter` and
  `keepBlocking`), so the next shot of the place puts its first pose's
  head there. The job's poses progress line counts the moved changes of
  pose. KI-735.
- People read on a night set. With `set.tint.keepPops`, the set takes the
  grade in full (a multiply in the backdrop's layer) and the cast takes
  `CAST_GRADE_SHARE` (45%) of it as a colour-matrix filter on the cast
  layer, after the set's ambient (`castGradeOf`, `stage-motion.ts`). KI-692.
- Never an empty set at the cut: on a channel with people in every shot,
  the first person on comes on at 0 ms. KI-693.

STAGE-1b: the scene builder spaces people by their drawings' real widths
(`stage/spacing.ts`, `spaceActors`, after the prop precheck): two people
who overlap by more than the rule allows, or one in front of the middle
half of a large prop that stands still or of a vehicle painted in the set
(the set-surfaces call's `keepClear`: the stretch its body takes, KI-748),
go to the free stretch nearest where they stood, order kept, least
movement. KI-696.

FRONT-1 (KI-888, SW-141): where the floor has room for them all, people
keep clear of all of a large object but its tips (`LARGE_WHOLE`, 90% of
its width), not only its middle half (`LARGE_MIDDLE`); where it has no
room, of its middle, as before. Someone already standing in its ends at
the cut keeps their spot, and its ends give way there (`wholesOf`), as a
solid thing's do (KI-815). `spacingFaults` counts those in its ends
(`atEnds`), measured from where people stood at the cut (`cut`), and the
build's later passes that move people (the walk across and the walk to
take, KI-844 and KI-861; the heads kept off the sets' lines, KI-829,
`movesKept`) never stand more of them there.

People at their set's own scale (KI-694). The cut-out cartoon's set
reading (`stage/surfaces.ts`, the surfaces call that maps `keepClear`,
prompt `animation-set-surfaces-clear-1.1-2026-12-11`) also asks where the
set's people stand (`STAND_LINE`): the feet line of the floor near its
front, the stretch of it a person can stand on, and how tall a standing
adult is drawn there, judged against what is drawn beside them. Only a
plausible stand is kept (`cleanStand`: feet 0.25 to 0.99 down the frame, a
stretch at least 0.15 wide, a person 0.05 to 0.9 tall whose head is in
the picture); its feet line is the set's `floorY`; a set with
nowhere to stand (a map) has none; a set read before without one is read
again once (`storedSurfaces`). The scene builder lays each stage scene on
that floor at that scale straight after the openings fold (`build.ts`,
`atSetScale`; `stage/set-scale.ts`, `toSetScale`): the scale is the set's
adult over the staging's (`stagedAdult`: the median height of its people
within `ACTOR_HEIGHT`, so a size gag is left out), never above 1; people,
pops and shapes shrink about the middle of the people, their feet go to
the stand's feet line and the group stays on its stretch; every object is
drawn its size against the set's adult, the same in every shot of the
place (KI-804, `propScaleOf`), its foot where that mapping puts it; the camera
comes in by the inverse of the scale as far as the zoom limit of 2 allows
for the scene's closest key, every key in proportion, its aim mapped and
kept inside the set. A piece of the set, a key off the frame and a shot
with nobody in it keep their place or zoom; a change under
`SET_SCALE_STILL` is no change; a scene it would make invalid is left as
it was, with a note. Everything after works at the set's scale: the
spacing keeps people on the stand's stretch (`spaceActors`, `floor`);
`groundedSurfaces` keeps the reading whole (KI-780), drops a surface more
than 0.02 under the feet line and measures a table top's rise against the
set's adult (`tableRiseOf`); a presenter beat's camera fallback starts at
the shot's own zoom (`presenterRoom`), so it never eases a shot wider.
Left: clearing the narrator's corner may still ease a shot toward zoom 1
(KI-782).

A set's floors (KI-781). The same reading names up to 3 other floors or
raised levels a person can stand on (`FLOORS_LINE`, prompt
`animation-set-surfaces-clear-1.2-2026-12-11`): in a building drawn cut
open the floors above and below the stand's; a raised bench, a stage, a
gallery. Each is a stand of its own (its feet line, its stretch, an
adult's height there) with a label saying where it is and what is drawn
on it (`cleanFloors`: plausible, never the main stand again, no two
alike, none on a set with no stand). The staging names the floor each
scene's people stand on as the set's description names it (the scene's
`floor`, `FLOOR_STAGING_RULE`, `staging-6`, choreography 2.10; the brief
gives `SET_BRIEF_CHARS`, 320 characters, of each set's description).
Code finds the floor a name means (`stage/floors.ts`, `floorNamed`): the
label itself; else, where the name says above or below, the floors drawn
above or below the main one; then the label sharing the most of the
name's words, a word few labels share counting for more; a name that
means none of them is the main floor. The scene's set keeps that floor's
label (`StageSet.floor`, `onItsFloor` in `build.ts`) and the scene is
laid on it as on a set of its own (`onFloor`: that floor's feet line and
stand, only the surfaces standing on it) at its scale (`toSetScale`). A
floor is a place of its own (`stage/place.ts`, `placeOfSet`: the
picture's path and the floor's label): who stood where, the camera
carried on at a cut, the objects left lying and the narrator's corner
kept on are each a floor's, as they are a room's; the light and the
sound stay the picture's. A shot with people on two floors at once still
stands them all on one.

A set's solid things (KI-709). People are drawn over the set, never
behind what is painted in it, so one stood where a solid thing comes
forward to their feet is drawn inside it. The same reading names up to 6
solid things standing on a floor the story's people stand on whose front
comes to their feet line or in front of it (`SOLIDS_LINE`, prompt
`animation-set-surfaces-clear-1.3-2026-12-11`): furniture, crates,
shelving, a cage, stairs, a glass structure; for each, what it is, where
its front meets the floor at its lowest point, and its width there
(`cleanSolids`: 0.03 to 0.9 of the picture wide, its front below the
picture's top fifth, none on a set with no stand). A set read before
without them is read again once (`storedSurfaces`). Each stands on the
floor across its stretch whose feet line its front is nearest
(`floorOfSolid`, `stage/floors.ts`), and a floor's view keeps only its own
(`onFloor`). A scene's people are kept clear of the ones at their feet
(`solidsAtFeet`, `stage/spacing.ts`: front no more than `SOLID_BEHIND`,
a tenth of a standing adult's height, behind the feet line, or in front
of it; over the floor's stretch, but not over more than `SOLID_MOST`, 60%,
of it; the front-most first). The spacing takes a solid thing's whole
width as floor no one stands on, a person leaning at most
`BODY_IN_FRONT` (20%) of their width into it, as into a large object's
middle (`spaceActors`, `solids`; `spacingFaults` counts `inSolid`); one
that someone already standing there at the cut reaches into gave way for
them in an earlier shot of the place and gives way where they stand, and
only there (KI-815, SW-077, `outside`): the rest of it is kept clear of
the others (the whole of it gave way before, so a newcomer could be
stood in it). The scene builder
(`build.ts`) tries its ways of spacing from the one that keeps the most
(room for the poses of the place's later shots, then the shot's own
poses, then squeezed: KI-764, KI-774) and in each keeps clear all the
solid things it can: with no room for everyone, the one standing
furthest back gives way first, and one that would move someone already
standing there at the cut (by `HELD_STILL`, 0.002 of the frame, or more)
gives way rather than move them; the scene's note names what gave way. A
presenter beat never makes its room by standing someone in one
(`presenterRoom`, `movedIntoSolids`): where moving its people right of the
room as usual would, they are spaced right of it clear of them by their
real widths (`stagedClearOf`; one someone already stands in,
`solidsStoodIn`, gave way when the scene was built and stays so), else the
camera eases, else the planner tries another line. Nor in front of the
middle of a vehicle painted in the set or of a large object (KI-750,
below). Whoever is left standing in one in the scenes as rendered is
counted (KI-816, SW-078, `stage/in-solids.ts`): `inSolids` measures each
stage scene as the spacing does (`peopleInSolids`: more than
`BODY_IN_FRONT` of a person's width, their widest drawing in the shot,
over one at their feet on the floor the shot stands its people on; a
piece is not counted), and each person in one goes on their scene's row
and into the job's 'solids' check, information only like the continuity
check (`INFORMATION_CHECKS`), none where no shot's set was read for its
solid things. Left: the
choreographer is not told the
free floor, so a shot with more people than it holds leaves some in a
solid thing with no piece (KI-787; counted since KI-816); doors and
windows (KI-727).

Pieces of the set (KI-708, KI-787, SW-056). A solid thing whose front
meets its floor in front of the floor's feet line (`pieceSolids`,
`stage/pieces.ts`: by more than `PIECE_BEHIND`, 8% of a standing adult's
height there) is cut from the set's own picture as a piece: the things
joined to its foot, no further back than the nearest depth at which it
is a thing of its own (`cutPiece`), read by two local models
(`@docengine/providers/vision`: a cut-out mask, BiRefNet_lite, and a
depth map, Depth Anything V2 Small; onnxruntime-node on the CPU, no call
to pay for). It is not cut where the mask reads the picture as mostly
things (`OBJECTS_MOST`, half), does not see the thing at its foot, or
joins it to what is beside or behind it at every depth, nor where it
would hide most of a person behind it (`PIECE_HIDES`); the set is then
staged as before (KI-709) and the progress line says why.
`setPiecesOf` (`stage/set-pieces.ts`) cuts a picture once: the pieces'
PNGs and a note of the cut are kept in the channel's library
(`library/channels/{id}/pieces/`), the note named from the picture's
storage key, the frame's aspect, the solid things and `PIECES_VERSION`,
so the next render reads the note and runs no model. The render
(`job.ts`, `readPieces`) cuts after the sets are read and lets the
models' memory go (`releaseVision`), stages with readings that carry
their pieces (`stagedSurfaces`; `solidsAtFeet` leaves a thing with a
piece out, so people may stand behind it), downloads the pieces'
pictures with the cast's, and after the narrator's beats adds each
scene's (`piecesDrawn`, `withPieces`): a prop marked `piece`, where it
is in the picture at its size, over the people standing behind it and
the props ending on the floor behind it, under what rests on it or
stands in front of it (a crouching person or a small bag it would
mostly hide, `PERSON_SHOWN_LEAST`, `PROP_HIDDEN_MOST`, stays over it); a
scene nobody stands behind it in has none, and a Short's band none. The
renderer (`compositions/stage.tsx`) grades each person and prop with the
cast's light and a piece with the set's grade only (`castGradeOf(tint,
1)` under a kept tint, no ambient, no shadow), so a piece is the set's
picture where it stands, by day and at night. The models are files in
the server's image (the Dockerfile's `vision` stage runs
`scripts/fetch-vision-models.sh`, which checks each against its sha256;
`VISION_MODELS_DIR=/app/models/vision`; `onnxruntime-node` is a
dependency of the API, its CUDA libraries never downloaded,
`ONNXRUNTIME_NODE_INSTALL=skip`).

Paper gaps (KI-725, SW-057, SW-062, SW-065, SW-087). A cast drawing is painted on white paper
and keyed out from its edge, so paper the drawing encloses (between an
arm and the body, inside a bag's handle, between legs joined at the
feet, between a helicopter's skids) stays opaque white over the set.
`findPaperGaps` (`@docengine/providers/vision`, `vision/gaps.ts`)
clears a near-white region that passes one of four tests
(`PaperTest`, recorded as the region's `clearedBy`; SW-062, SW-087). Far as the
paper (version 1's only test): nothing transparent lies just across the
ink round it (`OUTSIDE_MAX`); hardly anything near-white lies round it
(`RING_WHITE_MAX`, 8% of the opaque pixels 3 to 10 pixels off: a stair's
steps, a box's faces and a shirt's two sides have their other pieces
there); the depth model (Depth Anything V2 Small, reading the drawing
back on its paper at `GAPS_DEPTH_SIDE`, 952 pixels on its longer side)
reads it at least as far away as the paper (`threshold`, 1); it reads
further away than nearly everything round it (from the furthest tenth,
`FAR_MIN`, 0.3 of the way to the paper); and just under the head, where
a white collar shows (`UNDER_HEAD_TOP`, a head width down from the
figure's top, measured as `pose-scale.ts` measures it), the bar is
`UNDER_HEAD_FACTOR` (1.2) times as high. Paper-white: a region the
colour of the paper the drawings are painted on (its channels on average
at most `PAPER_TINT_MAX`, 0.4, apart, and its least channel on average
at least `PAPER_LEAST_MIN`, 252.8), with nothing transparent across its
ink and at most `PAPER_RING_WHITE_MAX` (20%) near-white round it, is
cleared at a lower bar: `PAPER_DEPTH` (0.55) of the way to the paper,
`PAPER_DEPTH_UNDER_HEAD` (1) just under the head, and `FAR_MIN` from the
furthest tenth. Thin edge: a region with a little of the outside across
thin ink (at most `EDGE_OUTSIDE_MAX`, 10%: a balance scale's chains, a
door pushed open), purer white still (`EDGE_TINT_MAX` 0.3,
`EDGE_LEAST_MIN` 253) and read well past those bars (`EDGE_DEPTH` 0.9,
`EDGE_DEPTH_UNDER_HEAD` 1.1, `EDGE_FAR_MIN` 0.75). Row (KI-826, version
3): a region passing the paper-white test's colour and ring, not just
under the head and read at least `ROW_DEPTH` (0.05) of the way to the
paper, is cleared where it is one of three such in a row (`inARow`: alike
in size by `ROW_AREA` and `ROW_SIDE`, middles in a line by `ROW_LINE`,
evenly spaced by `ROW_STEP` and `ROW_REACH`), as a ladder's rungs and a
cage's bars are; a region another test cleared counts towards a row. The
tests' structure and colour are pixel work: a drawing with no region left
after them runs no model. A cleared region is made transparent and the
ink's anti-aliased edge round it un-matted from the white.
`drawingGapsOf` (`stage/paper-gaps.ts`)
reads a drawing once: the cleared copy and a note of the reading are
kept in the channel's library (`library/channels/{id}/gaps/`), the note
named from the drawing's storage key and `PAPER_GAPS_VERSION`, so the
next render reads the note and runs no model; the drawing itself is
never changed. The render (`job.ts`, `withoutPaperGaps`) passes every
character, pose and prop drawing it fetches through it (not a MOCK
picture), draws the cleared copy, says on its progress line what was
cleared (`paperGapsNote`, step `gaps`) and lets the model's memory go; a
drawing that cannot be read is drawn as it is.

The gap reader (SW-065; off unless `ANIMATION_GAP_READER_MODEL` names a
model, and never with a MOCK AI provider). `findPaperGaps` takes an
optional `reader` (`GapReader`): after the local tests it asks about the
regions they left white that are enclosed (`EDGE_OUTSIDE_MAX`) and at
least `readerMinArea` (600 px of a drawing 950 px long), the largest
first, `GAP_COLOURS.length` (6) to a question and at most `readerMax`
(12) a drawing. A question is one JPEG (`questionPicture`): the drawing
on white twice, side by side, as drawn and with the asked regions filled
with flat colours, at most 1568 px on its longer side. The answer gives
each colour a verdict, GAP, THING or UNSURE; a GAP is cleared
(`clearedBy: 'reader'`), anything else and no answer leave the region as
it is. `stage/gap-reader.ts` holds the call: the prompt, the answer's
schema (`GapReaderOutput`), `askGapReader` (one ledgered `generateObject`
under the task `animation.gap-reader`, effort medium) and its spending
guard. `GapReaderBudget` makes a call only where its estimate, with the
reader's calls in flight and what its finished calls cost on the ledger
(`renderSpendOnTask`), stays within `GAP_READER_SHARE` (15%) of the
render's ceiling, and where the ceiling has room for it beside what the
render's estimate says the rest of the render still needs
(`restOwedUsd`); the estimate is held from before anything is awaited
until the call's cost is on record, so calls side by side cannot count
on the same room. `drawingGapsOf` records in the drawing's note that a
reader read it through (`reader: { v, asked, gaps }`, the reader's
version): with a reader on, a note without that mark is read again once;
a drawing with a question unanswered is left unmarked and asked about by
a later render. With or without a reader, `findPaperGaps` gives the
drawing's `lead`: the highest `depth` of the regions a reader would be
asked about (`READER_LEAD_FLOOR`, -1, for one the depth model did not
read; null where there are none), kept in the note (`DrawingGaps.lead`,
an older note giving the floor), with `readBy`, the version of the
reader that read the drawing through. A render's files go through
`readCastGaps` (`stage/paper-gaps.ts`, SW-091) in two passes: every
drawing read once without the reader, one at a time, and every file that
draws it placed; then, where a reader is on, the drawings it has not
read through, highest lead first (`readerOrder`), `GAP_READER_POOL` (4)
at a time (`eachInPool`, `stage/pool.ts`), each file placed again as the
reader read it. The depth model's map of each drawing to be asked about
is kept from the first pass for the second (one run a drawing); a
reading that fails in the second pass leaves the first's. So a reader's
share of the ceiling goes first to the drawings likeliest to hold paper.
The render logs each drawing's verdicts by region, counts each drawing
once as it was last read (`gapsTally`, `job.ts`), and adds to its
progress line what the reader was asked, what it called paper, and any
questions not put for want of room.

Who is never shown (KI-728, SW-058). The art director's answer
(`ArtDirectionOutput.unseen`, `direction.ts`) lists the story's real
private people whom the story picks out as one particular person and
whose faces were never published, each with its reason (`UNSEEN_RULE`,
in every channel's art direction prompt). `checkCastPlan` keeps those
that can be one (a CHARACTER subject that is not fiction, not the
presenter and not a REAL_GROUP) as the plan's `unseen`
(`UnseenPerson`: the subject, its name, the reason, and the cast keys
kept off screen for them: a character the art director gave them anyway,
refused, and the library's drawings of them, by the key their name gives
or by their name); it derives no character for them, and a shot whose
only people are unseen gets its object prop as a shot without people
does. `unseenOf(plan)` (`plan.ts`) gives the subjects and the keys:
`stageFromChoreography` drops an actor playing one of them or wearing
one of the keys, `checkNewCast` refuses a new character under such a key
or for such a subject, and `simpleStaging` and `storyPeople` never cast
them. The choreographer's brief lists them once (`planBrief`, a `NEVER
SHOWN` line with `NEVER_SHOWN_STAGING`) and marks them on each shot about
them (`shotBrief`); the look judge's batch prompt names them, a figure
viewers would take for one of them a `WHO:` defect (`unseenLookLine`).
A derived plan (no art director call) has none. Every decision is a note
of the plan, so the render's report carries it.

A set painted again (KI-788). A set's reading records the picture it
was read from (`from`, its storage key): `storedSurfaces` reuses it only
for that picture, and within a render a set whose picture changes (the
cast review's redraws) has its light, feet, corner and reading measured
again (`readSurfaces`).

A plain picture foot carried down (KI-783). A floor drawn at the foot of
its picture (story 1's depot basement, feet at 0.93 of it) stands its
people low on screen, and no camera looked below its picture. Where the
picture ends in plain paper (`footOf`, `stage/surfaces.ts`: its bottom 2%
as the stage shows it, cover-fitted to the frame, one colour with no
channel spreading more than 2 of 255; the colour of its very edge),
read with the set's light (`job.ts`; the look bench the same), the scene
builder works out per place how far its scenes' cameras would look below
the picture to frame their people where the staging put them (`feetOf`
in `build.ts`, from `toSetScale`'s `past`); from 0.005 on, it carries the
foot down that far and 0.02 more, at most 0.2 of the frame
(`RENDER_LIMITS.stage.maxFoot`), on every scene of the place
(`StageSet.foot`, in the paper's colour as `set.colour`). The renderer
draws it under the picture, and the grade and the frame-wide effects
over it (`compositions/stage.tsx`, `effects.tsx`); the render-spec check
(`cameraRoomOf`) lets a camera look that far down and no further, never
sideways or up; every later camera move (keeping everyone in view,
punch-ins, the narrator's corner, `presenterRoom`, the line shifts) may
look as far. The same read measures the set's light from the lower
two-thirds' own pixels as shown (`ambientOf`, KI-784).

### Directing rules from story 1's hand-made cut (CUT-2)

CUT-1 re-directed story 1 by hand from render 4's drawings; what it kept is
now code or prompt (SW-052):
- `stage/places.ts` reads each set as a room or not (`isRoom`, its name
  and description) and each prop's vehicle kind (`largeKindOf`), once per
  render (`placesOf`, `job.ts`; the look bench the same). The scene
  builder (`build.ts`, option `places`) drops a vehicle prop from a room
  and one its set's picture already has (`vehiclesThatFit`; since KI-803
  by the picture's reading where it was read, else by the words it is
  painted from, `vehicleInPicture`), then
  stands each person where they last stood in that place
  (`keepBlocking`; the map of places to blocking is carried across the
  render's scenes, `blockingAfter`), then spaces them (STAGE-1b). KI-698,
  KI-700.
- The drawing prompts (`cast/prompts.ts`): a base drawing carries nothing
  (`EMPTY_HANDED`); a pose that sits or works at furniture is drawn with
  it (`furnitureOf`). QA 1.10 and re-check 1.1 name a person on air.
  KI-699, KI-701. Re-check 1.3 asks an approved base drawing what it holds
  or carries (`carries`; reasons `CARRIES_PREFIX`); its retry is told only
  that the hands are empty (`CARRIES_RETRY`, `carryReason`: the asset QA's
  "carries two boxes" too); a pose checked under 1.2 is not asked again
  (`RECHECK_POSES_SAME`, `recheckOwed` by kind); a base drawing marked
  only for what it holds whose redraw fails keeps its picture
  (`carryRedraw`). The staging prompt (staging-5) says the base drawing
  stands empty-handed (`EMPTY_HANDED_BASE`), so a held thing is a pose.
- The prompts: one set per place of the action (art direction 1.5,
  `PLACE_FOLLOWS_ACTION_RULE`), the event staged with the story's people
  and `DIRECTOR_RULES` (choreography 2.8), the look judge's re-staging
  (1.8). People channels only. KI-697.

### Continuity at a cut within one place (KI-740)

Render 4 cut from a room with someone in it to the same room without them,
popped everyone in again at each cut and turned people round where someone
new came on beside them. The scene builder (`build.ts`, option `places`)
now looks at the next scene's staging as it stages each one
(`stage/places.ts`):
- `alreadyHere`: an entrance by someone still standing in the place when
  its last shot ended is made 'here' from the first frame: a pop-up or a
  walk-on, at the cut or later in the shot (KI-815, SW-077: a later one
  had them vanish at the cut and come on again), opening in the pose and
  facing they came on in, with no hop from before it (`onFromTheCut`:
  what the shot staged for them before their entrance was never seen).
  Whoever walked off before the cut keeps their entrance. It says when
  the shot has each of those it keeps on come on (`cues`: their
  entrance's time), and `keepPosing` takes the pose they come on in then
  (KI-818, SW-080: a beat the choreographer timed by a word).
- `leaveBeforeCut`: whoever the next shot of the place does not open on
  walks off before the cut (`LEAVE_MS` 750 before it, or `SEEN_MS` 400
  after their last action but at least `LEAVE_MIN_MS` 600 before it), out
  the side with fewer people in the way, standing up first from a seated,
  kneeling or crouching pose; a late exit is brought forward (KI-729);
  with no time, they stay and a note says so. KI-736. The side is
  picked again where everyone stands once spaced (`walkOffSides`, after
  the spacing and before `faceTheAction`, KI-772): picked before the
  spacing, it sent render 4's newspaper reader in SH064 off through both
  robbers. Whoever sets off at the same moment counts as in the way, so
  two who leave together go one each side; a side the choreographer
  chose stays.
- `leaveAfterCut` (the last pass of `buildScenes`, after `keepEdges`,
  KI-792): someone `leaveBeforeCut` found no time for (their last action,
  a shrug or a hop, on the shot's last words), still there at a straight
  cut, drawn once there and not staged by the next shot at all, is still
  there as they were (spot, facing, the pose they ended in) and walks off
  just after the cut, as an actor of their own (`<id>-out`, 'here' from
  the first frame): `SEEN_MS` after their last action counted across the
  cut, `LEAVE_STEP_MS` (100 ms) after it at the soonest, `LEAVE_AFTER_MS`
  (1 s) at the latest and over `LEAVE_MIN_MS` before the shot's end;
  standing up first from a seated, kneeling or crouching pose (their base
  drawing, where the render has it) and turning to the way they go as
  they set off, `TURN_FROM` after the cut at the soonest. Of their ways
  (`afterCutWays`: the nearer side, then the other, each from its soonest
  in 100 ms steps) the first that is clear is taken: no closer to anyone
  on with them than the overlap rule (`spacingFaults`), their walk
  passing no one and no one's walk on or off passing them (`passes`, as
  `waysClear` plays a walk, which also catches two drawings swapping sides
  between two frames), and clear of the narrator's corner and the room
  kept for the narrator's presenter beat (`cornerFrames`, the shot's `keptBoxes`).
  Only where the shot opens with their head in the frame (as the
  continuity check has it): framed away, no one sees them go. With no
  time, no clear way or the stage full (`maxActors`) they vanish at the
  cut, and the scene's notes say why. They are fitted in last so they
  change nothing else of the shot: staged with its own people (the first
  try), they had the spacing move those people, the place's newcomers
  drawn at their size and `keepActorsInFrame` hold them at every camera
  key, which flattened SH002's and SH015's push-ins and changed 16 more of
  story 1's shots. The shot with them is checked as a whole (the render
  contract and `stageIssues`, else it stays as it was) and its longest
  still is measured again. Story 1 rebuilt: 6 people walk off just after
  a cut where they vanished, and nothing else changed. Not covered: a
  person drawn more than once at the cut (copies of one drawing, which
  the plan no longer stages, STAGE-1) and someone the next shot brings
  on again later.
  Since KI-814 (SW-075) the way off is held clear of the narrator's
  corner and the room for his presenter beat as the stage draws the walk
  (`cornerFrames` with the motion style: a walk off by his side slides
  behind him), and one with no clear way off pops away where they stand
  as soon as they may, as one seated does, where that is clear of
  everyone (`clearOf`), rather than vanish at the cut; the scene's notes
  count them (story 1's newspaper reader in the police office, SH015,
  would otherwise walk off behind him).
  Since KI-815 (SW-077) they are fitted in the order that lets most of
  them go (each order of up to `MAX_ORDERED`, 4, is tried: fewest left
  without a way off, then fewest newcomers made to wait, then fewest
  popped away; the order they stood in where those tie), and where
  someone the shot brings on as it opens stands where they would walk, or
  walks on past them, the newcomer comes on a moment later instead, once
  they have gone (`inWayOf`, `roomAt`: the soonest time, `LEAVE_STEP_MS`
  apart, up to `LEAVE_AFTER_MS` + `NEAR_SPOT_MS`), only where nothing of
  the shot is timed by their coming on (`waitsFor`: on for `LEAVE_MIN_MS`
  at least after, no pose but the one they come on in, which comes on
  with them (KI-817), no turn, hop or line of theirs, no thought shown,
  no shape, word or object coming on or moving and no camera move until
  their entrance is done), someone of the shot before only within
  `AT_THE_CUT_MS` of the cut, and their walk on passing no one and not
  the narrator's corner where it did not as staged; the notes count them.
  Since KI-817 (SW-079) they stand with their head where it was at the
  cut (the pose they show, drawn on its own with no sideways move, stands
  that much further over), and a way off is refused only where the two
  drawings, as they are at each moment both stand at their spots (from
  coming on, once there if they walk on, until a little after they set
  off: the spacing's window), are closer than the overlap rule allows,
  and not by someone who stood as close at the cut (there from the first
  frame as the shot before left them: its spacing stood them so). The
  spacing's own measure counts a pose's sideways move both ways, and so
  turned away walks there was room for.
  Since KI-821 (SW-083) the scene's notes also count those of them the
  shot's camera, framed without them, does not hold inside its margin at
  some frame before they set off (`heldShortAt`, each on their own): cut
  at the frame's edge, or nearer it than the margin, for that moment.
  They already set off as soon as the rules allow (`afterCutWays`), and
  framing them would change the shot's own camera, so they are counted,
  not moved.
  Since KI-822 (SW-084) the result also counts (`blocked`) those of them
  who vanish for want of a way off (or of room to pop away) clear of the
  people here and of `clear`. Once every shot is final, `buildScenes`
  offers each shot where the narrator's corner is what left them so (a
  stage of one place, joined by a straight cut, neither a fade nor a dip)
  staged again without `clear` (`CornerAside` in `stage/narrator.ts`, on
  `BuiltScenes.asides`): they walk off by the first clear way, else pop
  away where they stand, or, with `next` where the place's next shot
  (joined by a cut, not itself such a shot) has them back as it opens,
  stay through it, the next shot then opening with them there (`stayKept`,
  with no corner of his to keep). It is offered only where every one of
  them is gone or staying, the shot's own people are as they were, the
  shot is valid (the render contract and `stageIssues`), and walking off
  makes no new out and back at the next cut (`backAtCuts`). `planNarrator`
  steps him aside for it (`leave`, as 'zone'); `narrateOnce` plays it only
  where he is away, replacing the scene's vanish note with the aside's and
  carrying `next` into the following shot.
  Since KI-811 (SW-072) someone the place's next shot (joined to this
  one by a cut, not a dip: `next`) has pop up as it opens (within
  `AT_THE_CUT_MS`) with their head where it was at the cut, on the same
  floor line and at the same size (`SAME_PLACE`), stays through this shot
  instead of walking off: as they were, in the pose they showed at the
  cut, their head where it was, where that is clear of everyone
  (`clearOf`) and of the narrator's corner and this shot's camera never
  cuts them off (`cutOffAt`, at every frame). The next shot has them
  there from its first frame ('here'), taking its own pose and facing as
  it had them pop up, a snap after the cut at the soonest (`thereFrom`:
  not from a seat to standing or the other way round, nor with less than
  `MOVED_POSE_MS` before their next pose, turn, walk off or the shot's
  end, nor over a stage's poses or turns), where none of its people walks
  on or off past them, stands closer to them than the overlap rule allows
  or is cut off by its camera, where none of that was so of them popping
  up. Stayers are placed before the walkers, whose ways are then tried
  around them. `buildScenes` builds the shot both ways and keeps the stay
  only where both shots are as good as with the walk off in all else
  (`asGood`: still for no longer, nothing new under the captions or in
  the narrator's corner, as the stage draws everyone since KI-814, no
  one cut off), everyone who walked off still does (by a side where
  they did, unless they stay: KI-814), and every object of the two shots that came on after the cut,
  growing in (KI-807) or set down (KI-813), still does (`arrivals` run on
  the three shots, read by its `grown`); else they
  walk off, and the notes say why. The next shot's still is measured
  again and its narrator corner follows it. What is left is KI-812:
  since then (SW-074) `walkBackOn` (`stage/places.ts`, after the
  walk-offs, before KI-802's flight guard) takes each person the
  continuity check would find out and back at a straight cut
  (`backAtCuts` in `stage/continuity.ts`: gone off during the place's
  shot just before, popping up where they stand within `AT_THE_CUT_MS`;
  the check's own reading, `standingAtEnd` and `poppingBack`) and walks
  them back on as the shot had them pop up: by the side they went off
  by, else the nearer, else the other; facing their walk, turning to the
  shot's facing as they arrive (`ARRIVE_MS`), their head where the shot
  had it (the builder's `withPoseScales` and `withHeadsKept`, checked at
  every pose). Not one seated, kneeling or crouching; not without room
  (no change of pose or hop on the way, `MOVED_POSE_MS` to arrive before
  their next change, their turn clear of it and of their walk off);
  only by a way passing no one, newly passed by no one, no closer to
  anyone than the overlap rule allows, not newly cut off by the frame
  and not crossing the narrator's corner where popping up did not
  (`walkCornerFrames` in
  `stage/narrator.ts`); and only where `asGood` holds. Otherwise they
  pop up as before, with a note saying why. The shot's longest still is
  measured again and its narrator corner follows it.
  Since KI-823 (SW-085) the note names what blocks them: the people here,
  where every way with room passes someone, or the narrator's corner,
  where a way clear of them crosses it. Once every shot is final,
  `buildScenes` offers each shot where someone pops up for want of a way
  clear of his corner (or of one as good in all else with it kept clear)
  staged again without it (`walkBackOn` without `clear`, `asGood` with no
  corner: a `CornerAside`, as KI-822's, whose notes replace the pop-up
  notes), not where the shot is a KI-822 one or opens with someone a
  KI-822 shot has stay. `planNarrator` steps him aside for it (`leave`);
  `narrateOnce` plays it only where he is away, his reason for stepping
  aside taken from the aside (`why`).
- `noPopIns` (`stage/places.ts`, KI-827, SW-088; once every shot is final
  and the out and back above is done): each person the continuity check
  finds popping up from nothing (`popsIn`) comes on another way where one
  holds, by `comingOn`'s measures, as `walkBackOn`'s do. Within
  `AT_THE_CUT_MS` of the shot's start, or back where they stood as the
  place's last shot ended (`returning`), they are there from its first
  frame (`fromTheCut`: as they come on, their head where the shot had it),
  else they walk on by the nearer side, else the other; later in the shot,
  a walk on first, then there from the first frame. Never there from the
  first frame where the place's last shot showed their spot without them
  (`newAtCut`) or a copy of them goes off before they come on. One
  kneeling, crouching or lying walks on standing (`upright`: their base
  drawing, where the run has it and it stands, the low pose taken as they
  arrive, `ARRIVE_MS`, and held `MOVED_POSE_MS`); one on a seat does not
  walk on. What is left pops up as before, with a note saying why. Where
  that is for want of a way clear of the narrator's corner, or of one as
  good in all else with it kept, `buildScenes` offers the shot staged
  again without the corner (a `CornerAside`, as KI-822's and KI-823's, not
  where the shot already has one or is carried to by one), and
  `planNarrator` steps him aside for it where it may.
- `noPopAways` (`stage/places.ts`, KI-828, SW-089; after `noPopIns`): each
  person the continuity check finds shrinking away to nothing (`popsAway`)
  goes another way where one holds, by `comingOn`'s measures: a walk off
  by the nearer side, else the other (`walkOff`: turning to the way they
  go, set off where the shot had them go or `LEAVE_MIN_MS` before its end,
  a low person standing up in their base drawing, no one walking off from
  a seat), else there to the shot's end (`toTheEnd`); one going within
  `AT_THE_CUT_MS` of the end is kept first. Never kept to the end where
  the cut to the place's next shot would flag them (`flaggedAtCut`: gone
  at it, or moved, grown, posed or turned) or a copy of them comes on
  after. Their head stays where the shot had it until they go. What is
  left shrinks away as before, with a note saying why; where that is for
  want of a way clear of the narrator's corner, or of one as good in all
  else with it kept, the shot is offered without the corner (one
  `CornerAside` with `noPopIns`'s), as above.
- The dip, last (KI-884, SW-137, `dipIn` and `dipOut` in `noPopIns` and
  `noPopAways`): someone new to the place with no way on is there from the
  shot's first frame (`fromTheCut`) and the cut into the shot dips through
  black (`transitionIn: 'dip'`); someone with no way off whom the cut to
  the place's next shot would flag (`PopAway.next`) stays to the end
  (`toTheEnd`) and that cut dips. A move in time, as KI-765's. Tried only
  after every other way, only where the shot stays as good in all else
  (`fits` passes every check), and not where the narrator stepping aside
  would give a way (`aside`: a way blocked only by his corner, or by
  `asGood` with it kept clear, waits for his step aside). A shot the cut
  into now dips is checked again (`comeOn`): whoever popped up again at it
  (KI-812) has the ways on of anyone there before, and KI-812's notes go
  where no one is left popping up. Where the plan keeps him on for a shot
  offered with him stepped aside (KI-757), `buildScenes` stages it again
  for him on with the dips (`CornerAside.stay`: its params, notes, the
  notes they replace, and `dipsNext`, the place's next shot to dip), and
  `narrate` plays that where his corner was not moved (`changed`). Someone
  there from the cut keeps their head within `keptWithin` of where the
  shot had it: twice `SHIFT_NOISE` of their height (the drawings' own
  noise, `withHeadsKept`), or 0.1% of the frame where more.
- `walksOnAndOff` (`stage/walking.ts`, after the spacing, before
  `walkOffSides`, KI-791): someone who pops up or shrinks away where they
  stand in a pose drawn on the move (`onTheMove`: the drawing's key names a
  walk, a jog, a run, a stride or a hurry) walks on or off instead, by the
  frame's nearer side (the other where the narrator's corner is); whoever
  is already standing here at the cut is left as they are. `waysClear`
  turns such a walk back into a pop where it would pass someone, and may
  send a walk off it added by the other side.
- `waysClear` (after `walkOffSides`, before `faceTheAction`, KI-749): no
  one comes on or goes off through someone. Each walk on or off a side
  is played frame by frame as the renderer draws it (`actorMotionAt` in
  `@docengine/render`, which `stage.tsx`'s Actor draws with: the slide
  on its spring, the size of a pop in or a shrink away) against
  everyone else's walks and pops, over the `EXIT_DRAWN_SEC` (1.5 s) a
  walk is drawn for. `passedBy` names whoever, at one height in the
  frame (drawings overlapping up and down by more than `ONE_HEIGHT`, a
  fifth of the shorter), it overlaps inside the frame by more than
  `PASSES` (a fifth of the narrower) beyond what the two overlap
  standing. Such a walk is a pop where they stand instead; a walk off
  the build added (`leaveBeforeCut`'s) goes by the other side where
  that passes no one; the choreographer's side is never turned round
  (it may lead to a door or a vehicle, KI-727). The people are looked at
  again until nothing changes. The camera is not final yet, so the
  whole frame counts (story 1's final cameras showed every crossing the
  frame did). Each walk takes the same time whatever its length, so two
  leaving by one side together slide into each other at the edge and
  both pop (KI-789). A shrink away ('none') moves on the arrive spring
  (`exitSpring`): the cartoon's exit spring overshot past nothing and
  drew the drawing upside down for a few frames. `actorMotionAt` moves
  on `springAt`, the stage springs as Remotion's `spring()` gives them
  (a test holds the two equal on every stage spring, on and between
  frames, at 12 to 60 fps): the API runs it in the staging checks and
  does not install Remotion (its build refuses a runtime import it
  cannot resolve). Story 1 rebuilt: 11 walks off and 5 walks on became
  pops, one walk off went by the other side.
  Nor past the narrator (KI-814, SW-075): he is drawn over the stage, and
  a walk on or off by his side slides behind him, the walker's head and
  shoulders showing over and beside him. `buildScenes` gives `waysClear`
  a `past` test (`walksPastCorner` in `stage/narrator.ts`): whether the
  walk, as the stage draws it, meets what the shot keeps clear for him
  (his corner, or the room for his presenter beat) at a frame where,
  standing at their spot, they would not (`walkCornerFrames`). The camera
  is not final yet and the corner's clearing has not moved anyone, so it
  is measured where the clearing will stand them, with the shot's camera
  as it is then and with the set as it is (zoom 1), either one passing
  it counting; and in every shot, whether or not he ends up on screen in
  it, since where he is on is planned later. Such a walk is a pop where
  they stand; a walk off the build chose goes by the other side where
  that passes no one and not him. The notes name each reason and its KI
  ("through ..." KI-749, "past the narrator's corner" KI-814, "and the
  room for his presenter beat" where the shot keeps one). Story 1
  rebuilt: 22 people walking past his corner in 21 shots, all by the
  left, to none (21 walks became pops; one walk off just after a cut,
  `leaveAfterCut`'s, a pop away).
- `walksAcross` (`stage/walking.ts`, after `waysClear`, before
  `stillWhenStanding`, KI-844, SW-106): someone already standing here at
  the cut whom the shot draws walking (a run of walking poses, then a
  standing one; from the first frame, the walk starts at the cut) walks
  across the floor from where they stood to where the staging would stand
  them, rather than stand where they stood through the shot (story 1's
  robber swung a sledgehammer a third of the frame from the glass
  pyramid). The walk is `StageActor.walk` (`atMs`, `ms`, `from`): the
  renderer slides the drawing from `from` to `x` (`actorXAt`,
  `walkDoneAt`: an even pace, speeding up from a stand and slowing to one
  over `WALK_RAMP_MS`, 0.3 s), and the camera, captions and continuity
  checks read where they are at each time. None under `WALK_MIN` (10% of
  the frame) or `WALK_MIN_MS` (0.6 s), nor faster than `WALK_PACE` (three
  heights a second), nor for a run of walking poses on to their walk off.
  Kept only where it passes no one at their height (`passedAcross`), keeps
  their feet on the floor, adds no overlap and no one in front of the
  action, in the narrator's corner or in a solid thing, and puts no head
  where they end on the set's painted lines (over `HEAD_LINES.over`) that
  was not there where they set off; else the nearest spot within
  `WALK_NEAR` (1 to 6%) that is; else they stand where they stood. They
  face the way they walk and turn to the group as they stop (`facedBy`);
  the place keeps them where they ended.
- `stillWhenStanding` (`stage/walking.ts`, after `waysClear`, before
  `faceTheAction`, KI-791): no one walks on the spot. A pose drawn on the
  move shows only while its person moves (walking on, `ARRIVE_MS`; walking
  off, from setting off); held while they stand it gives way to a standing
  drawing of theirs (`standingFor`): one holding what the walk's key says
  they hold (`walking-with-paper` → `holding-paper`, from the drawings the
  story uses, `posesDrawn`, that the run has), else the standing pose they
  last stood in in the shot, else the next, else their base drawing; never
  a seated or crouching one (`SEATED_POSE`, a measured scale under
  `SEATED`). A stand of `STEP_MS` (0.4 s) or less is the end of a step and
  keeps the walk. A freeze mid-step (`movingAs` 'freeze': a frozen key that
  names a step) is a beat held `FREEZE_MS` (2 s) at most, from its start,
  then they stand in what they do next. The swapped poses lose their scale
  and sideways move (`withPoseScales` and `withHeadsKept` run again after
  it); a pose the same as the one before is dropped unless a turn starts
  it; past `maxPoses` the person is left as they were. Story 1 rebuilt held
  34 walking poses still (48.8 s, in 17 shots) and froze three crew members
  for 3.9 to 6.7 s; now none, in 24 shots changed.
- `heldAtCut` and `keepFacing`: whoever is still there at the cut faces
  the way they faced (the map of places to facings, `facingAfter`, is
  carried like the blocking) and keeps their spot: `spaceActors` weighs
  them `HOLD_WEIGHT` (10,000 since KI-774; at 100 a newcomer far from
  their own place dragged them by up to 1% of the frame) times a
  newcomer and lets newcomers stand either side of them.
- `faceTheAction`: everyone faces the group where they finally stand
  (alone, the frame's middle), turning round where that changes: walking
  on facing the way they walk and turning as they arrive, held people a
  moment in (`TURN_FROM`), people leaving as they set off. A turn is a
  time in the render contract (`StageActor.turns`, strictly ascending;
  the renderer's `facingAt`) and starts a pose, so `withHeadsKept` keeps
  the head in place across it (mirrored).

After the narrator is placed, the job measures what is left on the scenes
as rendered (`stage/continuity.ts`, `continuityFlags`): each stage scene
against the last shot of the same place, straight or across up to
`MAX_CUTAWAYS` (2) shots of other places; VANISH, APPEAR, MOVE (a head
moved `MOVE_MIN`, 1.25% of the frame's width, or three times that where
the zoom changes plainly), TURN and REFRAME (a straight cut only). Each
fault goes on its scene's row and into the 'continuity' check, which is
information only (`INFORMATION_CHECKS`: it never counts in `checksPassed`,
and the judge shows it as INFO). Since KI-762 and KI-763 it also names
SIZE (a person drawn `SIZE_MIN`, 2% of their height, taller or shorter)
and POSE (another pose at the cut). Since KI-801 it also names CROP, the
one kind measured within a shot and not at a cut: someone standing on
stage drawn `CROP_MIN` (1% of the frame) or more past the picture's edge.
Since KI-806 it also names THOUGHT, within a shot too: a thought bubble
up for `THOUGHT_SEEN_MS` (100 ms) or more with its tail trailing to no
one (off every head on stage), or with no one on stage to think it.
Since KI-807 it also names BLINK, within a shot too: an object that
comes on after the shot's first frame at its size, from one frame to
the next (`blinkFlags`, by `blinksIn`; see its section below).
Since KI-808 it also names STACK, within a shot too: two copies of one
drawing still, one over the other, more than half of one hidden, for
half a second or more in the camera's picture (`stackFlags`; see its
section below).
Since KI-809 BLINK also names an object that goes off mid-shot from one
frame to the next in no one's hands (`blinksOut`), and an object drawn at
less than `SEEN_SCALE` of its size is not counted as there.
Since KI-810 who holds what is read only from what a pose's name has in
hand (`heldWords`), and a large thing is in no one's hands, so one that
comes on or goes off from one frame to the next is BLINK, a pose named
for it or not.
Since KI-825 it also names BREATH, within a shot: the camera moving in and
straight back out (or out and back in), each 5% or more, with less than
`holdMs` between (3 s since KI-853; `punchHoldMs`, 1 s, between a snap
in and a snap back out: `breaths` in `camera-pace.ts`); and WHIP at a
straight cut within one place that is no plain change: the shot's first
move, starting within 600 ms of the cut, faster than `paceMs` of its size
(`openingKeepsPace`).
Since KI-865 it also names WOBBLE, within a shot: the camera panning one
way and straight back, each 3% of the frame or more across or up and down
(`minAim`), with less than `holdMs` between; not two pans of snaps only (a
shake), nor a pan back while the zoom goes on the same way (`wobbles` in
`camera-pace.ts`).
Since KI-827 it also names POP, within a shot: someone coming on where
they stand ('none'), their head in the camera's picture as they do
(`popsIn`); not one out and back at a cut within one place (APPEAR) nor
one who stood here as the place's last shot ended and is back where they
stand (VANISH).
Since KI-828 it also names GONE, within a shot: someone going off where
they stand ('none') after they came on and before the shot ends, their
head in the camera's picture as they do (`popsAway`); not one walking off,
nor one there to the shot's end.
Since KI-884 it compares no cut dipped into through black after shots of
other places either: a dip is a move in time there too, as at a straight
cut.

### One place, one picture: the corner, the opening, poses, sizes and room (KI-760 to KI-764, KI-767 to KI-772, KI-774)

With the narrator on, render 4 rebuilt from its own drawings still had 91
faults at cuts within one place among the people the check can tell apart
(22 camera jumps, 15 changes of size, 43 of pose, 10 moves, 1 vanish). The
scene builder now keeps a place's picture and people as they were:
- The opening (KI-761, `openingsFolded` in `stage/framing.ts`, as each
  stage scene is finalized, before the rest of its staging and before the
  scene before it looks at it): a camera key within a snap
  (`STAGE_MOTION.snapMs`, 400 ms) of the first is the framing the shot
  opens on (`openingFolded`: the first key takes it, keeping its own time
  and ease), and a pose within a snap of a person's coming on is the pose
  they come on in (`posesFolded`). Render 4 jumped a frame or a few in at
  45 shots and swapped 97 people's poses there.
- The narrator's corner (KI-760): with a narrator, every stage shot is
  built with his corner clear (`clearedFor`, after the camera is final and
  the captions band clear, before the place remembers anything), whether
  or not he ends up on screen in it, so the next shot of the place starts
  from the cleared one; `BuiltScenes.corners` holds each shot's final
  params as they are. `spaceActors` takes the corner's right edge and
  keeps each person's whole reach out of it, by the corner's own measure
  (`drawnReach`: each drawing at its own size, never narrower than a
  standing figure, where it is drawn, KI-819), so the clearing seldom
  moves anyone. Whoever it does move
  pushes the people to their right on, each no closer than they stood
  (less `PUSH_SLACK`, 0.002) nor than the overlap rule by the drawings'
  reaches where they stood further apart, and no one else moves (KI-769: it
  spread everyone by a standing figure's width, undoing the spacing, and
  moved people in five of render 4's shots who were not in the corner).
  Every check of the corner holds each person where the stage draws them
  (`cornerFrames` with the motion style, KI-814, SW-075: the builder's
  `asGood`, the way off just after a cut, the presenter report's count,
  the planner of his modes, the camera made for a presenter beat). The
  clearing moves only where people stand, so a walk on or off past it is
  settled with the ways on and off (`waysClear`'s `past`).
- The thought bubbles (KI-806, `thoughtsFollow` in `stage/thoughts.ts`):
  right after the corner, each bubble is kept with its thinker, found
  before any pass moved anyone (`thinkersOf`); see its section below.
- The pace (KI-825, SW-086, `steadyCamera` in `stage/camera-pace.ts`,
  applied at the end of `buildPass` once the shot's camera is final): a
  move after a cut within one place takes at least `paceMs` of its size
  (400 ms plus 6 s a share of the frame, the larger of its change of zoom
  and of aim), and the camera holds `holdMs` (3 s since KI-853, SW-115)
  between a move in and one back out, or `punchHoldMs` (1 s) between a
  snap in and a snap back out (a lively cartoon's punch-ins, which read
  as two cuts). A breath is mended, in this order, by one move to where
  the camera ends (where that is a move of its own), one slow move to the
  framing it turned at (where the camera only holds after it), staying on
  that framing, holding off the move back, else leaving out the move it
  would undo. Where the next shot of the place runs on from where this
  one ends (a small change, not across a dip: `runsOn` in `buildPass`), a
  mend that keeps that end goes first among those as good (`keepEnd`), so
  the next shot does not move back across the cut. A first
  move too fast by easing it longer, later, straight on to the next
  framing or part of the way, else by opening the shot on the framing it
  moved to where that is a plain change (a cut in or out), else by holding
  the opening framing. A shot that cut in or out (KI-854) is paced from
  the cut as a carried opening is, never cut straight past it (`cut`).
  Each change is checked as a join is (`asGood` over
  the whole shot) and the one with the fewest pace faults kept; what is
  left goes in the notes.
- The join (KI-760, `joinCut` in `build.ts`): where keeping everyone in
  the frame or the corner clear eased a carried framing again at a
  straight cut within one place, the shot opens on the last one's framing
  and moves on to its own (its next key, or an eased move over 800 or
  400 ms); else the last shot ends on this one's opening framing over its
  last 800 or 400 ms; else both meet on a framing between the two (half,
  a quarter, three quarters of the way) or wider (halfway out to the whole
  set, then the whole set). Each is kept only if it is as good as before,
  frame by frame (`asGood`: valid, nothing in his corner where nothing
  was, no one further out of the picture than before, `heldWorseAt` in
  `motion.ts`, KI-820; nothing under
  the captions that was not, by the cut's own check, `captionHits`; never
  still for longer). The last shot's change is applied after the loop.
  The join is tried where the shot's opening is a small change as staged
  or as built (KI-800: a cut-in staged as a plain change, which keeping
  everyone in frame then eased most of the way back, is a jump like any).
  A closing move counts keys that only hold the framing as rest, so the
  800 ms move is taken where the camera has been still.
  Since KI-825 the join's eases are never faster than that pace
  (`joinEases`), each side it changes is steadied the same way keeping the
  framing it meets on (`steadied`), a closing may retarget the last move
  or cut it short, no join is made where the shot cut in, and only where
  nothing else holds does the last shot still hurry its close or meet, as
  before.
  Since KI-865 a closing that adds a wobble to the last shot's camera (a
  pan there and straight back, `wobbles`) is tried after every closing
  that does not: its last move goes there instead where that holds.
- The same framing (KI-849, SW-110, `FRAMING_CUT.same` in
  `stage/framing.ts`): two framings are the same at a cut only within the
  keys' own rounding at the closest zoom, 0.2% of the frame in zoom and
  in aim (it was 1%). A smaller shift is carried on, joined and counted
  (REFRAME) like any other; the judge's-bench step (`near` in
  `stage/owners.ts`) compares two keys within that rounding with a hair
  to spare, so a camera one rounding apart runs on across the cut.
- The slide (KI-854, SW-116, `plainChange`, `sharedPicture` and
  `continuousFraming` in `stage/framing.ts`): a change of framing at a
  cut within one place is plain where the size changes 30% or more or
  the two framings show at most half the same picture
  (`FRAMING_CUT.maxShared`); a shift alone is not, since the same
  picture slid sideways reads as the camera slipping. Where it is not
  plain, the shot opens on the last shot's framing of the place and
  moves on to its own (`how: 'carried'`), or cuts in or out from it,
  1.4 times tighter or wider with the aim kept on the set (`plainCut`,
  `FRAMING_CUT.cutRatio`, `how: 'cut'`), whichever is the smaller change
  from the shot's own opening (`framingChange`). A shot that cuts in or
  out moves on to its own framing at a camera's pace from the cut, as a
  carried opening does (`cutOpened` in `buildPass`, `steadyCamera`'s
  `cut`, which keeps the cut rather than cutting straight past it); only
  a carried opening takes a flight's pull-back, and the join starts from
  the opening as carried or cut.
- Out of a short shot (KI-879, SHORT-1, `FRAMING_CUT.shortSeenMs` and
  `framingAfter`'s `seenMs` in `stage/framing.ts`): a shot seen for under
  2 s (its length less a dip's fade through black at either end,
  `TRANSITION_MS`) is short (`LastFraming.short`). The next shot of the
  same place opens on its framing and moves on to its own, however plainly
  its opening would change it: never a plain change, never cut in or out
  (`plainCut` is not tried), and the joined cut takes it as a small
  change. Story 1's seventh render dipped into a seated person seen for
  0.94 s and cut wide 1.3 s after the dip began; the person jumped across
  the frame and shrank by a third, and the owner saw them flick.
- The breath after the owners' floors (KI-855, `ownersAtTheirFloors` in
  `stage/owners.ts`): the step that stands someone on a floor of their
  own runs after the build and may ease a camera key; a stage shot it
  changed that now moves in and back out more often than it did is
  mended as the build mends one (`steadyCamera`), each try kept only
  where it keeps the shot's opening and, where the next shot of the place
  runs on from this one's end, that end; the keys valid, no stage issue,
  and keeping everyone in the frame moving no key.
- The owner who comes on at the cut (KI-856, SW-117, `onAtTheCut` and
  `standing` in `stage/owners.ts`): on the main floor, an owner coming on
  within `AT_THE_CUT_MS` of the cut, by a side or popping up, who neither
  goes off again nor walks across the floor, is there from the first frame
  (`onFromTheCut` in `stage/places.ts`), in their first drawing that is
  not a walk, and stands behind their floor with the set's other shots of
  them. Where the place's shot just before showed that spot without them
  (the check's APPEAR), `ownersAtTheirFloors` dips the cut, a move in
  time, after shots of other places too (KI-884), where it left them as
  staged before. No camera is joined, nor its end kept, across a cut that
  now dips.
- The pose (KI-762, `keepPosing` and `posingAfter` in `stage/places.ts`):
  a place remembers the pose each person ends a shot in; whoever is
  already there at the cut comes on in it, in place of the drawing's base
  pose (the plan's placeholder), or, where the shot opens them on a pose
  of its own, that pose follows a snap after the cut when their next pose
  leaves half a snap; each pose then drawn at its size, the head kept.
  Someone the shot staged to come on later (`alreadyHere`'s `cues`)
  takes it when the shot has them come on, where that is later still,
  leaves half a snap before their next pose and is seen for `SEEN_MS`
  before they walk off (KI-818, SW-080).
- Poses at a viewer's pace (KI-883, HOLD-1, SW-136, `stage/pose-pace.ts`):
  a pass of the scene builder once every camera is final. Where a straight
  cut within one place reframes someone (`reframedAtCut`: the new camera
  shows their head `POSE_PACE.move`, 4% of the frame, or more from where
  the last one did, or shows them `POSE_PACE.size`, 12%, larger or
  smaller) and the pose they were last seen in (KI-762) gives way to the
  shot's own within `POSE_PACE.seenMs` (0.8 s), they take the shot's pose
  at the cut (`posesAtCuts`): one change with the new framing, as any cut
  on action. Where the framing carries on, the pose carries on as before.
  A pose shown for under `seenMs` between two others, none a walk and
  neither it nor the next repeated in the shot (a hammer swung again keeps
  its beat), is held `seenMs`, the next change put back where the pose
  after it still shows as long and a walk does not start sooner; else it
  is left out (`posesHeld`, on stage scenes and the narrator's
  step-asides). Each change is kept only where `asGood` keeps the shot and
  `sameHands` finds the same takes and set-downs done in the same
  drawings. The continuity check names no POSE at a straight cut that
  reframes the person.
- The size (KI-763, `keepSizes` and `sizingAfter`): a place remembers how
  tall each person is drawn there; whoever was there is drawn as tall as
  they were, and a newcomer is scaled as they were (the median of their
  changes) within `ACTOR_HEIGHT` unless staged outside it (a size gag).
  Everyone stands on one floor line, so a height is a size, not a depth.
- The room (KI-764, `posesAhead` and `spaceActors`' `later`): a place's
  people are spaced once, with room for every pose they take in its later
  shots while they stay there (followed through cutaways; a person drawn
  more than once copy by copy, KI-767), since `keepBlocking` keeps their
  spots at its cuts. The spacing measures each drawing as drawn (the
  standing figure's width only for a picture whose shape is unknown), and
  two people held at the cut who do not overlap keep their distance: the
  air is for those being placed. Where there is no room for everyone with
  the poses to come, the shot is spaced by its own poses (`build.ts`, with
  a note): a later shot may move them, but no one stands on anyone.
- As drawn (KI-819, SW-081, `reachesOf` in `stage/spacing.ts`): the
  spacing measures how far each person's drawings reach to each side of
  where they stand. Someone already standing here at the cut keeps the
  way they face, so each of their drawings reaches as it is drawn (a pose
  moved sideways to keep the head in place, that way only); a newcomer,
  who may yet be turned round, as far both ways. The overlap rule allows
  each pair by the further reach of the narrower, as before. `posesAhead`
  reckons each later pose about the head, which a cut within the place
  keeps (KI-817), toward the way the person faces at the end of the shot,
  each faced as the staging will face them in its shot (`facedBy`, the
  rule `faceTheAction` turns people by after the spacing: someone held
  opens the way the shot before left them and turns to the group, no one
  alone or seated through it); a pose shown across a turn counts both
  ways about its head, and someone away for one shot of the place is
  followed into the next. Reckoned both ways from the head, with the head
  both ways from their spot, a later pose had room twice over (story 1's
  seated colleague in the newsroom was stood in a desk). Someone a shot
  has there from its first frame after staying through the cut is drawn,
  pose by pose, where that shot drew them (`drawnAsWas`). The narrator's
  corner, the keep-in-frame rule and the camera's hold box measure each
  drawing where it is drawn too (`drawnReach`, `stage/motion.ts`):
  measured both ways round, they moved again people the spacing had kept
  on their spot (up to 2.5% of the frame in 600 random stories).
- What the camera must hold (KI-820, SW-082, `stage/motion.ts`): one
  measure of a pose's width (`poseHalf`: as wide as its drawing at its
  scale, never narrower than the standing figure, before its sideways
  move) serves the framing (`actorHalfWidth`), the spacing as drawn
  (`drawnReach`) and the hold box (`boxToHoldAt`), and a figure is as
  tall as its pose is drawn; measured two ways, the framing held less
  than the check asked for (story 1's SH015). `heldShortSides` says how
  far a camera falls short of holding whoever is on stage, side by side
  (a side that leaves someone barely in, under a fifth of them inside,
  counts as no further than that; within the framing's rounding, 0.2%
  of the set, as held), and `heldWorseAt` refuses a change of camera
  that leaves anyone further out than before by more than 0.1% of the
  set: each person on stage in both by themself, someone on stage only
  after the change no further out than the shot fell short of holding
  those it had. Every change the build makes to a finished shot's
  camera (`asGood`: the joins, the edge moves, staying rather than
  walking off, the later moves of things) and a presenter beat's room
  (`presenterRoom`) use it; before, a frame a hair short of its margin
  excused any framing of that person, and in a random story a later
  framing left a clerk out of the picture for 3.6 s. Things staged in
  the air are still checked whole or not (`flightsWholeAt`): the framing
  holds the whole place while anything is aloft in the picture, so
  before any later change they are always whole and whole or not is the
  stricter rule. Measured (2026-12-17, no spend): 900 random stories with helicopters hovering, lifting off, landing and crossing (3,446 shots staging a flight, 1,680 push-ins staged, half with the narrator) leave nothing in the air cut in any of 346,137 frames, and the last guard (`flightsKept`) never had to put a camera back.
- The presenter beat's room (KI-760, `narrate` in `stage/narrator.ts`,
  `visitBoxes` in `build.ts`): a presenter beat sets him beside the action,
  and where its shot had to be staged to make room for him
  (`presenterRoom` moved someone or eased the camera), the scenes are
  built again (`NarrateInput.rebuild`, the job's `buildScenes` with
  `rooms`) with the beat's room (`PRESENTER_ROOM`) kept clear as well as
  his corner, in the beat's shot and every shot of its visit to the place
  before it (no more than `MAX_CUTAWAYS` shots of other places between
  each, as the continuity check pairs them). Since KI-814 (SW-075) a room
  whose staging leaves someone walking on or off past it while he stands
  in it says so in its notes (staging moves only where people stand), so
  the scenes are built again with it kept clear, where `waysClear` makes
  that walk a pop where they stand. A shot after the beat keeps
  his corner only: its people stand where they stood. He is planned once
  over copies of the rows to find such beats (the sets' lines left out),
  the scenes built again (at most `ROOM_REBUILDS`, twice), and he is
  planned over them; the scenes built again are kept only where every
  shot he is on screen in still has his corner clear, and the render's
  rows and stills are then theirs. A shot whose people do not all fit
  beside the room keeps his corner only and is spaced beside that; at a
  join, the shot cut from is held to what it keeps clear itself
  (`JoinOpts.lastCorner`).
- The cuts beside a room the camera makes (KI-800, `presenterRoom`,
  `joinRoomCut` and `planModes` in `stage/narrator.ts`): where no staging
  fits, a beat's room is made by the camera, eased a little toward the
  set's left over the beat. That move is never faster than a snap beside a
  cut: a beat that starts within a snap of its shot's start opens the shot
  on the beat's framing, and one that ends within a snap of its end holds
  it to the end. Since KI-853 one that would ease back out within
  `holdMs` of easing in holds it to the end too where that is as good (the
  camera breathing otherwise), else eases out as before. The eased shot
  then stands on another framing than the
  shots of its place either side, so as soon as a room is made the two
  cuts beside it are joined with the builder's own join
  (`NarrateInput.join`, the job's `joinCut`), under one more rule
  (`JoinOpts.holds`): no shot's camera changes on a frame where he is out
  of his corner, since a beat's room and a pop-up's place were measured
  with the camera as it was. A shot changed so says which cut and why on
  its row (`ModePlan.params`: `how: 'joined'` where it has no room of its
  own, the notes in `joins`), and a room made later in a shot the plan has
  already changed is made in the shot as planned (`ModePlanInput.room`'s
  `current`). Where neither side may move, or the framing under him would
  cut someone off in the shot beside it, the cut stays a small change and
  the continuity check counts it (REFRAME).
- The camera's room holds everyone (KI-801, `presenterRoom`): the camera
  that makes a beat's room looks as far left as its zoom allows, and only
  that makes room, so it ends short of the set's right edge (14% short at
  zoom 1.16) and, at the shot's own height, above the feet of people
  standing at the floor line from zoom 1.12. It is kept to the rule every
  other camera change is kept to (`heldWorseAt`, `stage/motion.ts`):
  at each zoom it tries the shot's own height, then a height slid down or
  up to hold whoever is on stage while it is eased in (`boxToHoldAt`,
  `slideToHold`: the keep-in-frame rule's own box, each figure where it
  is drawn since KI-819, and slide, within the
  zoom's room and the set's carried-down foot), and a framing that leaves
  anyone, at any frame it is eased on, further out of the picture than
  the shot's own camera does there is refused (KI-820: before, one the
  shot held a hair short of its margin could be left out). Each person is tested on their own: someone the shot
  already leaves out of the picture keeps no beat away, and excuses
  nothing for the others. Where no zoom up to `PRESENTER_CAMERA.maxZoom`
  does, the shot has no room and the planner tries another line. The
  shot's note says when the camera looks down or up for it.

Render 4 rebuilt with these: 4 faults among the people the check can tell
apart; 107 corners clear and none blocked, as before. With its 5
presenter beats staged shot by shot, 8; with their rooms kept through
their visits, the same 4. Story 1 rebuilt as the system stages it now had
2 camera jumps left at such cuts (the newsroom's beat, whose room the
camera makes, and a cut-in eased back); with KI-800, none.

Copies of one drawing (KI-767, `copiesMatched`, `copiesNew` in
`stage/places.ts`): two or more people drawn from one drawing in a shot
(render 4's masked men, G4S staff and helicopter crews; KI-690 ended this
for new renders) are told apart by where they stand.
- The place's memories hold a list per person, one entry per copy, left
  to right (`Blocking`: spot and head; `Facing`; `Posing`), of the copies
  still there at the shot's end (one who walks off has left).
- A shot's copies are matched to the remembered ones left to right, the
  order-keeping way that moves them least (`matchInOrder`, a small
  dynamic programme; an earlier spot wins a tie; one copy and one spot
  always match). `keepBlocking`, `keepFacing` and `keepPosing` put each
  copy where, facing and in the pose the copy it is was.
- A copy left over is new to the place (`copiesNew`): it keeps its
  entrance (`alreadyHere`) and is not held (`heldAtCut`), so the spacing
  moves it rather than the people kept. Of a shot's copies, those the
  next shot of the place does not open on, by the same matching, walk off
  before the cut (`leaveBeforeCut`), and `posesAhead` follows each copy
  into the place's later shots the same way.

The spacing around people held at the cut (KI-767, `layoutIn` in
`stage/spacing.ts`): two held people who overlap are moved apart only to
the overlap rule's least and `AIR` (all the air moved render 4's pilot in
the dock 3% of the frame for a judge's gavel a few shots on), and where a
newcomer's air beside someone held would move them, the layout is tried
again without that air and kept if it moves the held less (a second
helicopter crewman coming on between an officer and the first moved the
officer 3%).

Turns kept clear of the people beside (KI-768, `turnsKeptClear` in
`stage/spacing.ts`, run after `withHeadsKept`): everyone turns to the
action after the spacing (`faceTheAction`), and a turn moves the drawing
under the head so the head stays still, a move the spacing never measured
(render 4's officer in SH103 reached 1.2% of the frame into the newspaper
reader beside them). At each turn the drawing pivots between keeping the
head (the move so far) and a plain flip (its middle where it was just
before the turn): of that range, the point nearest the head that keeps it
within the overlap rule beside everyone on stage with it until its next
turn, measured with each drawing's real width at every change of pose,
turn and entrance in that time; where no point does, the one that leaves
its excess even on both sides, so a turn is never further into anyone
than either end would be. It goes twice over the shot's people, so two
who turn see where the other ended. Since KI-819 (SW-081) it keeps clear,
too, of the room the spacing keeps beside each of the others for the
poses they take in the place's later shots: a turn swung into it left two
closer than the next shot of the place allows, whose spacing moved both at
its cut.

Only people on stage together are kept apart (KI-771, `onTogether` and
`nearestApart` in `stage/spacing.ts`): the spacing used to space
everyone in a shot as if all were on at once, so render 4's SH058, where
two robbers leave the vault before a member of staff comes in, needed
more room than the frame had and no one was spaced (a robber stood 9.3%
of the frame past the overlap rule into the member of staff beside
them). Each person is at their spot from their entrance (`NEAR_SPOT_MS`,
200 ms, after it for a walk-on from a side) to that long after they set
off to leave; two people meet if those times overlap, and only those
who meet are kept apart. The overlap count takes neighbours who meet
with no one between who meets both. Where everyone in a free stretch
meets everyone, the layout is the chain solve as before (`nearest`);
otherwise it is the same weighted least squares with each meeting pair's
gap and each person's own bounds, solved exactly by an active-set method
(`nearestApart`), which gives the chain's answer when everyone meets.
Two who never meet may stand on one spot.

Room for people who join later (KI-774, `buildScenes` in `build.ts`,
`movedHere` and `standWhereNeeded` in `stage/places.ts`): a person's
spot in a place is set in their first shot of it, where nothing knows
who joins them later, so a later shot with newcomers and too little room
beside them moved them at its cut. The scene builder builds the story
once, notes each person a shot of a place moved at its cut (standing
there when it opened, drawn once, remembered by one spot, the head moved
`SPOT_MOVED`, 0.2% of the frame, or more), and builds it again with each
of them standing from their first shot of the place where that shot
needed them, their first pose's head on the spot (`standWhereNeeded`,
after `keepBlocking`, with a note). A spot once found is kept (the first
shot to need it decides), up to `SPOT_PASSES` (3) builds, each kept only
if it moves people less at such cuts. Someone who walked off and comes
back may come back anywhere: no one saw them stand still. Where there is
no room for everyone within the overlap rule even with the shot's own
poses, the spacing squeezes them evenly (`squeeze` in `spaceActors`):
the least overlap past `MAX_OVERLAP` that lets everyone in, found to a
quarter of a per cent of the narrower drawing and held alike by every
pair, never past `MOST_OVERLAP` (35%), with a note naming how far; past
that the shot is left as staged. Least overlap comes before least
movement, so a squeeze can move someone held at the cut (KI-775).

Render 4 rebuilt with all of these and its 5 presenter beats (no spend):
138 faults before, 20 after (10 VANISH, 9 MOVE, 1 POSE), all but 4 among
copies; among people the check can tell apart 4, the two moves 1.7% and
1.4% of the frame, where they were 18.5% and 11.4%; no one stacked on one
spot; 107 corners clear and none blocked. With the turns kept clear
(KI-768) the faults stay at 20, and the pairs reaching past the overlap
rule as drawn go from 5 to 4: SH103's gone, one of SH044's 8.9% to 4.9%,
SH044's other and SH058's where there is no room for everyone, and
SH068's, which the narrator corner's clearing made by spreading people
by a standing figure's width (KI-769, now 0.3%: the spacing's overlap
share of a reach that includes a pose's sideways move, KI-770). With only
people on stage together kept apart (KI-771), SH058's 9.3% is gone and
the faults go from 20 to 21 (a copy's head moves 1.6% at one cut), and
SH058's two robbers, crouching face to face, are 1.5% past the rule
(KI-770, and keeping people in frame by a standing figure's width,
KI-773). With the walk-off sides picked where everyone stands (KI-772)
the system's walk-offs cross no one (8 did) and nothing else changes.
With room for people who join later (KI-774), nine people in seven shots
stand from their first shot where a later one needs them, SH044 is
squeezed evenly (its two pairs 0.9% of the frame past the rule, were
4.9% and 10.4%), a masked man's move at SH031 to SH123 goes from 7.0% to
2.2% and the pilot's 1.7% at SH030 to SH031 is gone; the faults stay at
21, one a 16.0% move of the phone analyst at SH043 to SH044, where the
narrator's presenter beat in SH043 keeps him right of its room and the
two masked men need him left of it (KI-775).
What is left: heads that move under `MOVE_MIN`, that share (KI-770), the
frame's measure (KI-773), a presenter beat's room (KI-775) and a place's
light at such cuts (KI-765). Its objects and its light are followed since
(below).

### A place's objects at a cut (KI-766, KI-776)

`stage/prop-cuts.ts`. The choreographer times a prop's keys by words,
and a prop is hidden before its first key, so a prop keyed on a shot's
first word came on a few frames after the cut (render 4: 58 of 63 props,
26 to 385 ms in). `propsFolded`, run in `openingsFolded` with the
camera and the first poses (KI-761), brings a prop whose first key comes
within `PROP_OPENING_MS` (a snap, 400 ms) of the start to the first
frame, where that key has it; one that moves on waits there until its
first key. Not one riding a shape, one in a shape that comes on later,
one someone is drawn holding until then (`heldBetween`: a pose named for
it, as "carrying two boxes"), nor one thrown in from outside the frame.

Each shot's props were staged on their own, so an object left in a place
was gone in its next shot of it unless the choreographer staged it again.
The scene builder remembers each place's last shot as built
(`lastShots`); `objectsLeft` is what it leaves there: every prop on the
stage at its last moment inside the picture, not riding a shape nor in an
open one, nor shrunk away (an insert card leaves nothing). In the place's
next shot, once the people at the cut are posed, `objectsKept`:

- a prop of the shot within `SAME_SPOT` (5% of the frame) of where an
  object of its drawing was left is that object: there from the first
  frame however late its first key, unless someone holds it until then
  or it comes with a shape;
- at a straight cut, an object the shot does not stage at all is carried
  on where it was left (`kept1`, `kept2`…), from the first frame to the
  last, unless someone in the shot takes it up (`taken`: a pose named for
  it that they neither came on with nor held when the last shot ended),
  the shot stages one like it elsewhere (it may have been moved: the
  shot decides), it is a part of the set (`piece`), it would not rest
  there (`propIssues`, where the channel grounds its props) or the
  stage's props are full. After a cutaway nothing is carried: someone
  may have taken it meanwhile, as people may have left.

An object carried on is the place's, not the shot's. It is appended after
the shot's own props (a place remembers its resting props by their order,
`keepInPlace`) and drawn behind them, except in front of one much larger
set down over it (`drawnAt`, `MUCH_LARGER` 1.5 times its drawn area:
render 4's water cannon, set down where the decoy boxes were left), and
never in front of the people (no further forward than a resting prop).
The captions' check does not count it (`isChecked`: the shot did not
stage it, and staging the shot again could not move it, so it never
raises the paid 'captions' re-stage), and a prop of the shot's moved out
from under the captions avoids it only while a spot clear of it is left.
The continuity check (`stage/continuity.ts`) also compares objects at a
cut within one place: VANISH (not in the new shot, or gone at the cut and
back later), APPEAR (there from the first frame, not there when the shot
before ended) and MOVE, information only like the rest. Since KI-807
such an object comes on a beat after the cut, growing in, and APPEAR
counts what is left (below).

Render 4 rebuilt (no spend): 40 objects in 24 shots carried on (the
boxes at the hangar door, the helicopter and the bag on the roof, the
sacks of cash left in the counting centre, the calendar on the desk);
objects vanishing at cuts within one place 33 to 4; 58 props in 34 shots
from the first frame; people, captions and corners unchanged. A prop has
no end time, so an object taken up, broken or carried off during a shot
stays until the cut (KI-777).

### A place's light through a visit (KI-765)

`stage/light.ts`, with the words in `cast/prompts.ts`. A graded channel
shows a time of day as a tint over the stage (the grade, under the pops).
Each shot's tint came from its own words, so a place's light changed at
straight cuts within it: render 4's hangar was lit warm in SH001, night
blue in SH002 and SH003 and warm again from SH004, its storyboard's
"pre-dawn blue wash" read as dawn and some of its shots' words as night.

The words (`namedLight`): pre-dawn ("pre-dawn", "before dawn", "small
hours") is a light of its own, graded as story 1's hand-made cut graded
it (`#3d4f9e` at 0.55, lighter than the night's 0.8, so people still
read); daylight named ("midday", "morning", "daytime", "neutral wash") is
told from no light named, and a wash named by its colour alone ("a warm
cream wash") names none, the storyboard giving it to shots of every time;
words inside a longer light's are that light's ("dawn" in "pre-dawn");
where the words name a change of light, the light it settles in counts
("shifting dawn to midday": daylight) unless that is all they name.

"Early morning" the same words call dark blue ("a dark blue early-morning
wash") is pre-dawn, not dawn (KI-845, SW-105, `DARK_BLUE`): story 1's roof
at 5:21 was graded a warm dawn half an hour before the hangar's pre-dawn.
A dark blue the light changes from does not count, and "dawn" or "sunrise"
named outright keep their light.

The planner gives each stage scene of a graded channel without dramatic
light the light its shot names (`PlannedScene.light`); History &
Economics' plain tints are as they were. The scene builder, once the sets
are dressed (`withSets`: a scene may stand in a borrowed set), lights each
visit to a place, its shots one after another (`lightsKept`):

- a shot that names no light takes the visit's: the light its shots name,
  or, first back after at most `LIGHT_CUTAWAY` (2) shots of other places,
  the place's light as it was left there;
- one that names another light of the same time (`SAME_TIME`: night and
  pre-dawn, night and candlelight, pre-dawn and dawn, dawn and daylight)
  takes the visit's too, the place's as it was left first back after
  such a cutaway;
- one that names a light of another time is a move in time within the
  place: it is lit as its words say, and the cut into it dips through
  black (`transitionIn: 'dip'`; the render spec dips the shot before it
  out and it in, over `transitionMs`, through the style's background).

A cut to another place marks a move in time already, so a place visited
again later is lit as its own shots say. The simple staging kept behind a
scene is lit the same. At a dip the builder carries neither the camera
(`continuousFraming`) nor the joined cut (`joinCut`) into the shot, and
no one need walk off before it (`leaveBeforeCut`); the objects left there
stay (`objectsKept`: render 4's decoy boxes wait at the hangar door from
before dawn to the water cannon at one in the afternoon). The continuity
check and the narrator's place runs treat a dip as before (not compared;
one run). The look judge is told the light of the grade a scene carries
(`gradedLight`, `lightOfTint`), its place's through the visit, and
pre-dawn is among its times of day.

Render 4 rebuilt (no spend): the hangar pre-dawn from SH001 to SH010 (was
dawn, night, dawn and plain), the counting centre pre-dawn from SH054 to
SH068, "The sun came up" (SH020) at dawn where it was night, and four
dips, each a move in time within a place: SH020, SH069 ("And they
waited"), SH076 (the rewind to the night the helicopter was stolen) and
SH101 ("Around one in the afternoon"). Two gaps: one moment can be two
times of day in two places, where the storyboard names them so (the
robbery's roof "dawn", its hangar "pre-dawn": KI-778), and a move in
time named only by the narration ("That July") is a straight cut, the
storyboard's own transitions being unused (KI-779).

One moment of the story is lit alike across places (KI-778, SW-111). The
builder reads the clock times the narration names in the sentences heard
over each scene (`clocksIn`, the sentences from `sentencesOver` in
`stage/aboard.ts`): "five twenty-one in the morning", "eight minutes past
five", "at ten to six", "at five thirty-eight", "half past four", "one in
the afternoon", "six o'clock", "05:50", "5.50 a.m.", "at noon". A bare
hour needs a word that makes it a time ("at", "around") or the half of the
day after it; a count, a year, a span or a thing is not one ("twenty-one
staff", "in 2009", "around five to ten people", "ten minutes to three
hours", "a quick one in the evening"). A visit whose first clock time is
within `MOMENT_MIN` (10 minutes; on a twelve-hour clock unless both name
the half of the day) of the last one the story named before it takes that
scene's light, where the lights its words name up to then are all of that
light's time of day (`SAME_TIME`) and of each other's; a shot that names
another time of day keeps its own, and a place back after a short cutaway
is lit as it was left. Story 1's roof at ten to six (SH109, SH110, named
"dawn") is lit pre-dawn as the hangar at eleven minutes to six (SH045), as
its hand-made cut lit it. One moment the words do not clock ("meanwhile")
is not known, so KI-778 is narrowed, not fixed.

### The narrator through a dip (KI-832, SW-093)

A dip fades the shot out to the style's background and the next in, over
`transitionMs` each way; the narrator is drawn over the scenes
(`NarratorOverlay`, laid over them by `episode.tsx` under the captions,
the grain and the boundary). `episode.tsx` hands him the scenes'
timings, and at each frame the renderer works out how much of the frame
the scenes cover (`pictureCover`, `compositions/timing.ts`: 1 − Π(1 −
opacity) over the scenes on at the frame). At a cut and through a
cross-fade, where the scene beneath stays fully on, that is 1 and he is
drawn as before, with nothing added to the page. Through a dip, or a
fade that meets no overlap, it falls to 0 at the bottom and rises again:
he is drawn through a colour filter that takes each of his colours that
share of the way to the background (`dipTransfer`: an SVG
`feComponentTransfer` in sRGB, cover·x + (1 − cover)·background on each
channel, his alpha kept), so his pixels are what the scenes' are with
him in them, and at 0 he is not drawn (`dipStyle`). His corner alone and
his modes (SW-042) take it alike; his halo, where his window has one,
goes with him. A connective segment's scenes all join by cuts, so it is
drawn as before.

### The sets' lines kept off the narrator (KI-743)

Story 1's cut showed that a set's lines (a table edge, a parapet, a door
frame) ending on the narrator's antenna balls or running along the top of
his head read as a fault. Staging keeps them off him as the cut did by
hand, once his windows and corner actions are planned (`narrate`,
`stage/narrator.ts`, calling `keepLinesOff` in `stage/lines.ts`):
- His outline, frame by frame, is drawn from his own vector files as the
  renderer composes him (`stage/figure.ts`: `narratorFigure`,
  `figureState`, `figureMask`; the overlay's timeline is shared from
  `packages/render/src/compositions/narrator-timeline.ts`). The job reads
  his drawing once and each set's picture once per stored file
  (`readLines`, `readSetPictures`, `stage/job.ts`).
- The score (`stage/tangents.ts`): on a 960x540 working screen, the set's
  edges as the shot's camera shows them, counted where they meet his
  antennae, run along his outline or cross his crown, against limits per
  100 px of his head's width. Every tenth frame he is on screen in counts.
- The camera: the shots of one place joined by cuts that do not plainly
  change the framing (`plainChange`, `stage/framing.ts`) move as one run,
  by the smallest move (at most 4.5% of the frame, or a little closer)
  that brings the score down most. A move never cuts a person or a thing
  more at the frame's edge, puts a head or hands into the captions band,
  brings anyone nearer him or further behind him, or makes a cut within a
  place a jump (the later of two runs that would is left as it was).
- His corner: each run of shots (a dissolve joins one too) has him stand
  where the score is lowest, up to 1.2% of the width right and from 1% up
  to 4% down (`narrator.places`), at a price for moving at all. He never
  changes his place at a cut where he stands still in his corner either
  side (KI-831, SW-092: on screen, in his corner and moving less than 4 px
  of the working screen a frame); only at a cut he is away at, out of his
  corner at or on his way into or out of it at, where the step is not
  seen. A short run with nothing scored stands as the solve has him
  wherever he is seen at a cut either side of it.
- A render builds its scenes several times: what each run came to is kept
  for the render (`LinesMemo`) and used again while its shots, their
  timing, the framing either side and his drawing at every frame scored
  are unchanged.
- Each moved shot's notes say what moved and why; the job's narrator
  progress line gives the totals (frames scored, shots' cameras moved,
  the score before and after, his places, the cuts he kept his place
  at). Without his drawing the check is off, and without a set's picture
  its shots are not scored; either is a warning in the log, never a
  failed render.

### People's heads kept off the sets' lines (KI-829, SW-090)

Story 1's reviewers saw the hangar crew in a "propeller hat" (the painted
helicopter's tail rotor on a worker's crown), a register on a cashier's
cap and a corkboard framing an officer's head: a line of the set running
along the top of a head or ending at it reads as the person wearing it.
KI-743 keeps the lines off the narrator by moving the camera; for
everyone else the build counts such heads and moves whom it may
(`stage/heads.ts`):
- Each drawing's head outline (`headShapeOf`, `stage/pose-scale.ts`,
  measured with the pose sizes, `poseShapes` in `stage/job.ts`): the
  head's disc as the pose sizing finds it and the figure's edge round it
  on 41 rays from straight up to 120° either side, with where each ray
  meets the figure again (an arm raised beside the head).
- The contact (`headContact`, `personContact`): each set's edges as the
  stage draws the whole set on KI-743's working screen, the camera at
  rest (`headFieldOf` in the job, read with the narrator's set pictures).
  A band just outside the outline, from 1.5 px out, 0.45 of the head's
  radius deep, and stopping where the figure comes back: round the crown
  (within 70° of straight up) any edge in it counts, down the sides only
  one running along the outline. A person's share is weighed by how long
  each pose is held (300 ms or more), mirrored with them; 12% or more is
  on the lines.
- The move (`headsClear`, from `buildScenes` once everyone stands and
  faces where they will): someone new to the place with their head on the
  lines stands 1% to 6% of the frame aside where that takes at least
  half of it off and costs less than it takes off (what is left, what is
  put on those making room, and how far all move), alone or with up to
  three beside them making room, none of whom has their head put on the
  lines. Each move must keep what the spacing keeps (`movesKept`: the
  order, the floor's stretch, nothing the spacing counts made worse, no
  one brought nearer anyone on with them, or anyone here at the end of
  the place's shot before, than `AIR`). Not those here at the cut, those
  a later shot needs where they stand, or anyone seated; and nowhere the
  spacing squeezed them or found no room for them all. The place keeps
  them where they now stand.
- The report (`headsOnLines`, `headsCheck`): each move a note on its
  shot's row, each head left a note on its scene's row, and the render's
  'heads' check, information only (`INFORMATION_CHECKS`).

Story 1 as the plan stages it (no spend): heads on the lines 37 in 32
shots to 28 in 27, the continuity check unchanged; the hangar crew are
counted, not moved (no stretch of floor clear of the rotor wide enough
for them).

### Nothing barely in the frame (KI-748, KI-750)

Story 1's reviewers marked things the frame's edge cut to a sliver: a
helicopter's nose and the tip of its blade at a hangar shot's edge, the top
of a bag at the frame's foot, a strip of the court's dock. Render 4 rebuilt
showed the roof's painted helicopter as a sliver at the top right of three
shots. Once every camera is final, the scene builder brings each such thing
in or out (`keepEdges`, `stage/edges.ts`, at the end of `buildScenes`):
- The rule (`EDGE`): a thing is at least a fifth inside the frame, across
  the edge that cuts it (a fifth of the frame for a thing bigger than the
  frame), or wholly out of it, whenever it is so for at least half a
  second (a thing the camera passes on its way is not counted). A shot is
  looked at every 50 ms.
- What counts (`setThings`): the set's own pictures of things as its
  reading has them (the vehicles painted in it, the solid things where its
  people stand, by their foot since their top is not read, and the pieces
  cut from it), and the props at rest (not riding a shape, not cut from the
  set, not on their way across: a throw or a walk crosses the edge as it
  should). People are kept whole already (`keepActorsInFrame`).
- A painted vehicle is read twice over (prompt
  `animation-set-surfaces-clear-1.4-2026-12-11`): `x0`-`x1` is the stretch
  of its body (its blades, wings and anything sticking out of it left out),
  `box` all of it as drawn. It is in by its body (`seen`): with any of it
  in the frame, a fifth of its body is, so a blade's tip alone at the edge
  is barely in. A box that is a speck or does not hold the body (within
  0.05) falls back to the body's stretch and the picture's whole height
  (`vehicleBox`). A set with vehicles read before 1.4 is read again once
  (`storedSurfaces`).
- The fix: the camera of the run of shots the thing is in (the shots of one
  place joined by cuts that keep the framing; the cuts stay as they were)
  aims a little to one side (up to 7.5% of the set) or up or down (up to
  3%), comes up to 8% closer or draws up to a sixth back, over the whole
  run or over the camera keys around the thing barely in, never turning
  back where it did not. No move is more than 15% of the frame at the
  run's closest zoom (a zoom's change counts half). Of the moves that leave
  nothing else barely in, the one leaving least barely in is taken, then
  the one leaving least short of a quarter in (or out), then the smallest;
  at most 1000 are checked shot by shot.
- Each moved shot is checked as moved (`asGood`, `stage/build.ts`): no one
  further out of the picture (KI-820), nothing in the narrator's corner (and his presenter beat's room
  where it was kept) or under the captions band that was not, still for no
  longer, never past the set's edges, and a cut within one place that
  plainly changed the framing still does. Where no move does, the shot
  stays as it was, with a note saying what is barely in.
- The corner first (KI-750): the edge pass comes after the corner's
  clearing and keeps the corner as cleared. The sets' lines kept off the
  narrator (`keepLinesOff`, KI-743) move cameras after it: none of their
  moves leaves a thing barely in that was not, or longer (`things`,
  `stage/lines.ts`).
- Story 1 rebuilt from render 4's drawings (no spend): 94.5 s of things
  barely in over 36 shots before, 10.8 s over 6 after (two blade tips for
  about a second, two helicopters a sixth in, a desk behind the narrator
  and a strip of the dock for 0.6 s). The build takes about 3 s longer, and
  a render builds up to three times.
- The presenter beat's room (KI-750): his presenter beats are planned
  after the scenes are built, so the room one makes (`presenterRoom`,
  `stage/narrator.ts`) is checked as the build's own passes are. Its
  staging never stands someone in front of the middle of a vehicle painted
  in the set or of a large object who was not (`movedInFront`,
  `stage/spacing.ts`): moving people right of his room as usual undoes the
  spacing that kept them off it (KI-696), so they are spaced right of it
  off those middles where there is room (`stagedClearOf`, as for the solid
  things at their feet, KI-709), else the camera eases, else the planner
  tries another line. Neither its staging nor the camera's ease leaves a
  thing barely in that was not, or for longer (`newSlivers`,
  `stage/edges.ts`, with the set's things as the edge pass has them): a
  staging that would (its camera eased so the room stays clear) is not
  used, and the camera looks a little closer, the thing out. Story 1
  rebuilt: its beats' rooms are as they were.
- The notes name a thing of the set as its reading does ("the crates on
  the left"), or as the set's ("the set's helicopter").

### The build checks its own work (SYS-1, SYS-3: KI-793 to KI-797, KI-799, KI-801)

After story 1 was staged end to end by the system and watched, each class of
fault seen got a check any story's build runs, a fix the build makes by
itself where one is safe, and a count on the report where it is not
(SW-060, SW-061, SW-063 to SW-069). No rule names a story, a place
or a drawing.

- Who a drawing plays (KI-793, SW-060, `subjectsPlayed` in `stage/plan.ts`):
  the art director lists whom each character also plays, the choreographer
  is told, and a cast person standing among people it plays none of is
  dropped and the shot staged again. A shot with no person of its own the
  video shows takes anyone of the story only where it is a telling
  (`toldThroughAnyone`: an absence, a legend, competing versions, a
  document, and in a shot naming no person of the story a source it
  presents, `citesSource`: SOURCE_SHOWN, "according to", "attributed");
  any other, about someone never shown (even with its source held up)
  or naming no one, takes only people who play no one (`shotPeopleOf`
  gives it an empty set: KI-833, SW-094).
- A second member of a group (KI-834, SW-095, `secondMembersOf` in
  `stage/plan.ts`): a person of the plan staged twice in a shot of a group
  they play, with no other member to play the repeat, gets one: drawn as
  one single person of the group in the first's clothes in another shade,
  or reused from the library, at most 3 a render in the 8 poses its
  repeats use most; the report's 'groups' check counts the scenes it plays
  and the repeats still left out.
- Kept back from a danger (KI-835, SW-096, `stage/danger.ts`): a prop the
  choreographer marks "danger" (then in every scene of the render that
  does not mark it false), or one its name or description calls a bomb, an
  explosive, a fire or a gas leak, keeps everyone not handling it
  `clearOf` it while it is on stage: `keptFromDanger` in the plan, on
  their side or the other, a calm pose made a wary one; `keptBackAsBuilt`
  in the scene builder after the place's spots, at the set's scale; each
  faces it (`facingDanger`). The report's 'danger' check counts who is
  left near or calm beside one.
- As built (KI-850, SW-112, `stage/danger.ts`): a copy of a render's
  danger the builder carries into a later shot of the place is one there
  too (`dangerAsBuilt`), unless the plan staged that thing there and did
  not call it one; whoever plays a subject named a handler (the
  storyboard's "the bomb technicians") handles it
  (`PlannedScene.handlers`). A drawing within `LIKE_BASE` of its
  person's base drawing by outline (`outlinesApart`,
  `stage/pose-scale.ts`) reads calm whatever its name (`calmAsDrawn`);
  the builder makes each watcher's calm standing pose the most telling
  wary drawing they have that is not, no wider than `WARY_ROOM` times
  their widest in the shot (`waryAsBuilt`: theirs in the shot, then the
  story's, then the cast's), and the check counts who is left so.
-  Walking on beside one (KI-851, SW-113): one low as they come on walks
  on standing (KI-827), or stands up to walk off (KI-828), in the wary
  drawing they hold beside a danger (`waryStandIns`, picked as `waryPick`
  picks), not their base drawing; the builder asks it of each shot with a
  danger (`standFor`).
- Well back from it (KI-860, SW-121): the builder keeps watchers
  `DANGER_CLEAR` (0.75 of the frame, at `dangerScale`) from a danger, the
  plan `STAGING_CLEAR` (0.3); the spacing after the keep-back keeps them
  out of each danger's clearance (`dangerZones`), as out of a solid thing
  at their feet, giving way where a handler stands (`except`), half as
  far then not at all where there is no room (noted), and the heads pass
  keeps them out of it. A step on the spot is a beat (`FREEZE_MS`, 1 s),
  then they stand in their wary drawing (`standIn`).
- Out of its place (KI-863, SW-124, `clearedOut`): with a danger lying
  in a shot's place from its opening, each watcher the shot does not need
  is left out before the keep-back, with their thought bubbles; the plan
  says whom it needs (`PlannedScene.named`: named by its narration as
  `namedIn` reads it, speaking in it, or the guide). With none left, none
  is counted kept back or wary; the check counts those left out. No way
  on or off by a side passes a danger for those keeping away from it
  (`walksPastDanger`, `ComeOnOpts.past`); a hop during a walk on moves to
  the arrival, as noPopIns's last way (`hopsAside`).
- Within reach (KI-861, SW-122, `stage/reach.ts`): a take (KI-809) or
  set-down (KI-813) is measured from the person's middle to the thing's
  near edge in their heights (`reachOf`; out beyond `TAKE_REACH` 0.6, or
  wholly past `REACH_UP` 1.2 over or `REACH_DOWN` 0.2 under their feet);
  copies set down side by side reach on from the nearest (`handsOn`).
  The builder walks a taker over first where there is time and a walking
  drawing (`walksToTake`, after the walks across), else leaves the thing
  where it is, they having their own (`leftOutOfReach`, after the
  narrator's corner); REACH counts the rest.
- A place as the story left it (KI-836, SW-097, `stage/state.ts`): a
  lasting change the narration tells to a part its set names
  (`changesHeard`, strictly: never a legend, a question or a change only
  meant) stages the place's shots from the change on in another picture of
  it (`placesAfter`, at most `AFTER_SETS_MAX`), painted from the approved
  picture before the change and held to it (`afterSetPrompt`;
  `samePlaceChecks` in `cast/same-place.ts`); the stage takes it as its
  place (`placeOfAfter`). The report's 'state' check counts the changes
  and any shot left as it was.
- The thing the shot is about (KI-837, SW-098, `stage/framed.ts`): a large
  thing standing still on stage that the words over the shot name by kind
  (`thingsAbout`) is marked `held` (`markHeld`); the camera holds it whole
  as it holds the people (`keepActorsInFrame`, `heldBox`), no later change
  of camera cuts it further (`heldWorseAt`, the narrator corner's
  clearing), and the continuity check counts one left cut (CROP, by its
  name).
- One particular thing, one drawing (KI-838, SW-099, `stage/kinds.ts`):
  the storyboard's own things of a large kind are picked out among their
  kind by their words (`storyThings`), and a drawing is the one its words
  pick out, itself where its name is a particular one, or none
  (`drawingThing`). Where a shot's words (else its storyboard) name the
  kind in no way that may be the staged thing (`wrongThing`), the drawing
  of the thing meant stands in, else one that is no particular thing, else
  the prop is left out; the plan draws the story's own things another of
  their kind would stand in for (`kindDrawingsFor`, at most
  `KIND_DRAWINGS_MAX`), and the 'kinds' check counts the scenes swapped
  and left out.
- One drawing, one party (KI-839, SW-100, `twoParties` in
  `stage/direction.ts`): two people of the story the research cast as
  different members, both groups or both single people, are two parties;
  `checkCastPlan` drops a second party from a character's `alsoPlays` with
  a note, and the subject gets drawings of its own. One person and a group
  may be one drawing.
- People on a map (KI-840, SW-101, `withMaps` and `MAP_STAND` in
  `stage/set-scale.ts`): a set painted as a map or named one
  (`isMapPicture`; `placesWith`'s `maps`) is read by every step of the
  scene builder as one floor: its people small figures, the staging's
  adult 0.18 of the frame tall, feet at 0.66 above the captions, the
  camera at the staging's own zooms. A map with nobody on it is as staged.
- Nobody on a map (KI-864, SW-125, `offTheMap` in `stage/off-map.ts`), in
  place of the small figures: on a set read as a map the builder leaves
  its people off before the scene is laid at its set's scale, with their
  tailed thought bubbles and what those hold, and what they carry (a thing
  moving with someone within `HANDLER_REACH`); what marks the place stays
  as staged. A map room read with a floor keeps its people.
- At their own floor (KI-841, SW-102, `ownersAtTheirFloors` in
  `stage/owners.ts`): a raised floor named as someone's ("the judge's
  raised bench", `ownedFloors`) is its owners'; in a scene on the main
  floor they stand on it behind its front (`cutFront` in
  `stage/pieces.ts`, drawn over them), at its scale, their head and
  shoulders over it in every drawing, one height for the whole set; the
  camera eased to keep everyone in, alike across a continuous cut.
- The man or the woman the story says (KI-842, SW-103, `stage/sex.ts`):
  where the plan's words make a reused person a man or a woman
  (`personSexOf`), the render's re-check is told a claim about their base
  drawing (`sexClaims`, `SEX_CLAIMS`), once per drawing (`sexChecked` on
  its QA record); where it holds, the drawing is drawn again in the same
  render from the plan's words (`planSpec`), once, and kept as it was
  where no redraw passes (`keeps`). A woman whose face the words hide is
  not asked.
- Tall things at their height, and once (KI-843, SW-104, `KINDS` in
  `stage/scale.ts`, `holdsStanding` in `stage/prop-cuts.ts`): a ladder, a
  stepladder, a lamp post, a flagpole, an easel or a coat stand is a large
  kind, sized by its kind against a person; a drawing of someone with a
  large thing in their hands is not shown while the shot shows it standing
  (`withoutOffModel` in `stage/build.ts`, once KI-803 has stood the large
  things), another drawing of theirs held in its place.
- Seated in one drawing (KI-794, SW-061, `seatedThrough` in
  `stage/seated.ts`): a person who sits in a place sits in one seated
  drawing there, on one chair, all through their time in it, or stands
  there throughout.
- Back at the cut (KI-795, `stage/places.ts`): someone the choreographer
  sends off whom the next shot of the same place opens on (within
  `AT_THE_CUT_MS`, 0.6 s) stays to the cut. The continuity check
  (`stage/continuity.ts`) counts someone gone and back at a straight cut.
- Off the model (KI-796, KI-726, `stage/pose-scale.ts`): a pose is sized
  by its head against its person's reference drawing (`referenceOf`: the
  base, unless most of the person's drawings are built unlike it), by the
  middle of three measures of the head. A pose whose head is `OFF_MODEL`
  (1.25) times too large for its body, or that much too small, is not
  shown where another drawing of the same person in the shot holds them
  the same way; else it is shown and the report says it wants drawing
  again.
- The head over paper (KI-857, SW-118, `headDiscOfPicture` in
  `stage/pose-scale.ts`): a head's disc more than `HEAD_PAPER` (5%)
  paper white (the paper-gap finder's near-white) is found again with
  the paper clear, and that disc sizes the pose, is its head's outline
  and places it across the picture. One found again under half the
  first's size, or with its middle out of the first's rows, is not the
  head (a face left unpainted); the first stands.
- The way on the move (KI-858, SW-119, `stage/heading.ts`): each person's
  drawing on the move (`movingAs` 'walk', not going backwards) is measured
  as it is fetched. Standing on one foot (feet on the ground `ONE_FOOT`,
  12% of its height, across or less), it heads the way that foot is from
  the middle of its head, by `LEAD` (3%) or more; one heading left is
  mirrored (`headedRight`), so it heads right as the stage takes every
  drawing to, and is sized, placed and rendered mirrored. Both feet down,
  the foot under the head, or a walk backwards: left as drawn.
- Walking on and off in stride (KI-859, SW-120, `walksInStride` and
  `walkFor` in `stage/walking.ts`): someone walking on or off by a side in
  a standing drawing takes a walking drawing of theirs the story uses
  while they move (arriving: `ARRIVE_MS`; going: to the shot's end), one
  naming no way of its own and holding what the standing drawing holds.
  The scene builder walks people so in each shot's staging and again once
  every way on and off is final; anyone left gliding is noted and counted
  by the continuity check (`GLIDE`, asked for with `glides`).
- At a walking pace (KI-862, SW-123, `sideWalkOffAt` and `sideWalkOnAt`
  in `render/compositions/stage-motion.ts`): a walk on or off by a side
  is a paced walk, not a spring: setting off over `WALK_RAMP_MS`, then an
  even pace, over in `SIDE_WALK_MS` (700 ms); a walk on is the walk off
  mirrored. A walk by the top or bottom and a pop keep their springs. The
  builder times side walks by it (`ARRIVE_MS`, `LEAVE_MIN_MS`, and
  `nearSpotMs`: at or off their spot `NEAR_SPOT_WALK_MS` after setting
  off). Just after a cut, walks off come before a pop away, each clear
  and then with newcomers waiting; a walk on with no room before the
  person's next change sets off earlier, from the cut at the soonest.
- Objects after a cutaway (KI-797, `objectsKept` and `stillThere` in
  `stage/prop-cuts.ts`): after at most `MAX_CUTAWAYS` scenes elsewhere, an
  object left in a place is still there unless the story showed it
  elsewhere meanwhile, or the people who stood by it have gone and it
  could be carried.
- Shots left empty (KI-799, SW-064, `stage/empty.ts`): `leftEmpty` is true
  of a stage scene in which something of the story (a person, an object
  that is not a piece of the set, a pop, a shape) is in the picture for
  less than `STORY_MIN_SHARE` (half) of it, measured on the scenes as
  built. `narrateOnce` (`stage/narrator.ts`) finds them and hands them to
  both planners: `planNarrator` takes no optional step-aside in one, and
  `planModes` places `emptyShotBeats` before any other moment: a presenter
  moment for each run of empty shots inside one window, from the first cut
  to the last, in the presenting pose, with a spring from and to his
  corner or a slide at a window's edge. They are not counted against the
  profile's presenter beats; no action of his is placed in one. The
  presenter report carries `emptyShots` (`AnimationPresenterReport`), the
  shot's row says whether he presents it, and the presenter check's detail
  gives both numbers.
- The look judge's word on the narrator (KI-889, SW-142,
  `stage/narrator.ts`, `stage/job.ts`): a look note is his when it carries
  the label "NARRATOR:" anywhere (`labelledNarratorIssue`), or when it
  names him, says he covers something and does not call him fine, in a
  scene scored under `NARRATOR_COVERS_BELOW` (6, the rubric's "must be
  fixed") (`coveringNarratorIssue`). `lookAwayScenes` gives the scenes he
  is on screen in that such a note marks; the job adds them to `lookAway`
  after the first look and again after the second (none a third time),
  builds again, and notes each round's step-asides (`lookAwayNote`). His
  notes are not the story's (`storyIssues`). `planNarrator` takes the
  reason 'look' in no shot left empty (he presents it) and holds none
  over one (KI-757).
- A shot's first frame drawn before it is taken (KI-890, SW-143,
  `usePreload` in `render/compositions/images.ts`): a stage scene (and the
  title flash) holds its first frame (delayRender) until its pictures are
  loaded and decoded, and ends the hold in a layout effect of the commit
  that draws with them, after its children's, where each `<Img>` has taken
  its own hold until it has decoded. So Remotion takes no frame with a
  scene's pictures missing (the bare set colour). `preload.int.test.ts`
  checks it on real tools (`preload.fixture.tsx`: a guard on
  `remotion_renderReady` looks at every scene on the page whenever a frame
  is marked ready).
- A map shot with nobody on it is the narrator's (KI-891, SW-144,
  `bareMaps` in `stage/off-map.ts`): the scene builder names the stage
  scenes it shows on a map (`BuiltScenes.maps`, a set read as MAP_STAND);
  `narrate` takes those with no actor as his to present, the same large
  presenter beat as a shot left empty (KI-799), and notes each row
  (`BARE_MAP_NOTE`); the report's emptyShots counts only shots left empty.
  The job leaves the people rule on a map shot out of both re-staging
  rounds (`mendable`, `mapsKeptNote` in `stage/staging.ts`); the final
  check passes it where he presents it.
- No room beside the large objects: in front of them, not in each other
  (KI-892, SW-145, `inFront` and `IN_FRONT_SHARES` in `stage/spacing.ts`):
  where the spacing finds no room for everyone beside the large objects'
  middles even squeezed to MOST_OVERLAP, and two people stand in each
  other, it keeps them clear of only the objects' very middles (the middle
  quarter), then of none of them, within the overlap rule or squeezed as
  before, left to right as they stood, and notes the row. The scene
  builder asks for it only after every other way has no room (the later
  shots' poses, this shot's own, the solid things and dangers giving way,
  squeezed), so every shot that had room is spaced as before.
- The staging rules before the video (KI-882, SW-135, `stage/staging.ts`,
  `stage/job.ts`): a channel with staging rules checks the shots as built
  before anything is drawn and sends what breaks one back to the
  choreographer once (`precheck`, from the brief with the reasons). What
  still breaks one after that is sent once more (`precheck2`,
  `againFixes`), told that the staging it was given broke the rule
  (`STILL_BROKEN_NOTE`). In both rounds a shot keeps its new staging only
  where it breaks no more of the rules than the staging it had
  (`rulesBroken`, `brokenMore`, the `worse` guard in `restage`); otherwise
  it keeps the old one. Each round's calls are steps of their own, under
  the ceiling, through the batch service where the render uses it. After
  the render, the people check passes a shot the narrator presents
  (`stagingChecks`' `presented`, from the narrator plan's
  `modes.presented`) and names it.
- No two people over each other (APART-1, KI-885, SW-138,
  `stage/apart.ts`): `peopleOver` looks at a shot every `APART_STEP_MS`
  (100 ms) and places each person's drawing where the stage draws it
  (`actorMotionAt`, the pose at its size, `poseShiftOf` with their facing,
  each drawing's own shape where it is known). Two in one row (feet within
  half the smaller one's height) over more than `APART_SHARE` (the
  spacing's `MOST_OVERLAP`, 35%) of the narrower drawing for `APART_MS`
  (500 ms) or more break the staging rule `apart`. `stagingProblems` sends
  such a shot back in both rounds with `apartReason` (who, by how much,
  when, and the fix); `stagingChecks` fails what is left
  (`ANIMATION_STAGING_CHECKS`, the Judge's `STAGING_RULE_WORDS`).
- A story's cast kept (KEEP-1, KI-886, SW-139, `stage/keep.ts`, `direct`
  in `stage/job.ts`): the settled cast plan is saved for the project
  (`keptCastKey`, `saveKeptCast`) unless the render is a sample or MOCK,
  or the plan was derived. `direct` loads it first; where it fits the
  staged shots and their subjects (`keptFits`) it is taken as it is
  (`asReused`: reused exactly where the library holds the item approved)
  and no `direct` step runs. Otherwise the story's cast so far
  (`storyCastOfPlan` of the kept plan, else `lastRenderCast`: the finished
  render `ANIMATION_KEEP_CAST_FROM` names where it is one of the
  project's, else the newest of its last three with people or places,
  through `storyCastOfRender`) goes into the art director's prompt
  (`storyCastBrief`, `art-direction-1.9`), and `withStoryCast` holds the
  checked answer to it: the same people for the same subjects, the same
  places for the same shots, the same things by name, the cast within
  `MAX_PLAN_CHARACTERS`.
- What the words point at (KI-881, POINT-1, `POINTING_RULE` in
  `stage/prompts.ts`, `staging-13`): the choreographer is told that what
  the narration points at ("look at that billion", "this van") is on stage
  on its word, an amount as the thing counted and never as a written
  figure; the director's review (`direct-review-2`) scores a scene whose
  words point at something not on stage as confusing and names the object
  in its notes.
- The spring and the band (`modeFrames` in
  `compositions/narrator-modes.ts`): a frame of a spring between two of
  his sizes keeps left by what takes his art out of the captions' band in
  the pose that frame shows, never further than its two ends keep out
  themselves. The planner's tally and the renderer read the same frames.
- His moves and the cuts (KI-852, SW-114): `momentMoves`
  (`compositions/narrator-modes.ts`) gives each move the renderer draws
  for a moment of his (his corner's going and coming, his way in, his way
  out, a punch's shake) as its own span of frames; `movesAtCut`
  (`stage/narrator.ts`) names each cut one meets, inside it or within
  `ACTION_CUT_GAP_MS` of it, other than at its ends. `planModes` starts a
  presenter beat, a pop or a peek whose way in meets one on it, ends one
  whose way out meets one on it, and does not make one it cannot clear; a
  slide at a window's edge that would meet one is left to the profile's
  return. The tally's `atCut` counts what is left; the presenter check
  fails on any.
- Cut off by the frame (KI-801, `cutOffAt` in `stage/motion.ts`,
  `cropFlags` in `stage/continuity.ts`): every camera change of the build
  is made to hold everyone on stage with a margin, so a person cut by the
  picture's edge is a fault whatever made it. The continuity check
  measures each person standing on stage at every frame of their shot, on
  the pose they show as it is drawn (its picture's shape, its scale and
  its sideways move, no margin), and names CROP where they are
  `CROP_MIN` (1% of the frame) or more past an edge: each person once, at
  their worst, with the side, the share and for how long. Someone walking
  off just after a cut (KI-792) is not counted here (the scene's notes
  count those the shot leaves at the frame's edge before they go: KI-821,
  SW-083), and a walk on or off is measured from where the person
  stands, not on the way. The job passes
  the pictures' shapes (`ContinuityOptions.aspect`); without them a
  figure's usual width is used.
- Nothing blinks into the picture (KI-807, SW-068, `arrivals` in
  `stage/arrivals.ts`): an object new at a cut within one place, or one
  that comes on mid-shot, grows in; what is left is APPEAR or BLINK. See
  its section below.
- Copies side by side (KI-808, SW-069, `copiesApart` in
  `stage/copies.ts`): two copies of one drawing that would rest one over
  the other stand side by side, in the builder and in the narrator
  corner's clearing; what is left is STACK. See its section below.
- An object stays until someone takes it up (KI-809, SW-070, `takersOf`
  in `stage/prop-cuts.ts`): an object a place's last shot left is there in
  its next shot until the first moment someone is drawn holding one like
  it, then in their hands; one someone brings on is theirs. See its
  section below.
- A pose's name read for what is in hand (KI-810, SW-071, `heldWords` in
  `stage/prop-cuts.ts`): only a thing a pose's name has in their hands
  counts as held, not one they point at, look at, stand on or go into;
  a large thing is in no one's hands. See the section on objects staying.
- Back where they stood at the next cut (KI-811, SW-072, `leaveAfterCut`
  with `next` in `stage/places.ts`): someone the place's next shot has
  back where they stood as it opens stays through the shot between
  instead of walking off and popping up again, where that is as good in
  all else and costs no one else's walk off or an object's growing in;
  what is left is APPEAR (out and back, KI-812).
- Back on rather than out and back (KI-812, SW-074, `walkBackOn` in
  `stage/places.ts`): where that stay is not open or not as good,
  someone who went off in the place's shot before walks back on as the
  next opens rather than pop up again where they stand, by a way clear
  of the people here and of the narrator's corner; what is left is
  APPEAR, with the reason in the notes.
- One someone in the shot has (KI-813, SW-073, `whoseAtCut` in
  `stage/arrivals.ts`): an object new at a cut that someone in the shot
  has from the moment they are first seen comes on whole as they let go
  of it, where it was staged; where they keep theirs it is left (APPEAR);
  one only taken up later grows in. See the section on things blinking
  in.
- No walk behind the narrator (KI-814, SW-075, `waysClear` with `past`
  in `stage/places.ts`, `walksPastCorner` and `cornerFrames` with the
  motion style in `stage/narrator.ts`): a walk on or off by a side that
  would pass what the shot keeps clear for him, his corner or the room
  for his presenter beat, is a pop where they stand (a walk off the
  build chose goes by the other side where that is clear), and every
  check of his corner holds each person where the stage draws them; a
  walk left by him is counted on the presenter report (its overlaps)
  and fails its check. See `waysClear` above.
- No one vanishing at a cut for the order they go in or a newcomer in
  their way (KI-815, SW-077, `alreadyHere`, `onFromTheCut` and
  `leaveAfterCut` in `stage/places.ts`): someone still here whom the
  next shot brings on again later is there from its first frame, and
  those walking off just after the cut go in the order that lets most of
  them go, a newcomer in their way coming on once they have gone; what
  is left is VANISH, with the reason in the notes.
- No one vanishing at a cut for want of a way off clear of the narrator's
  corner (KI-822, SW-084, `CornerAside` from `buildScenes`, `leave` in
  `planNarrator`, both in `stage/narrator.ts` and `stage/build.ts`): such
  a shot is offered staged without his corner, and the plan steps him
  aside for it ('zone') where that leaves him away for no lone shot of
  its place (held to the nearer change of place, KI-757) and for no run
  longer than `maxAwayMs`, never in an empty shot (KI-799); it is played
  so only where he is away, and the job's continuity check reads the
  shots as played (`narrated.final`). What is left is VANISH, with the
  reason in the notes.
- No one out and back at a cut for want of a way back on clear of the
  narrator's corner (KI-823, SW-085, the same `CornerAside` and `leave`):
  such a shot is offered with them walking back on, his corner no longer
  kept clear, and played so only where the plan steps him aside for it.
  What is left is APPEAR, with the reason in the notes.
- No one popping up from nothing (KI-827, SW-088, `noPopIns` in
  `stage/places.ts`, POP in `stage/continuity.ts`): someone a shot brings
  on where they stand is there from the cut where that is their entrance,
  else walks on by a way clear of the people here and of the narrator's
  corner (standing, where they kneel, crouch or lie, taking that pose as
  they arrive); where only his corner is in the way, the shot is offered
  with him stepped aside. Else, last, one new to the place is there from
  the first frame and the cut into the shot dips through black, a move in
  time, also where the plan keeps him on (KI-884, `CornerAside.stay`).
  What is left is POP, with the reason in the notes.
- No one shrinking away to nothing (KI-828, SW-089, `noPopAways` in
  `stage/places.ts`, GONE in `stage/continuity.ts`): someone a shot takes
  off where they stand walks off by a way clear of the people here and of
  the narrator's corner (standing up, where they kneel, crouch or lie),
  else stays to the shot's end where no cut after would show them gone or
  changed; where only his corner is in the way, the shot is offered with
  him stepped aside. Else, last, they stay to the shot's end and the cut
  to the place's next shot dips through black (KI-884). What is left is
  GONE, with the reason in the notes.
- A close-up of a small thing the words name (KI-846, SW-107, `closeUps`
  in `stage/closeups.ts`, after the arrivals, before his steps aside): the
  first thing a shot's words name that is seen but never 6% of the frame
  tall is ringed from when it is named, and a circle beside it shows its
  drawing large, clear of everyone, his corner and the captions, to the
  shot's end or as long as there is room (at least 1 s); what is left is
  SMALL, with the reason in the notes. Where no place is clear of every
  thing's box, a thing whose picture was read is in the way by what it
  draws: the circle and its line may cover at most 8% of it (KI-847,
  SW-108, `drawnFill` in `stage/drawn-fill.ts`, read by `job.ts`).
- A thing inside a vehicle (KI-848, SW-109, `stage/aboard.ts`, a step in
  `closeUps`): a thing at rest is inside a vehicle the shot stages when
  its own name says so, when a sentence heard over the shot names it and
  says so in the clause that names it (unless the sentence names the
  vehicle), or when it was inside in an earlier shot of the place. It is
  not drawn beside the vehicle; the first one named is ringed on the
  vehicle's cabin (`cabinOf`: the densest 7 by 7 window of its drawing)
  and shown in a close-up circle whose line may cross the vehicle. Where
  the vehicle flies, turns or is tilted it has no close-up; where the shot
  would be worse without it, it stays where it was staged (ABOARD). On a
  graded set the ring and line are drawn over the cast's one layer, the
  circle under it. A prop is asked for and checked as the object alone
  (`objectOnly` in `cast/object-only.ts` strips the places a description
  puts it in); an approved prop drawn with a place is drawn again once
  (`owesAlone` in `cast/service.ts`, counted by `stage/owed.ts`).

Story 1 rebuilt (no spend): 31 continuity faults before the seated rule,
20 now, none of them a person's; 8 of 107 stage shots left empty, 6 of
them presented; no one cut off by the frame.

### Things that fly (KI-802, SW-066)

Every prop obeys gravity (PILOT-FIX-4, PILOT-FIX-5a): it rests on a surface,
moves along the floor or is thrown in an arc, and a vehicle stands on the
ground. The one exception is an aircraft in flight, and every part of it is
decided by code (`stage/flight.ts`); the choreographer only says that it
flies and roughly where.

- What flies: a prop whose name calls it one of `FLYING_KINDS` (helicopter,
  aeroplane, airship, hot-air balloon; `flyingKindOf` in `stage/places.ts`,
  read as the large kinds are) and that the choreographer gave placement
  `flies` (`StageProp.placement` in `packages/core`), with keys across the
  sky (y 0.05 to 0.3, `FLIGHT.staged`) and, for a take-off or a landing, a
  key on the ground (y from 0.5, `FLIGHT.groundFrom`). Anything else given
  that placement goes back under gravity (`flightsDecided`), as does every
  such prop in a render that stages no flight.
- The sky of a set (`skyOf`; `skyRead` and `setSkyOf` in
  `stage/set-sky.ts`): the local depth model reads sky as the far plane
  and nothing else, so a column's sky is its unbroken run of far pixels
  (`SKY.far`) from the picture's top edge. The sky's bottom is the depth
  65% of the columns reach (`SKY.across`: a mast or a tree top standing
  into it is flown in front of); under 12% of the height (`SKY.minBottom`)
  the picture shows no open sky. It is measured once a picture and kept in
  a note beside it (`library/channels/<channel>/sky/sky-<hash>.json`,
  `SKY_VERSION`); a measure that fails stores nothing and the set counts as
  not read, and a note that cannot be written costs the next render its
  measuring again, never this one its measure. The job reads the skies
  after the sets are painted, again after a drawing is painted again and
  again after a re-staging (`readSkies` in `stage/job.ts`), only on the
  look that stages flight, only for a plan that has an aircraft, and never
  with MOCK pictures.
- Where (`flightsDecided`, before anything else of the scene is settled):
  left out in a room (`placesOf`'s rooms) and where the set's picture has
  that aircraft (`vehicleInPicture`, KI-803: by `paintedVehicles`, the
  labels the surfaces reading gives, where it was read, else by the words
  the picture is painted from); in a set with no open sky, or whose sky was not read, it stands
  on the ground where its path touches the ground and is left out where it
  never does; on an insert card it is shown still; one whose keys are all
  on the ground just stands there.
- How (`flyProps`, after `vehiclesThatFit`): the band it flies in runs from
  `FLIGHT.margin.top` (2%) under the frame's top to `FLIGHT.margin.bottom`
  (1%) over the sky's bottom, and never lower than `FLIGHT.lowest` (the
  middle of the picture). Its height in the air is the smallest of its
  ground height times `FLIGHT.far` (0.6), the band times `FLIGHT.fill`
  (0.8) and what keeps it within `FLIGHT.across` (half the picture's
  width): one size for a place; under `FLIGHT.least` (6% of the frame) it
  is left out. Keys in the air carry `scale` (the air height over the
  ground height) and a y laid from the staged range onto the band; an x
  beyond an edge is pushed fully out of the picture (half its width and
  `FLIGHT.out`), an x inside is clamped so that it is whole. Keys on the
  ground stand at `flight.groundY` (the floor line less half its height),
  right of the narrator's kept-clear box. It is drawn behind the people (z
  at most 9), with no arc and no landing bounce. Nose first on every leg:
  `flip` mirrors it where its known front is not the way its first leg
  goes, and `turns` holds the start of each later leg that goes the other
  way (a leg is a move of more than `FLIGHT.heading` across). What is
  inside the picture at its first key is there from the first frame (no
  pop-in); in a shot with nobody on its stage a path from beyond an edge
  is retimed to set off with the shot and end with it. An aeroplane
  (`hovers: false`) flies through from beyond one edge to beyond the
  other.
- Its front (`Flight.front`): a helicopter's from its shape (`tailFront`:
  the cabin is the heaviest run of full columns of its alpha, the tail the
  side whose mass reaches further from it; `drawnFront` reads the
  drawing); any aircraft's is also asked of the cast review
  (`FRONTS_REVIEW_LINE`, `CastReviewOutput.fronts`), and the shape's answer
  wins where it has one. A balloon has none (`faces: false`). An aircraft
  whose front is not known flies as drawn and is counted. Fronts and skies
  are read again after a drawing is painted again.
- Cut to cut: the place's own coordinates are the truth, and a flight's
  keys are never moved or resized for a camera. `objectsLeft`
  (`stage/prop-cuts.ts`) says where each object was when the shot before
  ended (for a flyer: its spot, drawn height, scale, mirroring and how far
  into its rise and fall it was, however small it is); `wasAt` in
  `stage/build.ts` hands the nearest one of the same drawing to
  `flyProps` (`FlightWas`), which starts the path exactly there: what hung
  in the air does not take off again, what stood on the ground lifts off
  from there over `FLIGHT.climbMs` (1.5 s), and `landingsOf` has one the
  next shot stages standing come down to it, the camera wide. Where it
  must turn round to set off at once, it holds for `FLIGHT.turnMs` (0.3 s)
  and turns then, not in the cut's own frame. `flight.phase` carries the
  rise and fall on. `objectsKept` keeps one left hanging in the air, or
  landed, into the next shot that staged none (an id `kept…`), framed as
  that shot frames its own staging.
- The camera: `wideForFlight` gives a shot that stages a flight
  (`stagesFlight`: a `flies` prop that is not carried in) one key on the
  whole place (zoom 1), and `stage/set-scale.ts` moves it no closer; where
  the shot opens on the framing carried in from the shot before,
  `pulledBack` eases to the whole place over `FLIGHT.pullMs` (1.2 s). No
  later pass may newly cut a staged flight off (`flightsWholeAt`, read
  every `FLIGHT.stepMs`; an opening framing left within
  `FLIGHT.revealMs`, 1.5 s, is a reveal and does not count): the joins at
  cuts and the frame's edges (`asGood` in `stage/build.ts`), the
  narrator's presenter beats (`presenterRoom` in `stage/narrator.ts`), the
  lines of the set (`solveRun` in `stage/lines.ts`), and the cut-ins that
  break a long hold, which `ensureMotion` (`stage/motion.ts`) does not
  make while a flight is in the air nor just before (`aloftSpans`). A last
  guard, `flightsKept`, runs over the built scenes at the end of
  `buildScenes` and again in the job after the narrator's presenter beats:
  a camera that still cuts a staged flight off is put back on the whole
  place, with a note, where that is valid (`RenderStageParams`,
  `stageIssues`); what is cut off even so is counted (`flightsCut`).
- The narrator (`stage/narrator.ts`): his corner is not clear of an
  aircraft standing or landed in it (`cornerHit`); one moving through is no
  bar. A flight at rest keeps clear of his kept-clear box (`clear`).
- The renderer (`flightAt` in `compositions/stage-motion.ts`): an even
  speed along the keys, easing only where it sets off from rest or comes
  to rest inside the picture; a rise and fall of `flight.bob` of its drawn
  height (a helicopter 3%), about every 1.7 s, from `flight.phase` on,
  dying away near `flight.groundY`; the drawing mirrored by `flip`, turned
  at each of `turns` (`propMirroredAt`). The still check (`longestStillMs`)
  counts its swing where the camera shows it, and any prop's turn.
- The people rule (`presentShare` in `stage/staging.ts`): an aircraft
  placed in flight counts as the story's people being in the shot while it
  is inside the picture (`flightSpans`), so the shot is not sent back for
  want of people and is not left empty (`stage/empty.ts`). Where a shot's
  flight could not be flown and the shot still breaks the rule,
  `stagingProblems` adds to its reason that nothing can be flown in that
  set.
- The prompts, on the cut-out cartoon without a guide only
  (`cartoonWithoutGuide`): `FLIGHT_STAGING_RULE` after `LARGE_STAGING_RULE`
  and a FLIES mark in the cast brief (`stage/prompts.ts`),
  `FLIGHT_OBJECTS_RULE` after `LARGE_OBJECTS_RULE` (`stage/direction.ts`),
  `FLIGHT_LOOK_LINE` after `SCALE_LOOK_LINE` (`stage/look.ts`), and the
  review's FRONTS line only where the cast has an aircraft with a front.
  The older lines are unchanged; such a render's checkpoint version carries
  `SCALE_PROMPT_SUFFIX` (`scale-3`; `scale-4` since KI-803). The placement
  `flies` is in every look's answer format; on another look nothing says
  so and code puts such a prop back under gravity.
- Counted (`flightReport`, `FlightTally`): in the air, stood on the ground
  instead, left out, flown as drawn, cut off by the frame; the build keeps
  what each scene lost (`FlightsLost`, `BuiltScenes.flights`), and the
  job's 'flight' check is information only (`INFORMATION_CHECKS`). The
  continuity check (`stage/continuity.ts`) reads every object at a cut
  within one place: `SIZE` where it is drawn 3% or more larger or smaller
  (`OBJECT_SIZE_MIN`, a tenth until KI-804) by at least `OBJECT_SIZE_SEEN`
  (0.002 of the frame), across a cutaway too where it stands on the ground
  on both sides; `TURN` where it is mirrored, at a straight cut only. What
  hangs in the air (`aloftAt`) is not held to a cutaway: gone when the
  story comes back, it flew on; there when it was not, it flew in; down
  where it was up, it landed.

Story 1's sets measured: its three roofs 0.33 to 0.34 deep, the depot yard
0.18, the police hangar's forecourt 0.17; the map, the forest edge and
every room none. Not yet: anything that flies but an aircraft, the open
sky of each set in the choreographer's first brief, and a standing
aircraft as a thing the people are spaced around. A set painted with the
story's own aircraft is staged in a twin without it (KI-803, below).

### A place painted with the story's own vehicle (KI-803, SW-067)

A library set can have a vehicle in its picture that a later story casts as
a prop: the depot roof was painted from "…the glass pyramid in the middle
above the atrium, helicopter to one side…", and story 1 lands its own
helicopter there and flies it off. A prop its set has painted in is left
out (`vehiclesThatFit`, `flightsDecided`), so none of that was shown and
the painted one never left. `stage/set-vehicles.ts` settles it before
anything is staged, on the cut-out cartoon without a guide as every rule of
where a vehicle can be, and only where the channel's props stand on the
ground (`staging.grounded`).

- The words (`stage/place-words.ts`): `largeKindsNamed` reads which large
  things a picture's words have standing in the picture, clause by clause,
  each with its kind, the thing it is ("train" and "fire engine" are one
  kind by size and two things), whether one or several ("two helicopters
  inside", "parked cars", "a row of vans") and whether the kind is named as
  more than one thing (`mixed`). Not a thing the place is for or without
  ("a painted spot for the helicopter", "no helicopter", "empty of cars"),
  a likeness, a trace ("the shadow of a helicopter"), a small copy or a
  part of another thing's name ("a helicopter pad", "the car park");
  `largeKindsMentioned` names those, for a note. `withoutLargeKinds` drops
  each phrase that stands a kind in the picture with the word that led to
  it and what hangs on it, mends what is left into a description, and
  returns null where nothing of the place is left. An image model paints
  what a "without" names, so the stripped words say nothing of the vehicle.
- Which sets (`setsCleared`, in the job straight after the art director's
  plan): a set whose painted-from words (the library row's where the
  library has the key, else the plan entry's) have one vehicle standing in
  the picture that is the thing a prop of the plan is (`vehiclesCast`:
  kind, then thing, by `largeThingOf`). A library set gets a twin under
  `twinKeyOf` (the set's key, "no" and the kinds, through `castKeyOf`),
  described by the plan entry's own words stripped (the library's stripped
  where the plan's are of the vehicle alone), in the entry's place in the
  plan with its shots, `reuse` where the library already has the twin; a
  set the render is yet to paint is stripped in place. Each carries
  `without` and `own` (`CastPlan.sets[]` in `stage/types.ts`: the kinds
  left out, the props that play them). Untouched: a set whose words name
  several of the kind, a set of a story that casts none of that thing, a
  description of nothing else. Recognised as made without the vehicle: a
  twin the plan names itself (`twinsOf`: every choice of the vehicles a
  library set's words name once), and a set the library has under the
  plan's key with no such vehicle in its words while the plan's words put
  one there (a render made again after it painted the set without it). The
  twin is an ordinary set from there on: painted with the plan's sets, read
  for surfaces, pieces and sky, kept in the library.
- The brief (`planBrief` and `ownVehiclesNote` in `stage/prompts.ts`): the
  set's line ends " — NOT IN THIS PICTURE: the story's helicopter (prop
  <key>). Stage the prop in every shot of this set that has it there:
  standing, arriving or leaving". An answer that names the first set is
  staged in its twin (`inClearedSets`), a re-staging's answer too.
- Only where it holds up (`setsStaged`, after the first choreography and
  before anything is painted): a set made without its vehicle in which no
  scene stages a prop that plays it goes back to how the art director had
  it (a library set's own picture; a new set's own words), its scenes with
  it, and the plan's note says so. Kind by kind: where the words have two
  of the story's vehicles and the scenes stage one, the twin is the place
  without that one (`asIs`: set → the kinds left in its picture, each
  `unstaged`, `undrawn` or `unpainted`). Before any set is painted the
  story's own vehicles those places need are drawn (`ensureCast` with
  `only`): a place whose vehicle cannot be had (`setsUndrawn`) goes back to
  the library's picture, and the story is planned again in it, so nothing
  is painted for a vehicle that is not there. And a twin that cannot be had
  (`setsUnpainted`, after the cast step: a twin among `cast.missing`, for
  whatever reason) goes back to the library's picture too: the job settles
  again (`settle`), plans the story again in it and asks the cast for what
  that plan needs, where never blank would have stopped the render. The
  twin stays on the report's missing cast; a later render tries it again.
  The choreographer was briefed with the first clearing; the render is made
  with the last one, and `keys` maps every key an answer may still name
  (the set's, the first twin's) to the one its scenes are staged under
  (`this.twins`; `this.setOrigins` names a twin's picture by the set it is
  a picture of for the sound plan).
- What a picture has in it (`vehicleInPicture` in `stage/places.ts`): where
  the picture was read for its vehicles, its reading says (the surfaces
  call's `keepClear` labels, `paintedVehicles`; asked of the cut-out
  cartoon without a guide, an answer that found none is kept as
  `keepClear: []`, read and none there), whatever its words asked for (a
  painter can leave a thing out, and words can be read wrong); where it was
  not read, its words say (`setsDescribed`, `PlacesOf.described`: picture →
  kind → the one thing its words have standing in it). The words' thing is
  never another thing of its kind (a platform painted with a train has no
  fire engine on it), unless either is a word for any of the kind
  (`anyThing` in `stage/scale.ts`: "a boat"). A vehicle prop the picture
  has is left out of it, standing (`vehiclesThatFit`) or flying
  (`flightsDecided`). So a set left with its vehicle (no shot staged the
  story's own, the twin could not be painted, several in its words) never
  shows the story's own beside the painted one where its reading saw it,
  nor where it was never read. A twin whose picture shows the vehicle all
  the same is said (`stillPainted`, by its labels, after the surfaces are
  read) and the prop is left out of it.
- The place's own vehicle (`PlacesOf.parked`: picture → the props that
  play the vehicles it was made without; `stage/build.ts`): the builder
  remembers, picture by picture and prop by prop, the last shot that had
  that prop on stage (`ownSeen`, whatever floor of the picture the shot's
  people stood on). In the picture's next shot `objectsKept` runs once
  more for those props alone (`away.only`): one that shot left standing
  stands there still, at that spot, size and facing, however long the
  story was away, unless the story showed the thing itself elsewhere
  meanwhile (`stillThere`: not its insert card, not a prop inside a shape,
  not a pose named for a large object) or this shot stages it on the move;
  a copy this shot stages standing elsewhere in the picture is put where
  the picture has it; one left in the air or off the picture is gone until
  a shot brings it back. It rests on any floor of its picture
  (`restsInPicture` in `stage/floors.ts`, also for the floating check of
  `stagingProblems`), so a shot of the yard below the roof shows it on the
  roof.
- From the start of a visit (`objectsBefore` in `stage/prop-cuts.ts`, run
  in `stage/build.ts` before anything is settled): within a run of shots
  of one place, each cut straight from the one before, a large object
  that a later shot opens on standing on the ground (`standsAtStart`: it
  rests there, or sets off or lifts off from there) is added to every
  earlier shot of the run, unless an earlier shot of the run stages that
  drawing at all or the picture has it (`fits`). Never across a cutaway, a
  dissolve or an insert card; a scene it would make invalid is left as it
  was, with a note.
- Where things stand at cuts, for every place: a place remembers where
  each drawing came to rest and the way it faced (`placedAfter`,
  `facedAfter` in `stage/surfaces.ts`: copy by copy, and forgotten once the
  drawing has left); `keepInPlace` puts a resting prop staged within 0.01
  of where it was put before exactly there, facing as it did; `onTheFloor`
  (`stage/scale.ts`) keeps a large object's `flip`. A large object staged
  to drive off (`placement: 'moves'`) sets off from where it stood
  (`objectsKept`, `large`), and nobody picks one up: a pose named for it
  leaves it standing.
- Landing and lift-off (`flyProps` in `stage/flight.ts`): a path that
  starts in the air and comes down lands where the drawing last came to
  rest in the place (`rested`: one spot for each copy) and stays there; a
  spot is one flyer's, and none comes down on a copy standing there
  (`stands`, `wasAt` in `stage/build.ts`); the keys that hold a flyer on
  the ground before it sets off hold it where its first key actually has
  it.
- Notes: "set K has a helicopter painted in, and the story casts its own:
  its scenes are staged in K-no-helicopter, the same place painted without
  it", "…but no shot stages it there: the set is left as it is", "…but the
  place could not be painted without it: the set is left as it is", "N
  vehicle(s) of this place standing here still, where its last shot left
  them", "…standing where its picture has them, not where the shot staged
  them", "N large object(s) a later shot of this visit to the place opens
  on, standing here from the start", "prop P left out: the set already has
  its helicopter painted in". The plan's notes are on the report
  (`castPlan.notes`) and go out as progress ("Sets: …").

### One size in a place (KI-804, SW-067)

The plan sizes every prop against a standing person (`PERSON_HEIGHT` in
`stage/plan.ts`), and a set draws a person at its own scale (KI-694).
`toSetScale` (`stage/set-scale.ts`) shrank a prop with its own shot's
people, so one helicopter on one roof was 0.35, 0.31, 0.29 and 0.30 of the
frame tall in four shots. Now every prop that is not a piece of the set is
drawn at `propScaleOf(stand)` of its staged size (the set's adult over
`STAGED_ADULT`, never above 1, never under 0.02 of the frame; 1 where that
is within `SET_SCALE_STILL` of it, in every shot alike), its foot where the
staging's scale puts it, also in a shot that already stands at the set's
scale; a note where that differs from the shot's own scale by half a
percent. The continuity check's `OBJECT_SIZE_MIN` is 3% (it was 10%), a
difference under `OBJECT_SIZE_SEEN` (0.002 of the frame) is none, and SIZE
is held across a cutaway where the thing is on the ground on both sides.

### A thought bubble's picture of a thing (KI-805, SW-067)

The choreographer may stage a prop inside a thought bubble: the bubble's
picture of the thing (someone thinking of the helicopter). Such a prop
rides on its bubble (`attachTo`; the render draws it at its keys over the
bubble, `stage.tsx`). `picturesIn` (`stage/rules.ts`) makes one of every
prop whose keys all lie in a bubble (not a piece of the set, not a thing
carried on from the shot before): one key in the bubble's middle at its
first key's time, upright and resting, as large as fits (its drawing's box
with its corners on `BUBBLE_FILL`, 0.8, of the bubble's ellipse); several
in one bubble stand in a row in the order staged, `PICTURE_GAP` apart. The
plan runs it once its bubbles are decided (`thoughtBubbles`) and before it
sets large objects on the floor; the scene builder runs it again first,
with the drawings' real widths (`withPictures`, `stage/build.ts`).
`pictured` is the one test of a picture: settling (`settleProps`), the
prop check (`propIssues`), vehicles where they fit (`vehiclesThatFit`),
the spacing from large objects (`largeMiddles`) and the set's scale
(`toSetScale`: the picture goes with its bubble) use it; the passes that
carry, remember, clear or count things already leave a thing riding a
shape be. Nor is a picture the thing itself (`thingItself`,
`stage/prop-cuts.ts`): what a place carries on (`objectsKept`) or stands
before a shot that opens on it (`objectsBefore`), and the continuity
check, look past it. A bubble stays with its thinker (KI-806, below).

### A thought bubble stays with its thinker (KI-806, SW-067)

The plan trails a bubble's tail to just over its thinker's head
(`overHead`, `stage/rules.ts`: 1.02 of their height above their feet). The
scene builder finds each bubble's thinker as the shot comes to it, before
any of its passes moves anyone (`thinkersOf`, `stage/thoughts.ts`: the
person whose head the tail ends at, the nearest within `THINKER_REACH`,
0.08). After the narrator's corner, its last pass that moves people,
`thoughtsFollow` keeps each bubble with its thinker. It is up from when
they have walked on (`ARRIVE_MS` after a walk-on starts; at once for one
who pops in or is already there) to when they set off (`thinkingTime`),
unless that leaves it up for less than `THOUGHT_MIN_MS` (300 ms), when its
times are kept; its pictures come `BUBBLE_OPEN_MS` after it opens, and the
pops in it go with it. Its tail ends just over their head as drawn, at the
pose's scale, the highest while it is up (`overHeadAt`). It moves as far
as that head moved from its tail, its pictures and the pops in it with it.
Each spot tried (the whole move, three quarters, a half, a quarter, none,
each as it is and pulled inside the picture) is scored by the frames it
shows out of the camera's view (`cameraAt`) or meeting, on screen, a box
the shot keeps clear (the narrator's corner, the captions band); one over
its own tail is out. The furthest along with no faults is taken; where
none is clear, the nearest spot round it (in 0.05 steps, up to 0.3 across
and up, 0.1 down) with the fewest. A note on the scene's row says what
moved and why, through the builder's guard (`guarded`: a change that would
make the scene invalid is not made). The render draws what rides on a
shape only while the shape is up (`ridesShownAt`, `stage-motion.ts`). The
continuity check's THOUGHT (`thoughtFlags`, `stage/continuity.ts`, by
`thoughtFaultAt`) counts a stage shot whose bubble is up for
`THOUGHT_SEEN_MS` (100 ms) or more with no one on stage, or with its tail
more than `THOUGHT_ACROSS` (0.06) across from every head on stage, that
far down into the nearest or more than `THOUGHT_ABOVE` (0.25) above it.

### Nothing blinks into the picture (KI-807, SW-068)

The render draws a prop from its first key, whole, and nothing before it.
The scene builder's last pass, after the flights' guard (`arrivals`,
`stage/arrivals.ts`), brings on each object that would otherwise blink
into the picture. One new at a cut within one place (`newAtCuts`,
`stage/continuity.ts`: there from the shot's first frame, at a size a
viewer sees, in the set's picture and the camera's view, where the place's
shot before, straight or across up to `MAX_CUTAWAYS` shots of other places
and never across a dissolve, did not have it at its end; matched nearest
first like the check's own APPEAR) comes on at `ARRIVE_AFTER_MS`
(`PROP_OPENING_MS`, 400 ms), so the cut shows the place as it was left.
One that blinks in mid-shot (`blinksIn`: its first key after the first
frame, at a size a viewer sees, `SEEN_SCALE`, in the set's picture,
`inSet`, and the camera's view then; not riding a shape, not a piece, not
in a shape that comes on later, `inLaterShape`, and not where someone in
the shot was drawn holding one like it until then, `heldBetween`) comes on
there. `grownIn` gives it keys from scale 0 to its size over `GROW_MS`
(300 ms), past it by `ARRIVE_POP` (12%) 200 ms in on a stage whose motion
is not calm, then its staged keys; none where a later key moves, turns,
lifts or resizes it before it is whole (keys that only hold are passed
over) or where the keys would pass `RENDER_LIMITS.stage.maxKeys`. A large
object (the job's `large.sprites`), one that flies (`flies`) and one whose
shot ends before it has been seen whole for `ARRIVE_SEEN_MS` (500 ms) are
left as they were; one new at a cut that someone in the shot has is theirs
(KI-813, below). Each change is judged
on the shot as it then is by the join's own measure (`asGood`, with the
shot's narrator corner and the captions band): the pop first, then the
plain grow. A note on the scene's row says what came on and how, or why it
was left. The still records and the corners' params follow the scenes
changed. The continuity check's BLINK (`blinkFlags`) counts what is left
mid-shot by `blinksIn`, APPEAR what is left at a cut. It also returns,
by scene, the props brought on, growing in or set down (`grown`): the
scene builder reads it so that someone staying through a shot (KI-811)
costs no object its coming on after the cut.

One new at a cut that someone in the shot has is theirs (KI-813, SW-073).
`holdersOf` (`stage/prop-cuts.ts`) names those in the shot who have one
like it from the moment they are first seen (`firstSeen`: its first frame
for one here at the cut, else as they come on; their drawing then read for
what is in hand, KI-810; a large thing is in no one's hands) and when each
lets go of it: their first later pose not holding one, before they go off
and before the shot ends. `whoseAtCut` (`stage/arrivals.ts`) gives each
holder one copy, nearest first: those who let go first, then those first
seen before it would be whole (`ARRIVE_AFTER_MS + GROW_MS`) who keep
theirs. One whose holder lets go comes on whole at that moment where its
first key has it (`setDownKeys`: the keys only holding it there until then
go; none where a key by then moves it), judged by `asGood` like a grow and
counted in `grown`. One whose holder keeps theirs is left as it was, noted.
Someone first drawn holding one later takes one up: it grows in. One that
cannot come on as set down (it moves before then, or `asGood` refuses it)
is noted and brought on as one no one has.
Someone here at the cut whose drawing held one like it as the place's
last shot ended, and who never lets go of it until a prop of it comes on,
has theirs in their hands (KI-815, SW-077: `ownAtCut`, `keepingTheirs`;
not one carrying several): the one the last shot left is that one, there
from the first frame, not theirs set down; and one new at the cut is not
theirs (`whoseAtCut` is told the place's last shot, `lastShotsOf` in
`stage/continuity.ts`): it grows in.

An object a later shot of a visit to a place opens on rests there from the
start (KI-880, PROPS-2, `restingBefore` and `restedWhereBuilt` in
`stage/prop-cuts.ts`). Before anything is settled, the build gives each
shot of a visit (shots of one place joined without a dip) the objects a
later shot of it opens on, at that shot's spot, as KI-803 does for a large
one; not one held or carried in that shot or an earlier one of the visit,
and not one already in the picture. Once the scenes are final, each rests
where the shot it rests ahead of has it from its first frame (it may have
been moved clear of the captions since), so nothing moves at the cut. A
scene either would make invalid is as it was, noted. Story 1's seventh
render grew its sacks in a beat after a cut within the depot (SH038 to
SH039); now they are there from the first frame. An object new at a cut
that someone picks up in its shot still grows in (KI-807).

### Copies of one object side by side (KI-808, SW-069)

The render draws props in their order at one height, later ones over
earlier ones, so two copies of one drawing staged on one spot are one.
`copiesApart` (`stage/copies.ts`), the scene builder's pass after the
large objects are stood apart (`largeClear`), takes the copies of each
drawing that come to rest in the picture (not large, not flying, not
riding a shape, not a piece, not a picture in a bubble; none on an insert
card): what the place carried on first (the builder's `carriedOn`,
`fixed`), then the shot's own in the plan's order. One that covers a copy
placed before it, or is covered by it, over more than `COPIES_HIDDEN`
(half) of the smaller of the two (`hiddenShare`, on the boxes where they
rest) is set beside one placed, `COPIES_GAP` (a fifth of its width)
between, on the line it rests on (`lineOf`: a table's top from end to end,
else the floor across the frame) and in the frame: of the spots either
side of each placed copy, one the camera shows whole as long as the staged
spot (`seenMs`) first, then one it shows `COPIES_SEEN_MS` (500 ms), then
the rest; of those the nearer, and of two as near the side it comes from
(one riding in), else the right. A spot is passed over where it meets a
copy placed or one still to come that stays (not over one placed), where
it hides more than `COPIES_HIDDEN` of something else resting there that is
drawn under it or more than that of the copy is behind something drawn
over it (by `zIndex`, then the props' order), where it meets `avoid` (the
narrator's corner, `box`), where the copy would not rest (`rests`, the
precheck) and where the shot is not as good as before (`ok`, the builder's
`asGood`). Only the keys from which the copy rests move (`restingAt`): its
way there is as staged. What the place carried on is never moved; two of
it one over the other are noted with `fixedWhy`. A copy with no such spot
is left as it was, noted. `clearNarratorZone` (`stage/narrator.ts`), which
sets each prop meeting the corner (or the presenter room) at its edge,
runs `copiesApart` on what it moved, what it did not move `fixed` and the
corner as `avoid`. The continuity check's STACK (`stackFlags`) counts two
copies still in the camera's picture, more than `COPIES_HIDDEN` of one
hidden, for `COPIES_SEEN_MS` or more: each drawing once per shot, at its
worst.

### An object stays until someone takes it up (KI-809, SW-070)

`objectsKept` (`stage/prop-cuts.ts`) carries on what a place's last shot
left in it. Who in the new shot takes up an object of a drawing is
`takersOf`: everyone drawn holding one like it at some time while on the
stage (`firstHeld`, a pose named for the thing by `holding`), not one who
comes on already holding one, nor one here at the cut whose drawing held
one when the last shot ended; the earliest first. `takenTimes` hands each
taker in turn the copy nearest them of those still there, or every copy
where their pose names the thing as more than one (`holdsMany`). A copy
taken at `TAKE_SEEN_MS` (100 ms) or later is carried on where it was left
until then and drawn at scale 0 from then (keys at 0, the frame before
and the take); one taken sooner is not carried on (it went at the cut);
one hanging in the air that is taken at all is not carried on; a large
thing (`o.large`, `away.large`, a place's own vehicle) has no takers. A
prop of the shot paired with an object left (it comes on late where one
was left) that someone holds one like before it comes on: where someone
takes up the one left in the meantime, its keys become `takenUntil`'s
(there from the first frame until the take, at scale 0 until it comes on,
then as staged; past `RENDER_LIMITS.stage.maxKeys` it is left as staged),
and that taker has taken that drawing; where no one does and it was
`brought` (someone holding one from the moment they came on, before it
comes on), the pair is undone and the object left is carried on beside
it. `keepInPlace` (`stage/surfaces.ts`) does not move a brought prop (not
large) to where the place's copy stood, and `restedIn` does not count one
whose last key is below `SEEN_SCALE` (taken up) as resting in the place.
The continuity check: after a cutaway an object missing is excused by a
take only at the cut (before `TAKE_SEEN_MS`) and only for a thing not
large, and a brought copy is not the thing staged; `objectsAt` skips an
object drawn below `SEEN_SCALE` (not one flying with a flight: far off,
it is drawn small); `blinkFlags` also reports `blinksOut`
(`stage/arrivals.ts`): an object that drops from `SEEN_SCALE` or more to
below it within two frames, before the shot's end, inside the set and the
camera's view, with no one holding one like it then.

Since KI-810 (SW-071) `holding` and `holdsMany` read `heldWords`, not
every word of a pose's name. A word after one of `PLACING` (where they
are, or which way they look, go or point; "out of" too, and "on" but not
as the first word, which is the phone's) or after one of `NOT_IN_HAND`
(looking, pointing, climbing, riding and the like) is not held, until
"with", a word of `IN_HAND` or another word ending in -ing; the thing a
name starts with is not held where one of `POSITION` (top, bottom, edge,
corner, rim) follows it. `heldBetween` takes the builder's `large` and
finds no one holding a large thing; `propsFolded` and `openingsFolded`
(the builder passes `a.large`), `objectsKept` (its `big`), `blinksIn`,
`blinksOut`, the arrivals pass and the continuity check's `blinkFlags`
(`o.large`) pass it on.

### Checks and guards from the pipeline cards (SW-147 to SW-153)

- A story's own drawings (KEYGUARD-1, KI-895, SW-148,
  `stage/story-keys.ts`): `storyTag` gives a story its tag;
  `decideStoryKeys` decides per render, from the kept cast plan's mark
  (`KeptCast.guard`) and the `cast-keys` record of the last three finished
  renders (`inputs.story.records`, read in `loadRenderInputs`), whether
  the story's keys are its own or plain as before. `job.ts` scopes the
  library index once, right after `direct` (`ownCast`: the index then
  carries `keys`, so every site that receives `cast` knows the mode), and
  maps every staging answer (`ownAnswer`), also in `restage` and for
  answers read back after a restart. `tagged`, `ownKey`, `bareKey` and
  `ownsKey` are the only code that reads or writes a tag; a member's
  number stays before it. The estimate goes through `storyInputs`
  (`stage/estimate.ts`; `AnimationService` passes `keyGuard` and the kept
  plan). `castKeysCheck` writes the information check `cast-keys`.
  `ANIMATION_KEY_GUARD` (default on at the API; absent in a stage built
  without it: off).
- The finished file's frames (FILECHECK-1, KI-897, SW-149):
  `scanStoryFile` (`stage/file-scan.ts`) runs after the probe in `job.ts`,
  timed as `stepsMs['file-scan']`; one ffmpeg decode to 96 by 54 grey
  frames plus the black, freeze, silence and loudness detectors
  (`packages/render/src/episode/detect.ts`). `plannedFrames` reads the
  spec for what the plan itself asks for; `assessFrames` applies
  `FRAME_SCAN` (`packages/render/src/episode/frame-scan.ts`). The report
  (`FileScanReport` in `packages/core/src/contracts/animation.ts`,
  optional `fileScan` on the render report) keeps up to 200 findings and a
  tally of all. `fileScanChecks` gives `flash` and `blank` (counted) and
  `file-picture`, `file-sound`, `file-scan` (in `INFORMATION_CHECKS`,
  `packages/core/src/information-checks.ts`). The Judge
  (`modules/judge/src/verdict.ts`) names up to 8 flash and blank faults by
  shot; its precheck fails on them. Nothing a render draws, stages, keys
  or muxes reads the scan.
- Faces and hands above the captions (CAPFACE-1, KI-894, SW-150,
  `stage/captions-camera.ts`): `facesClear` runs in `buildScenes` after
  the camera's pace and before `joinCut`, through `guarded`;
  `underMoments` and `peopleRank` are the rule's own measures (from
  `captions.ts`: `onScreen`, `frameShare`, `bandShare`). `build.ts`
  finishes the shot as paced and re-framed (`finished`) and keeps the
  re-framing only where `rankLess` holds, the last moment is no more under
  and the cut is no worse (`cutWorse`: jump, wobble, pace, whip;
  `noGain`).
- The presenter's parts in the house voice (LINT-1, KI-898, SW-147,
  `checkHouseVoice` in `modules/script/src/episode.ts`): the writing
  engine's `aiSignals` over the frame's spoken parts and `BANNED_BRIDGES`
  in a transition; warnings only (`HOUSE_VOICE`).
- The Judge's digest is never cut silently (DIGEST-1, KI-899, SW-147,
  `modules/judge/src/artifacts.ts`): a listing that does not fit the bound
  drops its clean lines first and says how many; the cut is recorded with
  the judgement.
- Said and shown (SHOWN-1, KI-901, SW-152, `stage/shown.ts`): `shownOf` in
  `stage/job.ts` calls `shownFlags` in `build()` after the continuity
  notes, for a render whose look stages scenes in places and that is not a
  sample. Its clock is the planned scenes (a title scene put first shifts
  the built ones); `answeredLinks` maps staged actors back to subjects.
  `shownCheck` gives the check `shown` (in `INFORMATION_CHECKS`,
  `packages/core/src/information-checks.ts`); flagged scenes get a
  `shown:` note; the Judge's digest leaves both out for now
  (`judgedChecks`, `judgedNotes`, `JUDGE_UNREAD_CHECKS` in
  `modules/judge/src/artifacts.ts`). `shownRestage` (config, default
  false) adds `shownFixes` to the first re-staging round (`shownReasons`,
  `addShownReasons`, at most `SHOWN_RESTAGE_MAX` other shots).
- A story's staging between renders (STAGEKEEP-1, KI-896, SW-151,
  `stage/keep-staging.ts`): `stagingTold` gives the basis of every call
  and each shot's key (`stagingBasis`, `shotKeyOf`); `takeKept` decides
  per shot from the kept file (`readKeptStaging`,
  `readKeptStagingOfRender`, `staleWhy`, `sentBack`, `planEntryId`,
  `sameEntry`, `usesOf`); `saveKeptStaging` writes
  `animation/keep/<projectId>/staging.json` and `staging/<renderId>.json`.
  In `job.ts`: `takeStaging` (the checkpoint step `take`), `keepStaging`
  (before the render row is recorded; `stagingKept` on the report; a shot
  re-staged for want of its own place is kept as round `ownset`,
  `keptAway`, and never taken), and for `on` only `keptCalls`,
  `keptAnswers`, `putBack`, `keptReads`, `keptNet`, `settleFirst`,
  `settleRound`. `ANIMATION_KEEP_STAGING` (`off`, `report`, `on`; default
  `report`, also `KEEP_STAGING_DEFAULT`) and
  `ANIMATION_KEEP_STAGING_FROM`; a stage built without the setting uses
  the default, and a sample or a mock provider keeps nothing.
  `StepCheckpoint.has` (`modules/story/src/checkpoint.ts`) tells a job
  that began before the step existed.
- The captions pass gives way (CAPFACE-2, KI-894, SW-153): `buildScenes`
  in `stage/build.ts` wraps `storyBuilt` (the build, which returns
  `refaced`, the shots whose re-framing was kept). `popsShown` counts POP
  and GONE per shot and person in the story as built and in each play
  (`playsOf`, over both builds); where the build with the pass has more,
  `facesOff` leaves the re-framing out of those shots and the story is
  built again, at most `GIVE_WAY_ROUNDS` (2) times, then with the pass off
  everywhere.

### Fixes from the sweep of 2026-12-24 (SW-155 to SW-183)

- Advice is never acted on (KI-910, SW-161, `reusesAdvice` in
  `modules/judge/src/autopilot.ts`): while the Autopilot decides, a
  verdict that only advised is not the one it acts on; the gate is judged
  again, the finished render excepted. At L0 it acts on nothing:
  `adviseOnRender` writes the missing advice line for an episode story's
  finished render (`claimAdvice`: at most once an hour, never while a job
  runs). The Director nudges a story whose finished render has no advice
  (`nudgeMembers` in `episodes/steps/producing.ts`,
  `steps/first-story.ts`).
- The pre-check of a render reads everything (KI-908, `renderPrecheck` in
  `modules/judge/src/verdict.ts`): `READ_CHECKS`, `CHECK_SAID` and
  `unreadChecks` say every failed check; a render with no report is held;
  scenes the look review did not score are held and named (`look.unjudged`
  on the report, `unjudgedScenes` and `lookCheck` in `stage/job.ts`,
  `lookUnjudged` from `renderFactsOf`).
- A finished render is a render of the whole script (KI-927): every lookup
  of "the story's finished render" asks for a whole storyboard (`scope:
  'FULL'`; for an episode's story the rule in the next point): the
  Director's steps (`steps/producing.ts`, `first-story.ts`, `waiting.ts`),
  `autopilot.ts`, `finishedRender` in `artifacts.ts` (a preview only where
  the project has no other render; a render named by id as named),
  `packaging.ts`, `publisher.ts`,
  `modules/episode-media/src/story-preview.ts`,
  `apps/api/src/first-story.ts`, `episode-views.ts`, and the default
  render estimate (`routes/animation.ts`: 409 while only a preview is
  approved).
- A story's whole storyboard is FULL, or a preview planned on a complete
  recording of its whole script while no FULL one is approved (KI-992,
  SW-214): `WHOLE_BOARD` and `wholeBoardSql` in
  `packages/database/src/whole-board.ts`, the only place the rule is
  written. `atTheirBoard` there reads a story whose storyboard was
  approved that way as STORYBOARD_APPROVED, though its project is stored
  at VOICE_COMPLETE: in the Director's snapshot, on the episode's pages
  and in the Autopilot.
- The render job after its audit (KI-904 to KI-907, KI-939,
  `stage/job.ts`): `isSchemaMismatch` knows an answer that is not JSON;
  `askArtDirector` asks at most twice before a cast plan is derived, and
  `artDirectorAsks` holds everything of the two asks but the call
  (`CAST_PLAN_LIMITS`, `CAST_PLAN_LIMITS_LINE` in `stage/direction.ts`;
  the second ask is the first prompt followed by `castPlanCorrection`,
  which ends with the limits line, and the first ask and
  `ART_DIRECTION_PROMPT_VERSION` are unchanged, SW-170); `setAskedAgain`
  and `hadAfterAll` keep a rejected set from being painted again and the
  missing list true; `restageRound`, `forRound` and `savedPastRuns` read a
  saved re-staging answer for the shots of its round, whichever run each
  shot now falls in, and never for a shot outside the round, and
  `roundAsks` never asks a run whose save would drop a later saved step;
  `plainHit` (`stage/look.ts`) maps a defect named without the story's
  tag; `storedFilmOf` uses the film an earlier attempt stored.
- Deadlines in the render package (KI-933, KI-939, SW-160,
  `packages/render/src/mix.ts`): `spawnWithin` starts every process under
  the caller's signal and a deadline and kills it outright (SIGKILL) when
  either stops it; `run` and the meters use it, as do `meter.ts`,
  `episode/detect.ts` and `episode/selftest.ts`. `withinDeadline` puts
  several runs under one deadline: a mix under `mixTimeoutMs` (six times
  its length, at least 30 minutes), a mux under `MUX_TIMEOUT_MS` (60
  minutes), a probe under `PROBE_TIMEOUT_MS` (10 minutes), anything else
  under `RUN_BACKSTOP_MS` (6 hours). A run stopped at its deadline fails
  as "<Step> took more than … and was stopped." (`lateError`,
  `deadlineWords`; the step is the name its caller gave, "mixing the
  sound"), and the program and the deadline are on the error for the logs
  (`RunDeadline`, `runDeadlineOf`). `index.ts` exports `runWithDeadline`,
  `spawnWithin`, `runDeadlineOf`, `deadlineWords`, `mixTimeoutMs`,
  `PROBE_TIMEOUT_MS` and `RUN_BACKSTOP_MS`; `runFfmpeg` in
  `modules/animation/src/stage/audio.ts` (the narration placed on a
  video's timeline) and the runs of
  `modules/animation/src/music/measure.ts` go through them.
- Deadlines and disk in the episode's assembly (KI-932, KI-933, KI-939,
  SW-174, `modules/episode-media/src/tools.ts`, `assemble.ts`,
  `master.ts`, `qa.ts`): `run` kills at `runTimeoutMs` (six times the
  media's length, at least 30 minutes; `RUN_TIMEOUT_MS`, 2 hours, when
  unknown) and `withDeadline(signal, timeoutMs, work, step)` does the same
  for the render package's runs; the failure names the step and no program
  (`lateError`, `deadlineWords`). The final check's runs over the master
  go through `masterRuns`. `assemble.ts` removes each work file after its
  last reader (`spent`). Before anything is fetched it removes what dead
  attempts of the episode's cuts left in the work directory
  (`removeLeftovers`, `LEFTOVER_AFTER_MS`) and refuses a join the disk
  cannot hold (`freeDiskBytes`, `assemblyDiskNeed`, `notEnoughDisk`); the
  refusal is retried like any failed attempt. The three encodes of the
  whole picture (the caption burn, the enlargement, the copy to watch) run
  through `encoding` under `encodeTimeoutMs`: 24 times the cut's length,
  at least 30 minutes, at most `RUN_BACKSTOP_MS` (6 hours). A cut that
  failed at a deadline or for want of disk says so on the episode's hold
  in the assembly's own words (`assemblyStopOf` in
  `packages/core/src/episode-hold.ts`, from `cutFailedHold` in
  `modules/judge/src/episodes/steps/assembling.ts`); any other failed cut
  keeps the general sentence.
- Kept staging, format 2 (KI-896, SW-159, `stage/keep-staging.ts`):
  `STAGE_KEEP_VERSION` is 2 and an older file is said as `KEPT_OLDER`,
  never taken. A take saves its `basis` and `ids`; `keptWriteStop` stops
  the write of a carried-on job that did not note them or whose words
  changed (`KEPT_WRITE_UNKNOWN`, `KEPT_WRITE_CHANGED`). `flaggedWhy`
  leaves out a shot that still breaks a staging rule or whose scene the
  look check scored broken; what counts is `stagingFaults`
  (`stage/staging.ts`): not the people rule of a map shot or of a scene
  the narrator presents. `shortOf` and `KEPT_SHORT` leave out a taken shot
  that the net found short and could not stage afresh.
  `namedRenderOf(named, of, projectId, finished)` gives
  `ANIMATION_KEEP_STAGING_FROM` to the named render's own story only, and
  only for a render that finished. For `on`: `keptSafe`, `keptFirstOf`,
  `keptBackOf`, `takeOfNothing` and `dropKept` (a fault lets go of the
  whole take), `netFailureThrown`, and `settledFirst` and `settledByRound`
  (a scene staged again is kept with no director's read; a kept scene read
  again keeps the new read; `netBack` drops the read of an answer the net
  replaced). In `report` a finished render writes the two files as before,
  now in format 2 and without the flagged shots; where the write is
  stopped it writes neither.
- Publishing (KI-110, KI-919, KI-922, KI-930, KI-931, SW-162,
  `modules/judge/src/publisher.ts`, `youtube.ts`, `packaging.ts`,
  `thumbnails/fit.ts`): an upload records `fetching` and `sending` as
  `PUBLICATION_UPLOAD_STEP` events (`markFetching`, `markSending`);
  `releaseInterrupted` gives back only an upload known to have sent
  nothing (`sentNothing`). A film is streamed from a file in one PUT, as
  an episode is. `uploadTextProblem` refuses a description over
  `YT_DESCRIPTION_LIMIT_BYTES` (5,000) or a title with nothing in it, at
  approval (`approve`, `approveEpisode`), before the fetch
  (`assertSendable`) and in `upload()` itself; nothing is cut at the
  upload, and descriptions are fitted in bytes when composed
  (`YT_DESCRIPTION_MAX_BYTES`), their last lines whole. `fitThumbnail`
  keeps a thumbnail under `THUMBNAIL_MAX_BYTES`; `thumbnailFailure` tries
  it again without the video. A stored sign-in that cannot be decrypted
  makes the publication wait before it is claimed (`waitsForSignIn`). The
  owner's words for a wait, a failure and a thumbnail are in
  `packages/core/src/episode-final.ts` (`uploadWaitWords`, `aboutIn`,
  `uploadFailureDetails`, `thumbnailFailureDetails`), put on the view by
  `publicationView` (`apps/api/src/episode-final.ts`).
- Figures said in words (KI-925, SW-166, `modules/story/src/text.ts`,
  `modules/script/src/figures.ts`): `statedFigures`, `figureEvidence` and
  `figureSupport` read figures said in words; `blockFigures` gives
  `unsupported` (blocking, `UNSUPPORTED_FIGURE`: digits, or words with a
  scale word from thousand up) and `unstated` (`NUMBER_IN_WORDS_UNSTATED`,
  a warning: `bareNumberWords`). The warning is in the script gate's group
  `figures_names` (`GROUPS` in `modules/script/src/quality.ts`) and shows
  it as WARN.
- Budgets are checks before a step starts (KI-936, SW-171): `budget` in
  `modules/judge/src/autopilot.ts` asks `budgetCheck`
  (`modules/judge/src/budget.ts`) whether what is spent plus the step's
  usual estimate stays within the video budget; a started job then runs
  under its own ceiling, and only the render is given the smaller of its
  ceiling and what is left. A step the owner starts by hand is not
  checked. Left open by decision.
- Expected cost on the pages (KI-934, SW-156): `TYPICAL_STORYBOARD_USD`
  and `TYPICAL_RENDER_USD` in `modules/judge/src/progress/loader.ts` stand
  in `PROGRESS_UNIT_COSTS_USD` for the Autopilot's placeholders;
  `STORY_ESTIMATE_USD`, `expectedBeforeStartUsd` and `expectedTotalUsdOf`
  in `apps/api/src/episode-views.ts` are no longer held to a share or the
  cap; `barWords` (`apps/web/src/episode-plan.ts`) says the budget as
  where the episode stops and asks. No budget check reads these figures.
- The sound note (KI-935, SW-164, `packages/core/src/sound-note.ts`):
  `soundNoteOf(report)` reads the report's `sfx` (`placed`, `missing`,
  `mixedWithout`) and gives one sentence, or null when every planned sound
  is in the video; the views carry it as `video.soundNote`
  (`apps/api/src/first-story.ts`, `episode-views.ts`) and the episode's
  pages show it under the video.
- The owner's pages (KI-909, KI-911, KI-912, `apps/web/src`): a tap that
  spends money goes through `AskFirst` (`components/ask-first.tsx`, words
  and `ASK_ARM_MS` in `ask-plan.ts`); "Make the rest" asks with
  `makeRestMoney` (`first-story-plan.ts`) and says what the tap starts
  (`makeRestNote`, KI-942). A page whose refresh fails keeps what it last
  read with `RefreshNote` (`refreshState`, `retryingMs`, `refreshWhy` in
  `refresh-plan.ts`). `INFORMATION_CHECKS` lives in
  `packages/core/src/information-checks.ts` (re-exported by
  `modules/animation/src/sfx/checks.ts`) and such a check is shown as a
  note, never a failure (`animation-plan.ts`). A hold about one story's
  render links to its video (`storyHref`, `watchHref`).
- A drawing its owner asks for again (KI-966, SW-189): `askRedraw`
  (`modules/animation/src/cast/asked.ts`, POST
  `/api/channels/:ref/cast/redraw`) writes `redrawAsked` on the
  drawing's `qa` record; `castIndex` lists those asked for, `ownCast`
  leaves another story's out, and `askedNeeds` counts them in the
  estimate (`askedRedraws`). `drawAsked` in `stage/job.ts` draws them
  before the cast review, with the review's own `redraw`. The library
  tells the note (`ownersNote`) to every picture painted over the drawing
  and writes `redrawTried` with the new one (`requestCarried`) or on the
  old one that stays (`redrawSettled`), so no step is saved: the drawing's
  record says what is still owed. A note the image provider refuses is
  marked `refused` and never told again (`orWithoutNote`). A place brings
  its picture "as the story left it"; a sample's cast drops the requests
  (`sample/inputs.ts`).
- What the cast review may draw again (KI-965, SW-188): `standing` in
  `stage/job.ts` reads the story's last three finished renders and
  `drawingStands` (`stage/keep.ts`) says of each drawing whether the
  newest of them that shows it (`itemsShown`, from the spec's pictures) was
  finished after it was made, and was not left with a fault. A flagged
  drawing that stands is `kept` in `castReview.flagged` and not redrawn;
  `reviewTiles` puts it after the others where the sheet is too small.
- A running render's progress (KI-964, `apps/web/src/animation-plan.ts`):
  `renderProgressEvent` takes the project's newest `JOB_PROGRESS` only when
  it is no older than the running render job's start; `progressWords` says
  the part of the work from how the line starts (`RENDER_PARTS`), so a new
  progress line in `stage/job.ts` that starts otherwise reads "Working on
  the pictures and sound"; `lastStepWords` says how long ago it was, and
  after `QUIET_AFTER_MS` (90 minutes; the longest planned wait, for the
  AI's batch service, is an hour) that this is longer than a step takes.
- A job that is being stopped saves nothing (KI-938,
  `modules/story/src/checkpoint.ts`, `stage/job.ts`): `step()` throws when
  the job's signal is aborted after the step's work, so nothing worked out
  during a shutdown is saved; the render's catches that carry on after a
  failed model call throw first when the job is being stopped
  (`ctx.signal.throwIfAborted()`; in `cast/service.ts` the library's own
  signal). A call the stop cut short is never taken for a call that
  failed, and the next run works the step out again.
- An empty AI account stops the render (KI-938, SW-173): the provider
  carries a reply that says the account has no credit left, or is at a
  spending limit (KI-945, SW-179: the admin's limit by its sentence, HTTP
  400; the monthly cap by its code alone, HTTP 429 with `SPEND_CAP_CODE`),
  as status 402 (`saysOutOfCredit` in
  `packages/providers/src/anthropic/anthropic.ts`; `outOfCredit` in
  `packages/providers/src/types.ts` reads it), every catch of the render
  throws it on, and `RenderRun.run` reports it once as `AI_CREDIT_STOP`
  (`aiCreditStop`, `creditStopOf` for a catch that sees both accounts,
  `aiCreditStopOr`): a `NonRetryableError` in plain words, with nothing
  saved for the step in hand.
- What a stopped job left behind (KI-938, `packages/pipeline/src`):
  `closeInterruptedCalls` (`interrupted-calls.ts`) closes a job's calls
  still recorded as RUNNING as FAILED with `INTERRUPTED_CALL_NOTE` and
  makes up no cost; a request out with the batch service is left. The
  runner calls it at the start of every attempt and after it fails or
  requeues a job whose worker died (`closeCalls` in `runner.ts`); a call
  answered after all writes over the same row (`context.ts`).
  `adoptRetriedBatches` (`batch.ts`) gives the batch rows still out of the
  job an owner's Retry replaced to the new job, and `askInBatch` reads the
  answers that job was already charged for again. `onJobFailed`
  (`project-service.ts`) marks the waiting or running row of a render
  whose job failed for good FAILED (`RENDER_ABANDONED_NOTE`,
  `RENDER_UNFINISHED_NOTE`); `handleFailure` closes the row of one whose
  episode was stopped (`RENDER_STOPPED_NOTE`).
- A failed render keeps its chunks (KI-938, SW-172,
  `stage/chunk-store.ts`): they are deleted only when the render's MP4 is
  stored (`deleteChunks`), so Retry on a failed render's job takes the
  parts already made; `sweepChunks` clears those older than `CHUNK_TTL_MS`
  (seven days) whose render has no job queued or running.
- The final picture check fits its ceiling (KI-937, SW-175,
  `modules/episode-media/src/vision-review.ts`, `qa.ts`):
  `fitReviewFrames` keeps the frames the cap allows (`MAX_REVIEW_FRAMES`)
  and takes one call's worth fewer at a time (`SHEETS_PER_CALL` sheets of
  `FRAMES_PER_SHEET` frames), evenly across the cut, until
  `reviewEstimateUsd` fits the job's ceiling
  (`DEFAULT_MAX_REVIEW_COST_USD`, US$1) and the frame project's cap; one
  call's frames are always kept. The report's review carries
  `framesLeftOutForPrice`. A review whose single call does not fit is
  still refused by `reviewFrames` (finding `vision-review-budget`).
- Small fixes (KI-940): `assemblyAudio` in `modules/voice/src/service.ts`
  joins a narration once when two asks come at once (`joining`,
  `joinAssembly`); `plainError` in `packages/core/src/attention.ts` and
  `ownerFailure` in `modules/animation/src/sample/service.ts` drop the
  code's name for an error ("NonRetryableError: ") from a sentence shown
  to the owner.
- One figure for the whole episode (KI-942, SW-177,
  `packages/core/src/episode-hold.ts`):
  `wholeEpisodeBudgetUsd(expectedTotalUsd, setAsideUsd)` is the larger of
  the expected total and what is set aside once the stories have started,
  in whole dollars rounded up. `makeRestMoney`
  (`apps/web/src/first-story-plan.ts`) says it before "Make the rest" and
  the budget hold says it after (`budgetWholeAll`, `budgetWholeOne` in
  `ownerHold`). `moneyHoldOf` in `apps/api/src/episode-views.ts` gives a
  budget hold `expectedTotalUsd`, and gives the stop after the first story
  `restStories` and, where only the owner starts a story's paid steps,
  `restLaterUsd` (`restLaterUsdOf`); the choice then carries `aboutUsd`
  and `laterUsd`, which `makeRestPrices` and `makeRestNote` say under the
  button. Details show no raw codes (`DETAIL_CODES`, `plainDetails`);
  `budgetHoldHint` (`apps/web/src/episode-plan.ts`) shows only with the
  choice that raising the budget answers; a render refused for its cost is
  worded by `RENDER_COST_REFUSALS`
  (`modules/animation/src/stage/service.ts`). No cap, share or check is
  changed.
- Grants for one step (KI-942, SW-176, `modules/judge/src/episodes`): a
  step over a limit that the episode's budget does not raise holds with
  `numbers.grantUsd` and a choice that names the amount: the presenter's
  lines and parts (`frameScriptBudgetHold`, `frameGrantOf`, `grantFrame`
  in `steps/producing.ts`, keys `frame-grant:…`), a script cut for the
  runtime (`tightenBudgetHold`, `tightenGrantOwed` in
  `steps/runtime-actions.ts`, key `story-grant:tighten:…`), as the final
  check and the packaging already did (`steps/qa.ts`). `GRANT_LABEL` in
  `packages/core/src/episode-hold.ts` reads the choice and words it
  (`stepShortBy`, `stepAllow`, `allowMore`). `grantAnswer`
  (`steps/assembling.ts`) gives one grant for one answer to that exact
  hold, the owner's own (`ownerAnswer` in `steps/common.ts`), never the
  Director's clearing of it. `grantFor` (`fix-routes.ts`) writes the
  grant, an `EPISODE_BUDGET_GRANTED` event with `holdKey`, in one
  transaction under the episode's lock, and only if it fits the episode's
  budget; otherwise nothing is written and the episode holds on
  `<key>:episode`.
- What the pages that poll read (KI-943, SW-178): the render list is the
  newest `ANIMATION_RENDER_LIST_LIMIT` (30) renders without report or spec
  (`list`, `RENDER_COLUMNS`, `toRenderSummary`, `videoLengths` in
  `modules/animation/src/stage/service.ts`; `AnimationRenderSummaryView`
  in `packages/core/src/contracts/animation.ts`), with the render under
  way and the newest finished one added where the list is full; a report
  is read when its render is opened (`get`; `openRender`, `linkedRender`,
  `ReportRead` in `apps/web/src/animation-plan.ts`). The Voice page reads
  the runs it does not show narrow (`RUN_SUMMARY_SELECT`,
  `loadRunSummaries` in `modules/voice/src/views.ts`). The storyboard's
  inputs read takes without their alignment
  (`modules/storyboard/src/views.ts`). The first story's page has its
  spend added up by the database (`firstStorySpend` in
  `apps/api/src/first-story.ts`) and does not start a failed captioned
  preview again for `PREVIEW_RETRY_MS` (10 minutes). The Judge panel reads
  `JUDGEMENT_VIEW_SELECT` (`modules/judge/src/views.ts`). `project_events`
  has an index by project, type and time (migration
  `20261224090000_project_events_type_index`); it holds off writes to that
  table while it builds, so it is pushed while nothing runs.
- A read that can spend (KI-947, SW-181,
  `apps/api/src/routes/episodes.ts`): `GET
  /api/channels/:ref/episodes/readiness` may refill a channel's topic
  ideas, a paid call, and a read needs no `x-studio-action`. It starts a
  set only where `sec-fetch-site` is absent or `same-origin`
  (`fromStudio`); any other request gets its answer and makes nothing.
- What a log line never carries (KI-949, `REDACTED_PATHS` in
  `apps/api/src/logger.ts`): the authorization, cookie and set-cookie
  headers, the request headers an HTTP client's error keeps, and
  `password`, `apiKey`, `secret`, `token`, the access and refresh tokens
  and the client secret in both spellings, at the top of a line and one
  level in. Nothing logs these today; the list is a net.
- Web text in the research's source lines (KI-948,
  `modules/research/src/prompts.ts`): `sourceRow` keeps a used source's
  title, author, publisher and date on its one row of the synthesis
  prompt, and `openCopyNote` gives an open copy's title as one quoted
  line; `sourceLine` (`modules/judge/src/packaging.ts`) does the same for
  a description's sources. Still outside the fence of KI-928: the story's
  evidence table and the Judge's artifact text.
- The guide version of a new story (KI-952, open): a story of an episode
  is created on the version its episode holds (`channelGuideId:
  e.channelGuideId` in `modules/judge/src/episodes/steps/commissioning.ts`
  and `steps/runtime-actions.ts`). In
  `modules/animation/src/channel/service.ts` only `setModernAnchors` moves
  an episode on, and only from the version just before (the seed's steps
  do the same); a rule made from a note and a save of the guide make a new
  version and move no episode.
- Sound (KI-953, SW-182, `packages/render/src/mix.ts`, `loudness.ts`): the
  presenter's parts are levelled by their speech; a short fade is made per
  sample (`SPOT_FADE_IN_MS`, 5 ms); the master's sound is
  `MASTER_AUDIO_BITRATE` (384 kb/s, `episode/concat.ts`).
  `LevelInformation` says how even the narration is (`speechSpread`; the
  check `narration-level`, information only) and where the music sits
  under the voice (`musicUnderVoiceWords`).
- An upload's sign-in (KI-954, SW-183, `modules/judge/src/publisher.ts`):
  one that cannot be read is looked at again for `SIGN_IN_WAIT_MAX_MS` (an
  hour), then the publication fails with nothing sent. The state of the
  sign-in with Google is signed with a key of its own (`stateKey` in
  `youtube.ts`, KI-950).
- What an estimate says beside its price (KI-956): `look`, the drawing
  guides the story will get and why (`storyLook` in
  `stage/direction.ts`), and `lastLike`, what the last render like it cost
  and how long it took (`lastRenderLike` in `stage/render-history.ts`).
  Information only.
- The owner's choice of a story's look (SW-184): `chooseLook` in
  `modules/animation/src/stage/service.ts` keeps it in the project's
  `metadata.look` (`StoryLookChoice`) and records `STORY_LOOK_CHOSEN`;
  refused once a render was asked for. A render's job input carries it
  (`AnimationRenderJobInput.look`), and `periodAs` and `storyAnchors`
  read it before the story's own words.
- A rejected person, pose or thing (KI-957, SW-185): `shouldPaint` in
  `cast/service.ts` gives it one round more in a render asked for after
  the rejection (`rejectedBefore`), with seeds of its own; its record
  then holds `freshRound`, and it is not tried again.
- The music of an episode's stories (KI-958, SW-186): `planMusicCues`
  takes the tracks heard before (`heard`), read by `tracksHeardBefore` in
  `stage/render-history.ts` from the last finished render of each story
  that finished before this one first did.
- A storyboard answer cut off at its limit (KI-960, SW-187): the paid
  calls are in `modules/storyboard/src/asking.ts`. The step of a cut-off
  call keeps `{ cutOff: true }` in the checkpoint, and its two halves are
  the steps `<step>.a` and `<step>.b` (`halfSteps` in `config.ts`).
  `isOutputCutOff` in `packages/providers/src/types.ts` knows the case.
- A round of choreographer calls in one batch (KI-962): `shareInBatch` in
  `stage/job.ts` gives how many of its calls, from the first, fit under
  the ceiling at the batch's price; the others are asked one by one.
- The cast review's sheets (KI-963): `reviewTiles` in
  `stage/direction.ts` picks at most `REVIEW_TILES` (30) drawings a sheet:
  places, people, then the poses of the people in the most scenes. The
  rest is counted in `castReview.leftOut` on the render's report.
- A second upload of a cut (KI-331): the refusal's last words are
  `CONFIRM_NO_COPY` in `packages/core/src/episode-final.ts`, held by the
  server that asks and by the page that offers the tick.

### Fixes from the audit of 2026-12-25, wave 1 (SW-190 to SW-195)

- A story that is made stays (KI-968, SW-190):
  `modules/judge/src/episodes/steps/made.ts` says what made means
  (`madeFrom`, `alreadyMade`, `finishedWork`; `madeNow` reads it again
  inside the transaction that would drop a story). `droppedBy` in
  `steps/ordering.ts` takes a drop only of a story that is not made, and
  none at L0. `keepableEvent` finds the finished render nobody kept, and
  `offerAgain` in `steps/common.ts` says when it is offered again.
  `fixOutcome` in `steps/first-story.ts` tells a "Fix this" that was
  made, failed or was refused. `fixLines` in `fix-routes.ts` splits the
  owner's words into lines that the render's input takes (8 lines of 500
  characters).
- A render waits for a service (KI-969, SW-191): `ServiceWait` in
  `modules/animation/src/stage/service-wait.ts` holds one try's
  allowance. `outlast` wraps a call: a passing failure (`isPassing`) is
  waited for and the call made again, each repeat past the render's
  ceiling first. `PictureFaults` counts asks a picture and tells one that
  never comes from a service that is down; the count of tries a picture
  ended alone is saved with the job's progress (`left`). `askBatches` in
  `look.ts` runs the look judge's batches this way and stops after two
  silent calls once the waiting is used up. `storageFailed` tells a
  storage that is away from a file that is missing. `accountStopOf` and
  `notAnswering` in `job.ts` write the sentences the owner reads.
  `stopsTheJob` in `packages/providers/src/types.ts` knows the refusals
  that no waiting mends.
- A job waits for a service (KI-970, SW-192):
  `packages/pipeline/src/retry.ts` (`serviceFault`,
  `serviceRetryDelayMs`, `databaseAway`, `transactionMayPass`),
  `giveTryBack` in `queue.ts`, `asAttempt` and `partSaved` in
  `attempt.ts` (whoever stores a part of a job's work says so), and
  `writeAgain` in `write-again.ts`: a job's outcome, its saved progress
  and a paid call's row are written again while the database is away.
  `packages/providers/src/s3/s3.ts` repeats a storage request
  (`RETRY_PAUSES_MS`, `TRANSFER`), and `storageUntil` in `storage.ts` ends
  a job's reads when it is stopped. A take of a narration that waits is
  PENDING with its reason (`VoiceAway`, `voiceDown`, `storageDown` in
  `modules/voice/src/stage.ts`). The first line of a waiting job's error
  is `serviceAwayError`, read back by `serviceAwayWords`, both in
  `packages/core/src/episode-progress.ts`.
- Research asks again (KI-971, SW-193): `mayPass`, `leftOpen` and
  `ASK_AGAIN_MS` in `modules/research/src/stage.ts`; the owner's notes
  come from `loadReviewerNotes` and stand in the prompts as
  `reviewerBlock`. `wellFormed` and `cutText` in
  `packages/core/src/well-formed.ts` keep half characters out of requests
  and rows. `quotesInOrder` in `modules/story/src/evidence.ts` puts a
  supporting quote first, and for a myth the contradicting one. An error
  in the middle of a streamed AI answer gets the status of its type in
  `packages/providers/src/anthropic/anthropic.ts`.
- A story aims at the room that is left (KI-972, SW-194):
  `storyAimMinutes` in `modules/judge/src/episodes/story-project.ts`,
  kept as `aimMaxMinutes` in the project's metadata and read by
  `runtimeTarget` in `packages/core/src/story.ts` (`limitSec` is what
  blocks). `cutTarget`, `cutLengthOf` and `versionTarget` hold a cut
  length;
  `performanceBudget` in `modules/script/src/performance.ts` holds the
  pauses. `stopsOfNotes` and `OWNER_NOTE_STOPS` say where a note of the
  owner goes; `modules/script/src/told.ts` holds what a script's writer is
  told of rejections, notes and the other stories.
  `withStoryFictionPolicy` adds the channel's no-fiction rule to the
  story steps.
- How figures and names are said (KI-973, SW-195): §16 for the readings;
  `changedReadings`, `takesWithOldReadings` and `worthAListen` in
  `modules/voice/src/runs.ts`, `runNames` in `service.ts`
  (`NarrationKeptBy`: a storyboard, or the presenter's parts).

### Fixes from the audit of 2026-12-25, wave 2 (SW-196 to SW-201)

- The button after a failed check (KI-974, SW-196): `storyFix` in
  `apps/web/src/story-fix.ts` and `scriptFix` in `script-fix.ts` choose
  the first button from what stopped the step; `wholeBrief` puts the
  failed checks and the owner's last request into one note. `savedReport`
  and `editorialActions` in `apps/api/src/script-views.ts` say what the
  page may offer. `CheckFinding` in `packages/core/src/script-checks.ts`
  keeps the section with each fault, so that only those sections are
  written again. `STEP_PRICES_USD` and `stepAsk` in
  `packages/core/src/step-prices.ts` hold the usual cost of a paid step
  and its question. `refuseStoryPreviewRender` in
  `packages/pipeline/src/project-service.ts` refuses a render of a part of
  an episode's story, and `STORY_PREVIEW_WORDS` says why; `refuseBehind`
  there refuses a paid fix asked for from a page that shows an older
  version (`expectedNewest`).
- Recording a story (KI-975, SW-197): `storyStep` and `frameStep` in
  `apps/web/src/next-step.ts` are the steps of a story and of the
  presenter's lines; `storyOnEpisode` reads what the episode's page says
  of the story, so that a wait is the same on both. `recordCard` in
  `voice-plan.ts` makes the card with the price. `approveWaits` in
  `modules/voice/src/views.ts` counts the takes still to approve, and
  `approveStops` in `voice-plan.ts` lists what the approval waits for.
  `levelMoves` and `channelAutonomy` in `apps/api/src/channel-autonomy.ts`
  count what a higher level would start, and `autonomyAsk` in
  `ask-plan.ts` asks it.
- Whose turn it is (KI-976, SW-198): `episodeWaitsOf` and
  `episodeNeedCard` in `packages/core/src/attention.ts` make the cards of
  an open episode from its progress view; `BoardCache` in
  `apps/api/src/board-cache.ts` reads the open episodes once for Home, the
  badge and Operations and shares the answer for 3 seconds.
  `episodeAlerts` in `studio-operations.ts` does the same for Operations.
  `storyOwnerStepOf` and `startedWords` in
  `packages/core/src/episode-progress.ts` give the step and the time it
  began; `JOB_STARTED_AGAIN` in `episode-views.ts` finds a job that had
  worked before its present start.
- The storyboard and its stage (KI-977, SW-199): `STAGE` and `sentPrompt`
  in `modules/storyboard/src/prompts.ts` close every planning call of a
  channel with people in every shot (`STORYBOARD_PEOPLE_VERSION`).
  `writtenDevice` and `drawable` in `rules.ts` find planned writing.
  `nearestPoint` in `spine.ts` corrects a cut point by at most four words.
  `repairPartition`, `repairFindings`, `keepFromBefore` and `applyRepair`
  in `normalize.ts` choose what a repair is asked for and what it may not
  lose; `takesAway` and `movesElsewhere` in `taken-away.ts` read what the
  owner's words ask to be gone. `shownBetween` in `anachronism.ts` finds a
  must-show in the neighbouring shots. `LISTED_DIGEST_MAX_CHARS` in
  `modules/judge/src/artifacts.ts` is the room the Judge has for every
  shot.
- The people of a story (KI-978, SW-200): `namesSeveral` and `castHead` in
  `packages/core/src/contracts/cast.ts` read who is a group; `castAs`,
  `drawnAs` and `splitGroup` in `modules/animation/src/stage/rules.ts`
  cast them. `plainWords` in `plain-words.ts` takes writing out of a
  description and keeps the rest. `trimmedCast`, `unplayedOf` and
  `planTold` in `direction.ts` hold the limit and tell what became of each
  person; `askForStagedPoses` and `posesTold` in `plan.ts` do so for
  poses. `stagedPoseNeeds` in `estimate.ts` counts them in the price.
- The presenter's lines (KI-979, SW-201): `FRAME_CHECKS` in
  `modules/script/src/episode.ts` lists the checks, with `OPENING_CHECK`
  for the opening and `checkEcho` for a link that repeats a story;
  `FRAME_CHECKS_PRECHECKED` in `modules/judge/src/verdict.ts` ties them to
  the Judge's questions. `onceMoreWhenCutOff` asks once more for an answer
  cut off at its length. `acceptedLength`, `coveredBy` and
  `alreadyAccepted` in `modules/judge/src/episodes/runtime.ts` carry one
  "go on" to the later length checks.

### Fixes from the audit of 2026-12-25, waves 3 to 6 (SW-202 to SW-229)

- What the painter is asked for (KI-980, SW-202): `posePrompt`,
  `propPrompt` and `setPrompt` in `modules/animation/src/cast/prompts.ts`
  put the action, the thing's own name and a near view first, for new
  stories. `ownFaceOf` in `own-face.ts` says which things keep a face.
  `retryPrompt` in `service.ts` words a second try by what to draw;
  `WRONG_THING_REASON` in `qa.ts` and `keptAsOther` mark a thing that
  stayed of another kind.
- What a new story's shots promise (KI-981, SW-203): `checkCastPlan` in
  `modules/animation/src/stage/direction.ts` adds an object of the
  storyboard's list that a shot must show and the plan has no drawing of;
  `notAThing` keeps holes, doors and signs out. `realSizeOf` and
  `likelySizeOf` in `scale.ts` hold the sizes.
- What a scene is for (KI-982, SW-204): `shotBrief`, `stressedOver` and
  `stagingShown` in `modules/animation/src/stage/prompts.ts` tell the
  choreographer the scene's purpose, its stressed words and the staging it
  had; `withEarlierNotes` in `staging.ts` keeps every note.
  `directReviewCast` in `direct-review.ts` gives the director the lists of
  people, things and places. `headedRight` in `heading.ts` mirrors a pose
  drawn facing left. `NEW_STORY_SUFFIX` in `types.ts` is the mark of the
  new words. `saveStorySound` in `sfx/preview.ts` keeps a render's sound
  plan.
- Steady people and air (KI-983, SW-205): `actorBodyAt`, `talkAt` and
  `closingAt` in `packages/render/src/compositions/stage-motion.ts` carry
  the sway over a cut, let talking grow in and a bubble shrink away;
  `presenterBlinks` in `presenter.tsx` blinks. `musicRests` and
  `belowMusic` in `packages/render/src/effects.ts` set each background
  sound. `faceTheAction` and `facedInTheEnd` in
  `modules/animation/src/stage/places.ts` turn people to what they look at
  or point to.
- A finished story changed in the owner's words (KI-984, SW-206):
  `aimWords` and `ownerFixes` in
  `packages/core/src/contracts/render-words.ts` turn a note into fixes,
  for the scenes whose time or number it names; `renderMoney` there says
  what the new video can cost. `askForRender` in
  `modules/judge/src/episodes/fix-routes.ts` starts it within the caps,
  and `earlierVideoHold` in `steps/producing.ts` offers the earlier video
  back.
- A rehearsal of the whole episode (KI-985, SW-207):
  `scripts/rehearsal/run.sh` starts the real server with stand-ins and
  `journey.ts` taps as the owner does; `scripted-ai.ts` gives the answers,
  `faults.ts` what goes wrong, `prices.ts` compares what was said with
  what was charged. Its notes are at the head of `run.sh`.
- Captions (KI-988, SW-210): `buildCaptionCues` and `breakCost` in
  `packages/render/src/compositions/captions.ts` cut a caption where the
  sentence reads best; `writtenWords` in
  `packages/core/src/written-words.ts` gives the words as the script
  writes them, for the picture, the caption file and the page alike.
  `storyPreviewKey` in `modules/episode-media/src/story-preview.ts` names
  the lighter copy of a finished story for a phone.
- The last page before publishing (KI-989, SW-211): `againLines` and
  `beforePublic` in `apps/web/src/episode-final-plan.ts` say what a change
  costs and what goes out; `presenterRemake`, `packageRemake` and
  `storyRemake` in `modules/judge/src/episodes/remake.ts` read those
  prices from what the same steps cost before.
- One upload, one video (KI-990, SW-212): `nextUploadTry` in
  `modules/judge/src/publisher.ts` says whether an upload may be tried
  again: one that may have arrived is never sent again by itself.
  `UPLOAD_SCOPE` and `READ_SCOPE` in `youtube.ts` are checked when the
  channel is connected.
- Names, checks and prices in plain words (KI-993, SW-215):
  `pronunciationSuggestions` in `modules/judge/src/pronunciation.ts` asks
  once for all open names of a recording; `namesHelp` in
  `apps/web/src/voice-plan.ts` shows them. `findingSaid` and
  `putRightFirst` in `packages/core/src/storyboard-words.ts` word the
  storyboard's findings.
- Research is kept (KI-995, SW-216): `applyReview` and `reviewUnavailable`
  in `modules/research/src/review.ts` treat the reviewer's remarks as
  remarks; `savedFor` in
  `modules/judge/src/episodes/steps/commissioning.ts` keeps the paid
  answers when it is written up again. `leftToYou` in
  `apps/web/src/research-plan.ts` lists what the owner still decides.
- The plan is mended (KI-996, SW-217): `repairRefs` and `presentationFor`
  in `modules/story/src/repair.ts` put labels and keys right;
  `unknownProperNouns` and `unknownNamesInTitle` in `text.ts` find names
  the evidence does not have.
- The script check (KI-997, SW-218): `doubtTold` in
  `modules/script/src/evidence.ts` asks whether a doubt is about the claim
  it stands beside; `DOUBTS` in `wording.ts` lists the words. `castInfo`
  and `namedIn` in `scope.ts` say who is meant by a name or a rank.
  `testing-lies.ts` holds the honest sentences and the planted lies of
  each rule. `wordsMark` in `carry.ts` marks the words the fact check
  read.
- Paid answers are mended (KI-998, SW-219): `mendAnswer` in
  `packages/providers/src/mend.ts` puts slips right that can be read in
  one way, before the same schema judges the answer; a module allows more
  with one `mayMend` line. `askedAgain` in `types.ts` asks once more and
  says what was wrong.
- Stories told, not footnoted (KI-999, SW-220): `withEpisodeStory` in
  `modules/script/src/prompts.ts` tells the writer how much sourcing a
  listener bears, with `SOURCES_MAX` and `HEDGE_MAX` in `craft.ts`.
  `mendFrameOutput` and `mendsKept` in `episode.ts` put slips of the
  presenter's writer right and keep a repair only where it is better.
- Which story next (KI-1008, SW-229): `askedNext`, `storiesTargetNow` and
  `storyBeingMade` in `modules/judge/src/episodes/steps/first-story.ts`
  hold the stop after each finished story; `storiesToStart` in
  `apps/api/src/first-story.ts` lists what can be picked, and `nextChoice`
  and `makeNextNote` in `apps/web/src/first-story-plan.ts` say it with its
  price.

## 20. Decisions

| # | Decision | Why | Alternative |
|---|---|---|---|
| D1 | Modular monolith, pnpm workspaces, TypeScript everywhere | One deploy, one language, shared types between API and UI | Separate services (rejected: premature) |
| D2 | Fastify 5 | Fast, typed, mature plugin ecosystem, good logging (pino) | Express (older, slower, weaker types) |
| D3 | Prisma 7 (pinned exactly to 7.10.0) | Readable schema doubles as documentation; first-class SQL migrations (`migrate deploy` as Railway pre-deploy); Prisma 7 has no Rust query engine, so Docker is simple | Drizzle (lighter, but schema is less readable for review). Note: the `prisma` npm `latest` tag currently points to an 8.0 **RC** — do not `pnpm add prisma` without a version. |
| D4 | Postgres as the V1 job queue | Zero extra infrastructure, transactional with state changes, scales to several workers | Redis/BullMQ now (unneeded) |
| D5 | Added `STORYBOARD_REVIEW` status | Storyboard approval must happen **before** paid visual generation; the brief's list only had VISUAL_REVIEW after generation | Approve after generation (wastes credits) |
| D6 | Added `RESEARCH_REVIEW` status | Research is a mandatory approval gate; RESEARCH_COMPLETE now means "approved" | Treat RESEARCH_COMPLETE as the review state |
| D7 | Order EDIT → RENDER → QA (status list order) | Final QA should inspect the rendered file; pre-render checks can be added to the EDIT stage | QA before RENDER (job list order in the brief) |
| D8 | Mock publish never sets PUBLISHED | "Do not fake successful external API calls" | — |
| D9 | Basic auth required in production | The dashboard can spend money once real providers exist | No auth (unsafe on a public Railway URL) |
| D10 | Script = language-neutral scenes; narration per language | Visual timeline, research and assets are reused across languages | One script copy per language |
| D11 | esbuild bundle of the API, npm deps external, build fails if an external import is unresolvable from `apps/api` | Fast startup, no TypeScript at runtime; the check prevents a class of "works locally, crashes on Railway" bugs (it caught one during development) | Running TypeScript with tsx in production |
| D12 | TypeScript 7.0 (native compiler) for type checking | Current stable major; used only for `tsc --noEmit`, runtime uses esbuild/Vite | TS 6.0 (fallback if a tool needs the JS compiler API) |
| D13 | Remotion for infographics, FFmpeg for assembly (planned) | Deterministic React-based graphics; FFmpeg is far faster for 10–15 min assembly and loudness normalisation. **Remotion requires a paid company licence for organisations above its free-use threshold — check before adopting.** | Remotion for the whole edit (slow to render long videos) |
| D14 | Tavily is the primary `ResearchProvider`; the stage depends only on the interface | Tavily returns full page text (`/extract`) as well as search results, which verbatim quote checking needs; Claude does all judgement | Claude server-side web search/fetch (planned alternative), Exa |
| D15 | Evidence = verbatim quote from retrieved full text, verified by code | A model can misquote; a quote that is not in the document is discarded, so every stored citation is checkable. Snippet-only evidence never reaches a claim | Trusting model-extracted facts |
| D16 | Deterministic verdict rules after the model's synthesis | The source hierarchy and "a myth needs counter-evidence" are policy, not model judgement; every change is recorded | Prompt-only rules |
| D17 | Quality-gate failure = non-retryable job failure, dossier kept as DRAFT, project FAILED | A failed gate needs a human decision (rewind, brief, thresholds), not a silent re-run that spends again | Automatic retries |
| D18 | Added source type `GENERAL_WEB`, distinct from `GENERAL_REFERENCE` | Encyclopedias and SEO pages are different evidence; the gate limits the general-web share | One "general" bucket |
| D19 | One model (`AI_MODEL`, default `claude-opus-5-5`) for every research task, with per-task effort (plan/synthesis/review high, triage/reading medium) | Reading decides which quotes exist at all; quality there matters most. A cheaper model for reading is a cost lever to evaluate with real runs | Haiku/Sonnet for reading |
| D20 | Anthropic server-side refusal fallback enabled (`fallbacks: "default"`) | A safety-classifier false positive on historical material would otherwise fail a read; the served model is recorded and priced | Fail the call |
| D21 | Costs from usage × configured prices, labelled ESTIMATED | Neither Anthropic nor Tavily returns dollars per call; inventing "actual" costs is not allowed | — |
| D22 | Open-access copy for unretrievable scholarly works, strict same-work matching | Without it JSTOR/publisher refusals push the dossier toward popular sources; a wrong "copy" would misattribute words, so matching is conservative and the reader is told to confirm | Use the abstract/snippet (not allowed for key claims) |
| D23 | Sources, retrieved texts and readings are shared across dossier versions | A retry or v2 re-fetches only failures and re-reads only new documents | Re-research from scratch each version |
| D24 | Retries resume from saved progress (`jobs.checkpoint`) | The first live run re-paid the plan, 48 searches and triage on each automatic retry after a deterministic failure; resuming makes a retry cost only the step that failed | Fewer automatic retries (still wastes the first repeat) |
| D25 | Schema-in-instructions fallback when structured outputs reject a schema as too complex | The compile limit is unpublished; a fallback with the same validation avoids guessing a schema shape that fits | Redesigning the synthesis schema blind; splitting synthesis into several calls (more input tokens) |
| D26 | Railway settings live on the service, not in `railway.json` | Railway deprecated Config as Code; new services cannot read it, and its GitHub import splits pnpm monorepos into per-package services | Railway IaC (`.railway/railway.ts`), applied with the Railway CLI — possible later |
| D27 | Story mining and architecture are two jobs with a human curation status (STORY_SELECTION) between them, and a human gate (STORY) after | The AI proposes; the editor decides what goes in before any architecture work is paid for, and approves the blueprint | One STORY job that picks the units itself |
| D28 | Historical status/confidence computed from the linked claims' verdicts; the critic scores appeal only | Trust must come from the evidence the research gate already judged, not from a model's impression; scoring appeal separately makes the ranking formula explicit | Model-assigned confidence |
| D29 | Evidence rules remove a candidate rather than letting it through with a warning; a top-up pass replaces removals | An invented person or figure must never reach the editor's shortlist; the removal reasons are shown and fed to the top-up prompt | Flag and keep |
| D30 | Candidate ↔ claim links are rows (`story_candidate_claims`); architecture sequences keep claim keys in JSON with sources derived and re-checked by the gate | FK links make candidate evidence impossible to dangle; sequences are a blueprint whose shape will change with the script stage, and the dossier version is fixed per architecture | A join table per sequence |
| D31 | A reviewer's corrected architecture is kept only if it has no more evidence problems than the draft | A revision can fix framing but can also introduce new unsupported material; the deterministic count decides | Always trust the revision |
| D32 | Architecture story evidence = the selected units' own claims; other dossier claims only as labelled background (`contextClaims` with a purpose), never adding a story, person, event, figure, date or beat | The editor's selection must define the film; background can explain but not extend it. Kept checkable: separate keys and sources, deterministic gate checks | Any approved-dossier claim as evidence (the first version) |
| D33 | Engine version per pack and architecture; v1 and v2 contracts as zod unions | Existing records stay readable without a data migration; new jobs always write version 2 | Rewriting engine-1 rows |
| D34 | Four information classes, checked per beat by code | "Creative freedom applies to presentation, not to historical truth" needs labels the code can verify, not prose guidance | Prompt-only rules |
| D35 | A PROBABLE claim needs a worded hedge (`HEDGE_PATTERN`), not only a label | Editor's decision: the wording must reflect PROBABLE status; a label alone lets "X happened" through | Treat PROBABLE as established |
| D36 | The reconstruction budget (40% / 25%) only warns | Editor's decision: how much reconstruction a film needs is an editorial judgement | Hard limit |
| D37 | One POV and up to two composites before a warning; fiction may observe real people, never interact with them or perform documented actions | Editor's decision; keeps fiction out of the record while allowing an immersive viewpoint | No composites |
| D38 | Two reviewers — story editor, then fact checker with the last word | Editor's decision (≈ $0.70 more per architecture); drama and truth are different jobs and the evidence must win | One reviewer |
| D39 | Story value and historical value scored and shown separately; appeal = story × (0.6 + 0.4 × history/10) | Narrative potential must be ranked separately from historical confidence; the floor keeps weakly evidenced stories visible | One blended score |
| D40 | Content opportunities only after the gate passes; rule-breakers removed, not failed | A failed draft is not worth packaging; opportunities are suggestions, the architecture is the deliverable | Fail the job |
| D41 | Opportunities name beat ids and store claim links (rows) | Short → beats → claims → sources stays traceable, and FK links cannot dangle | Free-text references |
| D42 | The content package endpoint is read-only and API-first | The production layer does not exist yet; fixing the request shape now lets production implement it later without UI work | Generate shorts now (out of scope) |
| D43 | Generic illustrations only in production prompts | Editor's decision: no topic facts may leak into other documentaries | Topic examples |
| D44 | Revisions reuse the STORY_ARCHITECTURE job and pipeline; the brief and checklist are its input | One code path for building and checking an architecture: the same rules, both reviewers and the gate apply to every version, so a revision cannot skip a check | A separate revision stage |
| D45 | A revision is always a new version linked to its base (`revision_of_id`, provenance); it supersedes only if it passes its gate | "Never silently overwrite the previous architecture"; a failed revision must not cost the editor the version they were reviewing | Edit in place, or supersede on start |
| D46 | Approving a version supersedes the earlier approved one (kept, event) | One approved architecture at a time keeps the content package and later stages unambiguous; nothing is deleted | Several approved versions |
| D47 | Revisions and angles may use units the editor approved but did not select ("reserve"); plain builds do not | Replacing a sequence needs somewhere to go inside the editor's own decisions; unapproved or rejected units stay out | Selection only (restructuring could only cut), or the whole pack |
| D48 | The architect's change log is shown next to a diff computed by code; unaddressed aspects warn, never fail | The model's account can overstate what changed; measuring it gives the editor a check, and a subtle change may still answer the brief | Trust the change log; fail on unaddressed aspects |
| D49 | Alternative angles are a side job with its own table (`story_explorations`), not a phase | Exploring must not move the project or invalidate the version under review; angles are treatments to compare, not architectures | A phase between selection and architecture |
| D50 | "Materially different" is a deterministic rule over mode, POV, opening, human anchor, question and structure | A model asked for three angles can return one film three times; a rule makes "different" checkable and the reasons visible | Trust the model |
| D51 | Opportunity decisions follow the latest architecture that passed its gate | A failed revision's draft must not lock the opportunities of the version still under review | The latest version, whatever its status |
| D52 | The script reuses the milestone-1 `scripts` / `scenes` / `scene_narrations` tables and adds `script_blocks` (+ claim links) | The language-neutral design (D10) already fits: a section is a scene, its words a narration; blocks give the structure (class, delivery, visual, evidence) as rows, so claim links cannot dangle | A JSON script blob |
| D53 | The SCRIPT gate blocks approval, not review | The editor must see and fix what failed (edit a block, rewrite a section); hiding a failed draft behind FAILED would cost a whole regeneration | FAILED on a blocking finding, as research does (D17) |
| D54 | A fifth information class, FRAMING, for connective narration | Transitions and questions are neither documented nor fiction; letting them carry no facts keeps the four classes honest | Force every line into one of the four |
| D55 | Section regeneration copies every other section unchanged into the new version, with no model calls | "Regenerate the relevant section, not the entire documentary": cheaper, and the editor's edits and decisions elsewhere survive | Regenerate the whole script with the section emphasised |
| D56 | Editor changes are in place on the version under review, with the generated text kept and every change logged | Making a version per keystroke would bury the real versions; the log and `generated_text` keep what changed and from what | A new version per edit |
| D57 | Reviewers return targeted patches (edit / remove / insert by block), kept only if they do not add blocking findings | Re-emitting a 2,000-word script to change three sentences costs tokens and risks silent drift; the rules decide whether a patch helped | Full rewrites by each reviewer |
| D58 | A provider-neutral voice adapter interface; ElevenLabs first, no audio | "Do not hard-code the Script Engine around one provider"; the plan can be inspected before any voice spend | Generate ElevenLabs markup in the script |
| D59 | Timing from words, pace and pauses (150 wpm) | Deterministic, explainable and good enough to steer; a real voice measurement replaces it at the voice stage | Per-voice calibration now |
| D60 | An open CRITICAL fact-checker issue blocks approval until its block is changed | The fact checker has the last word on facts; an issue its own patch could not fix must not slip through unread | Record it only |
| D61 | Model per step is configuration (`SCRIPT_MODELS`), never code | "Keep model configuration external"; a cheaper model for the performance pass is a decision to make with real runs | Hard-coded models |
| D62 | Narrative refinement is a mode of the SCRIPT job (no planner, the base's plan kept, its own prompt), not a new stage | It improves how the story is told, not what it is: keeping the plan and the architecture fixed, and running the same reviewers, rules and gate, means a refinement cannot skip a check or quietly restructure | A whole-script revision from a style brief (re-plans; may restructure) |
| D63 | The script editor answers a fixed 13-question checklist against the base, recorded with the version, never blocking | The brief's quality test, asked the same way every time, makes versions comparable; craft is a judgement for the human, the gate stays about evidence | A free-form verdict only |
| D64 | The wording checks accept natural uncertainty phrasing | "Don't make uncertainty sound like a database warning": the rules still require the signal in the same block, they just recognise how people say it | Formulaic hedges only |
| D66 | The refinement's house style is the system prompt's default; director's instructions rank last and steer style only | The intended behaviour must not depend on someone pasting a brief; a director still needs a way to steer tone, emphasis and pacing for one film — but never the evidence, which the rules enforce regardless | Behaviour from a pasted brief; no director control |
| D67 | The weaknesses one live run showed become generic, deterministic Script Quality Rules — not fixes to that film | A rule that measures a weakness improves every documentary and makes a refinement checkable against the version before it; tuning the prompts to one script would overfit it and hide the same weakness in the next | Refine Tulip Mania again with a more specific brief |
| D68 | Of the quality rules, only a named real person with no claim about them blocks | The evidence boundary forbids people the cited evidence does not name; redundancy, passengers, pacing and syntax are judgements — warnings that point, for the reviewers and the editor | Block on craft findings |
| D69 | Deliberate repetition is recognised and protected — refrains, callbacks, escalations — and a recap is not a callback | A redundancy rule that punished payoff lines would teach the writer to flatten them; an echo that re-says a shared claim, or a whole sentence, is a retelling | Treat all repetition alike |
| D70 | Over the maximum: a ranked cut plan with protected blocks, not a word target | "Quality beats arbitrary runtime": the cuts that cost the story nothing come first, and what carries the story is never offered | A hard word budget per section |
| D71 | Length is measured, never self-reported | The v2 refiner's change log claimed about 1,900 words for 2,319; the system measures and notes the difference | Trust the writer's account |
| D72 | Reviewer changes are judged one by one against the invariants, and every change is recorded with the version | In the v3 run the blocking findings some changes introduced (six for the script editor's patch, one for the fact checker's) cost all twelve of the script editor's changes and both of the fact checker's fixes — including the one that corrected a dramatised account told as "what probably happened"; a ledger makes the friction between the rules and the reviewers visible | Accept or reject a reviewer's patch as a whole |
| D73 | Three more evidence checks block: an assertion about a real person needs the claim it rests on; a kept sentence keeps its claim link; probability wording only for PROBABLE claims | A factual assertion need not contain a number to need a claim; a refinement must not drift a truth status or move a sentence away from its evidence | Rely on the fact checker alone |
| D74 | Performance timing has a budget, and the maximum holds unless the user explicitly allows otherwise | The v3 performance pass took a 14:51 narration to 15:15; the pass now knows what it may spend, and the engine gives up the least valuable timing first, never speeding delivery up | Let the pass add what it likes; or speed delivery up to compensate |
| D75 | A callback needs direction, purpose and distinctiveness; a passenger is judged by what it contributes and whether a later section builds on it, and is a candidate, never an automatic cut | In v3 repeated hedges and a recurring source name were protected as callbacks while the passenger rule found nothing; repetition is good when it pays off, bad when it only repeats | Phrase repetition as callbacks; deleting flagged passengers |
| D76 | The quality report separates measurements from model judgments | Model judgments must never look like objective measurements; the gate stays deterministic | Reviewer verdicts as PASS/WARN checks beside the rules |
| D65 | The writer step gets the model's full output budget | Measured: about 46k of 64k for a 15-minute draft, thinking included; a truncated script fails the job, an unused budget costs nothing | Keep 64k and risk a failed run |
| D77 | A VOICE gate (`VOICE_REVIEW`) between narration and visual planning | Narration is the clock everything downstream is timed against; an audition or an unreviewed take must not become it | Advance to VOICE_COMPLETE when a voice job succeeds |
| D78 | Small chunks of whole sentences, cut by a deterministic cost over every possible cut | One request per script (or per section) makes every fix a full regeneration and drifts in delivery; a cost function makes the cuts explainable and stable | Fixed word windows; one request per block |
| D79 | Canonical, spoken and performance text are stored side by side, and the derived text is checked word for word before sending | The script must never change, and nothing the voice says may differ from it except recorded spoken forms | Write numbers and tags into the script |
| D80 | Performance is provider-neutral words translated from the script's delivery marks; restrained by default | "Human documentary narrator, not AI trying to sound emotional": directions only where the script asks for a delivery, rendered by each provider in its own markup | Tags on every sentence; a closed emotion enum |
| D81 | Eleven v4 by default, never SSML for it, no automatic model fallback | V4 is the recommended expressive model and disables `<break>`; a silent fallback would change the voice of a film without anyone deciding it | Multilingual v2 with break tags |
| D82 | Takes are never deleted; a new take supersedes, an approval survives being superseded | Comparing and going back must be free; nothing paid for is thrown away | Overwrite the chunk's audio |
| D83 | The assembly's clock is the takes' measured durations; pauses between takes are inserted in assembly, less the silence the clips already hold | The script's 150 wpm is a planning estimate; exact silence at a chunk boundary is more reliable than asking a model for a pause | Trust the estimate; pauses only as markup |
| D84 | Audio is stored through the StorageProvider (S3-compatible: a Railway bucket), never in Postgres; paid narration refuses in-memory storage | Durable, cheap, private; the API streams it with byte ranges behind the dashboard's auth | Blobs in Postgres; a Railway volume |
| D85 | Stale audio is detected by block hashes and never reused | A take of other words than the approved script's must not reach the edit; regenerating a stale run is refused in favour of a new run | Re-use takes whose text happens to match |
| D86 | Writing Engine 2 is a library (`modules/writing`) beside the stage packages | Diagnostics, corpus, money context, names and the change report serve the script stage, the API and the dashboard; none of it is a pipeline stage or calls a model | Put it all inside `modules/script` |
| D87 | The Human Narration Pass is its own step between the writer and the script editor, editing texts only, judged change by change | Four problems (true, useful, natural aloud, visible) are not one prompt; the fact checker must see the final words and the performance pass must mark them; texts-only edits keep provenance and give exact lineage | A bigger writer prompt; a pass after the fact checker |
| D88 | The pass may only touch blocks the diagnostics flag | Convergence (a second pass changes nothing) is structural, not a hope; "it should not blindly rewrite every paragraph" | Let the model decide what to change |
| D89 | The corpus is versioned JSON in the repository, bundled into the build, original house writing only | Reviewed like code, retrievable without a database, copyright-safe by construction; the version and every example used are recorded | A database table only; scraped documentary transcripts |
| D90 | Corpus examples go into user messages, retrieved per need, never into system prompts | Topic-laden examples must not shape every documentary; targeted examples beat a dump of the corpus | The whole corpus in the system prompt |
| D91 | AI-pattern and rhythm findings are warnings and telemetry; directions in the narration block approval | The brief: signals, not failures, no hard cutoff; but a bracket in the text would be spoken or taken as a performance tag | Gate on a fingerprint score |
| D92 | Money context only from cited claims, deterministic, with the weaker verdict and a method | "Never invent context": a comparison is arithmetic on two documented figures or the evidence's own words, and it must be checkable | Let the model propose comparisons; hard-coded conversion tables |
| D93 | House examples from approved scripts enter retrieval only when a person approves them with a reason | The model must not learn its own mistakes; the reason is what teaches | Feed every approved script back automatically |
| D94 | Chunks of 20–30 spoken words (≈ 8–12 s), up to ≈ 5–20 s to keep a thought whole; reveal, impact, question and number pauses hold setup and payoff together; a change into or out of fiction is a cut | Long inputs come back faster and flatter; the chunk is the smallest natural unit to regenerate; a reveal cut from its payoff loses both, and fiction is told apart from documented narration | 25–80 words; a cut at every scripted pause |
| D95 | IN_REVIEW for a chunk's current take; GENERATED only for stored audio that is not current (an A/B take) | Nothing is approved automatically, and what awaits a decision must be visible; an A/B take must never displace the take under review by itself | One status for both |
| D96 | A director's directions are laid over the house style; EXPRESSIVE is the house style plus at most one moment per chunk where the script turns; DIRECTED stays as the over-directed reference | The house style is the default performance and a director adds to it, never replaces it; one earned moment is the most a documentary narrator needs | Director's marks replacing the strategy's; DIRECTED as the expressive arm |
| D97 | A take caught mid-request is never sent again on the same row; storage is retried inside the job; a fault after paid audio came back stops the job | The request may already have been billed: a job retry would buy the same audio again | Retry the job as for any other stage |
| D98 | Startup connectivity checks that spend nothing and never decide the HTTP status | The operator sees whether the bucket and the voice work before paying for audio; a slow vendor must not fail Railway's deploy health check | A test generation at startup; health tied to the vendors |
| D99 | Every voice job logs what it did, read back from the database | Acceptance runs are checked from the production logs (the engineers cannot call the authenticated API); a logged figure must be what was stored, not what was meant | Log as the job goes; rely on the dashboard |
| D100 | A saved voice profile is a family with immutable versions; the current version is the newest | Runs and takes must keep the exact configuration they were made with whatever happens to the profile later; a family gives the library a stable name to choose and rename | Edit profiles in place; archive single versions |
| D101 | Provider-specific settings are one open record the provider describes, checks and filters per model | The profile schema must not be one vendor's; a form, a check and what is sent all come from the provider's descriptors, so a new provider adds no column and no engine code | Columns per ElevenLabs setting; a closed settings type in the contract |
| D102 | A project chooses a profile per language version, with its own overrides stored on the choice, never on the profile | Runs, takes and the timeline are per language version and a voice has one language; an override is the project's, so it must not change what other projects hear | One profile per project; overrides saved as a new profile version |
| D103 | Every run and take stores its effective configuration as a snapshot, used verbatim; older rows are reconstructed with frozen earlier rules | What was heard must stay reproducible after a profile edit, an override change or a tuned default | Re-derive from the profile row at read time |
| D104 | The acceptance winner becomes the project's profile through the product ("Save as a voice profile", "Use for this project"), never a code default or a migration | The brief: the result is this documentary's default, not the engine's; another film keeps the library default until it chooses | Change DEFAULT_VOICE_PROFILE_CONFIG to the winner |
| D105 | Cost is estimated from the characters sent; the vendor's character-cost figure is recorded raw, never priced | Its unit under v4 is unverified (about 0.11 of the characters sent); an upper bound is honest, a discount guessed is not | Price the reported figure |
| D106 | Treatment before provider: a shot's primary field is a provider-neutral treatment; the method follows from it; a provider and model are only a recommendation from a catalog that lives in `packages/providers` | Providers come and go and price by different units; the storyboard must say what the viewer needs, not which vendor makes it. Core and the schema name no vendor (a test) | A vendor's shot or prompt fields on the shot |
| D107 | Timing from one pinned voice assembly only; the model names cut points by id and never a time; code tiles the clock | Audio first: a words-per-minute estimate is exactly what the brief forbids once audio exists, and a model's numbers cannot be trusted to tile; ids make every cut explainable and re-timable | A word-count plan; the model returning milliseconds |
| D108 | Visual cost forecasts are frozen on each version with each rate's source, date and confidence, never written to the ledger; an unverified price is UNPRICED, never $0 | The ledger is spend and the job ceilings read it; a forecast is not spend. "$0" for an unknown price would understate every rollup | Forecast rows in `provider_calls`; default prices in code |
| D109 | Immutable versions on one line per project; decisions append-only; staleness derived on read | Approval is version-specific: what was approved must stay exactly what it was (a read-only digest proves it), and a change elsewhere must show without rewriting history | Edit in place; a stored "stale" flag |
| D110 | Shot decisions carry to a later version only for the same key, the same content hash and about the same length; the hash leaves out times, costs, the recommended provider and which shot makes a shared asset | A person's decision applies to what they saw; a re-plan of another beat must not withdraw decisions on shots it did not touch, and a changed length or content must | Carry by key only; carry nothing |
| D111 | A preview side job (STORYBOARD_PREVIEW) storyboards an audition's narrated blocks; a preview is approved at version level, only on approved takes, and never passes the STORYBOARD gate | Tulip has only an audition and no full narration may be generated; the brief's chain is approved narration → storyboard, and a gate approval must mean the whole film | Generate a full narration first; approve on unreviewed takes |
| D112 | A STORYBOARD_APPROVED milestone, and the hard stop enforced on the server (enqueue, retry and the worker) while the storyboard is real | Approving the gate used to drop the project into visual generation, and `resolveEnqueue` starts the next phase from a milestone: hiding buttons alone would not stop it | Hide the buttons only |
| D113 | Code derives a shot's information class (a model may only lower it) and its depiction; an uncertainty device must be realized in the spec; NARRATOR_LED never covers a picture that depicts the uncertain claim | No model may make a picture look more certain than its evidence; a device the model declares but the picture does not show is a label, not a safeguard | Trust the model's class and device |
| D114 | No generated likeness of a real person, no generated records, fictional characters never over documented narration and only observing or near real people | The brief's guardrails as structured, deterministic checks, mirroring the architecture's and the script's fiction rules | Warnings for a person to catch |
| D115 | The model's output is bounded zod and every reference it returns is resolved by code; drops are listed; one repair round; a beat still invalid gets a SHOT_UNPLANNED placeholder | A model mistake may produce a blocking finding, never a silently wrong timeline or invented content | Retry the model until valid; drop silently |
| D116 | A visual style profile library like the voice profiles (families, immutable versions, five presets made lazily with no provider preference, a project's choice with its own overrides and revision) | The brief's saveable looks; a project's choice must never change another project's; presets must not name a vendor | One profile per project; presets with vendor preferences |
| D117 | One job proposes approaches A/B/C per beat, plans one and costs all three; switching re-plans only the beats it changes | Choosing needs the comparison before paying for three plans; an unchanged beat must not be paid for twice | Plan all three in full; explore first, plan after |
| D118 | Storyboard claim links are `NO ACTION DEFERRABLE INITIALLY DEFERRED`, not RESTRICT | A linked claim must never disappear, but deleting a whole project must still cascade (its dossier branch runs before its storyboards) | RESTRICT (breaks project deletion); CASCADE (evidence links could vanish) |
| D119 | A price override replaces a provider's whole price list; overrides in units its models are never billed in are refused | An estimate line takes its date and confidence from the card; mixing list and plan prices on one card would misstate both. A price that could never apply must not pass silently | Rewrite one rate at a time |
| D120 | A channel's profile lives in its guide version; reading defaults every field to History & Economics as made before profiles, but those defaults apply only to versions stored before profiles and projects in no channel: a new channel or profile states its creative fields (`NewChannelProfile`) | One immutable, versioned place for what a channel decides; older versions read exactly today's behaviour, and no new channel silently inherits another's identity | A separate, unversioned settings table (a change would reach work in progress); one defaulting schema for reads and writes (a new channel would be stored with History & Economics' look and wording) |
| D121 | A project is pinned to its channel's newest guide version, with that version's default format, when it is put in the channel; it moves only when a person adopts a newer one, keeping its format | A guide edit must never change work in progress; a finished video names the version it was made with; a newer default format must not turn a single film into an anthology | Always read the newest version (kept only for projects put in a channel before pinning); format null meaning "whatever the version says" |
| D122 | A project whose work has started (from RESEARCHING) cannot change channel or leave its own; it is rewound to IDEA first | Its research, story, script, narration and pictures are made under that channel's guide (the story stages already read its script style; research will read its focus areas) | Allow the move until SCRIPT_DRAFT (a story written in one channel's style could be scripted in another's) |
| D123 | One strict resolver (`@docengine/channel`) for every reader; a guide that cannot be read is an error, and the Judge records it (or a channel with no guide version) as an ESCALATE | A silent fallback to the defaults would make one channel's video look like another's without anyone noticing; createChannel always makes v1, so a channel without one is broken | A lenient reader per module; judging a guideless channel with the base rubric |
| D124 | A project is one film: a single film, or one story of an anthology; the anthology's episode belongs to the episode that assembles stories (Stage 4). `ChannelConfig.minutes` is the project's own length | Each story is researched, approved and reusable on its own (compilations); handing a story the episode's 25–36 minutes would aim it at the wrong length | A project per episode with its stories inside it |
| D125 | The channel's autonomy level, voice and target minutes stay live columns, not profile fields | They are studio controls that act on what happens next; one source for each (the profile has no voice family); the narration records the voice version used | Copy them into the profile (two sources of truth, one live and one pinned) |
