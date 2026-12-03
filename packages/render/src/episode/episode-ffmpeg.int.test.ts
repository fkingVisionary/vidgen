import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mixAudio, probeVideo } from '../mix.ts';
import { episodeChapters, episodeCues, toSrt, toVtt } from '../subtitles.ts';
import { concatFiles, masterLoudness, muxMaster } from './concat.ts';
import { assessDetections, detectMaster, parseEbur128 } from './detect.ts';
import { contactSheets, extractFrames, frameLabel, sampleFrameTimes } from './frames.ts';
import { countFrames, normaliseSegment, type NormalisedSegment, samplesForFrames, segmentClock, segmentTimeline, TARGET_STREAM, wavArgs } from './normalise.ts';

/**
 * Assembly on real ffmpeg with tiny generated clips (320×180, a few seconds):
 * three testsrc + tone clips encoded by x264 at different levels and
 * settings are normalised (TS by stream copy, PCM of exactly the picture's
 * length), joined, mastered to −14 LUFS and muxed; the detector then finds
 * the 2 s of black inside the middle clip; captions from word timings match
 * the golden SRT and VTT; and a second run makes the same bytes.
 */

const ffmpeg = process.env.FFMPEG_PATH ?? 'ffmpeg';
const ffprobe = process.env.FFPROBE_PATH ?? 'ffprobe';
/** The target stream at the test clips' size. */
const SMALL = { ...TARGET_STREAM.video, width: 320, height: 180 };

interface Clip {
  name: string;
  segmentKey: string;
  role: 'INTRO' | 'STORY' | 'CONCLUSION';
  frames: number;
  level: string;
  x264: string;
  /** The sound (an aevalsrc expression) and its length, shorter or longer than the picture. */
  tone: string;
  toneSec: number;
  /** Frames drawn black, inclusive. */
  black?: [number, number];
}

/**
 * Each part's sound sits near −16 LUFS (a finished segment is near −14), so
 * the master has about 2 dB to add; the story's 5 ms click then peaks over
 * the ceiling and has to be caught by the limiter.
 */
const CLIPS: Clip[] = [
  { name: 'intro', segmentKey: 'INTRO', role: 'INTRO', frames: 90, level: '2.1', x264: 'keyint=30', tone: '0.17*sin(2*PI*440*t)', toneSec: 2.95 },
  // Black from 1.0 s to 3.0 s (frames 30–89).
  { name: 'story', segmentKey: 'S1', role: 'STORY', frames: 120, level: '3.0', x264: 'keyint=60:ref=1', tone: '0.16*sin(2*PI*550*t)+0.8*between(t,1.5,1.505)*sin(2*PI*2000*t)', toneSec: 4.2, black: [30, 89] },
  { name: 'outro', segmentKey: 'CONCLUSION', role: 'CONCLUSION', frames: 91, level: '4.0', x264: 'keyint=15:no-deblock=1', tone: '0.18*sin(2*PI*660*t)', toneSec: 3.1 },
];

/** Narration word timings per clip (from its narration start), and where the narration starts in the clip. */
const NARRATION: { text: string; offsetMs: number }[] = [
  { text: 'Tonight, three stories about money that vanished.', offsetMs: 0 },
  { text: 'In the winter of 1636, one tulip bulb cost more than a house.', offsetMs: 400 },
  { text: 'Which one was true? Tell us below.', offsetMs: 250 },
];
const wordsOf = (text: string) => text.split(' ').map((w, i) => ({ text: w, startMs: i * 240, endMs: i * 240 + 200 }));

let dir = '';

const sha256 = async (file: string) => createHash('sha256').update(await readFile(file)).digest('hex');
const probeJson = (args: string[]) => JSON.parse(execFileSync(ffprobe, ['-v', 'error', ...args, '-of', 'json'], { encoding: 'utf8' })) as { streams: Record<string, string | number>[] };
/** Samples (per channel) in a WAV: its data chunk's size over the fmt chunk's block alignment. */
const wavSamples = async (file: string) => {
  const b = await readFile(file);
  let blockAlign = 0;
  for (let i = 12; i + 8 <= b.length; ) {
    const id = b.toString('ascii', i, i + 4);
    const size = b.readUInt32LE(i + 4);
    if (id === 'fmt ') blockAlign = b.readUInt16LE(i + 8 + 12);
    if (id === 'data') {
      if (!blockAlign) throw new Error(`${file} has no fmt chunk before its data`);
      return size / blockAlign;
    }
    i += 8 + size + (size & 1);
  }
  throw new Error(`${file} has no data chunk`);
};
/** A file's sample peak in dBFS (astats over all channels). */
const samplePeakDb = (file: string) => {
  const err = spawnSync(ffmpeg, ['-hide_banner', '-nostats', '-i', file, '-af', 'astats=measure_perchannel=none:measure_overall=Peak_level', '-f', 'null', '-'], { encoding: 'utf8' }).stderr;
  const m = /Peak level dB: (-?[\d.]+|-?inf)/.exec(err);
  if (!m) throw new Error(`astats printed no peak for ${file}`);
  return Number(m[1]);
};

