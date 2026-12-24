import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ffmpegBin, ffprobeBin, probeVideo, run, RUN_BACKSTOP_MS, spawnWithin } from '../mix.ts';
import { episodeChapters, episodeCues, toSrt, toVtt } from '../subtitles.ts';
import { concatFiles, masterLoudness, muxMaster } from './concat.ts';
import { assessDetections, detectMaster, scanFile } from './detect.ts';
import { assessFrames, unplannedFrames } from './frame-scan.ts';
import { contactSheets, extractFrames, frameLabel, sampleFrameTimes } from './frames.ts';
import { countFrames, normaliseSegment, type NormalisedSegment, segmentTimeline, type SegmentRole, TARGET_STREAM } from './normalise.ts';

/**
 * The episode media chain on this machine's ffmpeg, end to end, in a few
 * seconds: three small generated parts with the §7.7 fades (a white flash
 * and a beep at one moment inside each) are normalised (two stream-copied,
 * one re-encoded), joined, mastered, muxed, run through the detectors,
 * scanned frame by frame as a finished story file is (KI-897), sampled
 * into frames and a contact sheet, and captioned. Each check says
 * pass or fail and what it saw. Made for the release step: it never throws,
 * removes its files and gives up after `timeoutMs`.
 */

export interface SelfTestCheck {
  name: string;
  ok: boolean;
  detail: string;
}

export interface EpisodeMediaSelfTest {
  ok: boolean;
  /** `ffmpeg -version`'s version, e.g. "5.1.9-0+deb12u1" (null when ffmpeg did not answer). */
  ffmpegVersion: string | null;
  ms: number;
  checks: SelfTestCheck[];
}

/** The checks in order; after a failure the rest are reported as not run. */
export const SELF_TEST_CHECKS = ['ffmpeg', 'test parts', 'normalise', 'join', 'master loudness', 'mux', 'joins frame-exact', 'detectors', 'file scan', 'frames', 'captions'] as const;

const SIZE = { width: 320, height: 180 };
const TARGET = { ...TARGET_STREAM.video, ...SIZE };
const FPS = TARGET.fps;

interface Part {
  name: string;
  segmentKey: string;
  role: SegmentRole;
  frames: number;
  /** The frame (in the part) of its white flash and beep. */
  flash: number;
  /** The picture's fades (§7.7: a connective part fades in over 6 frames and dips to black over 8; a story fades 0.4 s). */
  fades: string;
  /** Encoded off the target (Main, not High), so it is re-encoded. */
  profile: 'high' | 'main';
  words: string;
}

const PARTS: Part[] = [
  { name: 'intro', segmentKey: 'INTRO', role: 'INTRO', frames: 75, flash: 30, fades: 'fade=t=in:s=0:n=6,fade=t=out:s=67:n=8', profile: 'high', words: 'Three stories about money that vanished.' },
  { name: 'story', segmentKey: 'S1', role: 'STORY', frames: 120, flash: 60, fades: 'fade=t=in:st=0:d=0.4,fade=t=out:st=3.6:d=0.4', profile: 'high', words: 'In the winter of 1636 one tulip bulb cost more than a house.' },
  { name: 'outro', segmentKey: 'CONCLUSION', role: 'CONCLUSION', frames: 75, flash: 45, fades: 'fade=t=in:s=0:n=6,fade=t=out:s=67:n=8', profile: 'main', words: 'Which one was true? Tell us below.' },
];
const TOTAL_FRAMES = PARTS.reduce((n, p) => n + p.frames, 0);
const SAMPLES_PER_FRAME = TARGET_STREAM.audio.sampleRate / FPS;
/** Where each flash lands on the master. */
const FLASHES = PARTS.map((p, i) => PARTS.slice(0, i).reduce((n, q) => n + q.frames, 0) + p.flash);
/** A beep stands above this (the tone bed stays well under it, gain included). */
const BEEP_LEVEL = 0.35;

