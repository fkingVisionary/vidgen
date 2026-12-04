import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { Layout } from './components/Layout.tsx';

/** The shell as the server would draw it at a path: no queries run, no effects. */
function shellAt(path: string): string {
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
  return renderToStaticMarkup(
    createElement(QueryClientProvider, { client }, createElement(MemoryRouter, { initialEntries: [path] }, createElement(Layout, null, createElement('p', null, 'page')))),
  );
}

/** The labels of the tabs marked as the current page (the rail and the bottom bar each have one). */
function currentTabs(html: string): string[] {
  return [...html.matchAll(/<a [^>]*aria-current="page"[^>]*>(.*?)<\/a>/g)].map((m) => m[1]!.replace(/<[^>]+>/g, '').replace(/,.*$/, '').trim());
}

describe('the shell marks the tab a page belongs to', () => {
  it.each([
    ['/', 'Home'],
    ['/inbox', 'Home'],
    ['/making', 'Making'],
    ['/projects/the-pig-war', 'Making'],
    ['/projects/the-pig-war/voice', 'Making'],
    ['/channels', 'Channels'],
    ['/channels/odd-history', 'Channels'],
    ['/money', 'Money'],
    ['/more', 'More'],
    ['/more/system', 'More'],
    ['/projects', 'Making'],
    ['/writing', 'More'],
    ['/voice-profiles/x', 'More'],
    ['/visual-profiles', 'More'],
  ])('%s → %s, in the rail and in the bottom bar, and no other', (path, tab) => {
    expect(currentTabs(shellAt(path))).toEqual([tab, tab]);
  });

  it('keeps the header and the tabs around the page', () => {
    const html = shellAt('/making');
    expect(html).toContain('Studio');
    expect(html.match(/aria-label="Main"/g)).toHaveLength(2);
    expect(html).toContain('<p>page</p>');
  });
});
