import { createHash, randomUUID } from 'node:crypto';
import { SAMPLE_BLOCKING_JOBS, getEffectiveGuide, libraryCaller, projectGuide, sampleVoice, voiceUsd } from '@docengine/animation';
import {
  EPISODE_RESUMED,
  EpisodeEscalatedData,
  holdKindOf,
  missingDrawings,
  missingSentence,
  ownerHold,
  soundNoteOf,
  type EpisodeFirstStoryState,
  type EpisodeFirstStoryView,
  type FirstStoryNoteView,
  type FirstStoryStop,
  type FirstStoryTermSampleInput,
  type JudgeScore,
  type Rubric,
} from '@docengine/core';
import { APPROVED_WHOLE_BOARD, type Database, type Prisma } from '@docengine/database';
import { findStoryCaptionPreview, storyCaptionPreviewAsset, storyPreviewKey } from '@docengine/episode-media';
import { episodeBudget, spentUsd as ledgerSpentUsd } from '@docengine/judge';
import { ConflictError, NotFoundError } from '@docengine/pipeline';
import { buildAssetKey, type ProviderSet } from '@docengine/providers';
import { loadScriptForVoice, proposeEntries, rulesFor } from '@docengine/voice';
import { mediaUrl } from './media.ts';

/**
 * "Make one story first" (PILOT-SAFE-1, SW-040) on the episode's page: the option's state (on the episode view), its
 * default at Gate 1, and the first story's section at either stop (the script as it will be spoken with the Judge's
 * scores and notes, the names to hear, the finished story with its captions, the owner's notes).
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The stops' own escalation key: `first-script:<story>:<pass>`, `first-watch:<story>:<pass>`. */
const STOP_KEY = /^first-(script|watch):([0-9a-f-]{36}):/;
/** What a term's sample is kept as on story 1 (an asset reused for the same term, voice and text). */
const TERM_ROLE = 'first-story-term';

type FirstStoryEpisode = { oneStoryFirst: boolean; firstStoryProjectId: string | null; restStartedAt: Date | null; holdReason: string | null };
type FirstStoryCandidate = { status: string; rank: number; candidateKey: string; title: string; projectId: string | null };

/** The stop the hold is (null: none of the two). */
export function stopOfHold(holdReason: string | null): FirstStoryStop | null {
  const kind = holdReason ? holdKindOf(holdReason) : null;
  return kind === 'first-script' ? 'READ' : kind === 'first-watch' ? 'WATCH' : null;
}

/** The story made first: the one the owner passed, else the first live story by rank. */
function firstCandidate(e: Pick<FirstStoryEpisode, 'firstStoryProjectId'>, candidates: readonly FirstStoryCandidate[]): FirstStoryCandidate | null {
  if (e.firstStoryProjectId) return candidates.find((c) => c.projectId === e.firstStoryProjectId) ?? null;
  return [...candidates].filter((c) => (c.status === 'ACCEPTED' || c.status === 'RESEARCHING') && c.projectId).sort((a, b) => a.rank - b.rank)[0] ?? null;
}

/** Where the first story stands (null: the option is off). */
export function firstStoryState(e: FirstStoryEpisode, candidates: readonly FirstStoryCandidate[]): EpisodeFirstStoryState | null {
  if (!e.oneStoryFirst) return null;
  const c = firstCandidate(e, candidates);
  const stop = stopOfHold(e.holdReason);
  const stage = e.restStartedAt ? 'REST' : stop === 'WATCH' ? 'WATCH' : stop === 'READ' ? 'READ' : e.firstStoryProjectId ? 'MAKING' : 'WRITING';
  return { stage, projectId: c?.projectId ?? null, title: c?.title ?? null, restStartedAt: e.restStartedAt?.toISOString() ?? null };
}

/** The episode statuses that are Gate 2 or after it (a rejection is Gate 2's answer). */
const AT_OR_AFTER_GATE_2 = ['AWAITING_APPROVAL', 'APPROVED', 'PUBLISHED', 'REJECTED'] as const;

