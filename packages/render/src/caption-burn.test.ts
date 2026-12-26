import { CAPTION_FONT_METRICS, CAPTION_LOOK_CUE_STYLE, CaptionLook, captionBlock, type RenderCaptionWord } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { assColour, assTime, burnCaptionsArgs, captionLookAss, frameCs, scalePictureArgs, shrinkPictureArgs } from './caption-burn.ts';
import { CAPTION_ADVANCES, captionLookLayout, textWidthEm } from './compositions/caption-look.ts';
import { buildCaptionCues } from './compositions/captions.ts';
import { TARGET_STREAM } from './episode/normalise.ts';

/**
 * The caption look on a frame (CAPS-1, SW-041): the layout the renderer and the episode's burn share, and the ASS file
 * the burn hands libass. The pixels (libass's lines on the renderer's baselines, the karaoke on the renderer's frames)
 * are caption-burn.int.test.ts's.
 */

const LOOK = CaptionLook.parse({
  font: 'Montserrat ExtraBold',
  size: 0.086,
  lineHeight: 1.12,
  outline: 0.09,
  shadow: 0.07,
  colours: { text: '#FFFFFF', spoken: '#FFD700', outline: '#0B0B0E', shadow: '#0B0B0E' },
  maxLines: 2,
  lineChars: 17,
  band: { x0: 0.25, x1: 0.75, baseline: 0.89 },
});

const words = (text: string, from = 1000, step = 300): RenderCaptionWord[] => text.split(' ').map((t, i) => ({ text: t, startMs: from + i * step, endMs: from + i * step + step - 40 }));

describe('the look font', () => {
  it("measures a line from the font's own advances (Montserrat ExtraBold), a character it lacks at its widest", () => {
    const a = CAPTION_ADVANCES['Montserrat ExtraBold'];
    expect([...a.chars]).toHaveLength(a.advances.length);
    expect(textWidthEm('H', 'Montserrat ExtraBold')).toBe(0.806);
    expect(textWidthEm('W', 'Montserrat ExtraBold')).toBe(1.184);
    expect(textWidthEm('The records?', 'Montserrat ExtraBold')).toBeCloseTo(0.635 + 0.696 + 0.642 + 0.291 + 0.443 + 0.642 + 0.603 + 0.666 + 0.443 + 0.698 + 0.547 + 0.597, 6);
    expect(textWidthEm('字', 'Montserrat ExtraBold')).toBe(a.fallback / 1000);
  });
});

