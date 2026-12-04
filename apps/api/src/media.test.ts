import { describe, expect, it } from 'vitest';
import { mediaUrl, parseRange, RANGE_HEADER_MAX } from './media.ts';

/** What a Range header asks of an object, as the media routes answer it (RFC 9110 §14). */
describe('parseRange', () => {
  const SIZE = 1000;

  it('reads no header, another unit, and a header that is not a byte-range set as the whole object', () => {
    for (const header of [undefined, '', 'items=0-5', 'bytes', 'bytes=', 'bytes=-', 'bytes=abc', 'bytes=1-2-3', 'bytes=,', 'bytes=0-1;2-3', 'bytes=1 2-3']) {
      expect([header, parseRange(header, SIZE)]).toEqual([header, { kind: 'whole' }]);
    }
  });

  it('a closed range, both ends inclusive; its end clamped to the last byte', () => {
    expect(parseRange('bytes=0-1', SIZE)).toEqual({ kind: 'range', start: 0, end: 1 });
    expect(parseRange('bytes=0-0', SIZE)).toEqual({ kind: 'range', start: 0, end: 0 });
    expect(parseRange('bytes=500-999', SIZE)).toEqual({ kind: 'range', start: 500, end: 999 });
    expect(parseRange('bytes=990-5000', SIZE)).toEqual({ kind: 'range', start: 990, end: 999 });
    expect(parseRange('bytes=999-999', SIZE)).toEqual({ kind: 'range', start: 999, end: 999 });
  });

  it('an open range (bytes=N-) reads to the end; a suffix (bytes=-N) the last N bytes, or all when N is larger', () => {
    expect(parseRange('bytes=400-', SIZE)).toEqual({ kind: 'range', start: 400, end: 999 });
    expect(parseRange('bytes=0-', SIZE)).toEqual({ kind: 'range', start: 0, end: 999 });
    expect(parseRange('bytes=-100', SIZE)).toEqual({ kind: 'range', start: 900, end: 999 });
    expect(parseRange('bytes=-1', SIZE)).toEqual({ kind: 'range', start: 999, end: 999 });
    expect(parseRange('bytes=-5000', SIZE)).toEqual({ kind: 'range', start: 0, end: 999 });
  });

  it('is lenient where the RFC allows: the unit in any case, spaces around the parts', () => {
    expect(parseRange('Bytes=10-19', SIZE)).toEqual({ kind: 'range', start: 10, end: 19 });
    expect(parseRange(' bytes = 10 - 19 ', SIZE)).toEqual({ kind: 'range', start: 10, end: 19 });
  });

  it('answers a set of several ranges with the first one the object can satisfy, never the whole object', () => {
    expect(parseRange('bytes=0-99,200-299', SIZE)).toEqual({ kind: 'range', start: 0, end: 99 });
    expect(parseRange('bytes=5000-6000, -10', SIZE)).toEqual({ kind: 'range', start: 990, end: 999 });
    expect(parseRange('bytes=20-10,30-39', SIZE)).toEqual({ kind: 'range', start: 30, end: 39 });
  });

  it('ignores empty list elements (RFC 9110 §5.6.1), so a stray comma never turns a range into the whole object', () => {
    expect(parseRange('bytes=0-1,', SIZE)).toEqual({ kind: 'range', start: 0, end: 1 });
    expect(parseRange('bytes=0-1,,2-3', SIZE)).toEqual({ kind: 'range', start: 0, end: 1 });
    expect(parseRange('bytes=,5-9', SIZE)).toEqual({ kind: 'range', start: 5, end: 9 });
  });

  it('stays fast on a hostile header (runs of blanks around every separator) and ignores one past its length cap', () => {
    const blanks = (n: number) => ' '.repeat(n);
    const hostile = [
      `bytes=${blanks(150)}-${blanks(150)},${blanks(150)}-${blanks(150)}x`,
      `bytes=${blanks(400)}-${blanks(400)}x`,
      `bytes=${'0-0,'.repeat(250)}x`,
      `bytes=${'\t'.repeat(1000)}`,
    ];
    const started = performance.now();
    for (const header of hostile) parseRange(header, SIZE);
    expect(performance.now() - started).toBeLessThan(50);
    expect(parseRange(`bytes=0-1${' '.repeat(RANGE_HEADER_MAX)}`, SIZE)).toEqual({ kind: 'whole' });
  });

  it('is unsatisfiable when no range can be: past the end, ending before it starts, the suffix -0, any range of an empty object', () => {
    for (const [header, size] of [
      ['bytes=1000-', SIZE],
      ['bytes=1005-2000', SIZE],
      ['bytes=10-5', SIZE],
      ['bytes=-0', SIZE],
      ['bytes=5000-6000,7000-', SIZE],
      ['bytes=0-', 0],
      ['bytes=-10', 0],
      ['bytes=99999999999999999999-', SIZE],
    ] as const) {
      expect([header, size, parseRange(header, size)]).toEqual([header, size, { kind: 'unsatisfiable' }]);
    }
    // An empty object without a Range header is simply empty.
    expect(parseRange(undefined, 0)).toEqual({ kind: 'whole' });
  });

  it('names the media route for an asset', () => {
    expect(mediaUrl('0193a2b4-0000-7000-8000-000000000001')).toBe('/api/media/0193a2b4-0000-7000-8000-000000000001');
  });
});
