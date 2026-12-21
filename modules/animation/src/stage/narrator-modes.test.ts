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
  type StageProp,
} from '@docengine/core';
import { captionBandOf, DEFAULT_CAPTION_BAND, narratorBox, STAGE_MOTION } from '@docengine/render';
import { describe, expect, it } from 'vitest';
import { halfWidth } from './rules.ts';
import { buildScenes, joinCut } from './build.ts';
import { CAMERA_PACE, breaths } from './camera-pace.ts';
import { continuityFlags } from './continuity.ts';
import { flightsWholeAt } from './flight.ts';
import { cutOffAt, heldShortAt, holdsEveryoneAt } from './motion.ts';
import type { PlannedScene } from './plan.ts';
import {
  ACTION_CUT_GAP_MS,
  HANDOVER_WORDS,
  HEDGE_WORDS,
  PRESENTER_CAMERA,
  PRESENTER_ROOM,
  clearNarratorZone,
  cornerFrames,
  modeOverlaps,
  modeSentences,
  movesAtCut,
  narrate,
  narratorOverlaps,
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
import { BARE_MAP_NOTE } from './off-map.ts';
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

  it('never eases a flight its shot stages out of the frame; what hangs on from the shot before is no bar (KI-802)', () => {
    // A helicopter hanging near the right edge of the sky: the ease toward the set's left would cut it off.
    const hover = (id: string): StageProp => ({ id, sprite: 'cast/props/helicopter.png', height: 0.5, keys: [{ atMs: 0, x: 0.93, y: 0.156, scale: 0.48 }], arc: 0, zIndex: 9, placement: 'flies', landing: 'none', flight: { bob: 0.03 } });
    const under = (prop: StageProp) => RenderStageParams.parse({ ...stage([actor('a', 0.44), actor('b', 0.7)]), props: [prop] });
    const eased = presenterRoom(stage([actor('a', 0.44), actor('b', 0.7)]), 8000, 2000, 6000, corner, { fps: FPS, room: 'camera' })!.params.camera.keys;
    expect(flightsWholeAt(under(hover('p1')), 4000)).toBe(true);
    expect(flightsWholeAt({ ...under(hover('p1')), camera: { keys: eased } }, 4000)).toBe(false);
    // The shot's own flight: no ease keeps it whole, so the beat has no room (he keeps his corner).
    expect(presenterRoom(under(hover('p1')), 8000, 2000, 6000, corner, { fps: FPS, room: 'camera' })).toBeNull();
    // Carried on from the shot before, it is framed as this shot frames its own staging: the beat has its room.
    const carried = presenterRoom(under(hover('kept1')), 8000, 2000, 6000, corner, { fps: FPS, room: 'camera' })!;
    expect(carried.how).toBe('camera');
    expect(carried.params.camera.keys).toEqual(eased);
    // Further in from the edge the ease shows it whole, and the beat has its room.
    const inside = under({ ...hover('p1'), keys: [{ atMs: 0, x: 0.8, y: 0.156, scale: 0.48 }] });
    const roomy = presenterRoom(inside, 8000, 2000, 6000, corner, { fps: FPS, room: 'camera' })!;
    expect(roomy.params.camera.keys).toEqual(eased);
    for (let ms = 0; ms < 8000; ms += 250) expect(flightsWholeAt(roomy.params, ms), `${ms} ms`).toBe(true);
  });

  it('his corner is not clear of an aircraft standing in it, or landed in it; one passing through is no bar (KI-802)', () => {
    const flyer = (keys: StageProp['keys']): StageProp => ({ id: 'p1', sprite: 'cast/props/helicopter.png', height: 0.5, keys, arc: 0, zIndex: 9, placement: 'flies', landing: 'none', flight: { bob: 0.03, groundY: 0.7 } });
    const frames = (prop: StageProp) => cornerFrames(RenderStageParams.parse({ ...stage([]), props: [prop] }), 4000, corner, FPS, 'clear');
    // Standing on the ground in his corner through the shot: every frame.
    expect(frames(flyer([{ atMs: 0, x: 0.12, y: 0.7 }]))).toHaveLength(120);
    // Coming down into it: from the frame it lands.
    expect(frames(flyer([{ atMs: 0, x: 0.6, y: 0.156, scale: 0.48 }, { atMs: 2000, x: 0.12, y: 0.7 }]))[0]).toBe(60);
    // On its way through, low: never at rest there.
    expect(frames(flyer([{ atMs: 0, x: -0.2, y: 0.7 }, { atMs: 4000, x: 1.2, y: 0.7 }]))).toEqual([]);
    // Hanging in the sky over it: above what he keeps clear.
    expect(frames({ ...flyer([{ atMs: 0, x: 0.12, y: 0.156, scale: 0.48 }]), flight: { bob: 0.03 } })).toEqual([]);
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

  it('never cuts off anyone the shot holds: the camera looks down or up to keep them whole, and where no zoom that clears his room holds them all there is no room here (KI-801)', () => {
    const cam = { fps: FPS, room: 'camera' } as const;
    const room = (p: RenderStageParams) => presenterRoom(p, 8000, 2000, 6000, corner, cam);
    const heldThroughout = (p: RenderStageParams) => Array.from({ length: 240 }, (_, f) => holdsEveryoneAt(p, (f * 1000) / FPS)).every(Boolean);
    const cutBy = (p: RenderStageParams) => Math.max(0, ...p.actors.flatMap((a) => Array.from({ length: 240 }, (_, f) => cutOffAt(p, a, (f * 1000) / FPS)?.by ?? 0)));
    // Two people standing at the picture's foot, the nearer one a little inside his room: the zoom that clears it
    // (1.14), at the shot's own height, shows the set down to 0.939 and cut their feet off (1.3% of the frame).
    const low = room(stage([actor('a', 0.41), actor('b', 0.7)]))!;
    expect(low.how).toBe('camera');
    const eased = low.params.camera.keys.find((k) => k.atMs === 2000)!;
    expect([eased.zoom, eased.x]).toEqual([1.14, -0.061]);
    expect(eased.y).toBeCloseTo(0.031, 3);
    expect(low.notes).toEqual(["the camera eases to zoom 1.14 for the narrator's presenter beat (no staging fits right of him), looking down so that no one on stage is cut off (KI-801)"]);
    expect(heldThroughout(low.params)).toBe(true);
    expect(cutBy(low.params)).toBe(0);
    // It comes back to the shot's own framing after the beat, as ever.
    expect(low.params.camera.keys.map((k) => [k.atMs, k.zoom, k.y])).toEqual([[0, 1, 0], [1500, 1, 0], [2000, 1.14, eased.y], [6000, 1.14, eased.y], [6500, 1, 0]]);
    // Standing higher up the picture they are whole at the shot's own height: it is kept, and nothing is said.
    const high = room(stage([actor('a', 0.41, { y: 0.88 }), actor('b', 0.7, { y: 0.88 })]))!;
    expect(high.params.camera.keys.find((k) => k.atMs === 2000)).toMatchObject({ zoom: 1.14, x: -0.061, y: 0 });
    expect(high.notes).toEqual(["the camera eases to zoom 1.14 for the narrator's presenter beat (no staging fits right of him)"]);
    expect(heldThroughout(high.params)).toBe(true);
    // A third person on the right: the zoom that clears his room ends short of them (it showed the set to 0.877, and
    // they stand to 0.93: cut off by 5.9% of the frame). Looking left is the only way to make his room, so no room here.
    expect(room(stage([actor('a', 0.41), actor('b', 0.62), actor('c', 0.84)]))).toBeNull();
    // Whoever is on stage while the camera is eased in counts, and no one else: someone who walks on after it is back
    // out keeps no beat away; someone who walks on during it does.
    const after = room(stage([actor('a', 0.41), actor('b', 0.7), actor('late', 0.86, { enter: { atMs: 7000, from: 'right' } })]))!;
    expect(after.params.camera.keys.find((k) => k.atMs === 2000)).toMatchObject({ zoom: 1.14 });
    expect(room(stage([actor('a', 0.41), actor('b', 0.7), actor('late', 0.86, { enter: { atMs: 3000, from: 'right' } })]))).toBeNull();
    // Each person on their own: someone the shot's own camera already leaves out of the picture (a shot in close on
    // the others) keeps no beat away, and excuses the camera nothing for the people the shot does hold.
    const inClose = [{ atMs: 0, zoom: 1.1, x: -0.045, y: 0.015, ease: 'snap' as const }];
    const others = (bx: number) => stage([actor('a', 0.41), actor('b', bx), actor('c', 0.97)], inClose);
    expect(holdsEveryoneAt(others(0.6), 3000)).toBe(false);
    const closeIn = room(others(0.6))!;
    expect(closeIn.params.camera.keys.find((k) => k.atMs === 2000)).toMatchObject({ zoom: 1.14, x: -0.061 });
    for (const who of [0, 1]) expect(heldThroughout({ ...closeIn.params, actors: [closeIn.params.actors[who]!] })).toBe(true);
    expect(room(others(0.78))).toBeNull();
    // Someone the shot's own camera holds a hair short of its margin (0.3% of the set) is not left out by it: no
    // further out of the picture than the shot leaves them (KI-820; before, anyone not wholly held was let go).
    const hair = stage([actor('a', 0.41), actor('b', 0.6), actor('c', 0.793)], inClose);
    expect(heldShortAt(hair, 3000)).toBeGreaterThan(0);
    expect(heldShortAt(hair, 3000)).toBeLessThan(0.005);
    expect(room(hair)).toBeNull();
  });

  it('never moves faster than a snap beside a cut: a beat that starts within a snap of the shot’s start opens the shot on its framing, and one that ends within a snap of its end holds it to the end (KI-800)', () => {
    const { snapMs } = STAGE_MOTION;
    const people = stage([actor('a', 0.44), actor('b', 0.7)]);
    // Render 4's newsroom: a beat from 300 ms in to two frames before the cut. The camera eased in over those 300 ms and
    // back over the two frames: a jump each time.
    const r = presenterRoom(people, 8000, 300, 7940, corner, { fps: FPS, room: 'camera' })!;
    expect(r.how).toBe('camera');
    const [first, last] = r.params.camera.keys;
    expect(r.params.camera.keys.map((k) => k.atMs)).toEqual([0, 7940]);
    expect(first!.zoom).toBeGreaterThan(1);
    expect([last!.zoom, last!.x, last!.y]).toEqual([first!.zoom, first!.x, first!.y]);
    expect(r.notes[0]).toMatch(/^the camera eases to zoom 1\.\d\d for the narrator's presenter beat \(no staging fits right of him\); the shot opens on it and it is held to the shot's end: a move faster than a snap beside a cut reads as a jump \(KI-800\)$/);
    // His corner is clear from the shot's first frame to its last, his room through the beat.
    expect(cornerFrames(r.params, 8000, corner, FPS, 'overlap')).toEqual([]);
    expect(cornerFrames(r.params, 8000, PRESENTER_ROOM, FPS, 'overlap').filter((f) => f >= 9 && f < 238)).toEqual([]);
    // A snap or more from each cut, the camera moves as it did: in from the shot's own framing and back to it.
    const calm = presenterRoom(people, 8000, snapMs, 8000 - snapMs, corner, { fps: FPS, room: 'camera' })!;
    expect(calm.params.camera.keys.map((k) => [k.atMs, k.zoom])).toEqual([[0, 1], [snapMs, first!.zoom], [8000 - snapMs, first!.zoom], [8000, 1]]);
    expect(calm.notes[0]).not.toContain('KI-800');
    // A beat over the whole shot says nothing of it either: there is no move at all.
    expect(presenterRoom(people, 8000, 0, 8000, corner, { fps: FPS, room: 'camera' })!.notes[0]).not.toContain('KI-800');
  });

  it('never eases in for a short beat only to ease straight back out: the framing is held to the shot\u2019s end (KI-853)', () => {
    // A face left of where the beat's room needs it: the camera eases in a seen 10%.
    const people = stage([actor('a', 0.42), actor('b', 0.7)]);
    // A two-second beat in the middle of an eight-second shot: eased in over half a second and straight back out two
    // seconds later, the picture would breathe (SYS-9: "the camera breathes", "zoom pumps").
    const short = presenterRoom(people, 8000, 2000, 4000, corner, { fps: FPS, room: 'camera' })!;
    expect(short.how).toBe('camera');
    const keys = short.params.camera.keys;
    expect(keys.map((k) => k.atMs)).toEqual([0, 2000 - PRESENTER_CAMERA.easeMs, 2000, 4000]);
    expect(keys[3]!.zoom).toBe(keys[2]!.zoom);
    expect(keys[2]!.zoom - 1).toBeGreaterThanOrEqual(CAMERA_PACE.minZoom);
    expect(breaths(keys)).toEqual([]);
    expect(short.notes[0]).toMatch(/; it is held to the shot's end: easing back out within 3000 ms of easing in reads as the picture breathing \(KI-853\)$/);
    // His corner stays clear to the shot's end, his room through the beat.
    expect(cornerFrames(short.params, 8000, corner, FPS, 'overlap')).toEqual([]);
    expect(cornerFrames(short.params, 8000, PRESENTER_ROOM, FPS, 'overlap').filter((f) => f >= 60 && f < 120)).toEqual([]);
    // A beat that holds the framing longer than that eases back out as before.
    const long = presenterRoom(people, 8000, 2000, 2000 + CAMERA_PACE.holdMs, corner, { fps: FPS, room: 'camera' })!;
    expect(long.params.camera.keys.map((k) => k.atMs)).toEqual([0, 1500, 2000, 5000, 5500]);
    expect(long.notes[0]).not.toContain('KI-853');
  });

  it('made in a shot the plan has already changed, a room keeps what was made there: an earlier room of the shot, and a camera joined at its cut (KI-800)', () => {
    const LONG = 12_000;
    const people = stage([actor('a', 0.44), actor('b', 0.7)]);
    const inRoom = (p: RenderStageParams, fromMs: number, toMs: number) => cornerFrames(p, LONG, PRESENTER_ROOM, FPS, 'overlap').filter((f) => f >= (fromMs * FPS) / 1000 && f < (toMs * FPS) / 1000);
    const cam = { fps: FPS, room: 'camera' } as const;
    // Two beats in one shot: the second room is made in the shot as the first left it, and both stay clear.
    const first = presenterRoom(people, LONG, 1000, 4000, corner, cam)!;
    const both = presenterRoom(first.params, LONG, 7000, 10_000, corner, cam)!;
    expect([first.how, both.how]).toEqual(['camera', 'camera']);
    expect([inRoom(both.params, 1000, 4000), inRoom(both.params, 7000, 10_000)]).toEqual([[], []]);
    // Made in the shot as it was staged, the second would have undone the first.
    const alone = presenterRoom(people, LONG, 7000, 10_000, corner, cam)!;
    expect(inRoom(alone.params, 1000, 4000).length).toBeGreaterThan(0);
    // A shot whose camera was joined to the room of the shot before it (it opens on that framing and moves on to its
    // own): a beat later in the shot leaves the opening as joined.
    const opening = [{ atMs: 0, zoom: 1.12, x: -0.053, y: 0, ease: 'smooth' as const }, { atMs: 800, zoom: 1, x: 0, y: 0, ease: 'smooth' as const }];
    const later = presenterRoom(stage([actor('a', 0.44), actor('b', 0.7)], opening), LONG, 7000, 10_000, corner, cam)!;
    expect(later.params.camera.keys.slice(0, 2)).toEqual(opening);
    expect(inRoom(later.params, 7000, 10_000)).toEqual([]);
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
    // A move of his at a cut (KI-852); a report written before the count reads as none.
    expect(check({}).detail).toContain('0 moment(s) off their rules, 0 move(s) at a cut');
    expect(check({ atCut: 1 })).toMatchObject({ ok: false, detail: expect.stringContaining('1 move(s) at a cut') });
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
    // The priest, new to the place, pops up where they stand at the shot's first frame: walking on would cross the
    // narrator's corner, and being there from a straight cut would have them appear at it (KI-827); these scenes are
    // narrated without the builder's steps aside (no `asides`), so not as played with him on either (CornerAside.stay).
    // The physician, new to the place too, has no way on clear of the people there, him stepped aside or not: they are
    // there from the first frame, the cut into the beat's shot dipping through black, and, not in the beat after, stay
    // to its end, the cut into that one dipping so (KI-884), each a move in time, across which the priest's move is not
    // checked.
    expect(alone.n.assembled.spec.scenes.filter((s) => s.transitionIn === 'dip').map((s) => s.id)).toEqual(['SH007', 'SH008']);
    expect(continuityFlags(alone.n.assembled.spec.scenes).map((f) => [f.kind, f.from, f.scene, f.who])).toEqual([['POP', 'SH005', 'SH005', 'priest']]);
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
    // No jump, and no one popping up or shrinking away: the priest, with no way on clear of his corner, is there from
    // the first frame of the shot before the beats, him on screen for it, the cut into it dipping through black
    // (CornerAside.stay, KI-884); the physician as above.
    expect(kept.n.assembled.spec.scenes.filter((s) => s.transitionIn === 'dip').map((s) => s.id)).toEqual(['SH005', 'SH007', 'SH008']);
    expect(continuityFlags(kept.n.assembled.spec.scenes).map((f) => [f.kind, f.who])).toEqual([]);
    // His corner is as clear as before, and the check as good.
    expect(kept.n.report.overlaps).toBe(0);
    expect(kept.n.check.ok).toBe(true);
    expect(kept.n.notes).toContain(`the narrator's room for his presenter beat in ${kept.n.rooms!.join(', ')} kept clear through the shots of its place before it (KI-760)`);
  });

  it("the render's rows and stills are the scenes built again: the shot before the beats says why its people stand where they do", () => {
    expect(kept.built.reports.find((r) => r.id === 'SH005')!.notes).toEqual([
      "4 actor(s) moved right of the narrator's corner and the room for his presenter beat",
      '1 person(s) new to the place with no other way on there from the first frame, the cut into the shot dipping through black, a move in time, rather than pop up from nothing where they stand (KI-884)',
    ]);
    // Nothing in the beats' own shots was moved for them.
    for (const id of ['SH007', 'SH008']) expect(kept.built.reports.find((r) => r.id === id)!.notes.join('; ')).not.toContain('presenter beat');
    // The caller's arrays, holding the rows and stills built again.
    kept.built.reports.forEach((r, i) => expect(r).toBe(rebuilt[0]!.reports[i]));
    kept.built.stills.forEach((x, i) => expect(x).toBe(rebuilt[0]!.stills[i]));
    expect(alone.built.reports.find((r) => r.id === 'SH005')!.notes).toEqual(["1 person(s) still pop up from nothing where they stand: no way on clear of the narrator's corner (KI-827)"]);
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
    // he steps aside for (here its corner marked as one that cannot be cleared) is counted, not presented.
    const cornerZone = narratorZone(PROFILE, W / H).reserved;
    const story = bare('SH004');
    const corners = new Map<string, ClearedCorner>();
    for (const s of story) if (s.template === 'stage') corners.set(s.id, clearNarratorZone(s.params as RenderStageParams, s.endMs - s.startMs, cornerZone, { fps: FPS }));
    const narrateWith = (cs: ReadonlyMap<string, ClearedCorner>, look: ReadonlySet<string>, reports: { id: string; notes: string[] }[]) =>
      narrate({ final: story, stills: story.map((s) => ({ id: s.id, longestStillMs: 0, ok: true, fixed: false })), reports, corners: cs, assemble, shots, narrator: PROFILE, files: presenterMascotFilesIn('mascot'), words, envelope: null, maxHold: 60_000, motion: 'cartoon', captionLook: SAY_WHAT_CAPTION_LOOK, look });
    // The look judge's word alone does not take him from a shot left empty (KI-889): he presents it.
    expect(narrateWith(corners, new Set(['SH004']), story.map((s) => ({ id: s.id, notes: [] }))).report.emptyShots).toEqual({ shots: 1, presented: 1 });
    const blocked = new Map([...corners].map(([id, c]) => [id, id === 'SH004' ? { ...c, cleared: false } : c] as const));
    const reports = story.map((s) => ({ id: s.id, notes: [] as string[] }));
    const away = narrateWith(blocked, new Set(), reports);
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

describe('a map with nobody on it is his to present (KI-891)', () => {
  // Story 1's ninth render: SH083's countryside map with only its pin at Arninge, the jogger left off it (MAP-2). The pin
  // is something of the story, so the shot is not left empty (KI-799), and he stayed small in his corner over it.
  const pin: StageProp = { id: 'p1', sprite: 'cast/props/map-pin-at-arninge.png', height: 0.11, keys: [{ atMs: 0, x: 0.63, y: 0.5, rotation: 0 }], arc: 0, landing: 'none', zIndex: 9, placement: 'rests' };
  const pinned = (...ids: string[]) => scenes.map((s) => (ids.includes(s.id) ? { ...s, params: RenderStageParams.parse({ ...stage([]), props: [pin] }) } : s));
  function withMaps(story: readonly SpecScene[], maps: ReadonlySet<string> | undefined, profile: ChannelNarrator = PROFILE) {
    const cornerZone = narratorZone(profile, W / H).reserved;
    const corners = new Map<string, ClearedCorner>();
    for (const s of story) if (s.template === 'stage') corners.set(s.id, clearNarratorZone(s.params as RenderStageParams, s.endMs - s.startMs, cornerZone, { fps: FPS }));
    const reports = story.map((s) => ({ id: s.id, notes: [] as string[] }));
    const n = narrate({ final: story, stills: story.map((s) => ({ id: s.id, longestStillMs: 0, ok: true, fixed: false })), reports, corners, assemble, shots, narrator: profile, files: presenterMascotFilesIn('mascot'), words, envelope: null, maxHold: 60_000, motion: 'cartoon', captionLook: SAY_WHAT_CAPTION_LOOK, ...(maps ? { maps } : {}) });
    return { n, reports };
  }
  const beatOver = (n: ReturnType<typeof narrated>, id: string) => {
    const sc = n.assembled.spec.scenes.find((s) => s.id === id)!;
    return n.assembled.spec.narrator!.modes!.moments.find((m) => m.kind === 'presenter' && m.fromMs === sc.startMs && m.toMs === sc.endMs);
  };

  it('a map shot with only its pin: he steps in large to present it, and its row says so', () => {
    const { n, reports } = withMaps(pinned('SH004'), new Set(['SH004']));
    expect(beatOver(n, 'SH004')).toBeDefined();
    expect(n.modes!.presented).toContain('SH004');
    expect(reports.find((r) => r.id === 'SH004')!.notes).toContain(BARE_MAP_NOTE.presented);
    // Not one left empty: the report counts what has nothing of the story in it, and the pin is.
    expect(n.report.emptyShots).toEqual({ shots: 0, presented: 0 });
    expect(narratorModeIssues(n.assembled.spec.narrator!.modes!, n.assembled.spec.narrator!.windows)).toEqual([]);
    expect(n.report.modes).toMatchObject({ band: 0, label: 0, short: 0 });
    expect(n.check.ok).toBe(true);
  });

  it('the same shot not shown on a map: no beat of its own, as before', () => {
    const { n, reports } = withMaps(pinned('SH004'), undefined);
    expect(beatOver(n, 'SH004')).toBeUndefined();
    expect(n.modes!.presented).not.toContain('SH004');
    expect(reports.flatMap((r) => r.notes).join(' ')).not.toContain('KI-891');
  });

  it('a map with someone still on it is not his: the people on it act it', () => {
    const { n } = withMaps(scenes, new Set(['SH004']));
    expect(n.modes!.presented).toEqual([]);
  });

  it('a narrator without modes presents none: its row says nobody presents it', () => {
    const { n, reports } = withMaps(pinned('SH004'), new Set(['SH004']), PLAIN);
    expect(n.assembled.spec.narrator!.modes).toBeUndefined();
    expect(reports.find((r) => r.id === 'SH004')!.notes).toContain(BARE_MAP_NOTE.not);
  });
});

describe("the cuts beside a presenter beat's camera room are joined (KI-800)", () => {
  // The camera variant of the room (a profile that asks for it; Say What?'s falls back on it where no staging fits),
  // and the last shot cut in two of one place, 350 ms before the story's last line: his beat for that line, due 150 ms
  // into the second, starts on the cut (KI-852: his moves keep clear of a cut but for starting or ending on it), so the
  // shot opens on the beat's framing, a little closer than the first one ends on.
  const CAMERA = { ...PROFILE, modes: { ...MODES, presenter: { ...MODES.presenter, room: 'camera' } } } as unknown as ChannelNarrator;
  const lastLine = sentencesOf(timelineCaptionWords(words, TITLE_MS, 1e9)).at(-1)!;
  const cut = lastLine.startMs - 350 - TITLE_MS;
  const story = scenes.flatMap((x) => (x.id === 'SH008' ? [{ ...x, endMs: cut }, { ...x, id: 'SH008b', startMs: cut }] : [x]));
  const run = (join: boolean) => {
    const cornerZone = narratorZone(CAMERA, W / H).reserved;
    const corners = new Map<string, ClearedCorner>();
    for (const s of story) if (s.template === 'stage') corners.set(s.id, clearNarratorZone(s.params as RenderStageParams, s.endMs - s.startMs, cornerZone, { fps: FPS }));
    const reports = story.map((s) => ({ id: s.id, notes: [] as string[] }));
    const n = narrate({ final: story, stills: story.map((s) => ({ id: s.id, longestStillMs: 0, ok: true, fixed: false })), reports, corners, assemble, shots, narrator: CAMERA, files: presenterMascotFilesIn('mascot'), words, envelope: null, maxHold: 60_000, motion: 'cartoon', captionLook: SAY_WHAT_CAPTION_LOOK, ...(join ? { join: joinCut } : {}) });
    return { n, reports };
  };
  const reframes = (n: Narrated) => continuityFlags(n.assembled.spec.scenes.map((s) => ({ id: s.id, template: s.template, startMs: s.startMs, endMs: s.endMs, params: s.params, transitionIn: s.transitionIn }))).filter((f) => f.kind === 'REFRAME').map((f) => f.detail);
  const cameraOf = (n: Narrated, id: string) => (n.assembled.spec.scenes.find((s) => s.id === id)!.params as RenderStageParams).camera.keys;
  const left = run(false);
  const joined = run(true);
  const note = "ends on the next shot's framing of this place: the camera moves there over its last 800 ms (KI-760): the camera eased for the narrator's presenter beat in SH008b had left a small change of framing at this cut (KI-800)";

  it('without the join, the cut into the beat’s shot changes the framing a little: a jump the continuity check names', () => {
    expect(left.n.modes!.params.get('SH008b')).toMatchObject({ how: 'camera' });
    const beat = left.n.assembled.spec.narrator!.modes!.moments.find((m) => m.kind === 'presenter' && m.fromMs >= cut)!;
    expect(beat.fromMs).toBe(cut + left.n.assembled.offsetMs);
    expect(left.reports.find((r) => r.id === 'SH008b')!.notes.join(' ')).toContain("the camera eases to zoom 1.02 for the narrator's presenter beat");
    expect(cameraOf(left.n, 'SH008b')[0]).toMatchObject({ atMs: 0, zoom: 1.02 });
    expect(cameraOf(left.n, 'SH008')).toEqual([{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'snap' }]);
    expect(reframes(left.n)).toEqual(['REFRAME SH008→SH008b: zoom 1.00→1.02, the picture moves 0.9% of the frame']);
  });

  it('with it, the shot before ends on the beat’s framing, moving there over its last moments, and says so; the beat’s shot keeps its camera', () => {
    expect(reframes(joined.n)).toEqual([]);
    const keys = cameraOf(joined.n, 'SH008');
    expect(keys.map((k) => [k.zoom, k.x, k.y])).toEqual([[1, 0, 0], [1, 0, 0], [1.02, -0.009, 0]]);
    expect(keys[2]!.atMs - keys[1]!.atMs).toBe(800);
    expect(cameraOf(joined.n, 'SH008b')).toEqual(cameraOf(left.n, 'SH008b'));
    expect(joined.n.modes!.params.get('SH008')).toMatchObject({ how: 'joined', notes: [], joins: [note] });
    expect(joined.reports.find((r) => r.id === 'SH008')!.notes).toContain(note);
    // A room's own count and notes are as they were: the shot beside it is no room.
    expect(joined.n.report.modes!.room).toEqual(left.n.report.modes!.room);
    expect(joined.n.modes!.params.get('SH008b')).toEqual(left.n.modes!.params.get('SH008b'));
  });

  it('his moments are planned as they were, every rule of the contract holds and he meets nothing', () => {
    expect(JSON.stringify(joined.n.assembled.spec.narrator!.modes)).toBe(JSON.stringify(left.n.assembled.spec.narrator!.modes));
    expect(narratorModeIssues(joined.n.assembled.spec.narrator!.modes!, joined.n.assembled.spec.narrator!.windows)).toEqual([]);
    expect(joined.n.report.modes).toMatchObject({ band: 0, label: 0, short: 0 });
    expect(joined.n.report.overlaps).toBe(0);
    expect(joined.n.check.ok).toBe(true);
  });
});

describe('no one walks on or off past him on their way (KI-814)', () => {
  // The stand-in story narrated over its scenes as given (the scene builder, which keeps his corner clear of such walks,
  // is not run): SH004's c1 walking off by his side. Then, built as the job builds it, SH007 (his presenter beat) with
  // someone up on a gallery walking off to the left across the room for it, clear of his corner.
  const corner = narratorZone(PROFILE, W / H).reserved;
  const walking = (o: Partial<StageActor>) => scenes.map((s) => (s.id !== 'SH004' ? s : { ...s, params: { ...(s.params as RenderStageParams), actors: (s.params as RenderStageParams).actors.map((a) => (a.id === 'c1' ? { ...a, ...o } : a)) } }));
  /** His corner's frames and his modes' as the stage draws each person, and as measured with them standing. */
  const drawn = (n: Narrated) => ({ corner: narratorOverlaps(n.assembled.spec.scenes, n.assembled.spec.narrator!.windows, corner, FPS, undefined, 'cartoon'), modes: modeOverlaps(n.assembled.spec.scenes, n.modes!.frames, W, H, FPS, n.modes!.track, undefined, 'cartoon') });
  const standing = (n: Narrated) => ({ corner: narratorOverlaps(n.assembled.spec.scenes, n.assembled.spec.narrator!.windows, corner, FPS), modes: modeOverlaps(n.assembled.spec.scenes, n.modes!.frames, W, H, FPS, n.modes!.track) });

  it('the report counts a walk by his corner while he is on screen, by the whole walker as the stage draws them', () => {
    const n = narrated(PROFILE, SAY_WHAT_CAPTION_LOOK, walking({ exit: { atMs: 4000, to: 'left' } }));
    expect(drawn(n).corner).toBeGreaterThan(0);
    expect(standing(n).corner).toBe(0);
    expect(n.report.overlaps).toBe(drawn(n).corner + drawn(n).modes);
    expect(n.check.ok).toBe(false);
    // Popping away where they stand instead: nothing.
    const pops = narrated(PROFILE, SAY_WHAT_CAPTION_LOOK, walking({ exit: { atMs: 4000, to: 'none' } }));
    expect([pops.report.overlaps, pops.check.ok]).toEqual([0, true]);
  });

  it('his moments out of the corner are planned clear of someone on their way: a peek over a walk is taken later', () => {
    const before = narrated(PROFILE);
    const sh4 = before.assembled.spec.scenes.find((s) => s.id === 'SH004')!;
    const peek = before.assembled.spec.narrator!.modes!.moments.find((m) => m.kind === 'peek' && m.fromMs >= sh4.startMs && m.fromMs < sh4.endMs)!;
    // c1 walks off by his side just after the peek would begin.
    const n = narrated(PROFILE, SAY_WHAT_CAPTION_LOOK, walking({ exit: { atMs: peek.fromMs - sh4.startMs + 900, to: 'left' } }));
    const peeks = n.assembled.spec.narrator!.modes!.moments.filter((m) => m.kind === 'peek');
    expect(peeks.map((m) => [m.fromMs, m.toMs])).not.toContainEqual([peek.fromMs, peek.toMs]);
    expect(peeks.some((m) => m.fromMs > peek.fromMs && m.fromMs < sh4.endMs + 6000)).toBe(true);
    expect(drawn(n).modes).toBe(0);
  });

  describe('a walk across the room for his presenter beat while he stands in it', () => {
    const story: SpecScene[] = scenes.map((s) => (s.id !== 'SH007' ? s : { ...s, params: stage([actor('physician', 0.6, { label: 'Physician', talk: [[2600, 4200]] }), actor('w2', 0.76, { flip: true }), actor('g1', 0.5, { y: 0.42, height: 0.25, exit: { atMs: 5000, to: 'left' } })]) }));
    const planned: PlannedScene[] = story.map((s) => ({ id: s.id, shotKey: s.shotKey, startMs: s.startMs, endMs: s.endMs, template: s.template, params: s.params, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [] }));
    const args: Parameters<typeof buildScenes>[0] = { planned, has: () => true, anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: 60_000, motion: 'cartoon', places: { rooms: new Map(), vehicles: new Map() }, narrator: { height: PROFILE.height, scale: PROFILE.scale, bleed: PROFILE.bleed, aspect: W / H } };
    type Rebuild = NonNullable<NarrateInput['rebuild']>;
    const run = (rebuild?: Rebuild) => {
      const built = buildScenes(args);
      const n = narrate({ final: built.final, stills: built.stills, reports: built.reports, corners: built.corners!, assemble, shots, narrator: PROFILE, files: presenterMascotFilesIn('mascot'), words, envelope: null, maxHold: 60_000, motion: 'cartoon', captionLook: SAY_WHAT_CAPTION_LOOK, ...(rebuild ? { rebuild } : {}) });
      return { built, n };
    };
    const asked: string[][] = [];
    const alone = run();
    const kept = run((rooms) => {
      asked.push([...rooms.keys()]);
      return buildScenes({ ...args, rooms });
    });
    const g1 = (n: Narrated) => (n.final.find((s) => s.id === 'SH007')!.params as RenderStageParams).actors.find((a) => a.id === 'g1')!;
    const sh7 = alone.n.assembled.spec.scenes.find((s) => s.id === 'SH007')!;
    const beat = (n: Narrated) => n.assembled.spec.narrator!.modes!.moments.filter((m) => m.kind === 'presenter' && m.fromMs < sh7.endMs && m.toMs > sh7.startMs).map((m) => [m.fromMs, m.toMs]);

    it("built for his corner alone, they walk across his room as he stands there: the room's staging says so, and his report counts it", () => {
      expect(beat(alone.n)).toHaveLength(1);
      expect(g1(alone.n).exit).toEqual({ atMs: 5000, to: 'left' });
      expect(alone.n.modes!.params.get('SH007')).toMatchObject({ how: 'staging', notes: ["1 person(s) walk on or off past the narrator's room for his presenter beat while he stands in it: staging moves only where people stand (KI-814)"] });
      expect(drawn(alone.n).modes).toBeGreaterThan(0);
      expect(standing(alone.n).modes).toBe(0);
      expect(alone.n.report.overlaps).toBe(drawn(alone.n).corner + drawn(alone.n).modes);
      expect(alone.n.check.ok).toBe(false);
    });

    it('built again with the room kept clear, they go off where they stand: the same beat, nothing in his way', () => {
      expect(asked).toEqual([['SH007']]);
      expect(kept.n.rooms).toEqual(['SH007']);
      expect(g1(kept.n).exit).toEqual({ atMs: 5000, to: 'none' });
      expect(kept.built.reports.find((r) => r.id === 'SH007')!.notes).toContain("g1 goes off where they stand rather than walk off to the left past the narrator's corner and the room for his presenter beat (KI-814)");
      expect(kept.n.modes!.params.get('SH007')).toMatchObject({ how: 'staging', notes: [] });
      expect(beat(kept.n)).toEqual(beat(alone.n));
      expect([kept.n.report.overlaps, kept.n.check.ok]).toEqual([0, true]);
    });
  });
});

describe('his moves keep clear of the cuts of the picture (KI-852)', () => {
  // Render 4's SH019 opened on his corner already sliding out of the way, in another pose, for a peek a fifth of a
  // second on: a move of his the picture cuts across reads as a jolt. Each move (his corner's going and coming, his way
  // in, his way out) starts or ends on a cut, or keeps ACTION_CUT_GAP_MS from it.
  const base = narrated(PROFILE);
  const off = base.assembled.offsetMs;
  const narr = (n: Narrated) => n.assembled.spec.narrator!;
  const cutsOf = (n: Narrated) => n.assembled.spec.scenes.slice(1).map((s, i) => narratorCutMs(n.assembled.spec.scenes[i]!, s));
  const peek = narr(base).modes!.moments.find((m) => m.kind === 'peek')!;
  const pop = narr(base).modes!.moments.find((m) => m.kind === 'pop')!;
  /** The story with the shot about `ms` (the spec's timeline) cut in two there (its halves with no talk and a still camera, both of which time on the whole shot's clock). */
  const split = (ms: number) => {
    const at = ms - off;
    const host = scenes.find((x) => x.startMs + 1000 < at && x.endMs - 1000 > at)!;
    const p = host.params as RenderStageParams;
    const half = { ...host, params: { ...p, actors: p.actors.map((y) => ({ ...y, talk: [] })), camera: { keys: still } } };
    return scenes.flatMap((x) => (x === host ? [{ ...half, endMs: at }, { ...half, id: `${x.id}b`, startMs: at }] : [x]));
  };
  const sides = (m: (typeof peek), ms: number) => [...new Set(movesAtCut(m, narr(base).windows, [ms], FPS).map((h) => `${h.side} ${h.ms}`))];
  const clear = (n: Narrated) => {
    for (const m of narr(n).modes!.moments) expect(movesAtCut(m, narr(n).windows, cutsOf(n), FPS), `the ${m.kind} at ${m.fromMs}`).toEqual([]);
    expect(n.report.modes!.atCut).toBe(0);
    expect(narratorModeIssues(narr(n).modes!, narr(n).windows)).toEqual([]);
    expect(n.check.ok).toBe(true);
    expect(n.check.detail).toContain('0 move(s) at a cut');
  };

  it('names the moves a cut meets, on the side of the moment they are on, and none that start or end on it', () => {
    // The peek's corner slides out of the way over the frames before it (it starts inside a window).
    expect(sides(peek, peek.fromMs - 150)).toEqual([`enter ${peek.fromMs - 150}`]);
    expect(sides(peek, peek.fromMs - 400)).toEqual([`enter ${peek.fromMs - 400}`]);
    expect(sides(peek, peek.fromMs - 600)).toEqual([]);
    expect(sides(peek, peek.fromMs)).toEqual([]);
    // The pop ducks out, and his corner comes back after it.
    expect(sides(pop, pop.toMs - 100)).toEqual([`exit ${pop.toMs - 100}`]);
    expect(sides(pop, pop.toMs + 150)).toEqual([`exit ${pop.toMs + 150}`]);
    expect(sides(pop, pop.toMs)).toEqual([]);
    // Held in the middle, he moves on no cut.
    expect(sides(pop, Math.round((pop.fromMs + pop.toMs) / 2))).toEqual([]);
  });

  it('on the stand-in story none of his moves meets a cut, and the report counts none', () => clear(base));

  it('a peek due just after a cut starts on it: his corner leaves with the shot before, and he peeks in with the next', () => {
    const n = narrated(PROFILE, SAY_WHAT_CAPTION_LOOK, split(peek.fromMs - 150));
    const moved = narr(n).modes!.moments.find((m) => m.kind === 'peek')!;
    expect(moved).toMatchObject({ fromMs: peek.fromMs - 150, toMs: peek.toMs });
    clear(n);
  });

  it('a pop his corner would come back from across a cut ends on it', () => {
    const n = narrated(PROFILE, SAY_WHAT_CAPTION_LOOK, split(pop.toMs + 150));
    expect(narr(n).modes!.moments.find((m) => m.kind === 'pop')).toMatchObject({ fromMs: pop.fromMs, toMs: pop.toMs + 150, exit: 'duck' });
    clear(n);
  });

  it('a pop a cut would cut short of its least length is not made, and the plan says why', () => {
    const n = narrated(PROFILE, SAY_WHAT_CAPTION_LOOK, split(pop.toMs - 100));
    expect(narr(n).modes!.moments.some((m) => m.kind === 'pop' && m.fromMs === pop.fromMs)).toBe(false);
    expect(n.modes!.notes).toContain(`no pop-up at ${(pop.fromMs / 1000).toFixed(1)} s: its moves meet a cut, and starting or ending on it leaves it off the profile's length (KI-852)`);
    clear(n);
  });
});
