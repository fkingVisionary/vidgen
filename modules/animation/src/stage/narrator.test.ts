import { sayWhatGuide } from '@docengine/channel';
import {
  ChannelStyleGuideContent,
  historyEconomicsGuide,
  MOUTH_LEVEL,
  NARRATOR_AWAY_REASONS,
  NARRATOR_REACTIONS,
  NARRATOR_TIMING,
  NewChannelGuideContent,
  RENDER_LIMITS,
  RenderSpec,
  RenderStageParams,
  decodeMouthLevels,
  narratorZone,
  presenterMascotFilesIn,
  type ChannelNarrator,
  type DeliveryEmotion,
  type RenderNarrator,
  type StageActor,
} from '@docengine/core';
import { specFrames } from '@docengine/render';
import { describe, expect, it } from 'vitest';
import { SAY_WHAT_FIXTURE } from '../bench/fixtures.ts';
import { visualPolicy } from '../visual-policy.ts';
import { buildScenes } from './build.ts';
import { LOOK_PROMPT_VERSION, NARRATOR_LOOK_BLEED, NARRATOR_LOOK_LINE, lookSystemPrompt, narratorLookLine } from './look.ts';
import { CHOREOGRAPHY_PROMPT_VERSION, choreographySystemPrompt } from './prompts.ts';
import { derivedCastPlan } from './direction.ts';
import { spritesOf } from './motion.ts';
import {
  clearNarratorZone,
  clearOfCornerX,
  climaxShot,
  colourLuma,
  cornerFrames,
  mouthOffFrames,
  narrate,
  narratorIssueScenes,
  NARRATOR_COVERS_BELOW,
  coveringNarratorIssue,
  labelledNarratorIssue,
  lookAwayNote,
  lookAwayScenes,
  narratorMouth,
  narratorOverlaps,
  planNarrator,
  presenterCheck,
  presenterReport,
  restFaceOf,
  sceneHalo,
  storyIssues,
  type CornerAside,
  type NarratorPlanInput,
  type NarratorScene,
} from './narrator.ts';
import { LEAVE_STEP_MS } from './places.ts';
import { planScenes } from './plan.ts';
import { halfWidth, MAX_OVERLAP } from './rules.ts';
import { assembleSpec, type SpecScene } from './spec.ts';
import type { CastIndex, ShotInput } from './types.ts';

/**
 * The narrator on screen, planned (SW-024, PRES-3): his windows at the cuts,
 * the step-asides (required and optional, steered to the profile's target),
 * the reactions table and its spacing, the rest face, his corner cleared of
 * the story's people, props and pops with a zooming camera, the overlaps, the
 * mouth and the report's presenter section.
 */

const NARRATOR: ChannelNarrator = { targetCoverage: 0.75, minCoverage: 0.6, height: 0.42, maxAwayMs: 15_000 };
const corner = narratorZone(NARRATOR.height).reserved;
const FPS = RENDER_LIMITS.fps;

type PlanShot = NarratorPlanInput['shots'][number];
const shot = (key: string, o: Partial<PlanShot> & { shotType?: ShotInput['spec']['shotType']; device?: ShotInput['spec']['uncertaintyDevice'] } = {}): PlanShot => {
  const { shotType = 'MEDIUM', device = 'NONE', ...rest } = o;
  return { key, spec: { shotType, uncertaintyDevice: device } as ShotInput['spec'], infoClass: 'RECONSTRUCTION', beatFunctions: [], beatTitle: null, beatKey: key, emotion: null, opener: false, ...rest };
};

/** Scenes tiling the video from 0: [id, length ms, template]; a stage scene's shot key is its id. */
function scenesOf(list: readonly [string, number, string?][]): NarratorScene[] {
  let at = 0;
  return list.map(([id, ms, template = 'stage']) => {
    const s = { id, shotKey: id === 'title' ? null : id, startMs: at, endMs: at + ms, template, params: {} };
    at += ms;
    return s;
  });
}

/**
 * A 60 s story: a title card, a map (7 s of required step-asides, 88% on screen without any optional one), a TURN beat
 * at s5 and the story's last REVEAL beat (the climax) at s7.
 */
const story = scenesOf([
  ['title', 3000, 'motion'],
  ['s1', 6000],
  ['s2', 6000],
  ['s3', 4000, 'map'],
  ['s4', 8000],
  ['s5', 6000],
  ['s6', 8000],
  ['s7', 6000],
  ['s8', 8000],
  ['s9', 5000],
]);
const storyShots: PlanShot[] = [
  shot('s1', { shotType: 'WIDE', opener: true, beatKey: 'b1', beatFunctions: ['ORIENTATION'] }),
  shot('s2', { beatKey: 'b1', beatFunctions: ['ORIENTATION'] }),
  shot('s3', { beatKey: 'b1', beatFunctions: ['ORIENTATION'] }),
  shot('s4', { beatKey: 'b2', beatFunctions: ['STAKES'], emotion: 'TENSE' }),
  shot('s5', { beatKey: 'b3', beatFunctions: ['TURN'] }),
  shot('s6', { beatKey: 'b3', beatFunctions: ['TURN'] }),
  shot('s7', { beatKey: 'b4', beatFunctions: ['REVEAL'] }),
  shot('s8', { beatKey: 'b5', beatFunctions: ['CONSEQUENCE'] }),
  shot('s9', { beatKey: 'b5', beatFunctions: ['CONSEQUENCE'] }),
];
const plan = (o: Partial<NarratorPlanInput> = {}) => planNarrator({ scenes: story, durationMs: 60_000, shots: storyShots, narrator: NARRATOR, ...o });
const coverageOf = (p: ReturnType<typeof planNarrator>, durationMs = 60_000) => p.windows.reduce((n, w) => n + w.toMs - w.fromMs, 0) / durationMs;

describe('the corner and what the choreographer is told', () => {
  it("story figures stand right of x 0.30 beside the 0.42 narrator: his reserved corner (his art's reach included since SCENE-2; 0.27 before) plus half a 0.58 figure", () => {
    expect(corner.x1).toBeCloseTo(0.212, 3);
    expect(corner.y0).toBeCloseTo(0.491, 3);
    expect(clearOfCornerX(0.42)).toBe(0.3);
    expect(corner.x1 + halfWidth({ height: 0.58 })).toBeCloseTo(0.302, 3);
  });

  it("the look judge's NARRATOR: issues are his, the others the story's", () => {
    const scores = [
      { id: 'a', score: 7, issues: ['NARRATOR: he covers the miller’s face'] },
      { id: 'b', score: 4, issues: ['spread the two dancers apart'] },
      { id: 'c', score: 7, issues: ['  narrator : covers the pop', 'the cart floats'] },
    ];
    expect(narratorIssueScenes(scores)).toEqual(['a', 'c']);
    expect(storyIssues(scores[2]!.issues, 7)).toEqual(['the cart floats']);
  });

  // KI-889: story 1's ninth render's first look wrote nine issues of him over a helicopter, a desk or a door, one of
  // them starting with the label; with the look's re-staging off the eight others changed nothing.
  it('the label within an issue is his too, and so is a covering without it in a scene that must be fixed (under 6)', () => {
    const r9 = [
      { id: 'SH002', score: 5, issues: ['the narrator covers part of the stage on the left: NARRATOR: keep him in the corner and let the door stay fully visible'] },
      { id: 'SH005', score: 3, issues: ["The narrator overlaps the left helicopter's tail: shift him slightly left or lower so the aircraft reads clearly."] },
      { id: 'SH009', score: 3, issues: ['The left helicopter is cut off by the frame edge and partly hidden by the narrator: move the hangar set right so both aircraft read clearly.'] },
      { id: 'SH028', score: 3, issues: ['The narrator covers the left desk and its monitor: move him lower or shift the desk so the set stays readable.'] },
      { id: 'SH111', score: 3, issues: ["The left helicopter's cockpit is covered by the narrator's question mark: move the narrator or the helicopter so the aircraft reads."] },
    ];
    expect(narratorIssueScenes(r9)).toEqual(['SH002', 'SH005', 'SH009', 'SH028', 'SH111']);
    expect(storyIssues(r9[3]!.issues, 3)).toEqual([]);
    // At the rubric's 6 ("acceptable") a covering without the label is the story's: render 8's "keep the robbers clear".
    const fine = [{ id: 'SH124', score: 6, issues: ['the narrator covers the bottom-left edge of the scene: keep the robbers clear of his corner'] }];
    expect(NARRATOR_COVERS_BELOW).toBe(6);
    expect(narratorIssueScenes(fine)).toEqual([]);
    expect(storyIssues(fine[0]!.issues, 6)).toEqual(fine[0]!.issues);
    // The label in lower case within an issue is not the label: the judge is told to write it in capitals.
    expect(labelledNarratorIssue('the bench reads, narrator: fine')).toBe(false);
    expect(labelledNarratorIssue('the door: NARRATOR: keep him in the corner')).toBe(true);
  });

  it('an issue that calls him fine as he is, or names no covering, is not his to step aside for', () => {
    for (const issue of [
      'The narrator covers part of the left helicopter; that is his corner, so leave it as is',
      "the narrator's question mark is his own art and needs no change",
      'the narrator stands over the corner and is fine, but the pre-dawn grade is not clear: keep the blue wash strong',
      "The narrator's head is cut off at the bottom and left edges: this is intended, keep him in the corner",
      'the desk and chair sit tight behind him: space the reporter slightly further right',
      'The left helicopter is cut off by the frame edge: shift it into view',
    ])
      expect(coveringNarratorIssue(issue), issue).toBe(false);
    for (const issue of [
      'The narrator covers the left helicopter in frame 2: move him so the aircraft reads clearly.',
      'The tow bar is partly hidden behind the narrator in the corner: move it or the narrator slightly',
      'the narrator blocks the desk and computer: move the desk clear of him',
      'the left helicopter overlaps the narrator\'s head and question mark: move the helicopter right',
      'the mascot obscures the vault door',
    ])
      expect(coveringNarratorIssue(issue), issue).toBe(true);
  });

  it("each look round steps him aside only where he is on screen and was not already stepped aside: the second look's too", () => {
    // Render 9's second look labelled him over the helicopter in SH111 (scored 2); nothing acted on it.
    const second = [
      { id: 'SH110', score: 4, issues: ['NARRATOR: he covers the hangar door'] },
      { id: 'SH111', score: 2, issues: ["NARRATOR: he covers the left helicopter's cockpit"] },
      { id: 'SH112', score: 3, issues: ['The narrator covers the desk: move the desk'] },
      { id: 'SH113', score: 7, issues: ['the reporter faces away'] },
    ];
    // SH110 was stepped aside for at the first look; SH112 has him off screen already.
    expect(lookAwayScenes(second, new Set(['SH110', 'SH111', 'SH113']), new Set(['SH110']))).toEqual(['SH111']);
    expect(lookAwayScenes(second, new Set(['SH110', 'SH111', 'SH112', 'SH113']))).toEqual(['SH110', 'SH111', 'SH112']);
    expect(lookAwayScenes(second, new Set())).toEqual([]);
  });

  it('the look note says where he stepped aside and where he stays to present a shot left empty', () => {
    expect(lookAwayNote(['SH005', 'SH110'], new Set(['SH110']), 'look')).toEqual([
      'the narrator steps aside for SH005: the look judge found him in the way (not re-staged)',
      'the narrator stays in SH110 though the look found him in the way: left empty, he is the one presenting it (KI-799)',
    ]);
    expect(lookAwayNote(['SH111'], new Set(), 'second look')).toEqual(['the narrator steps aside for SH111: the second look found him in the way (not looked at a third time)']);
    expect(lookAwayNote([], new Set(['SH001']), 'look')).toEqual([]);
  });
});

