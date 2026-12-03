import { HISTORY_ECONOMICS_PROFILE, criterionLine, historyEconomicsGuide } from '@docengine/core';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { ideasSystemPrompt } from './ideas.ts';
import { composeDescription, composeThumbnail } from './packaging.ts';
import { ApprovePublishInput } from './publisher.ts';
import { rubricFor } from './rubrics.ts';
import { YouTubeClient } from './youtube.ts';

/**
 * The packager and the Judge read their defaults from the channel profile
 * (Stage 2A) and produce exactly what they produced before it.
 */

describe('packaging with the default channel profile', () => {
  it('ends every description with the same disclosure line', () => {
    const d = composeDescription({ lead: 'Hook.', summary: 'Summary.', chapters: [], sources: [], music: [], fiction: [] });
    expect(d).toBe('Hook.\n\nSummary.\n\nIllustrated and animated with AI-assisted tools; the history is researched from the sources above.');
    expect(d.endsWith(HISTORY_ECONOMICS_PROFILE.publishing.disclosureLine)).toBe(true);
  });

  it('draws the thumbnail without a set on the same sand background', async () => {
    const png = await composeThumbnail({ set: null, sprite: null, text: 'IT WAS A SCAM', side: 'right' });
    const { data } = await sharp(png).extract({ left: 2, top: 2, width: 1, height: 1 }).raw().toBuffer({ resolveWithObject: true });
    expect([...data.subarray(0, 3)]).toEqual([0xd9, 0xb7, 0x7a]);
  });

  it("uses another channel's disclosure line and thumbnail colours when given its profile", async () => {
    const d = composeDescription({ lead: 'Hook.', summary: 'Summary.', chapters: [], sources: [], music: [], fiction: [] }, { disclosureLine: 'Every story is researched from the sources above.' });
    expect(d).toBe('Hook.\n\nSummary.\n\nEvery story is researched from the sources above.');
    const png = await composeThumbnail({ set: null, sprite: null, text: 'SAY WHAT', side: 'right' }, { background: '#0B0B0E', textFill: '#FFD700', textStroke: '#0B0B0E', fontFamily: '"Bebas Neue", sans-serif' });
    const { data } = await sharp(png).extract({ left: 2, top: 2, width: 1, height: 1 }).raw().toBuffer({ resolveWithObject: true });
    expect([...data.subarray(0, 3)]).toEqual([0x0b, 0x0b, 0x0e]);
  });
});

describe('the profile defaults are what the studio does today', () => {
  it("the commissioning criteria are the Ideas agent's scoring questions, word for word", () => {
    const lines = HISTORY_ECONOMICS_PROFILE.editorial.commissioning.criteria.map(criterionLine).join('\n');
    expect(ideasSystemPrompt()).toContain(`SCORE HONESTLY (0–10, a 9 or 10 is rare)\n${lines}\nFlag risks:`);
  });

  it('Gate 2 offers the default privacy first', () => {
    expect(ApprovePublishInput.parse({}).privacy).toBe(HISTORY_ECONOMICS_PROFILE.publishing.defaultPrivacy);
  });

  it("uploads with the channel's category, language and made-for-kids flag, and the defaults' without them", async () => {
    const bodies: { snippet: Record<string, unknown>; status: Record<string, unknown> }[] = [];
    const fake = (async (url: string, init: RequestInit = {}) => {
      if (url.includes('uploadType=resumable')) {
        bodies.push(JSON.parse(String(init.body)) as (typeof bodies)[number]);
        return new Response('', { status: 200, headers: { location: 'https://upload.example/session' } });
      }
      return new Response(JSON.stringify({ id: 'vid' }));
    }) as unknown as typeof fetch;
    const yt = new YouTubeClient({ clientId: 'cid', clientSecret: 'sec', fetch: fake });
    const video = { bytes: new Uint8Array([1]), title: 't', description: 'd', tags: [], privacy: 'public' as const, publishAt: null };
    await yt.upload('at', video);
    await yt.upload('at', { ...video, categoryId: '24', language: 'fr', madeForKids: true });
    expect(bodies.map((b) => [b.snippet.categoryId, b.snippet.defaultLanguage, b.snippet.defaultAudioLanguage, b.status.selfDeclaredMadeForKids])).toEqual([
      ['27', 'en', 'en', false],
      ['24', 'fr', 'fr', true],
    ]);
  });
});

describe('the Judge and script styles', () => {
  it('judges with a stored style as before, and refuses one it does not know', () => {
    const guide = { version: 2, content: historyEconomicsGuide('2026-11-30T00:00:00.000Z') };
    expect(rubricFor('SCRIPT', guide).version).toBe('script.2+guide.2');
    expect(rubricFor('SCRIPT', { version: 2, content: { ...guide.content, scriptStyle: 'ANIMATED_EXPLAINER' } }).version).toMatch(/\+animated_explainer$/);
    expect(() => rubricFor('SCRIPT', { version: 2, content: { ...guide.content, scriptStyle: 'NOT_A_STYLE' } })).toThrow(/Unknown script style/);
  });
});
