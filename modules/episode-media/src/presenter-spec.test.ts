import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  CARTOON_RENDER_STYLE,
  CONNECTIVE_BOUNDARY,
  MOUTH_LEVEL,
  NARRATOR_LIMITS,
  NARRATOR_TIMING,
  RenderSpec,
  captionBlock,
  captionLift,
  decodeMouthLevels,
  narratorZone,
  presenterIssues,
  presenterMascotFilesIn,
  type RenderClipParams,
  type RenderPresenterParams,
} from '@docengine/core';
import { SAY_WHAT_CAPTION_LOOK, SAY_WHAT_NARRATOR, SAY_WHAT_NARRATOR_LIVING } from '@docengine/channel';
import { HALO, LIVELY_MOUTH_RULE, MOUTH_RULE, shiftTimings, specFrames, timedMouthLevels, type LoudnessEnvelope } from '@docengine/render';
import { framePartCharacters } from './frame-render.ts';
import {
  CLIP_VIGNETTE,
  CONNECTIVE_TIMING,
  FRAME_RENDER_VERSION,
  FRAME_FIX_DIRECTIVES,
  FRAME_PUBLIC,
  LOWER_THIRD_TEXT,
  MAX_DRY_JOIN_MS,
  MIN_TAIL_MS,
  NARRATED_FRAME_RENDER_VERSION,
  PRESENTER_SETS,
  UNNARRATED_FRAME_RENDER_VERSION,
  buildColdOpenSpec,
  buildPresenterSpec,
  clipVignetteLight,
  coldOpenHalo,
  coldOpenNarratorOf,
  coldOpenSceneSpans,
  coldOpenSettlesMs,
  coldOpenWindows,
  connectiveTailMs,
  frameRenderVersionOf,
  dryTailMs,
  lowerThirdOf,
  lowerThirdSpan,
  lowerThirdWith,
  parseFrameFixes,
  presenterMouthLevels,
  presenterSegmentMs,
  presenterSetSpec,
  presenterTrack,
  type FrameBlockTiming,
  type PartNarration,
  type SegmentMouth,
} from './presenter-spec.ts';

const FRAME_MS = 1000 / MOUTH_RULE.fps;
const common = { style: CARTOON_RENDER_STYLE, width: 1920, height: 1080 };

/**
 * A narration's loudness on a segment's clock, one block per frame: silence,
 * then speech (amplitude 0.3) over each word's frames, with `dips`
 * (segment-clock ms ranges) at a tenth of that (voiced, but a dip).
 */
function envelopeOf(totalMs: number, words: readonly { startMs: number; endMs: number }[], dips: readonly [number, number][] = []): LoudnessEnvelope {
  const frames = Math.ceil(totalMs / FRAME_MS);
  const energies = new Float64Array(frames);
  for (let f = 0; f < frames; f++) {
    const t = (f + 0.5) * FRAME_MS;
    const speaking = words.some((w) => t >= w.startMs && t < w.endMs);
    const dipped = dips.some(([a, b]) => t >= a && t < b);
    const amp = speaking ? (dipped ? 0.03 : 0.3) : 0;
    energies[f] = amp * amp;
  }
  return { energies, blockMs: FRAME_MS };
}

const presenterOf = (spec: RenderSpec, i = 0) => spec.scenes[i]!.params as RenderPresenterParams;

describe('parseFrameFixes', () => {
  it('reads the directions a visual fix gives, and keeps the rest as unapplied', () => {
    const { overrides, unapplied } = parseFrameFixes([
      'Backdrop: archive\nExpression: Thinking',
      'pose = shrug laugh; darken: 0.9; blur: 4',
      'lower third: "STORY 2 OF 4" · "The Great Molasses Flood"',
      'Make it more exciting',
    ]);
    expect(overrides).toEqual({
      backdrop: 'archive',
      expression: 'thinking',
      pose: 'shrug_laugh',
      darken: 0.6,
      blurPx: 4,
      lowerThird: { kicker: 'STORY 2 OF 4', title: 'The Great Molasses Flood' },
    });
    expect(unapplied).toEqual(['Make it more exciting']);
    expect(parseFrameFixes(['lower third: none', 'placement: centre']).overrides).toEqual({ lowerThird: null, placement: 'center' });
    // An unknown value applies nothing.
    expect(parseFrameFixes(['expression: furious'])).toEqual({ overrides: {}, unapplied: ['expression: furious'] });
  });

  it("never puts a reviewer's or a judge's prose on screen: on-screen text is taken only from its quoted form", () => {
    // A finding that happens to start with the words "Lower third:" is a finding, not a title.
    for (const prose of [
      'Lower third: unreadable against the bright backdrop, please fix',
      'lower third title: is misspelt',
      'lower third kicker: should say STORY 2 OF 3',
      "Lower third: 'Story 2 of 3' is cut off at the right edge",
      'lower third: STORY 2 OF 4 · The Great Molasses Flood',
      'lower third: "STORY 2 OF 4" is wrong, it should read "STORY 2 OF 3"',
      'lower third title: "The Great" Molasses Flood',
      'lower third title: ""',
    ])
      expect(parseFrameFixes([prose]), prose).toEqual({ overrides: {}, unapplied: [prose] });

    // The quoted forms (straight or curly double quotes), whole.
    expect(parseFrameFixes(['lower third title: "The Great Molasses Flood"']).overrides).toEqual({ lowerThirdTitle: 'The Great Molasses Flood' });
    expect(parseFrameFixes(['Lower Third Kicker = “STORY 2 OF 3”']).overrides).toEqual({ lowerThirdKicker: 'STORY 2 OF 3' });
    expect(parseFrameFixes(['lower third: "Tulips · A Crash"']).overrides).toEqual({ lowerThird: { kicker: '', title: 'Tulips · A Crash' } });
    expect(parseFrameFixes(['lower third: “COMING UP” | “The Tulip Crash”'])).toEqual({ overrides: { lowerThird: { kicker: 'COMING UP', title: 'The Tulip Crash' } }, unapplied: [] });

    // Bounded to what the lower third shows: longer text is refused, never cut off on screen.
    const title = 'T'.repeat(LOWER_THIRD_TEXT.title);
    expect(parseFrameFixes([`lower third title: "${title}"`]).overrides).toEqual({ lowerThirdTitle: title });
    expect(parseFrameFixes([`lower third title: "${title}x"`])).toEqual({ overrides: {}, unapplied: [`lower third title: "${title}x"`] });
    expect(parseFrameFixes([`lower third kicker: "${'K'.repeat(LOWER_THIRD_TEXT.kicker + 1)}"`]).overrides).toEqual({});
    expect(LOWER_THIRD_TEXT).toEqual({ kicker: 60, title: 120 });

    // A fix whose text is refused is reported even when another of its directions was applied.
    const mixed = 'expression: excited; lower third: make it readable';
    expect(parseFrameFixes([mixed])).toEqual({ overrides: { expression: 'excited' }, unapplied: [mixed] });
    expect(FRAME_FIX_DIRECTIVES.filter((d) => d.startsWith('lower third'))).toEqual(['lower third: "<kicker>" · "<title>" | "<title>" | none', 'lower third kicker: "<text>"', 'lower third title: "<text>"']);
  });

  it("describes the studio for the channel it is painted for, in the profile's own words, and names no subject otherwise", () => {
    const profile = (descriptor: string) => ({ identity: { descriptor } });
    expect(PRESENTER_SETS.studio.description.startsWith("A cosy illustrated presenter's studio: a warm desk area")).toBe(true);
    expect(presenterSetSpec('studio', profile('cut-out cartoon history channel'))).toEqual({
      key: 'presenter-studio',
      name: "The presenter's studio",
      description: PRESENTER_SETS.studio.description.replace("studio:", 'studio for a cut-out cartoon history channel:'),
    });
    expect(presenterSetSpec('studio', profile('illustrated science channel.')).description.startsWith("A cosy illustrated presenter's studio for an illustrated science channel: ")).toBe(true);
    expect(presenterSetSpec('studio', profile(' ')).description).toBe(PRESENTER_SETS.studio.description);
    // A descriptor that begins with an article gets one article, not two.
    expect(presenterSetSpec('studio', profile('a curiosity history channel.')).description.startsWith("A cosy illustrated presenter's studio for a curiosity history channel: ")).toBe(true);
    expect(presenterSetSpec('studio', profile('The illustrated science channel')).description.startsWith("A cosy illustrated presenter's studio for an illustrated science channel: ")).toBe(true);
    expect(presenterSetSpec('studio', profile('An odd-history channel')).description.startsWith("A cosy illustrated presenter's studio for an odd-history channel: ")).toBe(true);
    // The other sets name no subject, whatever the channel.
    expect(presenterSetSpec('archive', profile('cut-out cartoon history channel'))).toEqual({ key: 'presenter-archive', name: 'The archive', description: PRESENTER_SETS.archive.description });
    for (const set of Object.values(PRESENTER_SETS)) expect(set.description).not.toMatch(/history|curiosity/i);
  });

  it('changes the lower third as a fix says', () => {
    const base = { kicker: 'STORY 1 OF 3', title: 'The Tulip Crash' };
    expect(lowerThirdWith(base, {})).toEqual(base);
    expect(lowerThirdWith(base, { lowerThird: null })).toBeNull();
    expect(lowerThirdWith(base, { lowerThirdTitle: 'Tulips' })).toEqual({ kicker: 'STORY 1 OF 3', title: 'Tulips' });
    expect(lowerThirdWith(null, { lowerThird: { kicker: '', title: 'Only a title' } })).toBeNull();
    expect(lowerThirdOf('INTRO', { channelName: 'Say What?', tagline: 'That Actually Happened.', theme: 'Panics' })).toEqual({ kicker: 'SAY WHAT?', title: 'That Actually Happened.' });
    expect(lowerThirdOf('TRANSITION', { channelName: 'Say What?', tagline: null, theme: 'Panics', story: { index: 2, count: 4, title: 'The Tulip Crash' } })).toEqual({ kicker: 'STORY 2 OF 4', title: 'The Tulip Crash' });
    expect(lowerThirdOf('CONCLUSION', { channelName: 'Say What?', tagline: null, theme: 'Panics' })).toBeNull();
  });
});

