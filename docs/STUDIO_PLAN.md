# Studio plan: autonomous, self-improving channels

Status: plan of record, 2026-11-30 (user direction). The documentary engine becomes a **studio** that runs many
YouTube channels (economics, history, historical economics, scary stories, …). Each channel is connected by OAuth and
gets its own team of agents, its own style, and its own memory. The end state: each channel runs itself and improves
from how its videos and Shorts perform; the person approves at two gates until a channel earns more autonomy.

## 1. Channels

A **channel** = one connected YouTube channel (Shorts publish to the same channel; other platforms later).
- **Connection:** Google OAuth per channel (`access_type=offline`, `prompt=consent`; the OAuth app must be in
  production, not "Testing", or refresh tokens die after 7 days; tokens encrypted at rest; the channel must be
  phone-verified for uploads over 15 minutes and custom thumbnails — lessons from the Clips repo).
- **Identity:** niche, audience, voice profile, style guide (visual style pack, cast library, music tone profile,
  caption style, pacing, banned looks, rules), formats and cadence (e.g. one long video a week + three Shorts),
  monthly budget, autonomy level.
- **Memory:** playbooks per agent (below), learnings with evidence, every approval/denial with its reason, every
  review note, and the performance history of every published video.

## 2. Each channel's agent team

Agents are **roles with a per-channel playbook** (instructions + rules + learnings, versioned) running on the shared
engines; they are not separate services.

| Agent | Does | Built on |
|---|---|---|
| Scout / Ideas | Finds and pitches ideas: topic discovery (own analytics, competitors in the niche, search demand, seasonal hooks), de-duplicated against the channel's history, scored on predicted interest, evidence availability, fit and cost | new |
| Research | Builds the evidence dossier for an approved idea | Research engine (exists) |
| Story | Mines the story, picks the angle, architecture | Story engine (exists) |
| Writer | Script in the channel's voice; Shorts scripts | Script / Writing engine 2 (exists) |
| Voice | Narration with the channel's voice profile | Voice engine (exists) |
| Director | Storyboard: shots, treatments, timing on the audio | Storyboard engine (exists) |
| Animator | Cast, sets, choreography, render | Animation engine (in progress) |
| Editor | Assembly, music score, captions, the Shorts cut from the long video | Animation engine + edit (next) |
| Packager | Titles, thumbnails, description, chapters, tags, credits/attributions, disclosure flags | new |
| Publisher | Schedules and uploads; ramp-up for new channels; quota and claim handling | new (patterns from Clips) |
| Analyst | Pulls analytics (views at fixed ages, CTR, average view duration, retention curve, Shorts performance), explains what worked, proposes learnings | new |
| **Judge** | Scores every stage's output against the channel's rubric and rules (idea, research, story, script, voice, visuals, edit, packaging); sends work back with specific fixes (bounded retries); passes, fails or escalates to the person | new; replaces most human gates |

## 3. The flow and the two human gates

```
Ideas agent ─► GATE 1: you approve / deny the idea + research brief (deny with a reason → learning)
                  │ approved
                  ▼
 Research ─► Story ─► Script ─► Voice ─► Storyboard ─► Animation ─► Edit ─► Shorts ─► Packaging
     each step judged by the Judge (pass / send back with fixes / escalate to you)
                  │
                  ▼
 GATE 2: you approve / deny before it posts (watch the video + Shorts, pick title/thumbnail, notes → rules)
                  │ approved
                  ▼
 Publisher (scheduled) ─► Analyst (1 h … 30 d) ─► learnings ─► playbooks of every agent in that channel
```

The existing per-stage human gates (research, story, script, voice, storyboard) remain available; under the channel's
autonomy policy the Judge decides them instead, and the person can always open any production and intervene.

## 4. Autonomy levels (per channel)