describe('a cue in the look (captionLookLayout)', () => {
  it('stands its last line on the band\'s baseline, the line above one pitch higher, both centred in the band, at the look\'s size', () => {
    const l = captionLookLayout(LOOK, words('So what did the records say?'), 1920, 1080);
    expect(l.fit).toBe(1);
    expect(l.fontPx).toBe(92.88);
    expect(l.outlinePx).toBeCloseTo(8.36, 2);
    expect(l.shadowPx).toBeCloseTo(6.5, 2);
    expect(l.lines.map((x) => x.text)).toEqual(['So what did the', 'records say?']);
    expect(l.lines.map((x) => x.baseline)).toEqual([round2(961.2 - 1.12 * 92.88), 961.2]);
    expect(l.lines.every((x) => x.centre === 960)).toBe(true);
    expect(Math.max(...l.lines.map((x) => x.width))).toBeLessThanOrEqual(960);
    // The capitals are 0.060 of the frame's height: about 13 pt on a phone held upright (a 16:9 video 219 pt tall).
    expect((l.fontPx * CAPTION_FONT_METRICS['Montserrat ExtraBold'].capHeight) / 1080).toBeCloseTo(0.0602, 4);
    expect(((l.fontPx * 0.7) / 1080) * 219.4).toBeGreaterThan(12);
  });

  it('keeps a short cue on one line, and every word in order with its index (the spoken colour runs up to the current one)', () => {
    const l = captionLookLayout(LOOK, words('The records?'), 1920, 1080);
    expect(l.lines).toHaveLength(1);
    expect(l.lines[0]!.baseline).toBe(961.2);
    expect(l.lines[0]!.words.map((w) => [w.index, w.text])).toEqual([
      [0, 'The'],
      [1, 'records?'],
    ]);
  });

  it('draws a cue whose widest line would leave the band smaller, all its lines alike, so no line ever does', () => {
    const l = captionLookLayout(LOOK, words('WWWWWWWWWWWW MMMMMMMMMMMMM'), 1920, 1080);
    expect(l.fit).toBeLessThan(1);
    expect(Math.max(...l.lines.map((x) => x.width))).toBeLessThanOrEqual(960);
    expect(l.lines[0]!.baseline).toBeCloseTo(961.2 - 1.12 * l.fontPx, 1);
  });

  it('scales with the frame: the same shares at 1280×720', () => {
    const a = captionLookLayout(LOOK, words('So what did the records say?'), 1920, 1080);
    const b = captionLookLayout(LOOK, words('So what did the records say?'), 1280, 720);
    expect(b.fontPx / 720).toBeCloseTo(a.fontPx / 1080, 4);
    expect(b.lines[1]!.baseline / 720).toBeCloseTo(a.lines[1]!.baseline / 1080, 4);
    expect(b.lines[0]!.centre).toBe(640);
  });

  it('stays inside the block the look reserves (captionBlock), clear of the narrator\'s corner', () => {
    const block = captionBlock(LOOK);
    const l = captionLookLayout(LOOK, words('So what did the records say?'), 1920, 1080);
    const top = l.lines[0]!.baseline - 0.7 * l.fontPx - l.outlinePx;
    expect(top / 1080).toBeGreaterThanOrEqual(block.y0 - 1e-5); // the layout rounds to 0.01 px
    expect((l.lines[1]!.baseline + 0.251 * l.fontPx + l.outlinePx + l.shadowPx) / 1080).toBeLessThanOrEqual(block.y1 + 1e-5);
  });
});

const round2 = (n: number) => Math.round(n * 100) / 100;