/**
 * Gate 1's default for "Make one story first": on while no episode of the channel has reached Gate 2, off once one has
 * (its status is Gate 2 or after it, or it was there once: an EPISODE_STATUS_CHANGED to AWAITING_APPROVAL on its frame).
 */
export async function oneStoryFirstDefault(db: Database, channelId: string): Promise<boolean> {
  const reached = await db.episode.findFirst({ where: { channelId, status: { in: [...AT_OR_AFTER_GATE_2] } }, select: { id: true } });
  if (reached) return false;
  const frames = await db.episode.findMany({ where: { channelId }, select: { frameProjectId: true } });
  if (!frames.length) return true;
  const once = await db.projectEvent.findFirst({
    where: { projectId: { in: frames.map((f) => f.frameProjectId) }, type: 'EPISODE_STATUS_CHANGED', data: { path: ['to'], equals: 'AWAITING_APPROVAL' } },
    select: { id: true },
  });
  return !once;
}

function noteView(n: { id: string; channelId: string; projectId: string | null; targetKind: string; targetRef: string; text: string; author: string; status: string; ruleId: string | null; guideId: string | null; resolvedBy: string | null; resolvedAt: Date | null; createdAt: Date }): FirstStoryNoteView {
  return {
    id: n.id,
    channelId: n.channelId,
    projectId: n.projectId,
    target: { kind: n.targetKind, ref: n.targetRef },
    text: n.text,
    author: n.author,
    status: n.status as FirstStoryNoteView['status'],
    ruleId: n.ruleId,
    guideId: n.guideId,
    resolvedBy: n.resolvedBy,
    resolvedAt: n.resolvedAt?.toISOString() ?? null,
    createdAt: n.createdAt.toISOString(),
  };
}

/** The Judge's scores in the rubric's own words (its labels), and its notes (the fixes it would still make). */
function judgeView(j: { verdict: string; score: number | null; summary: string; scores: Prisma.JsonValue; fixes: Prisma.JsonValue; rubric: Prisma.JsonValue }): EpisodeFirstStoryView['judge'] {
  const rubric = j.rubric as Partial<Rubric> | null;
  const labels = new Map((rubric?.criteria ?? []).map((c) => [c.id, c.label]));
  const scores = (Array.isArray(j.scores) ? (j.scores as unknown as JudgeScore[]) : []).map((s) => ({ label: labels.get(s.criterion) ?? s.criterion.replace(/-/g, ' '), score: s.score, reason: s.reason }));
  const notes = (Array.isArray(j.fixes) ? (j.fixes as { instruction?: unknown }[]) : []).map((f) => (typeof f.instruction === 'string' ? f.instruction : null)).filter((x): x is string => !!x);
  return { verdict: j.verdict, score: j.score, summary: j.summary, scores, notes };
}

/** The terms of a script the narrator could say wrong: the project's list first, then the script's notes and what detection finds. */
async function termsOf(db: Database, projectId: string, language: string, text: string, notes: Parameters<typeof proposeEntries>[1]) {
  const listed = await db.voicePronunciation.findMany({ where: { projectId, language }, orderBy: { term: 'asc' }, select: { term: true, method: true, pronunciation: true, status: true, hint: true } });
  const present = listed.filter((r) => text.includes(r.term));
  const fresh = proposeEntries(text, notes, new Set(listed.map((r) => r.term)));
  return [
    ...present.map((r) => ({ term: r.term, sayAs: r.status === 'APPROVED' && r.method === 'ALIAS' && r.pronunciation ? r.pronunciation : r.hint, why: null as string | null, entry: { term: r.term, method: r.method, pronunciation: r.pronunciation, status: r.status } })),
    ...fresh.map((e) => ({ term: e.term, sayAs: e.source === 'SCRIPT' ? e.hint : null, why: e.source === 'DETECTED' ? e.hint : null, entry: { term: e.term, method: e.method, pronunciation: e.pronunciation, status: e.status } })),
  ].slice(0, 40);
}