- **L0 Manual:** every stage gate is human (today's system).
- **L1 Two gates (start here):** idea + pre-publish are human; the Judge runs everything between.
- **L2 Publish on trust:** ideas auto-approved above a score; pre-publish human only when the Judge flags risk
  (factual uncertainty, sensitive topic, low score, new format).
- **L3 Autonomous:** everything automatic, with a daily digest, budget caps, and kill switches.
A channel moves up only when its track record supports it (e.g. N videos approved without changes, Judge agreement
with the person's decisions above a threshold); the person promotes it.

## 5. Self-improvement

- **Signals:** gate approvals/denials with reasons, review notes, Judge scores vs the person's decisions, and
  published performance (CTR, average view duration, retention dips mapped to the scenes on screen at that moment,
  Shorts → long-video click-through).
- **Learnings:** the Analyst writes learnings with evidence ("cold opens with a question: +18% 30-s retention over 6
  videos"), and proposes playbook/rule changes. Under L0–L1 the person approves them; under L2+ low-risk ones apply
  automatically and are listed in the digest. Every change is versioned and reversible.
- **Calibration:** the Ideas agent's scores and the Judge's rubric are recalibrated against real outcomes.

## 6. Dashboard (studio)

- **Home:** all channels (status, autonomy level, next publish, productions by stage, spend this month, a
  performance sparkline).
- **Approvals inbox (phone-first):** ideas waiting (approve / deny with a reason), videos waiting to post (watch,
  choose title/thumbnail, approve / deny / notes).
- **Production board:** every production of every channel as cards by stage, live progress, Judge verdicts, failures.
- **Channel page:** connection, style guide and rules, cast and music libraries, playbooks and learnings, calendar,
  analytics, budget, autonomy level.
- **Production page:** the existing project pages (research → storyboard → animation) plus the Judge's notes.

## 7. Budgets and safety

Per-video cap $15 (all stages); per-channel monthly cap; server-wide cap; every paid call through the ledger. Nothing
posts without passing the Judge and (at L0–L2) the person. YouTube's inauthentic-content policy is a design
constraint: real research depth, varied structures, distinct voice and style per channel, the person's review early on.
AI-disclosure flags set by the Packager whenever realistic synthetic content appears.

## 8. Build order

1. **Animation engine (in progress):** cartoon stage, cast and music libraries, channel style guides, review notes →
   rules, render job, Animation tab.
2. **Edit + Shorts + Packaging:** full assembly with the score, Shorts cut and re-staged in 9:16, titles/thumbnails.
3. **Studio core:** channels with OAuth, autonomy levels, the Judge (rubrics per stage, auto-gating, bounded
   send-backs), the Ideas agent with Gate 1, Gate 2, the approvals inbox, the production board, the scheduler that keeps
   each channel's pipeline full. *Built (2026-11-30): autonomy levels L0/L1 on channels, the Judge (rubrics, pre-checks,
   judgements) and the L1 autopilot with bounded send-backs, the per-video budget and the AUTOPILOT_ENABLED kill switch
   (`modules/judge`, STATUS.md); Gate 1 is the research dossier until the Ideas agent exists, Gate 2 the finished render.*
4. **Publish + learn:** Publisher (upload, schedule, ramp-up, quota, claims), Analyst (analytics ingestion, learnings,
   playbook proposals), calibration.
5. **Scale:** more channels (history, scary stories with a painted/dark style pack), more formats.

**ANIMATION gate (2026-12-05).** The Judge also scores the finished render before Gate 2. Deterministic pre-checks
read the render's measured report: missing characters or poses, stage scenes with nobody on stage, scenes under the
look judge's bar, bare sets, a broken mix send it back; a file that fails its probe escalates. A render that passes
them is scored by the model against `animation.1` (characters, every scene readable, no placeholders, sound, honest
pictures, plus the channel's visual/pacing/caption/music rules). At L1 a send-back renders the video again with the
Judge's fixes given to the choreographer per shot (at most once), then escalates with the faults listed; a pass is
reported as ready for the person, never approved for them. At L0 every finished render still gets the Judge's advice.

**Script styles (2026-12-05).** A channel chooses how its videos are written (`scriptStyle` on its guide; Channel
page → Script style). Every writing stage follows it: story mining, angles and architecture, the script (plan,
write, refine, narration pass, editor, fact check, performance) and the storyboard; the Judge's STORY, SCRIPT and
STORYBOARD rubrics gain the style's criteria. `DOCUMENTARY` is the pipeline as it was (no prompt changes, no checks
relaxed). `ANIMATED_EXPLAINER` (comedic cut-out cartoon explainer) adds a block to each stage's system prompt that
replaces the documentary voice and film language: a witty narrator talking to the viewer, a comic beat every 20–40 s
that comes out of the history, beats a cartoon stage can act out, storyboards of staged scenes instead of camera
shots; it relaxes META_NARRATION, MICRO_HOOK, RHETORICAL_QUESTIONS and VISUAL_IN_NARRATION. No style relaxes the
evidence rules or any blocking check. More styles (e.g. a slow, eerie storyteller for scary stories) are one entry
in `packages/core/src/contracts/script-style.ts`.

**Ideas agent and Gate 1 (2026-12-07).** Each channel's Ideas agent (`modules/judge/src/ideas.ts`, one model call per
batch through the ledger) pitches long-video ideas from the channel's niche, script style, writing rules, length and
its whole history: every idea it pitched, every decision with its reason, every project. Each idea has a title, hook,
premise, angle, why-now, thumbnail, evidence notes, risks and scores (interest 35%, evidence 25%, fit 25%, novelty
15%); repeats of the history are dropped by code. The person approves or denies in the **Inbox** (`/inbox`, also on
each Channel page); a denial's reason is shown to the next batch. An approval makes the idea a project of the channel
(the channel's length, the premise as its topic) and starts its research at once; for such a project the research
gate is the Judge's at L1 (Gate 1 was the idea). The ideas scheduler tops up every channel above L0 that has fewer
than `IDEAS_MIN_WAITING` (3) ideas waiting, every `IDEAS_INTERVAL_MINUTES` (6 h), only with `AUTOPILOT_ENABLED`. The
Inbox also lists finished videos waiting to be watched (Gate 2) with the Judge's ANIMATION verdict.

**Packager (2026-12-08).** Every render records where each section starts (chapters, with the first words heard).
The Packager (`modules/judge/src/packaging.ts`, one model call through the ledger) writes 3–5 title options, the
description's lead and summary, chapter names, tags and the thumbnail idea; code composes the description (chapters at
the real start times within the platform's rules — from 0:00, at least three, ten seconds each — the cited sources,
the music credits, the fiction note, the AI disclosure) and the 1280×720 thumbnail from the video's own set and cast
(the set dimmed, the chosen character pose big and cropped at the waist, two to four huge outlined words). At L1 a
render the Judge passes is packaged before it reaches the Inbox; any video can be packaged from its Inbox card, where
the person picks the title and copies the description.

**Publisher (2026-12-08).** `modules/judge/src/{youtube,publisher}.ts`, patterned on the Clips system: raw REST, no
SDK. A channel connects its account once (Channel page → Publishing account): OAuth with offline access and a forced
consent, the refresh token sealed with AES-256-GCM (`TOKEN_ENCRYPTION_KEY`, else derived from the dashboard password)
and never returned. Gate 2 (Inbox → Approve and publish): privacy and an optional time it goes public (uploaded private
with `publishAt`); the video is packaged first if it is not. A loop uploads what is due, one at a time (a resumable
session, one PUT), sets the custom thumbnail where the account may, declares synthetic media, and waits out limits: an
account's upload limit 2 h, the API quota 6 h, a transient error 15 min (4 tries); a revoked sign-in fails and marks
the connection for reconnecting. Over 15 minutes is refused unless the account may upload long videos. Nothing is
uploaded that a person did not approve. Needs `YOUTUBE_CLIENT_ID` / `YOUTUBE_CLIENT_SECRET` (consent screen in
production, redirect `<dashboard>/api/oauth/youtube/callback`).