/** Frame indices (in decode order, one per frame) whose picture is nearly white: the flash markers. */
const flashFrames = (file: string) => {
  const raw = execFileSync(ffmpeg, ['-v', 'error', '-i', file, '-map', '0:v:0', '-fps_mode', 'passthrough', '-vf', 'scale=32:18,format=gray', '-f', 'rawvideo', '-'], { maxBuffer: 1 << 28 });
  const size = 32 * 18;
  const out: number[] = [];
  for (let f = 0; f * size < raw.length; f++) {
    let sum = 0;
    for (let i = f * size; i < (f + 1) * size; i++) sum += raw[i]!;
    if (sum / size > 200) out.push(f);
  }
  return out;
};
/** Sample indices (48 kHz) where a beep marker starts: above 0.3 after at least 0.1 s below it. */
const beepSamples = (file: string) => {
  const raw = execFileSync(ffmpeg, ['-v', 'error', '-i', file, '-map', '0:a:0', '-ac', '1', '-ar', '48000', '-f', 'f32le', '-'], { maxBuffer: 1 << 28 });
  const pcm = new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4);
  const out: number[] = [];
  let last = -Infinity;
  for (let i = 0; i < pcm.length; i++) {
    if (Math.abs(pcm[i]!) <= 0.3) continue;
    if (i - last > 4800) out.push(i);
    last = i;
  }
  return out;
};
/** A white frame at each of `frames` (a drawbox enable expression). */
const flashAt = (frames: number[]) => `drawbox=c=white:t=fill:enable='${frames.map((n) => `eq(n,${n})`).join('+')}'`;
/** A 1 kHz beep a frame long at each of `secs`. */
const beepAt = (secs: number[]) => `0.6*sin(2*PI*1000*t)*(${secs.map((t) => `between(t,${t},${t + 1 / 30})`).join('+')})`;

/** A clip of exactly `frames` frames, its sound running on to its own length. */
const makeClip = (c: Clip, out: string) => {
  const black = c.black ? `,drawbox=c=black:t=fill:enable='between(n,${c.black[0]},${c.black[1]})'` : '';
  execFileSync(ffmpeg, [
    '-v', 'error', '-y',
    '-f', 'lavfi', '-i', `testsrc=size=320x180:rate=30:duration=${((c.frames - 0.5) / 30).toFixed(4)}${black}`,
    '-f', 'lavfi', '-i', `aevalsrc='${c.tone}':s=48000:c=stereo:d=${c.toneSec}`,
    '-map', '0:v', '-map', '1:a',
    '-c:v', 'libx264', '-profile:v', 'high', '-level:v', c.level, '-x264-params', c.x264, '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '128k', '-ar', '48000', '-ac', '2',
    out,
  ]);
};

interface Assembly {
  segments: NormalisedSegment[];
  video: string;
  audio: string;
  master: string;
  mastered: Awaited<ReturnType<typeof masterLoudness>>;
  /** What ffmpeg warned about while joining the pictures and the sounds. */
  warnings: string[];
}

/** §8.2–§8.3 on the clip files into `work`: normalise, join, master, mux. */
const assembleFiles = async (files: { path: string; name: string }[], work: string): Promise<Assembly> => {
  const segments: NormalisedSegment[] = [];
  for (const f of files) segments.push(await normaliseSegment(f.path, work, { name: f.name, target: SMALL }));
  const video = await concatFiles(
    segments.map((s) => ({ path: s.ts, durationSec: s.frames / SMALL.fps })),
    join(work, 'video.txt'),
    join(work, 'video.ts'),
  );
  const audio = await concatFiles(
    segments.map((s) => ({ path: s.wav })),
    join(work, 'audio.txt'),
    join(work, 'audio.wav'),
  );
  const mastered = await masterLoudness(audio.out, join(work, 'master.m4a'));
  const master = await muxMaster(video.out, mastered.out, join(work, 'master.mp4'));
  return { segments, video: video.out, audio: audio.out, master, mastered, warnings: [...video.warnings, ...audio.warnings] };
};
const assemble = (work: string) => assembleFiles(CLIPS.map((c) => ({ path: join(dir, `${c.name}.mp4`), name: c.name })), work);

