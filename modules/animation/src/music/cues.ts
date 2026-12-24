import { type BeatFunction, type MusicCue, type MusicTone, type MusicToneProfile, type ScenePurpose } from '@docengine/core';
import type { MusicLevels } from '@docengine/render';
import { trackEligible } from '../channel/guide.ts';

/**
 * The music cue planner (R4): music is a score, not wall-to-wall. Pure and
 * deterministic — the same scenes, words, profile and tracks always give
 * the same cues.
 *
 * - Music goes where it earns its place: the title / cold open, section
 *   changes, turns and reveals, tension and emotional beats, the ending.
 *   Dense explanation stays dry (unless the guide allows wall-to-wall).
 * - Every cue starts and ends on a scene cut, with fades; neighbouring
 *   scenes that want the same tone share one cue.
 * - A cue over little speech is a feature (it may rise to the "between
 *   narration" level); over speech it is a bed (the "under speech" level).
 *   The levels themselves are the mixer's job: the plan carries them.
 * - Tracks come only from those the channel's tone profile allows; a tone
 *   no eligible track has falls back to the scene's next tone, else the
 *   scene stays dry and the plan says why. A track is not repeated while
 *   an unused eligible one fits; a reused track continues where it left off.
 * - Without wall-to-wall, music covers at most `maxCoverage` of the video:
 *   the least important cues are dropped first.
 * - With `holdPerSection` (MUSIC-2: Say What?'s story beds), each section of
 *   the story is one span: the tone most of its time wants picks one track,
 *   held until the section ends; where that track runs out, the next track
 *   takes over at the cut it reaches. Story 1's render switched track 33
 *   times in eight minutes (half the cues under seven seconds): a cue per
 *   tone change sounds like a radio being tuned. Scenes without sections
 *   (an episode's frame segment) are planned per scene as before.
 */

export interface CueScene {
  id: string;
  startMs: number;
  endMs: number;
  /** From the storyboard beat where known (see `purposeFromBeat`); derived from position otherwise. */
  purpose?: ScenePurpose | null;
  /** Free mood words from the shot or beat ("ominous", "wistful"): a matching tone is preferred. */
  mood?: string | null;
  /** The script section the scene belongs to: a change of section is a section start. */
  sectionKey?: string | null;
}

export interface CueWord {
  startMs: number;
  endMs: number;
}

export interface CueTrack {
  id: string;
  tones: readonly MusicTone[];
  energy: number;
  durationMs: number;
  enabled?: boolean;
  claimStatus?: 'NONE' | 'CLAIMED' | 'CLEARED';
}

export interface CuePlanOptions {
  /** Highest share of the video with music when the guide is not wall-to-wall (default 0.6). */
  maxCoverage?: number;
  /** A cue shorter than this takes in the following scenes up to it (default 6000). */
  minCueMs?: number;
  /** A cue over speech is a feature below this share of narrated time (default 0.35). */
  featureSpeechShare?: number;
}

export interface CuePlan {
  cues: MusicCue[];
  /** The level rules the mixer enforces per cue role. */
  levels: { bedDbBelowVoice: number; featureDbBelowVoice: number };
  /** Share of the timeline with music. */
  coverage: number;
  /** Why scenes stayed dry or cues were dropped. */
  notes: string[];
}

/** Purposes that earn music; the rest (explain, transition, other) stay dry unless the guide is wall-to-wall. */
const MUSICAL: ReadonlySet<ScenePurpose> = new Set(['title', 'cold-open', 'section-start', 'turn', 'reveal', 'tension', 'emotional', 'ending']);

/** Which cue survives when coverage is over the limit (higher first). */
const PRIORITY: Record<ScenePurpose, number> = { title: 9, 'cold-open': 9, turn: 7, reveal: 7, ending: 6, tension: 5, emotional: 5, 'section-start': 4, transition: 2, explain: 1, other: 1 };

