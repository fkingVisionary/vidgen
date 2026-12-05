import { describe, expect, it } from 'vitest';
import { CHANNEL_HELD_ACTIONS, CHANNEL_LIST_INCLUDES, PROJECT_LIST_INCLUDES, ArchiveProjectInput, SetChannelStatusInput, UnarchiveProjectInput, archivedFilmRefusal, channelRefusal, listIncludes } from './channel-lifecycle.ts';

const channel = (status: 'ACTIVE' | 'PAUSED' | 'ARCHIVED') => ({ name: 'History & Economics', status });

describe('what a channel refuses', () => {
  it('is nothing while it is active', () => {
    for (const action of CHANNEL_HELD_ACTIONS) expect(channelRefusal(channel('ACTIVE'), action)).toBeNull();
  });

  it('paused: everything that starts something, in one sentence each; guide edits and the sign-in stay allowed', () => {
    const allowed = ['GUIDE_VERSION', 'SIGN_IN'];
    for (const action of CHANNEL_HELD_ACTIONS) {
      const said = channelRefusal(channel('PAUSED'), action);
      if (allowed.includes(action)) expect(said, action).toBeNull();
      else expect(said, action).toMatch(/^History & Economics is paused: resume it to [^.]+\.$/);
    }
    expect(channelRefusal(channel('PAUSED'), 'IDEAS_BATCH')).toBe('History & Economics is paused: resume it to ask for new ideas.');
    expect(channelRefusal(channel('PAUSED'), 'IDEA_APPROVAL')).toBe('History & Economics is paused: resume it to approve this idea (you can still deny it).');
    expect(channelRefusal(channel('PAUSED'), 'AUTONOMY')).toBe('History & Economics is paused: resume it to raise its autonomy level.');
  });

  it('archived: everything a paused one refuses, and a new guide version and a sign-in too', () => {
    for (const action of CHANNEL_HELD_ACTIONS) expect(channelRefusal(channel('ARCHIVED'), action), action).toMatch(/^History & Economics is archived: bring it back to [^.]+\.$/);
    expect(channelRefusal(channel('ARCHIVED'), 'GUIDE_VERSION')).toBe('History & Economics is archived: bring it back to change its guide.');
    expect(channelRefusal(channel('ARCHIVED'), 'SIGN_IN')).toBe('History & Economics is archived: bring it back to connect a publishing account.');
  });
});

describe('what an archived film refuses', () => {
  const film = { title: 'Tulip Mania', kind: 'FILM' as const, archivedAt: '2026-12-04T10:00:00.000Z' };

  it('is every start, in one sentence each', () => {
    expect(archivedFilmRefusal(film, 'STAGE_WORK')).toBe('"Tulip Mania" is archived: bring it back to start, approve, retry or rewind work on it.');
    expect(archivedFilmRefusal(film, 'PACKAGE')).toBe('"Tulip Mania" is archived: bring it back to package it.');
    expect(archivedFilmRefusal(film, 'JUDGE')).toBe('"Tulip Mania" is archived: bring it back to ask the Judge about it.');
    expect(archivedFilmRefusal(film, 'PUBLISH')).toBe('"Tulip Mania" is archived: bring it back to publish it.');
  });

  it('is nothing for a film that is not archived, and nothing for an episode’s project (its own rules hold it)', () => {
    expect(archivedFilmRefusal({ ...film, archivedAt: null }, 'STAGE_WORK')).toBeNull();
    expect(archivedFilmRefusal({ ...film, kind: 'EPISODE_FRAME' }, 'STAGE_WORK')).toBeNull();
    expect(archivedFilmRefusal({ ...film, kind: 'EPISODE_STORY' }, 'PUBLISH')).toBeNull();
  });
});

describe('the inputs', () => {
  it('a status change: one of the three statuses, a reason if given, and a fold only with an archive', () => {
    expect(SetChannelStatusInput.parse({ status: 'PAUSED' })).toEqual({ status: 'PAUSED' });
    expect(SetChannelStatusInput.parse({ status: 'ARCHIVED', reason: ' folded ', foldedInto: 'say-what' })).toEqual({ status: 'ARCHIVED', reason: 'folded', foldedInto: 'say-what' });
    expect(SetChannelStatusInput.safeParse({ status: 'PAUSED', foldedInto: 'say-what' }).success).toBe(false);
    expect(SetChannelStatusInput.safeParse({ status: 'DELETED' }).success).toBe(false);
    expect(SetChannelStatusInput.safeParse({ status: 'PAUSED', reason: '  ' }).success).toBe(false);
    expect(SetChannelStatusInput.safeParse({ status: 'PAUSED', internal: true }).success).toBe(false); // no route takes the key
    // KI-365: the level the pause recorded comes back only with ACTIVE, and only when asked for.
    expect(SetChannelStatusInput.parse({ status: 'ACTIVE', restoreLevel: true })).toEqual({ status: 'ACTIVE', restoreLevel: true });
    expect(SetChannelStatusInput.safeParse({ status: 'PAUSED', restoreLevel: true }).success).toBe(false);
    expect(SetChannelStatusInput.safeParse({ status: 'ARCHIVED', restoreLevel: true }).success).toBe(false);
    expect(SetChannelStatusInput.safeParse({ status: 'ACTIVE', restoreLevel: false }).success).toBe(false);
  });

  it('archiving a film needs a reason; bringing it back does not', () => {
    expect(ArchiveProjectInput.parse({ reason: ' made under the old channel ' })).toEqual({ reason: 'made under the old channel' });
    expect(ArchiveProjectInput.safeParse({}).success).toBe(false);
    expect(ArchiveProjectInput.safeParse({ reason: ' ' }).success).toBe(false);
    expect(UnarchiveProjectInput.parse({})).toEqual({});
    expect(UnarchiveProjectInput.parse({ reason: 'one more look' })).toEqual({ reason: 'one more look' });
  });

  it('?include= is a list of the values the route knows; anything else is refused', () => {
    const channels = listIncludes(CHANNEL_LIST_INCLUDES);
    expect(channels.parse(undefined)).toEqual([]);
    expect(channels.parse('')).toEqual([]);
    expect(channels.parse('archived')).toEqual(['archived']);
    expect(channels.parse(' archived , internal ')).toEqual(['archived', 'internal']);
    expect(channels.safeParse('archived,deleted').success).toBe(false);
    // Given more than once (?include=archived&include=internal), alone or mixed with the comma form.
    expect(channels.parse(['archived', 'internal'])).toEqual(['archived', 'internal']);
    expect(channels.parse(['archived,internal', ' archived ', ''])).toEqual(['archived', 'internal', 'archived']);
    expect(channels.parse([])).toEqual([]);
    expect(channels.safeParse(['archived', 'deleted']).success).toBe(false);
    // The values are written in lower case: another spelling is not one of them.
    expect(channels.safeParse('Archived').success).toBe(false);
    expect(channels.safeParse(7).success).toBe(false);
    expect(listIncludes(PROJECT_LIST_INCLUDES).safeParse('internal').success).toBe(false);
  });
});
