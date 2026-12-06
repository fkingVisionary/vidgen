import { QaFindings } from '@docengine/core';
import type { DetectFinding, VideoProbe } from '@docengine/render';
import { describe, expect, it } from 'vitest';
import { connectivePaddingMs } from './presenter-spec.ts';
import {
  QA_AREAS,
  QA_SCORE_USE,
  areaScore,
  avFindings,
  CAPTION_SENTENCE_MIN_WORDS,
  captionFindings,
  coverageFindings,
  createEpisodeQaStage,
  durationFindings,
  fromDetections,
  fromReview,
  parseCues,
  presenterCoverage,
  presenterCoverageFindings,
  qaDocument,
  streamFindings,
  type Cue,
  type EpisodeQaFinding,
  type OrderSegment,
  type PresenterTime,
} from './qa.ts';

/** The target stream at the test size (testing.ts's TEST_TARGET, without its database imports). */
const TEST_TARGET = { codec: 'h264', profile: 'High', width: 320, height: 180, sar: '1:1', pixFmt: 'yuv420p', fps: 30, timescale: 15_360 };

const brief = (fs: readonly EpisodeQaFinding[]) => fs.map((f) => [f.check, f.severity, f.target, f.segmentKey ?? null].join(' '));

const probe: VideoProbe = {
  width: 320,
  height: 180,
  sar: '1:1',
  durationSec: 51.8,
  videoCodec: 'h264',
  videoProfile: 'High',
  pixFmt: 'yuv420p',
  fps: 30,
  hasAudio: true,
  audioCodec: 'aac',
  sampleRate: 48_000,
  audioChannels: 2,
  videoDurationSec: 51.8,
  audioDurationSec: 51.81,
};