describe('presenterTrack', () => {
  const blocks: FrameBlockTiming[] = [
    { key: 'T1-B1', startMs: 10_000, endMs: 11_000, presenter: { expression: 'excited', pose: 'presenting' } },
    { key: 'T1-B2', startMs: 11_000, endMs: 12_000, presenter: { expression: 'excited', pose: 'presenting' } },
    { key: 'T1-B3', startMs: 12_000, endMs: 13_000, presenter: null },
    { key: 'T1-B4', startMs: 13_000, endMs: 14_000, presenter: { expression: 'thinking', pose: 'investigating' } },
  ];
  const toScene = (ms: number) => ms - 10_000 + 400;

  it('holds each block’s direction from its start, first from 0, repeats dropped, strictly in time order', () => {
    expect(presenterTrack(blocks, toScene, 5_000)).toEqual([
      { fromMs: 0, expression: 'excited', pose: 'presenting' },
      { fromMs: 3_400, expression: 'thinking', pose: 'investigating' },
    ]);
  });

  it('applies a fix’s expression and pose to every beat, and ends inside the scene', () => {
    expect(presenterTrack(blocks, toScene, 5_000, { expression: 'skeptical' })).toEqual([
      { fromMs: 0, expression: 'skeptical', pose: 'presenting' },
      { fromMs: 3_400, expression: 'skeptical', pose: 'investigating' },
    ]);
    // A beat at or past the scene's end is not kept.
    expect(presenterTrack(blocks, toScene, 3_400)).toEqual([{ fromMs: 0, expression: 'excited', pose: 'presenting' }]);
    expect(presenterTrack([], toScene, 1_000)).toEqual([{ fromMs: 0, expression: 'default', pose: 'presenting' }]);
  });
});

describe('lowerThirdSpan', () => {
  it('ends before the dip to black and is on screen at least the minimum, or not at all', () => {
    expect(lowerThirdSpan(1_000, 10_000)).toEqual({ fromMs: 1_000, toMs: 5_500 });
    const tight = lowerThirdSpan(1_000, 2_000)!;
    expect(tight.toMs).toBe(2_000 - CONNECTIVE_BOUNDARY.dipOutMs - 200);
    expect(tight.toMs - tight.fromMs).toBeGreaterThanOrEqual(1_000);
    expect(lowerThirdSpan(0, 1_200)).toBeNull();
  });
});

/** A transition's narration: its two blocks start `atMs` into the frame narration. */
function transitionNarration(atMs: number): PartNarration {
  const words = [
    { startMs: atMs + 0, endMs: atMs + 400 },
    // Joined to the first word: no silence between them, only the loudness dip at the join.
    { startMs: atMs + 400, endMs: atMs + 1_000 },
    { startMs: atMs + 1_100, endMs: atMs + 1_500 },
    { startMs: atMs + 2_400, endMs: atMs + 2_900 },
  ];
  return {
    startMs: atMs,
    endMs: atMs + 2_900,
    blocks: [
      { key: 'T2-B1', startMs: atMs, endMs: atMs + 1_500, presenter: { expression: 'excited', pose: 'presenting' } },
      { key: 'T2-B2', startMs: atMs + 2_400, endMs: atMs + 2_900, presenter: { expression: 'thinking', pose: 'investigating' } },
    ],
    timings: { words, characters: null },
  };
}

