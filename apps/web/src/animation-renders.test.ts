import { ANIMATION_RENDER_LIST_LIMIT, type AnimationRenderReport, type AnimationRenderSummaryView, type AnimationRenderView } from '@docengine/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { renderSummary, renderWithReport } from './animation-plan.ts';
import { EpisodeUse, RenderDetail, RenderWords, RendersList } from './components/animation.tsx';

/** A part of the Animation page as the server would draw it: no queries run, no effects. */
function drawn(part: ReactElement): string {
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
  return renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, part)));
}

const rid = (n: number) => `01900000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const render = (n: number, over: Partial<AnimationRenderView> = {}): AnimationRenderView => ({
  id: rid(n),
  projectId: 'project-1',
  storyboardId: 'sb-1',
  storyboardVersion: 2,
  voiceAssemblyId: null,
  status: 'SUCCEEDED',
  jobId: null,
  assetId: `asset-${n}`,
  videoUrl: `/api/media/asset-${n}`,
  estimateUsd: 0.4,
  maxCostUsd: 3,
  costUsd: 0.25,
  error: null,
  checksPassed: true,
  report: null,
  createdBy: null,
  createdAt: '2026-03-01T10:00:00.000Z',
  finishedAt: '2026-03-01T10:09:00.000Z',
  ...over,
});
/** The report of a finished render, with nothing amiss but what was left out. */
const report = (missingCast: AnimationRenderReport['missingCast']): AnimationRenderReport => ({
  width: 1920,
  height: 1080,
  durationMs: 110_000,
  scenes: { total: 1, byTemplate: { stage: 1 }, bySource: { choreography: 1 }, list: [] },
  fallbacks: [],
  newCast: [{ kind: 'character', key: 'pieter', costUsd: 0.002 }],
  missingCast,
  music: { narrationOnly: true, coverage: 0, cues: [], attributions: [], notes: [] },
  levels: { ok: true, rule: { speechDb: 20, gapDb: 8 }, cues: [], bus: null },
  loudness: { integratedLufs: -14, truePeakDb: -1.2 },
  stillCheck: { maxStaticHoldMs: 3000, ok: true, scenes: [] },
  probe: null,
  checks: [],
  checksPassed: true,
  render: { frames: 3300, framesPerSecond: 7.25, renderMs: 455_000, bundleMs: 4000 },
  costs: { estimateUsd: 0.39, ceilingUsd: 3, spentUsd: 0.25, aiUsd: 0.24, imagesUsd: 0.01 },
  stepsMs: { total: 512_000 },
});
const row = (n: number, over: Partial<AnimationRenderSummaryView> = {}): AnimationRenderSummaryView => ({ ...renderSummary(render(n)), ...over });

/**
 * The list carries the project's newest renders without their reports; the report of the render that is open is read
 * by itself. While it is on its way the page must not say that the render has none.
 */
describe('the renders of the Animation page', () => {
  it('a row says the same of a render as before: its version, where it stands, its length, its checks and its cost', () => {
    const html = drawn(createElement(RendersList, { renders: [row(2, { durationMs: 110_000 }), row(1, { status: 'FAILED', checksPassed: null, costUsd: null })], selected: rid(2), onSelect: () => {} }));
    expect(html).toContain('Storyboard v2 · Finished · 1:50 · checks passed · spent $0.25');
    expect(html).toContain('Storyboard v2 · Failed');
    expect(html).toMatch(new RegExp(`aria-current="true"[^>]*data-render-row="${rid(2)}"`));
    expect(html).not.toContain('data-renders-newest');
  });

  it('says that it shows the newest renders only where it is full', () => {
    const full = Array.from({ length: ANIMATION_RENDER_LIST_LIMIT }, (_, i) => row(ANIMATION_RENDER_LIST_LIMIT - i));
    expect(drawn(createElement(RendersList, { renders: full, selected: null, onSelect: () => {} }))).toContain(`The list shows the newest ${ANIMATION_RENDER_LIST_LIMIT} renders.`);
    expect(drawn(createElement(RendersList, { renders: full.slice(1), selected: null, onSelect: () => {} }))).not.toContain('The list shows the newest');
    expect(drawn(createElement(RendersList, { renders: [], selected: null, onSelect: () => {} }))).toContain('No render yet.');
  });

  it("lays the narration's captions over an episode's story, and none over a film, whose own are in its picture (KI-988)", () => {
    const timelineUrl = '/api/voice/assemblies/V1/timeline';
    const client = new QueryClient();
    client.setQueryData(['narration-timeline', timelineUrl], { timeline: [{ text: 'It began.', words: [{ word: 'It', startMs: 0, endMs: 200 }, { word: 'began', startMs: 250, endMs: 600 }] }] });
    const shown = (over: Partial<AnimationRenderView>) =>
      renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, createElement(RenderDetail, { render: render(1, over), channel: undefined }))));
    const member = { ...report([]), variant: 'EPISODE_MEMBER' as const, narrationOffsetMs: 400 };
    const story = shown({ voiceAssemblyId: 'V1', report: member });
    expect(story).toMatch(/<track kind="captions" src="blob:/);
    expect(story).toContain('data-render-video');
    const none = [
      { voiceAssemblyId: 'V1', report: report([]) },
      { voiceAssemblyId: null, report: member },
      { voiceAssemblyId: 'V1', report: null },
    ];
    for (const film of none) {
      const html = shown(film);
      expect(html).toContain('data-render-video');
      expect(html).not.toContain('<track');
    }
  });

  it('the open render says its report is loading, or why it is not here, and only then that it has none', () => {
    const open = renderWithReport(row(1, { durationMs: 110_000 }), null);
    const reading = drawn(createElement(RenderDetail, { render: open, channel: undefined, reportRead: { state: 'READING' } }));
    expect(reading).toContain('Loading the report…');
    expect(reading).not.toContain('This render has no report.');
    // The rest of the render is on the page meanwhile: its video, its heading and its checks.
    expect(reading).toContain('Render of storyboard v2');
    expect(reading).toContain('every check passed');
    expect(reading).toContain('data-render-video');

    const failed = drawn(createElement(RenderDetail, { render: open, channel: undefined, reportRead: { state: 'FAILED', why: 'HTTP 502' } }));
    expect(failed).toContain('Could not load the report: HTTP 502');
    expect(failed).not.toContain('This render has no report.');

    // Read, and there is none (or none was to be read): as before.
    for (const html of [drawn(createElement(RenderDetail, { render: open, channel: undefined, reportRead: { state: 'READ' } })), drawn(createElement(RenderDetail, { render: open, channel: undefined }))]) {
      expect(html).toContain('This render has no report.');
      expect(html).not.toContain('Loading the report…');
    }
    // A render that is not finished never said it has no report, and does not say that one is loading.
    const running = drawn(createElement(RenderDetail, { render: render(1, { status: 'RUNNING', assetId: null, videoUrl: null, checksPassed: null, costUsd: null, finishedAt: null }), channel: undefined }));
    expect(running).not.toContain('report');
  });

  it('a failed render says why in the words stored with it, and what Retry does once: the stored words name no button and no place', () => {
    const failed = (error: string) => {
      const html = drawn(createElement(RenderDetail, { render: render(1, { status: 'FAILED', jobId: 'job-1', assetId: null, videoUrl: null, checksPassed: null, costUsd: null, error }), channel: undefined }));
      return (/<p[^>]*data-render-error[^>]*>(.*?)<\/p>/s.exec(html)?.[1] ?? '').replace(/&#x27;/g, "'");
    };
    const where = ' “Retry” goes on from the planning and drawings already paid for, unless the studio was updated since: then the planning is paid again. Rendering it again with the form above reuses the drawings, but pays for the planning again.';
    // The sentences the server stores for a render that stopped (the render job's and the job runner's), as they are.
    const stored = [
      'The AI account is out of credit or has reached its spending limit, so this render stopped. Everything it has made so far is kept. Add credit or raise the limit in the AI account, then retry it: it goes on from where it stopped.',
      "The image provider has no credit left, so this render stopped. Everything it has made so far is kept. Add credit to the image provider's account, then retry it: it goes on from where it stopped. The provider said: [runware] Runware account has insufficient credits",
      'The server making this render stopped before it finished, and the render had no tries left. What it has made so far is kept. Retry it: it goes on from where it stopped.',
      'This render stopped before it finished. What it has made so far is kept. Retry it: it goes on from where it stopped.',
    ];
    for (const error of stored) {
      const text = failed(error);
      expect(text).toBe(`The render failed: ${error.replace(/\.$/, '')}.${where}`);
      // The owner reads what Retry does once, and that the render goes on from where it stopped once.
      expect(text.match(/“Retry”/g)).toHaveLength(1);
      expect(text.match(/from where it stopped/g)).toHaveLength(1);
      expect(text).not.toMatch(/[Pp]ress Retry|Retry on this render|\.\./);
    }
    // Any other failure, as it was stored.
    expect(failed('ffmpeg exited with code 1')).toBe(`The render failed: ffmpeg exited with code 1.${where}`);
    // A render that did not fail says none of it.
    expect(drawn(createElement(RenderDetail, { render: render(1), channel: undefined }))).not.toContain('data-render-error');
  });

  it('Retry stands where the failure is read, waits for a render that runs, and is not offered where it could not help (KI-984)', () => {
    const failed = (over: Partial<AnimationRenderView>, busy = false) => drawn(createElement(RenderDetail, { render: render(1, { status: 'FAILED', jobId: 'job-1', assetId: null, videoUrl: null, checksPassed: null, costUsd: null, error: 'boom', ...over }), channel: undefined, busy }));
    const button = (html: string) => /<button[^>]*data-retry-job="job-1"[^>]*>/.exec(html)?.[0] ?? null;
    expect(button(failed({}))).not.toMatch(/ disabled=/);
    expect(button(failed({}, true))).toMatch(/ disabled=/);
    expect(failed({}, true)).toContain('A render is already waiting or running: wait for it to finish.');
    const unread = failed({ error: "The render job's input cannot be read: fixes.*.0: Too big" });
    expect(button(unread)).toBeNull();
    expect(unread).toContain('Trying it again would stop the same way.');
    expect(unread).not.toContain('“Retry”');
    expect(button(failed({ status: 'SUCCEEDED', assetId: 'a', error: null }))).toBeNull();
    // Tried again: from the tap on the render waits to start (retryJob), and the page says neither of them any more.
    const waiting = failed({ status: 'QUEUED', jobId: 'job-2', error: null }, true);
    for (const said of ['The render failed', 'data-retry-job']) expect(waiting).not.toContain(said);
  });

  it('what was left out stands above what was drawn, by why, and says nothing where nothing is missing (KI-984)', () => {
    const shown = (missingCast: AnimationRenderReport['missingCast']) => drawn(createElement(RenderDetail, { render: render(1, { report: report(missingCast) }), channel: undefined }));
    const reason = 'failed the asset QA after its regenerations';
    const html = shown([{ kind: 'prop', key: 'white-van', reason }, { kind: 'prop', key: 'safe', reason }, { kind: 'prop', key: 'map', reason: "over the render's ceiling" }]);
    expect(html).toContain('3 drawings could not be made, so the video is without them.');
    expect(html.indexOf('data-left-out')).toBeLessThan(html.indexOf('New cast created'));
    expect(html.match(/It did not pass the picture check/g)).toHaveLength(1);
    expect(shown([])).not.toContain('Left out');
  });

  it('the words of a render again say which scenes they are about; the episode’s use is offered, or refused with where to go (KI-984)', () => {
    const words = drawn(createElement(RenderWords, { words: 'At 0:30 the van is wrong', onWords: () => {}, scenes: [{ n: '1', key: 'SH001', startMs: 0, endMs: 60_000 }] }));
    expect(words).toContain('Your note is about scene 1 (0:00 to 1:00).');
    const use = (over: object, on = false) => drawn(createElement(EpisodeUse, { use: { episodeId: 'e1', canUse: true, why: null, href: null, ...over }, on, onChange: () => {} }));
    expect(use({})).toContain('The episode already uses the earlier video of this story.');
    expect(use({})).toContain('Use the new one in the episode');
    expect(use({})).toMatch(/but the episode keeps the earlier one/);
    const refused = use({ canUse: false, why: 'The episode is finished.', href: '/episodes/e1' });
    expect(refused).toContain('href="/episodes/e1"');
    expect(refused).not.toContain('type="checkbox"');
  });
});
