import { describe, expect, it } from 'vitest';
import { episodeAutonomy } from './episode-views.ts';

describe('episodeAutonomy: whether a started episode runs on its own, said before Start', () => {
  it('runs on its own with the autopilot on and the channel above L0', () => {
    expect(episodeAutonomy('Say What?', 'L1', true)).toEqual({ level: 'L1', autopilot: true, runsOnItsOwn: true, message: null });
    expect(episodeAutonomy('Say What?', 'L2', true)).toMatchObject({ level: 'L1', runsOnItsOwn: true, message: null });
  });

  it('at L0 says the stories wait at every step and how to change it', () => {
    const a = episodeAutonomy('Say What?', 'L0', true);
    expect(a).toMatchObject({ level: 'L0', autopilot: true, runsOnItsOwn: false });
    expect(a.message).toContain('Say What? is set to L0');
    expect(a.message).toContain('wait for you at every step');
    expect(a.message).toContain('Set it to L1 on the channel page');
  });

  it('with the autopilot off says so, whatever the level', () => {
    for (const level of ['L0', 'L1'] as const) {
      const a = episodeAutonomy('Say What?', level, false);
      expect(a).toMatchObject({ autopilot: false, runsOnItsOwn: false });
      expect(a.message).toContain("The studio's autopilot is switched off");
    }
  });
});