/** What the narration says for a term (its approved alias, else the term) and the phonemes it is said with. */
function spokenOf(term: { term: string; entry: { term: string; method: string; pronunciation: string | null; status: string } }) {
  const rules = rulesFor(term.term, [term.entry].filter((x) => x.status === 'APPROVED') as Parameters<typeof rulesFor>[1]);
  return { spoken: rules.aliases.find((a) => a.term === term.term)?.alias ?? term.term, phonemes: rules.phonemes };
}

/** The samples already made of the story's terms, by term (the newest of each). */
async function samplesOf(db: Database, projectId: string) {
  const rows = await db.mediaAsset.findMany({ where: { projectId, kind: 'OTHER', metadata: { path: ['role'], equals: TERM_ROLE } }, orderBy: { createdAt: 'desc' }, select: { id: true, isMock: true, metadata: true } });
  const out = new Map<string, { id: string; mock: boolean; textHash: string | null; voiceKey: string | null }>();
  for (const r of rows) {
    const m = (r.metadata ?? {}) as { term?: unknown; textHash?: unknown; voiceKey?: unknown };
    if (typeof m.term === 'string' && !out.has(m.term)) out.set(m.term, { id: r.id, mock: r.isMock, textHash: typeof m.textHash === 'string' ? m.textHash : null, voiceKey: typeof m.voiceKey === 'string' ? m.voiceKey : null });
  }
  return out;
}

async function episodeOf(db: Database, id: string) {
  const e = UUID.test(id)
    ? await db.episode.findUnique({ where: { id }, select: { id: true, channelId: true, frameProjectId: true, status: true, storiesTarget: true, storyCapUsd: true, oneStoryFirst: true, firstStoryProjectId: true, restStartedAt: true, holdReason: true, heldAt: true, channel: { select: { internal: true } } } })
    : null;
  if (!e || e.channel.internal) throw new NotFoundError('Episode', id);
  return e;
}

/** What Stop 2 plays of story 1 (firstStoryPlayback). */
export interface FirstStoryPlayback {
  /** The render it is of: the Judge's ANIMATION judgement on it is the one shown. */
  renderId: string;
  /** The media asset the player plays. */
  assetId: string;
  /** KI-988: the render's own full-quality file, where a lighter copy of it is played (null: it is played itself). */
  fullAssetId: string | null;
  seconds: number | null;
  /** Captions the page lays over the player from the narration's timeline (null: none, or burned into the asset). */
  captions: { timelineUrl: string; narrationOffsetMs: number } | null;
  mock: boolean;
  /** KI-935: what to say under it when the render went without sound effects it planned (soundNoteOf). */
  soundNote: string | null;
  /** KI-984 (PHONE-5): the drawings it was made without, in a sentence (null: none, or its report does not say). */
  missingNote: string | null;
}

/**
 * The one place that chooses what Stop 2 ("Watch story 1") plays: story 1's newest render that succeeded on its
 * approved storyboard (null: none yet). Its captioned preview (CAPS-1: the episode's own caption look burned in, as
 * the episode will show it) once one is stored, with `captions` null so the page lays no second set over it; until
 * then the render as it is, with the page laying captions over it from the narration's timeline (KI-497). The preview
 * is made in the background when the video is first shown (startCaptionPreview); a story whose guide has no caption
 * look gets none and keeps the overlay. The preview is a lighter copy (KI-988): `fullAssetId` names the render's file.
 */
