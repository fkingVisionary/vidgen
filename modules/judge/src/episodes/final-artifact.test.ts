import { describe, expect, it } from 'vitest';
import { QA_WARNINGS_LISTED, warningLines } from './final-artifact.ts';

describe("the final digest's QA warnings (KI-910)", () => {
  it('a short list is passed on as it is', () => {
    const lines = ['- warning SH001: a caption sits low', '- vision SH002: a hand is cut by the frame'];
    expect(warningLines(lines)).toEqual(lines);
    expect(warningLines([])).toEqual([]);
  });

  it('a long list keeps its first warnings and says how many it left out, so the Judge knows it is cut', () => {
    const lines = Array.from({ length: QA_WARNINGS_LISTED + 137 }, (_, i) => `- warning SH${String(i).padStart(3, '0')}: note ${i}`);
    const out = warningLines(lines);
    expect(out).toHaveLength(QA_WARNINGS_LISTED + 1);
    expect(out.slice(0, QA_WARNINGS_LISTED)).toEqual(lines.slice(0, QA_WARNINGS_LISTED));
    expect(out.at(-1)).toBe('- (137 more warnings not listed here: none of them blocks)');
    expect(warningLines(lines.slice(0, QA_WARNINGS_LISTED + 1)).at(-1)).toBe('- (1 more warning not listed here: none of them blocks)');
  });

  it('one very long warning is cut, never the count of lines', () => {
    const out = warningLines([`- vision SH010: ${'x'.repeat(5000)}`]);
    expect(out).toHaveLength(1);
    expect(out[0]!.length).toBe(200);
    expect(out[0]!.endsWith('…')).toBe(true);
  });

  it('hundreds of warnings stay far under what the Judge reads', () => {
    const out = warningLines(Array.from({ length: 900 }, (_, i) => `- warning SH${i}: ${'long note '.repeat(60)}`));
    expect(out.join('\n').length).toBeLessThan(6_500);
  });
});
