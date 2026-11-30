import type { AnimationEstimateView, AnimationRenderReport, JobView, ProjectStoryboardView } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import {
  animationNote,
  approvedVersion,
  audioType,
  confirmKey,
  confirmText,
  costText,
  defaultVersion,
  emporiumText,
  estimateText,
  guessArea,
  hasAnimationPage,
  levelsText,
  pacingText,
  plainReason,
  renderLabel,
  renderLine,
  renderRequest,
  scenesText,
  sourcesText,
  speedText,
  uploadMeta,
  versionChoices,
  EMPTY_UPLOAD,
} from './animation-plan.ts';

const job = (status: JobView['status']) => ({ id: `job-${status}`, type: 'ANIMATION_RENDER', status }) as JobView;
const board = (over: Partial<ProjectStoryboardView> = {}) => ({ id: 'sb-1', version: 1, status: 'IN_REVIEW', scope: 'PARTIAL', approved: null, ...over }) as ProjectStoryboardView;

const estimate = (over: Partial<AnimationEstimateView> = {}): AnimationEstimateView => ({
  storyboardId: '01900000-0000-7000-8000-000000000001',
  version: 1,
  status: 'APPROVED',
  shots: 16,
  stageShots: 12,
  mappedShots: 4,
  sections: 2,
  aiCalls: 2,
  aiUsd: 0.38,
  newImages: 6,
  imageUsdEach: 0.002,
  imagesUsd: 0.012,
  totalUsd: 0.392,
  ceilingUsd: 3,
  channel: { id: 'ch', slug: 'history-economics', name: 'History & Economics' },
  eligibleTracks: 12,
  blocked: null,
  mock: { ai: false, image: false, storage: false },
  ...over,
});

const report = (over: Partial<AnimationRenderReport> = {}): AnimationRenderReport => ({
  width: 1920,
  height: 1080,
  durationMs: 110_000,
  scenes: { total: 16, byTemplate: { stage: 12, map: 2, chart: 1, motion: 1 }, bySource: { choreography: 10, fallback: 2, mapped: 3, title: 1 }, list: [] },
  fallbacks: [{ shotKey: 'SH004', reasons: ['an unknown pose'] }],
  newCast: [{ kind: 'character', key: 'pieter', costUsd: 0.002 }],
  missingCast: [],
  music: { narrationOnly: false, coverage: 0.4, cues: [{ trackId: 't', title: 'Clair de Lune', startMs: 0, endMs: 8000, role: 'feature', tone: 'wonder', reason: 'the title' }], attributions: ['Music: Clair de Lune — PM Music'], notes: [] },
  levels: { ok: true, rule: { speechDb: 20, gapDb: 8 }, cues: [{ speechRatioDb: 23.46, gapRatioDb: 9.1 }], bus: { speechRatioDb: 22.1, gapRatioDb: null, ok: true } },
  loudness: { integratedLufs: -14, truePeakDb: -1.2 },
  stillCheck: { maxStaticHoldMs: 3000, ok: true, scenes: [] },
  probe: null,
  checks: [{ name: 'probe', ok: true, detail: '1920×1080' }],
  checksPassed: true,
  render: { frames: 3300, framesPerSecond: 7.25, renderMs: 455_000, bundleMs: 4000 },
  costs: { estimateUsd: 0.39, ceilingUsd: 3, spentUsd: 0.2512, aiUsd: 0.24, imagesUsd: 0.0112 },
  stepsMs: { total: 512_000 },
  ...over,
});

describe('where a render stands', () => {
  it('the approved version that stands, and the Animation pill', () => {
    expect(approvedVersion({ storyboard: null })).toBeNull();
    expect(approvedVersion({ storyboard: board() })).toBeNull();
    expect(approvedVersion({ storyboard: board({ status: 'APPROVED' }) })).toBe(1);
    expect(approvedVersion({ storyboard: board({ version: 3, status: 'IN_REVIEW', approved: { version: 2, stale: false } }) })).toBe(2);
    expect(approvedVersion({ storyboard: board({ version: 3, approved: { version: 2, stale: true } }) })).toBeNull();
    expect(hasAnimationPage({ storyboard: board(), jobs: [] })).toBe(false);
    expect(hasAnimationPage({ storyboard: board(), jobs: [job('FAILED')] })).toBe(true);
    expect(animationNote({ storyboard: board({ status: 'APPROVED' }), jobs: [] })).toBe('ready to render');
    expect(animationNote({ storyboard: board({ status: 'APPROVED' }), jobs: [job('RUNNING'), job('SUCCEEDED')] })).toBe('rendering…');
    expect(animationNote({ storyboard: board({ status: 'APPROVED' }), jobs: [job('FAILED'), job('SUCCEEDED')] })).toBe('rendered');
    expect(animationNote({ storyboard: board({ status: 'APPROVED' }), jobs: [job('FAILED')] })).toBe('render failed');
  });
});