describe('the deterministic checks', () => {
  it('targets per-segment runs at their segment and whole-master findings at ASSEMBLY', () => {
    const found: DetectFinding[] = [
      { check: 'black', severity: 'blocking', segmentKey: 'S1', atMs: 16_000, endMs: 17_200, atJoin: false, detail: 'b', measured: 1200, threshold: 1000 },
      { check: 'freeze', severity: 'warning', segmentKey: 'INTRO', atMs: 9000, endMs: 13_000, detail: 'f', measured: 4000, threshold: 3000 },
      { check: 'silence', severity: 'blocking', segmentKey: 'S2', atMs: 1, endMs: 2, detail: 's', measured: 2500, threshold: 2000 },
      { check: 'black-total', severity: 'blocking', detail: 't', measured: 3300, threshold: 3000 },
      { check: 'loudness', severity: 'warning', detail: 'l', measured: 0.6, threshold: 0.5 },
      { check: 'true-peak', severity: 'blocking', detail: 'p', measured: 0.2, threshold: -0.5 },
      { check: 'audio', severity: 'blocking', detail: 'a', measured: 0, threshold: 1 },
    ];
    const out = fromDetections(found);
    expect(brief(out)).toEqual(['black blocking S1 S1', 'freeze warning INTRO INTRO', 'silence blocking S2 S2', 'black-total blocking ASSEMBLY ', 'loudness warning ASSEMBLY ', 'true-peak blocking ASSEMBLY ', 'audio blocking ASSEMBLY ']);
    expect(out.map((f) => f.area)).toEqual(['picture', 'picture', 'sound', 'picture', 'sound', 'sound', 'sound']);
    expect(out[0]).toMatchObject({ atMs: 16_000, endMs: 17_200, measured: 1200, threshold: 1000, source: 'deterministic' });
  });

  it('holds the master to the target stream', () => {
    expect(streamFindings(probe, TEST_TARGET)).toEqual([]);
    const off = streamFindings({ ...probe, pixFmt: 'yuv444p', videoProfile: 'High 4:4:4 Predictive', sar: '', sampleRate: 44_100, audioChannels: 1, audioCodec: 'mp3' }, TEST_TARGET);
    expect(off.map((f) => [f.area, f.detail])).toEqual([
      ['picture', "the master's picture is not the target stream: profile High 4:4:4 Predictive, expected High"],
      ['picture', "the master's picture is not the target stream: sample aspect ratio unset, expected 1:1"],
      ['picture', "the master's picture is not the target stream: pixel format yuv444p, expected yuv420p"],
      ['sound', "the master's sound is mp3, not aac"],
      ['sound', "the master's sound is at 44100 Hz, not 48000"],
      ['sound', "the master's sound has 1 channel(s), not 2"],
    ]);
    expect(off.every((f) => f.severity === 'blocking' && f.target === 'ASSEMBLY')).toBe(true);
    expect(brief(streamFindings({ ...probe, hasAudio: false, audioCodec: null, sampleRate: null }, TEST_TARGET))).toEqual(['stream blocking ASSEMBLY ']);
  });

  it('holds the length to the segments (± 0.15 s) and to the runtime window', () => {
    expect(durationFindings(51_800, 51_900, { min: 0.5, max: 1 })).toEqual([]);
    expect(durationFindings(51_800, 51_960, null).map((f) => [f.check, f.measured, f.threshold])).toEqual([['duration', 160, 150]]);
    expect(durationFindings(51_800, 51_800, { min: 1, max: 2 }).map((f) => [f.check, f.measured, f.threshold])).toEqual([['runtime', 51_800, 60_000]]);
    expect(durationFindings(130_000, 130_000, { min: 1, max: 2 }).map((f) => f.threshold)).toEqual([120_000]);
  });

  it('holds the sound to the picture: the master to a frame, each segment to 250 ms (120 ms warns)', () => {
    expect(avFindings(probe, [{ key: 'S1', durationMs: 12_000, audioMs: 12_120 }])).toEqual([]);
    const out = avFindings({ videoDurationSec: 51.8, audioDurationSec: 51.85 }, [
      { key: 'S1', durationMs: 12_000, audioMs: 12_251 },
      { key: 'T1', durationMs: 4900, audioMs: 4779 },
      { key: 'INTRO', durationMs: 6400, audioMs: null },
    ]);
    expect(brief(out)).toEqual(['av blocking ASSEMBLY ', 'segment-av blocking ASSEMBLY S1', 'segment-av warning ASSEMBLY T1', 'segment-av blocking ASSEMBLY INTRO']);
    expect(out.map((f) => [f.measured, f.threshold])).toEqual([
      [50, 40],
      [251, 250],
      [121, 120],
      [null, null],
    ]);
    // Without each stream's own length, there is nothing to hold the master's streams to.
    expect(avFindings({}, [])).toEqual([]);
  });

  const order: OrderSegment[] = [
    { segmentKey: 'COLD_OPEN', role: 'COLD_OPEN', position: 0, plannedSec: { min: 30, max: 60 } },
    { segmentKey: 'INTRO', role: 'INTRO', position: 1, plannedSec: { min: 20, max: 40 } },
    { segmentKey: 'S1', role: 'STORY', position: 2, plannedSec: null },
    { segmentKey: 'T1', role: 'TRANSITION', position: 3, plannedSec: { min: 5, max: 15 } },
    { segmentKey: 'S2', role: 'STORY', position: 4, plannedSec: null },
    { segmentKey: 'CONCLUSION', role: 'CONCLUSION', position: 5, plannedSec: { min: 45, max: 90 } },
  ];
  const manifestOf = (keys: string[]) => keys.map((key) => ({ key, role: order.find((o) => o.segmentKey === key)?.role ?? ('STORY' as const) }));
  const durations = new Map([
    ['COLD_OPEN', 45_000],
    ['INTRO', 30_000],
    ['S1', 300_000],
    ['T1', 10_000],
    ['S2', 300_000],
    ['CONCLUSION', 60_000],
  ]);
  const minutesEach = { min: 4, max: 7 };

  it('holds the manifest to the running order: every segment once, in order', () => {
    const keys = order.map((o) => o.segmentKey);
    expect(coverageFindings(manifestOf(keys), order, durations, minutesEach)).toEqual([]);
    expect(brief(coverageFindings(manifestOf(['COLD_OPEN', 'INTRO', 'S1', 'T1', 'S2']), order, durations, minutesEach))).toEqual(['coverage blocking ASSEMBLY CONCLUSION']);
    expect(brief(coverageFindings(manifestOf([...keys, 'T1']), order, durations, minutesEach))).toEqual(['coverage blocking ASSEMBLY T1']);
    expect(brief(coverageFindings(manifestOf([...keys, 'S9']), order, durations, minutesEach))).toEqual(['coverage blocking ASSEMBLY S9']);
    const swapped = coverageFindings(manifestOf(['COLD_OPEN', 'INTRO', 'S2', 'T1', 'S1', 'CONCLUSION']), order, durations, minutesEach);
    expect(swapped.map((f) => f.detail)).toEqual(['the cut plays COLD_OPEN, INTRO, S2, T1, S1, CONCLUSION; the running order is COLD_OPEN, INTRO, S1, T1, S2, CONCLUSION']);
  });

  it("holds each story to the format's floor and ceiling, and each part to its plan ± 25%", () => {
    const keys = manifestOf(order.map((o) => o.segmentKey));
    const at = (over: Record<string, number>) => new Map([...durations, ...Object.entries(over)]);
    // 4 min × 0.9 = 3:36, 7 min × 1.1 = 7:42 (Say What?'s).
    expect(coverageFindings(keys, order, at({ S1: 216_000, S2: 462_000 }), minutesEach)).toEqual([]);
    const stories = coverageFindings(keys, order, at({ S1: 215_999, S2: 462_001 }), minutesEach);
    expect(stories.map((f) => [f.check, f.severity, f.target, f.measured, f.threshold])).toEqual([
      ['story-length', 'blocking', 'S1', 215_999, 216_000],
      ['story-length', 'blocking', 'S2', 462_001, 462_000],
    ]);
    // Without the format's story minutes the stories are not held to any.
    expect(coverageFindings(keys, order, at({ S1: 1000 }), null)).toEqual([]);
    const parts = coverageFindings(keys, order, at({ COLD_OPEN: 25_000, INTRO: 50_001, T1: 3749, CONCLUSION: 112_500 }), minutesEach);
    expect(parts.map((f) => [f.segmentKey, f.severity, f.measured, f.threshold])).toEqual([
      ['COLD_OPEN', 'warning', 25_000, 30_000],
      ['INTRO', 'blocking', 50_001, 50_000],
      ['T1', 'blocking', 3749, 3750],
      ['CONCLUSION', 'warning', 112_500, 90_000],
    ]);
    expect(parts.every((f) => f.check === 'part-length' && f.target === f.segmentKey)).toBe(true);
  });

  it("holds a connective part's narrated length, not its rendered one, to the range its narration was written for", () => {
    const keys = manifestOf(order.map((o) => o.segmentKey));
    // A transition narrated for 14.5 s renders 16.4 s long (a 0.4 s lead-in and a 1.5 s tail): it is inside its 5–15 s.
    const rendered = new Map([...durations, ['T1', 14_500 + connectivePaddingMs('TRANSITION')]]);
    expect(rendered.get('T1')).toBe(16_400);
    expect(brief(coverageFindings(keys, order, rendered, minutesEach))).toEqual(['part-length warning T1 T1']);
    expect(coverageFindings(keys, order, rendered, minutesEach, new Map([['T1', 14_500]]))).toEqual([]);
    // The narration itself too long: named with both lengths.
    const long = coverageFindings(keys, order, rendered, minutesEach, new Map([['T1', 19_000]]));
    expect(long.map((f) => [f.severity, f.measured, f.threshold, f.detail])).toEqual([['blocking', 19_000, 18_750, "T1's narration runs 19.00 s (the segment 16.40 s), outside its planned 5–15 s by more than 25%"]]);
    // What the render adds around each part's narration.
    expect((['COLD_OPEN', 'INTRO', 'TRANSITION', 'CONCLUSION'] as const).map(connectivePaddingMs)).toEqual([1900, 1900, 1900, 1100]);
  });

  it('holds a title flash by its whole length, never by its title read, and never blocks on it (KI-516)', () => {
    // PILOT-DRY-2: "Money that stopped working" read in 1.60 s, in a 3.30 s flash planned at 3-5 s.
    const flashOrder = order.map((o) => (o.segmentKey === 'COLD_OPEN' ? { ...o, plannedSec: { min: 3, max: 5 } } : o));
    const keys = manifestOf(flashOrder.map((o) => o.segmentKey));
    const at = (coldOpen: number) => new Map([...durations, ['COLD_OPEN', coldOpen]]);
    const read = (ms: number) => new Map([['COLD_OPEN', ms]]);
    expect(coverageFindings(keys, flashOrder, at(3300), minutesEach, read(1600), 'TITLE_FLASH')).toEqual([]);
    // A teaser cold open is still held by its narration: the same numbers block.
    expect(brief(coverageFindings(keys, flashOrder, at(3300), minutesEach, read(1600)))).toEqual(['part-length blocking COLD_OPEN COLD_OPEN']);
    expect(brief(coverageFindings(keys, flashOrder, at(3300), minutesEach, read(1600), 'TEASER'))).toEqual(['part-length blocking COLD_OPEN COLD_OPEN']);
    // A long title makes a long flash: said, a warning even beyond 25% (only another title shortens it).
    const long = coverageFindings(keys, flashOrder, at(7400), minutesEach, read(6000), 'TITLE_FLASH');
    expect(long.map((f) => [f.check, f.severity, f.segmentKey, f.measured, f.threshold])).toEqual([['part-length', 'warning', 'COLD_OPEN', 7400, 6250]]);
    expect(long[0]!.detail).toBe("the title flash runs 7.40 s, outside its planned 3–5 s by more than 25%: its length is the episode's title read aloud, which only another title changes");
    // The other parts are held as before.
    expect(brief(coverageFindings(keys, flashOrder, new Map([...at(3300), ['INTRO', 50_001]]), minutesEach, new Map([...read(1600), ['INTRO', 50_001]]), 'TITLE_FLASH'))).toEqual(['part-length blocking INTRO INTRO']);
  });
});