describe('a dry join', () => {
  it('shortens a tail nothing is heard under until it and the next lead-in fit 1.2 s; a tail with music to its end is left', () => {
    expect([MAX_DRY_JOIN_MS, MIN_TAIL_MS]).toEqual([1200, 500]);
    expect((['COLD_OPEN', 'INTRO', 'TRANSITION', 'CONCLUSION'] as const).map(connectiveTailMs)).toEqual([1500, 1500, 1500, 700]);
    const lead = CONNECTIVE_TIMING.leadMs;
    // The cold open's closing beat before the introduction's lead-in, no music: 1.5 s + 0.4 s becomes 0.8 s + 0.4 s.
    expect(dryTailMs({ tailMs: 1500, durationMs: 9_900, soundEndMs: 8_400, nextLeadMs: lead })).toBe(800);
    // Before a story whose narration starts at once: 1.2 s.
    expect(dryTailMs({ tailMs: 1500, durationMs: 9_900, soundEndMs: 8_400, nextLeadMs: 0 })).toBe(1200);
    // Music to the segment's end, or to within what the join allows: as it is.
    expect(dryTailMs({ tailMs: 1500, durationMs: 9_900, soundEndMs: 9_900, nextLeadMs: lead })).toBe(1500);
    expect(dryTailMs({ tailMs: 1500, durationMs: 9_900, soundEndMs: 9_100, nextLeadMs: lead })).toBe(1500);
    // A cue that ends early leaves part of the tail dry: only the excess goes.
    expect(dryTailMs({ tailMs: 1500, durationMs: 9_900, soundEndMs: 8_900, nextLeadMs: lead })).toBe(1300);
    // Never under the least a tail can be, and a tail already that short is not lengthened.
    expect(dryTailMs({ tailMs: 1500, durationMs: 9_900, soundEndMs: 8_400, nextLeadMs: 2_000 })).toBe(MIN_TAIL_MS);
    expect(dryTailMs({ tailMs: 300, durationMs: 8_700, soundEndMs: 8_400, nextLeadMs: 2_000 })).toBe(300);
  });

  it('builds the segment with the shortened tail: the presenter scene, and the cold open\'s closing beat', () => {
    const narration = transitionNarration(61_000);
    const lead = CONNECTIVE_TIMING.leadMs;
    expect(presenterSegmentMs('TRANSITION', narration, 800)).toBe(lead + 2_900 + 800);
    const durationMs = presenterSegmentMs('INTRO', narration, 800);
    const built = buildPresenterSpec({ ...common, role: 'INTRO', segmentKey: 'INTRO', narration, envelope: envelopeOf(durationMs, []), backdrop: { image: FRAME_PUBLIC.backdrop('presenter-studio'), darken: 0, blurPx: 0 }, lowerThird: null, tailMs: 800 });
    expect([built.durationMs, built.spec.durationMs, built.spec.scenes[0]!.endMs]).toEqual([durationMs, durationMs, durationMs]);
    expect(presenterIssues(presenterOf(built.spec), built.durationMs)).toEqual([]);

    const own = coldOpenSceneSpans(narration);
    const short = coldOpenSceneSpans(narration, 800);
    expect(short.spans).toEqual(own.spans);
    expect([own.closer.endMs - own.closer.startMs, short.closer.endMs - short.closer.startMs]).toEqual([CONNECTIVE_TIMING.closerMs, 800]);
    const cold = buildColdOpenSpec({ ...common, segmentKey: 'COLD_OPEN', narration, envelope: envelopeOf(short.closer.endMs, []), clips: new Map(), backdrop: { image: FRAME_PUBLIC.backdrop('presenter-studio'), darken: 0, blurPx: 0 }, tailMs: 800 });
    expect(cold.durationMs).toBe(short.closer.endMs);
    const closer = cold.spec.scenes.at(-1)!;
    expect([closer.id, closer.endMs - closer.startMs]).toEqual(['COLD_OPEN-logo', 800]);
    expect(RenderSpec.safeParse(cold.spec).success).toBe(true);
  });
});

describe('buildPresenterSpec', () => {
  const lead = CONNECTIVE_TIMING.leadMs;

  it('is one presenter scene over the part, with its own fade in and dip to black and no captions', () => {
    const narration = transitionNarration(61_000);
    const durationMs = presenterSegmentMs('TRANSITION', narration);
    const envelope = envelopeOf(durationMs, shiftTimings(narration.timings, lead - 61_000).words);
    const built = buildPresenterSpec({
      ...common,
      role: 'TRANSITION',
      segmentKey: 'T2',
      narration,
      envelope,
      backdrop: { image: FRAME_PUBLIC.still('T2'), darken: 0.4, blurPx: 8 },
      lowerThird: { kicker: 'STORY 2 OF 4', title: 'The Tulip Crash' },
    });
    expect(built.durationMs).toBe(lead + 2_900 + CONNECTIVE_TIMING.stingTailMs);
    expect(built.offsetMs).toBe(lead - 61_000);
    expect(built.words[0]).toEqual({ startMs: lead, endMs: lead + 400 });
    const spec = RenderSpec.parse(built.spec);
    expect(spec.boundary).toEqual(CONNECTIVE_BOUNDARY);
    expect(spec.captions).toBeUndefined();
    expect(spec.audio).toEqual({ narration: 'narration/T2.wav' });
    expect(spec.scenes).toHaveLength(1);
    expect(spec.scenes[0]).toMatchObject({ id: 'T2', startMs: 0, endMs: built.durationMs, template: 'presenter', transitionIn: 'cut', transitionOut: 'cut' });
    const p = presenterOf(spec);
    expect(presenterIssues(p, built.durationMs)).toEqual([]);
    expect(p.backdrop).toEqual({ image: 'stills/T2.png', darken: 0.4, blurPx: 8 });
    expect(p.mascot.master).toBe('mascot/mascot_front.svg');
    expect(p.mascot.mouths.default_half).toBe('mascot/mouths/default_half.svg');
    expect(p.track).toEqual([
      { fromMs: 0, expression: 'excited', pose: 'presenting' },
      { fromMs: lead + 2_400, expression: 'thinking', pose: 'investigating' },
    ]);
    // In after the first words; out before the dip to black (the hold would run past it).
    expect(p.lowerThird).toEqual({ kicker: 'STORY 2 OF 4', title: 'The Tulip Crash', fromMs: lead + CONNECTIVE_TIMING.lowerThirdInMs, toMs: built.durationMs - CONNECTIVE_BOUNDARY.dipOutMs - 200 });
    expect(p.sting).toBeUndefined();
    expect(decodeMouthLevels(p.mouth.levels)).toHaveLength(Math.round((built.durationMs * 30) / 1000));
  });

  it("lifts the lower third above the episode's burned-in captions (SW-041), and only then", () => {
    const narration = transitionNarration(61_000);
    const durationMs = presenterSegmentMs('TRANSITION', narration);
    const input = {
      ...common,
      role: 'TRANSITION' as const,
      segmentKey: 'T2',
      narration,
      envelope: envelopeOf(durationMs, shiftTimings(narration.timings, lead - 61_000).words),
      backdrop: { image: FRAME_PUBLIC.still('T2'), darken: 0.4, blurPx: 8 },
      lowerThird: { kicker: 'STORY 2 OF 4', title: 'The Tulip Crash' },
    };
    const lift = captionLift(SAY_WHAT_CAPTION_LOOK);
    // Above the band with two lines on screen: the bar ends at 0.698 of the height, the captions' top is at 0.714.
    expect(lift).toBe(0.302);
    expect(1 - lift).toBeLessThan(captionBlock(SAY_WHAT_CAPTION_LOOK).y0);
    const lifted = presenterOf(RenderSpec.parse(buildPresenterSpec({ ...input, captionLift: lift }).spec));
    expect(lifted.lowerThird).toMatchObject({ kicker: 'STORY 2 OF 4', bottom: lift });
    // Without a look the spec is as it was, byte for byte.
    const before = buildPresenterSpec(input);
    expect(presenterOf(RenderSpec.parse(before.spec)).lowerThird).not.toHaveProperty('bottom');
    expect(JSON.stringify({ ...lifted, lowerThird: { ...lifted.lowerThird, bottom: undefined } })).toBe(JSON.stringify(presenterOf(before.spec)));
  });

  it('applies a fix: another set, a face, no lower third', () => {
    const narration = transitionNarration(0);
    const built = buildPresenterSpec({
      ...common,
      role: 'INTRO',
      segmentKey: 'INTRO',
      narration,
      envelope: envelopeOf(5_000, []),
      backdrop: { image: FRAME_PUBLIC.backdrop('presenter-archive'), darken: 0, blurPx: 0 },
      lowerThird: { kicker: 'SAY WHAT?', title: 'That Actually Happened.' },
      overrides: parseFrameFixes(['expression: shocked; lower third: none; darken: 0.2; placement: right']).overrides,
    });
    const p = presenterOf(built.spec);
    expect(p.track.every((b) => b.expression === 'shocked')).toBe(true);
    expect(p.lowerThird).toBeUndefined();
    expect(p.backdrop).toEqual({ image: 'backdrops/presenter-archive.png', darken: 0.2, blurPx: 0 });
    expect(p.placement).toBe('right');
  });

  // SW-014: the mouth reads the segment's own narration with the part's own words, moved onto the segment's clock.
  it('moves the mouth with its own words when the part starts well into the frame narration', () => {
    const at = 61_000;
    const narration = transitionNarration(at);
    const offsetMs = lead - at;
    const durationMs = presenterSegmentMs('TRANSITION', narration);
    const onSegment = shiftTimings(narration.timings, offsetMs);
    // The segment's narration: silent for the lead, the words, a one-frame dip at the join of the first two words
    // (lead + 400 ms) and a two-frame dip inside the second word (lead + 700 to 767 ms).
    const envelope = envelopeOf(durationMs, onSegment.words, [
      [lead + 400 - FRAME_MS / 2, lead + 400 + FRAME_MS / 2],
      [lead + 700, lead + 700 + 2 * FRAME_MS],
    ]);
    const built = buildPresenterSpec({ ...common, role: 'TRANSITION', segmentKey: 'T2', narration, envelope, backdrop: { image: FRAME_PUBLIC.still('T2'), darken: 0.4, blurPx: 8 }, lowerThird: null });
    const levels = decodeMouthLevels(presenterOf(built.spec).mouth.levels);
    const frames = levels.length;

    // It is exactly timedMouthLevels over the envelope with the timings shifted to the segment's clock...
    expect(Array.from(levels)).toEqual(Array.from(timedMouthLevels(envelope, shiftTimings(narration.timings, offsetMs), frames)));
    // ...the same mouth as the same words at the very start of the frame narration...
    const atZero = buildPresenterSpec({ ...common, role: 'TRANSITION', segmentKey: 'T2', narration: transitionNarration(0), envelope, backdrop: { image: FRAME_PUBLIC.still('T2'), darken: 0.4, blurPx: 8 }, lowerThird: null });
    expect(presenterOf(atZero.spec).mouth.levels).toBe(presenterOf(built.spec).mouth.levels);
    // ...and not the mouth of the words left on the frame narration's clock (they would fall past the segment's end).
    expect(Array.from(timedMouthLevels(envelope, narration.timings, frames))).not.toEqual(Array.from(levels));

    const f = (ms: number) => Math.floor(ms / FRAME_MS);
    const { closed, half, open, rest } = MOUTH_LEVEL;
    // At rest (the approved face exactly) while the segment fades in, before the mouth forms for the first word.
    expect(Array.from(levels.subarray(0, f(lead) - MOUTH_RULE.edgeFrames - MOUTH_RULE.leadFrames)).every((l) => l === rest)).toBe(true);
    // Talking over its words: half or open, closed briefly.
    const speaking = Array.from(levels.subarray(f(lead), f(lead + 1_500)));
    expect(speaking.every((l) => l !== rest)).toBe(true);
    expect(speaking.filter((l) => l === half || l === open).length).toBeGreaterThan(speaking.length / 2);
    // The one-frame dip at the join of two words closes the mouth (only the word timings say it is a join)...
    expect(Array.from(levels.subarray(f(lead + 400) - 3, f(lead + 400) + 2))).toContain(closed);
    // ...while the longer dip inside the second word leaves it open (loudness alone would have closed it).
    expect(Array.from(levels.subarray(f(lead + 700) - 1, f(lead + 700) + 3)).includes(closed)).toBe(false);
    // The 900 ms pause before the last word is a beat: at rest in its middle.
    expect(levels[f(lead + 1_950)]).toBe(rest);
    // Silent after the last word, through the sting's tail.
    expect(Array.from(levels.subarray(f(lead + 2_900) + MOUTH_RULE.edgeFrames + 1)).every((l) => l === rest)).toBe(true);
  });
});