describe('the windows: required and optional step-asides', () => {
  it('he steps aside for every scene that is not a stage (the title card, a map), and the windows switch at the cuts', () => {
    const p = plan({ narrator: { ...NARRATOR, targetCoverage: 0.85 } });
    expect(p.states).toEqual(['template', null, null, 'template', null, null, null, null, null, null]);
    expect(p.windows.map(({ fromMs, toMs, enter, exit }) => ({ fromMs, toMs, enter, exit }))).toEqual([
      { fromMs: 3000, toMs: 15_000, enter: 'slide', exit: 'slide' },
      { fromMs: 19_000, toMs: 60_000, enter: 'slide', exit: 'cut' },
    ]);
    expect(p.taken).toEqual([]);
    expect(p.away).toEqual({ template: 7000, zone: 0, look: 0, climax: 0, wide: 0, insert: 0 });
  });

  it('a stage scene whose corner cannot be cleared and one the look judge found him in the way in are required step-asides', () => {
    const p = plan({ blocked: new Set(['s4']), look: new Set(['s9']), narrator: { ...NARRATOR, targetCoverage: 0.5 } });
    expect(p.states[4]).toBe('zone');
    expect(p.states[9]).toBe('look');
    expect(p.away.zone).toBe(8000);
    expect(p.away.look).toBe(5000);
  });

  it('a window touching the start or the end of the video cuts there; elsewhere he slides in and out', () => {
    const member = scenesOf([['m1', 5000], ['m2', 4000, 'map'], ['m3', 6000]]);
    const p = planNarrator({ scenes: member, durationMs: 15_000, shots: [shot('m1'), shot('m2'), shot('m3')], narrator: { ...NARRATOR, targetCoverage: 0.5 } });
    expect(p.windows.map((w) => [w.fromMs, w.toMs, w.enter, w.exit])).toEqual([
      [0, 5000, 'cut', 'slide'],
      [9000, 15_000, 'slide', 'cut'],
    ]);
  });

  it('a window is split where his halo changes, the halves touching with cut edges', () => {
    const p = plan({ narrator: { ...NARRATOR, targetCoverage: 0.85 }, halo: (id) => id === 's2' });
    expect(p.windows.slice(0, 2).map((w) => [w.fromMs, w.toMs, w.halo, w.enter, w.exit])).toEqual([
      [3000, 9000, false, 'slide', 'cut'],
      [9000, 15_000, true, 'cut', 'slide'],
    ]);
    // The report's runs still read one stretch on screen per window, and the tally does not change.
    expect(p.runs.filter((r) => !r.reason)).toHaveLength(p.windows.length);
  });

  it('a window shorter than minWindowMs between two step-asides is merged into them', () => {
    const scenes = scenesOf([['a', 5000, 'map'], ['b', 2000], ['c', 5000, 'chart'], ['d', 8000]]);
    const p = planNarrator({ scenes, durationMs: 20_000, shots: ['a', 'b', 'c', 'd'].map((k) => shot(k)), narrator: { ...NARRATOR, targetCoverage: 0.3 } });
    expect(2000).toBeLessThan(NARRATOR_TIMING.minWindowMs);
    expect(p.states).toEqual(['template', 'template', 'template', null]);
    expect(p.windows.map((w) => [w.fromMs, w.toMs])).toEqual([[12_000, 20_000]]);
  });

  it('an optional step-aside shorter than minAwayMs is not taken', () => {
    const scenes = scenesOf([['a', 10_000], ['b', 1500], ['c', 10_000]]);
    const p = planNarrator({ scenes, durationMs: 21_500, shots: [shot('a'), shot('b', { shotType: 'EXTREME_WIDE' }), shot('c')], narrator: { ...NARRATOR, targetCoverage: 0.5 } });
    expect(1500).toBeLessThan(NARRATOR_TIMING.minAwayMs);
    expect(p.states).toEqual([null, null, null]);
    expect(p.taken).toEqual([]);
  });
});

/** Stage scenes tiling the video from 0, each showing a place (its set's picture): [id, length ms, place]. */
function placesOf(list: readonly [string, number, string][]): NarratorScene[] {
  return scenesOf(list.map(([id, ms]): [string, number] => [id, ms])).map((s, i) => ({ ...s, params: { set: { background: list[i]![2] } } }));
}

