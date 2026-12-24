import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { encodeWav } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { AudioMeasureError, loudnessArgs, measureAudio, parseLoudnorm, probeArgs } from './measure.ts';

/** A sine tone WAV generated here (no download): 3 s at 22.05 kHz, peak ≈ −12 dBFS. */
function tone(seconds: number, amplitude = 0.25): Uint8Array {
  const rate = 22_050;
  const samples = new Int16Array(Math.round(seconds * rate));
  for (let i = 0; i < samples.length; i++) samples[i] = Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 32_767 * amplitude);
  return encodeWav(samples, rate);
}

describe('measureAudio (local ffmpeg)', () => {
  it('measures duration and integrated loudness of a generated WAV', async () => {
    const m = await measureAudio(tone(3));
    expect(m.format).toBe('wav');
    expect(m.durationMs).toBeGreaterThanOrEqual(2990);
    expect(m.durationMs).toBeLessThanOrEqual(3010);
    expect(m.sampleRate).toBe(22_050);
    // A −12 dBFS-peak sine is about −15 LUFS.
    expect(m.loudnessLufs).not.toBeNull();
    expect(m.loudnessLufs!).toBeGreaterThan(-20);
    expect(m.loudnessLufs!).toBeLessThan(-10);
    const quieter = await measureAudio(tone(3, 0.025));
    expect(quieter.loudnessLufs!).toBeLessThan(m.loudnessLufs! - 15);
  });

  it('refuses what is not audio', async () => {
    await expect(measureAudio(new TextEncoder().encode('not audio at all'))).rejects.toBeInstanceOf(AudioMeasureError);
  });

  it('reads the loudnorm block, and silence as unmeasurable', () => {
    expect(parseLoudnorm('[Parsed_loudnorm_0] \n{\n "input_i" : "-23.45",\n "input_tp" : "-1.00"\n}\n')).toBe(-23.45);
    expect(parseLoudnorm('{ "input_i" : "-inf" }')).toBeNull();
    expect(parseLoudnorm('nothing')).toBeNull();
  });
});

describe('KI-923: ffprobe and ffmpeg open local files only', () => {
  it('both argument lists allow the `file` protocol alone, said before the input', () => {
    const file = '/tmp/docengine-music-x/input';
    expect(probeArgs(file)).toEqual(['-v', 'error', '-protocol_whitelist', 'file', '-show_entries', 'format=duration,format_name:stream=codec_type,sample_rate,channels', '-of', 'json', file]);
    expect(loudnessArgs(file)).toEqual(['-hide_banner', '-nostats', '-protocol_whitelist', 'file', '-i', file, '-af', 'loudnorm=print_format=json', '-f', 'null', '-']);
    for (const args of [probeArgs(file), loudnessArgs(file)]) {
      // An input option: it must come before the file it applies to.
      expect(args.indexOf('-protocol_whitelist')).toBeLessThan(args.indexOf(file));
      expect(args.filter((a) => a === '-protocol_whitelist')).toHaveLength(1);
    }
  });

  // The outcome, on the FFmpeg installed here. Current builds refuse these with or without the flag, so this test does
  // not pin the flag (the test above does): it says what an upload like these comes to, and fails on a build where the
  // flag alone no longer holds it.
  it('a playlist posing as audio is refused, and nothing it names is fetched (a listener on this machine sees no request)', async () => {
    const asked: string[] = [];
    const server = createServer((req, res) => {
      asked.push(req.url ?? '');
      res.statusCode = 404;
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const playlists = [
        `#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:10\n#EXTINF:10.0,\n${at}/segment.ts\n#EXT-X-ENDLIST\n`,
        `ffconcat version 1.0\nfile '${at}/track.wav'\n`,
        `<?xml version="1.0"?>\n<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT10S"><Period><AdaptationSet mimeType="audio/mp4"><Representation id="a" bandwidth="1000"><BaseURL>${at}/a.mp4</BaseURL></Representation></AdaptationSet></Period></MPD>\n`,
      ];
      for (const text of playlists) await expect(measureAudio(new TextEncoder().encode(text))).rejects.toBeInstanceOf(AudioMeasureError);
      expect(asked).toEqual([]);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
