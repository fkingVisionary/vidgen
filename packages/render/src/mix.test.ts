import { describe, expect, it } from 'vitest';
import { checkVideo, measureFileArgs, measureMixArgs, mixGraph, musicEnvelope, muxArgs, parseLoudnorm, parseProbe, probeArgs, renderMixArgs, type VideoProbe } from './mix.ts';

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

  it('music: looped, gained, enveloped per segment and ducked under the voice', () => {
    const music = { file: 'bed.wav', gainDb: -14, segments: [{ startMs: 0, endMs: 10_000 }, { startMs: 20_000, endMs: 22_000 }] };
    const graph = mixGraph(30, music);
    expect(graph.split(';')).toEqual([
      '[0:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,apad,atrim=0:30,asetpts=N/SR/TB,asplit=2[v][sc]',
      "[1:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=0:30,asetpts=N/SR/TB,volume=-14dB,volume='clip((t-0)/1.5,0,1)*clip((10-t)/2.5,0,1)+clip((t-20)/0.5,0,1)*clip((22-t)/0.5,0,1)':eval=frame[m]",
      '[m][sc]sidechaincompress=threshold=0.03:ratio=8:attack=20:release=400[md]',
      '[v][md]amix=inputs=2:normalize=0:duration=first[mix]',
    ]);
    const args = renderMixArgs({ narration: 'n.mp3', music, durationSec: 30, gainDb: 3.25, truePeak: -1, out: 'out.m4a' });
    expect(args.slice(4, 10)).toEqual(['-i', 'n.mp3', '-stream_loop', '-1', '-i', 'bed.wav']);
    expect(args[args.indexOf('-filter_complex') + 1]).toMatch(
      /\[mix\]volume=3\.25dB,aresample=192000,alimiter=limit=0\.8414:attack=1:release=60:level=false:latency=true,aresample=48000\[out\]$/,
    );
    expect(args.slice(-11)).toEqual(['-map', '[out]', '-t', '30', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', 'out.m4a']);
  });

  it('whole timeline is the default segment', () => {
    expect(musicEnvelope([{ startMs: 0, endMs: 4000 }])).toBe('clip((t-0)/1,0,1)*clip((4-t)/1,0,1)');
    expect(mixGraph(4, { gainDb: -12 })).toContain("volume='clip((t-0)/1,0,1)*clip((4-t)/1,0,1)'");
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