/** Tones each purpose wants, best first. */
const PURPOSE_TONES: Record<ScenePurpose, MusicTone[]> = {
  // Playful / novelty come early: a channel that allows them wants them; one that bans them never sees them.
  title: ['dramatic', 'playful', 'curious', 'wonder', 'serious'],
  'cold-open': ['tense', 'dramatic', 'playful', 'curious', 'serious'],
  'section-start': ['playful', 'curious', 'serious', 'wonder'],
  explain: ['playful', 'serious', 'curious'],
  turn: ['dramatic', 'tense', 'novelty', 'dark'],
  reveal: ['wonder', 'novelty', 'dramatic', 'uplifting'],
  tension: ['tense', 'dark', 'dramatic'],
  emotional: ['melancholy', 'wonder', 'serious'],
  transition: ['playful', 'curious', 'serious'],
  ending: ['melancholy', 'wonder', 'serious', 'uplifting'],
  other: ['playful', 'serious', 'curious'],
};

/** Energy each purpose wants (1–5). */
const PURPOSE_ENERGY: Record<ScenePurpose, number> = { title: 4, 'cold-open': 3, 'section-start': 2, explain: 1, turn: 4, reveal: 3, tension: 3, emotional: 1, transition: 2, ending: 2, other: 2 };

/** Mood words → tones. */
const MOOD_TONES: [RegExp, MusicTone][] = [
  [/\b(tense|tension|anxious|uneasy|suspense|nervous|panic)/i, 'tense'],
  [/\b(dark|ominous|grim|sinister|dread|menac)/i, 'dark'],
  [/\b(ominous|sinister|dread|menac|foreboding)/i, 'tense'],
  [/\b(sad|wistful|mourn|grief|loss|melanchol|tragic|lonely)/i, 'melancholy'],
  [/\b(awe|wonder|marvel|magic|dream|beaut)/i, 'wonder'],
  [/\b(drama|dramatic|epic|grand|triumph|clash|battle)/i, 'dramatic'],
  [/\b(curious|myster|intrigu|puzzl|question)/i, 'curious'],
  [/\b(serious|sober|solemn|weighty|grave)/i, 'serious'],
  [/\b(hope|uplift|joy|bright|optimis)/i, 'uplifting'],
  [/\b(playful|silly|comic|funny|whimsical)/i, 'playful'],
];

/** A storyboard beat's functions as a scene purpose (null: nothing musical to say). */
export function purposeFromBeat(functions: readonly BeatFunction[]): ScenePurpose | null {
  const order: [BeatFunction, ScenePurpose][] = [
    ['COLD_OPEN', 'cold-open'],
    ['TURN', 'turn'],
    ['REVEAL', 'reveal'],
    ['CONSEQUENCE', 'emotional'],
    ['ESCALATION', 'tension'],
    ['CONFLICT', 'tension'],
    ['STAKES', 'tension'],
    ['TRANSITION', 'transition'],
    ['ORIENTATION', 'explain'],
    ['INVESTIGATION', 'explain'],
  ];
  for (const [fn, purpose] of order) if (functions.includes(fn)) return purpose;
  return null;
}

/** Each scene's purpose: as given, else title (first), section start (a new section), ending (last) or explain. */
export function resolvePurposes(scenes: readonly CueScene[]): ScenePurpose[] {
  return scenes.map((s, i) => {
    if (s.purpose) return s.purpose;
    if (i === 0) return 'title';
    if (i === scenes.length - 1) return 'ending';
    if (s.sectionKey != null && s.sectionKey !== scenes[i - 1]!.sectionKey) return 'section-start';
    return 'explain';
  });
}

/** The tones a scene wants, best first, limited to what the profile allows. */
export function sceneTones(purpose: ScenePurpose, mood: string | null | undefined, profile: Pick<MusicToneProfile, 'allowedTones' | 'bannedTones'>): MusicTone[] {
  const fromMood = mood ? MOOD_TONES.filter(([re]) => re.test(mood)).map(([, t]) => t) : [];
  const wanted = [...new Set([...fromMood, ...PURPOSE_TONES[purpose], ...profile.allowedTones])];
  return wanted.filter((t) => profile.allowedTones.includes(t) && !profile.bannedTones.includes(t));
}

/** Narrated milliseconds inside [start, end). */
function speechMs(words: readonly CueWord[], start: number, end: number): number {
  let ms = 0;
  for (const w of words) ms += Math.max(0, Math.min(end, w.endMs) - Math.max(start, w.startMs));
  return ms;
}

