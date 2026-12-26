import { INFORMATION_CHECKS, ImportTrackInput, type AnimationEstimateView, type AnimationRenderReport, type AnimationRenderSummaryView, type AnimationRenderView, type JobView, type ProjectStoryboardView } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { EMPORIUM_TRACKS, emporiumFileName, emporiumImport } from '../../../modules/animation/src/music/emporium.ts';
import {
  animationNote,
  approvedVersion,
  audioType,
  checkName,
  checkWord,
  checksLine,
  confirmKey,
  confirmText,
  costText,
  defaultVersion,
  emporiumForFile,
  emporiumForm,
  emporiumOption,
  emporiumRefusal,
  emporiumText,
  estimateText,
  guessArea,
  hasAnimationPage,
  informs,
  lastLikeText,
  levelsText,
  lookWords,
  megabytes,
  pacingText,
  pillWord,
  plainReason,
  progressWords,
  renderLabel,
  renderLine,
  renderRequest,
  scenesText,
  sourcesText,
  speedText,
  uploadMeta,
  uploadSize,
  versionChoices,
  EMPTY_UPLOAD,
} from './animation-plan.ts';
import { NO_FULL_PRICE, askedSaid, personChoices, triedWords, castReviewSaid, lastStepWords, mockText, renderProgressEvent, noFullPrice } from './animation-plan.ts';
import { againRequest, linkedOutside, linkedRender, openRender, renderRetry, renderSummary, renderWithReport, withLinked } from './animation-plan.ts';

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
    // NS-2: another look is another film: a confirmation given for the first does not carry over.
    const look = { period: 'Tokyo', modern: false, unsure: null };
    expect(confirmKey(estimate({ look: { ...look, modern: true } }))).not.toBe(confirmKey(estimate({ look })));
    // What does not change the request or the cost does not ask again.
    expect(confirmKey(estimate({ eligibleTracks: 3 }))).toBe(key);
  });

  it('NS-2: the look is said before the render is paid for, with the one change that is still open', () => {
    const look = { period: 'Tokyo', modern: false, unsure: 'Its time and place name no year, so it is taken for a story of the past.' };
    expect(lookWords(estimate({ look: { ...look, chosen: null, choosable: true } }))).toEqual({
      line: 'Drawn as a story of the past (Tokyo).', unsure: look.unsure, other: { look: 'MODERN', label: 'Draw it as a story of today' }, undo: null,
    });
    expect(lookWords(estimate({ look: { period: 'Tokyo, present day', modern: true, unsure: null, chosen: 'MODERN', choosable: true } }))).toEqual({
      line: 'Drawn as a story of today (Tokyo, present day), as you chose.', unsure: null, other: { look: 'PERIOD', label: 'Draw it as a story of the past' }, undo: 'Let the story decide',
    });
    // Its first render has started: said, with nothing to press.
    expect(lookWords(estimate({ look: { ...look, unsure: null, chosen: 'PERIOD', choosable: false } }))).toEqual({ line: 'Drawn as a story of the past (Tokyo), as you chose.', unsure: null, other: null, undo: null });
    // An older server says no look, or no choice.
    expect(lookWords(estimate({}))).toBeNull();
    expect(lookWords(estimate({ look }))).toMatchObject({ other: null, undo: null });
  });

  it('NS-4: what the last render like this one really cost is said beside the estimate', () => {
    const lastLike = { estimateUsd: 12.12, spentUsd: 23.8, limitUsd: 25, newImages: 120, finishedAt: '2026-12-20T00:00:00.000Z' };
    expect(lastLikeText(estimate({ ceilingUsd: 25, lastLike }))).toMatch(/^The last render like this one was estimated at .*12\.12.* and cost .*23\.80.*, as many pictures are drawn again until they pass their check\. Plan for about that much\. This one stops at .*25.*\.$/);
    expect(lastLikeText(estimate({ ceilingUsd: 25, lastLike: { ...lastLike, spentUsd: 12.5 } }))).not.toContain('drawn again');
    expect(lastLikeText(estimate({ lastLike: null }))).toBeNull();
    expect(lastLikeText(estimate({}))).toBeNull();
  });

  it("server reasons without operators' codes", () => {
    expect(plainReason('An animated render is already running (job 01900000-0000-7000-8000-000000000001)')).toBe('An animated render is already running');
    expect(plainReason('The estimate ($4.10) is above the ceiling per render ($3, ANIMATION_MAX_COST_USD)')).toBe('The estimate ($4.10) is above the ceiling per render ($3)');
    expect(plainReason('The music files need real storage: MOCK storage is in memory and would be emptied by a restart (set STORAGE_PROVIDER=s3)')).toBe('The music files need real storage: MOCK storage is in memory and would be emptied by a restart');
    expect(plainReason('Storyboard v2 is in review: only an approved version is rendered')).toBe('Storyboard v2 is in review: only an approved version is rendered');
  });
});

