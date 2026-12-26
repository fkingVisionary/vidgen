import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { connectAgain, connectErrorWords } from './connect-error.ts';
import { ChannelsPage } from './pages/ChannelsPage.tsx';

vi.mock('./studio-account.tsx', () => ({ useStudioSession: () => ({ workspace: { kind: 'internal' }, user: { role: 'OWNER' } }) }));

const GENERAL = 'Connecting to YouTube did not work, and nothing was changed. Try again.';

describe('why connecting to YouTube did not work, in the owner’s words (KI-990)', () => {
  // The texts on the left are the server's own (modules/judge/src/youtube.ts and publisher.ts, routes/studio.ts) or Google's.
  it.each([
    ['YouTube was connected without permission to upload. Connect again and tick every box Google shows.', 'YouTube was connected without permission to upload. Connect again and tick every box Google shows.', true],
    ['YouTube was connected without permission to see your channel. Connect again and tick every box Google shows.', 'YouTube was connected without permission to see your channel. Connect again and tick every box Google shows.', true],
    ['YouTube was connected without a permission this needs ({"reason":"insufficientPermissions"}): reconnect the channel and tick every box Google shows', 'YouTube was connected without a permission this studio needs. Connect again and tick every box Google shows.', true],
    ['access_denied', 'The sign-in to YouTube was stopped before it was finished, so nothing was connected.', true],
    ['the sign-in was cancelled', 'The sign-in to YouTube was stopped before it was finished, so nothing was connected.', true],
    ["no refresh token came back: remove the app from the account's third-party access and connect again", 'Google did not give this studio lasting access. Open your Google Account, remove this studio under third-party access, then connect again.', true],
    ['the signed-in account has no channel', 'The Google account you chose has no YouTube channel. Try again and choose the account the channel belongs to.', true],
    ['the sign-in no longer works ({"reason":"youtubeSignupRequired"}): reconnect the channel', 'The Google account you chose has no YouTube channel. Try again and choose the account the channel belongs to.', true],
    ['the sign-in took too long (start the connection again)', 'The sign-in took longer than fifteen minutes, so it was not accepted. Start it again.', true],
    ['the sign-in came back without a valid state', 'The sign-in could not be confirmed. Start it again from here.', true],
    ['the sign-in state does not match (start the connection again)', 'The sign-in could not be confirmed. Start it again from here.', true],
    ['Say What? is archived: bring it back to connect a publishing account.', 'The channel is archived. Bring it back first, then connect it to YouTube.', false],
    ['Publishing is not set up on this server: set YOUTUBE_CLIENT_ID and YOUTUBE_CLIENT_SECRET', 'Publishing is not set up on this server yet, so no channel can be connected.', false],
    ['the API quota for today ({"reason":"quotaExceeded"})', 'YouTube asked us to wait before connecting. Try again in a few hours.', true],
    ['YouTube could not be reached (fetch failed)', 'YouTube did not answer, so nothing was connected. Try again in a few minutes.', true],
    ['the platform answered 503 (Service Unavailable)', 'YouTube did not answer, so nothing was connected. Try again in a few minutes.', true],
    ['the connection failed', GENERAL, true],
    ['Your account was suspended, call +1 555 0100 <a href="https://example.com">now</a>', GENERAL, true],
    ['', GENERAL, true],
  ])('%s', (raw, words, again) => {
    expect(connectErrorWords(raw)).toEqual({ words, again });
  });

  it('says nothing where nothing went wrong', () => {
    expect(connectErrorWords(null)).toBeNull();
  });

  it('offers to try again for the one channel in use, for each by name where there are more, and never for an archived one', () => {
    const channel = (slug: string, name: string, status = 'ACTIVE') => ({ slug, name, status });
    expect(connectAgain([channel('say-what', 'Say What?')])).toEqual([{ href: '/api/channels/say-what/youtube/connect', label: 'Try again' }]);
    expect(connectAgain([channel('say-what', 'Say What?'), channel('old', 'Old', 'ARCHIVED'), channel('b/c', 'Second', 'PAUSED')])).toEqual([
      { href: '/api/channels/say-what/youtube/connect', label: 'Try again for Say What?' },
      { href: '/api/channels/b%2Fc/youtube/connect', label: 'Try again for Second' },
    ]);
    expect(connectAgain([channel('old', 'Old', 'ARCHIVED')])).toEqual([]);
  });
});

describe('the channel list after a Connect that did not work', () => {
  const ROW = { id: 'c', name: 'Say What?', slug: 'say-what', status: 'ACTIVE', niche: 'odd true stories', autonomyLevel: 'L1', projects: 1, archivedAt: null };
  const page = (address: string) => {
    const client = new QueryClient();
    client.setQueryData(['channels', 'lifecycle', false], { items: [ROW], hiddenArchived: 0 });
    const html = renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, { initialEntries: [address] }, createElement(ChannelsPage))));
    client.clear();
    return html;
  };

  it('shows the fixed sentence and a way to try again, never the text of the address', () => {
    const html = page(`/channels?connectError=${encodeURIComponent('access_denied')}`);
    expect(html).toContain('The sign-in to YouTube was stopped before it was finished, so nothing was connected.');
    expect(html).toContain('role="alert"');
    expect(html).toMatch(/<a href="\/api\/channels\/say-what\/youtube\/connect"[^>]*>Try again<\/a>/);
    expect(html).not.toContain('access_denied');
    const unknown = page(`/channels?connectError=${encodeURIComponent('<b>call this number</b>')}`);
    expect(unknown).toContain(GENERAL);
    expect(unknown).not.toContain('call this number');
  });

  it('offers no second try where it cannot help, and shows nothing without a failure', () => {
    const html = page(`/channels?connectError=${encodeURIComponent('Publishing is not set up on this server: set YOUTUBE_CLIENT_ID')}`);
    expect(html).toContain('Publishing is not set up on this server yet, so no channel can be connected.');
    expect(html).not.toContain('YOUTUBE_CLIENT_ID');
    expect(html).not.toContain('Try again');
    expect(page('/channels')).not.toMatch(/data-connect-error|role="alert"/);
  });
});