interface Span {
  first: number;
  last: number;
  startMs: number;
  endMs: number;
  purpose: ScenePurpose;
  tones: MusicTone[];
}

/** Held per section, what is left of a section after its track runs out is taken over only from this long (shorter: it ends dry). */
const MIN_TAKEOVER_MS = 4000;

/**
 * Held per section (MUSIC-2): one span per section of the story, from its first musical scene to its last. A scene
 * without a section joins the one before it (the first: the one after it). The span's tones are its musical scenes'
 * tones, the first of each weighed by the scene's time, best first, then every other tone they allow; its purpose is
 * the most important of theirs.
 */
function sectionSpans(scenes: readonly CueScene[], purposes: readonly ScenePurpose[], tones: readonly MusicTone[][], musical: (i: number) => boolean, notes: string[]): Span[] {
  const groups: number[][] = [];
  let key: string | null | undefined;
  for (let i = 0; i < scenes.length; i++) {
    const k = scenes[i]!.sectionKey ?? null;
    if (groups.length && (k === null || k === key)) groups[groups.length - 1]!.push(i);
    else {
      groups.push([i]);
      key = k;
    }
    if (k !== null) key = k;
  }
  // A leading scene without a section (a title) belongs to the section after it.
  if (groups.length > 1 && scenes[groups[0]![0]!]!.sectionKey == null && groups[0]!.every((i) => scenes[i]!.sectionKey == null)) {
    const [lead] = groups.splice(0, 1);
    groups[0]!.unshift(...lead!);
  }
  const spans: Span[] = [];
  for (const group of groups) {
    const inside = group.filter((i) => musical(i) && tones[i]!.length);
    for (const i of group) if (musical(i) && !tones[i]!.length) notes.push(`scene ${scenes[i]!.id}: no tone the channel allows suits it; left dry`);
    if (!inside.length) continue;
    const weight = new Map<MusicTone, number>();
    for (const i of inside) weight.set(tones[i]![0]!, (weight.get(tones[i]![0]!) ?? 0) + (scenes[i]!.endMs - scenes[i]!.startMs));
    const ranked = [...weight].sort((a, b) => b[1] - a[1]).map(([t]) => t);
    const rest = inside.flatMap((i) => tones[i]!).filter((t, k, all) => all.indexOf(t) === k && !ranked.includes(t));
    const first = inside[0]!;
    const last = inside[inside.length - 1]!;
    let purpose = purposes[first]!;
    for (const i of inside) if (PRIORITY[purposes[i]!] > PRIORITY[purpose]) purpose = purposes[i]!;
    spans.push({ first, last, startMs: scenes[first]!.startMs, endMs: scenes[last]!.endMs, purpose, tones: [...ranked, ...rest] });
  }
  return spans;
}

/**
 * The mixer's music levels for a guide's music (MUSIC-2): its two figures, and whether they are what is heard. A guide
 * with the mixer's own figures (20 and 8, every guide before MUSIC-2) and not as heard mixes exactly as before.
 */
export const musicLevelsOf = (p: Pick<MusicToneProfile, 'underSpeechDbBelowVoice' | 'betweenSpeechDbBelowVoice' | 'levelsAsHeard'>): MusicLevels => ({
  speechDb: p.underSpeechDbBelowVoice,
  gapDb: p.betweenSpeechDbBelowVoice,
  heard: p.levelsAsHeard === true,
});

/**
 * `heard` (NS-10): the tracks the episode's stories before this one play. One of them gives way to a track nobody has
 * heard yet that is as good a fit, or one step of energy further off; where nothing else suits, it is played again.
 */
