import { describe, expect, it } from 'vitest';
import { parseProbe, type VideoProbe } from '../mix.ts';
import {
  frameCountArgs,
  frameCountProblem,
  needsReencode,
  parseFrameCount,
  reencodeArgs,
  reencodeReasons,
  samplesForFrames,
  segmentClock,
  segmentTimeline,
  soundAlignment,
  TARGET_STREAM,
  tsArgs,
  wavArgs,
} from './normalise.ts';

/** ffprobe's JSON for a rendered segment as probeArgs asks for it (profile and stream durations included). */
const RENDER_PROBE = JSON.stringify({
  programs: [],
  streams: [
    { codec_name: 'h264', profile: 'High', codec_type: 'video', width: 1920, height: 1080, sample_aspect_ratio: '1:1', pix_fmt: 'yuv420p', r_frame_rate: '30/1', duration: '342.033333' },
    { codec_name: 'aac', profile: 'LC', codec_type: 'audio', sample_rate: '48000', channels: 2, r_frame_rate: '0/0', duration: '342.026667' },
  ],
  format: { duration: '342.033333' },
});

describe('the target stream', () => {
  const probe: VideoProbe = parseProbe(RENDER_PROBE);

  it('is H.264 High 1080p30 square pixels yuv420p on 1/15360, AAC-LC 48 kHz stereo 192k', () => {
    expect(TARGET_STREAM).toEqual({
      video: { codec: 'h264', profile: 'High', width: 1920, height: 1080, sar: '1:1', pixFmt: 'yuv420p', fps: 30, timescale: 15_360 },
      audio: { codec: 'aac', profile: 'LC', sampleRate: 48_000, channels: 2, bitrate: '192k' },
    });
  });

  it('the probe reads the profile, channels and stream durations when ffprobe gives them', () => {
    expect(probe).toMatchObject({ videoProfile: 'High', audioChannels: 2, videoDurationSec: 342.033333, audioDurationSec: 342.026667, fps: 30, sar: '1:1' });
    // And the starts, when given.
    const started = parseProbe(RENDER_PROBE.replace('"duration":"342.033333"}', '"duration":"342.033333","start_time":"0.000000"}').replace('"duration":"342.026667"', '"duration":"342.026667","start_time":"0.278000"').replace('"format":{"duration":"342.033333"', '"format":{"duration":"342.033333","start_time":"0.000000"'));
    expect(started).toMatchObject({ videoStartSec: 0, audioStartSec: 0.278, startSec: 0 });
    expect(probe).not.toHaveProperty('videoStartSec');
    // "N/A" durations are left out, not NaN.
    const noDurations = parseProbe(RENDER_PROBE.replaceAll('"342.033333"', '"N/A"').replace('"342.026667"', '"N/A"'));
    expect(noDurations).not.toHaveProperty('videoDurationSec');
    expect(noDurations).not.toHaveProperty('audioDurationSec');
  });

  it('a render that matches is stream-copied', () => {
    expect(reencodeReasons(probe)).toEqual([]);
    expect(needsReencode(probe)).toBe(false);
  });

  it('any of codec, profile, size, SAR, pixel format or frame rate differing means a re-encode, each named', () => {
    expect(reencodeReasons({ ...probe, videoCodec: 'hevc' })).toEqual(['codec hevc, expected h264']);
    expect(reencodeReasons({ ...probe, videoProfile: 'Main' })).toEqual(['profile Main, expected High']);
    expect(reencodeReasons({ ...probe, width: 1280, height: 720 })).toEqual(['size 1280x720, expected 1920x1080']);
    expect(reencodeReasons({ ...probe, sar: '' })).toEqual(['sample aspect ratio unset, expected 1:1']);
    expect(reencodeReasons({ ...probe, pixFmt: 'yuv444p' })).toEqual(['pixel format yuv444p, expected yuv420p']);
    expect(reencodeReasons({ ...probe, fps: 29.97 })).toEqual(['29.97 fps, expected 30']);
    // A probe that does not know the profile is not trusted for a stream copy.
    const { videoProfile: _, ...unknown } = probe;
    expect(needsReencode(unknown)).toBe(true);
    // Audio and duration never force a re-encode: the sound is rebuilt as PCM anyway.
    expect(needsReencode({ ...probe, audioCodec: 'mp3', sampleRate: 44_100, durationSec: 1 })).toBe(false);
    // Another target (a test's small frame).
    expect(needsReencode({ ...probe, width: 320, height: 180 }, { ...TARGET_STREAM.video, width: 320, height: 180 })).toBe(false);
  });
});