describe('the cold open', () => {
  const lead = CONNECTIVE_TIMING.leadMs;
  const narration: PartNarration = {
    startMs: 0,
    endMs: 6_000,
    blocks: [
      { key: 'CO-B1', startMs: 0, endMs: 1_800, presenter: null },
      { key: 'CO-B2', startMs: 2_000, endMs: 3_800, presenter: { expression: 'shocked', pose: 'shocked' } },
      { key: 'CO-B3', startMs: 4_000, endMs: 6_000, presenter: null },
    ],
    timings: {
      words: [
        { startMs: 100, endMs: 1_700 },
        // CO-B2 starts speaking 300 ms into its block.
        { startMs: 2_300, endMs: 3_000 },
        { startMs: 3_000, endMs: 3_700 },
        { startMs: 4_100, endMs: 5_900 },
      ],
      characters: null,
    },
  };

  it('tiles one scene per block from 0, then the closing beat', () => {
    const { spans, closer } = coldOpenSceneSpans(narration);
    expect(spans).toEqual([
      { blockKeys: ['CO-B1'], startMs: 0, endMs: lead + 2_000 },
      { blockKeys: ['CO-B2'], startMs: lead + 2_000, endMs: lead + 4_000 },
      { blockKeys: ['CO-B3'], startMs: lead + 4_000, endMs: lead + 6_000 },
    ]);
    expect(closer).toEqual({ startMs: lead + 6_000, endMs: lead + 6_000 + CONNECTIVE_TIMING.closerMs });
  });

  it('folds a block too short for a scene into the one before it', () => {
    const short: PartNarration = { ...narration, blocks: [narration.blocks[0]!, { key: 'CO-BX', startMs: 1_900, endMs: 1_950, presenter: null }, ...narration.blocks.slice(1)] };
    expect(coldOpenSceneSpans(short).spans[0]).toEqual({ blockKeys: ['CO-B1', 'CO-BX'], startMs: 0, endMs: lead + 2_000 });
  });

  it('plays the clips under the voice, the presenter where a block has none, and ends on the logo sting', () => {
    const { closer } = coldOpenSceneSpans(narration);
    const words = shiftTimings(narration.timings, lead).words;
    const envelope = envelopeOf(closer.endMs, words);
    const clips = new Map([
      ['CO-B1', { video: FRAME_PUBLIC.clip('a'), inMs: 10_000, outMs: 12_400, storyTitle: 'The Tulip Crash' }],
      ['CO-B3', { video: FRAME_PUBLIC.clip('b'), inMs: 3_000, outMs: 5_000, storyTitle: 'The Great Molasses Flood' }],
    ]);
    const built = buildColdOpenSpec({ ...common, segmentKey: 'COLD_OPEN', narration, envelope, clips, backdrop: { image: FRAME_PUBLIC.backdrop('presenter-studio'), darken: 0, blurPx: 0 } });
    const spec = RenderSpec.parse(built.spec);
    expect(spec.boundary).toEqual(CONNECTIVE_BOUNDARY);
    expect(spec.captions).toBeUndefined();
    expect(spec.durationMs).toBe(closer.endMs);
    expect(spec.scenes.map((s) => [s.id, s.template, s.startMs, s.endMs])).toEqual([
      ['COLD_OPEN-CO-B1', 'clip', 0, lead + 2_000],
      ['COLD_OPEN-CO-B2', 'presenter', lead + 2_000, lead + 4_000],
      ['COLD_OPEN-CO-B3', 'clip', lead + 4_000, lead + 6_000],
      ['COLD_OPEN-logo', 'presenter', lead + 6_000, closer.endMs],
    ]);
    const clip = spec.scenes[0]!.params as RenderClipParams;
    expect(clip).toEqual({ video: 'clips/a.mp4', inMs: 10_000, outMs: 12_400, lowerThird: { kicker: 'COMING UP', title: 'The Tulip Crash' }, vignette: 0.35 });
    // A channel whose captions are burned in lifts the clip's lower third above them (SW-041).
    const lifted = buildColdOpenSpec({ ...common, segmentKey: 'COLD_OPEN', narration, envelope, clips, backdrop: { image: FRAME_PUBLIC.backdrop('presenter-studio'), darken: 0, blurPx: 0 }, captionLift: captionLift(SAY_WHAT_CAPTION_LOOK) });
    expect((RenderSpec.parse(lifted.spec).scenes[0]!.params as RenderClipParams).lowerThird).toEqual({ kicker: 'COMING UP', title: 'The Tulip Crash', bottom: 0.302 });
    const fallback = presenterOf(spec, 1);
    expect(fallback.track).toEqual([{ fromMs: 0, expression: 'shocked', pose: 'shocked' }]);
    expect(fallback.lowerThird).toBeUndefined();
    const logo = presenterOf(spec, 3);
    expect(logo.sting).toBe('logo-in');
    expect(logo.logo).toBe(FRAME_PUBLIC.logo);
    expect(presenterIssues(logo, CONNECTIVE_TIMING.closerMs)).toEqual([]);
    expect(built.scenes.map((s) => s.blockKeys)).toEqual([['CO-B1'], ['CO-B2'], ['CO-B3'], []]);
  });

  // A scene that starts partway into its segment talks with its own block's words, on its own clock.
  it('moves a presenter scene’s mouth with its own words when the scene starts partway into the segment', () => {
    const { closer } = coldOpenSceneSpans(narration);
    const offsetMs = lead;
    const envelope = envelopeOf(closer.endMs, shiftTimings(narration.timings, offsetMs).words);
    const built = buildColdOpenSpec({ ...common, segmentKey: 'COLD_OPEN', narration, envelope, clips: new Map(), backdrop: { image: FRAME_PUBLIC.backdrop('presenter-studio'), darken: 0, blurPx: 0 } });
    const second = built.spec.scenes[1]!;
    const levels = decodeMouthLevels(presenterOf(built.spec, 1).mouth.levels);
    expect(levels).toHaveLength(Math.round((second.endMs * 30) / 1000) - Math.round((second.startMs * 30) / 1000));
    expect(Array.from(levels)).toEqual(Array.from(presenterMouthLevels(envelope, narration.timings, offsetMs, second.startMs, levels.length)));
    const f = (ms: number) => Math.floor(ms / FRAME_MS);
    const { rest } = MOUTH_LEVEL;
    // The scene starts at the block (lead + 2000 ms); its first word is 300 ms in: the mouth is at rest until it forms for it...
    expect(levels[0]).toBe(rest);
    expect(Array.from(levels.subarray(f(300), f(1_600))).every((l) => l !== rest)).toBe(true);
    // ...and after the block's last word it settles.
    expect(levels[levels.length - 1]).toBe(rest);
    // The closing beat is silent: its face is the approved file throughout.
    expect(Array.from(decodeMouthLevels(presenterOf(built.spec, 3).mouth.levels)).every((l) => l === rest)).toBe(true);
  });
});

