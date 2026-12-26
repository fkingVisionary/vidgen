import {
  EPISODE_PROGRESS_WORDS,
  type AttentionSummary,
  type JobView,
  type ProjectDetailView,
  type ProjectStatus,
} from '@docengine/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { RenderProgress } from './components/animation.tsx';
import { AttentionQueue } from './components/attention.tsx';
import { FrameLane, ProgressNow, StoryLanes } from './components/episode/EpisodeProgress.tsx';
import { ProjectNav } from './components/ProjectNav.tsx';
import { NextActions, ProjectTop } from './pages/ProjectPage.tsx';

/** A part of a page as the server would draw it: no queries run, no effects. */
function drawn(part: ReactElement): string {
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
  return renderToStaticMarkup(
    createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, part)),
  );
}

type Project = Pick<ProjectDetailView, 'kind' | 'episode' | 'status'> & { full?: boolean; jobs?: JobView[] };

/** Only what the bar and a render's progress read of a project. */
const project = ({ full = false, ...o }: Project) =>
  ({
    id: 'p-2',
    slug: 'the-edict',
    failedFromStatus: null,
    jobs: [],
    events: [],
    story: { pack: null, architecture: null },
    script: { version: 1 },
    storyboard: null,
    narration: { runs: 1, chosen: null, full: full ? { takes: { total: 3, approved: 1 } } : null },
    ...o,
  }) as unknown as ProjectDetailView;

const EPISODE = { id: 'e1', title: 'Tiny causes', href: '/episodes/e1' };
const nav = (o: Project) => drawn(createElement(ProjectNav, { project: project(o) }));

describe('the bar on every story page (KI-976)', () => {
  it('leads a story back to its episode, over its pages, on a target a thumb can hit', () => {
    const html = nav({ kind: 'EPISODE_STORY', status: 'VOICE_COMPLETE', episode: EPISODE });
    const back = html.match(/<a [^>]*data-back-to-episode[^>]*>.*?<\/a>/)![0];
    expect(back).toContain('href="/episodes/e1"');
    expect(back).toContain('min-h-11');
    expect(back.replace(/<[^>]+>/g, '')).toBe('←Back to the episode “Tiny causes”');
    expect(html.indexOf('data-back-to-episode')).toBeLessThan(html.indexOf('aria-label="Project pages"'));
    expect(html).toContain('/projects/the-edict/storyboard');
  });

  it('offers no storyboard and no animation for the presenter’s lines, which have none of their own', () => {
    const html = nav({ kind: 'EPISODE_FRAME', status: 'VOICE_COMPLETE', episode: EPISODE });
    expect(html).toContain('data-back-to-episode');
    expect(html).toContain('/projects/the-edict/voice');
    expect(html).not.toContain('/storyboard');
    expect(html).not.toContain('/animation');
  });

  it('stays as it was for a film', () => {
    const html = nav({ kind: 'FILM', status: 'VOICE_COMPLETE', episode: null });
    expect(html).not.toContain('data-back-to-episode');
    expect(html).toContain('/projects/the-edict/storyboard');
    expect(nav({ kind: 'FILM', status: 'SCRIPT_APPROVED', episode: null })).toContain('ready to audition');
  });

  it.each<[string, ProjectDetailView['kind'], ProjectStatus, boolean, string]>([
    ['a story with nothing recorded', 'EPISODE_STORY', 'SCRIPT_APPROVED', false, 'ready to record'],
    ['the presenter’s lines, nothing recorded', 'EPISODE_FRAME', 'SCRIPT_APPROVED', false, 'ready to record'],
    ['a story with only a try of the voice', 'EPISODE_STORY', 'VOICE_REVIEW', false, 'ready to record'],
    ['a story recorded whole', 'EPISODE_STORY', 'VOICE_REVIEW', true, 'review takes'],
    ['a film with only an audition', 'FILM', 'VOICE_REVIEW', false, 'review takes'],
  ])('the Voice tab’s note: %s', (_name, kind, status, full, note) => {
    expect(nav({ kind, status, full, episode: kind === 'FILM' ? null : EPISODE })).toContain(`>${note}</span>`);
  });
});