describe('one shot away within a place (KI-757)', () => {
  // Story 1's roof: the look judge found him in the way in one shot of eight, and he blinked out at its first cut and
  // back in at its last, between two shots of the same roof; the review read him as missing from the shot.
  it('a required step-aside of one shot between two of its place is held to the nearer change of place', () => {
    const scenes = placesOf([
      ['a', 6000, 'office'],
      ['b', 5000, 'roof'],
      ['c', 4000, 'roof'],
      ['d', 3000, 'roof'],
      ['e', 3500, 'roof'],
      ['f', 8000, 'hangar'],
    ]);
    const p = planNarrator({ scenes, durationMs: 29_500, shots: scenes.map((s) => shot(s.id)), narrator: NARRATOR, look: new Set(['c']) });
    // Before it, b adds 5 s away; after it, d and e add 6.5 s: he goes at the cut into the roof and comes back at d.
    expect(p.states).toEqual([null, 'look', 'look', null, null, null]);
    expect(p.held).toEqual([{ sceneId: 'b', for: 'c', reason: 'look' }]);
    expect(p.blinks).toEqual([]);
    expect(p.windows.map((w) => [w.fromMs, w.toMs])).toEqual([
      [0, 6000],
      [15_000, 29_500],
    ]);
  });

  it('the side that keeps him away the least is taken, and a corner that cannot be cleared is held the same way', () => {
    const scenes = placesOf([
      ['a', 6000, 'office'],
      ['b', 7000, 'roof'],
      ['c', 4000, 'roof'],
      ['d', 3000, 'roof'],
      ['e', 8000, 'hangar'],
    ]);
    const p = planNarrator({ scenes, durationMs: 28_000, shots: scenes.map((s) => shot(s.id)), narrator: NARRATOR, blocked: new Set(['c']) });
    expect(p.states).toEqual([null, null, 'zone', 'zone', null]);
    expect(p.held).toEqual([{ sceneId: 'd', for: 'c', reason: 'zone' }]);
  });

  it('held either way he would be away longer than maxAwayMs: it stays one shot, noted', () => {
    const scenes = placesOf([
      ['a', 8000, 'office'],
      ['b', 12_000, 'roof'],
      ['c', 4000, 'roof'],
      ['d', 12_000, 'roof'],
      ['e', 8000, 'hangar'],
    ]);
    const p = planNarrator({ scenes, durationMs: 44_000, shots: scenes.map((s) => shot(s.id)), narrator: NARRATOR, look: new Set(['c']) });
    expect(16_000).toBeGreaterThan(NARRATOR.maxAwayMs);
    expect(p.states).toEqual([null, null, 'look', null, null]);
    expect(p.held).toEqual([]);
    expect(p.blinks).toEqual(['c']);
  });

  it('an optional step-aside of one shot between two of its place is not taken; at a change of place it is', () => {
    const shots = [shot('a'), shot('b'), shot('c', { shotType: 'EXTREME_WIDE' }), shot('d')];
    const within = placesOf([
      ['a', 10_000, 'office'],
      ['b', 10_000, 'roof'],
      ['c', 4000, 'roof'],
      ['d', 10_000, 'roof'],
    ]);
    const inPlace = planNarrator({ scenes: within, durationMs: 34_000, shots, narrator: { ...NARRATOR, targetCoverage: 0.5 } });
    expect(inPlace.taken).toEqual([]);
    expect(inPlace.states).toEqual([null, null, null, null]);
    const between = placesOf([
      ['a', 10_000, 'office'],
      ['b', 10_000, 'roof'],
      ['c', 4000, 'yard'],
      ['d', 10_000, 'roof'],
    ]);
    const atChange = planNarrator({ scenes: between, durationMs: 34_000, shots, narrator: { ...NARRATOR, targetCoverage: 0.5 } });
    expect(atChange.taken).toEqual([{ sceneId: 'c', reason: 'wide' }]);
  });

  it('no optional step-aside in a shot left empty: full frame it would show nobody at all, so he stays to present it (KI-799)', () => {
    const shots = [shot('a'), shot('b'), shot('c', { shotType: 'EXTREME_WIDE' }), shot('d')];
    const scenes = placesOf([
      ['a', 10_000, 'office'],
      ['b', 10_000, 'roof'],
      ['c', 4000, 'yard'],
      ['d', 10_000, 'roof'],
    ]);
    const input = { scenes, durationMs: 34_000, shots, narrator: { ...NARRATOR, targetCoverage: 0.5 } };
    expect(planNarrator(input).taken).toEqual([{ sceneId: 'c', reason: 'wide' }]);
    const p = planNarrator({ ...input, empty: new Set(['c']) });
    expect(p.taken).toEqual([]);
    expect(p.states).toEqual([null, null, null, null]);
    // A required one is his all the same: a corner that cannot be cleared.
    expect(planNarrator({ ...input, empty: new Set(['c']), blocked: new Set(['c']) }).states[2]).toBe('zone');
  });

  // KI-889: the look judge's step-aside costs no shot left empty its presenter (KI-799); a corner that cannot be cleared
  // still does.
  it("the look judge's step-aside is not taken in a shot left empty, nor held over one: it stays one shot", () => {
    const scenes = placesOf([
      ['a', 6000, 'office'],
      ['b', 5000, 'roof'],
      ['c', 4000, 'roof'],
      ['d', 3000, 'roof'],
      ['e', 3500, 'roof'],
      ['f', 8000, 'hangar'],
    ]);
    const input = { scenes, durationMs: 29_500, shots: scenes.map((s) => shot(s.id)), narrator: NARRATOR };
    // In the empty shot itself: he stays to present it.
    const inIt = planNarrator({ ...input, look: new Set(['c']), empty: new Set(['c']) });
    expect(inIt.states).toEqual([null, null, null, null, null, null]);
    // Beside it: held the other way (d and e, 6.5 s, over b's 5 s), b keeping him.
    const beside = planNarrator({ ...input, look: new Set(['c']), empty: new Set(['b']) });
    expect(beside.states).toEqual([null, null, 'look', 'look', 'look', null]);
    expect(beside.held).toEqual([
      { sceneId: 'd', for: 'c', reason: 'look' },
      { sceneId: 'e', for: 'c', reason: 'look' },
    ]);
    // Empty shots both ways: it stays one shot, noted.
    const both = planNarrator({ ...input, look: new Set(['c']), empty: new Set(['b', 'e']) });
    expect(both.states).toEqual([null, null, 'look', null, null, null]);
    expect(both.held).toEqual([]);
    expect(both.blinks).toEqual(['c']);
    // A corner that cannot be cleared is held over a shot left empty as before.
    const zone = planNarrator({ ...input, blocked: new Set(['c']), empty: new Set(['b']) });
    expect(zone.states).toEqual([null, 'zone', 'zone', null, null, null]);
  });

  it('scenes with no set picture are no place: a step-aside between them is planned as before', () => {
    const scenes = scenesOf([['a', 8000], ['b', 4000], ['c', 8000]]);
    const p = planNarrator({ scenes, durationMs: 20_000, shots: scenes.map((s) => shot(s.id)), narrator: NARRATOR, look: new Set(['b']) });
    expect(p.states).toEqual([null, 'look', null]);
    expect(p.held).toEqual([]);
    expect(p.blinks).toEqual([]);
  });
});

describe('stepping aside for someone with no way off clear of his corner (KI-822)', () => {
  // Someone still here at a cut within one place whom the next shot's framing puts in his corner, with every way off
  // past him or someone else: with him on screen they vanish at the cut. The build offers the shot with them going by
  // his corner (`leave`); he steps aside for it as for a corner that cannot be cleared, within the same limits.
  const run = (rows: [string, number, string][], o: { leave?: string[]; look?: string[]; empty?: string[] } = {}) => {
    const scenes = placesOf(rows);
    return planNarrator({
      scenes,
      durationMs: rows.reduce((m, r) => m + r[1], 0),
      shots: scenes.map((s) => shot(s.id)),
      narrator: NARRATOR,
      ...(o.leave ? { leave: new Set(o.leave) } : {}),
      ...(o.look ? { look: new Set(o.look) } : {}),
      ...(o.empty ? { empty: new Set(o.empty) } : {}),
    });
  };

  it('taken where it is no lone shot of its place: he goes at the change of place into it', () => {
    const rows: [string, number, string][] = [
      ['a', 6000, 'office'],
      ['b', 5000, 'roof'],
      ['c', 6000, 'yard'],
      ['d', 8000, 'hangar'],
    ];
    expect(run(rows).states).toEqual([null, null, null, null]);
    const p = run(rows, { leave: ['b'] });
    expect(p.states).toEqual([null, 'zone', null, null]);
    expect(p.held).toEqual([]);
    expect(p.blinks).toEqual([]);
  });

  it('one shot between two of its place: held to the nearer change of place, as a required step-aside is', () => {
    const p = run(
      [
        ['a', 6000, 'office'],
        ['b', 5000, 'roof'],
        ['c', 4000, 'roof'],
        ['d', 3000, 'roof'],
        ['e', 3500, 'roof'],
        ['f', 8000, 'hangar'],
      ],
      { leave: ['c'] },
    );
    expect(p.states).toEqual([null, 'zone', 'zone', null, null, null]);
    expect(p.held).toEqual([{ sceneId: 'b', for: 'c', reason: 'zone' }]);
    // Never left as a blink: an optional reason to be away, not a required one.
    expect(p.blinks).toEqual([]);
  });

  it('not taken where holding it either way, or the run away it makes, is longer than he may be away', () => {
    // Held either way: 16 s away.
    const held = run(
      [
        ['a', 8000, 'office'],
        ['b', 12_000, 'roof'],
        ['c', 4000, 'roof'],
        ['d', 12_000, 'roof'],
        ['e', 8000, 'hangar'],
      ],
      { leave: ['c'] },
    );
    expect(held.states).toEqual([null, null, null, null, null]);
    expect(held.held).toEqual([]);
    expect(held.blinks).toEqual([]);
    // No blink, but joined to the required step-aside after it: 18 s away.
    const joined = run(
      [
        ['a', 8000, 'office'],
        ['b', 10_000, 'roof'],
        ['c', 8000, 'yard'],
        ['d', 8000, 'hangar'],
      ],
      { leave: ['b'], look: ['c'] },
    );
    expect(joined.states).toEqual([null, null, 'look', null]);
    // Alone, the same shot is taken.
    expect(run([['a', 8000, 'office'], ['b', 10_000, 'roof'], ['c', 8000, 'yard'], ['d', 8000, 'hangar']], { leave: ['b'] }).states).toEqual([null, 'zone', null, null]);
  });

  it('never in a shot left empty, and a shot he is away for already keeps its reason', () => {
    const rows: [string, number, string][] = [
      ['a', 6000, 'office'],
      ['b', 5000, 'roof'],
      ['c', 6000, 'yard'],
      ['d', 8000, 'hangar'],
    ];
    expect(run(rows, { leave: ['b'], empty: ['b'] }).states).toEqual([null, null, null, null]);
    expect(run(rows, { leave: ['b'], look: ['b'] }).states).toEqual(run(rows, { look: ['b'] }).states);
    expect(run(rows, { look: ['b'] }).states).toEqual([null, 'look', null, null]);
  });
});