describe('the cold open with the narrator (SW-024)', () => {
  const lead = CONNECTIVE_TIMING.leadMs;
  const studio = { image: FRAME_PUBLIC.backdrop('presenter-studio'), darken: 0, blurPx: 0 };
  /** Two story blocks with clips, then the presenter's own line (a fallback), as a cold open runs. */
  const narration: PartNarration = {
    startMs: 0,
    endMs: 6_000,
    blocks: [
      { key: 'CO-B1', startMs: 0, endMs: 1_800, presenter: { expression: 'investigating', pose: 'investigating' } },
      { key: 'CO-B2', startMs: 2_000, endMs: 3_800, presenter: { expression: 'shocked', pose: 'shocked' } },
      { key: 'CO-B3', startMs: 4_000, endMs: 6_000, presenter: { expression: 'excited', pose: 'presenting' } },
    ],
    timings: {
      words: [
        { startMs: 100, endMs: 1_700 },
        { startMs: 2_300, endMs: 3_700 },
        { startMs: 4_100, endMs: 5_900 },
      ],
      characters: null,
    },
  };
  const { closer } = coldOpenSceneSpans(narration);
  const envelope = envelopeOf(closer.endMs, shiftTimings(narration.timings, lead).words);
  const clipsOf = (halo: [boolean, boolean] = [false, false]) =>
    new Map([
      ['CO-B1', { video: FRAME_PUBLIC.clip('a'), inMs: 10_000, outMs: 12_400, storyTitle: 'The Dancing Plague', halo: halo[0] }],
      ['CO-B2', { video: FRAME_PUBLIC.clip('b'), inMs: 3_000, outMs: 5_000, storyTitle: 'The Great Molasses Flood', halo: halo[1] }],
    ]);
  const build = (o: { narrator?: { height: number } | null; halo?: [boolean, boolean]; fixes?: Parameters<typeof buildColdOpenSpec>[0]['overrides'] } = {}) =>
    buildColdOpenSpec({ ...common, segmentKey: 'COLD_OPEN', narration, envelope, clips: clipsOf(o.halo), backdrop: studio, ...(o.narrator !== undefined ? { narrator: o.narrator } : {}), ...(o.fixes ? { overrides: o.fixes } : {}) });

  it('builds exactly the spec it built before for a channel without a narrator', () => {
    // The cold open of "plays the clips under the voice…" above, digested before the narrator was added (episode-frame.2).
    const before = {
      startMs: 0,
      endMs: 6_000,
      blocks: [
        { key: 'CO-B1', startMs: 0, endMs: 1_800, presenter: null },
        { key: 'CO-B2', startMs: 2_000, endMs: 3_800, presenter: { expression: 'shocked' as const, pose: 'shocked' as const } },
        { key: 'CO-B3', startMs: 4_000, endMs: 6_000, presenter: null },
      ],
      timings: { words: [{ startMs: 100, endMs: 1_700 }, { startMs: 2_300, endMs: 3_000 }, { startMs: 3_000, endMs: 3_700 }, { startMs: 4_100, endMs: 5_900 }], characters: null },
    };
    const end = coldOpenSceneSpans(before).closer.endMs;
    const clips = new Map([
      ['CO-B1', { video: FRAME_PUBLIC.clip('a'), inMs: 10_000, outMs: 12_400, storyTitle: 'The Tulip Crash' }],
      ['CO-B3', { video: FRAME_PUBLIC.clip('b'), inMs: 3_000, outMs: 5_000, storyTitle: 'The Great Molasses Flood' }],
    ]);
    const input = { ...common, segmentKey: 'COLD_OPEN', narration: before, envelope: envelopeOf(end, shiftTimings(before.timings, lead).words), clips, backdrop: studio };
    const digest = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex');
    expect(digest(buildColdOpenSpec(input))).toBe('69edcdcfc0265f0c4ff58aa05ee253a86914e3715be4aad4e6efb018b215acba');
    expect(digest(buildColdOpenSpec({ ...input, narrator: null }))).toBe('69edcdcfc0265f0c4ff58aa05ee253a86914e3715be4aad4e6efb018b215acba');
    expect(build().spec.narrator).toBeUndefined();
  });

  it('speaks the cold open from his corner over the clips, away for the presenter\'s own scenes', () => {
    const built = build({ narrator: { height: 0.42 } });
    const spec = RenderSpec.parse(built.spec);
    expect(spec.scenes.map((s) => [s.template, s.startMs, s.endMs])).toEqual([
      ['clip', 0, lead + 2_000],
      ['clip', lead + 2_000, lead + 4_000],
      ['presenter', lead + 4_000, lead + 6_000],
      ['presenter', lead + 6_000, closer.endMs],
    ]);
    const n = spec.narrator!;
    expect(n.files).toEqual(presenterMascotFilesIn(FRAME_PUBLIC.mascotDir));
    expect(n.height).toBe(0.42);
    // One window over both clips: there at the first frame (under the fade in), sliding out before the presenter's line.
    expect(n.windows).toEqual([{ fromMs: 0, toMs: lead + 4_000, halo: false, enter: 'cut', exit: 'slide' }]);
    // His face and pose are the blocks' presenter directions on the video's clock.
    expect(n.track).toEqual([
      { fromMs: 0, expression: 'investigating', pose: 'investigating' },
      { fromMs: lead + 2_000, expression: 'shocked', pose: 'shocked' },
      { fromMs: lead + 4_000, expression: 'excited', pose: 'presenting' },
    ]);
    // The clips and the presenter's scenes are as without him; the lower third's side is the renderer's (clip.tsx).
    expect(spec.scenes.map((s) => s.params)).toEqual(build().spec.scenes.map((s) => s.params));
  });

  it('moves his mouth with the cold-open narration, one level for every frame of the video', () => {
    const built = build({ narrator: { height: 0.42 } });
    const levels = decodeMouthLevels(built.spec.narrator!.mouth.levels);
    expect(levels).toHaveLength(specFrames(built.spec));
    expect(levels).toHaveLength(Math.round((closer.endMs * 30) / 1000));
    expect(Array.from(levels)).toEqual(Array.from(timedMouthLevels(envelope, shiftTimings(narration.timings, lead), levels.length)));
    const f = (ms: number) => Math.floor(ms / FRAME_MS);
    const { rest } = MOUTH_LEVEL;
    // At rest under the fade in before the first word, talking through the words, never moving in the silence after the last.
    expect(levels[0]).toBe(rest);
    expect(Array.from(levels.subarray(f(lead + 400), f(lead + 1_500))).some((l) => l === MOUTH_LEVEL.open || l === MOUTH_LEVEL.half)).toBe(true);
    expect(Array.from(levels.subarray(f(lead + 5_900) + MOUTH_RULE.edgeFrames + 1)).every((l) => l === rest)).toBe(true);
  });

  it("takes a fix's face and pose, as the presenter's own scenes do", () => {
    const built = build({ narrator: { height: 0.42 }, fixes: { expression: 'skeptical' } });
    expect(new Set(built.spec.narrator!.track.map((b) => b.expression))).toEqual(new Set(['skeptical']));
  });

  it('wears the halo over a dark clip, and splits his window where the halo changes', () => {
    expect(build({ narrator: { height: 0.42 }, halo: [true, true] }).spec.narrator!.windows).toEqual([{ fromMs: 0, toMs: lead + 4_000, halo: true, enter: 'cut', exit: 'slide' }]);
    expect(build({ narrator: { height: 0.42 }, halo: [false, true] }).spec.narrator!.windows).toEqual([
      { fromMs: 0, toMs: lead + 2_000, halo: false, enter: 'cut', exit: 'cut' },
      { fromMs: lead + 2_000, toMs: lead + 4_000, halo: true, enter: 'cut', exit: 'slide' },
    ]);
  });

  it('is not drawn where no run of clips is long enough for a window: the spec is the one without him', () => {
    const one = new Map([['CO-B2', clipsOf().get('CO-B2')!]]);
    const built = buildColdOpenSpec({ ...common, segmentKey: 'COLD_OPEN', narration, envelope, clips: one, backdrop: studio, narrator: { height: 0.42 } });
    expect(built.spec.scenes[1]!.endMs - built.spec.scenes[1]!.startMs).toBeLessThan(NARRATOR_TIMING.minWindowMs);
    expect(built.spec.narrator).toBeUndefined();
    expect(built).toEqual(buildColdOpenSpec({ ...common, segmentKey: 'COLD_OPEN', narration, envelope, clips: one, backdrop: studio }));
  });
});