/** A part of exactly `frames` frames at the target, its flash and beep at `flash`, under a steady tone near −16 LUFS. */
const partArgs = (p: Part, out: string) => {
  const sec = (p.frames / FPS).toFixed(4);
  const beepAt = p.flash / FPS;
  return [
    '-v', 'error', '-y',
    '-f', 'lavfi', '-i', `testsrc=size=${SIZE.width}x${SIZE.height}:rate=${FPS}:duration=${sec},drawbox=c=white:t=fill:enable='eq(n,${p.flash})',${p.fades}`,
    '-f', 'lavfi', '-i', `aevalsrc='0.15*sin(2*PI*440*t)+0.35*sin(2*PI*1000*t)*between(t,${beepAt.toFixed(4)},${(beepAt + 1 / FPS).toFixed(4)})':s=48000:c=stereo:d=${sec}`,
    '-c:v', 'libx264', '-profile:v', p.profile, '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '192k',
    out,
  ];
};

/** ffmpeg's raw output (bytes on stdout). Exported for its test: it is stopped as every run of this package is. */
export const rawOutput = (args: readonly string[], signal: AbortSignal) =>
  new Promise<Buffer>((resolve, reject) => {
    const { child, ended, done } = spawnWithin(ffmpegBin(), args, signal, RUN_BACKSTOP_MS, 'checking the video tools');
    const out: Buffer[] = [];
    let stderr = '';
    child.stdout.on('data', (d: Buffer) => out.push(d));
    child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
    child.on('error', (err) => reject(ended(err)));
    child.on('close', (code) => {
      if (code !== 0) return reject(ended(new Error(`ffmpeg exited with ${code}: ${stderr.trim().split('\n').slice(-3).join(' ')}`)));
      done();
      resolve(Buffer.concat(out));
    });
  });

/** The frames (decode order) whose picture is nearly white: the flashes. */
const flashFrames = async (file: string, signal: AbortSignal) => {
  const gray = await rawOutput(['-v', 'error', '-i', file, '-map', '0:v:0', '-fps_mode', 'passthrough', '-vf', 'scale=32:18,format=gray', '-f', 'rawvideo', '-'], signal);
  const size = 32 * 18;
  const out: number[] = [];
  for (let f = 0; (f + 1) * size <= gray.length; f++) {
    let sum = 0;
    for (let i = f * size; i < (f + 1) * size; i++) sum += gray[i]!;
    if (sum / size > 200) out.push(f);
  }
  return out;
};

/** The samples (48 kHz, left channel) where a beep starts: above BEEP_LEVEL after at least 0.1 s under it. */
const beepOnsets = async (file: string, signal: AbortSignal) => {
  const pcm = await rawOutput(['-v', 'error', '-i', file, '-map', '0:a:0', '-ac', '2', '-ar', '48000', '-f', 'f32le', '-'], signal);
  const out: number[] = [];
  let last = -Infinity;
  for (let i = 0; (i + 1) * 8 <= pcm.length; i++) {
    if (Math.abs(pcm.readFloatLE(i * 8)) <= BEEP_LEVEL) continue;
    if (i - last > 4800) out.push(i);
    last = i;
  }
  return out;
};

/** Samples (per channel) in a WAV: its data chunk's size over the fmt chunk's block alignment. */
const wavSamples = async (file: string) => {
  const b = await readFile(file);
  let blockAlign = 0;
  for (let i = 12; i + 8 <= b.length; ) {
    const id = b.toString('ascii', i, i + 4);
    const size = b.readUInt32LE(i + 4);
    if (id === 'fmt ') blockAlign = b.readUInt16LE(i + 8 + 12);
    if (id === 'data' && blockAlign) return size / blockAlign;
    i += 8 + size + (size & 1);
  }
  throw new Error(`${file} is not a WAV with a fmt and a data chunk`);
};

const db = (n: number) => `${n > 0 ? '+' : ''}${n.toFixed(2)}`;

/**
 * `tmpRoot` is the directory its working directory is made in (default: the
 * system's temporary directory); a test passes its own, so another process
 * running the self-test at the same time cannot be mistaken for a leftover.
 */
