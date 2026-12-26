import type { EpisodeFirstStoryView, EpisodePageView, NextStoryOption } from '@docengine/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { readFileSync } from 'node:fs';
import { createElement, type ComponentProps, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FirstStoryPanel } from './components/episode/FirstStory.tsx';
import { AskInPlace } from './components/episode/sheet.tsx';

/** The card of "Watch story n" as it is drawn (KI-1008): which story next, all the others at once, and what each says. */

const AT = '2026-12-26T09:00:00.000Z';
const OPTIONS: NextStoryOption[] = [
  { key: 'K2', title: 'The Emperor Who Fixed Every Price', pitch: 'He set the price of a haircut, and the shops shut.' },
  { key: 'K3', title: 'The Clipping Years', pitch: 'The mint shaved its own coins.' },
  { key: 'K4', title: 'The Island of Stone Money', pitch: 'The coin was too big to move.' },
];

const view = (o: Partial<EpisodeFirstStoryView> = {}) =>
  ({
    stage: 'WATCH',
    stop: 'WATCH',
    n: 1,
    heldAt: AT,
    story: { projectId: 'p1', title: 'The Great Hanoi Rat Hunt' },
    script: null,
    judge: null,
    terms: [],
    termSample: null,
    video: null,
    notes: [],
    choices: [{ action: 'CONTINUE', label: 'Make the rest', aboutUsd: null }, { action: 'CHANGE', label: 'Fix this', aboutUsd: null }],
    rest: { stories: 3, spentUsd: 79 },
    next: OPTIONS,
    mock: false,
    ...o,
  }) as unknown as EpisodeFirstStoryView;

/** The episode's page at that stop: $88 of budget, a $16 share, and room for `free` more. */
const page = (v: EpisodeFirstStoryView, free = 35) =>
  ({
    id: 'e1',
    status: 'SCRIPTING',
    oneStoryFirst: true,
    storyCapUsd: 16,
    channel: { name: 'Say What?' },
    hold: { reason: 'first-watch: watch it', at: AT },
    firstStory: { stage: v.stage, projectId: 'p1', title: v.story?.title ?? null, restStartedAt: null, n: v.n },
    openHold: { kind: 'first-watch', code: 'first-watch', choices: [{ action: 'CONTINUE', label: 'Make the rest', aboutUsd: 13.5, laterUsd: 3.9, next: { aboutUsd: 4.5, laterUsd: 0.15 } }] },
    progress: { budget: { spentUsd: 79, capUsd: 85 + free, committedUsd: 85, expectedUsd: 177.5, headroomUsd: free, members: [{ label: 'Story 1', story: 1, spentUsd: 79, capUsd: 85, grantsUsd: 0, asideUsd: 6 }] } },
  }) as unknown as EpisodePageView;

function drawn(v: EpisodeFirstStoryView, free?: number): string {
  const e = page(v, free);
  const client = new QueryClient();
  client.setQueryData(['episode-first-story', 'e1', AT, v.stage, v.n], v);
  const panel: ReactNode = createElement(FirstStoryPanel, { e, stop: createElement('i', null, 'Stop the episode') });
  return renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, panel)));
}
/** The words of each button, in the order the thumb meets them. */
const buttons = (html: string) => [...html.matchAll(/<(button|a)\b[^>]*>([^<]*)</g)].map((m) => m[2]);
const nth = (html: string, words: string) => new RegExp(`<(?:button|a)\\b([^>]*)>${words}<`).exec(html)?.[1] ?? '';