describe('coldOpenWindows', () => {
  const clip = (startMs: number, endMs: number, halo = false) => ({ template: 'clip' as const, startMs, endMs, halo });
  const presenter = (startMs: number, endMs: number) => ({ template: 'presenter' as const, startMs, endMs, halo: false });

  it('covers each run of clips long enough, sliding in after a presenter scene and out before one', () => {
    const scenes = [presenter(0, 2_000), clip(2_000, 4_000), clip(4_000, 6_500), presenter(6_500, 8_000), clip(8_000, 10_000), presenter(10_000, 11_500)];
    expect(coldOpenWindows(scenes, 11_500)).toEqual([{ fromMs: 2_000, toMs: 6_500, halo: false, enter: 'slide', exit: 'slide' }]);
  });

  it('never overlaps a presenter scene, and is cut at the video\'s start and end', () => {
    const scenes = [clip(0, 3_000), presenter(3_000, 5_000), clip(5_000, 9_000)];
    const windows = coldOpenWindows(scenes, 9_000);
    expect(windows).toEqual([
      { fromMs: 0, toMs: 3_000, halo: false, enter: 'cut', exit: 'slide' },
      { fromMs: 5_000, toMs: 9_000, halo: false, enter: 'slide', exit: 'cut' },
    ]);
    for (const w of windows) for (const p of scenes.filter((s) => s.template === 'presenter')) expect(w.toMs <= p.startMs || w.fromMs >= p.endMs).toBe(true);
    expect(coldOpenWindows([presenter(0, 1_500), clip(1_500, 1_500 + NARRATOR_TIMING.minWindowMs - 1), presenter(4_499, 6_000)], 6_000)).toEqual([]);
    expect(coldOpenWindows([presenter(0, 2_000)], 2_000)).toEqual([]);
  });

  it('keeps him on screen across a halo change, with cut edges where it changes', () => {
    expect(coldOpenWindows([presenter(0, 1_000), clip(1_000, 3_000, true), clip(3_000, 5_000, false), clip(5_000, 7_000, false), presenter(7_000, 8_500)], 8_500)).toEqual([
      { fromMs: 1_000, toMs: 3_000, halo: true, enter: 'slide', exit: 'cut' },
      { fromMs: 3_000, toMs: 7_000, halo: false, enter: 'cut', exit: 'slide' },
    ]);
  });

  it('holds no more windows than a spec may', () => {
    const many = Array.from({ length: 2 * NARRATOR_LIMITS.maxWindows + 2 }, (_, i) => (i % 2 ? presenter(i * 3_000, (i + 1) * 3_000) : clip(i * 3_000, (i + 1) * 3_000)));
    expect(coldOpenWindows(many, many.at(-1)!.endMs)).toHaveLength(NARRATOR_LIMITS.maxWindows);
  });
});