describe('choosing the version and confirming', () => {
  const versions = [
    { id: 'v3', version: 3, status: 'IN_REVIEW', scope: 'FULL' },
    { id: 'v2', version: 2, status: 'APPROVED', scope: 'PARTIAL' },
    { id: 'v1', version: 1, status: 'APPROVED', scope: 'PARTIAL' },
  ] as const;

  it('in-review versions are shown, disabled with why; the newest approved is the default', () => {
    const choices = versionChoices(versions);
    expect(choices.map((c) => c.label)).toEqual(['Storyboard v3 — in review', 'Storyboard v2 (preview) — approved', 'Storyboard v1 (preview) — approved']);
    expect(choices[0]!.reason).toBe('Only an approved version is rendered: v3 is in review');
    expect(defaultVersion(choices)?.id).toBe('v2');
    expect(defaultVersion(choices, 'v1')?.id).toBe('v1');
    expect(defaultVersion(choices, 'v3')?.id).toBe('v2');
    expect(defaultVersion(versionChoices([versions[0]]))).toBeNull();
  });

  it('the estimate, the paid button and what is sent', () => {
    expect(estimateText(estimate())).toBe('about $0.39: 6 new character/set images and the model calls (art direction, choreography, picture checks, look review)');
    expect(estimateText(estimate({ newImages: 1 }))).toBe('about $0.39: 1 new character/set image and the model calls (art direction, choreography, picture checks, look review)');
    expect(estimateText(estimate({ totalUsd: null }))).toMatch(/^Cannot be priced/);
    expect(renderLabel(estimate())).toBe('Render the animated video (paid, at most $3.00)');
    expect(renderRequest(estimate())).toEqual({ storyboardId: estimate().storyboardId, version: 1, confirm: true, maxCostUsd: 3 });
    expect(confirmText(estimate())).toBe("I confirm a paid render of storyboard v1: an estimate of $0.39 for 6 new images and 2 model calls, never more than $3.00. The project's status does not change.");
  });

  it('the confirmation belongs to exactly this request and estimate', () => {
    const key = confirmKey(estimate());
    expect(confirmKey(estimate())).toBe(key);
    for (const other of [estimate({ version: 2 }), estimate({ storyboardId: '01900000-0000-7000-8000-000000000002' }), estimate({ totalUsd: 0.5 }), estimate({ newImages: 7 }), estimate({ ceilingUsd: 2 })]) expect(confirmKey(other)).not.toBe(key);
    // What does not change the request or the cost does not ask again.
    expect(confirmKey(estimate({ eligibleTracks: 3 }))).toBe(key);
  });

  it("server reasons without operators' codes", () => {
    expect(plainReason('An animated render is already running (job 01900000-0000-7000-8000-000000000001)')).toBe('An animated render is already running');
    expect(plainReason('The estimate ($4.10) is above the ceiling per render ($3, ANIMATION_MAX_COST_USD)')).toBe('The estimate ($4.10) is above the ceiling per render ($3)');
    expect(plainReason('The music files need real storage: MOCK storage is in memory and would be emptied by a restart (set STORAGE_PROVIDER=s3)')).toBe('The music files need real storage: MOCK storage is in memory and would be emptied by a restart');
    expect(plainReason('Storyboard v2 is in review: only an approved version is rendered')).toBe('Storyboard v2 is in review: only an approved version is rendered');
  });
});