export async function firstStoryPlayback(db: Database, projectId: string): Promise<FirstStoryPlayback | null> {
  const render = await db.animationRender.findFirst({
    // KI-927: the whole story's render, the one the stop is about (as the Director's own read of it).
    where: { projectId, status: 'SUCCEEDED', assetId: { not: null }, storyboard: APPROVED_WHOLE_BOARD },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { id: true, assetId: true, voiceAssemblyId: true, report: true, asset: { select: { durationMs: true, isMock: true } } },
  });
  if (!render?.assetId) return null;
  const report = (render.report ?? {}) as { durationMs?: unknown; narrationOffsetMs?: unknown };
  const ms = typeof report.durationMs === 'number' ? report.durationMs : (render.asset?.durationMs ?? null);
  // The captioned preview when one is stored (never made here: the page must not wait on a burn).
  const preview = await findStoryCaptionPreview(db, { renderId: render.id }).catch(() => null);
  const soundNote = soundNoteOf(render.report);
  const missing = missingDrawings(render.report);
  const missingNote = missing ? missingSentence(missing) : null;
  if (preview) return { renderId: render.id, assetId: preview.assetId, fullAssetId: render.assetId, seconds: ms !== null ? Math.round(ms / 1000) : null, captions: null, mock: preview.isMock, soundNote, missingNote };
  return {
    renderId: render.id,
    assetId: render.assetId,
    fullAssetId: null,
    seconds: ms !== null ? Math.round(ms / 1000) : null,
    captions: render.voiceAssemblyId ? { timelineUrl: `/api/voice/assemblies/${render.voiceAssemblyId}/timeline`, narrationOffsetMs: typeof report.narrationOffsetMs === 'number' ? report.narrationOffsetMs : 0 } : null,
    mock: render.asset?.isMock ?? false,
    soundNote,
    missingNote,
  };
}

/** Renders whose captioned preview this process is making now (one burn per render at a time). */
const previewsUnderway = new Set<string>();

/**
 * The burns that failed in this process (render and burn key), and when each last failed. The page asks every few
 * seconds while it is open, and a burn that fails after fetching the video costs a download and part of an encode each
 * time: the same burn is not started again on the page's asking until PREVIEW_RETRY_MS has passed, so a fault that has
 * passed still heals. Another look is another burn, and is tried at once. A restart forgets them.
 */
const previewFailures = new Map<string, number>();
export const PREVIEW_RETRY_MS = 10 * 60_000;

/**
 * How long one preview may take in all, from fetching the video to storing the copy (KI-988). The burns take turns, so
 * one that hangs would hold up every other story's until the general limit of a run, six hours. A preview takes some
 * minutes; one that is not done at this limit is stopped and counts as a failure, and the next story has its turn.
 */
export const PREVIEW_LIMIT_MS = 45 * 60_000;

/**
 * The key of the preview storyCaptionPreviewAsset makes for the story now: its caption look (the guide version the
 * story is pinned to, else its channel's newest), keyed as the preview keys it (storyPreviewKey). 'none': no look, or a
 * guide that cannot be read (that burn fails at once, and is remembered under this name).
 */
async function previewBurnKey(db: Database, projectId: string): Promise<string> {
  try {
    const pinned = await projectGuide(db, projectId);
    const look = pinned?.content.profile.visual.captionLook ?? (pinned ? (await getEffectiveGuide(db, pinned.channelId)).content.profile.visual.captionLook : undefined);
    return look ? storyPreviewKey(look) : 'none';
  } catch {
    return 'none';
  }
}

/** KI-988: the burns of this process one after the other: each waits here until those before it are over. */
let previewTurn: Promise<void> = Promise.resolve();

/** Whether a video is being made, or waits to be: a render needs the machine more than a copy to watch does. */
async function somethingRenders(db: Database): Promise<boolean> {
  const job = await db.job.findFirst({
    where: { type: { in: [...SAMPLE_BLOCKING_JOBS] }, status: { in: ['QUEUED', 'RUNNING'] } },
    select: { id: true },
  });
  return job !== null;
}