describe('the tabs of a story that has to wait, or was sent back', () => {
  /** The bar once the studio's health and the story's line on its episode are read. */
  const bar = (status: ProjectStatus, line: object) => {
    const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
    client.setQueryData(['health'], { realStages: ['VOICE', 'VISUAL_PLAN'], episodes: true });
    const lanes = [{ n: 1, projectId: 'p-2' }];
    const episode = { href: '/episodes/e1', journey: { lanes }, progress: { stories: [{ n: 1, ...line }] } };
    client.setQueryData(['episodes', 'all', status], [episode]);
    const shown = createElement(ProjectNav, { project: project({ kind: 'EPISODE_STORY', status, episode: EPISODE }) });
    const page = createElement(MemoryRouter, null, shown);
    return renderToStaticMarkup(createElement(QueryClientProvider, { client }, page));
  };
  const { wait, held } = EPISODE_PROGRESS_WORDS;

  it('its Voice tab is not "ready to record" while its next step is a wait (KI-975)', () => {
    const waits = '>waits for its episode</span>';
    expect(bar('SCRIPT_APPROVED', { state: 'WAIT', doing: wait.ORDER })).toContain(waits);
    // On hold over it, the episode waits for the owner: the card says "Waits for you", and so does the tab.
    const onHold = { state: 'YOU', doing: held, asks: 'HOLD' };
    expect(bar('SCRIPT_APPROVED', onHold)).toContain('>waits for you</span>');
    expect(bar('VOICE_COMPLETE', onHold)).toContain('>waits for you</span>');
    const own = { state: 'YOU', doing: 'Waits for you: have it voiced' };
    expect(bar('SCRIPT_APPROVED', own)).toContain('>ready to record</span>');
  });

  it('nor its Storyboard tab "ready to plan"', () => {
    expect(bar('VOICE_COMPLETE', { state: 'WAIT', doing: wait.RUNTIME })).toContain('>waits for its episode</span>');
    const own = { state: 'YOU', doing: 'Waits for you: have it planned' };
    expect(bar('VOICE_COMPLETE', own)).toContain('>ready to plan</span>');
    const reviewed = nav({ kind: 'EPISODE_STORY', status: 'VOICE_REVIEW', full: true, episode: EPISODE });
    expect(reviewed).toContain('>after the narration</span>');
  });

  it.each<[ProjectStatus, JobView['type'], string]>([
    ['STORY_MINING', 'STORY_MINING', 'mining…'],
    ['STORY_ARCHITECTING', 'STORY_ARCHITECTURE', 'building…'],
    ['SCRIPT_DRAFT', 'SCRIPT', 'writing…'],
    ['VOICE_GENERATING', 'VOICE', 'generating…'],
    ['VISUAL_PLANNING', 'VISUAL_PLAN', 'planning…'],
  ])('at %s a tab says that work goes on only while a job of it does (KI-976)', (status, type, working) => {
    const at = (jobs: JobView[]) => nav({ kind: 'EPISODE_STORY', status, episode: EPISODE, jobs });
    const job = (s: JobView['status']) => ({ id: 'j', type, status: s }) as JobView;
    for (const s of ['QUEUED', 'RUNNING'] as const) expect(at([job(s)])).toContain(`>${working}</span>`);
    expect(at([job('SUCCEEDED')])).toContain('>sent back</span>');
    expect(at([job('SUCCEEDED')])).not.toContain(working);
  });
});

describe('the approval of a script on the project page (KI-974)', () => {
  const reviewed = (script: object, kind: ProjectDetailView['kind'] = 'EPISODE_STORY') => {
    const gate = { gate: 'SCRIPT', onApprove: 'SCRIPT_APPROVED', onReject: 'SCRIPT_DRAFT' };
    const actions = { runnableJobs: [], startsPhase: null, rewindTargets: [], canApprove: true, gate };
    const p = { ...project({ kind, status: 'SCRIPT_REVIEW', episode: EPISODE }), script, actions };
    return p as unknown as ProjectDetailView;
  };
  const card = (script: object) => drawn(createElement(NextActions, { project: reviewed(script) }));

  it.each(['EPISODE_STORY', 'EPISODE_FRAME'] as const)('the Script tab of %s says that it is to be fixed', (kind) => {
    const tabs = (qualityPassed: boolean) => {
      const script = { version: 2, status: 'IN_REVIEW', qualityPassed };
      return drawn(createElement(ProjectNav, { project: reviewed(script, kind) }));
    };
    expect(tabs(false)).toContain('>to be fixed</span>');
    expect(tabs(false)).not.toContain('approval needed');
    expect(tabs(true)).toContain('>approval needed</span>');
  });

  it('offers no approval that the server refuses: the way on is the script’s own page', () => {
    const failed = card({ version: 2, status: 'IN_REVIEW', qualityPassed: false });
    expect(failed).toContain(EPISODE_PROGRESS_WORDS.you.fix.why);
    expect(failed).toContain('Open script v2 →');
    expect(failed).not.toContain('Approve →');
    const passed = card({ version: 2, status: 'IN_REVIEW', qualityPassed: true });
    expect(passed).toContain('Approve →');
    expect(passed).not.toContain(EPISODE_PROGRESS_WORDS.you.fix.why);
  });
});