describe('the captions', () => {
  const srt = ['1', '00:00:00,400 --> 00:00:02,000', 'In March 1892, the town', '', '2', '00:00:02,000 --> 00:00:04,500', 'hall clock began', 'to run backwards.', ''].join('\n');
  const vtt = ['WEBVTT', '', '00:00:00.400 --> 00:00:02.000', 'In March 1892, the town', '', '00:00:02.000 --> 00:00:04.500', 'hall clock began', 'to run backwards.', ''].join('\n');

  it('reads SRT and WebVTT cues alike', () => {
    const cues: Cue[] = [
      { startMs: 400, endMs: 2000, text: 'In March 1892, the town' },
      { startMs: 2000, endMs: 4500, text: 'hall clock began to run backwards.' },
    ];
    expect(parseCues(srt)).toEqual(cues);
    expect(parseCues(vtt)).toEqual(cues);
    expect(parseCues(srt.replace(/\n/g, '\r\n'))).toEqual(cues);
    expect(parseCues('')).toEqual([]);
  });

  it('wants cues, inside the master, apart, alike in both files, and the narration words (± 2%; ± 0.5% warns)', () => {
    const cues = parseCues(srt);
    expect(captionFindings(cues, cues, 5000, 11)).toEqual([]);
    expect(captionFindings([], [], 5000, 11).map((f) => [f.severity, f.detail])).toEqual([['blocking', 'the captions have no cues']]);
    const late = [cues[0]!, { ...cues[1]!, startMs: 1900, endMs: 5200 }];
    expect(captionFindings(late, cues, 5000, 11).map((f) => f.detail)).toEqual([
      '1 cue(s) end after the master does (00:05): the first at 00:01',
      '1 cue(s) start before the one before them ends: the first at 00:01',
      'the SRT (2 cues) and WebVTT (2 cues) files disagree',
    ]);
    expect(captionFindings([{ startMs: 3000, endMs: 3000, text: 'x' }], [{ startMs: 3000, endMs: 3000, text: 'x' }], 5000, 1).map((f) => f.detail)).toEqual(['1 cue(s) have no valid time']);
    // 11 caption words against 12 narration words blocks; 100 against 101 or 102 warns (1%, 2%), against 103 blocks.
    const words = (narration: number) => captionFindings(cues, cues, 5000, narration).map((f) => [f.severity, f.measured, f.threshold]);
    expect(words(11)).toEqual([]);
    expect(words(12)).toEqual([['blocking', 0.0833, 0.02]]);
    expect(captionFindings(cues, cues, 5000, 0).map((f) => f.measured)).toEqual([1]);
    const many = Array.from({ length: 100 }, (_, i) => ({ startMs: i * 100, endMs: i * 100 + 90, text: i === 99 ? 'word.' : 'word' }));
    expect(captionFindings(many, many, 20_000, 101).map((f) => [f.severity, f.measured, f.threshold])).toEqual([['warning', 0.0099, 0.005]]);
    expect(captionFindings(many, many, 20_000, 102).map((f) => [f.severity, f.measured, f.threshold])).toEqual([['warning', 0.0196, 0.005]]);
    expect(captionFindings(many, many, 20_000, 103).map((f) => [f.severity, f.measured, f.threshold])).toEqual([['blocking', 0.0291, 0.02]]);
    expect(captionFindings(many, many, 20_000, 100)).toEqual([]);
  });

  it('warns, never blocks, when no cue ends a sentence (PILOT-DRY D10): the punctuation was lost on the way to the cues', () => {
    // As PILOT-DRY's pilot assembled them: the words all there, no full stop, question or exclamation mark anywhere.
    const line = (i: number, text: string) => ({ startMs: i * 2000, endMs: i * 2000 + 1900, text });
    const runOn = ['promise you that nobody made up', 'a single one of these Trading took', 'place in rooms above the taverns', 'and the price of 1.5 bulbs rose', 'until a single bulb cost a house', 'and then one morning nobody came'].map((t, i) => line(i, t));
    const words = runOn.reduce((n, c) => n + c.text.split(' ').length, 0);
    expect(words).toBeGreaterThanOrEqual(CAPTION_SENTENCE_MIN_WORDS);
    const found = captionFindings(runOn, runOn, 20_000, words);
    expect(found.map((f) => [f.check, f.area, f.severity, f.target, f.measured, f.threshold])).toEqual([['captions', 'captions', 'warning', 'ASSEMBLY', 0, 1]]);
    expect(found[0]!.detail).toBe('no caption ends a sentence: none of the 6 cues has a full stop, question mark or exclamation mark, so sentences run together on screen');
    // One sentence end anywhere is enough: a full stop, a question mark (before a closing quote), an ellipsis.
    for (const end of ['came.', 'came?”', 'came…', 'came!']) {
      const fixed = runOn.map((c, i) => (i === 5 ? { ...c, text: `and then one morning nobody ${end}` } : c));
      expect(captionFindings(fixed, fixed, 20_000, words), end).toEqual([]);
    }
    // (The point in "1.5" above is no sentence end.) A short line with none is not judged.
    const short = runOn.slice(0, 2);
    expect(captionFindings(short, short, 20_000, short.reduce((n, c) => n + c.text.split(' ').length, 0))).toEqual([]);
  });
});