export function planMusicCues(args: { scenes: readonly CueScene[]; words: readonly CueWord[]; profile: MusicToneProfile; tracks: readonly CueTrack[]; heard?: ReadonlySet<string>; options?: CuePlanOptions }): CuePlan {
  const { profile } = args;
  const maxCoverage = args.options?.maxCoverage ?? 0.6;
  const minCueMs = args.options?.minCueMs ?? 6000;
  const featureShare = args.options?.featureSpeechShare ?? 0.35;
  const notes: string[] = [];
  const levels = { bedDbBelowVoice: profile.underSpeechDbBelowVoice, featureDbBelowVoice: profile.betweenSpeechDbBelowVoice };
  const scenes = [...args.scenes].filter((s) => s.endMs > s.startMs).sort((a, b) => a.startMs - b.startMs || a.id.localeCompare(b.id));
  if (!scenes.length) return { cues: [], levels, coverage: 0, notes: ['no scenes'] };
  const words = [...args.words].sort((a, b) => a.startMs - b.startMs);
  const totalMs = scenes[scenes.length - 1]!.endMs - scenes[0]!.startMs;
  const purposes = resolvePurposes(scenes);
  const tones = scenes.map((s, i) => sceneTones(purposes[i]!, s.mood, profile));
  const musical = (i: number) => profile.wallToWall || MUSICAL.has(purposes[i]!);
  // Held per section only where the scenes have sections (a story); an episode's frame segment has none, and its
  // sting and logo keep cues of their own.
  const hold = profile.holdPerSection && scenes.some((s) => s.sectionKey != null);

  // 1. Spans of scenes that want music. A musical scene starts a cue; following scenes that want the same tone join
  //    it; any following scene joins while the cue is shorter than minCueMs, unless it is musical with another tone.
  //    Held per section: one span a section, its musical scenes' tones weighed by their time.
  const spans: Span[] = hold ? sectionSpans(scenes, purposes, tones, musical, notes) : [];
  for (let i = hold ? scenes.length : 0; i < scenes.length; ) {
    if (!musical(i)) {
      i++;
      continue;
    }
    if (!tones[i]!.length) {
      notes.push(`scene ${scenes[i]!.id}: no tone the channel allows suits it; left dry`);
      i++;
      continue;
    }
    const tone = tones[i]![0]!;
    let last = i;
    while (last + 1 < scenes.length) {
      const j = last + 1;
      if (musical(j) && tones[j]!.length && tones[j]![0] !== tone) break;
      if (musical(j) && tones[j]![0] === tone) last = j;
      else if (scenes[last]!.endMs - scenes[i]!.startMs < minCueMs) last = j;
      else break;
    }
    let purpose = purposes[i]!;
    for (let k = i + 1; k <= last; k++) if (musical(k) && PRIORITY[purposes[k]!] > PRIORITY[purpose]) purpose = purposes[k]!;
    spans.push({ first: i, last, startMs: scenes[i]!.startMs, endMs: scenes[last]!.endMs, purpose, tones: tones[i]! });
    i = last + 1;
  }

  // 2. A score, not wall-to-wall: drop the least important cues (later first among equals) until under the limit.
  if (!profile.wallToWall && totalMs > 0) {
    const covered = () => spans.reduce((n, s) => n + (s.endMs - s.startMs), 0) / totalMs;
    while (spans.length > 1 && covered() > maxCoverage) {
      let drop = 0;
      for (let k = 1; k < spans.length; k++) {
        const a = spans[k]!;
        const b = spans[drop]!;
        if (PRIORITY[a.purpose] < PRIORITY[b.purpose] || (PRIORITY[a.purpose] === PRIORITY[b.purpose] && a.startMs > b.startMs)) drop = k;
      }
      const [gone] = spans.splice(drop, 1);
      notes.push(`dropped the ${gone!.purpose} cue at ${gone!.startMs} ms: music would cover more than ${Math.round(maxCoverage * 100)}% of the video`);
    }
  }

  // 3. Tracks and fades.
  // A track with no length can carry no cue (held per section, picking one would hand its span on unchanged, forever).
  const eligible = args.tracks.filter((t) => t.durationMs > 0 && trackEligible({ enabled: t.enabled ?? true, claimStatus: t.claimStatus ?? 'NONE', tones: t.tones }, profile)).sort((a, b) => a.id.localeCompare(b.id));
  const used = new Map<string, number>();
  const cues: MusicCue[] = [];
  // Held per section, a span the first track does not fill is taken over by the next one at the cut the first reaches.
  const queue = [...spans];
  for (let q = 0; q < queue.length; q++) {
    const span = queue[q]!;
    const lengthMs = span.endMs - span.startMs;
    const previous = cues.at(-1)?.trackId ?? null;
    let chosen: { track: CueTrack; tone: MusicTone } | null = null;
    for (const tone of span.tones) {
      const candidates = eligible.filter((t) => t.tones.includes(tone));
      if (!candidates.length) continue;
      const energy = PURPOSE_ENERGY[span.purpose];
      // Held per section, the track just heard is not picked again straight after (the change of section is heard).
      const again = (t: CueTrack) => (hold && t.id === previous ? 1 : 0);
      const before = (t: CueTrack) => (args.heard?.has(t.id) ? 1 : 0);
      const score = (t: CueTrack) => [again(t), used.has(t.id) ? 1 : 0, t.durationMs - (used.get(t.id) ?? 0) >= lengthMs ? 0 : 1, Math.abs(t.energy - energy) + before(t), before(t), t.tones.indexOf(tone)];
      const best = [...candidates].sort((a, b) => {
        const x = score(a);
        const y = score(b);
        for (let k = 0; k < x.length; k++) if (x[k] !== y[k]) return x[k]! - y[k]!;
        return a.id.localeCompare(b.id);
      })[0]!;
      chosen = { track: best, tone };
      break;
    }
    if (!chosen) {
      notes.push(`the ${span.purpose} cue at ${span.startMs} ms: no eligible track has a tone it wants (${span.tones.slice(0, 3).join(', ')}); left dry`);
      continue;
    }
    const { track, tone } = chosen;
    let offsetMs = used.get(track.id) ?? 0;
    if (track.durationMs - offsetMs < Math.min(lengthMs, track.durationMs)) offsetMs = 0;
    let endMs = span.endMs;
    if (track.durationMs - offsetMs < lengthMs) {
      // The track runs out first: end on the last cut it reaches, else where it ends.
      const runsOut = span.startMs + (track.durationMs - offsetMs);
      const cut = scenes.slice(span.first, span.last + 1).map((s) => s.endMs).filter((e) => e <= runsOut && e > span.startMs).pop();
      endMs = cut ?? runsOut;
      if (hold && endMs > span.startMs && span.endMs - endMs >= MIN_TAKEOVER_MS) {
        // The rest of the section: the next track takes over from that cut (the scene it starts in, to the span's end).
        const next = scenes.findIndex((x, k) => k >= span.first && k <= span.last && x.endMs > endMs);
        if (next >= 0) queue.splice(q + 1, 0, { ...span, first: next, startMs: endMs });
        notes.push(`the ${span.purpose} cue at ${span.startMs} ms ends at ${endMs} ms: ${track.id} runs out there and the next track takes over`);
      } else notes.push(`the ${span.purpose} cue at ${span.startMs} ms ends at ${endMs} ms: ${track.id} is shorter than the scenes it was meant for`);
    }
    const length = endMs - span.startMs;
    if (length <= 0) continue;
    used.set(track.id, offsetMs + length);
    const share = speechMs(words, span.startMs, endMs) / length;
    // Held per section, a section's bed is a feature only where little is said over it (opening the story is not enough).
    const role = (!hold && (span.purpose === 'title' || span.purpose === 'cold-open')) || share < featureShare ? 'feature' : 'bed';
    const cap = Math.floor(length / 3);
    cues.push({
      trackId: track.id,
      startMs: span.startMs,
      endMs,
      offsetMs,
      fadeInMs: Math.min(span.purpose === 'title' || span.purpose === 'cold-open' ? 300 : 1500, cap),
      fadeOutMs: Math.min(span.purpose === 'ending' ? 3000 : 2000, cap),
      role,
      tone,
      reason: `${span.purpose}${span.last > span.first ? ` (scenes ${scenes[span.first]!.id}–${scenes[span.last]!.id})` : ` (scene ${scenes[span.first]!.id})`}`,
    });
  }
  const coverage = totalMs > 0 ? Math.round((cues.reduce((n, c) => n + (c.endMs - c.startMs), 0) / totalMs) * 1000) / 1000 : 0;
  return { cues, levels, coverage, notes };
}