describe('normalisation arguments', () => {
  it('re-encodes with the fallback settings from the first frame: square pixels at the display shape, fitted into the frame, BT.709, picture only', () => {
    expect(reencodeArgs('in.mp4', 'out.mp4')).toEqual([
      '-hide_banner', '-v', 'error', '-y', '-i', 'in.mp4', '-map', '0:v:0', '-an',
      '-vf', 'setpts=PTS-STARTPTS,scale=trunc(iw*sar/2)*2:ih,scale=1920:1080:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=1920:1080:(ow-iw)/2:(oh-ih)/2,setsar=1',
      '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-profile:v', 'high', '-pix_fmt', 'yuv420p',
      '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv', '-r', '30', '-fps_mode', 'cfr',
      '-video_track_timescale', '15360', '-fflags', '+bitexact', 'out.mp4',
    ]);
  });

  it('makes a video-only MPEG-TS by stream copy with the parameter sets in band', () => {
    expect(tsArgs('3.mp4', '3.ts')).toEqual(['-hide_banner', '-v', 'error', '-y', '-i', '3.mp4', '-map', '0:v:0', '-c:v', 'copy', '-bsf:v', 'h264_mp4toannexb', '-fflags', '+bitexact', '-f', 'mpegts', '3.ts']);
  });

  it('counts frames as packets of the first video stream, from MP4 or TS JSON', () => {
    expect(frameCountArgs('a.ts')).toEqual(['-v', 'error', '-select_streams', 'v:0', '-count_packets', '-show_entries', 'stream=nb_read_packets', '-of', 'json', 'a.ts']);
    expect(parseFrameCount('{"programs":[{"program_id":1,"streams":[{"nb_read_packets":"301"}]}],"streams":[{"nb_read_packets":"301"}]}')).toBe(301);
    expect(parseFrameCount('{"programs":[],"streams":[{"nb_read_packets":"90"}]}')).toBe(90);
    expect(() => parseFrameCount('{"programs":[],"streams":[]}')).toThrow(/no video frames/);
  });

  it('re-encodes after all when the counted frames are not what plays (an edit list, a variable frame rate)', () => {
    const probe = parseProbe(RENDER_PROBE);
    // 342.033333 s at 30 fps is 10261 frames; one off either way is rounding.
    expect(frameCountProblem(10_261, probe)).toBeNull();
    expect(frameCountProblem(10_262, probe)).toBeNull();
    // A stream-copy cut: its edit list plays 5.167 s, but the TS keeps the 66 pre-roll frames from the keyframe before.
    expect(frameCountProblem(221, { ...probe, videoDurationSec: 5.166992 })).toBe('221 frames in the stream but 155 in its 5.166992 s at 30 fps (an edit list or a variable frame rate)');
    // Variable frame rate that probes as 30/1: 162 frames in 6 s.
    expect(frameCountProblem(162, { ...probe, videoDurationSec: 6 })).toMatch(/^162 frames in the stream but 180 in its 6 s/);
    // Without a stream duration the file's is used.
    const { videoDurationSec: _, ...noStream } = probe;
    expect(frameCountProblem(90, { ...noStream, durationSec: 3 })).toBeNull();
  });

  it('aligns the sound to the picture when their starts are more than a frame apart', () => {
    const probe = parseProbe(RENDER_PROBE);
    expect(soundAlignment({ ...probe, videoStartSec: 0, audioStartSec: 0, startSec: 0 })).toBeNull();
    // AAC priming or a B-frame delay within a frame is left alone.
    expect(soundAlignment({ ...probe, videoStartSec: 0, audioStartSec: -0.021333, startSec: -0.021333 })).toBeNull();
    expect(soundAlignment({ ...probe, videoStartSec: 0, audioStartSec: 0.278, startSec: 0 })).toEqual({ startSec: 0, audioStartSec: 0.278 });
    // The picture starting late: on ffmpeg's clock (the file's start at 0) the first frame is at 0.3.
    expect(soundAlignment({ ...probe, videoStartSec: 1.7, audioStartSec: 1.4, startSec: 1.4 })).toEqual({ startSec: expect.closeTo(0.3, 9), audioStartSec: 0 });
    // Not knowing both starts, or no sound: nothing to align.
    expect(soundAlignment(probe)).toBeNull();
    expect(soundAlignment({ ...probe, videoStartSec: 0, audioStartSec: 0.5, hasAudio: false })).toBeNull();
  });

  it('starts the WAV at the picture: silence before a late sound, an early one cut, each faded where it really starts and ends', () => {
    // Sound 0.278 s after the picture, 2.5 s long, in a 3 s picture.
    expect(wavArgs('late.mp4', 'late.wav', { samples: 144_000, audioSec: 2.5, align: { startSec: 0, audioStartSec: 0.278 } })[9]).toBe(
      'aresample=48000:async=1:first_pts=0,afade=t=in:st=0.278:d=0.015,afade=t=out:st=2.763:d=0.015,apad,atrim=end_sample=144000',
    );
    // Picture 0.3 s after the sound, which runs on past it: shifted, cut at the start, faded at the picture's end.
    expect(wavArgs('early.mp4', 'early.wav', { samples: 144_000, audioSec: 4, align: { startSec: 0.3, audioStartSec: 0 } })[9]).toBe(
      'asetpts=PTS-0.3/TB,aresample=48000:async=1:first_pts=0,afade=t=in:st=0:d=0.015,afade=t=out:st=2.985:d=0.015,apad,atrim=end_sample=144000',
    );
  });

  it('gives each frame exactly 1600 samples at 48 kHz and 30 fps', () => {
    expect(samplesForFrames(1)).toBe(1600);
    expect(samplesForFrames(91)).toBe(145_600);
    expect(samplesForFrames(10_261)).toBe(16_417_600);
  });

  it('makes the sound float PCM of exactly the picture length: resampled, faded at both ends, padded and cut by sample', () => {
    const args = wavArgs('seg 1.mp4', 'seg 1.wav', { samples: 145_600 });
    expect(args).toEqual([
      '-hide_banner', '-v', 'error', '-y', '-i', 'seg 1.mp4', '-map', '0:a:0',
      '-af', 'aresample=48000,afade=t=in:d=0.015,afade=t=out:st=3.018333:d=0.015,apad,atrim=end_sample=145600',
      '-c:a', 'pcm_f32le', '-ar', '48000', '-ac', '2', '-fflags', '+bitexact', 'seg 1.wav',
    ]);
    // Sound that ends before the picture is faded where it really ends, then padded.
    expect(wavArgs('a.mp4', 'a.wav', { samples: 144_000, audioSec: 2.9 })[9]).toBe('aresample=48000,afade=t=in:d=0.015,afade=t=out:st=2.885:d=0.015,apad,atrim=end_sample=144000');
    // Longer sound is faded at the picture's end and cut there.
    expect(wavArgs('a.mp4', 'a.wav', { samples: 144_000, audioSec: 3.2 })[9]).toContain('afade=t=out:st=2.985:d=0.015');
    // No sound at all: the same length of silence.
    expect(wavArgs('a.mp4', 'a.wav', { samples: 144_000, hasAudio: false })).toEqual([
      '-hide_banner', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-af', 'atrim=end_sample=144000',
      '-c:a', 'pcm_f32le', '-ar', '48000', '-ac', '2', '-fflags', '+bitexact', 'a.wav',
    ]);
  });

  it('never passes a path through a shell', () => {
    const odd = "it's; rm -rf $HOME.mp4";
    for (const args of [reencodeArgs(odd, 'o.mp4'), tsArgs(odd, 'o.ts'), wavArgs(odd, 'o.wav', { samples: 1600 }), frameCountArgs(odd)]) expect(args).toContain(odd);
  });
});