const rid = (n: number) => `01900000-0000-7000-8000-${String(n).padStart(12, '0')}`;
/** A render read by itself (with its report). */
const full = (over: Partial<AnimationRenderView> = {}): AnimationRenderView => ({
  id: rid(1),
  projectId: 'project-1',
  storyboardId: 'sb-1',
  storyboardVersion: 1,
  voiceAssemblyId: null,
  status: 'FAILED',
  jobId: null,
  assetId: null,
  videoUrl: null,
  estimateUsd: 0.4,
  maxCostUsd: 3,
  costUsd: null,
  error: null,
  checksPassed: null,
  report: null,
  createdBy: null,
  createdAt: '2026-03-01T10:00:00.000Z',
  finishedAt: null,
  ...over,
});
/** The same render as the list carries it. */
const line = (n: number, over: Partial<AnimationRenderSummaryView> = {}): AnimationRenderSummaryView => ({ ...renderSummary(full({ id: rid(n), createdAt: `2026-03-${String(n).padStart(2, '0')}T10:00:00.000Z` })), ...over });

describe('the render the page opens (the list carries the newest renders, each without its report)', () => {
  it('a render of the list and its report, read apart, make the render the page shows; and back', () => {
    const one = full({ status: 'SUCCEEDED', checksPassed: true, costUsd: 0.25, videoUrl: '/api/assets/a/content', report: report() });
    const listed = renderSummary(one);
    expect(listed).not.toHaveProperty('report');
    expect(listed.durationMs).toBe(report().durationMs);
    expect(renderWithReport(listed, one.report)).toEqual(one);
    expect(renderWithReport(renderSummary(full()), null)).toEqual(full());
  });

  it('opens the render its link names, else the newest while it is being made or has failed, else the newest finished one', () => {
    const list = [line(5, { status: 'RUNNING' }), line(4, { status: 'FAILED' }), line(3, { status: 'SUCCEEDED' }), line(2, { status: 'SUCCEEDED' })];
    expect(openRender(list, rid(2))?.id).toBe(rid(2));
    // The newest is being made: it is the one opened (how far it is), not the older finished video.
    expect(openRender(list, null)?.id).toBe(rid(5));
    expect(openRender(list, rid(99))?.id).toBe(rid(5));
    expect(openRender([line(5, { status: 'QUEUED' }), ...list.slice(2)], null)?.id).toBe(rid(5));
    // The newest failed: it is the one opened (why it failed), though an older one finished.
    expect(openRender(list.slice(1), null)?.id).toBe(rid(4));
    // The newest finished: it is opened, whatever failed before it.
    expect(openRender([line(6, { status: 'SUCCEEDED' }), ...list], null)?.id).toBe(rid(6));
    expect(openRender(list.slice(2), null)?.id).toBe(rid(3));
    expect(openRender(list.slice(0, 2), null)?.id).toBe(rid(5));
    expect(openRender([], null)).toBeNull();
    // The link's render is being read by itself: no other render is opened in the meantime.
    expect(openRender(list, rid(99), true)).toBeNull();
    expect(openRender(list, rid(2), true)?.id).toBe(rid(2));
  });

  it('a render the link names is read by itself only where the list does not hold it', () => {
    const list = [line(5), line(4)];
    expect(linkedOutside(list, rid(1))).toBe(true);
    expect(linkedOutside(list, rid(4))).toBe(false);
    expect(linkedOutside(list, null)).toBe(false);
    expect(linkedOutside(list, 'not-a-render')).toBe(false);
  });

  it('what that read gives: this project\'s render, none, or wait', () => {
    const old = full({ id: rid(1), status: 'SUCCEEDED', report: report() });
    expect(linkedRender({ data: old, failed: false, listReading: false }, 'project-1')).toEqual(renderSummary(old));
    expect(linkedRender({ data: old, failed: false, listReading: false }, 'project-2')).toBeNull();
    expect(linkedRender({ data: undefined, failed: true, listReading: false }, 'project-1')).toBeNull();
    // A render just started: its link is set while the list is read again, and the page opens what it did before.
    expect(linkedRender({ data: undefined, failed: false, listReading: true }, 'project-1')).toBeNull();
    expect(linkedRender({ data: undefined, failed: false, listReading: false }, 'project-1')).toBeUndefined();
  });

  it('the link\'s render takes its place in the list, newest first', () => {
    const list = [line(5), line(4), line(2)];
    expect(withLinked(list, line(1)).map((r) => r.id)).toEqual([rid(5), rid(4), rid(2), rid(1)]);
    expect(withLinked(list, line(3)).map((r) => r.id)).toEqual([rid(5), rid(4), rid(3), rid(2)]);
    expect(withLinked(list, line(6)).map((r) => r.id)).toEqual([rid(6), rid(5), rid(4), rid(2)]);
    expect(withLinked(list, line(4)).map((r) => r.id)).toEqual([rid(5), rid(4), rid(2)]);
    expect(withLinked(list, null)).toEqual(list);
  });
});