describe('a part’s own page says where its steps are (KI-976)', () => {
  const top = (o: Project) => {
    // Only a film has a progress of its own to read: for a part of an episode it is never asked.
    const progress = { isPending: false, isError: false } as Parameters<typeof ProjectTop>[0]['progress'];
    const html = drawn(createElement(ProjectTop, { project: project(o), progress, actions: false }));
    return html.match(/<div data-episode-part[^>]*>.*?<a [^>]*href="([^"]*)"[^>]*>([^<]*)<\/a>/)?.slice(1) ?? null;
  };

  const OPEN = ['/episodes/e1', 'Open the episode'];
  it.each<[string, ProjectDetailView['kind'], ProjectDetailView['episode'], string[] | null]>([
    ['a story', 'EPISODE_STORY', EPISODE, OPEN],
    ['the presenter’s lines', 'EPISODE_FRAME', EPISODE, OPEN],
    ['a story whose episode is not known', 'EPISODE_STORY', null, ['/making', 'Find the episode in Making']],
    ['a film', 'FILM', null, null],
  ])('%s', (_name, kind, episode, way) => {
    expect(top({ kind, episode, status: 'VOICE_REVIEW' })).toEqual(way);
  });
});

describe('Home’s empty queue (KI-976)', () => {
  const home = (attention: Partial<AttentionSummary>) =>
    drawn(
      createElement(AttentionQueue, {
        inbox: { cards: [], attention: { count: 0, productions: 0, running: 0, serverNow: '', ...attention } },
        offsetMs: 0,
      }),
    );

  it('says that nothing needs the owner only when no open episode’s page says otherwise', () => {
    expect(home({ running: 1 })).toContain('Nothing needs you. 1 production is running.');
    const line = { ...EPISODE, sentence: 'Say What? is paused: this episode goes on when you resume it.' };
    const html = home({ episodes: [line] });
    expect(html).toContain('“Tiny causes”: Say What? is paused: this episode goes on when you resume it.');
    expect(html).toContain('href="/episodes/e1"');
    expect(html).not.toContain('Nothing needs you');
  });

  it('says that the queue could not be read, and never that nothing waits', () => {
    const html = home({ unavailable: true });
    expect(html).toContain('data-attention-unavailable');
    expect(html).not.toContain('Nothing needs you');
  });
});

describe('a render says when it began (KI-976)', () => {
  const at = (status: 'QUEUED' | 'RUNNING', o: { startedAgain?: boolean; firstRender?: boolean } = {}) => {
    const startedAt = new Date(Date.now() - 80.5 * 60_000).toISOString();
    const job = { type: 'ANIMATION_RENDER', status, attempts: 1, startedAt, ...o };
    const p = { ...project({ kind: 'EPISODE_STORY', status: 'STORYBOARD_APPROVED', episode: EPISODE }), jobs: [job] };
    const props = { project: p as unknown as ProjectDetailView, render: { status, storyboardVersion: 1 } };
    return drawn(createElement(RenderProgress, props));
  };

  it('with what a story’s first one takes; one that still waits to start has no start to say', () => {
    const firstRender = true;
    const hours = 'A story&#x27;s first render takes several hours.';
    expect(at('RUNNING', { firstRender })).toContain(`Started 1 h 20 min ago. ${hours}`);
    expect(at('RUNNING')).toContain('>Started 1 h 20 min ago.</p>');
    expect(at('QUEUED', { firstRender })).not.toContain('data-started');
  });

  it('on its episode’s page in the three places it can be: the top, a story’s lane, the presenter’s', () => {
    const said = 'Started 1 h 20 min ago.';
    type Lane = Parameters<typeof StoryLanes>[0]['stories'][number];
    type Frame = Parameters<typeof FrameLane>[0]['frame'];
    const none = { runtime: null, spentUsd: null, capUsd: null, narration: null, video: null, steps: [], parts: [] };
    const lane = { state: 'WORKING', title: 'The Edict', doing: 'Animating', done: 6, total: 7, ...none };
    const now = { tone: 'NOW', sentence: 'Working: the final check', more: null } as const;
    const places = (o: { started?: string }) => [
      drawn(createElement(ProgressNow, { now: { ...now, ...o } })),
      drawn(createElement(StoryLanes, { stories: [{ ...lane, n: 1, ...o } as unknown as Lane] })),
      drawn(createElement(FrameLane, { frame: { ...lane, ...o } as unknown as Frame })),
    ];
    for (const html of places({ started: said })) expect(html).toContain(`data-started="true">${said}</p>`);
    for (const html of places({})) expect(html).not.toContain('data-started');
  });

  it('that it started again, once it carried on after a restart: the server tells, for its tries do not', () => {
    expect(at('RUNNING', { startedAgain: true })).toContain('>Started again 1 h 20 min ago.</p>');
  });
});
