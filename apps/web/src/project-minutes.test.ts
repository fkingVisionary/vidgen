import { describe, expect, it } from 'vitest';
import { ownMinutes } from './project-minutes.ts';

describe('the minutes a new project is created with', () => {
  it('none set: no target of its own (the project follows its channel format)', () => {
    expect(ownMinutes('', '')).toEqual({});
    expect(ownMinutes('  ', '')).toEqual({});
  });

  it('set: its own target; one alone takes the default for the other, kept in order', () => {
    expect(ownMinutes('4', '7')).toEqual({ targetMinutesMin: 4, targetMinutesMax: 7 });
    expect(ownMinutes('12', '')).toEqual({ targetMinutesMin: 12, targetMinutesMax: 15 });
    expect(ownMinutes('20', '')).toEqual({ targetMinutesMin: 20, targetMinutesMax: 20 });
    expect(ownMinutes('', '8')).toEqual({ targetMinutesMin: 8, targetMinutesMax: 8 });
    expect(ownMinutes('', '30')).toEqual({ targetMinutesMin: 10, targetMinutesMax: 30 });
  });
});