let first: Assembly;
const timeline = () => segmentTimeline(CLIPS.map((c, i) => ({ segmentKey: c.segmentKey, role: c.role, frames: first.segments[i]!.frames })));

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'docengine-episode-int-'));
  for (const c of CLIPS) makeClip(c, join(dir, `${c.name}.mp4`));
  first = await assemble(join(dir, 'work-1'));
}, 120_000);

afterAll(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

describe('episode assembly on ffmpeg', () => {
  it('stream-copies clips whose encoder headers differ into one TS that decodes cleanly', async () => {
    expect(first.segments.map((s) => [s.video, s.frames])).toEqual([
      ['copy', 90],
      ['copy', 120],
      ['copy', 91],
    ]);
    // The headers really differ: each TS carries its own level.
    expect(first.segments.map((s) => probeJson(['-select_streams', 'v:0', '-show_entries', 'stream=level', s.ts]).streams[0]!.level)).toEqual([21, 30, 40]);
    expect(await countFrames(first.video)).toBe(301);
    // Decoding agrees with the packet count, and nothing in the joined stream is an error.
    expect(probeJson(['-select_streams', 'v:0', '-count_frames', '-show_entries', 'stream=nb_read_frames', first.video]).streams[0]!.nb_read_frames).toBe('301');
    expect(spawnSync(ffmpeg, ['-v', 'error', '-i', first.video, '-f', 'null', '-'], { encoding: 'utf8' }).stderr).toBe('');
  });

  it('makes the sound sample-exact: every segment frames × 1600 samples, the join their sum', async () => {
    // The tones were shorter or longer than their pictures; each was padded or cut to it.
    expect(first.segments.map((s) => s.audioSec)).toEqual([expect.closeTo(2.95, 1), expect.closeTo(4.2, 1), expect.closeTo(3.1, 1)]);
    for (const s of first.segments) expect(await wavSamples(s.wav)).toBe(s.frames * 1600);
    expect(await wavSamples(first.audio)).toBe(301 * 1600);
    expect(segmentClock(first.segments.map((s) => s.frames))).toMatchObject({ offsetsMs: [0, 3000, 7000], totalMs: 10_033 });
  });

  it('joins files named by relative paths, whatever directory the list is written to', async () => {
    const { out } = await concatFiles(
      first.segments.map((s) => ({ path: relative(process.cwd(), s.wav) })),
      join(dir, 'lists', 'deep', 'audio.txt'),
      join(dir, 'relative-audio.wav'),
    );
    expect(await wavSamples(out)).toBe(301 * 1600);
  });

  it('joins with no warning from ffmpeg (no timestamp patched at a join)', () => {
    expect(first.warnings).toEqual([]);
  });

  it('keeps every part in step across the joins of §7.7 fades: each flash and its beep land on the same master frame', { timeout: 60_000 }, async () => {
    // A connective part (6-frame fade in, 8-frame dip to black), a story (400 ms fades) and another connective part,
    // each with a white flash and a beep at one moment inside it, over a quiet bed.
    const parts = [
      { name: 'intro', frames: 75, flash: 30, fades: 'fade=t=in:s=0:n=6,fade=t=out:s=67:n=8' },
      { name: 'story', frames: 120, flash: 60, fades: 'fade=t=in:st=0:d=0.4,fade=t=out:st=3.6:d=0.4' },
      { name: 'outro', frames: 75, flash: 45, fades: 'fade=t=in:s=0:n=6,fade=t=out:s=67:n=8' },
    ];
    const work = join(dir, 'work-fades');
    await mkdir(work, { recursive: true });
    const files = parts.map((p) => {
      const path = join(work, `${p.name}.mp4`);
      execFileSync(ffmpeg, [
        '-v', 'error', '-y',
        '-f', 'lavfi', '-i', `testsrc=size=320x180:rate=30:duration=${(p.frames / 30).toFixed(4)},${flashAt([p.flash])},${p.fades}`,
        '-f', 'lavfi', '-i', `aevalsrc='0.02*sin(2*PI*300*t)+${beepAt([p.flash / 30])}':s=48000:c=stereo:d=${(p.frames / 30).toFixed(4)}`,
        '-c:v', 'libx264', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', path,
      ]);
      return { path, name: p.name };
    });
    const a = await assembleFiles(files, work);
    expect(a.warnings).toEqual([]);
    expect(a.segments.map((s) => [s.video, s.frames])).toEqual([['copy', 75], ['copy', 120], ['copy', 75]]);
    // Master frames 30, 75 + 60 and 195 + 45; the beeps on the same frames (to within one), in the joined WAV and in
    // the encoded master.
    const expected = [30, 135, 240];
    expect(flashFrames(a.master)).toEqual(expected);
    for (const file of [a.audio, a.master]) {
      const beeps = beepSamples(file);
      expect(beeps).toHaveLength(3);
      beeps.forEach((b, i) => expect(Math.abs(b - expected[i]! * 1600)).toBeLessThanOrEqual(1600));
    }
  });

  it('masters the joined sound to −14 LUFS within 0.3 LU, under the true-peak ceiling, and muxes the target stream', async () => {
    const m = first.mastered;
    expect(m.ok).toBe(true);
    expect(m.problems).toEqual([]);
    expect(m.passes).toBeLessThanOrEqual(2);
    expect(Math.abs(m.loudness.integratedLufs - -14)).toBeLessThanOrEqual(0.3);
    // About 2 dB went on, which would have taken the click (already over the ceiling) to about +1.5 dBTP.
    expect(m.gainDb).toBeGreaterThan(1.5);
    expect(m.input.truePeakDb).toBeGreaterThan(-1);
    expect(m.loudness.truePeakDb).toBeLessThanOrEqual(-1);

    const probe = await probeVideo(first.master, { width: 320, height: 180, durationMs: 10_033 });
    expect(probe.check).toEqual({ ok: true, problems: [] });
    expect(probe).toMatchObject({ videoCodec: 'h264', videoProfile: 'High', pixFmt: 'yuv420p', fps: 30, sar: '1:1', audioCodec: 'aac', sampleRate: 48_000, audioChannels: 2 });
    // Picture and sound end together (within a frame).
    expect(Math.abs(probe.videoDurationSec! - probe.audioDurationSec!)).toBeLessThanOrEqual(1 / 30);
    expect(probeJson(['-select_streams', 'v:0', '-show_entries', 'stream=time_base', first.master]).streams[0]!.time_base).toBe('1/15360');
  });

  it('keeps a sound that peaks over full scale whole in the segment WAV (float), for the master limiter to catch', async () => {
    // A decoded segment can peak over full scale where the AAC encoder overshoots a transient; a lossless 1.4 stands in.
    const hot = join(dir, 'hot.wav');
    execFileSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', `aevalsrc='1.4*sin(2*PI*440*t)':s=48000:c=stereo:d=1`, '-c:a', 'pcm_f32le', hot]);
    const wav = join(dir, 'hot.segment.wav');
    execFileSync(ffmpeg, wavArgs(hot, wav, { samples: 30 * 1600, audioSec: 1 }));
    expect(probeJson(['-show_entries', 'stream=codec_name', wav]).streams[0]!.codec_name).toBe('pcm_f32le');
    expect(await wavSamples(wav)).toBe(30 * 1600);
    // 1.4 is about +2.9 dBFS: 16-bit PCM would have clipped it at 0.
    expect(samplePeakDb(wav)).toBeGreaterThan(2.5);
    expect(first.segments.every((s) => probeJson(['-show_entries', 'stream=codec_name', s.wav]).streams[0]!.codec_name === 'pcm_f32le')).toBe(true);
  });

  it('brings a percussive sound whose AAC encode overshoots the ceiling under it, still on target', { timeout: 60_000 }, async () => {
    // A segment's sound as the render mixes it (−14 LUFS, limiter at −1 dBTP): speech-like noise and a drum hit
    // (a decaying burst of noise, different in each channel) every 1.3 s. The encoder overshoots the hits.
    const work = join(dir, 'work-drums');
    await mkdir(work, { recursive: true });
    const narration = join(work, 'narration.wav');
    execFileSync(ffmpeg, [
      '-v', 'error', '-y',
      '-f', 'lavfi', '-i', `anoisesrc=color=pink:amplitude=0.5:seed=3:sample_rate=48000:duration=10,highpass=f=120,lowpass=f=5000,volume='0.35+0.65*abs(sin(2*PI*2.1*t))':eval=frame,aformat=channel_layouts=stereo`,
      '-f', 'lavfi', '-i', `aevalsrc='0.9*exp(-mod(t,1.3)*25)*(random(0)*2-1)':s=48000:c=stereo:d=10`,
      '-filter_complex', '[0:a][1:a]amix=inputs=2:normalize=0', '-c:a', 'pcm_f32le', narration,
    ]);
    const segment = await mixAudio({ narration, out: join(work, 'segment.m4a'), durationMs: 10_000 });
    expect(segment.loudness.truePeakDb).toBeGreaterThan(-1);
    const wav = join(work, 'segment.wav');
    execFileSync(ffmpeg, wavArgs(segment.out, wav, { samples: samplesForFrames(300) }));
    const m = await masterLoudness(wav, join(work, 'master.m4a'));
    expect(m.loudness.truePeakDb).toBeLessThanOrEqual(-1);
    // QA's meter on the encoded master agrees: no true-peak finding.
    const qa = parseEbur128(spawnSync(ffmpeg, ['-hide_banner', '-nostats', '-i', m.out, '-af', 'ebur128=peak=true', '-f', 'null', '-'], { encoding: 'utf8' }).stderr);
    expect(qa.truePeakDb).toBeLessThanOrEqual(-1);
    expect(Math.abs(m.loudness.integratedLufs - -14)).toBeLessThanOrEqual(0.3);
    expect(m).toMatchObject({ ok: true, problems: [] });
    // It took the limiter down from the ceiling, over more than one pass.
    expect(m.passes).toBeGreaterThan(1);
    expect(m.ceilingDb).toBeLessThan(-1);
  });

  it('says so, and how, when the master cannot reach its target', async () => {
    // A millisecond click a second between digital silence: gain cannot lift silence and the limiter holds the
    // clicks, so the loudness stays near −28 LUFS whatever the gain.
    const clicks = join(dir, 'clicks.wav');
    execFileSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', `aevalsrc='0.9*lt(mod(t,1),0.001)*sin(2*PI*1000*t)':s=48000:c=stereo:d=3`, '-c:a', 'pcm_f32le', clicks]);
    const m = await masterLoudness(clicks, join(dir, 'work-clicks', 'master.m4a'));
    expect(m.ok).toBe(false);
    expect(m.passes).toBe(4);
    expect(m.problems[0]).toMatch(/^loudness -\d+(\.\d+)? LUFS, \d+(\.\d+)? LU from the -14 LUFS target \(tolerance 0\.3 LU\)$/);
  });

  it('the one-pass detector finds the 2 s of black and agrees on the loudness', async () => {
    const d = await detectMaster(first.master, 10_033);
    // The story's frames 30–89 are the master's 4.0–6.0 s.
    expect(d.black).toHaveLength(1);
    expect(Math.abs(d.black[0]!.startMs - 4000)).toBeLessThanOrEqual(34);
    expect(Math.abs(d.black[0]!.endMs - 6000)).toBeLessThanOrEqual(34);
    expect(d.freeze).toEqual([]);
    expect(d.silence).toEqual([]);
    expect(Math.abs(d.loudness!.integratedLufs - -14)).toBeLessThanOrEqual(0.3);
    const findings = assessDetections(d, timeline());
    expect(findings.map((f) => [f.check, f.severity, f.segmentKey])).toEqual([['black', 'blocking', 'S1']]);
  });

  it('captions and chapters run on the segment clock; SRT and VTT match the golden files', async () => {
    const segs = timeline();
    const cues = episodeCues(segs.map((s, i) => ({ startMs: s.startMs, durationMs: s.durationMs, narrationOffsetMs: NARRATION[i]!.offsetMs, words: wordsOf(NARRATION[i]!.text) })));
    await expect(toSrt(cues)).toMatchFileSnapshot('./fixtures/episode.srt');
    await expect(toVtt(cues)).toMatchFileSnapshot('./fixtures/episode.vtt');
    // No cue outlasts its segment or the master.
    expect(Math.max(...cues.map((c) => c.endMs))).toBeLessThanOrEqual(10_033);
    expect(episodeChapters(segs, { S1: 'The tulip that cost a house' })).toEqual([
      { startMs: 0, title: 'Introduction', segmentKey: 'INTRO' },
      { startMs: 3000, title: 'The tulip that cost a house', segmentKey: 'S1' },
      { startMs: 7000, title: 'Conclusion', segmentKey: 'CONCLUSION' },
    ]);
  });

  it('samples frames of the master into a labelled contact sheet; a frame inside the black is black', async () => {
    const samples = sampleFrameTimes(timeline());
    // Joins at frames 90 and 210, each sampled 15 frames (0.5 s) out on both sides.
    expect(samples.map((s) => s.frame)).toEqual([30, 60, 75, 105, 150, 195, 225, 240, 270]);
    const frames = await extractFrames(first.master, samples, join(dir, 'frames'));
    const mean = async (file: string) => (await sharp(file).greyscale().stats()).channels[0]!.mean;
    expect(await mean(frames.find((f) => f.frame === 150)!.file)).toBeLessThan(25);
    expect(await mean(frames.find((f) => f.frame === 75)!.file)).toBeGreaterThan(60);
    expect((await sharp(frames[0]!.file).metadata()).width).toBe(640);
    const [sheet, ...rest] = await contactSheets(frames.map((f) => ({ image: f.file, label: frameLabel(f) })));
    expect(rest).toEqual([]);
    expect([sheet!.width, sheet!.height]).toEqual([1920, 1200]);
    expect(sheet!.labels).toEqual(['INTRO @ 00:01', 'INTRO @ 00:02', 'INTRO @ 00:02', 'S1 @ 00:03', 'S1 @ 00:05', 'S1 @ 00:06', 'CONCLUSION @ 00:07', 'CONCLUSION @ 00:08', 'CONCLUSION @ 00:09']);
  });

  it('seeks to exactly the frame asked for, on both sides of a join', async () => {
    // A ramp: every frame a different flat grey (luma 16 + 3n), B-frames and one keyframe.
    const ramp = join(dir, 'ramp.mp4');
    execFileSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', "nullsrc=s=64x36:r=30,geq=lum='16+3*N':cb=128:cr=128", '-frames:v', '60', '-c:v', 'libx264', '-crf', '4', '-pix_fmt', 'yuv420p', ramp]);
    const sampled = sampleFrameTimes([
      { segmentKey: 'A', role: 'INTRO', startMs: 0, durationMs: 1000 },
      { segmentKey: 'B', role: 'STORY', startMs: 1000, durationMs: 1000 },
    ]);
    expect(sampled.map((s) => [s.frame, s.kind])).toEqual([
      [10, 'third'],
      [15, 'before-join'],
      [20, 'third'],
      [45, 'after-join'],
    ]);
    // The frames right at the join too (no longer sampled, but a seek there must still be exact).
    const at = (frame: number, segmentKey: string) => ({ segmentKey, kind: 'interval' as const, frame, atMs: Math.round((frame * 1000) / 30), seekSec: +((frame - 0.5) / 30).toFixed(3) });
    const samples = [...sampled.slice(0, 3), at(29, 'A'), at(30, 'B'), ...sampled.slice(3)];
    const pixels = async (file: string) => sharp(file).raw().toBuffer();
    /** Frame n by its index, decoding from the start: the reference. */
    const picked = async (n: number) => {
      const file = join(dir, `ramp-pick-${n}.png`);
      execFileSync(ffmpeg, ['-v', 'error', '-y', '-i', ramp, '-vf', `select=eq(n\\,${n}),scale=640:-2`, '-frames:v', '1', file]);
      return pixels(file);
    };
    const seeked = await extractFrames(ramp, samples, join(dir, 'ramp-frames'));
    for (const s of seeked) expect((await pixels(s.file)).equals(await picked(s.frame)), `frame ${s.frame}`).toBe(true);
    // Neighbouring frames differ, so the match is the frame and not its neighbour.
    expect(seeked[4]!.frame).toBe(30);
    expect((await pixels(seeked[4]!.file)).equals(await picked(29))).toBe(false);
  });

  it('a frame past the end fails the extraction instead of resolving without a file; no ffmpeg starts after a failure', async () => {
    // A wrapper that logs every start, so the test can count them, and holds every extraction but the failing one
    // for 0.3 s, so the failure comes while the other worker's first extraction is still running.
    const log = join(dir, 'ffmpeg-starts.log');
    const wrapper = join(dir, 'ffmpeg-wrapper.sh');
    await writeFile(wrapper, `#!/bin/sh\necho start >> '${log}'\ncase "$*" in *' 9999.000 '*) ;; *) sleep 0.3 ;; esac\nexec '${ffmpeg}' "$@"\n`);
    await chmod(wrapper, 0o755);
    const at = (frame: number, seekSec: number) => ({ segmentKey: 'X', kind: 'interval' as const, frame, atMs: Math.round(seekSec * 1000), seekSec });
    const samples = [at(99_999, 9999), ...Array.from({ length: 31 }, (_, i) => at(1 + i, 0.5 + i * 0.25))];
    const saved = process.env.FFMPEG_PATH;
    process.env.FFMPEG_PATH = wrapper;
    try {
      // A stale file from an earlier run must not pass for the missing frame.
      await mkdir(join(dir, 'past-end'), { recursive: true });
      await writeFile(join(dir, 'past-end', '099999.png'), 'stale');
      await expect(extractFrames(first.master, samples, join(dir, 'past-end'), { concurrency: 2 })).rejects.toThrow(/no frame 99999 .*9999\.000 s/);
    } finally {
      if (saved === undefined) delete process.env.FFMPEG_PATH;
      else process.env.FFMPEG_PATH = saved;
    }
    // Two workers: the failing frame and the one other in flight, then nothing more.
    const starts = (await readFile(log, 'utf8')).trim().split('\n').length;
    expect(starts).toBe(2);
  });

  it('a clip off the target stream is re-encoded to it', async () => {
    const odd = join(dir, 'odd.mp4');
    execFileSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=352x198:rate=25', '-f', 'lavfi', '-i', 'sine=frequency=500:sample_rate=44100:duration=2', '-frames:v', '50', '-c:v', 'libx264', '-profile:v', 'main', '-pix_fmt', 'yuv420p', '-c:a', 'aac', odd]);
    const s = await normaliseSegment(odd, join(dir, 'work-odd'), { target: SMALL });
    expect(s.video).toBe('reencode');
    expect(s.reasons).toEqual(['profile Main, expected High', 'size 352x198, expected 320x180', '25 fps, expected 30']);
    const ts = probeJson(['-select_streams', 'v:0', '-show_entries', 'stream=profile,width,height,pix_fmt,r_frame_rate,sample_aspect_ratio', s.ts]).streams[0]!;
    expect(ts).toMatchObject({ profile: 'High', width: 320, height: 180, pix_fmt: 'yuv420p', r_frame_rate: '30/1', sample_aspect_ratio: '1:1' });
    expect(Math.abs(s.frames - 60)).toBeLessThanOrEqual(1);
    expect(await wavSamples(s.wav)).toBe(s.frames * 1600);
  });

  it('re-encodes non-square pixels at their display shape, filling the frame, and tags the picture BT.709', async () => {
    // 240×180 at SAR 4:3 displays as 320×180: square, it fills the small target with no bars.
    const anamorphic = join(dir, 'anamorphic.mp4');
    execFileSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x808080:size=240x180:rate=30:duration=1,setsar=4/3', '-c:v', 'libx264', '-profile:v', 'high', '-pix_fmt', 'yuv420p', anamorphic]);
    const s = await normaliseSegment(anamorphic, join(dir, 'work-anamorphic'), { target: SMALL });
    expect(s.reasons).toEqual(['size 240x180, expected 320x180', 'sample aspect ratio 4:3, expected 1:1']);
    const gray = execFileSync(ffmpeg, ['-v', 'error', '-i', s.ts, '-frames:v', '1', '-vf', 'scale=32:18,format=gray', '-f', 'rawvideo', '-']);
    const column = (x: number) => Array.from({ length: 18 }, (_, y) => gray[y * 32 + x]!).reduce((a, b) => a + b, 0) / 18;
    // Edge to edge, not pillarboxed (a 240-wide picture fitted as is would leave 40 black columns each side).
    expect(column(0)).toBeGreaterThan(100);
    expect(column(31)).toBeGreaterThan(100);
    expect(probeJson(['-select_streams', 'v:0', '-show_entries', 'stream=color_space,color_transfer,color_primaries,color_range,sample_aspect_ratio', s.ts]).streams[0]).toMatchObject({
      color_space: 'bt709',
      color_transfer: 'bt709',
      color_primaries: 'bt709',
      color_range: 'tv',
      sample_aspect_ratio: '1:1',
    });
  });

  it('re-encodes a stream-copy cut to the frames that play (its edit list hides pre-roll a TS copy would keep), in step with its sound', async () => {
    // A 13 s render with keyframes every 5 s, flashes and beeps at 8.0 s and 11.0 s, cut by stream copy from 7.3 s for
    // 5 s: the cut's packets start at the keyframe at 5.0 s, its 2.3 s of pre-roll hidden by an edit list.
    const work = join(dir, 'work-cut');
    await mkdir(work, { recursive: true });
    const render = join(work, 'render.mp4');
    execFileSync(ffmpeg, [
      '-v', 'error', '-y',
      '-f', 'lavfi', '-i', `testsrc=size=320x180:rate=30:duration=13,${flashAt([240, 330])}`,
      '-f', 'lavfi', '-i', `aevalsrc='${beepAt([8, 11])}':s=48000:c=stereo:d=13`,
      '-c:v', 'libx264', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-x264-params', 'keyint=150:min-keyint=150:scenecut=0',
      '-c:a', 'aac', '-b:a', '192k', render,
    ]);
    const cut = join(work, 'cut.mp4');
    execFileSync(ffmpeg, ['-v', 'error', '-y', '-ss', '7.3', '-i', render, '-t', '5', '-c', 'copy', cut]);
    const s = await normaliseSegment(cut, work, { name: 'cut', target: SMALL });
    expect(s.video).toBe('reencode');
    // The copy cut ends at a packet: the edit list plays 5.067 s, 152 frames; the TS would have kept all 221.
    expect(s.reasons).toEqual([expect.stringMatching(/^221 frames in the stream but 152 in its 5\.06\d+ s at 30 fps/)]);
    expect(s.frames).toBe(152);
    // The flashes at 0.7 s and 3.7 s into the cut: frames 21 and 111, and the beeps with them.
    expect(flashFrames(s.ts)).toEqual([21, 111]);
    const beeps = beepSamples(s.wav);
    expect(beeps).toHaveLength(2);
    expect(Math.abs(beeps[0]! - 21 * 1600)).toBeLessThanOrEqual(1600);
    expect(Math.abs(beeps[1]! - 111 * 1600)).toBeLessThanOrEqual(1600);
  });

  it('starts the sound where it starts against the picture: a track 0.3 s late stays 0.3 s in, one 0.3 s early is cut', async () => {
    // As played, the beep (1.7 s into its track, which starts 0.3 s late) is heard with the flash at frame 60 (2.0 s).
    const work = join(dir, 'work-late');
    await mkdir(work, { recursive: true });
    const picture = join(work, 'picture.mp4');
    const sound = join(work, 'sound.m4a');
    execFileSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', `testsrc=size=320x180:rate=30:duration=4,${flashAt([60])}`, '-c:v', 'libx264', '-profile:v', 'high', '-pix_fmt', 'yuv420p', picture]);
    execFileSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', `aevalsrc='${beepAt([1.7])}':s=48000:c=stereo:d=3.7`, '-c:a', 'aac', '-b:a', '192k', sound]);
    const late = join(work, 'late.mp4');
    execFileSync(ffmpeg, ['-v', 'error', '-y', '-i', picture, '-itsoffset', '0.3', '-i', sound, '-map', '0:v', '-map', '1:a', '-c', 'copy', late]);
    expect(flashFrames(late)).toEqual([60]);
    const s = await normaliseSegment(late, work, { name: 'late', target: SMALL });
    expect(flashFrames(s.ts)).toEqual([60]);
    const beeps = beepSamples(s.wav);
    expect(beeps).toHaveLength(1);
    expect(Math.abs(beeps[0]! - 60 * 1600)).toBeLessThanOrEqual(1600);
    expect(s.frames).toBe(120);
    expect(await wavSamples(s.wav)).toBe(120 * 1600);
    expect(s.soundOffsetSec).toBeGreaterThan(0.25);

    // The other way round: the picture 0.3 s late, the beep 2.3 s into the sound, heard with the flash. The WAV
    // starts 0.3 s into the sound, at the first frame.
    const sound2 = join(work, 'sound2.m4a');
    execFileSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', `aevalsrc='${beepAt([2.3])}':s=48000:c=stereo:d=4.3`, '-c:a', 'aac', '-b:a', '192k', sound2]);
    const lateVideo = join(work, 'late-video.mp4');
    execFileSync(ffmpeg, ['-v', 'error', '-y', '-itsoffset', '0.3', '-i', picture, '-i', sound2, '-map', '0:v', '-map', '1:a', '-c', 'copy', lateVideo]);
    const v = await normaliseSegment(lateVideo, work, { name: 'late-video', target: SMALL });
    expect(flashFrames(v.ts)).toEqual([60]);
    const beeps2 = beepSamples(v.wav);
    expect(beeps2).toHaveLength(1);
    expect(Math.abs(beeps2[0]! - 60 * 1600)).toBeLessThanOrEqual(1600);
    expect(v.soundOffsetSec).toBeLessThan(-0.25);
  });

  it('re-encodes a variable frame rate that probes as 30/1 to constant 30 fps, flash and beep still together', async () => {
    // Every tenth frame dropped from 6 s at 30 fps, timestamps kept: 162 frames, avg 27 fps, r_frame_rate 30/1.
    const work = join(dir, 'work-vfr');
    await mkdir(work, { recursive: true });
    const vfr = join(work, 'vfr.mp4');
    execFileSync(ffmpeg, [
      '-v', 'error', '-y',
      '-f', 'lavfi', '-i', `testsrc=size=320x180:rate=30:duration=6,${flashAt([150])},select='not(eq(mod(n\\,10)\\,5))'`,
      '-f', 'lavfi', '-i', `aevalsrc='${beepAt([5])}':s=48000:c=stereo:d=6`,
      '-fps_mode', 'passthrough', '-c:v', 'libx264', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', vfr,
    ]);
    const s = await normaliseSegment(vfr, work, { name: 'vfr', target: SMALL });
    expect(s.video).toBe('reencode');
    expect(s.reasons).toEqual([expect.stringMatching(/^162 frames in the stream but 180 in its 6 s at 30 fps/)]);
    expect(s.frames).toBe(180);
    expect(flashFrames(s.ts)).toEqual([150]);
    const beeps = beepSamples(s.wav);
    expect(Math.abs(beeps[0]! - 150 * 1600)).toBeLessThanOrEqual(1600);
  });

  it('a second run from the same inputs makes the same bytes', { timeout: 60_000 }, async () => {
    const second = await assemble(join(dir, 'work-2'));
    for (const key of ['video', 'audio', 'master'] as const) expect(await sha256(second[key])).toBe(await sha256(first[key]));
    expect(await sha256(second.mastered.out)).toBe(await sha256(first.mastered.out));
  });
});
