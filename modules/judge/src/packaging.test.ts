import { readFileSync } from 'node:fs';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { composeDescription, composeThumbnail, thumbLines, youtubeChapters } from './packaging.ts';

describe('the Packager', () => {
  it('follows YouTube chapter rules: from 0:00, ten seconds each, at least three', () => {
    const ch = youtubeChapters(
      [
        { startMs: 3000, title: 'A canal at night' },
        { startMs: 8000, title: 'Too soon' },
        { startMs: 60_000, title: 'The tavern' },
        { startMs: 200_000, title: 'The slate' },
        { startMs: 715_000, title: 'Too late' },
      ],
      720_000,
    );
    expect(ch).toEqual([
      { startMs: 0, title: 'A canal at night' },
      { startMs: 60_000, title: 'The tavern' },
      { startMs: 200_000, title: 'The slate' },
    ]);
    expect(youtubeChapters([{ startMs: 0, title: 'a' }, { startMs: 60_000, title: 'b' }], 120_000)).toEqual([]);
  });

  it('writes the description with chapters, sources, music, the fiction note and the AI disclosure', () => {
    const d = composeDescription({ lead: 'Hook.', summary: 'Summary.', chapters: [{ startMs: 0, title: 'One' }, { startMs: 65_000, title: 'Two' }, { startMs: 3_725_000, title: 'Three' }], sources: ['Goldgar, Tulipmania'], music: ['Song by Artist'], fiction: ['Thijs'] });
    expect(d).toMatch(/^Hook\.\n\nSummary\.\n\nChapters\n0:00 One\n1:05 Two\n1:02:05 Three/);
    expect(d).toMatch(/Sources\n- Goldgar, Tulipmania/);
    expect(d).toMatch(/Music\n- Song by Artist/);
    expect(d).toMatch(/Thijs is an invented character/);
    expect(d).toMatch(/AI-assisted/);
  });

  it('balances the thumbnail words over two lines', () => {
    expect(thumbLines('broke')).toEqual(['BROKE']);
    expect(thumbLines('it was a scam')).toEqual(['IT WAS', 'A SCAM']);
  });

  it('composes a 1280×720 thumbnail from a set, a sprite and the words', async () => {
    const set = new Uint8Array(await sharp({ create: { width: 1920, height: 1080, channels: 3, background: '#8a6a4a' } }).png().toBuffer());
    const sprite = new Uint8Array(await sharp({ create: { width: 400, height: 800, channels: 4, background: { r: 30, g: 120, b: 60, alpha: 1 } } }).png().toBuffer());
    const png = await composeThumbnail({ set, sprite, text: 'totally broke', side: 'left' });
    const meta = await sharp(png).metadata();
    expect([meta.width, meta.height, meta.format]).toEqual([1280, 720, 'png']);
    // No set and no sprite still makes a thumbnail.
    expect((await sharp(await composeThumbnail({ set: null, sprite: null, text: '$6 → $50', side: 'right' })).metadata()).width).toBe(1280);
    expect(readFileSync).toBeDefined();
  });
});