describe('the segment clock', () => {
  it('lays segments end to end from their frame counts; durations add up to the total exactly', () => {
    expect(segmentClock([90, 120, 91])).toEqual({ offsetsMs: [0, 3000, 7000], durationsMs: [3000, 4000, 3033], totalFrames: 301, totalMs: 10_033 });
    // A thousand one-frame segments: offsets are rounded from the cumulative count, never accumulated.
    const many = segmentClock(Array.from({ length: 1000 }, () => 1));
    expect(many.totalMs).toBe(33_333);
    expect(many.durationsMs.reduce((a, b) => a + b, 0)).toBe(33_333);
    expect(many.offsetsMs[999]).toBe(33_300);
  });

  it('gives each segment its key, role, start and duration', () => {
    expect(
      segmentTimeline([
        { segmentKey: 'COLD_OPEN', role: 'COLD_OPEN', frames: 1351 },
        { segmentKey: 'S1', role: 'STORY', frames: 10_261 },
        { segmentKey: 'T1', role: 'TRANSITION', frames: 300 },
      ]),
    ).toEqual([
      { segmentKey: 'COLD_OPEN', role: 'COLD_OPEN', startMs: 0, durationMs: 45_033 },
      { segmentKey: 'S1', role: 'STORY', startMs: 45_033, durationMs: 342_034 },
      { segmentKey: 'T1', role: 'TRANSITION', startMs: 387_067, durationMs: 10_000 },
    ]);
  });
});
