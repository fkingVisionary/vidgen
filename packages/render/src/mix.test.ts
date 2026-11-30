import { describe, expect, it } from 'vitest';
import {
  bedCues,
  checkVideo,
  cueChain,
  cueEnvelope,
  cuePcmArgs,
  cueProblems,
  gapsIn,
  measureFileArgs,
  measureMixArgs,
  mixGraph,
  muxArgs,
  parseLoudnorm,
  parseProbe,
  type PlannedCue,
  probeArgs,
  renderMixArgs,
  silenceArgs,
  type VideoProbe,
  voicePcmArgs,
} from './mix.ts';

const LOUDNORM_LOG = `[Parsed_loudnorm_0 @ 0x5]
{
	"input_i" : "-24.10",
	"input_tp" : "-6.30",
	"input_lra" : "5.20",
	"input_thresh" : "-34.60",
	"output_i" : "-14.20",
	"output_tp" : "-1.00",
	"output_lra" : "4.10",
	"output_thresh" : "-24.50",
	"normalization_type" : "dynamic",
	"target_offset" : "0.20"
}
`;

describe('mix arguments', () => {
  it('narration only: fitted to the duration, no second input', () => {
    expect(mixGraph(12.5)).toBe('[0:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,apad,atrim=0:12.5,asetpts=N/SR/TB[mix]');
    const args = measureMixArgs({ narration: 'n.mp3', durationSec: 12.5, targetLufs: -14, truePeak: -1 });
    expect(args.slice(0, 4)).toEqual(['-hide_banner', '-nostats', '-i', 'n.mp3']);
    expect(args).not.toContain('-stream_loop');
    expect(args[args.indexOf('-filter_complex') + 1]).toMatch(/\[mix\]loudnorm=I=-14:TP=-1:LRA=11:print_format=json\[out\]$/);
    expect(args.slice(-3)).toEqual(['-f', 'null', '-']);
  });

  const cue = (extra: Partial<PlannedCue> = {}): PlannedCue => ({
    file: 'track.mp3',
    startMs: 2000,
    endMs: 12_000,
    offsetMs: 30_000,
    fadeInMs: 1000,
    fadeOutMs: 2000,
    role: 'bed',
    speechGainDb: -26,
    gapGainDb: -12,
    gaps: [{ startMs: 5000, endMs: 8000 }],
    ...extra,
  });

  it('a cue envelope: fades, the speech level, rising to the gap level inside each gap', () => {
    // Gap 5–8 s on the timeline = 3–6 s of the cue; rises over 0.4 s, back down by 0.1 s before speech.
    expect(cueEnvelope(cue())).toBe('clip(t/1,0,1)*clip((10-t)/2,0,1)*(0.0501187+0.20107*(clip((t-3)/0.4,0,1)*clip((5.9-t)/0.4,0,1)))');
    expect(cueEnvelope(cue({ fadeInMs: 0, fadeOutMs: 0, gaps: [], speechGainDb: 0, gapGainDb: 0 }))).toBe('1');
    // A gap too short for both ramps, or equal levels: a flat level.
    expect(cueEnvelope(cue({ gaps: [{ startMs: 5000, endMs: 5800 }] }))).toBe('clip(t/1,0,1)*clip((10-t)/2,0,1)*0.0501187');
    expect(cueEnvelope(cue({ gapGainDb: -26 }))).toBe('clip(t/1,0,1)*clip((10-t)/2,0,1)*0.0501187');
  });

  it('a cue chain: from the track offset, cut, enveloped, delayed to its start and padded', () => {
    expect(cueChain(2, cue(), 30, 0, 20, 'c1')).toBe(
      `[2:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=start=30:duration=10,asetpts=N/SR/TB,volume='${cueEnvelope(cue())}':eval=frame,adelay=delays=2000:all=1,apad=whole_dur=20[c1]`,
    );
    expect(cueChain(1, cue(), 0, 2000, 10, 'x')).not.toContain('adelay');
  });

  it('cues: each looped from its own input, summed, ducked under the voice, mixed', () => {
    const cues = [cue(), cue({ file: 'b.wav', startMs: 0, endMs: 4000, role: 'feature' })];
    const graph = mixGraph(30, cues, [30, 0]).split(';');
    expect(graph[0]).toBe('[0:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,apad,atrim=0:30,asetpts=N/SR/TB,asplit=2[v][sc]');
    expect(graph[1]).toMatch(/^\[1:a\].*atrim=start=30:duration=10,.*adelay=delays=2000:all=1,apad=whole_dur=30\[c0\]$/);
    expect(graph[2]).toMatch(/^\[2:a\].*atrim=start=0:duration=4,.*apad=whole_dur=30\[c1\]$/);
    expect(graph.slice(3)).toEqual([
      '[c0][c1]amix=inputs=2:normalize=0:duration=longest[m]',
      '[m][sc]sidechaincompress=threshold=0.03:ratio=8:attack=20:release=400[md]',
      '[v][md]amix=inputs=2:normalize=0:duration=first[mix]',
    ]);
    expect(mixGraph(30, [cue()], [1.5])).toContain('[c0][sc]sidechaincompress');
    const args = renderMixArgs({ narration: 'n.mp3', cues, offsetsSec: [30, 0], durationSec: 30, gainDb: 3.25, truePeak: -1, out: 'out.m4a' });
    expect(args.slice(4, 14)).toEqual(['-i', 'n.mp3', '-stream_loop', '-1', '-i', 'track.mp3', '-stream_loop', '-1', '-i', 'b.wav']);
    expect(args[args.indexOf('-filter_complex') + 1]).toMatch(
      /\[mix\]volume=3\.25dB,aresample=192000,alimiter=limit=0\.8414:attack=1:release=60:level=false:latency=true,aresample=48000\[out\]$/,
    );
    expect(args.slice(-11)).toEqual(['-map', '[out]', '-t', '30', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', 'out.m4a']);
  });

  it('metering and gap detection read raw 48 kHz stereo floats and the padded voice', () => {
    expect(voicePcmArgs('n.wav', 12).slice(-11)).toEqual(['-map', '[out]', '-f', 'f32le', '-acodec', 'pcm_f32le', '-ar', '48000', '-ac', '2', '-']);
    expect(silenceArgs('n.wav', 12)[5]).toMatch(/atrim=0:12,asetpts=N\/SR\/TB,silencedetect=noise=-45dB:d=1\.5\[out\]$/);
    // A cue metered from the 100 ms block its start falls in: delayed by the remainder only.
    const pcm = cuePcmArgs(cue({ startMs: 2050, endMs: 4000 }), 1);
    expect(pcm.slice(3, 7)).toEqual(['-stream_loop', '-1', '-i', 'track.mp3']);
    expect(pcm[pcm.indexOf('-filter_complex') + 1]).toMatch(/adelay=delays=50:all=1,apad=whole_dur=2\[out\]$/);
  });

  it('the V1 bed becomes bed cues with its gain as the ceiling', () => {
    expect(bedCues({ file: 'bed.wav', gainDb: -14, segments: [{ startMs: 0, endMs: 10_000 }, { startMs: 20_000, endMs: 22_000 }] }, 30_000)).toEqual([
      { file: 'bed.wav', startMs: 0, endMs: 10_000, offsetMs: 0, fadeInMs: 1500, fadeOutMs: 2500, role: 'bed', maxGainDb: -14 },
      { file: 'bed.wav', startMs: 20_000, endMs: 22_000, offsetMs: 20_000, fadeInMs: 500, fadeOutMs: 500, role: 'bed', maxGainDb: -14 },
    ]);
    expect(bedCues({ file: 'bed.wav', gainDb: -12 }, 4000)).toMatchObject([{ startMs: 0, endMs: 4000, fadeInMs: 1000, fadeOutMs: 1000 }]);
  });

  it('checks cues against the timeline and finds their gaps', () => {
    expect(cueProblems([cue()], 30_000)).toEqual([]);
    expect(cueProblems([cue({ endMs: 40_000, id: 'x' }), cue({ fadeInMs: 9000, fadeOutMs: 2000 })], 30_000)).toEqual([
      'Music cue x must lie inside 0..30000 ms',
      "Music cue 1's fades are longer than the cue",
    ]);
    const gaps = [{ startMs: 0, endMs: 1900 }, { startMs: 5000, endMs: 8000 }, { startMs: 12_000, endMs: 15_000 }];
    expect(gapsIn(gaps, { startMs: 2000, endMs: 12_000 })).toEqual([{ startMs: 5000, endMs: 8000 }]);
  });

  it('never passes a path through a shell', () => {
    const odd = 'my file; rm -rf $HOME.mp3';
    expect(measureFileArgs(odd, -14, -1)).toContain(odd);
    expect(muxArgs(odd, 'a.m4a', 'o.mp4')).toContain(odd);
  });

  it('mux copies streams, stamps SAR 1:1 and moves the index first', () => {
    expect(muxArgs('v.mp4', 'a.m4a', 'o.mp4')).toEqual([
      '-hide_banner', '-v', 'error', '-y', '-i', 'v.mp4', '-i', 'a.m4a', '-map', '0:v:0', '-map', '1:a:0',
      '-c:v', 'copy', '-bsf:v', 'h264_metadata=sample_aspect_ratio=1/1', '-c:a', 'copy', '-movflags', '+faststart', 'o.mp4',
    ]);
    expect(probeArgs('o.mp4').at(-1)).toBe('o.mp4');
  });

  it('parses the loudness measurement', () => {
    expect(parseLoudnorm(`noise\n${LOUDNORM_LOG}`)).toEqual({ integratedLufs: -24.1, truePeakDb: -6.3, lra: 5.2, thresholdLufs: -34.6 });
    expect(() => parseLoudnorm('nothing')).toThrow(/no loudness/);
    expect(() => parseLoudnorm(LOUDNORM_LOG.replace('"-24.10"', '"-inf"'))).toThrow(/silent/);
  });
});

describe('video check', () => {
  const probe: VideoProbe = parseProbe(
    JSON.stringify({
      streams: [
        { codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080, sample_aspect_ratio: '1:1', pix_fmt: 'yuv420p', r_frame_rate: '30/1' },
        { codec_type: 'audio', codec_name: 'aac', sample_rate: '48000' },
      ],
      format: { duration: '60.040000' },
    }),
  );

  it('reads ffprobe JSON', () => {
    expect(probe).toEqual({ width: 1920, height: 1080, sar: '1:1', durationSec: 60.04, videoCodec: 'h264', pixFmt: 'yuv420p', fps: 30, hasAudio: true, audioCodec: 'aac', sampleRate: 48000 });
  });

  it('passes the exact size, square pixels, duration within 0.15 s and audio', () => {
    expect(checkVideo(probe, { width: 1920, height: 1080, durationMs: 60_000 })).toEqual({ ok: true, problems: [] });
    expect(checkVideo(probe, { width: 1920, height: 1080, durationMs: 59_800 }).problems).toEqual(['duration 60.040 s, expected 59.800 s ± 0.15']);
  });

  it('names every problem', () => {
    const bad = { ...probe, width: 1918, sar: '0:1', hasAudio: false };
    expect(checkVideo(bad, { width: 1920, height: 1080, durationMs: 60_000 }).problems).toEqual([
      'size 1918x1080, expected 1920x1080',
      'sample aspect ratio 0:1, expected 1:1',
      'no audio stream',
    ]);
    expect(checkVideo(bad, { width: 1918, height: 1080, durationMs: 60_000, audio: false }).problems).toEqual(['sample aspect ratio 0:1, expected 1:1']);
  });
});