describe('the vision findings and the report', () => {
  it('blocks on a placed brand finding at severity blocking, and aims QA only at a review that is not complete', () => {
    const out = fromReview({
      status: 'failed',
      calls: 2,
      sheets: 4,
      frames: 40,
      failures: ['call 2 (sheets 4–4): refused'],
      estimatedUsd: 0.2,
      budget: false,
      findings: [
        { frame: 'S1 @ 00:20', kind: 'photoreal', severity: 'blocking', blocks: true, detail: 'a photo', segmentKey: 'S1', atMs: 20_300 },
        { frame: 'T1 @ 00:27', kind: 'text-artifact', severity: 'blocking', blocks: false, detail: 'garbled', segmentKey: 'T1', atMs: 27_900 },
        { frame: 'nowhere', kind: 'other', severity: 'warning', blocks: false, detail: '?' },
        // A brand finding nobody can place does not block by itself (no segment could be fixed for it): the review is failed instead.
        { frame: 'the second frame', kind: 'off-model-mascot', severity: 'blocking', blocks: true, detail: 'blue casing' },
      ],
    });
    expect(brief(out)).toEqual(['vision blocking S1 S1', 'vision warning T1 T1', 'vision warning EPISODE ', 'vision warning EPISODE ', 'vision-review blocking QA ']);
    expect(out[1]!.detail).toBe('T1 @ 00:27: text-artifact (the reviewer called it blocking; only a brand rule blocks): garbled');
    expect(out[3]!.detail).toBe('the second frame: off-model-mascot (its frame names no segment of the episode): blue casing');
    expect(out[4]!.detail).toBe('the vision review is not complete, so the episode cannot pass: call 2 (sheets 4–4): refused. Run QA again');
    expect(out.every((f) => f.area === 'visuals' && f.source === 'vision')).toBe(true);
    // QA is the target of the review-failed finding only; a review that answered names none.
    expect(out.filter((f) => f.target === 'QA').map((f) => f.check)).toEqual(['vision-review']);
    const done = fromReview({ status: 'done', calls: 1, sheets: 1, frames: 3, failures: [], estimatedUsd: 0.1, budget: false, findings: [{ frame: 'nowhere', kind: 'other', severity: 'warning', blocks: false, detail: '?' }] });
    expect(brief(done)).toEqual(['vision warning EPISODE ']);
  });

  it('aims a review that failed for its price at EPISODE, under its own check: running QA again would clear nothing', () => {
    const out = fromReview({ status: 'failed', calls: 0, sheets: 36, frames: 432, failures: ['the review was not started: its 12 call(s) are estimated at $1.03 together, and this QA has spent $0.0000 of the $1.00 its review may cost'], estimatedUsd: 0, budget: true, findings: [] });
    expect(brief(out)).toEqual(['vision-review-budget blocking EPISODE ']);
    expect(out[0]!.detail).toBe(
      "the vision review was not made in full, so the episode cannot pass: the review was not started: its 12 call(s) are estimated at $1.03 together, and this QA has spent $0.0000 of the $1.00 its review may cost. Running QA again as it is changes nothing: the review's ceiling, the frame project's cap or the QA model has to change first",
    );
    expect(out.some((f) => f.target === 'QA')).toBe(false);
  });

  it('scores each area 100 less 50 per blocking finding and 10 per warning, and caps the whole at 49 while anything blocks', () => {
    const f = (area: EpisodeQaFinding['area'], severity: EpisodeQaFinding['severity']): EpisodeQaFinding => ({ check: 'captions', area, severity, target: 'ASSEMBLY', detail: 'x', measured: null, threshold: null, source: 'deterministic' });
    expect(areaScore([f('sound', 'warning'), f('sound', 'warning')], 'sound')).toBe(80);
    expect(areaScore([f('sound', 'blocking'), f('sound', 'blocking'), f('sound', 'warning')], 'sound')).toBe(0);
    const clean = qaDocument([], { manifestHash: 'h' });
    expect(clean).toMatchObject({ overallScore: 100, scoreUse: 'display-only', warnings: [], blockingErrors: [], manifestHash: 'h' });
    expect(QA_SCORE_USE).toBe('display-only');
    expect(Object.keys(clean.areas)).toEqual([...QA_AREAS]);
    const warned = qaDocument([f('captions', 'warning')], {});
    expect(warned.overallScore).toBe(98);
    expect(warned.warnings).toEqual([{ category: 'SUBTITLE_ALIGNMENT', message: 'x', ref: 'ASSEMBLY', ...f('captions', 'warning') }]);
    const blocked = qaDocument([{ ...f('picture', 'blocking'), segmentKey: 'S1', check: 'black' }], {});
    expect(blocked).toMatchObject({ overallScore: 49, categoryScores: { TECHNICAL_RENDER: 50, AUDIO_QUALITY: 100 } });
    expect(blocked.blockingErrors[0]).toMatchObject({ category: 'TECHNICAL_RENDER', ref: 'S1', check: 'black' });
    expect(QaFindings.safeParse(blocked).success).toBe(true);
  });

  it('needs its own model', () => {
    expect(() => createEpisodeQaStage({ qaModel: ' ' })).toThrow(/QA_MODEL/);
    expect(createEpisodeQaStage({ qaModel: 'test-qa-model' })).toMatchObject({ type: 'EPISODE_QA', mock: false });
  });
});