describe('steering toward the target coverage', () => {
  it('the climax is the first shot of the story’s last TURN or REVEAL beat', () => {
    expect(climaxShot(storyShots)).toBe('s7');
    expect(climaxShot(storyShots.slice(0, 6))).toBe('s5');
    expect(climaxShot([shot('x')])).toBeNull();
  });

  it('over target plus the slack, he steps aside for the climax first; then lands at most at target + 0.05', () => {
    const p = plan();
    // 88% on screen with the required step-asides alone: over 0.75 + 0.05.
    expect(coverageOf(plan({ narrator: { ...NARRATOR, targetCoverage: 0.9 } }))).toBeCloseTo(53 / 60, 4);
    expect(p.climax).toBe('s7');
    expect(p.taken).toEqual([{ sceneId: 's7', reason: 'climax' }]);
    expect(p.states[7]).toBe('climax');
    const c = coverageOf(p);
    expect(c).toBeLessThanOrEqual(NARRATOR.targetCoverage + NARRATOR_TIMING.coverageSlack);
    expect(c).toBeGreaterThanOrEqual(NARRATOR.targetCoverage);
  });

  it('a lower target takes the next ranks (an establishing wide shot), never a run away longer than maxAwayMs for them', () => {
    const shots = storyShots.map((s) => (s.key === 's2' ? { ...s, spec: { ...s.spec, shotType: 'INSERT' as const } } : s));
    const p = plan({ shots, narrator: { ...NARRATOR, targetCoverage: 0.6 } });
    // The climax, then s1 (a WIDE that opens its section: with the title card a 9 s run away); the insert s2 would join
    // the title, s1 and the map into a 19 s run away, past maxAwayMs (15 s): it is not taken.
    expect(p.taken).toEqual([
      { sceneId: 's7', reason: 'climax' },
      { sceneId: 's1', reason: 'wide' },
    ]);
    expect(p.states[2]).toBeNull();
    const report = presenterReport(p, NARRATOR, 60_000, 0);
    expect(report.longestAwayMs).toBeLessThanOrEqual(NARRATOR.maxAwayMs);
    expect(report.coverage).toBeGreaterThanOrEqual(0.6);
  });

  it('a step-aside that takes him under the target is given up again (in reverse order)', () => {
    // 88% without one; 0.8 + 0.05 is under it, so the climax is tried, which leaves 78%, under 0.8: given up.
    const p = plan({ narrator: { ...NARRATOR, targetCoverage: 0.8 } });
    expect(p.taken).toEqual([]);
    expect(coverageOf(p)).toBeCloseTo(53 / 60, 4);
  });

  it('a story already under its target takes no optional step-aside, and required ones are never given up: the floor is the check’s', () => {
    const scenes = scenesOf([['a', 10_000, 'map'], ['b', 8000], ['c', 10_000, 'document'], ['d', 6000, 'stage']]);
    const shots = [shot('a'), shot('b', { shotType: 'EXTREME_WIDE' }), shot('c'), shot('d')];
    const p = planNarrator({ scenes, durationMs: 34_000, shots, narrator: NARRATOR });
    expect(p.taken).toEqual([]);
    const report = presenterReport(p, NARRATOR, 34_000, 0);
    expect(report.coverage).toBeCloseTo(14 / 34, 4);
    const check = presenterCheck(report, scenes, p);
    expect(check).toMatchObject({ name: 'presenter', ok: false });
    expect(check.detail).toContain('on screen 41% of the story (target 75%, floor 60%)');
  });
});

describe('the reactions table, the rest face and the spacing', () => {
  const beatsAt = (p: ReturnType<typeof planNarrator>) => p.track.map((b) => [b.fromMs, b.expression, b.pose]);

  it('the climax plays full frame, then he comes back shocked for 2.5 s; a TURN, a tense shot and the handover react by the table', () => {
    const p = plan();
    expect(beatsAt(p)).toEqual([
      [0, 'default', 'front'],
      // s1 opens his first window: the handover.
      [3000, 'default', 'presenting'],
      [5000, 'default', 'front'],
      // s4: STAKES with a TENSE delivery, held for the shot.
      [19_000, 'skeptical', 'front'],
      // s5: the first shot of the TURN beat.
      [27_000, 'shocked', 'shocked'],
      [29_500, 'default', 'front'],
      // s8: the first shot after the climax step-aside.
      [47_000, 'shocked', 'shocked'],
      [47_000 + NARRATOR_REACTIONS.climaxReturn.holdMs, 'default', 'front'],
    ]);
    expect(p.reactions.map((r) => [r.sceneId, r.key])).toEqual([
      ['s1', 'handover'],
      ['s4', 'tense'],
      ['s5', 'turn'],
      ['s8', 'climaxReturn'],
    ]);
  });

  it('each row of the table, first match winning; never the mouthless neutral face', () => {
    const rows: [Partial<PlanShot> & { device?: ShotInput['spec']['uncertaintyDevice'] }, string, string][] = [
      [{ infoClass: 'UNCERTAIN', beatFunctions: ['INVESTIGATION'] }, 'skeptical', 'reading_question'],
      [{ device: 'COMPETING_VERSIONS' }, 'skeptical', 'reading_question'],
      [{ device: 'LABELLED_LEGEND', emotion: 'EXCITED' }, 'skeptical', 'shrug_laugh'],
      [{ beatFunctions: ['INVESTIGATION'], emotion: 'EXCITED' }, 'investigating', 'investigating'],
      [{ emotion: 'EXCITED' }, 'excited', 'presenting'],
      [{ beatFunctions: ['ESCALATION'] }, 'excited', 'presenting'],
      [{ beatFunctions: ['CONFLICT'], emotion: 'SOMBER' }, 'skeptical', 'front'],
      [{ emotion: 'SOMBER' }, 'thinking', 'front'],
      [{ emotion: 'REFLECTIVE' }, 'thinking', 'front'],
    ];
    for (const [o, expression, pose] of rows) {
      // A plain shot first (the handover at the window's start), then the shot of the row 8 s later.
      const scenes = scenesOf([['a', 8000], ['b', 8000]]);
      const p = planNarrator({ scenes, durationMs: 16_000, shots: [shot('a', { emotion: 'NEUTRAL' }), shot('b', o)], narrator: NARRATOR });
      expect(p.track.find((b) => b.fromMs === 8000), JSON.stringify(o)).toMatchObject({ expression, pose });
      expect(p.track.every((b) => b.expression !== 'neutral')).toBe(true);
    }
  });

  it('his rest face is thinking in a somber story (more than half its spine blocks SOMBER), else the default', () => {
    expect(restFaceOf(['SOMBER', 'SOMBER', 'TENSE'])).toBe('thinking');
    expect(restFaceOf(['SOMBER', 'TENSE'])).toBe('default');
    expect(restFaceOf([])).toBe('default');
    const somber: DeliveryEmotion[] = ['SOMBER', 'SOMBER', 'SOMBER', 'NEUTRAL'];
    const p = plan({ emotions: somber });
    expect(p.restFace).toBe('thinking');
    expect(p.track[0]).toMatchObject({ fromMs: 0, expression: 'thinking', pose: 'front' });
    // The handover keeps the rest face.
    expect(p.track.find((b) => b.fromMs === 3000)).toMatchObject({ expression: 'thinking', pose: 'presenting' });
  });

  it('at most one reaction a shot, reactions at least 6 s apart, repeats dropped', () => {
    // Twenty 2 s shots, each asking for a different reaction from the last.
    const keys = Array.from({ length: 20 }, (_, i) => `r${i}`);
    const scenes = scenesOf(keys.map((k) => [k, 2000] as [string, number]));
    const shots = keys.map((k, i) => shot(k, i % 2 ? { emotion: 'EXCITED' } : { infoClass: 'UNCERTAIN' }));
    const p = planNarrator({ scenes, durationMs: 40_000, shots, narrator: NARRATOR });
    const starts = p.reactions.map((r) => r.fromMs);
    expect(new Set(p.reactions.map((r) => r.sceneId)).size).toBe(p.reactions.length);
    starts.slice(1).forEach((t, i) => expect(t - starts[i]!).toBeGreaterThanOrEqual(NARRATOR_TIMING.reactionGapMs));
    expect(p.reactions.length).toBeGreaterThan(3);
    // No beat repeats the one before it, and the track is in time order.
    p.track.slice(1).forEach((b, i) => {
      expect(b.fromMs).toBeGreaterThan(p.track[i]!.fromMs);
      expect([b.expression, b.pose]).not.toEqual([p.track[i]!.expression, p.track[i]!.pose]);
    });
  });
});

