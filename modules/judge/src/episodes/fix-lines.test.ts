import { AnimationRenderJobInput } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { FIX_LINE_CHARS, FIX_LINES, fixLines, grantRiseUsd } from './fix-routes.ts';

/**
 * KI-968: the owner's words on a render, and the Judge's notes, as the fix lines the render job reads. A note over 460
 * characters behind "The owner watched this story and asked: " made one line of over 500: the job could not read its own
 * input, failed as it began, and the words were lost.
 */

const PREFIX = 'The owner watched this story and asked: ';
const SENTENCE = 'Hold the map a little longer before the van leaves. ';
const ofLength = (n: number) => SENTENCE.repeat(Math.ceil(n / SENTENCE.length)).slice(0, n - 1).trimEnd().padEnd(n, 'x');
/** The render job's input with these fixes for every scene, as AnimationService.render builds it. */
const input = (lines: string[]) => ({
  renderId: '01900000-0000-7000-8000-000000000001',
  storyboardId: '01900000-0000-7000-8000-000000000002',
  version: 1,
  maxCostUsd: 3,
  estimateUsd: 0.6,
  requestedBy: 'director',
  fixes: { '*': lines },
});
/** The words of the lines put together again, without the prefix each carries. */
const said = (lines: string[]) => lines.map((l) => l.slice(PREFIX.length)).join(' ');

describe('a note as the fix lines of a render (KI-968)', () => {
  it.each([1, 459, 460, 461, 500, 1000, 3000])('a note of %i characters gives lines the render job reads, with every word in them', (n) => {
    const note = ofLength(n);
    expect(note).toHaveLength(n);
    const lines = fixLines([note], PREFIX);
    expect(AnimationRenderJobInput.safeParse(input(lines)).success).toBe(true);
    for (const line of lines) {
      expect(line.length).toBeLessThanOrEqual(FIX_LINE_CHARS);
      expect(line.startsWith(PREFIX)).toBe(true);
    }
    expect(said(lines)).toBe(note);
  });

  it('one line for what fits in one, as before; the next begins at a sentence', () => {
    expect(fixLines([' The narrator covers the map '], PREFIX)).toEqual([`${PREFIX}The narrator covers the map`]);
    expect(fixLines(['Slower.', 'Brighter.'])).toEqual(['Slower.', 'Brighter.']);
    const lines = fixLines([ofLength(1000)], PREFIX);
    expect(lines).toHaveLength(3);
    for (const line of lines.slice(1)) expect(line).toMatch(new RegExp(`^${PREFIX}Hold the map`));
  });

  it('nothing for an empty note, and never more than the job reads for one scene, every note keeping its first line', () => {
    expect(fixLines(['', '  '], PREFIX)).toEqual([]);
    const long = fixLines([ofLength(9000)], PREFIX);
    expect(long).toHaveLength(FIX_LINES);
    const many = fixLines([ofLength(2000), 'Second.', 'Third.', 'Fourth.', 'Fifth.', 'Sixth.', 'Seventh.', 'Eighth.', 'Ninth.']);
    expect(many).toHaveLength(FIX_LINES);
    expect(many.slice(1)).toEqual(['Second.', 'Third.', 'Fourth.', 'Fifth.', 'Sixth.', 'Seventh.', 'Eighth.']);
    expect(AnimationRenderJobInput.safeParse(input(many)).success).toBe(true);
    expect(fixLines([ofLength(1000), 'Second.']).at(-1)).toBe('Second.');
  });

  it('cuts a text with no space in it, and never through one character', () => {
    for (const text of ['x'.repeat(1200), '\u{1F600}'.repeat(600)]) {
      const lines = fixLines([text], PREFIX);
      expect(AnimationRenderJobInput.safeParse(input(lines)).success).toBe(true);
      expect(lines.map((l) => l.slice(PREFIX.length)).join('')).toBe(text);
      // Half of a pair at either end of a line would be a character cut in two.
      for (const l of lines) expect(l).not.toMatch(/[\uD800-\uDBFF]$|asked: [\uDC00-\uDFFF]/);
    }
  });

  it('a line cut from a note about some shots says which, so the other scenes are not staged again for it', () => {
    // Without the shots in it, a line for every scene is read as being about every scene (keep-staging.ts sentBack).
    const note = `In SH018 and sh019 the van is late. ${'The door opens too early and the guard looks away. '.repeat(18)}`.trim();
    const lines = fixLines([note], PREFIX);
    expect(lines.length).toBeGreaterThan(1);
    expect(lines[0]).toMatch(/In SH018 and sh019/);
    for (const line of lines.slice(1)) expect(line.startsWith(`${PREFIX}(about SH018, SH019) `)).toBe(true);
    for (const line of lines) expect(line.length).toBeLessThanOrEqual(FIX_LINE_CHARS);
  });
});

describe('what a grant to a story adds to what the episode has set aside (KI-984)', () => {
  const member = (over: { capUsd: number; spentUsd: number; finished?: boolean; grantsUsd?: number }) => ({ projectId: 's', role: 'STORY', archived: false, finished: false, grantsUsd: 0, ...over });
  const rise = (m: ReturnType<typeof member>, grantUsd: number) => grantRiseUsd({ storyCapUsd: 16, members: [m] } as never, 's', grantUsd);

  it.each([
    ['under its share: all of the grant', { capUsd: 16, spentUsd: 14 }, 3, 3],
    ['at its share: all of the grant', { capUsd: 16, spentUsd: 16 }, 6, 6],
    ['US$63 over its share: the render, not what books the rest', { capUsd: 16, spentUsd: 79 }, 69, 6],
    ['a grant that only covers what is spent: nothing', { capUsd: 16, spentUsd: 79 }, 63, 0],
  ])('%s', (_, m, grantUsd, adds) => {
    expect(rise(member(m), grantUsd)).toBeCloseTo(adds, 6);
  });
});
