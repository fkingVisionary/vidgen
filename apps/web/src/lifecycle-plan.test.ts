import { describe, expect, it } from 'vitest';
import { ACTION_STATUS, CHANNEL_STATE_LINE, changeLine, channelActions, channelConfirm, filmConfirm, pickable, type LifecycleAction } from './lifecycle-plan.ts';

const ACTIONS: LifecycleAction[] = ['pause', 'resume', 'archive', 'bring-back'];
const said = (action: LifecycleAction) => {
  const w = channelConfirm(action, 'Say What?');
  return [...w.will, ...w.willNot].join(' ');
};

describe('the actions a channel offers', () => {
  it('follow its state', () => {
    expect(channelActions('ACTIVE')).toEqual(['pause', 'archive']);
    expect(channelActions('PAUSED')).toEqual(['resume', 'archive']);
    expect(channelActions('ARCHIVED')).toEqual(['bring-back']);
  });

  it('ask for the status they name: both ways back are ACTIVE', () => {
    expect(ACTION_STATUS).toEqual({ pause: 'PAUSED', resume: 'ACTIVE', archive: 'ARCHIVED', 'bring-back': 'ACTIVE' });
  });
});

describe('a confirm sheet', () => {
  it('names the channel, and says what will happen and what will not', () => {
    for (const action of ACTIONS) {
      const w = channelConfirm(action, 'Say What?');
      expect(w.title, action).toContain('Say What?');
      expect(w.will.length, action).toBeGreaterThan(0);
      expect(w.willNot.length, action).toBeGreaterThan(0);
    }
  });

  it('asks once: a name that ends in a question mark is not given a second one', () => {
    expect(channelConfirm('pause', 'History & Economics').title).toBe('Pause History & Economics?');
    expect(channelConfirm('pause', 'Say What?').title).toBe('Pause Say What?');
    expect(channelConfirm('bring-back', 'Say What?').title).toBe('Bring back Say What?');
    expect(filmConfirm('archive', 'Why?').title).toBe('Archive “Why?”?');
  });

  it('says plainly that every change leaves the channel at autonomy L0', () => {
    for (const action of ACTIONS) expect(said(action), action).toMatch(/\bL0\b/);
    expect(said('resume')).toMatch(/until you raise the level yourself/);
    expect(said('bring-back')).toMatch(/until you raise the level yourself/);
  });

  it('says that nothing is deleted when a channel is paused or archived, and that running work finishes under a pause', () => {
    expect(said('pause')).toMatch(/Nothing is deleted/);
    expect(said('archive')).toMatch(/Nothing is deleted/);
    expect(said('pause')).toMatch(/running right now finishes/);
    expect(said('archive')).toMatch(/bring it back at any time/);
  });

  it('asks why only as an option for a channel, and before a film is archived', () => {
    expect(ACTIONS.map((a) => channelConfirm(a, 'x').why)).toEqual(['optional', 'no', 'optional', 'no']);
    expect(filmConfirm('archive', 'Tulip Mania').why).toBe('required');
    expect(filmConfirm('bring-back', 'Tulip Mania').why).toBe('no');
    expect(filmConfirm('archive', 'Tulip Mania').willNot.join(' ')).toMatch(/Nothing is deleted/);
  });

  it('is short enough to read on a phone', () => {
    for (const w of [...ACTIONS.map((a) => channelConfirm(a, 'History & Economics')), filmConfirm('archive', 'Tulip Mania'), filmConfirm('bring-back', 'Tulip Mania')]) {
      expect(w.will.length + w.willNot.length).toBeLessThanOrEqual(6);
      for (const line of [...w.will, ...w.willNot]) expect(line.length, line).toBeLessThanOrEqual(110);
    }
  });
});

describe('the words under a channel', () => {
  it('say nothing for an active one', () => {
    expect(CHANNEL_STATE_LINE.ACTIVE).toBeNull();
    expect(CHANNEL_STATE_LINE.PAUSED).toMatch(/resume/);
    expect(CHANNEL_STATE_LINE.ARCHIVED).toMatch(/Nothing was deleted/);
  });

  it('say who changed its status, when and why', () => {
    const date = () => '4 Dec';
    expect(changeLine(null, date)).toBeNull();
    expect(changeLine({ to: 'PAUSED', actor: 'dashboard', reason: 'on holiday', at: '2026-12-04T10:00:00.000Z' }, date)).toBe('Paused by dashboard on 4 Dec: on holiday');
    expect(changeLine({ to: 'ARCHIVED', actor: 'dashboard', reason: null, at: '2026-12-04T10:00:00.000Z' }, date)).toBe('Archived by dashboard on 4 Dec');
  });
});

describe('a channel picker', () => {
  it('offers active channels only', () => {
    const channels = [{ slug: 'a', status: 'ACTIVE' }, { slug: 'b', status: 'PAUSED' }, { slug: 'c', status: 'ARCHIVED' }];
    expect(pickable(channels).map((c) => c.slug)).toEqual(['a']);
  });
});
