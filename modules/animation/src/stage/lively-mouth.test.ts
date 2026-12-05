import { MOUTH_LEVEL, type NarrationAlignment } from '@docengine/core';
import { joinClips } from '@docengine/providers';
import { LIVELY_MOUTH_RULE, MOUTH_RULE, timedMouthLevels, type LoudnessEnvelope } from '@docengine/render';
import { describe, expect, it } from 'vitest';
import { SAY_WHAT_FIXTURE } from '../bench/fixtures.ts';
import type { EffectiveGuide } from '../channel/service.ts';
import { nominalLines, sampleRenderInputs } from '../sample/inputs.ts';
import { narrationCharacters, type SampleLine } from '../sample/narration.ts';
import { MP3_PRIMING_SAMPLES, narrationLateMs, narratorMouth } from './narrator.ts';
import { assembleSpec, type SpecScene } from './spec.ts';

/**
 * The lively narrator's mouth on a sample's own timing path (SW-031): the takes' characters placed on the narration's
 * clock as their words are, carried into the render's inputs, moved by the title card with the words and onto the
 * clock the narration is heard on (the joined MP3's priming). Without the profile's narrator.mouth the mouth is what it
 * was, to the byte.
 */

const FRAME_MS = 1000 / 30;
const { closed: CLOSED, rest: REST } = MOUTH_LEVEL;

/** An MP3 of `frames` silent MPEG-1 layer III frames (128 kbps, 44.1 kHz, mono), with a Xing header frame first if asked. */
function mp3(frames: number, xing = false): Uint8Array {
  const frame = (info: boolean) => {
    const f = new Array<number>(417).fill(0);
    [f[0], f[1], f[2], f[3]] = [0xff, 0xfb, 0x90, 0xc4];
    if (info) [...'Xing'].forEach((c, i) => (f[4 + 17 + i] = c.charCodeAt(0)));
    return f;
  };
  return new Uint8Array([...(xing ? frame(true) : []), ...Array.from({ length: frames }, () => frame(false)).flat()]);
}

/** Each line as one take, timed on its own clock from `leadMs` before its first word, its letters spread evenly over each word. */
function takesOf(lines: readonly SampleLine[], leadMs: number): NarrationAlignment[] {
  return lines.map((l) => {
    const origin = l.words[0]!.startMs - leadMs;
    const chars: string[] = [];
    const startMs: number[] = [];
    const endMs: number[] = [];
    for (const w of l.words) {
      const per = (w.endMs - w.startMs) / w.word.length;
      [...w.word].forEach((c, k) => {
        chars.push(c);
        startMs.push(w.startMs - origin + k * per);
        endMs.push(w.startMs - origin + (k + 1) * per);
      });
      chars.push(' ');
      startMs.push(w.endMs - origin);
      endMs.push(w.endMs - origin);
    }
    return { source: 'PROVIDER', words: l.words.map((w) => ({ word: w.word, startMs: w.startMs - origin, endMs: w.endMs - origin, start: 0, end: 0 })), characters: { chars, startMs, endMs }, unmatchedWords: 0 } as NarrationAlignment;
  });
}

describe('when the narration is heard', () => {
  it("an MP3 joined from takes (no gapless header) is heard its priming late; one with its header, or a WAV, on time", () => {
    const joined = joinClips([
      { audio: mp3(40, true), mimeType: 'audio/mpeg', gapAfterMs: 300 },
      { audio: mp3(30, true), mimeType: 'audio/mpeg', gapAfterMs: 0 },
    ]).audio;
    expect(narrationLateMs(joined, 'audio/mpeg')).toBeCloseTo((MP3_PRIMING_SAMPLES / 44100) * 1000, 6);
    expect(narrationLateMs(joined, 'audio/mpeg')).toBeCloseTo(25.06, 2);
    expect(narrationLateMs(mp3(40, true), 'audio/mpeg')).toBe(0);
    expect(narrationLateMs(new Uint8Array(64), 'audio/wav')).toBe(0);
    expect(narrationLateMs(new Uint8Array(64), 'audio/mpeg')).toBe(0);
  });
});

