import type { AttentionSummary, ProjectDetailView, ProjectStatus } from '@docengine/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { RenderProgress } from './components/animation.tsx';
import { AttentionQueue } from './components/attention.tsx';
import { ProjectNav } from './components/ProjectNav.tsx';

/** A part of a page as the server would draw it: no queries run, no effects. */
function drawn(part: ReactElement): string {
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
  return renderToStaticMarkup(
    createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, part)),
  );
}

type Project = Pick<ProjectDetailView, 'kind' | 'episode' | 'status'> & { full?: boolean };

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
  const at = (status: 'QUEUED' | 'RUNNING', first: boolean, o: { startedAgain?: boolean } = {}) => {
    const startedAt = new Date(Date.now() - 80.5 * 60_000).toISOString();
    const job = { type: 'ANIMATION_RENDER', status, attempts: 1, startedAt, ...o };
    const p = { ...project({ kind: 'EPISODE_STORY', status: 'STORYBOARD_APPROVED', episode: EPISODE }), jobs: [job] };
    const props = { project: p as unknown as ProjectDetailView, render: { status, storyboardVersion: 1 }, first };
    return drawn(createElement(RenderProgress, props));
  };

  it('with what a story’s first one takes; one that still waits to start has no start to say', () => {
    expect(at('RUNNING', true)).toContain('Started 1 h 20 min ago. A story&#x27;s first render takes several hours.');
    expect(at('RUNNING', false)).toContain('>Started 1 h 20 min ago.</p>');
    expect(at('QUEUED', true)).not.toContain('data-started');
  });

  it('that it started again, once it carried on after a restart: the server tells, for its tries do not', () => {
    expect(at('RUNNING', false, { startedAgain: true })).toContain('>Started again 1 h 20 min ago.</p>');
  });
});