describe('"Watch story n": which story next (KI-1008)', () => {
  it('lists the stories left with their pitch, the first one marked and named on the main button; all the others is the quieter one', () => {
    const html = drawn(view());
    expect(html).toContain('Which story next?');
    for (const o of OPTIONS) expect(html).toMatch(new RegExp(`data-next-story="${o.key}".*“${o.title}”.*${o.pitch}`));
    expect(html).toMatch(/data-next-story="K2"><input type="radio"[^>]*checked=""/);
    expect(html.match(/checked=""/g)).toHaveLength(1);
    expect(buttons(html)).toEqual(['Make “The Emperor Who Fixed Every Price” next', 'Make all the others now', 'Fix this']);
    expect(nth(html, 'Make “The Emperor')).toBe('');
    expect(nth(html, 'Make “The Emperor Who Fixed Every Price” next')).toMatch(/data-stop-go="K2"/);
    expect(nth(html, 'Make “The Emperor Who Fixed Every Price” next')).toMatch(/bg-stone-900/);
    expect(nth(html, 'Make all the others now')).not.toMatch(/bg-stone-900/);
    expect(html).toContain('Starts the research of “The Emperor Who Fixed Every Price” straight away: about $4.50. No other story starts');
    expect(html).toContain('Starts the research for the other 3 stories straight away: about $13.50.');
    // The room is this story's alone, and nothing says that all the others are paid for.
    expect(html).toContain('$35 free: $6 is set aside for story 1. That is enough to set aside this story’s share, $16.');
    expect(html).not.toMatch(/covers that|is left\./);
  });

  it('a button wraps a long title whole, and no text or button is too small for a phone', () => {
    const title = 'The Day the Whole Town of Halifax Went to the Window to Look at a Ship on Fire in the Harbour';
    const html = drawn(view({ next: [{ key: 'K8', title, pitch: 'They should not have.' }, ...OPTIONS] }));
    expect(buttons(html)[0]).toBe(`Make “${title}” next`);
    expect(html).not.toMatch(/truncate|line-clamp|whitespace-nowrap|text-\[1[01]px\]/);
    for (const m of html.matchAll(/<(?:button|label)\b[^>]*class="([^"]*)"/g)) expect(m[1]).toMatch(/\bmin-h-1[1-9]\b/);
  });

  it('short of room for that one story, "Change budget" is the main button, with the budget enough for it', () => {
    const html = drawn(view(), 3);
    expect(buttons(html).slice(0, 2)).toEqual(['Change budget', 'Make “The Emperor Who Fixed Every Price” next']);
    expect(nth(html, 'Change budget')).toMatch(/bg-stone-900/);
    expect(nth(html, 'Make “The Emperor Who Fixed Every Price” next')).not.toMatch(/bg-stone-900/);
    expect(html).toContain('This story’s share is $16, so that is not enough: raise the budget to $101 first with “Change budget” on this page');
  });

  it('after story 2 it is asked again; the last story left is only named, with no list and no second button', () => {
    const second = view({ n: 2, story: { projectId: 'p3', title: 'The Clipping Years' }, rest: { stories: 2, spentUsd: 30 }, next: [OPTIONS[0]!, OPTIONS[2]!] });
    expect(drawn(second)).toMatch(/Making one story at a time<.*“The Clipping Years” is finished and ready for you to watch\..*Which story next\?/);
    const last = drawn(view({ n: 3, rest: { stories: 1, spentUsd: 30 }, next: [OPTIONS[2]!] }));
    expect(buttons(last)).toEqual(['Make “The Island of Stone Money” next', 'Fix this']);
    expect(last).toMatch(/The next story<.*“The Island of Stone Money”.*It is the last story: once it is made, the episode is put together\./);
    expect(last).not.toContain('type="radio"');
  });

  it('with no story that can be asked for, the card is the one it was: "Make the rest"', () => {
    for (const next of [[], undefined]) {
      const html = drawn(view({ next }));
      expect(buttons(html)).toEqual(['Change budget', 'Make the rest', 'Fix this']);
      expect(html).not.toMatch(/Which story next|Make all the others/);
    }
  });
});

describe('a question opened under the finger (THUMB-3, KI-1008)', () => {
  afterEach(() => void vi.useRealTimers());
  type Props = ComponentProps<typeof AskInPlace>;
  /** The question drawn once, and its two buttons as they were given to the page. */
  function opened(props: Partial<Props> = {}) {
    let tree: ReactNode = null;
    const Probe = () => (tree = AskInPlace({ label: 'Make the rest', action: 'CONTINUE', words: 'Starts it.', busy: false, onYes: () => {}, onNo: () => {}, ...props }));
    renderToStaticMarkup(createElement(Probe));
    const all: ReactElement<{ children?: ReactNode; onClick?: () => void; 'data-confirm-yes'?: boolean }>[] = [];
    const walk = (x: ReactNode): void => {
      if (Array.isArray(x)) return x.forEach(walk);
      if (!x || typeof x !== 'object' || !('props' in x)) return;
      const el = x as (typeof all)[number];
      all.push(el);
      walk(el.props.children);
    };
    walk(tree);
    const taps = all.filter((el) => el.type === 'button').map((el) => el.props);
    return { yes: taps.find((p) => p['data-confirm-yes'])!.onClick!, no: taps.find((p) => !p['data-confirm-yes'])!.onClick! };
  }

  it('"Yes, go ahead" is not taken in its first 350 ms: the second tap of a double tap sends nothing', () => {
    vi.useFakeTimers({ now: Date.parse(AT) });
    const onYes = vi.fn();
    const { yes } = opened({ onYes });
    yes();
    vi.advanceTimersByTime(349);
    yes();
    expect(onYes).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    yes();
    expect(onYes).toHaveBeenCalledTimes(1);
  });

  it('"Not now" is taken at once', () => {
    const onNo = vi.fn();
    opened({ onNo }).no();
    expect(onNo).toHaveBeenCalledTimes(1);
  });

  it('is the one question both cards ask: neither draws its own "Yes"', () => {
    const source = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
    const [stop, sheet] = [source('./components/episode/FirstStory.tsx'), source('./components/episode/sheet.tsx')];
    expect(stop.match(/<AskInPlace\b/g)).toHaveLength(1);
    expect(stop).not.toMatch(/data-confirm-yes|confirmYes/);
    expect(sheet.match(/<AskInPlace\b/g)).toHaveLength(1);
    expect(sheet.match(/data-confirm-yes/g)).toHaveLength(1);
  });
});