export async function runEpisodeMediaSelfTest(opts: { timeoutMs?: number; tmpRoot?: string } = {}): Promise<EpisodeMediaSelfTest> {
  const timeoutMs = opts.timeoutMs ?? 60_000;
  const tmpRoot = opts.tmpRoot ?? tmpdir();
  const started = performance.now();
  const signal = AbortSignal.timeout(timeoutMs);
  const checks: SelfTestCheck[] = [];
  let ffmpegVersion: string | null = null;
  let dir: string | undefined;

  /** Runs one check and records it: failed when it throws or reports a problem. */
  const check = async (name: (typeof SELF_TEST_CHECKS)[number], body: () => Promise<{ problems: string[]; detail: string }>) => {
    try {
      const { problems, detail } = await body();
      checks.push({ name, ok: problems.length === 0, detail: problems.length ? problems.join('; ') : detail });
    } catch (err) {
      const message = signal.aborted ? `gave up after ${timeoutMs / 1000} s` : err instanceof Error ? err.message : String(err);
      checks.push({ name, ok: false, detail: message.slice(0, 500) });
    }
  };

  let segments: NormalisedSegment[] = [];
  let joined = { video: '', audio: '' };
  let mastered: Awaited<ReturnType<typeof masterLoudness>> | null = null;
  let master = '';
  const timeline = () => segmentTimeline(PARTS.map((p, i) => ({ segmentKey: p.segmentKey, role: p.role, frames: segments[i]!.frames })));
  const durationMs = Math.round((TOTAL_FRAMES * 1000) / FPS);

  const steps: [(typeof SELF_TEST_CHECKS)[number], () => Promise<{ problems: string[]; detail: string }>][] = [
    [
      'ffmpeg',
      async () => {
        const version = (await run(ffmpegBin(), ['-hide_banner', '-version'], signal)).stdout.split('\n')[0] ?? '';
        ffmpegVersion = /^ffmpeg version (\S+)/.exec(version)?.[1] ?? version.trim();
        const probe = (await run(ffprobeBin(), ['-hide_banner', '-version'], signal)).stdout.split('\n')[0] ?? '';
        return { problems: [], detail: `ffmpeg ${ffmpegVersion}; ffprobe ${/^ffprobe version (\S+)/.exec(probe)?.[1] ?? probe.trim()}` };
      },
    ],
    [
      'test parts',
      async () => {
        dir = await mkdtemp(join(tmpRoot, 'episode-selftest-'));
        for (const p of PARTS) await run(ffmpegBin(), partArgs(p, join(dir, `${p.name}.mp4`)), signal);
        return { problems: [], detail: `${PARTS.length} parts of ${PARTS.map((p) => p.frames).join(', ')} frames (x264, AAC) with fades, a flash and a beep in each` };
      },
    ],
    [
      'normalise',
      async () => {
        segments = [];
        for (const p of PARTS) segments.push(await normaliseSegment(join(dir!, `${p.name}.mp4`), join(dir!, 'work'), { name: p.name, target: TARGET, signal }));
        const problems: string[] = [];
        PARTS.forEach((p, i) => {
          const s = segments[i]!;
          const expected = p.profile === 'high' ? 'copy' : 'reencode';
          if (s.video !== expected) problems.push(`${p.name}: ${s.video}, expected ${expected}${s.reasons.length ? ` (${s.reasons.join(', ')})` : ''}`);
          if (s.frames !== p.frames) problems.push(`${p.name}: ${s.frames} frames, expected ${p.frames}`);
          if (s.soundOffsetSec !== null) problems.push(`${p.name}: its sound was moved ${s.soundOffsetSec} s against the picture`);
        });
        return { problems, detail: segments.map((s, i) => `${PARTS[i]!.name} ${s.video === 'copy' ? 'copied' : 're-encoded'}, ${s.frames} frames`).join('; ') };
      },
    ],
    [
      'join',
      async () => {
        const video = await concatFiles(segments.map((s) => ({ path: s.ts, durationSec: s.frames / FPS })), join(dir!, 'video.txt'), join(dir!, 'video.ts'), signal);
        const audio = await concatFiles(segments.map((s) => ({ path: s.wav })), join(dir!, 'audio.txt'), join(dir!, 'audio.wav'), signal);
        joined = { video: video.out, audio: audio.out };
        const frames = await countFrames(video.out, signal);
        const samples = await wavSamples(audio.out);
        const problems: string[] = [];
        if (frames !== TOTAL_FRAMES) problems.push(`the joined picture has ${frames} frames, expected ${TOTAL_FRAMES}`);
        if (samples !== TOTAL_FRAMES * SAMPLES_PER_FRAME) problems.push(`the joined sound has ${samples} samples, expected ${TOTAL_FRAMES * SAMPLES_PER_FRAME}`);
        for (const w of [...video.warnings, ...audio.warnings]) problems.push(`ffmpeg warned: ${w}`);
        return { problems, detail: `${frames} frames and ${samples} samples (each part frames × ${SAMPLES_PER_FRAME}), no warning` };
      },
    ],
    [
      'master loudness',
      async () => {
        mastered = await masterLoudness(joined.audio, join(dir!, 'master.m4a'), { signal });
        const m = mastered;
        return {
          problems: m.ok ? [] : m.problems,
          detail: `${m.loudness.integratedLufs} LUFS, true peak ${m.loudness.truePeakDb} dBTP after ${m.passes} pass${m.passes === 1 ? '' : 'es'} (gain ${db(m.gainDb)} dB, limiter at ${m.ceilingDb} dBTP)`,
        };
      },
    ],
    [
      'mux',
      async () => {
        master = await muxMaster(joined.video, mastered!.out, join(dir!, 'master.mp4'), signal);
        const probe = await probeVideo(master, { ...SIZE, durationMs }, signal);
        const problems = [...(probe.check?.problems ?? [])];
        if (probe.videoProfile !== 'High' || probe.pixFmt !== 'yuv420p' || probe.fps !== FPS) problems.push(`picture ${probe.videoCodec} ${probe.videoProfile} ${probe.pixFmt} ${probe.fps} fps, expected h264 High yuv420p ${FPS} fps`);
        if (probe.audioCodec !== 'aac' || probe.sampleRate !== 48_000 || probe.audioChannels !== 2) problems.push(`sound ${probe.audioCodec} ${probe.sampleRate} Hz ${probe.audioChannels} channels, expected aac 48000 Hz stereo`);
        return { problems, detail: `h264 High yuv420p ${FPS} fps, AAC 48 kHz stereo, ${probe.durationSec.toFixed(3)} s` };
      },
    ],
    [
      'joins frame-exact',
      async () => {
        const flashes = await flashFrames(master, signal);
        const beeps = await beepOnsets(master, signal);
        const problems: string[] = [];
        if (flashes.join() !== FLASHES.join()) problems.push(`flashes at master frames ${flashes.join(', ') || 'none'}, expected ${FLASHES.join(', ')}`);
        const off = beeps.map((b, i) => (FLASHES[i] === undefined ? Infinity : Math.abs(b - FLASHES[i]! * SAMPLES_PER_FRAME)));
        if (beeps.length !== FLASHES.length || off.some((o) => o > SAMPLES_PER_FRAME)) {
          problems.push(`beeps at samples ${beeps.join(', ') || 'none'}, expected within a frame of ${FLASHES.map((f) => f * SAMPLES_PER_FRAME).join(', ')}`);
        }
        return { problems, detail: `each flash on its master frame (${FLASHES.join(', ')}), each beep within ${Math.max(...off)} samples of it` };
      },
    ],
    [
      'detectors',
      async () => {
        const d = await detectMaster(master, durationMs, signal);
        const findings = assessDetections(d, timeline());
        return {
          problems: findings.map((f) => `${f.severity} ${f.check}: ${f.detail}`),
          detail: `no finding: no black, freeze or silence across the fades and joins; ${d.loudness?.integratedLufs} LUFS, true peak ${d.loudness?.truePeakDb} dBTP`,
        };
      },
    ],
    [
      // FILECHECK-1's one decode of a finished file (KI-897), on this image's ffmpeg: every frame read, and the three
      // one-frame white flashes found where they were put. No plan is given, so the black frames of the parts' fades
      // are found too (a story's plan excuses its own dips); they are named, not counted against the check.
      'file scan',
      async () => {
        const scan = await scanFile(master, durationMs, signal);
        const found = assessFrames(scan.stats, unplannedFrames(TOTAL_FRAMES));
        const flashes = found.filter((f) => f.frames === 1 && FLASHES.includes(f.fromFrame)).map((f) => f.fromFrame);
        const rest = found.filter((f) => !FLASHES.includes(f.fromFrame)).map((f) => f.fromFrame);
        const problems: string[] = [];
        if (scan.stats.frames !== TOTAL_FRAMES || scan.stats.partialBytes) problems.push(`${scan.stats.frames} frames read (${scan.stats.partialBytes} bytes over), expected ${TOTAL_FRAMES}`);
        if (flashes.join() !== FLASHES.join()) problems.push(`faults at frames ${found.map((f) => `${f.fromFrame} (${f.kind}, ${f.frames})`).join(', ') || 'none'}, expected one frame at each of ${FLASHES.join(', ')}`);
        return { problems, detail: `${scan.stats.frames} frames read; each one-frame flash found on its frame (${flashes.join(', ')}); the fades' black frames at ${rest.join(', ') || 'none'}` };
      },
    ],
    [
      'frames',
      async () => {
        const samples = sampleFrameTimes(timeline());
        const frames = await extractFrames(master, samples, join(dir!, 'frames'), { signal });
        const sheets = await contactSheets(frames.map((f) => ({ image: f.file, label: frameLabel(f) })));
        const tiles = sheets.reduce((n, s) => n + s.labels.length, 0);
        return {
          problems: tiles === samples.length ? [] : [`${tiles} tiles on the contact sheets for ${samples.length} frames`],
          detail: `${frames.length} frames extracted (${samples.map((s) => s.frame).join(', ')}), ${sheets.length} contact sheet${sheets.length === 1 ? '' : 's'}`,
        };
      },
    ],
    [
      'captions',
      async () => {
        const segs = timeline();
        const cues = episodeCues(segs.map((s, i) => ({ startMs: s.startMs, durationMs: s.durationMs, words: PARTS[i]!.words.split(' ').map((w, k) => ({ text: w, startMs: k * 240, endMs: k * 240 + 200 })) })));
        const srt = toSrt(cues);
        const vtt = toVtt(cues);
        await writeFile(join(dir!, 'captions.srt'), srt);
        await writeFile(join(dir!, 'captions.vtt'), vtt);
        const chapters = episodeChapters(segs, { S1: 'The tulip' });
        const problems: string[] = [];
        if (!cues.length || cues.some((c) => c.endMs > durationMs || c.endMs <= c.startMs)) problems.push(`cues out of the master: ${JSON.stringify(cues.map((c) => [c.startMs, c.endMs]))}`);
        if (!vtt.startsWith('WEBVTT') || !srt.startsWith('1\n')) problems.push('the SRT or VTT is malformed');
        if (chapters.map((c) => c.startMs).join() !== segs.map((s) => s.startMs).join()) problems.push(`chapters at ${chapters.map((c) => c.startMs).join(', ')} ms, expected the segment starts`);
        return { problems, detail: `${cues.length} cues in SRT and VTT, ${chapters.length} chapters at ${chapters.map((c) => c.startMs).join(', ')} ms` };
      },
    ],
  ];

  try {
    for (const [name, body] of steps) {
      if (checks.some((c) => !c.ok)) {
        checks.push({ name, ok: false, detail: 'not run: an earlier check failed' });
        continue;
      }
      await check(name, body);
    }
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
  return { ok: checks.every((c) => c.ok), ffmpegVersion, ms: Math.round(performance.now() - started), checks };
}