/**
 * Makes a finished story's captioned preview in the background (storyCaptionPreviewAsset: a few minutes of CPU, stored
 * once and reused), so the next look at the page plays the episode's own captions in a file a phone can take. Never a
 * failure of the page, which does not wait for it: a story whose guide has no caption look, or a burn that fails,
 * keeps the captions the page lays over the render. One burn at a time, and none is started while a video is being made
 * (KI-988): the page asks again on its next read. A burn that failed, or was stopped at PREVIEW_LIMIT_MS, is logged
 * once and left alone for PREVIEW_RETRY_MS (previewFailures). Settles when this try is over; never rejects.
 */
export async function startCaptionPreview(db: Database, providers: ProviderSet, story: { projectId: string; renderId: string }): Promise<void> {
  const { renderId } = story;
  if (previewsUnderway.has(renderId)) return;
  previewsUnderway.add(renderId);
  const before = previewTurn;
  let done = () => {};
  previewTurn = new Promise((resolve) => (done = resolve));
  try {
    await before;
    if (await somethingRenders(db).catch(() => true)) return;
    const burn = `${renderId}:${await previewBurnKey(db, story.projectId)}`;
    const failedAt = previewFailures.get(burn);
    if (failedAt !== undefined && Date.now() - failedAt < PREVIEW_RETRY_MS) return;
    const limit = new AbortController();
    const timer = setTimeout(() => limit.abort(), PREVIEW_LIMIT_MS);
    try {
      await storyCaptionPreviewAsset(db, providers.storage, { renderId, signal: limit.signal });
      previewFailures.delete(burn);
    } catch (err) {
      const now = Date.now();
      const failure = err instanceof Error ? err.message : String(err);
      const late = `it took more than ${PREVIEW_LIMIT_MS / 60_000} minutes and was stopped`;
      // A failure old enough to be tried again holds nothing back any more: forgotten, so the list stays short.
      for (const [key, at] of previewFailures) if (now - at >= PREVIEW_RETRY_MS) previewFailures.delete(key);
      previewFailures.set(burn, now);
      console.warn(`A story's captioned preview (render ${renderId}) was not made; the page keeps the full video with captions laid over it, and the preview is not tried again for ${PREVIEW_RETRY_MS / 60_000} minutes: ${limit.signal.aborted ? late : failure}`);
    } finally {
      clearTimeout(timer);
    }
  } finally {
    previewsUnderway.delete(renderId);
    done();
  }
}

/**
 * What story 1 has cost so far, to the cent as the page shows it, and whether a stand-in made any of it (a job run on
 * mocks, or a provider call answered by one, as the episode views tell it).
 *
 * The ledger is summed by the database: a made story has thousands of rows, and the page asks every few seconds. Each
 * row counts its reported cost, else its estimate, else nothing (spentUsd). Whether a stand-in answered any call is
 * asked as one row, not read off all of them.
 */
export async function firstStorySpend(db: Database, projectId: string): Promise<{ spentUsd: number; mock: boolean }> {
  const spentUsd = Math.round((await ledgerSpentUsd(db, projectId)) * 100) / 100;
  const mock = (await db.job.count({ where: { projectId, isMock: true } })) > 0 || (await db.providerCall.findFirst({ where: { projectId, isMock: true }, select: { id: true } })) !== null;
  return { spentUsd, mock };
}

/**
 * KI-968: the owner's own words at their last "Fix this" on the finished story (null: none yet). When nothing came of
 * them the stop asks again, and its box starts with them (core ownerHold decides whether): up to 1,000 characters were
 * typed again, on a phone.
 */