describe('a render in words', () => {
  it('the line in the list', () => {
    expect(renderLine({ storyboardVersion: 1, status: 'SUCCEEDED', checksPassed: true, costUsd: 0.25, durationMs: report().durationMs })).toBe('Storyboard v1 · Finished · 1:50 · checks passed · spent $0.25');
    expect(renderLine({ storyboardVersion: 2, status: 'RUNNING', checksPassed: null, costUsd: null, durationMs: null })).toBe('Storyboard v2 · Rendering');
    // The list carries a render without its report: the line reads the same off the length alone as off the report.
    expect(renderLine(renderSummary(full({ status: 'SUCCEEDED', checksPassed: true, costUsd: 0.25, report: report() })))).toBe('Storyboard v1 · Finished · 1:50 · checks passed · spent $0.25');
    expect(renderLine(renderSummary(full({ status: 'SUCCEEDED' })))).toBe('Storyboard v1 · Finished');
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

  it('each check by a plain name', () => {
    expect(checkName({ name: 'look' })).toBe('Look review');
    // Who is left standing in a solid thing at their feet (KI-816).
    expect(checkName({ name: 'solids' })).toBe('People inside solid things');
    // What became of a person staged twice in a scene (GROUP-1, KI-834).
    expect(checkName({ name: 'groups' })).toBe('Groups shown by two people');
    expect(checkName({ name: 'danger' })).toBe('People kept back from danger');
    expect(checkName({ name: 'state' })).toBe('Places shown as the story left them');
    // One particular thing's drawing never another of its kind (KIND-1, KI-838).
    expect(checkName({ name: 'kinds' })).toBe('Right drawing for each thing');
    expect(checkName({ name: 'continuity' })).toBe('Cuts within a place');
    // The checks of the finished file, a story's own drawings and what is said against what is shown (KI-895, KI-897, KI-901).
    expect(checkName({ name: 'cast-keys' })).toBe("This story's own drawings");
    expect(checkName({ name: 'flash' })).toBe('Flash frames');
    expect(checkName({ name: 'blank' })).toBe('Blank frames');
    expect(checkName({ name: 'file-picture' })).toBe('Finished file: picture');
    expect(checkName({ name: 'file-sound' })).toBe('Finished file: sound');
    expect(checkName({ name: 'file-scan' })).toBe('Finished file check');
    expect(checkName({ name: 'shown' })).toBe('Said and shown');
  });

  /** Every check a render writes (the names its job and its stages give), each with a name of its own (KI-911). */
  const WRITTEN = [
    'probe', 'music-levels', 'motion', 'music', 'sets', 'style-anchors', 'cast-qa', 'look', 'presenter', 'continuity', 'shown', 'flight', 'solids', 'heads', 'groups', 'kinds',
    'state', 'cast-keys', 'danger', 'sfx-levels', 'sfx', 'people', 'no-pops', 'props-grounded', 'cast', 'captions', 'apart', 'flash', 'blank', 'file-picture', 'file-sound', 'file-scan',
    'narration-level',
  ];

  it('no check is shown by its id (KI-911)', () => {
    expect(checkName({ name: 'props-grounded' })).toBe('Things rest on something');
    expect(checkName({ name: 'presenter' })).toBe('Narrator on screen');
    expect(checkName({ name: 'sfx-levels' })).toBe('Sound effect loudness');
    expect(checkName({ name: 'sfx' })).toBe('Sound effects');
    expect(checkName({ name: 'flight' })).toBe('Flying things');
    expect(checkName({ name: 'heads' })).toBe('Heads clear');
    expect(checkName({ name: 'apart' })).toBe('People not on top of each other');
    expect(checkName({ name: 'sets' })).toBe('Every scene has a place');
    expect(checkName({ name: 'people' })).toBe('People in every scene');
    expect(checkName({ name: 'cast' })).toBe("Only the story's people");
    expect(checkName({ name: 'captions' })).toBe('Nothing hidden by captions');
    expect(checkName({ name: 'narration-level' })).toBe('How even the voice is');
    // The check is of words left floating on the picture, whatever its id says.
    expect(checkName({ name: 'no-pops' })).toBe('No words floating on the picture');
    const names = WRITTEN.map((name) => checkName({ name }));
    // A name of its own, in words: no dashes of an id, none of its short forms.
    expect(new Set(names).size).toBe(WRITTEN.length);
    for (const said of names) expect(said).not.toMatch(/[-_]|\b(sfx|qa|pops|props|probe)\b/i);
    for (const name of INFORMATION_CHECKS) expect(WRITTEN).toContain(name);
    // One added later still reads as words.
    expect(checkName({ name: 'new-check' })).toBe('New check');
  });

  it('a check that only informs is a note, never a failure (KI-911)', () => {
    expect(informs({ name: 'shown' })).toBe(true);
    expect(informs({ name: 'probe' })).toBe(false);
    // The report's pill for a check: its result, and whether it only informs.
    const pill = (c: { name: string; ok: boolean }) => pillWord(c.ok, informs(c));
    expect(pill({ name: 'shown', ok: false })).toBe('note');
    expect(pill({ name: 'shown', ok: true })).toBe('pass');
    expect(pill({ name: 'probe', ok: false })).toBe('fail');
    for (const name of INFORMATION_CHECKS) {
      expect(pill({ name, ok: false })).toBe('note');
      expect(checkWord({ name, ok: false })).toBe('note');
    }
    expect(checkWord({ name: 'motion', ok: false })).toBe('flagged');
    expect(checkWord({ name: 'motion', ok: true })).toBe('passed');
    // A row of the report: the music's row is information too, and a row nothing was checked on has no pill.
    expect(pillWord(false, true)).toBe('note');
    expect(pillWord(false, false)).toBe('fail');
    expect(pillWord(true, true)).toBe('pass');
    expect(pillWord(null, false)).toBeNull();
    expect(pillWord(undefined, true)).toBeNull();
  });

  it('the sample counts only the checks that count, each by its plain name (KI-911)', () => {
    const checks = [
      { name: 'probe', ok: true, detail: '1280×720' },
      { name: 'motion', ok: false, detail: 'a still hold of 4.2 s' },
      { name: 'music', ok: false, detail: 'narration only' },
      { name: 'shown', ok: false, detail: 'named but not in the scene: 2' },
      { name: 'people', ok: true, detail: 'every scene has its people' },
    ];
    expect(checksLine(checks)).toBe('1 of 3 flagged: Motion check (a still hold of 4.2 s).');
    expect(checksLine(checks.filter((c) => c.name !== 'motion'))).toBe('All 2 checks passed.');
  });

  it('what a render is doing now, without frames, parts or scene numbers (KI-911)', () => {
    expect(progressWords('Rendering: 60% (2166/3384 frames)')).toBe('Putting the video together: 60%');
    expect(progressWords('Rendering: 100% (3384/3384 frames)')).toBe('Putting the video together: 100%');
    // The video is being put together, with no percentage on the line.
    expect(progressWords('Rendering 12 scenes, 64.0 s at 1280×720')).toBe('Putting the video together');
    expect(progressWords('Rendering: resumed at scene 4 of 12 after a restart (3 of 6 parts were already drawn)')).toBe('Putting the video together');
    expect(progressWords('Rendering again: 2 of 6 parts are unchanged and kept; drawing from scene 5 of 12')).toBe('Putting the video together');
    // Anything else: the work before and after it.
    expect(progressWords('Paper gaps: 3 closed')).toBe('Working on the pictures and sound');
    expect(progressWords('')).toBe('Working on the pictures and sound');
  });

  it('which part of the work a render is on, from the lines its job writes (KI-964)', () => {
    expect(progressWords('Drawing the cast: picture 34 of 92 (pose the-mayor/points); 30 drawn new so far, the rest already in the library')).toBe('Drawing the people, places and things: 34 of 92');
    expect(progressWords("Sent 24 requests to the AI's batch service (half price), waiting at most 60 minutes")).toBe('Waiting for the AI to answer: it can take up to an hour, and costs half as much this way');
    // The line a render writes before each pause (service-wait.ts, KI-969).
    const line = 'The drawing service is not answering; waiting, nothing is lost (it is asked again in 5 minutes)';
    const said = 'Waiting: a service it needs is not answering. It asks again by itself, and nothing is lost';
    expect(progressWords(line)).toBe(said);
    expect(progressWords('Art direction: designing the cast of this video (a model call)')).toBe('Planning the people, places and things');
    expect(progressWords('Choreographing section 3: 5 shot(s) (answered by the batch service)')).toBe('Planning what happens in each scene');
    expect(progressWords("Director's review: 107 of 107 scene(s) read, 12 under 7 of 10")).toBe('Planning what happens in each scene');
    expect(progressWords("Director's fixes: 12 of 12 scene(s) staged again with the director's notes")).toBe('Putting right the scenes its checks sent back');
    expect(progressWords('Re-staging section precheck.0: 5 shot(s) (a model call)')).toBe('Putting right the scenes its checks sent back');
    expect(progressWords('Staging rules: 9 shot(s) break one before the render')).toBe('Putting right the scenes its checks sent back');
    expect(progressWords('Look review: 107 scene(s) scored')).toBe('Checking how the finished scenes look');
    expect(progressWords('Mixing: narration + 6 music cue(s)')).toBe('Mixing the voice, the music and the sounds');
  });

  it("only the running render's own progress is told, never an earlier job's (KI-964)", () => {
    type P = Parameters<typeof renderProgressEvent>[0];
    const job = (over: object) => ({ type: 'ANIMATION_RENDER', status: 'RUNNING', startedAt: '2026-12-24T10:00:00Z', ...over });
    const event = (createdAt: string, type = 'JOB_PROGRESS') => ({ id: createdAt, type, message: 'Look review: 3 scene(s) scored', createdAt });
    const of = (jobs: object[], events: object[]) => renderProgressEvent({ jobs, events } as unknown as P);
    // Newest first, as the project's page has them.
    expect(of([job({})], [event('2026-12-24T10:05:00Z', 'NOTE'), event('2026-12-24T10:04:00Z'), event('2026-12-24T10:01:00Z')])?.createdAt).toBe('2026-12-24T10:04:00Z');
    // Just started: the newest progress is still of the job before it.
    expect(of([job({})], [event('2026-12-24T03:00:00Z')])).toBeNull();
    expect(of([job({ status: 'QUEUED', startedAt: null })], [event('2026-12-24T10:04:00Z')])).toBeNull();
    expect(of([job({ type: 'VOICE_GENERATION' })], [event('2026-12-24T10:04:00Z')])).toBeNull();
  });

  it('how long ago it last did something, and when that is too long (KI-964)', () => {
    const now = Date.parse('2026-12-24T12:00:00Z');
    const ago = (minutes: number) => lastStepWords(new Date(now - minutes * 60_000).toISOString(), now);
    expect(ago(0)).toEqual({ text: 'Last step: just now.', quiet: false });
    expect(ago(4)).toEqual({ text: 'Last step: 4 min ago.', quiet: false });
    expect(ago(65)).toEqual({ text: 'Last step: 1 h 5 min ago.', quiet: false });
    // An hour is what it waits for the AI at most: nothing is said to be wrong until well past it.
    expect(ago(89)!.quiet).toBe(false);
    expect(ago(100)).toMatchObject({ quiet: true, text: expect.stringMatching(/^No new step for 1 h 40 min, .*Everything it finished is kept/) });
    expect(ago(120)!.text).toMatch(/^No new step for 2 h,/);
    // A server's clock a little ahead of the phone's is "just now", and a time that cannot be read says nothing.
    expect(ago(-2)!.text).toBe('Last step: just now.');
    expect(lastStepWords('not a time', now)).toBeNull();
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

  it("the Emporium's site refusing the server's download, in plain words, with the way that works (SOUND-2)", () => {
    const base = { running: false, total: 28, done: 3, imported: 0, skipped: 0, refused: 0, failed: [], current: null, stopped: null, startedAt: 'x', finishedAt: 'y' };
    expect(emporiumRefusal(base)).toBeNull();
    expect(emporiumRefusal({ ...base, failed: [{ key: 'a', error: 'Download failed: HTTP 404 for https://x', refused: false }] })).toBeNull();
    const failed = ['sugar-plum-fairy', 'bach-prelude-in-c', 'the-swan'].map((key) => ({ key, error: `The site refused the server's download (HTTP 403) of https://x/${key}.wav`, refused: true }));
    const stopped = { ...base, refused: 3, failed, stopped: "the site refused the server's download 3 times in a row" };
    expect(emporiumRefusal(stopped)).toBe(
      "The Emporium's website refused the server's download (3 tracks, so the import stopped asking). It lets a person's browser download its files, but not a server. The way that works: download the tracks in your own browser, then upload them here under “Upload a track”, picking each one from the Emporium's list so its title, licence and credit line are filled in.",
    );
    expect(emporiumText(stopped)).toBe('Stopped after 3 of 28: 0 new, 0 already in the library, 3 failed.');
    // A server older than SOUND-2 sends no count: the flags still tell.
    expect(emporiumRefusal({ ...base, refused: undefined, stopped: undefined, done: 28, failed: [failed[0]!] })).toMatch(/^The Emporium's website refused the server's download \(one track\)\. /);
  });

  it('an Emporium track picked from the list prefills the upload exactly as the import would store it (SOUND-2)', () => {
    for (const t of EMPORIUM_TRACKS) {
      const fields = emporiumImport(t);
      const { meta, problem } = uploadMeta(emporiumForm({ fields }));
      expect(problem, t.key).toBeNull();
      expect(ImportTrackInput.parse(meta), t.key).toEqual(ImportTrackInput.parse(fields));
    }
    const swan = emporiumForm({ fields: emporiumImport(EMPORIUM_TRACKS.find((t) => t.key === 'the-swan')!) });
    expect(swan).toMatchObject({
      source: 'EMPORIUM',
      sourceKey: 'emporium:the-swan',
      title: 'The Swan (Saint-Saëns)',
      artist: 'Philip Milman (PM Music), after Camille Saint-Saëns',
      attribution: "Music: The Swan (Saint-Saëns) — Lud and Schlatt's Musical Emporium (Philip Milman / PM Music), https://pmmusic.pro/downloads/",
      tones: ['melancholy', 'wonder'],
      energy: 1,
      instrumentation: 'cello, piano',
    });
    expect(swan.licence).toMatch(/^Free WAV download from Lud and Schlatt's Musical Emporium/);
    // Other music keeps the source the person chose and no key.
    expect(uploadMeta({ ...EMPTY_UPLOAD, source: 'YOUTUBE_AUDIO_LIBRARY', title: 'Night Walk', licence: 'Free to use in videos.', tones: ['curious'] }).meta).toEqual({
      source: 'YOUTUBE_AUDIO_LIBRARY',
      title: 'Night Walk',
      artist: null,
      licence: 'Free to use in videos.',
      attribution: null,
      originUrl: null,
      tags: { tones: ['curious'], energy: 2, instrumentation: [] },
    });
  });

  it('the pick list, a chosen file found on the list by its name, and the size a phone sends (SOUND-2)', () => {
    const entry = { title: 'The Swan (Saint-Saëns)', listed: '3:31', estimatedBytes: 60_768_000, inLibrary: false, eligible: true };
    expect(emporiumOption(entry)).toBe('The Swan (Saint-Saëns) · 3:31 · about 61 MB');
    expect(emporiumOption({ ...entry, inLibrary: true })).toBe('The Swan (Saint-Saëns) · 3:31 · about 61 MB · already in the library');
    expect(emporiumOption({ ...entry, eligible: false })).toBe('The Swan (Saint-Saëns) · 3:31 · about 61 MB · not for this channel');
    expect(megabytes(2_400_000)).toBe('about 2.4 MB');
    const list = EMPORIUM_TRACKS.map((t) => ({ key: t.key, fileName: emporiumFileName(t) }));
    expect(emporiumForFile(list, 'Blue-Danube-PM-Music.wav')).toBe('blue-danube');
    expect(emporiumForFile(list, 'Blue-Danube-PM-Music (1).wav')).toBe('blue-danube');
    expect(emporiumForFile(list, 'blue_danube_pm_music.WAV')).toBe('blue-danube');
    expect(emporiumForFile(list, 'my recording.mp3')).toBeNull();
    const max = 250 * 1024 * 1024;
    expect(uploadSize(12_158_718, max)).toEqual({ problem: null, note: null });
    expect(uploadSize(186_048_000, max).note).toBe('The file is about 186 MB: from a phone, send it over Wi-Fi and keep this page open until it says it is in the library. An MP3 of the same track works too and is about a tenth of the size.');
    expect(uploadSize(300e6, max)).toEqual({ problem: 'The file is about 300 MB: the server takes up to 250 MB. Upload an MP3 of it instead (about a tenth of the size).', note: null });
  });
});

describe('a render’s stand-ins and a price that is not there yet, in the owner’s words (KI-911)', () => {
  it('calls stand-ins a practice run, never by their code name', () => {
    expect(mockText({ ai: false, image: false, storage: false })).toBeNull();
    expect(mockText({ ai: true, image: false, storage: false })).toBe('Practice run: the choreographer is a stand-in here. Its pictures are labelled placeholders.');
    expect(mockText({ ai: true, image: true, storage: false })).toBe('Practice run: the choreographer and the image generator are stand-ins here. Its pictures are labelled placeholders.');
    expect(mockText({ ai: true, image: true, storage: true })).toBe(
      'Practice run: the choreographer, the image generator and storage are stand-ins here. Its pictures are labelled placeholders, and its files are lost when the server restarts.',
    );
    for (const m of [{ ai: true, image: false, storage: false }, { ai: false, image: true, storage: true }, { ai: true, image: true, storage: true }]) expect(mockText(m)).not.toMatch(/mock/i);
  });

  it('says there is no price for the full video yet where the server refused the estimate (409), and nothing for any other failure', () => {
    expect(NO_FULL_PRICE).toBe('The full storyboard is not approved yet, so there is no price for the full video yet.');
    expect(noFullPrice(Object.assign(new Error('The project has no approved storyboard version to render'), { status: 409 }))).toBe(NO_FULL_PRICE);
    // Never the server's own refusal.
    expect(noFullPrice(Object.assign(new Error('The project has no approved storyboard version to render'), { status: 409 }))).not.toMatch(/version to render/);
    // Another refusal is not this one: nothing is said in its place.
    expect(noFullPrice(Object.assign(new Error('The channel’s profile cannot be read'), { status: 409 }))).toBeNull();
    expect(noFullPrice(Object.assign(new Error('The project has no approved storyboard version to render'), { status: 404 }))).toBeNull();
    expect(noFullPrice(Object.assign(new Error('HTTP 500'), { status: 500 }))).toBeNull();
    expect(noFullPrice(new TypeError('Failed to fetch'))).toBeNull();
    expect(noFullPrice(null)).toBeNull();
    expect(noFullPrice(undefined)).toBeNull();
  });
});

describe('what the page says of the cast review (KI-963)', () => {
  const fine = { consistent: true, distinguishable: true, periodAppropriate: true, flagged: [] };

  it('calls the cast whole only where every drawing was on its sheets', () => {
    expect(castReviewSaid(fine)).toBe('The whole cast looks consistent, distinguishable and period-appropriate.');
    expect(castReviewSaid({ ...fine, leftOut: 37 })).toBe('The drawings on the sheet look consistent, distinguishable and period-appropriate. 37 more drawings were looked at by their own check only.');
    expect(castReviewSaid({ ...fine, leftOut: 1 })).toMatch(/ 1 more drawing was looked at by its own check only\.$/);
  });

  it('says a doubt that named no drawing, which read as a clean review before', () => {
    expect(castReviewSaid({ ...fine, distinguishable: false })).toBe('The review had a doubt but named no drawing, so none was redrawn: some people are hard to tell apart.');
  });

  it('offers a person and each pose in use to be drawn again, and says what came of it (KI-966)', () => {
    const pose = (id: string, status: 'APPROVED' | 'RETIRED') => ({ id, poseKey: id, description: id, status, costUsd: null, spriteUrl: '' });
    const judge = { id: 'j', key: 'the-judge', name: 'The judge', description: '', status: 'APPROVED' as const, costUsd: null, role: 'judge', basis: 'GENERIC' as const, likenessRule: '', nameLabel: false, genericFigure: null, spriteUrl: '', poses: [pose('talk', 'APPROVED'), pose('old', 'RETIRED')] };
    expect(personChoices(judge)).toEqual([{ kind: 'character', id: 'j', label: 'The person, with every pose' }, { kind: 'pose', id: 'talk', label: 'talk' }]);
    expect(personChoices({ ...judge, poses: [] })).toEqual([{ kind: 'character', id: 'j', label: 'The person' }]);
    expect(personChoices({ ...judge, status: 'REJECTED' })).toEqual([]);
    const tried = (drawn: boolean) => ({ asked: null, tried: { note: 'six fingers', at: '2026-12-24T23:00:00.000Z', drawn } });
    expect(triedWords(undefined)).toBeNull();
    expect(triedWords({ asked: null, tried: null })).toBeNull();
    expect(triedWords(tried(true))).toBe('Drawn again as you asked (“six fingers”).');
    expect(triedWords(tried(false))).toMatch(/new one failed its check, so the old one stayed/);
    expect(triedWords({ asked: null, tried: { note: 'less blood', at: '2026-12-24T23:00:00.000Z', drawn: false, refused: true } })).toBe('Not drawn again: the drawing service would not take the note (“less blood”), so the old one stayed. Ask again in milder words.');
    const x = { kind: 'prop' as const, key: 'cart', note: 'three wheels' };
    expect(askedSaid([{ ...x, drawn: false, refused: true }])).toBe('Kept, because the drawing service would not take the note: cart (“three wheels”).');
    expect(askedSaid([{ ...x, drawn: true }, { ...x, key: 'car', drawn: false }])).toBe('Drawn again: cart (“three wheels”). Kept, because the new drawing failed its check: car (“three wheels”).');
    expect(askedSaid([{ ...x, drawn: true }])).toBe('Drawn again: cart (“three wheels”).');
  });

  it('says of a drawing left as it is that an earlier video shows it (KI-965)', () => {
    const flagged = [{ kind: 'character' as const, key: 'the-mayor', issue: 'a coat of another colour', regenerated: false, fixed: false, kept: true }];
    expect(castReviewSaid({ ...fine, flagged })).toBe('1 drawing flagged on the contact sheet: character the-mayor — a coat of another colour (left as it is: an earlier video of this story shows it).');
  });

  it('names what was flagged and what came of it', () => {
    const flagged = [{ kind: 'character' as const, key: 'the-mayor', issue: 'two left hands', regenerated: true, fixed: true }, { kind: 'prop' as const, key: 'cart', issue: 'three wheels', regenerated: true, fixed: false }];
    expect(castReviewSaid({ ...fine, flagged, leftOut: 2 })).toBe('2 drawings flagged on the contact sheet: character the-mayor — two left hands (redrawn); prop cart — three wheels (kept). 2 more drawings were looked at by their own check only.');
  });
});

describe('a failed render, and a render again with words (KI-984)', () => {
  it('Retry is offered, but not where the job could not read what it was asked: every try would stop the same way', () => {
    for (const error of [null, undefined, '', 'ffmpeg exited with code 1', 'The image provider has no credit left, so this render stopped.']) expect(renderRetry(error)).toBe(true);
    for (const error of ["The render job's input cannot be read: fixes.*.0: Too big", "NonRetryableError: The render job's input cannot be read: x"]) expect(renderRetry(error)).toBe(false);
  });

  it('sends the words with the video they are about, and the episode’s use only where it was ticked', () => {
    expect(againRequest({ words: '  ', watchedRenderId: 'r1', useInEpisode: false })).toEqual({});
    expect(againRequest({ words: ' At 3:12 the map is covered ', watchedRenderId: 'r1', useInEpisode: true })).toEqual({ words: 'At 3:12 the map is covered', watchedRenderId: 'r1', useInEpisode: true });
    expect(againRequest({ words: 'x', watchedRenderId: null, useInEpisode: false })).toEqual({});
  });
});