describe('the ASS file (captionLookAss)', () => {
  const cues = buildCaptionCues(words('So what did the records say? Nobody knew.', 1000, 300), CAPTION_LOOK_CUE_STYLE);
  const ass = captionLookAss(cues, LOOK, { width: 1920, height: 1080, fps: 30 });
  const events = ass.split('\n').filter((l) => l.startsWith('Dialogue:'));

  it('names the frame, the font libass finds the static instance under, and the look\'s colours (spoken as primary, not yet spoken as secondary)', () => {
    expect(ass).toContain('PlayResX: 1920\nPlayResY: 1080');
    expect(ass).toContain('ScaledBorderAndShadow: yes');
    expect(ass).toMatch(/^Style: Look,Montserrat Captions,[\d.]+,&H0000D7FF,&H00FFFFFF,&H000E0B0B,&H000E0B0B,0,0,0,0,100,100,0,0,1,/m);
    expect(assColour('#FFD700')).toBe('&H0000D7FF');
  });

  it('writes one event per line, positioned where the renderer draws it and sized as libass sizes a font', () => {
    expect(cues.map((c) => c.words.map((w) => w.text).join(' '))).toEqual(['So what did the records say?', 'Nobody knew.']);
    expect(events).toHaveLength(3);
    const layout = captionLookLayout(LOOK, cues[0]!.words, 1920, 1080);
    const m = CAPTION_FONT_METRICS['Montserrat ExtraBold'];
    expect(events[0]).toContain(`\\an2\\pos(960,${+(layout.lines[0]!.baseline + m.winDescent * layout.fontPx).toFixed(2)})`);
    expect(events[1]).toContain(`\\pos(960,${+(layout.lines[1]!.baseline + m.winDescent * layout.fontPx).toFixed(2)})`);
    expect(events[0]).toContain(`\\fs${+(layout.fontPx * (m.winAscent + m.winDescent)).toFixed(2)}`);
  });

  it('times each word as a karaoke syllable from its start, on the frame the renderer changes it on', () => {
    // The first cue starts at 1000 ms (frame 30, 100 cs); its words every 300 ms (9 frames, 30 cs).
    expect(events[0]).toMatch(/^Dialogue: 0,0:00:01\.00,0:00:02\.\d\d,Look,,0,0,0,,/);
    expect(events[0]).toContain('{\\k30}So {\\k30}what {\\k30}did {\\k30}the');
    // The second line waits for its first word (four words in), then goes on.
    expect(events[1]).toContain('{\\k120}{\\k30}records {\\k');
    expect(events[2]).toMatch(/^Dialogue: 0,0:00:02\.80,/);
  });

  it('changes on the frame the renderer does: the first frame at or after a time, as the centisecond libass reads it', () => {
    expect(frameCs(1000, 30)).toBe(100);
    // 1234 ms: frame 38 (1266.7 ms) is the first to reach it; libass sees that frame at 126 cs, the frame before at 1233 ms.
    expect(frameCs(1234, 30)).toBe(126);
    expect(frameCs(1233.3, 30)).toBe(123);
    expect(frameCs(0, 30)).toBe(0);
    expect(assTime(frameCs(3_723_456, 30))).toBe('1:02:03.46');
  });

  it('draws braces and backslashes as plain marks (never an override block or a tag)', () => {
    const odd = captionLookAss(buildCaptionCues(words('a {b} c\\d'), CAPTION_LOOK_CUE_STYLE), LOOK, { width: 1920, height: 1080, fps: 30 });
    expect(odd).toContain('(b)');
    expect(odd).toContain('c/d');
  });

  it('burns with libass over the picture from 0, the look fonts in fontsdir, re-encoded as normalisation does', () => {
    const args = burnCaptionsArgs('/w/video.ts', '/w/captions.ass', '/app/packages/render/fonts/captions', '/w/burned.ts');
    expect(args).toContain("setpts=PTS-STARTPTS,subtitles=filename='/w/captions.ass':fontsdir='/app/packages/render/fonts/captions'");
    expect(args.join(' ')).toContain('-c:v libx264 -preset medium -crf 18 -profile:v high -pix_fmt yuv420p');
    expect(args.slice(-4)).toEqual(['mpegts', '-fflags', '+bitexact', '/w/burned.ts']);
    expect(() => burnCaptionsArgs("/w/it's.ts", "/w/it's.ass", '/f', '/w/o.ts')).toThrow(/quote/);
    // No sound unless asked (a preview keeps its story's, copied).
    expect(args).toContain('-an');
    const withSound = burnCaptionsArgs('/w/story.mp4', '/w/captions.ass', '/f', '/w/preview.mp4', undefined, { audio: true });
    expect(withSound.join(' ')).toContain('-map 0:v:0 -map 0:a:0? -c:a copy');
    expect(withSound).not.toContain('-an');
    expect(withSound.join(' ')).toContain('-movflags +faststart');
  });

  it('SW-055: a 2160p master upscales with lanczos before the captions are drawn (at 2160p), at its own quality and under its rate cap', () => {
    const uhd = { ...TARGET_STREAM.video, width: 3840, height: 2160 };
    const plain = burnCaptionsArgs('/w/video.ts', '/w/captions.ass', '/f', '/w/burned.ts');
    // Without the options, exactly as before.
    expect(burnCaptionsArgs('/w/video.ts', '/w/captions.ass', '/f', '/w/burned.ts', TARGET_STREAM.video, {})).toEqual(plain);
    const args = burnCaptionsArgs('/w/video.ts', '/w/captions.ass', '/f', '/w/burned.ts', uhd, { scale: true, crf: 20, maxrateKbps: 16_000 });
    expect(args).toContain("setpts=PTS-STARTPTS,scale=3840:2160:flags=lanczos,subtitles=filename='/w/captions.ass':fontsdir='/f'");
    expect(args.join(' ')).toContain('-c:v libx264 -preset medium -crf 20 -maxrate 16000k -bufsize 32000k -profile:v high -pix_fmt yuv420p');
    // Everything but the filter, the quality and the cap is the 1080p burn's.
    const strip = (a: string[]) => {
      const out: string[] = [];
      for (let i = 0; i < a.length; i++) {
        if (a[i] === '-maxrate' || a[i] === '-bufsize') i++;
        else out.push(a[i - 1] === '-vf' || a[i - 1] === '-crf' ? '*' : a[i]!);
      }
      return out;
    };
    expect(strip(args)).toEqual(strip(plain));
    expect(() => burnCaptionsArgs('/w/v.ts', '/w/c.ass', '/f', '/w/o.ts', uhd, { maxrateKbps: 0 })).toThrow(/positive/);
  });

  it('KI-988: a copy made beside other work decodes and encodes with a few threads, and is otherwise the same burn', () => {
    const plain = burnCaptionsArgs('/w/s.mp4', '/w/c.ass', '/f', '/w/p.mp4', TARGET_STREAM.video, { audio: true, crf: 23, maxrateKbps: 8_000 });
    const few = burnCaptionsArgs('/w/s.mp4', '/w/c.ass', '/f', '/w/p.mp4', TARGET_STREAM.video, { audio: true, crf: 23, maxrateKbps: 8_000, threads: 4 });
    expect(plain).not.toContain('-threads');
    // Once before the input (its decoder), once among the output's options (its encoder).
    const at = few.flatMap((a, i) => (a === '-threads' ? [i] : []));
    expect(at.map((i) => few[i + 1])).toEqual(['4', '4']);
    expect(at[0]).toBeLessThan(few.indexOf('-i'));
    expect(at[1]).toBeGreaterThan(few.indexOf('libx264'));
    expect(few.filter((_, i) => !at.includes(i) && !at.includes(i - 1))).toEqual(plain);
  });

  it('SW-055: a 2160p master without burned captions is upscaled alone (scalePictureArgs), encoded as a burn is', () => {
    const uhd = { ...TARGET_STREAM.video, width: 3840, height: 2160 };
    const args = scalePictureArgs('/w/video.ts', '/w/scaled.ts', uhd, { crf: 20, maxrateKbps: 12_000 });
    expect(args).toContain('setpts=PTS-STARTPTS,scale=3840:2160:flags=lanczos');
    expect(args.join(' ')).not.toContain('subtitles');
    expect(args.join(' ')).toContain('-an -vf');
    expect(args.join(' ')).toContain('-crf 20 -maxrate 12000k -bufsize 24000k -profile:v high');
    expect(args.slice(-4)).toEqual(['mpegts', '-fflags', '+bitexact', '/w/scaled.ts']);
  });

  it('KI-751: a 2160p master\'s copy to watch is brought down with area averaging, encoded as a burn is at its own quality and cap, no sound', () => {
    const args = shrinkPictureArgs('/w/burned.ts', '/w/watch.ts', TARGET_STREAM.video, { crf: 23, maxrateKbps: 8_000 });
    expect(args).toContain('setpts=PTS-STARTPTS,scale=1920:1080:flags=area');
    expect(args.join(' ')).not.toContain('subtitles');
    expect(args.join(' ')).toContain('-an -vf');
    expect(args.join(' ')).toContain('-c:v libx264 -preset medium -crf 23 -maxrate 8000k -bufsize 16000k -profile:v high -pix_fmt yuv420p');
    expect(args.slice(-4)).toEqual(['mpegts', '-fflags', '+bitexact', '/w/watch.ts']);
    // Everything but the filter is the upscale's at the same options.
    const up = scalePictureArgs('/w/burned.ts', '/w/watch.ts', TARGET_STREAM.video, { crf: 23, maxrateKbps: 8_000 });
    expect(args.map((a, i) => (args[i - 1] === '-vf' ? '*' : a))).toEqual(up.map((a, i) => (up[i - 1] === '-vf' ? '*' : a)));
  });
});