describe('the narrator\'s halo over a clip', () => {
  it('reads the vignette as the clip template draws it: clear at the centre, darkest at the corners', () => {
    expect(clipVignetteLight(0.5, 0.5)).toBe(1);
    expect(clipVignetteLight(0, 0)).toBeCloseTo(1 - 0.8 * CLIP_VIGNETTE, 10);
    expect(clipVignetteLight(1, 1, 0)).toBe(1);
    const { figure } = narratorZone(0.42);
    const atHim = clipVignetteLight((figure.x0 + figure.x1) / 2, (figure.y0 + figure.y1) / 2);
    expect(atHim).toBeGreaterThan(0.85);
    expect(atHim).toBeLessThan(0.95);
  });

  it('is worn where the corner under the vignette is near-black, as the planner decides it for a set', () => {
    expect(coldOpenHalo(null, 0.42, 16 / 9)).toBe(false);
    expect(coldOpenHalo(0, 0.42, 16 / 9)).toBe(true);
    expect(coldOpenHalo(HALO.nearBlackLuma, 0.42, 16 / 9)).toBe(true);
    // A corner a little brighter than the threshold is near-black once the vignette darkens it.
    expect(coldOpenHalo(HALO.nearBlackLuma + 3, 0.42, 16 / 9)).toBe(true);
    expect(coldOpenHalo(2 * HALO.nearBlackLuma, 0.42, 16 / 9)).toBe(false);
  });
});

describe('the frame render version', () => {
  it('moves to episode-frame.8 only for a title flash or a segment the narrator is drawn in, and keeps every other segment on its version', () => {
    expect(FRAME_RENDER_VERSION).toBe('episode-frame.8');
    // The title flash, the cold open with the channel's narrator, or any segment of a channel with the lively mouth.
    expect(frameRenderVersionOf(true, true)).toBe('episode-frame.8');
    expect(frameRenderVersionOf(false, true)).toBe('episode-frame.8');
    // A clip or a still rendered again without a story's narrator, nothing of SCENE-2: episode-frame.3, as before.
    expect(frameRenderVersionOf(true)).toBe(NARRATED_FRAME_RENDER_VERSION);
    expect(NARRATED_FRAME_RENDER_VERSION).toBe('episode-frame.3');
    expect(frameRenderVersionOf(false)).toBe(UNNARRATED_FRAME_RENDER_VERSION);
    expect(UNNARRATED_FRAME_RENDER_VERSION).toBe('episode-frame.2');
  });
});

