import { SAY_WHAT_CAPTION_LOOK, SAY_WHAT_NARRATOR, SAY_WHAT_NARRATOR_LIVING, SAY_WHAT_NARRATOR_MODES } from '@docengine/channel';
import {
  captionBlock,
  NARRATOR_ACTIONS,
  NARRATOR_MODES,
  RenderSpec,
  RenderStageParams,
  narratorCutMs,
  narratorModeIssues,
  narratorMomentEdges,
  narratorZone,
  presenterMascotFilesIn,
  type CaptionLook,
  type ChannelNarrator,
  type NarratorBox,
  type RenderNarrator,
  type StageActor,
} from '@docengine/core';
import { captionBandOf, DEFAULT_CAPTION_BAND, narratorBox } from '@docengine/render';
import { describe, expect, it } from 'vitest';
import { halfWidth } from './rules.ts';
import { buildScenes } from './build.ts';
import { continuityFlags } from './continuity.ts';
import type { PlannedScene } from './plan.ts';
import {
  ACTION_CUT_GAP_MS,
  HANDOVER_WORDS,
  HEDGE_WORDS,
  PRESENTER_CAMERA,
  PRESENTER_ROOM,
  clearNarratorZone,
  cornerFrames,
  modeSentences,
  narrate,
  overlayTrack,
  presenterCheck,
  presenterRoom,
  sentenceCues,
  type ClearedCorner,
  type NarrateInput,
  type Narrated,
  type NarratorPlanInput,
} from './narrator.ts';
import { assembleSpec, sentencesOf, timelineCaptionWords, type SpecScene } from './spec.ts';
import type { ShotInput, StageWord } from './types.ts';

/**
 * His modes inside a story (SW-042), planned: the cues each line gives (its beat function, emotion, emphasis, words
 * and mark), the room a presenter beat is given (staging first, the camera only as the fallback and no larger than
 * PRESENTER_CAMERA), his track held over each moment, and narrate() over a stand-in story with Say What?'s profile:
 * every entrance, exit and action of the vocabulary, under the profile's counts, gaps and shares, never in the band,
 * over the label or a face, and nothing changed for a narrator without modes.
 */

const W = 1920;
const H = 1080;
const FPS = 30;
const TITLE_MS = 1500;
const MODES = SAY_WHAT_NARRATOR_MODES;
const PROFILE = { ...SAY_WHAT_NARRATOR, ...SAY_WHAT_NARRATOR_LIVING, modes: MODES } as unknown as ChannelNarrator;
const PLAIN = { ...SAY_WHAT_NARRATOR, ...SAY_WHAT_NARRATOR_LIVING } as unknown as ChannelNarrator;

// ── A stand-in story: shot, beat, functions, emotion, lines; synthetic word timings, MOCK actors ──────────────
interface ShotDef {
  key: string;
  beat: string;
  fns: ShotInput['beatFunctions'];
  emotion: NonNullable<ShotInput['emotion']>;
  lines: string[];
  emphasis?: { text: string; level: 'LIGHT' | 'STRONG' }[];
  timeline?: boolean;
}
const SHOTS: ShotDef[] = [
  { key: 'SH001', beat: 'B1', fns: ['COLD_OPEN'], emotion: 'NEUTRAL', lines: ['Strasbourg, 1518.', 'A woman named Frau Troffea steps into the street and starts to dance.', 'There is no music, and she does not stop.'] },
  { key: 'SH002', beat: 'B2', fns: ['ESCALATION'], emotion: 'EXCITED', lines: ['She dances for hours, then for days.', 'Her neighbours gather to watch, and they start clapping along.', 'Nobody can make her stop!'], emphasis: [{ text: 'stop', level: 'STRONG' }] },
  { key: 'SH003', beat: 'B3', fns: ['ESCALATION'], emotion: 'EXCITED', lines: ['Within a week, dozens of people have joined her.'], timeline: true },
  { key: 'SH004', beat: 'B4', fns: ['CONSEQUENCE'], emotion: 'TENSE', lines: ['So the city council starts to worry.', 'Dancers are collapsing in the summer heat.', 'Doctors are called in from all over the region.', 'Some say the heat drove them mad, maybe.'] },
  { key: 'SH005', beat: 'B5', fns: ['INVESTIGATION'], emotion: 'CURIOUS', lines: ['Later tales claim that, allegedly, fifteen people died every day.', 'The pamphlet seller swears it is true.', 'But do the town records agree?', 'Not one of them mentions a death.'] },
  { key: 'SH006', beat: 'B6', fns: ['TURN'], emotion: 'REFLECTIVE', lines: ['Then the town tried something strange.'] },
  { key: 'SH007', beat: 'B7', fns: ['INVESTIGATION'], emotion: 'NEUTRAL', lines: ['What did the town physician prescribe?', 'More dancing.', 'They even hired musicians.', 'It only made things worse.'] },
  { key: 'SH008', beat: 'B8', fns: ['CONSEQUENCE'], emotion: 'SOMBER', lines: ['In the end, the dancers were taken to a shrine and given red shoes.', 'And slowly, the dancing stopped.'] },
];