describe('a render in words', () => {
  it('the line in the list', () => {
    expect(renderLine({ storyboardVersion: 1, status: 'SUCCEEDED', checksPassed: true, costUsd: 0.25, report: report() })).toBe('Storyboard v1 · Finished · 1:50 · checks passed · spent $0.25');
    expect(renderLine({ storyboardVersion: 2, status: 'RUNNING', checksPassed: null, costUsd: null, report: null })).toBe('Storyboard v2 · Rendering');
  });

  it('scenes by type and how they were staged', () => {
    expect(scenesText(report().scenes.byTemplate)).toBe('12 cartoon scenes, 2 maps, 1 chart, 1 title or motion card');
    expect(scenesText({})).toBe('no scenes');
    expect(sourcesText(report().scenes.bySource)).toBe('10 choreographed by the model, 3 drawn from the storyboard, 2 simple staging (fallback), 1 title card');
  });

  it('the music level check: pass or fail with the measured dB below the voice', () => {
    expect(levelsText(report())).toEqual({ ok: true, text: 'Pass: under speech the music is at least 22.1 dB below the voice (the rule: 20 dB); between narration at least 9.1 dB below (the rule: 8 dB).' });
    expect(levelsText(report({ levels: { ok: false, rule: { speechDb: 20 }, cues: [{ speechRatioDb: 14.04 }] } })).text).toBe('Fail: under speech the music is at least 14.0 dB below the voice (the rule: 20 dB).');
    expect(levelsText(report({ levels: null, music: { ...report().music, narrationOnly: true } }))).toEqual({ ok: null, text: 'No music: the video is narration only, so there is nothing to measure.' });
  });

  it('render speed and cost', () => {
    expect(speedText(report())).toBe('3,300 frames at 7.3 frames a second (7:35 of rendering), 8:32 in all.');
    expect(speedText(report({ render: null }))).toBe('Render speed not recorded.');
    expect(costText(report().costs)).toBe('Spent $0.25 of an estimate of $0.39 (at most $3.00): $0.24 choreography, $0.01 images.');
  });
});

describe('channels and the music library', () => {
  it('a note guesses its area (the person changes it)', () => {
    expect(guessArea('The music is far too loud')).toBe('music');
    expect(guessArea('Captions cover the faces')).toBe('captions');
    expect(guessArea('The opening holds still too long')).toBe('pacing');
    expect(guessArea('Characters look photoreal')).toBe('visual');
    expect(guessArea('Hmm')).toBe('other');
  });

  it('pacing in words', () => {
    expect(pacingText({ maxStaticHoldMs: 3000, maxShotMs: 8000, cutsPerSentence: 1, jokesPerMinute: null })).toEqual(['Something moves at least every 3 s (no still holds).', 'No shot longer than 8 s.', 'About 1 cut per narrated sentence.', 'No target for comic beats.']);
  });

  it("an upload's licence fields, or what is missing", () => {
    expect(uploadMeta(EMPTY_UPLOAD)).toEqual({ meta: null, problem: 'Give the track a title.' });
    expect(uploadMeta({ ...EMPTY_UPLOAD, title: 'Prelude' }).problem).toBe('Say under which licence the track may be used.');
    expect(uploadMeta({ ...EMPTY_UPLOAD, title: 'Prelude', licence: 'CC BY 4.0' }).problem).toBe('Choose at least one tone.');
    expect(uploadMeta({ ...EMPTY_UPLOAD, title: 'Prelude', licence: 'CC BY 4.0', tones: ['serious'], originUrl: 'not a link' }).problem).toBe('The source link must be a full web address (https://…).');
    expect(uploadMeta({ ...EMPTY_UPLOAD, title: ' Prelude ', licence: 'CC BY 4.0', attribution: 'Music: Prelude', tones: ['serious', 'wonder'], energy: 1, instrumentation: 'piano, strings ,' })).toEqual({
      meta: { source: 'OTHER', title: 'Prelude', artist: null, licence: 'CC BY 4.0', attribution: 'Music: Prelude', originUrl: null, tags: { tones: ['serious', 'wonder'], energy: 1, instrumentation: ['piano', 'strings'] } },
      problem: null,
    });
    expect(audioType({ name: 'a.wav', type: '' })).toBe('audio/wav');
    expect(audioType({ name: 'a.bin', type: 'audio/x-flac' })).toBe('audio/x-flac');
    expect(audioType({ name: 'a.txt', type: 'text/plain' })).toBeNull();
  });

  it("the Emporium's progress", () => {
    const base = { running: false, total: 0, done: 0, imported: 0, skipped: 0, failed: [], current: null, startedAt: null, finishedAt: null };
    expect(emporiumText(base)).toBeNull();
    expect(emporiumText({ ...base, running: true, total: 28, done: 3, imported: 2, skipped: 1, current: 'clair-de-lune', startedAt: 'x' })).toBe('Importing 3 of 28 (now: clair de lune): 2 new, 1 already in the library.');
    expect(emporiumText({ ...base, total: 28, done: 28, imported: 26, skipped: 1, failed: [{ key: 'a', error: 'e' }], startedAt: 'x', finishedAt: 'y' })).toBe('Finished: 26 new, 1 already in the library, 1 failed (of 28).');
  });
});