describe("a sample's characters", () => {
  const lines = nominalLines(SAY_WHAT_FIXTURE);

  it('are placed on the narration clock at the offset of their words: zero offset between the characters and the words', () => {
    const chars = narrationCharacters(takesOf(lines, 120), lines)!;
    expect(chars).not.toBeNull();
    // Each word's first letter starts where the word does, on the narration's clock.
    let k = 0;
    for (const w of lines.flatMap((l) => l.words)) {
      while (chars.chars[k] === ' ') k++;
      expect(chars.startMs[k]).toBeCloseTo(w.startMs, 6);
      k += w.word.length;
    }
    // A take whose words are not the narration's next words, or without characters: words only.
    const takes = takesOf(lines, 120);
    expect(narrationCharacters([takes[1]!, takes[0]!, ...takes.slice(2)], lines)).toBeNull();
    expect(narrationCharacters([{ ...takes[0]!, characters: null }, ...takes.slice(1)], lines)).toBeNull();
    expect(narrationCharacters(takes.slice(1), lines)).toBeNull();
  });

  it('reach the render: the lively mouth closes on each bilabial exactly where it is heard (title card and priming included), and only when lively', () => {
    const characters = narrationCharacters(takesOf(lines, 120), lines)!;
    const inputs = sampleRenderInputs({ fixture: SAY_WHAT_FIXTURE, lines, guide: { channelId: 'c' } as unknown as EffectiveGuide, cast: { characters: [], props: [], sets: [] }, characters });
    expect(inputs.characters).toBe(characters);
    const end = Math.max(...inputs.words.map((w) => w.endMs)) + 700;
    const scenes: SpecScene[] = [{ id: 's1', shotKey: null, startMs: 0, endMs: end, template: 'motion', params: { kind: 'title', text: 'x' } }];
    const assembled = assembleSpec({ scenes, shots: [], words: inputs.words, title: { text: 'T', subtitle: null }, width: 1280, height: 720, titleMs: 3000 });
    const lateMs = (MP3_PRIMING_SAMPLES / 44100) * 1000;
    const frames = Math.ceil(assembled.spec.durationMs / FRAME_MS);
    // The narration as heard: each letter's sound where the alignment puts it, moved by the title card and the priming; a bilabial nearly silent, a vowel loud.
    const heard = (ms: number) => Math.floor((ms + assembled.offsetMs + lateMs) / FRAME_MS);
    const amp = new Float64Array(frames);
    characters.chars.forEach((c, i) => {
      const level = /[aeiou]/i.test(c) ? 0.6 : /[mbp]/i.test(c) ? 0.03 : c === ' ' ? 0 : 0.3;
      for (let f = heard(characters.startMs[i]!); f <= heard(characters.endMs[i]! - 1); f++) if (f >= 0 && f < frames) amp[f] = Math.max(amp[f]!, level);
    });
    const envelope: LoudnessEnvelope = { energies: Array.from(amp, (a) => a * a), blockMs: FRAME_MS };
    const levels = narratorMouth(envelope, assembled.timelineWords, frames, { characters, offsetMs: assembled.offsetMs, lateMs });
    const bilabials = characters.chars.flatMap((c, i) => (/^[mbp]$/i.test(c) && !(c === 'p' && characters.chars[i + 1] === 'h') ? [i] : []));
    expect(bilabials.length).toBeGreaterThanOrEqual(8);
    for (const i of bilabials) {
      const mid = (characters.startMs[i]! + characters.endMs[i]!) / 2;
      expect(levels[heard(mid)], `${characters.chars[i]} at ${mid} ms`).toBe(CLOSED);
    }
    // The rule as drawn: the lively rule on the words and characters as heard; without the setting, the restrained rule on the words, as before.
    expect([...levels].some((l) => l !== REST)).toBe(true);
    expect([...narratorMouth(envelope, assembled.timelineWords, frames)]).toEqual([...timedMouthLevels(envelope, { words: assembled.timelineWords }, frames, MOUTH_RULE)]);
    expect([...narratorMouth(envelope, assembled.timelineWords, frames)]).not.toEqual([...levels]);
    expect(LIVELY_MOUTH_RULE.syllables).toBeDefined();
    expect(MOUTH_RULE.syllables).toBeUndefined();
  });
});