describe('the corner cleared with a zooming camera', () => {
  const actor = (id: string, x: number, height = 0.58, o: Partial<StageActor> = {}): StageActor => ({ id, poses: [{ atMs: 0, pose: 'base', sprite: `cast/characters/${id}/base.png` }], x, y: 0.95, height, enter: { atMs: 0, from: 'none' }, hops: [], talk: [], zIndex: 1, ...o }) as StageActor;
  const scene = (o: Partial<RenderStageParams> = {}) =>
    RenderStageParams.parse({ set: { colour: '#c8b89a', background: 'cast/sets/street.png' }, actors: [], props: [], pops: [], shapes: [], camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }] }, effects: [], ...o });

  it('moves the people right of the corner and eases a punch-in that would bring them back into it on screen', () => {
    // A 1.6 punch-in looking right at 3 s: the actor at 0.2 (and even at 0.267) would fill the corner on screen.
    const before = scene({
      actors: [actor('miller', 0.2), actor('wife', 0.6)],
      camera: {
        keys: [
          { atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' },
          { atMs: 3000, zoom: 1.6, x: 0.05, y: 0, ease: 'smooth' },
          { atMs: 6000, zoom: 1, x: 0, y: 0, ease: 'smooth' },
        ],
      },
      pops: [{ atMs: 1000, untilMs: 4000, x: 0.12, y: 0.8, text: 'HELP!', size: 90, colour: '#ffffff', rotation: 0 }],
    });
    expect(cornerFrames(before, 8000, corner, FPS, 'clear').length).toBeGreaterThan(0);
    const c = clearNarratorZone(before, 8000, corner, { fps: FPS });
    expect(c.cleared).toBe(true);
    expect(c.changed).toBe(true);
    expect(c.params.actors[0]!.x).toBeGreaterThanOrEqual(corner.x1 + halfWidth({ height: 0.58 }));
    expect(c.params.pops[0]!.x).toBeGreaterThan(corner.x1);
    const punch = c.params.camera.keys[1]!;
    // Looking further left, zoomed out toward 1, or both.
    expect(punch.zoom < 1.6 || punch.x < 0.05).toBe(true);
    expect(cornerFrames(c.params, 8000, corner, FPS, 'clear')).toEqual([]);
    expect(c.notes.join('; ')).toMatch(/actor\(s\) moved right of the narrator's corner.*camera key\(s\) eased/);
  });

  it('sets a thing moved out of the corner only on a table as wide as its drawing (KI-983)', () => {
    const keys = [{ atMs: 0, x: 0.1, y: 0.9, rotation: 0 }];
    const banner = { id: 'p1', sprite: 'cast/props/banner.png', height: 0.1, keys, arc: 0, zIndex: 5 };
    const p = scene({ props: [{ ...banner, placement: 'rests' }] });
    const table = (x0: number, x1: number) => ({ floorY: 0.95, surfaces: [{ label: 'side table', y: 0.6, x0, x1 }] });
    const put = (shape: number, x0: number, x1: number) => {
      const opts = { fps: FPS, aspect: () => shape, surfaces: table(x0, x1) };
      return clearNarratorZone(p, 5000, corner, opts).params.props[0]!.keys[0]!;
    };
    // 0.1 tall and as wide: 0.056 of the frame, on a table 0.1 wide. Three times as wide as tall: 0.169, on the floor.
    const [from, to] = [corner.x1 + 0.02, corner.x1 + 0.12];
    expect(put(1, from, to).y).toBeCloseTo(0.55, 3);
    expect(put(3, from, to).y).toBeCloseTo(0.9, 3);
    // On a table wide enough for it, it lies wholly on it: not over its edge.
    const wide = put(3, corner.x1, corner.x1 + 0.2);
    expect(wide.y).toBeCloseTo(0.55, 3);
    expect(wide.x + 0.169 / 2).toBeLessThanOrEqual(corner.x1 + 0.2 + 0.002);
  });

  it('a scene already clear is left as it is', () => {
    const p = scene({ actors: [actor('miller', 0.5)] });
    expect(clearNarratorZone(p, 5000, corner, { fps: FPS })).toEqual({ params: p, cleared: true, changed: false, notes: [] });
  });

  it('four actors at the tallest still fit right of the corner, as close together as they stood (KI-769)', () => {
    const p = scene({ actors: [0.08, 0.14, 0.2, 0.26].map((x, i) => actor(`a${i}`, x, 0.65)) });
    const c = clearNarratorZone(p, 5000, corner, { fps: FPS });
    expect(c.cleared).toBe(true);
    const xs = c.params.actors.map((a) => a.x);
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(corner.x1 + halfWidth({ height: 0.65 }) - 1e-9);
    expect(Math.max(...xs) + halfWidth({ height: 0.65 })).toBeLessThanOrEqual(1);
    // In their order, each pushed on no closer than they stood (0.06; the spacing's slack and rounding aside), no further.
    xs.slice(1).forEach((x, k) => {
      expect(x - xs[k]!).toBeGreaterThanOrEqual(0.06 - 0.003 - 1e-9);
      expect(x - xs[k]!).toBeLessThanOrEqual(0.06 + 0.001 + 1e-9);
    });
  });

  it('whoever stands right of the corner stays where they stood, however close the spacing set them (KI-769)', () => {
    // A cry in the corner has it cleared. The two people right of it stand 0.12 apart, closer than two standing figures
    // (fine for their narrow drawings): they were spread by a standing figure's width, undoing the spacing.
    const p = scene({
      actors: [actor('a', 0.4), actor('b', 0.52), actor('c', 0.75)],
      pops: [{ atMs: 1000, untilMs: 4000, x: 0.12, y: 0.8, text: 'HELP!', size: 90, colour: '#ffffff', rotation: 0 }],
    });
    const c = clearNarratorZone(p, 5000, corner, { fps: FPS, aspect: () => 0.3 });
    expect(c.cleared).toBe(true);
    expect(c.params.pops[0]!.x).toBeGreaterThan(corner.x1);
    expect(c.params.actors.map((a) => a.x)).toEqual([0.4, 0.52, 0.75]);
    expect(c.notes.join('; ')).not.toMatch(/actor\(s\) moved/);
  });

  it('someone whose pose is drawn away from the corner is clear of it as drawn: the clearing leaves them where they stand (KI-819)', () => {
    // A cry in the corner has it cleared. The man right of it is in a pose moved sideways away from it (the head kept in
    // place): reckoned both ways, his drawing reached into the corner, and the clearing moved him 2.5% of the frame.
    const hw = halfWidth({ height: 0.58 });
    const s = (0.2 * 0.58) / (16 / 9);
    const x = Math.round((corner.x1 + hw - s / 2) * 1000) / 1000;
    const man = actor('a', x, 0.58, { poses: [{ atMs: 0, sprite: 'cast/characters/a/point.png', dx: 0.2 }] });
    expect(x - hw - s).toBeLessThan(corner.x1);
    expect(x - hw + s).toBeGreaterThan(corner.x1);
    const cry = { atMs: 1000, untilMs: 4000, x: 0.12, y: 0.8, text: 'HELP!', size: 90, colour: '#ffffff', rotation: 0 };
    const c = clearNarratorZone(scene({ actors: [man], pops: [cry] }), 5000, corner, { fps: FPS });
    expect(c.cleared).toBe(true);
    expect(c.params.pops[0]!.x).toBeGreaterThan(corner.x1);
    expect(c.params.actors[0]!.x).toBe(x);
    // Facing the other way, his pose is drawn into it: he is moved right of it.
    const facing = clearNarratorZone(scene({ actors: [{ ...man, flip: true }], pops: [cry] }), 5000, corner, { fps: FPS });
    expect(facing.params.actors[0]!.x - hw - s).toBeGreaterThanOrEqual(corner.x1 - 1e-9);
  });

  it('whoever it moves out of the corner pushes the next one on to the overlap rule, no further, and no one beyond (KI-769)', () => {
    const p = scene({ actors: [actor('a', 0.15), actor('b', 0.42), actor('c', 0.7)] });
    const c = clearNarratorZone(p, 5000, corner, { fps: FPS });
    expect(c.cleared).toBe(true);
    const [a, b, far] = c.params.actors.map((x) => x.x) as [number, number, number];
    const hw = halfWidth({ height: 0.58 });
    expect(a).toBeGreaterThanOrEqual(corner.x1 + hw - 1e-9);
    // b stood 0.27 from a, further than the rule asks: pushed on to the rule's least (its slack and rounding aside).
    const rule = 2 * hw - MAX_OVERLAP * 2 * hw;
    expect(b).toBeGreaterThan(0.42);
    expect(b - a).toBeGreaterThanOrEqual(rule - 0.003 - 1e-9);
    expect(b - a).toBeLessThanOrEqual(rule + 0.001 + 1e-9);
    // c, far enough on, stays.
    expect(far).toBe(0.7);
    expect(c.notes.join('; ')).toMatch(/2 actor\(s\) moved right of the narrator's corner/);
  });

  it('a camera that shows the whole set throughout is left as it is, and no note says it was eased', () => {
    // The camera already shows the whole set: it stays at 1, and only the people moved are noted.
    const p = scene({ actors: [0.08, 0.14, 0.2, 0.26].map((x, i) => actor(`a${i}`, x, 0.65)) });
    const c = clearNarratorZone(p, 5000, corner, { fps: FPS });
    expect(c.params.camera.keys).toEqual(p.camera.keys);
    expect(c.notes).toEqual(["4 actor(s) moved right of the narrator's corner"]);
  });

  it("four actors at the tallest still fit right of Say What?'s larger corner (SW-031: bigger and a bit off the screen)", () => {
    const big = narratorZone({ height: 0.42, scale: 1.4, bleed: { left: 0.1, below: 0.18 } }).reserved;
    const p = scene({ actors: [0.08, 0.14, 0.2, 0.26].map((x, i) => actor(`a${i}`, x, 0.65)) });
    const c = clearNarratorZone(p, 5000, big, { fps: FPS });
    expect(c.cleared).toBe(true);
    const xs = c.params.actors.map((a) => a.x);
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(big.x1 + halfWidth({ height: 0.65 }) - 1e-9);
    expect(Math.max(...xs) + halfWidth({ height: 0.65 })).toBeLessThanOrEqual(1);
    expect(cornerFrames(c.params, 5000, big, FPS, 'clear')).toEqual([]);
  });

  it('a cast too wide to stand right of the corner is not cleared: he steps aside for the scene', () => {
    const p = scene({ actors: [0.1, 0.3, 0.5, 0.7].map((x, i) => actor(`a${i}`, x, 0.65)) });
    const c = clearNarratorZone(p, 5000, corner, { fps: FPS, aspect: () => 1.6 });
    expect(c.cleared).toBe(false);
    expect(c.params).toBe(p);
    expect(c.notes[0]).toMatch(/do not fit right of the narrator's corner/);
  });

  it('a free prop resting in the corner is moved right of it; one riding a shape or flying through is left alone', () => {
    const p = scene({
      props: [
        { id: 'jug', sprite: 'cast/props/jug.png', height: 0.15, keys: [{ atMs: 0, x: 0.08, y: 0.875 }], arc: 0, zIndex: 2, placement: 'rests' },
        { id: 'stone', sprite: 'cast/props/stone.png', height: 0.08, keys: [{ atMs: 0, x: -0.1, y: 0.7 }, { atMs: 400, x: 0.6, y: 0.9 }], arc: 40, zIndex: 2, placement: 'moves' },
      ],
    });
    const c = clearNarratorZone(p, 5000, corner, { fps: FPS });
    expect(c.cleared).toBe(true);
    expect(c.params.props[0]!.keys[0]!.x).toBeGreaterThan(corner.x1);
    expect(c.params.props[1]).toEqual(p.props[1]);
  });

  it('the overlaps count frames where his corner meets a story face, a pop or a name label while he is on screen', () => {
    // A short figure whose face (the top 22%) reaches down into the corner.
    const params = scene({ actors: [actor('child', 0.1, 0.45, { label: 'Frau Troffea' })] });
    const scenes: NarratorScene[] = [{ id: 'a', shotKey: 'a', startMs: 0, endMs: 2000, template: 'stage', params }];
    expect(narratorOverlaps(scenes, [{ fromMs: 0, toMs: 2000 }], corner, FPS)).toBe(60);
    expect(narratorOverlaps(scenes, [{ fromMs: 1000, toMs: 2000 }], corner, FPS)).toBe(30);
    expect(narratorOverlaps(scenes, [], corner, FPS)).toBe(0);
    const cleared = clearNarratorZone(params, 2000, corner, { fps: FPS });
    expect(narratorOverlaps([{ ...scenes[0]!, params: cleared.params }], [{ fromMs: 0, toMs: 2000 }], corner, FPS)).toBe(0);
  });

  it('his halo where the corner of the set is near-black: its picture’s luma (else its colour’s) under the time-of-day tint', () => {
    const p = scene();
    expect(sceneHalo(p, new Map([['cast/sets/street.png', 20]]))).toBe(true);
    expect(sceneHalo(p, new Map([['cast/sets/street.png', 120]]))).toBe(false);
    // A dusk grade darkens a mid-grey corner under the line.
    expect(sceneHalo({ ...p, set: { ...p.set, tint: { colour: '#000000', opacity: 0.8 } } }, new Map([['cast/sets/street.png', 120]]))).toBe(true);
    // No picture measured: the set's colour.
    expect(colourLuma('#c8b89a')).toBeGreaterThan(100);
    expect(sceneHalo({ ...p, set: { colour: '#0a0a0a' } }, new Map())).toBe(true);
  });
});

describe('the mouth and the report', () => {
  it('one mouth level a frame of the whole video, at rest where nothing is metered; the count of frames open with no word', () => {
    expect(narratorMouth(null, [], 90)).toHaveLength(90);
    expect([...narratorMouth(null, [{ startMs: 0, endMs: 1000 }], 90)].every((l) => l === MOUTH_LEVEL.rest)).toBe(true);
    const levels = new Uint8Array(90).fill(MOUTH_LEVEL.closed);
    // Open over a word (0.2–0.8 s) and again at 2.5 s, a second after the last word: 10 frames off.
    levels.fill(MOUTH_LEVEL.open, 6, 24);
    levels.fill(MOUTH_LEVEL.open, 75, 85);
    const words = [{ startMs: 200, endMs: 800 }];
    expect(mouthOffFrames(levels, [{ fromMs: 0, toMs: 3000 }], words, FPS)).toBe(10);
    // Only while he is drawn.
    expect(mouthOffFrames(levels, [{ fromMs: 0, toMs: 2000 }], words, FPS)).toBe(0);
    // No word timings: not measured.
    expect(mouthOffFrames(levels, [{ fromMs: 0, toMs: 3000 }], [], FPS)).toBeNull();
  });

  it("the report's presenter section: the tally of the windows, every reason away (summing to awayMs), the profile's target and floor", () => {
    const p = plan();
    const r = presenterReport(p, NARRATOR, 60_000, 0, 3);
    expect(Object.keys(r.away).sort()).toEqual([...NARRATOR_AWAY_REASONS].sort());
    expect(Object.values(r.away).reduce((a, b) => a + b, 0)).toBe(r.awayMs);
    expect(r.onMs + r.awayMs).toBe(60_000);
    expect(r).toMatchObject({ target: 0.75, min: 0.6, overlaps: 0, mouthOffFrames: 3, coverage: 0.7833, onMs: 47_000, awayMs: 13_000 });
    // The runs tile the video in order: windows (no reason) and runs away (a reason each).
    let at = 0;
    for (const run of r.windows) {
      expect(run.fromMs).toBe(at);
      at = run.toMs;
    }
    expect(at).toBe(60_000);
    expect(r.windows.filter((x) => x.reason).map((x) => x.reason)).toEqual(['template', 'template', 'climax']);
    const check = presenterCheck(r, story, p);
    expect(check).toEqual({ name: 'presenter', ok: true, detail: 'on screen 78% of the story (target 75%, floor 60%); longest away 6.0 s (the climax); 0 overlap(s) of his corner with a face, a pop or a label' });
    expect(presenterCheck({ ...r, overlaps: 2 }, story, p).ok).toBe(false);
  });
});

describe('narrate: the Say What? fixture with the narrator on', () => {
  const sayWhat = ChannelStyleGuideContent.parse(NewChannelGuideContent.parse(sayWhatGuide()));
  const f = SAY_WHAT_FIXTURE;
  const empty: CastIndex = { characters: [], props: [], sets: [] };
  const castPlan = derivedCastPlan({ shots: f.shots, subjects: f.subjects, cast: empty, period: f.period, visual: visualPolicy(sayWhat.profile) });
  const planned = planScenes({ shots: f.shots, subjects: f.subjects, words: f.words, guide: sayWhat, cast: empty, plan: castPlan }, f.direction ? [f.direction] : []);
  const all = new Set(planned.scenes.flatMap((s) => [s.params, s.fallback?.params].flatMap((x) => (x ? spritesOf(RenderStageParams.parse(x)) : []))));
  const maxHold = sayWhat.pacing.maxStaticHoldMs;
  const build = () => buildScenes({ planned: planned.scenes, has: (path) => all.has(path), anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold, motion: 'cartoon', narrator: { height: NARRATOR.height } });
  const assemble = (scenes: readonly SpecScene[], narrator?: RenderNarrator) => assembleSpec({ scenes, shots: f.shots, words: f.words, title: f.title, width: 1280, height: 720, titleMs: 1000, ...(narrator ? { narrator } : {}) });

  it('without a narrator the build has no corners; with him, each shot is built with his corner clear (KI-760)', () => {
    const plain = buildScenes({ planned: planned.scenes, has: (path) => all.has(path), anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold, motion: 'cartoon' });
    const withCorners = build();
    expect(plain.corners).toBeUndefined();
    expect(withCorners.final.map((s) => [s.id, s.startMs, s.endMs, s.template])).toEqual(plain.final.map((s) => [s.id, s.startMs, s.endMs, s.template]));
    expect(withCorners.corners!.size).toBe(planned.scenes.filter((s) => s.template === 'stage').length);
    // The shot built is the one cleared, so the next shot of a place carries on from the cleared one.
    for (const s of withCorners.final) {
      const c = withCorners.corners!.get(s.id);
      if (c?.cleared) expect(s.params).toEqual(c.params);
    }
  });

  it('spec.narrator on the spec: windows at the cuts, the mouth one level a frame, no overlaps, the report and the check', () => {
    const built = build();
    const n = narrate({ final: built.final, stills: built.stills, reports: built.reports, corners: built.corners!, assemble, shots: f.shots, narrator: NARRATOR, files: presenterMascotFilesIn('mascot'), envelope: null, maxHold, motion: 'cartoon' });
    const spec = RenderSpec.parse(JSON.parse(JSON.stringify(n.assembled.spec)));
    expect(spec.narrator).toBeDefined();
    expect(spec.narrator!.files.master).toBe('mascot/mascot_front.svg');
    expect(decodeMouthLevels(spec.narrator!.mouth.levels).length).toBe(specFrames(spec));
    expect(n.report.overlaps).toBe(0);
    expect(n.report.mouthOffFrames).toBe(0);
    expect(n.check.name).toBe('presenter');
    expect(n.report.windows.at(-1)!.toMs).toBe(spec.durationMs);
    // Each window starts and ends at a cut (or the video's start or end).
    const cuts = new Set([0, spec.durationMs, ...spec.scenes.slice(1).map((s) => s.startMs)]);
    for (const w of spec.narrator!.windows) {
      expect(cuts.has(w.fromMs)).toBe(true);
      expect(cuts.has(w.toMs)).toBe(true);
    }
    // The scenes keep their ids and times; those he is on screen in are clear of his corner at every frame.
    expect(spec.scenes.map((s) => [s.id, s.startMs])).toEqual(assemble(built.final).spec.scenes.map((s) => [s.id, s.startMs]));
    for (const [i, s] of spec.scenes.entries()) {
      if (s.template !== 'stage' || n.plan.states[i] !== null) continue;
      expect(cornerFrames(RenderStageParams.parse(s.params), s.endMs - s.startMs, corner, FPS, 'clear'), s.id).toEqual([]);
    }
  });

  it('a shot offered with someone going by his corner (KI-822): played, with its note, wherever he steps aside for it, and the next shot opening with whoever stays', () => {
    const run = (b: ReturnType<typeof build>, asides: ReadonlyMap<string, CornerAside>, narrator = NARRATOR) =>
      narrate({ final: b.final, stills: b.stills, reports: b.reports, corners: b.corners!, asides, assemble, shots: f.shots, narrator, files: presenterMascotFilesIn('mascot'), envelope: null, maxHold, motion: 'cartoon' });
    const plain = run(build(), new Map());
    // He may be away for no time at all: no shot is stepped aside for (a required step-aside still is).
    const never = { ...NARRATOR, maxAwayMs: 1 };
    const plainNever = run(build(), new Map(), never);
    const replaces = "1 person(s) still here at the cut vanish at it: no way off just after it is clear of the people here and of the narrator's corner";
    // The next shot as it opens with whoever stayed: told apart here by its first person a little further right.
    const moved = (p: RenderStageParams): RenderStageParams => ({ ...p, actors: p.actors.map((a, k) => (k ? a : { ...a, x: a.x + 0.01 })) });
    // Each such shot as offered: someone more, popping away where they stand just after the cut. Its notes (two) stand
    // in for the two it replaces, where the first of them stood.
    const other = 'OTHER';
    const offered = (b: ReturnType<typeof build>, id: string, next?: string): CornerAside => {
      const p = b.final.find((s) => s.id === id)!.params as RenderStageParams;
      const who = p.actors[0]!;
      b.reports.find((r) => r.id === id)!.notes.push(replaces, other);
      return {
        params: { ...p, actors: [...p.actors, { ...who, id: `${who.id}-out`, enter: { atMs: 0, from: 'here' }, exit: { atMs: LEAVE_STEP_MS, to: 'none' } }] },
        notes: ['NOTE', 'NOTE 2'],
        replaces: [replaces, other],
        why: 'WHY',
        ...(next ? { next: { id: next, params: moved(b.final.find((s) => s.id === next)!.params as RenderStageParams), note: 'NEXT' } } : {}),
      };
    };
    const stage = plain.final.filter((s) => s.template === 'stage' && (s.params as RenderStageParams).actors.length).map((s) => s.id);
    let taken = 0;
    let kept = 0;
    for (const [id, narrator] of [...stage.map((x) => [x, NARRATOR] as const), ...stage.filter((x) => plainNever.plan.states[plainNever.assembled.spec.scenes.findIndex((y) => y.id === x)] === null).map((x) => [x, never] as const)]) {
      const b = build();
      const i = b.final.findIndex((x) => x.id === id);
      const next = b.final[i + 1]?.template === 'stage' ? b.final[i + 1]!.id : undefined;
      const aside = offered(b, id, next);
      const at = b.reports.find((r) => r.id === id)!.notes.indexOf(replaces);
      const n = run(b, new Map([[id, aside]]), narrator);
      const k = n.assembled.spec.scenes.findIndex((x) => x.id === id);
      const row = (x: string) => b.reports.find((r) => r.id === x)!.notes;
      const played = (x: string) => n.final.find((y) => y.id === x)!.params;
      if (n.plan.states[k] === null) {
        // Not taken: he stays, the shot plays as built, and its note still says they vanish at the cut.
        kept++;
        expect(played(id)).toEqual((narrator === never ? plainNever : plain).final.find((x) => x.id === id)!.params);
        expect(row(id)).toContain(replaces);
        expect(row(id)).toContain(other);
        expect(row(id)).not.toContain('NOTE');
        if (next) expect(row(next)).not.toContain('NEXT');
        continue;
      }
      // Taken (or away for it already): the shot as offered, its note in place of the vanish one, and the next shot
      // opening as offered.
      taken++;
      expect(played(id)).toEqual(aside.params);
      expect(row(id)).toContain('NOTE');
      expect(row(id).slice(at, at + 2)).toEqual(['NOTE', 'NOTE 2']);
      expect(row(id)).not.toContain(replaces);
      expect(row(id)).not.toContain(other);
      if (plain.plan.states[k] === null) expect(row(id)).toContain('the narrator steps aside: WHY');
      if (next) {
        expect(played(next)).toEqual(aside.next!.params);
        expect(row(next)).toContain('NEXT');
      }
    }
    expect(taken).toBeGreaterThan(0);
    expect(kept).toBeGreaterThan(0);
  });

  it('a shot offered as played with him on all the same (KI-884): where he stays on, played so, the cut into it and the one into the next it names dipping through black', () => {
    const run = (b: ReturnType<typeof build>, asides: ReadonlyMap<string, CornerAside>, narrator = NARRATOR) =>
      narrate({ final: b.final, stills: b.stills, reports: b.reports, corners: b.corners!, asides, assemble, shots: f.shots, narrator, files: presenterMascotFilesIn('mascot'), envelope: null, maxHold, motion: 'cartoon' });
    const plain = run(build(), new Map());
    // He may be away for no time at all: no shot is stepped aside for (a required step-aside still is).
    const never = { ...NARRATOR, maxAwayMs: 1 };
    const replaces = "1 person(s) still pop up from nothing where they stand: no way on clear of the narrator's corner (KI-827)";
    const other = 'OTHER';
    // Told apart from the shot as built by its first person a little further right.
    const moved = (p: RenderStageParams, by: number): RenderStageParams => ({ ...p, actors: p.actors.map((a, k) => (k ? a : { ...a, x: a.x + by })) });
    const offered = (b: ReturnType<typeof build>, id: string, next?: string): CornerAside => {
      const p = b.final.find((s) => s.id === id)!.params as RenderStageParams;
      b.reports.find((r) => r.id === id)!.notes.push(replaces, other);
      return {
        params: moved(p, 0.01),
        notes: ['NOTE'],
        replaces: [replaces, other],
        why: 'WHY',
        stay: { params: moved(p, 0.002), notes: ['STAY', 'STAY 2'], replaces: [replaces], dips: true, ...(next ? { dipsNext: next } : {}) },
      };
    };
    const dipNote = (id: string) => `the cut into it dips through black, a move in time: someone in ${id} with no other way off clear of the narrator's corner stays to its end, he on there (KI-884)`;
    const stage = plain.final.filter((s) => s.template === 'stage' && (s.params as RenderStageParams).actors.length).map((s) => s.id);
    let stayed = 0;
    let taken = 0;
    for (const [id, narrator] of [...stage.map((x) => [x, NARRATOR] as const), ...stage.map((x) => [x, never] as const)]) {
      const b = build();
      const i = b.final.findIndex((x) => x.id === id);
      const next = b.final[i + 1]?.template === 'stage' && !b.final[i + 1]!.transitionIn ? b.final[i + 1]!.id : undefined;
      const aside = offered(b, id, next);
      const at = b.reports.find((r) => r.id === id)!.notes.indexOf(replaces);
      const n = run(b, new Map([[id, aside]]), narrator);
      const k = n.assembled.spec.scenes.findIndex((x) => x.id === id);
      const row = (x: string) => b.reports.find((r) => r.id === x)!.notes;
      const scene = (x: string) => n.final.find((y) => y.id === x)!;
      if (n.plan.states[k] === null) {
        // He stays on: the play for then, the cut into it dipping, its notes in place of the ones it replaces, where
        // the first of them stood; the others kept.
        stayed++;
        expect(scene(id).params).toEqual(aside.stay!.params);
        expect(scene(id).transitionIn).toBe('dip');
        expect(n.assembled.spec.scenes[k]!.transitionIn).toBe('dip');
        // The title card cuts out whatever follows it (the first shot then fades in from black).
        if (n.assembled.spec.scenes[k - 1]!.id !== 'title') expect(n.assembled.spec.scenes[k - 1]!.transitionOut).toBe('dip');
        expect(row(id).slice(at, at + 2)).toEqual(['STAY', 'STAY 2']);
        expect(row(id)).not.toContain(replaces);
        expect(row(id)).toContain(other);
        expect(row(id)).not.toContain('NOTE');
        if (next) {
          expect(scene(next).transitionIn).toBe('dip');
          expect(n.assembled.spec.scenes[k]!.transitionOut).toBe('dip');
          expect(row(next)).toContain(dipNote(id));
        }
        continue;
      }
      // He steps aside for it: the step aside's play, no dip of its own, nothing said of one.
      taken++;
      expect(scene(id).params).toEqual(aside.params);
      expect(scene(id).transitionIn).toBe(plain.final.find((x) => x.id === id)!.transitionIn);
      expect(row(id)).toContain('NOTE');
      expect(row(id)).not.toContain('STAY');
      if (next) {
        expect(scene(next).transitionIn).toBeUndefined();
        expect(row(next)).not.toContain(dipNote(id));
      }
    }
    expect(stayed).toBeGreaterThan(0);
    expect(taken).toBeGreaterThan(0);
  });

  it("bigger and a bit off the screen (Say What?'s v6 narrator, SW-031): the spec carries his scale and bleed, and the story keeps clear of his larger corner", () => {
    const own = sayWhat.profile.visual.narrator!;
    expect(own).toMatchObject({ height: 0.42, scale: 1.4, bleed: { left: 0.1, below: 0.18 } });
    const big = narratorZone(own, 1280 / 720).reserved;
    expect(big.x1).toBeGreaterThan(corner.x1);
    expect(big.y0).toBeLessThan(corner.y0);
    expect(clearOfCornerX(own)).toBe(0.33);
    const built = buildScenes({ planned: planned.scenes, has: (path) => all.has(path), anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold, motion: 'cartoon', narrator: { ...own, aspect: 1280 / 720 } });
    const n = narrate({ final: built.final, stills: built.stills, reports: built.reports, corners: built.corners!, assemble, shots: f.shots, narrator: own, files: presenterMascotFilesIn('mascot'), envelope: null, maxHold, motion: 'cartoon' });
    const spec = RenderSpec.parse(JSON.parse(JSON.stringify(n.assembled.spec)));
    expect(spec.narrator).toMatchObject({ height: 0.42, scale: 1.4, bleed: { left: 0.1, below: 0.18 } });
    expect(n.report.overlaps).toBe(0);
    let on = 0;
    for (const [i, s] of spec.scenes.entries()) {
      if (s.template !== 'stage' || n.plan.states[i] !== null) continue;
      on++;
      expect(cornerFrames(RenderStageParams.parse(s.params), s.endMs - s.startMs, big, FPS, 'clear'), s.id).toEqual([]);
    }
    expect(on).toBeGreaterThan(0);
    // Without the scale and the bleed the spec's narrator has neither, and its corner is the one he always had.
    expect(narrate({ final: build().final, stills: build().stills, reports: build().reports, corners: build().corners!, assemble, shots: f.shots, narrator: NARRATOR, files: presenterMascotFilesIn('mascot'), envelope: null, maxHold, motion: 'cartoon' }).assembled.spec.narrator).not.toHaveProperty('scale');
  });
});

describe("the prompts' narrator sentences (only where the profile has a narrator)", () => {
  // Say What?'s guide without the narrator (its channel file has him since PRES-6), and with him.
  const canonical = ChannelStyleGuideContent.parse(NewChannelGuideContent.parse(sayWhatGuide()));
  const { narrator: _narrator, ...plain } = canonical.profile.visual;
  const sayWhat = { ...canonical, profile: { ...canonical.profile, visual: plain } };
  const narrated = { ...sayWhat, profile: { ...sayWhat.profile, visual: { ...sayWhat.profile.visual, narrator: NARRATOR } } };

  it('the look judge is told he is intended, and to start an issue about him with NARRATOR: (prompt version bumped)', () => {
    expect(LOOK_PROMPT_VERSION).toBe('animation-look-judge-1.11-2026-12-11');
    const p = lookSystemPrompt(narrated, true);
    expect(p).toContain(`- ${NARRATOR_LOOK_LINE}`);
    // His own red question mark is his art, never floating words (PILOT-FIX-6).
    expect(NARRATOR_LOOK_LINE).toBe(
      "A small cartoon narrator (a retro TV with a face, drawn from approved vector art) stands in the bottom-left corner of story scenes. He is intended: never mark styleMatch, onBrief or composition down for him and never ask to remove or move him. If he covers a story character's face, a text pop or the object the scene is about, write that issue starting with 'NARRATOR:'. His red question mark (beside his antenna in his reading pose, and on his hoodie) is his own, part of his approved art: it is never floating words (never a 'WORDS:' issue) and never a reason to mark a scene down; never ask to remove or move it.",
    );
    // Without a narrator the prompt is what it was, word for word.
    expect(lookSystemPrompt(sayWhat, true)).toBe(p.replace(`- ${NARRATOR_LOOK_LINE}\n`, ''));
    expect(lookSystemPrompt(sayWhat, true)).not.toContain('NARRATOR');
    expect(lookSystemPrompt(historyEconomicsGuide('2026-12-01T00:00:00.000Z'), true)).not.toContain('narrator');
  });

  it('the choreographer keeps the left fifth free below the shoulders, people, props and text right of his corner, x 0.30 (prompt version bumped; x 0.27 before his corner held his art\'s reach)', () => {
    expect(CHOREOGRAPHY_PROMPT_VERSION).toBe('animation-choreography-2.11-2026-12-11');
    const p = choreographySystemPrompt(narrated);
    expect(p).toContain('never appears in these scenes as a character, nor any character, pose or prop that looks like it: the renderer draws it small in the bottom-left corner as the narrator, so keep the left fifth of the frame below the shoulders free: people, props and text stand right of x 0.30 (code moves them if not).');
    expect(p).not.toContain('it has its own segments.');
    const plain = choreographySystemPrompt(sayWhat);
    expect(plain).toContain('never appears in these scenes, nor any character, pose or prop that looks like it: it has its own segments.');
    expect(plain).not.toContain('x 0.30');
  });

  it("Say What?'s v6 narrator, bigger and past the frame's edges (SW-031): the choreographer keeps x 0.33 clear, the look judge is told the crop is intended", () => {
    const framed = { ...sayWhat, profile: { ...sayWhat.profile, visual: { ...sayWhat.profile.visual, narrator: canonical.profile.visual.narrator! } } };
    expect(framed.profile.visual.narrator.bleed).toBeDefined();
    expect(choreographySystemPrompt(framed)).toContain('people, props and text stand right of x 0.33 (code moves them if not).');
    const look = lookSystemPrompt(framed, true);
    // His line reads his actual corner (KI-357): the framed corner and x 0.33, as the choreographer is told; never "small".
    const line = narratorLookLine(framed.profile.visual.narrator);
    expect(line).toBe(
      "A cartoon narrator (a retro TV with a face, drawn from approved vector art) stands in the bottom-left corner of story scenes, in the frame's left 0.24 below y 0.45; the story's people, props and words stand right of x 0.33. He is intended: never mark styleMatch, onBrief or composition down for him and never ask to remove or move him. If he covers a story character's face, a text pop or the object the scene is about, write that issue starting with 'NARRATOR:'. His red question mark (beside his antenna in his reading pose, and on his hoodie) is his own, part of his approved art: it is never floating words (never a 'WORDS:' issue) and never a reason to mark a scene down; never ask to remove or move it.",
    );
    expect(look).toContain(`- ${line} ${NARRATOR_LOOK_BLEED}\n`);
    expect(look).not.toContain(NARRATOR_LOOK_LINE);
    // A narrator without a scale or a bleed keeps the fixed line, byte for byte.
    expect(narratorLookLine(narrated.profile.visual.narrator!)).toBe(NARRATOR_LOOK_LINE);
    expect(narratorLookLine({ height: 0.42 })).toBe(NARRATOR_LOOK_LINE);
    expect(NARRATOR_LOOK_BLEED).toBe("He is drawn larger and cut off by the frame's bottom and left edges on purpose, leaning in from the corner: never a cropping fault.");
    // Without a bleed the line is the one it was.
    expect(lookSystemPrompt(narrated, true)).not.toContain(NARRATOR_LOOK_BLEED);
  });
});