async function lastFixWords(db: Database, frameProjectId: string): Promise<string | null> {
  const asked = await db.projectEvent.findFirst({
    where: {
      projectId: frameProjectId,
      type: EPISODE_RESUMED,
      AND: [{ data: { path: ['action'], equals: 'CHANGE' } }, { data: { path: ['code'], equals: 'first-watch' } }],
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { data: true },
  });
  const note = (asked?.data as { note?: unknown } | null)?.note;
  return typeof note === 'string' ? note : null;
}

/** The first story's section of the episode's page (409: the episode was not made one story first). */
export async function loadFirstStory(db: Database, providers: ProviderSet, id: string): Promise<EpisodeFirstStoryView> {
  const e = await episodeOf(db, id);
  if (!e.oneStoryFirst) throw new ConflictError('This episode makes all its stories at once: it was not started with "Make one story first"');
  const candidates = await db.episodeCandidate.findMany({ where: { episodeId: e.id }, select: { status: true, rank: true, candidateKey: true, title: true, projectId: true } });
  const state = firstStoryState(e, candidates)!;
  const stop = stopOfHold(e.holdReason);
  const c = firstCandidate(e, candidates);
  const projectId = c?.projectId ?? null;
  const notes = await db.reviewNote.findMany({ where: { targetKind: 'episode', targetRef: e.id }, orderBy: { createdAt: 'asc' } });

  // The stop's choices, labelled as the episode's hold labels them.
  let choices: EpisodeFirstStoryView['choices'] = [];
  if (stop && e.heldAt) {
    const ev = await db.projectEvent.findFirst({ where: { projectId: e.frameProjectId, type: 'EPISODE_ESCALATED', createdAt: e.heldAt }, orderBy: { id: 'desc' }, select: { data: true } });
    const held = EpisodeEscalatedData.safeParse(ev?.data);
    if (held.success && STOP_KEY.test(held.data.key)) {
      const lastFix = stop === 'WATCH' ? await lastFixWords(db, e.frameProjectId) : null;
      const { kind, code, message } = held.data;
      const titles = c ? { [c.candidateKey]: c.title } : {};
      choices = ownerHold({ kind, code, message, choices: held.data.choices, titles, lastFix }).choices;
    }
  }

  let script: EpisodeFirstStoryView['script'] = null;
  let judge: EpisodeFirstStoryView['judge'] = null;
  let terms: EpisodeFirstStoryView['terms'] = [];
  let termSample: EpisodeFirstStoryView['termSample'] = null;
  let video: EpisodeFirstStoryView['video'] = null;
  let spentUsd = 0;
  let mock = false;
  if (projectId) {
    const project = await db.project.findUniqueOrThrow({ where: { id: projectId }, select: { masterLanguage: true } });
    ({ spentUsd, mock } = await firstStorySpend(db, projectId));
    const row = await db.script.findFirst({ where: { projectId, status: 'APPROVED' }, orderBy: { version: 'desc' }, select: { id: true, version: true, estimatedDurationSec: true } });
    const loaded = row ? await loadScriptForVoice(db, row.id) : null;
    if (row && loaded) {
      const text = loaded.sections.flatMap((s) => s.blocks.map((b) => b.text)).join('\n');
      script = {
        version: row.version,
        seconds: row.estimatedDurationSec !== null ? Math.round(row.estimatedDurationSec) : null,
        words: text.split(/\s+/).filter(Boolean).length,
        parts: loaded.sections.map((s, i) => ({ n: i + 1, title: s.title, paragraphs: s.blocks.map((b) => ({ text: b.text, quote: b.speakerId !== null })) })),
      };
      const samples = await samplesOf(db, projectId);
      let v: Awaited<ReturnType<typeof sampleVoice>> | null = null;
      try {
        v = await sampleVoice(db, providers.voice, projectId);
      } catch {
        v = null;
      }
      // Each term priced as the sample call will be (the same spoken text, the same voice): the page sends it as the most it may cost.
      terms = (await termsOf(db, projectId, project.masterLanguage, text, loaded.pronunciations)).map((t) => {
        const s = samples.get(t.term);
        const aboutUsd = v ? voiceUsd(providers.voice, v.effective.model, spokenOf(t).spoken.length) : null;
        return { term: t.term, sayAs: t.sayAs, why: t.why, aboutUsd: v?.mock ? 0 : aboutUsd, sample: s ? { url: mediaUrl(s.id), mock: s.mock } : null };
      });
      if (v) {
        const prices = terms.map((t) => t.aboutUsd).filter((x): x is number => x !== null);
        termSample = { aboutUsd: v.mock ? 0 : prices.length === terms.length && prices.length ? Math.max(...prices) : null, voice: v.label, mock: v.mock };
      }
    }
    if (stop !== 'WATCH' && row) {
      const j = await db.judgement.findFirst({ where: { projectId, gate: 'SCRIPT', artifactId: row.id, advisory: false }, orderBy: { createdAt: 'desc' }, select: { verdict: true, score: true, summary: true, scores: true, fixes: true, rubric: true } });
      judge = j ? judgeView(j) : null;
    }
    if (state.stage === 'WATCH' || state.stage === 'REST' || state.stage === 'MAKING') {
      const play = await firstStoryPlayback(db, projectId);
      if (play) {
        video = { url: mediaUrl(play.assetId), ...(play.fullAssetId ? { fullUrl: mediaUrl(play.fullAssetId) } : {}), seconds: play.seconds, captions: play.captions, mock: play.mock, soundNote: play.soundNote, missingNote: play.missingNote };
        if (video.mock) mock = true;
        // KI-988: once "Make the rest" is chosen too, or a preview gone stale after that was never made again.
        if (play.captions) void startCaptionPreview(db, providers, { projectId, renderId: play.renderId });
        if (stop === 'WATCH') {
          // The Judge's decision on the render, or (L0-EP: at L0 it does not decide) its advice on it.
          const j = await db.judgement.findFirst({ where: { projectId, gate: 'ANIMATION', artifactId: play.renderId }, orderBy: [{ advisory: 'asc' }, { createdAt: 'desc' }], select: { verdict: true, score: true, summary: true, scores: true, fixes: true, rubric: true } });
          judge = j ? judgeView(j) : null;
        }
      }
    }
  }
  return {
    episodeId: e.id,
    stage: state.stage,
    stop,
    story: c && projectId ? { projectId, title: c.title } : null,
    script,
    judge,
    terms,
    termSample,
    video,
    notes: notes.map(noteView),
    choices,
    rest: { stories: Math.max(0, e.storiesTarget - 1), spentUsd },
    mock,
  };
}

export interface TermSampleResult {
  term: string;
  url: string;
  mock: boolean;
  /** What it cost (US$; 0: reused, or a stand-in voice). */
  usd: number;
  reused: boolean;
}

/**
 * One term of the first story's script, voiced in the channel's voice (sampleVoice: a MOCK voice speaks with its own
 * placeholder, and says so), as the narration will say it (the project's approved pronunciation, when it has one).
 * Priced before the call (voiceUsd, refused over `maxCostUsd` or over what the story has left), recorded on the story's
 * ledger (the episode's spend), and kept: the same term in the same voice is never bought twice.
 */
export async function sampleFirstStoryTerm(db: Database, providers: ProviderSet, id: string, input: FirstStoryTermSampleInput): Promise<TermSampleResult> {
  const e = await episodeOf(db, id);
  if (!e.oneStoryFirst) throw new ConflictError('This episode was not started with "Make one story first"');
  const candidates = await db.episodeCandidate.findMany({ where: { episodeId: e.id }, select: { status: true, rank: true, candidateKey: true, title: true, projectId: true } });
  const projectId = firstCandidate(e, candidates)?.projectId;
  if (!projectId) throw new ConflictError('The first story has no script yet');
  const project = await db.project.findUniqueOrThrow({ where: { id: projectId }, select: { masterLanguage: true } });
  const row = await db.script.findFirst({ where: { projectId, status: 'APPROVED' }, orderBy: { version: 'desc' }, select: { id: true } });
  const loaded = row ? await loadScriptForVoice(db, row.id) : null;
  if (!loaded) throw new ConflictError('The first story has no approved script yet');
  const text = loaded.sections.flatMap((s) => s.blocks.map((b) => b.text)).join('\n');
  const term = (await termsOf(db, projectId, project.masterLanguage, text, loaded.pronunciations)).find((t) => t.term === input.term);
  if (!term) throw new ConflictError(`"${input.term}" is not one of the names in the first story's script`);

  const { voice, storage } = providers;
  const v = await sampleVoice(db, voice, projectId);
  const { effective } = v;
  const { spoken, phonemes } = spokenOf(term);
  const voiceKey = `${effective.provider}:${effective.voiceId}:${effective.model}`;
  const textHash = createHash('sha256').update(`${spoken}|${JSON.stringify(phonemes)}`).digest('hex');
  const kept = (await samplesOf(db, projectId)).get(term.term);
  if (kept && kept.textHash === textHash && kept.voiceKey === voiceKey) return { term: term.term, url: mediaUrl(kept.id), mock: kept.mock, usd: 0, reused: true };
  if (!voice.info.mock && storage.info.mock) throw new ConflictError('A real sample needs durable storage: the configured storage is in memory and would lose paid audio on restart');

  // Priced before the call, in cents: never over what the owner was shown, nor over what the story has left.
  const usd = voiceUsd(voice, effective.model, spoken.length);
  if (usd === null && !voice.info.mock) throw new ConflictError(`The voice has no price for its model, so the sample is not made`);
  const cost = usd ?? 0;
  if (input.maxCostUsd !== undefined && cost > input.maxCostUsd) throw new ConflictError(`The sample would cost about $${cost.toFixed(2)}, more than the $${input.maxCostUsd.toFixed(2)} shown: it was not made`);
  // What the story may spend: the episode's cap per story and any grant to it, less what it spent (as its other steps).
  const member = (await episodeBudget(db, e.id)).members.find((m) => m.projectId === projectId);
  const spentUsd = member?.spentUsd ?? 0;
  const capUsd = member?.capUsd ?? Number(e.storyCapUsd);
  if (spentUsd + cost > capUsd) throw new ConflictError(`The first story has $${Math.max(0, capUsd - spentUsd).toFixed(2)} left of its budget: the sample (about $${cost.toFixed(2)}) is not made`);

  const call = libraryCaller(db, providers, { projectId });
  const result = await call('voice', 'generateNarration', () =>
    voice.generateNarration({
      text: spoken,
      language: effective.language,
      settings: { voiceId: effective.voiceId, model: effective.model, provider: voice.sentSettings(effective.providerSettings, effective.model).sent },
      outputFormat: effective.outputFormat,
      ...(phonemes.length ? { pronunciations: phonemes } : {}),
    }),
    { request: { purpose: 'first-story term sample', term: term.term, characters: spoken.length, model: effective.model, voiceId: effective.voiceId, profile: v.label }, summarize: (r) => ({ durationMs: r.durationMs, mimeType: r.mimeType, bytes: r.audio.byteLength }) },
  );
  const assetId = randomUUID();
  const ext = result.mimeType === 'audio/mpeg' ? 'mp3' : 'wav';
  const key = buildAssetKey({ projectId, language: effective.language, kind: 'OTHER', assetId, ext });
  await storage.put(key, result.audio, { contentType: result.mimeType, metadata: { term: term.term.slice(0, 100) } });
  await db.mediaAsset.create({
    data: {
      id: assetId,
      projectId,
      kind: 'OTHER',
      storageKey: key,
      mimeType: result.mimeType,
      sizeBytes: BigInt(result.audio.byteLength),
      durationMs: result.durationMs,
      checksumSha256: createHash('sha256').update(result.audio).digest('hex'),
      provider: voice.info.name,
      isMock: voice.info.mock,
      metadata: { role: TERM_ROLE, term: term.term, spoken, textHash, voiceKey, voice: v.label },
    },
  });
  return { term: term.term, url: mediaUrl(assetId), mock: voice.info.mock, usd: voice.info.mock ? 0 : cost, reused: false };
}