describe('the presenter’s time on screen (SW-024)', () => {
  /** An episode of 38 s: him full frame in his segments (the cold open's fallbacks and closer), the narrator in the stories and over the cold open's clips. */
  const parts = (o: { s1?: number; s2?: number; measured?: boolean } = {}): PresenterTime[] => [
    { key: 'COLD_OPEN', role: 'COLD_OPEN', durationMs: 6_000, fullFrameMs: 2_000, narratorMs: 3_000, measured: true },
    { key: 'INTRO', role: 'INTRO', durationMs: 4_000, fullFrameMs: 4_000, narratorMs: 0, measured: true },
    { key: 'S1', role: 'STORY', durationMs: 10_000, fullFrameMs: 0, narratorMs: o.s1 ?? 7_500, measured: true },
    { key: 'T1', role: 'TRANSITION', durationMs: 3_000, fullFrameMs: 3_000, narratorMs: 0, measured: true },
    { key: 'S2', role: 'STORY', durationMs: 10_000, fullFrameMs: 0, narratorMs: o.s2 ?? 6_000, measured: o.measured ?? true },
    { key: 'CONCLUSION', role: 'CONCLUSION', durationMs: 5_000, fullFrameMs: 5_000, narratorMs: 0, measured: true },
  ];
  const NARRATOR = { targetCoverage: 0.75, minCoverage: 0.6 };

  it('is his full-frame time, the stories’ narrator time and the cold open’s, over the episode', () => {
    const c = presenterCoverage(parts(), NARRATOR);
    expect(c).toEqual({
      coverage: +(30_500 / 38_000).toFixed(4),
      target: 0.75,
      min: 0.6,
      episodeMs: 38_000,
      onMs: 30_500,
      fullFrameMs: 14_000,
      storiesMs: 13_500,
      coldOpenMs: 3_000,
      segments: [
        { key: 'COLD_OPEN', role: 'COLD_OPEN', onMs: 5_000, share: 0.8333 },
        { key: 'INTRO', role: 'INTRO', onMs: 4_000, share: 1 },
        { key: 'S1', role: 'STORY', onMs: 7_500, share: 0.75 },
        { key: 'T1', role: 'TRANSITION', onMs: 3_000, share: 1 },
        { key: 'S2', role: 'STORY', onMs: 6_000, share: 0.6 },
        { key: 'CONCLUSION', role: 'CONCLUSION', onMs: 5_000, share: 1 },
      ],
      unmeasured: [],
    });
    // A part is held to its segment: never more than its length, full frame and corner together.
    const over = presenterCoverage([{ key: 'COLD_OPEN', role: 'COLD_OPEN', durationMs: 6_000, fullFrameMs: 4_000, narratorMs: 5_000, measured: true }], NARRATOR);
    expect(over).toMatchObject({ onMs: 6_000, fullFrameMs: 4_000, coldOpenMs: 2_000, coverage: 1 });
  });

  it('warns below the floor only: at or above it is no finding', () => {
    // Above the floor (and under the target): nothing.
    expect(presenterCoverageFindings(presenterCoverage(parts(), NARRATOR))).toEqual([]);
    // At the floor: 22 800 of 38 000 is 0.6 exactly.
    const at = presenterCoverage(parts({ s1: 3_000, s2: 2_800 }), NARRATOR);
    expect(at.coverage).toBe(0.6);
    expect(presenterCoverageFindings(at)).toEqual([]);
    // Below it: one warning aimed at the episode, in the visuals; never blocking.
    const below = presenterCoverage(parts({ s1: 3_000, s2: 0, measured: false }), NARRATOR);
    expect(below.coverage).toBe(+(20_000 / 38_000).toFixed(4));
    expect(below.unmeasured).toEqual(['S2']);
    const found = presenterCoverageFindings(below);
    expect(brief(found)).toEqual(['presenter-coverage warning EPISODE ']);
    expect(found[0]).toMatchObject({ area: 'visuals', source: 'deterministic', measured: below.coverage, threshold: 0.6 });
    expect(found[0]!.detail).toBe("the presenter is on screen 53% of the episode, below the channel's floor of 60% (target 75%); S2 records no time on screen (counted as none)");
    // In the report it is a warning: nothing blocks for it.
    const doc = qaDocument(found, { measured: { presenter: below } });
    expect(doc).toMatchObject({ blockingErrors: [], warnings: [{ check: 'presenter-coverage', category: 'VISUAL_QUALITY', ref: 'EPISODE' }], measured: { presenter: { coverage: below.coverage, target: 0.75, min: 0.6 } } });
    expect(QaFindings.safeParse(doc).success).toBe(true);
  });
});