describe("one narrator in the whole episode: the cold open's narrator and the presenter as the stories have them (SCENE-2)", () => {
  const lead = CONNECTIVE_TIMING.leadMs;
  const studio = { image: FRAME_PUBLIC.backdrop('presenter-studio'), darken: 0, blurPx: 0 };
  /** Say What?'s v6 narrator as its profile has him (SW-031). */
  const v6 = { ...SAY_WHAT_NARRATOR, ...SAY_WHAT_NARRATOR_LIVING };
  /** A narrator without the settings (the profile's four numbers only). */
  const plain = { ...SAY_WHAT_NARRATOR };
  /** Two blocks with clips, then the presenter's own line; words with an m, a b and a p the voice timed. */
  const narration: PartNarration = {
    startMs: 0,
    endMs: 6_000,
    blocks: [
      { key: 'CO-B1', startMs: 0, endMs: 1_800, presenter: { expression: 'investigating', pose: 'investigating' } },
      { key: 'CO-B2', startMs: 2_000, endMs: 3_800, presenter: { expression: 'shocked', pose: 'shocked' } },
      { key: 'CO-B3', startMs: 4_000, endMs: 6_000, presenter: { expression: 'excited', pose: 'presenting' } },
    ],
    timings: {
      words: [
        { startMs: 100, endMs: 1_700 },
        { startMs: 2_300, endMs: 3_700 },
        { startMs: 4_100, endMs: 5_900 },
      ],
      characters: null,
    },
  };
  const { closer } = coldOpenSceneSpans(narration);
  const envelope = envelopeOf(closer.endMs, shiftTimings(narration.timings, lead).words);
  const clips = new Map([
    ['CO-B1', { video: FRAME_PUBLIC.clip('a'), inMs: 10_000, outMs: 12_400, storyTitle: 'The Dancing Plague', halo: false }],
    ['CO-B2', { video: FRAME_PUBLIC.clip('b'), inMs: 3_000, outMs: 5_000, storyTitle: 'The Great Molasses Flood', halo: true }],
  ]);
  const input = { ...common, segmentKey: 'COLD_OPEN', narration, envelope, clips, backdrop: studio };
  const digest = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex');

  it("at 16:9 draws him in the story corner's box with the settings, and builds the cold open it built before without them", () => {
    // On: the profile's scale and bleed, as a story's spec carries them (narrate: height, scale, bleed).
    const settings = coldOpenNarratorOf(v6);
    expect(settings).toEqual({ height: 0.42, scale: 1.4, bleed: { left: 0.1, below: 0.18 }, motion: 'living' });
    const on = RenderSpec.parse(buildColdOpenSpec({ ...input, narrator: settings }).spec).narrator!;
    expect([on.height, on.scale, on.bleed]).toEqual([0.42, 1.4, { left: 0.1, below: 0.18 }]);
    const story = { height: v6.height, scale: v6.scale, bleed: v6.bleed };
    const box = narratorZone(on, 16 / 9);
    expect(box).toEqual(narratorZone(story, 16 / 9));
    // His figure 0.588 of the frame's height, past its left and bottom edges; his corner x 0–0.242, y 0.450–1 (SW-031).
    expect(box.figure.y1 - box.figure.y0).toBeCloseTo(0.588, 9);
    expect(box.figure.x0).toBeCloseTo(-0.019, 3);
    expect(box.figure.y1).toBeCloseTo(1.106, 3);
    expect(box.reserved.x1).toBeCloseTo(0.242, 3);
    expect(box.reserved.y0).toBeCloseTo(0.45, 3);
    // Not the old size: larger than the corner without the settings.
    expect(box.figure.y1 - box.figure.y0).toBeGreaterThan(narratorZone(0.42, 16 / 9).figure.y1 - narratorZone(0.42, 16 / 9).figure.y0);

    // Off: his height only, and the spec to the byte as before SCENE-2 (digested at 7438239).
    expect(coldOpenNarratorOf(plain)).toEqual({ height: 0.42 });
    const off = buildColdOpenSpec({ ...input, narrator: coldOpenNarratorOf(plain) });
    expect(digest(off)).toBe('bad75462bfc07195360b391a3d6e225b1f6a4c2cd9d90bb2a52cd105e2e47986');
    expect(digest(buildColdOpenSpec({ ...input, narrator: coldOpenNarratorOf(plain), mouth: null }))).toBe('bad75462bfc07195360b391a3d6e225b1f6a4c2cd9d90bb2a52cd105e2e47986');
    const n = off.spec.narrator!;
    expect(Object.keys(n).sort()).toEqual(['files', 'height', 'mouth', 'track', 'windows']);
    expect(narratorZone(n, 16 / 9).figure).toEqual(narratorZone(0.42, 16 / 9).figure);
  });

  it('is alive as in the stories with the living motion: he settles where each block ends', () => {
    const on = buildColdOpenSpec({ ...input, narrator: coldOpenNarratorOf(v6) }).spec.narrator!;
    expect(on.motion).toEqual({ sentenceEndsMs: [lead + 1_800, lead + 3_800, lead + 6_000] });
    expect(coldOpenSettlesMs(narration.blocks, lead, closer.endMs)).toEqual([lead + 1_800, lead + 3_800, lead + 6_000]);
    // Inside the video, strictly increasing, at most one per block.
    expect(coldOpenSettlesMs([{ endMs: 500 }, { endMs: 500 }, { endMs: 100_000 }], 0, 10_000)).toEqual([500]);
    // The full-frame presenter's scenes stay full frame: the scenes are the ones built without him.
    expect(buildColdOpenSpec({ ...input, narrator: coldOpenNarratorOf(v6) }).spec.scenes).toEqual(buildColdOpenSpec(input).spec.scenes);
  });

  it("measures his halo's light in the corner he stands in", () => {
    const framed = coldOpenNarratorOf(v6);
    const { figure } = narratorZone(framed, 16 / 9);
    const light = clipVignetteLight((figure.x0 + figure.x1) / 2, (figure.y0 + figure.y1) / 2);
    // A luma that is near-black only under the vignette at his figure's centre.
    const luma = HALO.nearBlackLuma / light - 0.01;
    expect(coldOpenHalo(luma, framed, 16 / 9)).toBe(true);
    expect(coldOpenHalo(HALO.nearBlackLuma / light + 0.5, framed, 16 / 9)).toBe(false);
    // A bare height is the corner without the settings, as before.
    expect(coldOpenHalo(HALO.nearBlackLuma, 0.42, 16 / 9)).toBe(coldOpenHalo(HALO.nearBlackLuma, { height: 0.42 }, 16 / 9));
  });

  /** Words with their characters (m, b, p among them) on the frame narration's clock: "mob", "pub", "map". */
  const spoken = () => {
    const words = [
      { text: 'mob', startMs: 300, endMs: 900 },
      { text: 'pub', startMs: 1_200, endMs: 1_800 },
      { text: 'map', startMs: 2_200, endMs: 2_900 },
    ];
    const chars = { chars: [] as string[], startMs: [] as number[], endMs: [] as number[] };
    for (const w of words) {
      const each = (w.endMs - w.startMs) / w.text.length;
      [...w.text].forEach((ch, i) => {
        chars.chars.push(ch);
        chars.startMs.push(w.startMs + i * each);
        chars.endMs.push(w.startMs + (i + 1) * each);
      });
      chars.chars.push(' ');
      chars.startMs.push(w.endMs);
      chars.endMs.push(w.endMs);
    }
    return { words: words.map(({ startMs, endMs }) => ({ startMs, endMs })), chars };
  };

  it('talks with the lively mouth on the voice\'s characters as heard, and with MOUTH_RULE as before without it', () => {
    const { words, chars } = spoken();
    const part: PartNarration = { startMs: 0, endMs: 3_000, blocks: [{ key: 'B1', startMs: 0, endMs: 3_000, presenter: null }], timings: { words, characters: chars } };
    const durationMs = presenterSegmentMs('INTRO', part);
    const env = envelopeOf(durationMs, shiftTimings({ words }, lead).words);
    const lateMs = 25.06;
    const frames = Math.round((durationMs * 30) / 1000);
    const lively = presenterMouthLevels(env, part.timings, lead, 0, frames, { lateMs });
    expect(Array.from(lively)).toEqual(Array.from(timedMouthLevels(env, shiftTimings(part.timings, lead + lateMs), frames, LIVELY_MOUTH_RULE)));
    // Every m, b and p closes his mouth at the frame it is heard (its time on the segment's clock, plus the priming).
    const f = (ms: number) => Math.floor((ms + lead + lateMs) / FRAME_MS);
    chars.chars.forEach((ch, k) => {
      if (!'mbp'.includes(ch)) return;
      const heard = Array.from(lively.subarray(f(chars.startMs[k]!), f(chars.endMs[k]! - 1) + 1));
      expect(heard, `${ch} at ${chars.startMs[k]} ms`).toContain(MOUTH_LEVEL.closed);
    });
    // Without the lively mouth: the restrained rule, exactly as before (MOUTH_RULE, its one frame of lead, no priming).
    expect(Array.from(presenterMouthLevels(env, part.timings, lead, 0, frames))).toEqual(Array.from(timedMouthLevels(env, shiftTimings(part.timings, lead), frames)));
    expect(Array.from(presenterMouthLevels(env, part.timings, lead, 0, frames, null))).toEqual(Array.from(presenterMouthLevels(env, part.timings, lead, 0, frames)));

    // The presenter segment and the cold open's narrator carry it.
    const pres = buildPresenterSpec({ ...common, role: 'INTRO', segmentKey: 'INTRO', narration: part, envelope: env, backdrop: studio, lowerThird: null, mouth: { lateMs } });
    expect(Array.from(decodeMouthLevels(presenterOf(pres.spec).mouth.levels))).toEqual(Array.from(lively));
    const cold = buildColdOpenSpec({ ...input, narrator: coldOpenNarratorOf(v6), mouth: { lateMs } });
    const narratorLevels = decodeMouthLevels(cold.spec.narrator!.mouth.levels);
    expect(Array.from(narratorLevels)).toEqual(Array.from(presenterMouthLevels(envelope, narration.timings, lead, 0, narratorLevels.length, { lateMs })));
    // And a presenter segment without it is the one built before SCENE-2, to the byte (digested at 7438239).
    const before = buildPresenterSpec({ ...common, role: 'INTRO', segmentKey: 'INTRO', narration, envelope, backdrop: studio, lowerThird: { kicker: 'A', title: 'B' } });
    expect(digest(before)).toBe('f59304460b27f50dfcdcb8980fc13b0e832e5b2347da24ae76f2c59001768dc8');
  });

  it('the presenter blinks in every presenter scene of a channel with the lively mouth, and in none of any other (HOST-4, KI-983)', () => {
    const presenters = (spec: RenderSpec) => spec.scenes.flatMap((s) => (s.template === 'presenter' ? [s.params] : []));
    const intro = (mouth: SegmentMouth | null) => buildPresenterSpec({ ...common, role: 'INTRO', segmentKey: 'INTRO', narration, envelope, backdrop: studio, lowerThird: null, mouth }).spec;
    const cold = (mouth: SegmentMouth | null) => buildColdOpenSpec({ ...input, narrator: coldOpenNarratorOf(v6), mouth }).spec;
    for (const build of [intro, cold]) {
      const [lively, plain] = [presenters(build({ lateMs: 0 })), presenters(build(null))];
      expect(lively.length).toBeGreaterThan(0);
      expect(lively.map((p) => p.blink)).toEqual(lively.map(() => true));
      expect(plain.every((p) => !('blink' in p))).toBe(true);
      // The one difference beside the mouth itself: his track, his place and his backdrop are the same.
      expect(lively.map(({ blink: _blink, mouth: _mouth, ...rest }) => rest)).toEqual(plain.map(({ mouth: _mouth, ...rest }) => rest));
    }
  });

  it("gives each part its takes' characters on the frame narration's clock (the frame render's, KI-356)", () => {
    const takes = new Map([
      ['g0', { characters: { chars: ['a'], startMs: [10], endMs: [60] } }],
      ['g1', { characters: { chars: ['m', 'e'], startMs: [100, 150], endMs: [150, 220] } }],
      ['g2', { characters: null }],
    ]);
    const entries = [
      { generationId: 'g0', startMs: 0 },
      { generationId: 'g1', startMs: 4_000 },
      { generationId: 'g2', startMs: 7_000 },
    ];
    // The part hears g1 and g2 (a block's timeline entries start inside the clip; the clip's own start places the characters).
    const part = { takes: [{ generationId: 'g1', startMs: 4_050, endMs: 6_900 }, { generationId: 'g2', startMs: 7_000, endMs: 9_000 }] };
    expect(framePartCharacters(part, entries, (id) => takes.get(id))).toEqual({ chars: ['m', 'e', ' '], startMs: [4_100, 4_150, 4_220], endMs: [4_150, 4_220, 4_220] });
    expect(framePartCharacters({ takes: [{ generationId: 'g2', startMs: 7_000, endMs: 9_000 }] }, entries, (id) => takes.get(id))).toBeNull();
  });
});
