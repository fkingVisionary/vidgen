import { describe, expect, it } from 'vitest';
import { channelNoteOf, episodeAutonomy } from './episode-views.ts';

describe('episodeAutonomy: whether a started episode runs on its own, said before Start', () => {
  it('runs on its own with the autopilot on and the channel above L0', () => {
    expect(episodeAutonomy('Say What?', 'L1', true)).toEqual({ level: 'L1', autopilot: true, runsOnItsOwn: true, message: null });
    expect(episodeAutonomy('Say What?', 'L2', true)).toMatchObject({ level: 'L1', runsOnItsOwn: true, message: null });
  });

  it('at L0 says the stories wait at every step and how to change it', () => {
    const a = episodeAutonomy('Say What?', 'L0', true);
    expect(a).toMatchObject({ level: 'L0', autopilot: true, runsOnItsOwn: false });
    expect(a.message).toContain('Say What? is set to Manual');
    expect(a.message).toContain('wait for you at every step');
    expect(a.message).toContain('Set it to Two gates on the channel page');
  });

  it('with the autopilot off says so, whatever the level', () => {
    for (const level of ['L0', 'L1'] as const) {
      const a = episodeAutonomy('Say What?', level, false);
      expect(a).toMatchObject({ autopilot: false, runsOnItsOwn: false });
      expect(a.message).toContain("The studio's autopilot is switched off");
    }
  });
});

describe('channelNoteOf: what the channel does to a started episode, on its page and card (KI-365, KI-366)', () => {
  const ch = (status: 'ACTIVE' | 'PAUSED' | 'ARCHIVED', autonomyLevel: 'L0' | 'L1' | 'L2' = 'L1') => ({ name: 'Say What?', slug: 'say-what', status, autonomyLevel });

  it('at L0 while the stories are made: the words New video says before Start, said of a running episode, with a link', () => {
    const before = episodeAutonomy('Say What?', 'L0', true).message!;
    const n = channelNoteOf('PRODUCING', ch('ACTIVE', 'L0'), true)!;
    expect(n).toEqual({
      kind: 'L0',
      sentence: 'Say What? is set to Manual, so the stories of this episode wait for you at every step. Set it to Two gates on the channel page to have the episode made on its own up to the finished video, which still waits for your approval.',
      href: '/channels/say-what',
      link: 'Set the level on its page',
    });
    expect(before.endsWith(n.sentence.slice(n.sentence.indexOf('Set it to Two gates')))).toBe(true);
    for (const s of ['COMMISSIONING', 'SCRIPTING', 'ORDERING', 'NARRATING'] as const) expect(channelNoteOf(s, ch('ACTIVE', 'L0'), true)?.kind).toBe('L0');
    // Before Start (New video says it), at Gate 2 and after, and at L1: nothing.
    for (const s of ['PITCHING', 'PITCHED', 'AWAITING_APPROVAL', 'CANCELLED'] as const) expect(channelNoteOf(s, ch('ACTIVE', 'L0'), true)).toBeNull();
    expect(channelNoteOf('PRODUCING', ch('ACTIVE', 'L1'), true)).toBeNull();
    // Every story done (the presenter's parts being made): nothing of theirs waits for the level, so no note; a pause still says.
    expect(channelNoteOf('PRODUCING', ch('ACTIVE', 'L0'), true, false)).toBeNull();
    expect(channelNoteOf('PRODUCING', ch('ACTIVE', 'L1'), false, false)).toBeNull();
    expect(channelNoteOf('PRODUCING', ch('PAUSED'), true, false)?.kind).toBe('PAUSED');
    expect(channelNoteOf('PRODUCING', ch('ACTIVE', 'L1'), false)).toMatchObject({ kind: 'AUTOPILOT_OFF', sentence: "The studio's autopilot is switched off, so the stories of this episode wait for you at every step." });
  });

  it('paused or archived while the episode is open: said first, with the way back', () => {
    expect(channelNoteOf('PRODUCING', ch('PAUSED'), true)).toEqual({ kind: 'PAUSED', sentence: 'Say What? is paused: this episode goes on when you resume it.', href: '/channels/say-what', link: 'Resume it on its page' });
    expect(channelNoteOf('AWAITING_APPROVAL', ch('ARCHIVED'), true)).toMatchObject({ kind: 'ARCHIVED', link: 'Bring it back on its page' });
    expect(channelNoteOf('PUBLISHED', ch('PAUSED'), true)).toBeNull();
  });
});