/** A word 300 ms plus 22 ms a letter, 120 ms between words, 160 ms more after a comma, 450 ms after a sentence. */
function timed(defs: readonly ShotDef[]): { words: StageWord[]; spans: Map<string, { startMs: number; endMs: number }> } {
  const words: StageWord[] = [];
  const spans = new Map<string, { startMs: number; endMs: number }>();
  let t = 0;
  let k = 0;
  for (const s of defs) {
    const start = t;
    for (const line of s.lines) {
      for (const w of line.split(' ')) {
        const bare = w.toLowerCase().replace(/[^a-z0-9']/g, '');
        const len = 300 + 22 * bare.length;
        words.push({ id: `w${k++}`, text: bare, startMs: Math.round(t), endMs: Math.round(t + len), written: w });
        t += len + 120 + (/,$/.test(w) ? 160 : 0);
      }
      t += 450;
    }
    spans.set(s.key, { startMs: start, endMs: Math.round(t) });
  }
  return { words, spans };
}
const { words, spans } = timed(SHOTS);

const SPRITE = 'cast/townsperson-mock.png';
const actor = (id: string, x: number, o: Partial<StageActor> = {}): StageActor => ({ id, poses: [{ atMs: 0, sprite: SPRITE }], x, y: 0.95, height: 0.58, enter: { atMs: 0, from: 'none' }, hops: [], talk: [], zIndex: 10, ...o }) as StageActor;
const still = [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'snap' as const }];
const stage = (actors: StageActor[], camera: RenderStageParams['camera']['keys'] = still, background = 'cast/set-stage.png'): RenderStageParams =>
  RenderStageParams.parse({ set: { background, colour: '#6b4a2f' }, actors, props: [], pops: [], shapes: [], camera: { keys: camera }, effects: [] });
const CAST: Record<string, RenderStageParams> = {
  SH001: stage([actor('troffea', 0.5, { label: 'Frau Troffea', zIndex: 12 }), actor('t2', 0.68, { flip: true }), actor('t3', 0.84, { flip: true })]),
  SH002: stage([actor('dancer', 0.48, { zIndex: 12 }), actor('o1', 0.66, { flip: true }), actor('o2', 0.82, { flip: true })]),
  SH004: stage([actor('c1', 0.46, { talk: [[200, 2200]] }), actor('c2', 0.62, { flip: true }), actor('c3', 0.78, { flip: true }), actor('c4', 0.92, { flip: true, height: 0.52, y: 0.9 })]),
  SH005: stage([actor('seller', 0.5, { label: 'Pamphlet seller', talk: [[5500, 8500]] }), actor('l1', 0.7, { flip: true }), actor('l2', 0.86, { flip: true })], [
    { atMs: 0, zoom: 1, x: 0, y: 0, ease: 'snap' },
    { atMs: 12_000, zoom: 1.04, x: 0.01, y: 0, ease: 'smooth' },
  ]),
  // The climax, in a place of its own: he steps aside for it at a change of place, so the story shows his return (a
  // step-aside of one shot between two of its place is not taken, KI-757).
  SH006: stage([actor('a1', 0.34), actor('a2', 0.52), actor('a3', 0.7, { flip: true }), actor('a4', 0.88, { flip: true })], still, 'cast/set-square.png'),
  SH007: stage([actor('physician', 0.44, { label: 'Physician', talk: [[2600, 4200]] }), actor('w1', 0.6, { flip: true }), actor('w2', 0.76, { flip: true }), actor('w3', 0.9, { flip: true, height: 0.52, y: 0.9 })]),
  SH008: stage([actor('priest', 0.5, { talk: [[400, 3000]] }), actor('d1', 0.68, { flip: true }), actor('d2', 0.84, { flip: true })]),
};
const scenes: SpecScene[] = SHOTS.map((s) => {
  const span = spans.get(s.key)!;
  if (s.timeline) return { id: s.key, shotKey: s.key, ...span, template: 'timeline', params: { title: 'The dancing spreads', events: [{ date: 'July 1518', label: 'One woman dances' }, { date: 'August 1518', label: 'Dozens join her' }] } };
  return { id: s.key, shotKey: s.key, ...span, template: 'stage', params: CAST[s.key]! };
});
const shots: ShotInput[] = SHOTS.map((s, i) => ({
  key: s.key,
  sectionKey: 'S1',
  ...spans.get(s.key)!,
  treatment: null,
  infoClass: null,
  spec: { shotType: 'MEDIUM', uncertaintyDevice: null } as unknown as ShotInput['spec'],
  subjects: [],
  beatFunctions: s.fns,
  beatTitle: s.beat,
  beatKey: s.beat,
  emotion: s.emotion,
  emphasis: s.emphasis ?? [],
  sourcedImage: null,
  opener: i === 0,
})) as unknown as ShotInput[];

const assemble = (ss: readonly SpecScene[], narrator?: RenderNarrator) => assembleSpec({ scenes: ss, shots, words, title: { text: 'The Dancing Plague', subtitle: null }, width: W, height: H, titleMs: TITLE_MS, ...(narrator ? { narrator } : {}) });

/** narrate over the stand-in story with a guide's caption look (Say What?'s by default; null: none). */
function narrated(profile: ChannelNarrator, captionLook: CaptionLook | null = SAY_WHAT_CAPTION_LOOK, story: readonly SpecScene[] = scenes) {
  const cornerZone = narratorZone(profile, W / H).reserved;
  const corners = new Map<string, ClearedCorner>();
  for (const s of story) if (s.template === 'stage') corners.set(s.id, clearNarratorZone(s.params as RenderStageParams, s.endMs - s.startMs, cornerZone, { fps: FPS }));
  return narrate({
    final: story,
    stills: story.map((s) => ({ id: s.id, longestStillMs: 0, ok: true, fixed: false })),
    reports: story.map((s) => ({ id: s.id, notes: [] })),
    corners,
    assemble,
    shots,
    narrator: profile,
    files: presenterMascotFilesIn('mascot'),
    words,
    envelope: null,
    maxHold: 60_000,
    motion: 'cartoon',
    captionLook,
  });
}

describe("a line's cues (SW-042's table: beat function, emotion, emphasis, words, mark)", () => {
  const lineWords = timelineCaptionWords(words, 0, 1e9);
  const ms = modeSentences(sentencesOf(lineWords), lineWords);
  const shotAt = (t: number) => shots.find((x) => t >= x.startMs && t < x.endMs) as NarratorPlanInput['shots'][number] | undefined;
  const cues = sentenceCues(ms, shotAt);
  const of = (start: string) => cues[ms.findIndex((x) => x.words[0]!.text.replace(/[^A-Za-z]/g, '') === start)]!;

  it('one cue set a line: a set-up, a question, a reveal, a hedge, a handover, a tense or excited line, a payoff, a beat end, a stressed word', () => {
    expect(ms).toHaveLength(SHOTS.flatMap((s) => s.lines).length);
    expect(of('Strasbourg')).toMatchObject({ setup: true, shotStart: true });
    expect(of('There')).toMatchObject({ setup: false, beatEnd: true });
    expect(of('She')).toMatchObject({ setup: false, excited: true, shotStart: true });
    expect(of('Her')).toMatchObject({ excited: true, beatEnd: false });
    expect(of('Doctors')).toMatchObject({ tense: true, hedge: false });
    // The STRONG "stop" is the exclamation's stressed word: a reveal on an excited line.
    const stop = words.findLast((w) => w.text === 'stop')!;
    expect(of('Nobody')).toMatchObject({ surprise: true, stressMs: stop.startMs, beatEnd: true });
    expect(of('So')).toMatchObject({ handover: true, tense: true });
    expect(of('Some')).toMatchObject({ hedge: true, tense: true });
    expect(of('Later')).toMatchObject({ hedge: true });
    expect(of('But')).toMatchObject({ question: true, hedge: false });
    // A question's answer in the same shot is a payoff; the story's last line is one, and ends its beat.
    expect(of('Not')).toMatchObject({ payoff: true });
    expect(of('Then')).toMatchObject({ surprise: true, handover: true });
    expect(of('More')).toMatchObject({ payoff: true });
    expect(cues.at(-1)).toMatchObject({ payoff: true, beatEnd: true });
    expect(of('They')).toMatchObject({ setup: false, question: false, surprise: false, hedge: false, payoff: false });
  });

  it('the hedge and handover words', () => {
    for (const t of ['Allegedly, it rained.', 'The story goes that he left.', 'Maybe he did.', 'They say it was cold.']) expect(HEDGE_WORDS.test(t), t).toBe(true);
    for (const t of ['The records agree.', 'He maybes nothing.']) expect(HEDGE_WORDS.test(t), t).toBe(false);
    for (const t of ['Meanwhile, in Paris.', 'So the council met.', 'In the end, it stopped.']) expect(HANDOVER_WORDS.test(t), t).toBe(true);
    expect(HANDOVER_WORDS.test('Some say so.')).toBe(false);
  });
});

describe('his track held over a moment', () => {
  it("each span's pose and face over it, the rest of the track as it was, repeats dropped, from 0", () => {
    const track = [
      { fromMs: 0, expression: 'default' as const, pose: 'front' as const },
      { fromMs: 4000, expression: 'excited' as const, pose: 'front' as const },
    ];
    expect(overlayTrack(track, [{ fromMs: 2000, toMs: 3000, pose: 'presenting' }])).toEqual([
      { fromMs: 0, expression: 'default', pose: 'front' },
      { fromMs: 2000, expression: 'default', pose: 'presenting' },
      { fromMs: 3000, expression: 'default', pose: 'front' },
      { fromMs: 4000, expression: 'excited', pose: 'front' },
    ]);
    // A span over a change keeps its own pose and face throughout.
    expect(overlayTrack(track, [{ fromMs: 3500, toMs: 5000, pose: 'shrug_laugh', expression: 'skeptical' }])).toEqual([
      { fromMs: 0, expression: 'default', pose: 'front' },
      { fromMs: 3500, expression: 'skeptical', pose: 'shrug_laugh' },
      { fromMs: 5000, expression: 'excited', pose: 'front' },
    ]);
    expect(overlayTrack(track, [])).toEqual(track);
  });
});

describe("a presenter beat's room: staging first, the camera only as the fallback", () => {
  const corner = narratorZone(PROFILE, W / H).reserved;

  it('stages the shot right of x 0.36 for the whole shot when its people fit there', () => {
    const p = stage([actor('miller', 0.3), actor('wife', 0.62)]);
    expect(cornerFrames(p, 6000, PRESENTER_ROOM, FPS, 'overlap').length).toBeGreaterThan(0);
    const r = presenterRoom(p, 6000, 1000, 4000, corner, { fps: FPS })!;
    expect(r.how).toBe('staging');
    expect(r.params.actors[0]!.x).toBeGreaterThanOrEqual(PRESENTER_ROOM.x1 + halfWidth({ height: 0.58 }) - 1e-9);
    expect(cornerFrames(r.params, 6000, PRESENTER_ROOM, FPS, 'overlap')).toEqual([]);
    expect(r.notes.join('; ')).toContain("presenter beat");
    // Already clear: the same params, nothing to say.
    expect(presenterRoom(r.params, 6000, 1000, 4000, corner, { fps: FPS })).toMatchObject({ how: 'staging', notes: [] });
  });

  it('where the staging cannot fit, the camera eases toward the set’s left for the beat: never past zoom 1.16, his corner clear while it eases', () => {
    // Four tall people across the frame: no staging leaves x 0.36 free.
    const crowd = stage([actor('a', 0.3, { height: 0.7 }), actor('b', 0.48, { height: 0.7 }), actor('c', 0.66, { height: 0.7 }), actor('d', 0.84, { height: 0.7 })]);
    expect(clearNarratorZone(crowd, 8000, PRESENTER_ROOM, { fps: FPS }).cleared).toBe(false);
    const viaCamera = presenterRoom(stage([actor('a', 0.44), actor('b', 0.7)]), 8000, 2000, 6000, corner, { fps: FPS, room: 'camera' })!;
    expect(viaCamera.how).toBe('camera');
    const eased = viaCamera.params.camera.keys.find((k) => k.atMs === 2000)!;
    expect(eased.zoom).toBeGreaterThan(1);
    expect(eased.zoom).toBeLessThanOrEqual(PRESENTER_CAMERA.maxZoom);
    expect(eased.x).toBeCloseTo(-(0.5 - 0.5 / eased.zoom), 2);
    // Held over the beat, eased from 0.5 s before it and back 0.5 s after.
    expect(viaCamera.params.camera.keys.map((k) => k.atMs)).toEqual([0, 2000 - PRESENTER_CAMERA.easeMs, 2000, 6000, 6000 + PRESENTER_CAMERA.easeMs]);
    expect(cornerFrames(viaCamera.params, 8000, PRESENTER_ROOM, FPS, 'overlap').filter((f) => f >= 60 && f < 180)).toEqual([]);
    expect(viaCamera.notes[0]).toMatch(/^the camera eases to zoom 1\.\d\d for the narrator's presenter beat/);
    // A face too far left for the largest ease: no room, and no beat.
    expect(presenterRoom(stage([actor('a', 0.22), actor('b', 0.7)]), 8000, 2000, 6000, corner, { fps: FPS, room: 'camera' })).toBeNull();
  });

  it('never eases a shot wider than it is: one already in close (drawn at its set’s scale, KI-694) has no beat rather than its people shown smaller', () => {
    const at = (zoom: number) => [{ atMs: 0, zoom, x: 0, y: 0, ease: 'smooth' as const }];
    const people = [actor('a', 0.44), actor('b', 0.7)];
    // In close at zoom 1.8: the fallback would have eased it out to 1.02–1.16 for the beat.
    expect(presenterRoom(stage(people, at(1.8)), 8000, 2000, 6000, corner, { fps: FPS, room: 'camera' })).toBeNull();
    // At 1.1 it may still ease in a little, never out.
    const r = presenterRoom(stage(people, at(1.1)), 8000, 2000, 6000, corner, { fps: FPS, room: 'camera' })!;
    expect(r.how).toBe('camera');
    expect(r.params.camera.keys.map((k) => k.zoom).every((z) => z >= 1.1 && z <= PRESENTER_CAMERA.maxZoom)).toBe(true);
  });
});

describe("narrate with Say What?'s modes (SW-042) on a stand-in story", () => {
  const n = narrated(PROFILE);
  const spec = RenderSpec.parse(JSON.parse(JSON.stringify(n.assembled.spec)));
  const modes = spec.narrator!.modes!;
  const windows = spec.narrator!.windows;
  const moments = modes.moments;
  const out = moments.filter((m) => m.kind !== 'corner');

  it('plans moments every rule of the contract accepts, his art never in the band, over the label or a face', () => {
    expect(narratorModeIssues(modes, windows)).toEqual([]);
    expect(n.report.modes).toMatchObject({ band: 0, label: 0, short: 0 });
    expect(n.report.overlaps).toBe(0);
    expect(n.check.ok).toBe(true);
    expect(n.check.detail).toContain('modes: ');
    expect(modes.returns).toBe('pop');
    // Pops only: the scene behind him never zooms (no punch on Say What?).
    expect(moments.some((m) => m.kind === 'punch' || m.zoom !== undefined)).toBe(false);
  });

  it("keeps clear of Say What?'s caption look's block (captionBlock), and puts that band on the spec for the renderer", () => {
    const block = captionBlock(SAY_WHAT_CAPTION_LOOK);
    expect(block.y0).toBeCloseTo(0.7135, 4);
    expect(block.y1).toBeCloseTo(0.9253, 4);
    expect(modes.band).toEqual(block);
    expect(captionBandOf(spec)).toEqual(block);
    // The spec's own captions have no look here (as a story inside an episode, whose captions are burned over the
    // cut): the band is still the guide's look's.
    expect(spec.captions?.look).toBeUndefined();
    // A guide without a caption look: the default band.
    expect(narrated(PROFILE, null).assembled.spec.narrator!.modes!.band).toEqual(DEFAULT_CAPTION_BAND);
  });

  it("keeps to the profile's counts, lengths, gaps and shares", () => {
    const of = (k: string) => out.filter((m) => m.kind === k);
    const presenter = of('presenter');
    expect(presenter.length).toBeGreaterThanOrEqual(MODES.presenter.perStory.min);
    expect(presenter.length).toBeLessThanOrEqual(MODES.presenter.perStory.max);
    for (const m of presenter) {
      expect(m.toMs - m.fromMs).toBeGreaterThanOrEqual(MODES.presenter.ms.min);
      expect(m.toMs - m.fromMs).toBeLessThanOrEqual(MODES.presenter.ms.max);
      expect(m.height).toBeLessThanOrEqual(MODES.presenter.height);
    }
    const pops = of('pop');
    expect(pops.length).toBeGreaterThan(0);
    expect(pops.length).toBeLessThanOrEqual(MODES.reaction.maxPerStory);
    pops.forEach((m, i) => i && expect(m.fromMs - pops[i - 1]!.fromMs).toBeGreaterThanOrEqual(MODES.reaction.gapMs));
    expect(of('peek').length).toBeLessThanOrEqual(MODES.peek.maxPerStory);
    // He holds his corner at least minCornerMs between two moments out of it.
    out.forEach((m, i) => i && expect(m.fromMs - out[i - 1]!.toMs).toBeGreaterThanOrEqual(MODES.minCornerMs));
    const r = n.report.modes!;
    expect(r.shares.presenter).toBeGreaterThanOrEqual(MODES.shares.presenter.min);
    expect(r.shares.presenter).toBeLessThanOrEqual(MODES.shares.presenter.max + 0.01);
    expect(r.shares.reaction).toBeLessThanOrEqual(MODES.shares.reaction.max);
    expect(r.room).toEqual({ staging: r.presenter, camera: 0, none: 0 });
  });

  it('at most one action a sentence, actions.gapMs apart, changeGapMs from any change he makes, none away', () => {
    const actions = moments.flatMap((m) => m.actions ?? []);
    // Every change he makes: a window's edges, a moment's move in and out of his corner, a corner moment's own entrance or exit.
    const changes = [...windows.flatMap((w) => [w.fromMs, w.toMs]), ...moments.flatMap((m) => (m.kind === 'corner' ? [...(m.enter ? [m.fromMs] : []), ...(m.exit ? [m.toMs] : [])] : [m.fromMs, m.toMs]))];
    expect(actions.length).toBeLessThanOrEqual(MODES.actions.maxPerStory);
    actions.forEach((x, i) => i && expect(x.fromMs - actions[i - 1]!.toMs).toBeGreaterThanOrEqual(MODES.actions.gapMs));
    for (const x of actions) {
      expect(windows.some((w) => x.fromMs >= w.fromMs && x.toMs <= w.toMs)).toBe(true);
      expect(x.toMs - x.fromMs).toBeGreaterThanOrEqual(NARRATOR_MODES.actionMs.min);
      for (const e of changes) expect(e <= x.fromMs - MODES.changeGapMs || e >= x.toMs + MODES.changeGapMs, `a change at ${e} near the ${x.kind} at ${x.fromMs}`).toBe(true);
      // Never across a cut of the picture, nor within ACTION_CUT_GAP_MS of one (R9).
      for (const [i, s] of spec.scenes.entries()) {
        if (i === 0) continue;
        const cut = narratorCutMs(spec.scenes[i - 1]!, s);
        expect(cut <= x.fromMs - ACTION_CUT_GAP_MS || cut >= x.toMs + ACTION_CUT_GAP_MS, `the cut at ${cut} near the ${x.kind} at ${x.fromMs}`).toBe(true);
      }
    }
    // One a sentence: no two actions start in the same line.
    const lines = sentencesOf(timelineCaptionWords(words, TITLE_MS, 1e9)).map((x) => ({ from: x.startMs, to: x.endMs }));
    const lineOf = (t: number) => lines.findIndex((l, i) => t >= l.from && t < (lines[i + 1]?.from ?? Infinity));
    expect(new Set(actions.map((x) => lineOf(x.fromMs))).size).toBe(actions.length);
  });

  it('moves on no cut of the picture: an action due across a cut goes a word or two on, clear of it, or is dropped (R9)', () => {
    // The story's hop, with its shot cut in two 150 ms into it (the spec's timeline is the scenes' after the title).
    const hop = moments.flatMap((m) => m.actions ?? []).find((x) => x.kind === 'hop')!;
    const cut = hop.fromMs + 150;
    const at = cut - n.assembled.offsetMs;
    const host = scenes.find((x) => x.startMs + 1000 < at && x.endMs - 1000 > at)!;
    const split = scenes.flatMap((x) => (x === host ? [{ ...x, endMs: at }, { ...x, id: `${x.id}b`, startMs: at }] : [x]));
    const moved = narrated(PROFILE, SAY_WHAT_CAPTION_LOOK, split).assembled.spec.narrator!.modes!.moments.flatMap((m) => m.actions ?? []);
    expect(moved.length).toBeGreaterThan(0);
    for (const x of moved) expect(cut <= x.fromMs - ACTION_CUT_GAP_MS || cut >= x.toMs + ACTION_CUT_GAP_MS, `the ${x.kind} at ${x.fromMs}`).toBe(true);
  });

  it('shows every entrance, exit and action of the vocabulary on this story (the preview clip is its render)', () => {
    const enters = new Set(moments.map((m) => narratorMomentEdges(m).enter).filter(Boolean));
    const exits = new Set(moments.map((m) => narratorMomentEdges(m).exit).filter(Boolean));
    expect([...enters].sort()).toEqual(['peek', 'pop-up', 'rise', 'slide-in', 'spring']);
    expect([...exits].sort()).toEqual(['drop', 'duck', 'slide-out', 'spring']);
    expect(new Set(moments.flatMap((m) => (m.actions ?? []).map((x) => x.kind)))).toEqual(new Set(NARRATOR_ACTIONS));
    expect(n.report.modes!.moves).toMatchObject({ 'enter:rise (return)': expect.any(Number), 'exit:drop (return)': expect.any(Number) });
    // A point at what the line names, in that line: the pamphlet seller, right of the room he keeps.
    const point = moments.flatMap((m) => m.actions ?? []).find((x) => x.kind === 'point')!;
    const seller = words.find((w) => w.text === 'seller')!;
    const line = sentencesOf(timelineCaptionWords(words, TITLE_MS, 1e9)).find((x) => x.startMs <= seller.startMs + TITLE_MS && x.endMs > seller.startMs + TITLE_MS)!;
    expect(point.fromMs).toBeGreaterThanOrEqual(line.startMs - 100);
    expect(point.fromMs).toBeLessThan(line.endMs);
    expect(point.toward!.x).toBeGreaterThan(0.36);
    // The pop on the question's last word ducks out; the peek on the hedged line slides out left.
    const agree = words.find((w) => w.text === 'agree')!;
    expect(out.find((m) => m.kind === 'pop')).toMatchObject({ exit: 'duck' });
    expect(out.find((m) => m.kind === 'pop')!.fromMs).toBe(agree.startMs + TITLE_MS - 100);
    expect(out.find((m) => m.kind === 'peek')).toMatchObject({ faceX: 0.004 });
  });

  it("holds each moment's pose on his track: the front pose standing, a point's presenting pose, a shrug's", () => {
    const track = spec.narrator!.track;
    const poseAt = (ms: number) => track.findLast((b) => b.fromMs <= ms)!.pose;
    for (const m of out) expect(poseAt(m.fromMs + 1), `${m.kind} at ${m.fromMs}`).toBe('front');
    for (const x of moments.flatMap((m) => m.actions ?? [])) {
      if (x.kind === 'point') expect(poseAt(x.fromMs + 1)).toBe('presenting');
      if (x.kind === 'shrug') expect(poseAt(x.fromMs + 1)).toBe('shrug_laugh');
    }
  });

  it('a narrator without modes plans none: the spec, the report and the check as before', () => {
    const plain = narrated(PLAIN);
    expect(plain.assembled.spec.narrator).not.toHaveProperty('modes');
    expect(plain.report).not.toHaveProperty('modes');
    expect(plain.modes).toBeUndefined();
    expect(plain.check.detail).not.toContain('modes');
    // His windows, track and the scenes are planned exactly as before (the modes plan only after them).
    expect(plain.plan.windows).toEqual(n.plan.windows);
    expect(plain.assembled.spec.scenes.map((s) => s.id)).toEqual(spec.scenes.map((s) => s.id));
  });
});

describe("the presenter check's modes lines", () => {
  const base = { coverage: 0.8, target: 0.75, min: 0.6, onMs: 48_000, awayMs: 12_000, longestAwayMs: 5000, windows: [], away: [], overlaps: 0, mouthOffFrames: 0 };
  const tally = { shares: { corner: 0.6, presenter: 0.1, reaction: 0.02, peek: 0.03, away: 0.2 }, presenter: 3, reactions: 1, peeks: 1, actions: 5, room: { staging: 3, camera: 0, none: 0 }, band: 0, label: 0, short: 0 };
  const check = (m: object) => presenterCheck({ ...base, modes: { ...tally, ...m } } as never, [], { states: [] }, MODES);

  it('fails on his art in the band, over the label or a moment off its rules; warns under the aimed beats or share', () => {
    expect(check({})).toMatchObject({ ok: true });
    expect(check({}).detail).toContain("modes: 3 presenter beat(s) (10%), 1 reaction(s), 1 peek(s), 5 action(s); room: staging 3, camera 0, none 0; 0 frame(s) in the captions' band, 0 over the label, 0 moment(s) off their rules");
    expect(check({ band: 2 }).ok).toBe(false);
    expect(check({ label: 1 }).ok).toBe(false);
    expect(check({ short: 1 }).ok).toBe(false);
    const warned = check({ presenter: 1, shares: { ...tally.shares, presenter: 0.03 } });
    expect(warned.ok).toBe(true);
    expect(warned.detail).toContain('warning: 1 presenter beat(s), under the 3 aimed for; presenter beats 3% of the story, under 6%');
  });
});

describe('his sizes are the band’s', () => {
  it("the corner he springs from is his story corner (narratorBox), and a presenter beat's 0.83 stands clear of the band", () => {
    const box = narratorBox({ height: PROFILE.height, scale: PROFILE.scale, bleed: PROFILE.bleed }, W, H);
    expect(box.height).toBeGreaterThan(0);
    expect(MODES.presenter.height).toBe(0.83);
    expect(MODES.reaction).toMatchObject({ kind: 'pop', height: 0.84 });
    expect(MODES.reaction).not.toHaveProperty('zoom');
  });
});

describe("a presenter beat's room kept clear through the shots of its place before it (KI-760)", () => {
  // The stand-in story's stage with a priest standing at x 0.36, into the room a presenter beat needs (PRESENTER_ROOM),
  // in its last three shots: SH005, a shot he keeps his corner in, then SH007 and SH008, his presenter beats, after a
  // cutaway to the square. Built as the job builds them (buildScenes with his corner), then narrated over.
  const person = (id: string, x: number, o: Partial<StageActor> = {}) => actor(id, x, { poses: [{ atMs: 0, sprite: `cast/characters/${id}/base.png` }], ...o });
  const story: SpecScene[] = scenes.map((s) => {
    if (s.id === 'SH005') return { ...s, params: stage([person('priest', 0.36), actor('seller', 0.52, { label: 'Pamphlet seller', talk: [[5500, 8500]] }), actor('l1', 0.7, { flip: true }), actor('l2', 0.86, { flip: true })]) };
    if (s.id === 'SH007') return { ...s, params: stage([person('priest', 0.36), person('physician', 0.6, { label: 'Physician', talk: [[2600, 4200]] }), actor('w2', 0.76, { flip: true })]) };
    if (s.id === 'SH008') return { ...s, params: stage([person('priest', 0.36, { talk: [[400, 3000]] }), actor('d1', 0.68, { flip: true }), actor('d2', 0.84, { flip: true })]) };
    return s;
  });
  const planned: PlannedScene[] = story.map((s) => ({ id: s.id, shotKey: s.shotKey, startMs: s.startMs, endMs: s.endMs, template: s.template, params: s.params, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [] }));
  const args: Parameters<typeof buildScenes>[0] = { planned, has: () => true, anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: 60_000, motion: 'cartoon', places: { rooms: new Map(), vehicles: new Map() }, narrator: { height: PROFILE.height, scale: PROFILE.scale, bleed: PROFILE.bleed, aspect: W / H } };
  type Rebuild = NonNullable<NarrateInput['rebuild']>;
  const run = (profile: ChannelNarrator, rebuild?: Rebuild) => {
    const built = buildScenes(args);
    const n = narrate({ final: built.final, stills: built.stills, reports: built.reports, corners: built.corners!, assemble, shots, narrator: profile, files: presenterMascotFilesIn('mascot'), words, envelope: null, maxHold: 60_000, motion: 'cartoon', captionLook: SAY_WHAT_CAPTION_LOOK, ...(rebuild ? { rebuild } : {}) });
    return { built, n };
  };
  const asked: ReadonlyMap<string, NarratorBox>[] = [];
  const rebuilt: ReturnType<typeof buildScenes>[] = [];
  // As the job does: the scenes built again with the rooms.
  const asJob: Rebuild = (rooms) => {
    asked.push(rooms);
    rebuilt.push(buildScenes({ ...args, rooms }));
    return rebuilt.at(-1)!;
  };
  const alone = run(PROFILE);
  const kept = run(PROFILE, asJob);
  const priest = (n: Narrated, id: string) => (n.final.find((s) => s.id === id)!.params as RenderStageParams).actors.find((a) => a.id === 'priest')!;
  const beats = (n: Narrated) => n.assembled.spec.narrator!.modes!.moments.filter((m) => m.kind === 'presenter').map((m) => [m.fromMs, m.toMs]);

  it("staged in the beat's shot alone, the priest is moved there and jumps right at the cut from the shot of the place before it", () => {
    expect(alone.n.rooms).toBeUndefined();
    const room = alone.n.modes!.params;
    expect(room.get('SH007')).toMatchObject({ how: 'staging', notes: expect.arrayContaining(["2 actor(s) moved right of the narrator's presenter beat"]) });
    expect(room.get('SH008')).toMatchObject({ how: 'staging', notes: expect.arrayContaining(["1 actor(s) moved right of the narrator's presenter beat"]) });
    expect(priest(alone.n, 'SH005').x).toBe(0.36);
    expect(priest(alone.n, 'SH007').x).toBeGreaterThan(0.36);
    expect(continuityFlags(alone.n.assembled.spec.scenes).map((f) => [f.kind, f.from, f.scene, f.who])).toEqual([['MOVE', 'SH005', 'SH007', 'priest']]);
  });

  it("built again with the beats' room kept through the visit, the beats move no one: the priest stands right of it from the shot before on", () => {
    expect(asked).toHaveLength(1);
    expect([...asked[0]!.keys()].sort()).toEqual(['SH007', 'SH008']);
    for (const r of asked[0]!.values()) expect(r).toEqual(PRESENTER_ROOM);
    expect([...kept.n.rooms!].sort()).toEqual(['SH007', 'SH008']);
    for (const [id, r] of kept.n.modes!.params) expect(r, id).toMatchObject({ how: 'staging', notes: [] });
    // The same beats, at the same times.
    expect(beats(kept.n)).toEqual(beats(alone.n));
    const xs = ['SH005', 'SH007', 'SH008'].map((id) => priest(kept.n, id).x);
    expect(new Set(xs).size).toBe(1);
    expect(xs[0]! - halfWidth({ height: 0.58 })).toBeGreaterThanOrEqual(PRESENTER_ROOM.x1 - 1e-9);
    expect(continuityFlags(kept.n.assembled.spec.scenes)).toEqual([]);
    // His corner is as clear as before, and the check as good.
    expect(kept.n.report.overlaps).toBe(0);
    expect(kept.n.check.ok).toBe(true);
    expect(kept.n.notes).toContain(`the narrator's room for his presenter beat in ${kept.n.rooms!.join(', ')} kept clear through the shots of its place before it (KI-760)`);
  });

  it("the render's rows and stills are the scenes built again: the shot before the beats says why its people stand where they do", () => {
    expect(kept.built.reports.find((r) => r.id === 'SH005')!.notes).toEqual(["4 actor(s) moved right of the narrator's corner and the room for his presenter beat"]);
    // Nothing in the beats' own shots was moved for them.
    for (const id of ['SH007', 'SH008']) expect(kept.built.reports.find((r) => r.id === id)!.notes.join('; ')).not.toContain('presenter beat');
    // The caller's arrays, holding the rows and stills built again.
    kept.built.reports.forEach((r, i) => expect(r).toBe(rebuilt[0]!.reports[i]));
    kept.built.stills.forEach((x, i) => expect(x).toBe(rebuilt[0]!.stills[i]));
    expect(alone.built.reports.find((r) => r.id === 'SH005')!.notes).toEqual([]);
  });

  it("scenes built again that lose his corner in a shot he is on screen in are not taken: he is planned over the scenes as they were", () => {
    let calls = 0;
    const lost = run(PROFILE, (rooms) => {
      calls++;
      const b = buildScenes({ ...args, rooms });
      return { ...b, corners: new Map([...b.corners!].map(([id, c]) => [id, { ...c, cleared: false }])) };
    });
    expect(calls).toBe(1);
    expect(lost.n.rooms).toBeUndefined();
    expect(lost.n.final).toEqual(alone.n.final);
    expect(lost.built.reports).toEqual(alone.built.reports);
  });

  it('a narrator without modes has no presenter beats: the scenes are never built again', () => {
    let calls = 0;
    const plain = run(PLAIN, () => {
      calls++;
      return buildScenes(args);
    });
    expect(calls).toBe(0);
    expect(plain.n.rooms).toBeUndefined();
  });
});

describe('a shot left empty is his to present (KI-799)', () => {
  /** narrate over a story, with the render's rows. */
  function withRows(story: readonly SpecScene[], profile: ChannelNarrator = PROFILE) {
    const cornerZone = narratorZone(profile, W / H).reserved;
    const corners = new Map<string, ClearedCorner>();
    for (const s of story) if (s.template === 'stage') corners.set(s.id, clearNarratorZone(s.params as RenderStageParams, s.endMs - s.startMs, cornerZone, { fps: FPS }));
    const reports = story.map((s) => ({ id: s.id, notes: [] as string[] }));
    const n = narrate({ final: story, stills: story.map((s) => ({ id: s.id, longestStillMs: 0, ok: true, fixed: false })), reports, corners, assemble, shots, narrator: profile, files: presenterMascotFilesIn('mascot'), words, envelope: null, maxHold: 60_000, motion: 'cartoon', captionLook: SAY_WHAT_CAPTION_LOOK });
    return { n, reports };
  }
  const bare = (...ids: string[]) => scenes.map((s) => (ids.includes(s.id) ? { ...s, params: stage([]) } : s));
  const sceneOf = (n: ReturnType<typeof narrated>, id: string) => n.assembled.spec.scenes.find((s) => s.id === id)!;
  const beatsOf = (n: ReturnType<typeof narrated>) => n.assembled.spec.narrator!.modes!.moments.filter((m) => m.kind === 'presenter');

  it('a story with none: the report counts 0, and nothing else changes', () => {
    const { n, reports } = withRows(scenes);
    expect(n.report.emptyShots).toEqual({ shots: 0, presented: 0 });
    expect(n.check.detail).not.toContain('left empty');
    expect(n.modes!.presented).toEqual([]);
    expect(reports.flatMap((r) => r.notes).join(' ')).not.toContain('KI-799');
    expect(JSON.stringify(n.assembled.spec.narrator!.modes)).toBe(JSON.stringify(narrated(PROFILE).assembled.spec.narrator!.modes));
  });

  it('he steps in large from its cut to the next: a spring where he is on screen before or after it, a slide in or out where his window starts or ends there', () => {
    const { n, reports } = withRows(bare('SH004'));
    const sc = sceneOf(n, 'SH004');
    const m = beatsOf(n).find((x) => x.fromMs === sc.startMs)!;
    // SH004 follows the timeline card he is away for, and SH005 follows it with him in his corner.
    expect(m).toMatchObject({ toMs: sc.endMs, kind: 'presenter', enter: 'slide-in', exit: 'spring' });
    // SH002 follows SH001 with him in his corner, and the card follows it.
    const second = withRows(bare('SH002')).n;
    const s2 = sceneOf(second, 'SH002');
    expect(beatsOf(second).find((x) => x.fromMs === s2.startMs)).toMatchObject({ toMs: s2.endMs, enter: 'spring', exit: 'slide-out' });
    expect(narratorModeIssues(second.assembled.spec.narrator!.modes!, second.assembled.spec.narrator!.windows)).toEqual([]);
    // His held-out hand never in the captions' band, coming, standing or going.
    expect(second.report.modes).toMatchObject({ band: 0, label: 0, short: 0 });
    expect(second.report.overlaps).toBe(0);
    expect(second.check.ok).toBe(true);
    expect(m.height).toBeLessThanOrEqual(MODES.presenter.height);
    expect(n.report.emptyShots).toEqual({ shots: 1, presented: 1 });
    expect(n.modes!.presented).toEqual(['SH004']);
    expect(n.check.ok).toBe(true);
    expect(n.check.detail).toContain('1 shot(s) left empty (nobody and nothing of the story in the picture), 1 presented by him');
    expect(reports.find((r) => r.id === 'SH004')!.notes).toContain('left with nobody and nothing of the story in the picture: the narrator steps in large to present it (KI-799)');
    // Every rule of the contract holds, and he meets nothing.
    expect(narratorModeIssues(n.assembled.spec.narrator!.modes!, n.assembled.spec.narrator!.windows)).toEqual([]);
    expect(n.report.modes).toMatchObject({ band: 0, label: 0, short: 0 });
    expect(n.report.overlaps).toBe(0);
    // His pose over it is the presenting one: a hand held out to the place he shows.
    expect(n.plan.track.findLast((b) => b.fromMs <= m.fromMs + 1)!.pose).toBe('presenting');
  });

  it("is not one of the profile's presenter beats: their count, share and longest beat are for those he chooses, and every other moment keeps its gap from it", () => {
    const { n } = withRows(bare('SH004'));
    const sc = sceneOf(n, 'SH004');
    const all = beatsOf(n);
    const chosen = all.filter((x) => x.fromMs !== sc.startMs);
    expect(all.length).toBe(chosen.length + 1);
    expect(chosen.length).toBeLessThanOrEqual(MODES.presenter.perStory.max);
    for (const m of chosen) expect(m.toMs - m.fromMs).toBeLessThanOrEqual(MODES.presenter.ms.max);
    // The shot is longer than the longest beat he would choose: he presents all of it all the same.
    expect(sc.endMs - sc.startMs).toBeGreaterThan(MODES.presenter.ms.max);
    const out = n.assembled.spec.narrator!.modes!.moments.filter((m) => m.kind !== 'corner');
    out.forEach((m, i) => i && expect(m.fromMs - out[i - 1]!.toMs).toBeGreaterThanOrEqual(MODES.minCornerMs));
    // The tally counts what is on screen: every presenter moment.
    expect(n.report.modes!.presenter).toBe(all.length);
  });

  it('empty shots one after another are one beat; one he is away in is counted and not presented', () => {
    const two = withRows(bare('SH004', 'SH005')).n;
    const [a, b] = [sceneOf(two, 'SH004'), sceneOf(two, 'SH005')];
    expect(beatsOf(two).find((x) => x.fromMs === a.startMs)).toMatchObject({ toMs: b.endMs });
    expect(two.report.emptyShots).toEqual({ shots: 2, presented: 2 });
    expect(two.check.ok).toBe(true);
    // He holds the pose: no action of his in place while he presents.
    expect(beatsOf(two).find((x) => x.fromMs === a.startMs)!.actions).toBeUndefined();
    // SH003 is a timeline card (he is away for it): nothing to present there, it is not a stage scene. A stage scene
    // he steps aside for (his corner cannot be cleared, here by the look judge's word) is counted, not presented.
    const cornerZone = narratorZone(PROFILE, W / H).reserved;
    const story = bare('SH004');
    const corners = new Map<string, ClearedCorner>();
    for (const s of story) if (s.template === 'stage') corners.set(s.id, clearNarratorZone(s.params as RenderStageParams, s.endMs - s.startMs, cornerZone, { fps: FPS }));
    const reports = story.map((s) => ({ id: s.id, notes: [] as string[] }));
    const away = narrate({ final: story, stills: story.map((s) => ({ id: s.id, longestStillMs: 0, ok: true, fixed: false })), reports, corners, assemble, shots, narrator: PROFILE, files: presenterMascotFilesIn('mascot'), words, envelope: null, maxHold: 60_000, motion: 'cartoon', captionLook: SAY_WHAT_CAPTION_LOOK, look: new Set(['SH004']) });
    expect(away.report.emptyShots).toEqual({ shots: 1, presented: 0 });
    expect(away.notes.join(' ')).toContain('SH004 left empty (nobody and nothing of the story in the picture) while the narrator is away: nobody presents it (KI-799)');
    expect(reports.find((r) => r.id === 'SH004')!.notes).toContain('left with nobody and nothing of the story in the picture, and the narrator does not present it (KI-799)');
    expect(away.check.detail).toContain('1 shot(s) left empty (nobody and nothing of the story in the picture), 0 presented by him');
  });

  it('a narrator without modes presents none: the shots are counted', () => {
    const { n, reports } = withRows(bare('SH004'), PLAIN);
    expect(n.report.emptyShots).toEqual({ shots: 1, presented: 0 });
    expect(n.assembled.spec.narrator!.modes).toBeUndefined();
    expect(n.check.detail).toContain('1 shot(s) left empty (nobody and nothing of the story in the picture), 0 presented by him');
    expect(reports.find((r) => r.id === 'SH004')!.notes.join(' ')).toContain('the narrator does not present it (KI-799)');
  });
});
