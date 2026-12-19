import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { ChannelPage } from './pages/ChannelPage.tsx';
import { ChannelsPage } from './pages/ChannelsPage.tsx';
import { channelHandle, studioStarter } from './studio-starter.ts';

vi.mock('./studio-account.tsx', () => ({ useStudioSession: () => ({ workspace: { kind: 'customer' }, user: { role: 'OWNER' } }) }));

const brief = { name: 'Blueprint', slug: 'blueprint', audience: 'Curious engineers', subject: 'How cities work', colour: '#1E584E' };

function renderPage(client: QueryClient, page: typeof ChannelsPage) {
  const html = renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, createElement(page))));
  client.clear();
  return html;
}

describe('customer channel setup', () => {
  it('opens the starter automatically in a new workspace', () => {
    const client = new QueryClient();
    client.setQueryData(['channels', 'lifecycle', false], { items: [], hiddenArchived: 0 });
    const html = renderPage(client, ChannelsPage);
    expect(html).toContain('Create your first channel');
    expect(html).toMatch(/<details[^>]* open=/);
    expect(html).not.toMatch(/textarea|Say What|History &amp; Economics/);
  });

  it('offers a compatible narrator and hides owner model trials even for a matching channel handle', () => {
    const client = new QueryClient();
    client.setQueryData(['channels', 'one', ''], { id: 'c', name: brief.name, slug: 'say-what', status: 'ACTIVE', autonomyLevel: 'L0', voiceProfileFamilyId: null });
    client.setQueryData(['channel-guide', ''], { channelId: 'c', channelSlug: 'say-what', version: 1, content: studioStarter(brief).guide });
    const compatible = { name: 'Aster', id: 'a', current: {}, language: 'en', provider: 'test', archived: false };
    client.setQueryData(['voice-profiles', false], {
      provider: { name: 'test', mock: false },
      families: [compatible, { ...compatible, name: 'Wrong provider', provider: 'other' }, { ...compatible, name: 'Wrong language', language: 'es' }],
    });
    const html = renderPage(client, ChannelPage);
    expect(html).toContain('Save narrator');
    expect(html).toContain('Aster');
    expect(html).not.toMatch(/Wrong provider|Wrong language|Compare drawing models/);
  });

  it('works without the owner’s guide, art, voices, or publication defaults', () => {
    const { guide, niche } = studioStarter(brief);
    expect(niche).toBe(brief.subject);
    expect(guide.visualStyle.anchors).toEqual({ character: null, set: null });
    expect(guide.profile).toMatchObject({
      identity: { presenter: null, descriptor: brief.name, audience: brief.audience },
      voice: { requireExplicit: true },
      brand: { assets: [] },
      thumbnail: { background: brief.colour, mascot: 'none' },
      publishing: { defaultPrivacy: 'private' },
      editorial: { defaultFormat: 'SINGLE_FILM', researchLens: 'general' },
    });
    expect(JSON.stringify(guide)).not.toMatch(/say.what|tulip|history.economics|economic.history/i);
  });
  it('an edited channel has independent visual preferences', () => {
    const a = studioStarter(brief);
    const b = studioStarter({ ...brief, colour: '#FFFFFF' });
    expect(a.guide.profile.thumbnail.background).toBe(brief.colour);
    expect(b.guide.profile.thumbnail.background).toBe('#FFFFFF');
  });
  it('suggests an editable handle and rejects blank names and ambiguous identifiers', () => {
    expect(channelHandle('  Musée & Nature!  ')).toBe('musee-nature');
    expect(channelHandle('a'.repeat(79) + ' b')).toBe('a'.repeat(79));
    expect(() => studioStarter({ ...brief, subject: ' ' })).toThrow(/subject/);
    expect(() => studioStarter({ ...brief, slug: '22222222-2222-2222-2222-222222222222' })).toThrow(/handle/);
  });
});
