import type { BoardScene, StudioBoard } from '@docengine/core';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBoardAudio, localNarrator, remainingWords, scoreCues, SoundDesk } from './studio-board-sound.tsx';
import { defaultKit, voices } from './studio-wizard-data.ts';

const scene: BoardScene = {
  visual: '', narration: 'First line second line', caption: '', host: false, shot: 'wide', motion: 'pan',
};
const board: StudioBoard = {
  version: 1, mode: 'director', approved: 0, research: '', title: 'Sample', lettering: 'auto', outro: '',
  style: 'paper', host: null, accent: 'en-AU', speed: 'energetic', format: 'shorts',
  captions: 'plain', transition: 'cut', score: 'quiet', mix: 32, sfx: 'off', scenes: [scene, scene, scene],
};
const voice = (lang: string, localService: boolean, primary = false): SpeechSynthesisVoice =>
  ({ name: lang, lang, localService, default: primary, voiceURI: lang });
const remote = voice('en-AU', false, true);
const installed = voice('en_AU', true);

function device(available: SpeechSynthesisVoice[]) {
  vi.useFakeTimers();
  const synth = { getVoices: () => available, speak: vi.fn(), cancel: vi.fn() };
  vi.stubGlobal('window', { setTimeout, speechSynthesis: synth });
  vi.stubGlobal('document', { hidden: false });
  vi.stubGlobal('SpeechSynthesisUtterance', class { constructor(public text: string) {} });
  return synth;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('private device audio', () => {
  it('prefers the selected English accent and falls back only to installed English voices', () => {
    const british = voice('en-GB', true, true);
    const synth = { getVoices: () => [remote, british, installed] };
    expect(localNarrator(synth, 'en-AU')).toBe(installed);
    expect(localNarrator(synth, 'en-IN')).toBe(british);
    expect(localNarrator(synth, 'auto')).toBe(british);
    expect(localNarrator({ getVoices: () => { throw Error('Unavailable'); } }, 'auto')).toBeUndefined();
    expect(localNarrator(undefined, 'auto')).toBeUndefined();
  });

  it('never submits text when speech is remote, unsupported or non-English', () => {
    const synth = device([remote, voice('fr-CA', true)]);
    const notice = vi.fn();
    const audio = createBoardAudio(vi.fn(), notice);
    audio.play(board, defaultKit, 0, 0);
    expect(synth.speak).not.toHaveBeenCalled();
    expect(notice).toHaveBeenLastCalledWith(expect.stringContaining('Install an English voice'));
    expect(vi.getTimerCount()).toBe(0);
    expect(remainingWords('<audio src="sample">a</audio>', 0)).not.toMatch(/[<>]/);
  });

  it('starts only on demand and expires at the next scene, even after a seek or handoff', () => {
    const synth = device([remote, installed]);
    const first = createBoardAudio(vi.fn(), vi.fn());
    const second = createBoardAudio(vi.fn(), vi.fn());
    expect(synth.speak).not.toHaveBeenCalled();
    first.play(board, defaultKit, 0, 0);
    second.play(board, { ...defaultKit, voice: 'warm' }, 1, 5);
    expect(synth.speak).toHaveBeenLastCalledWith(expect.objectContaining({
      text: 'second line', voice: installed, lang: installed.lang, pitch: voices.warm.pitch, rate: voices.warm.rate * 1.18,
    }));
    first.stop();
    vi.advanceTimersByTime(4999);
    expect(synth.cancel).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(synth.cancel).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('schedules synthetic backing locally without a voice and releases the context on stop', () => {
    const synth = device([remote]);
    const close = vi.fn(async () => {});
    const start = vi.fn();
    const param = { setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() };
    vi.stubGlobal('AudioContext', class {
      currentTime = 2;
      createOscillator() {
        return { frequency: param, connect: (gain: GainNode) => gain, start, stop: vi.fn() };
      }
      createGain() { return { gain: param, connect: vi.fn() }; }
      resume() { return Promise.resolve(); }
      close = close;
    });
    const audio = createBoardAudio(vi.fn(), vi.fn());
    audio.play({ ...board, sfx: 'chime' }, defaultKit, 1, 0);
    expect(start.mock.calls).toEqual([[2], [2.14]]);
    expect(synth.speak).not.toHaveBeenCalled();
    audio.stop();
    audio.stop();
    expect(close).toHaveBeenCalledTimes(1);
    expect(synth.cancel).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps narration usable when a soundtrack cannot play and does not speak offscreen', () => {
    const synth = device([installed]);
    const notice = vi.fn();
    const audio = createBoardAudio(vi.fn(), notice);
    vi.stubGlobal('AudioContext', undefined);
    audio.play({ ...board, score: 'piano' }, defaultKit, 0, 0);
    expect(notice).toHaveBeenLastCalledWith(expect.stringContaining('could not play the soundtrack'));
    audio.stop();
    vi.stubGlobal('document', { hidden: true });
    audio.play(board, defaultKit, 1, 0);
    expect(synth.speak).toHaveBeenCalledTimes(1);
  });
});

describe('sound desk', () => {
  it('keeps effects independent from the music level and avoids replaying them on seeks', () => {
    expect(scoreCues(board, 0, 0)).toEqual([]);
    expect(scoreCues({ ...board, score: 'piano', mix: 0 }, 0, 0)).toEqual([]);
    for (const sfx of ['chime', 'tap', 'sweep'] as const) {
      const withEffect = { ...board, sfx, mix: 0 };
      expect(scoreCues(withEffect, 1, .03).length).toBeGreaterThan(0);
      expect(scoreCues(withEffect, 1, 3)).toEqual([]);
    }
  });

  it('bounds every motif to the scene, handles sustained notes on seek and scales gain with the mix', () => {
    const signatures = new Set<string>();
    for (const score of ['piano', 'strings', 'ambient', 'pulse'] as const) {
      const mix = { ...board, score, mix: 50 };
      const cues = scoreCues(mix, 1, 5.1);
      signatures.add(JSON.stringify(cues));
      expect(cues[0]?.start).toBe(0);
      expect(cues[0]?.level).toBe(scoreCues({ ...mix, mix: 25 }, 1, 5.1)[0]!.level * 2);
      for (const cue of cues) {
        expect(cue.start).toBeGreaterThanOrEqual(0);
        expect(cue.start + cue.length).toBeLessThanOrEqual(4.9);
      }
    }
    expect(signatures.size).toBe(4);
  });

  it('marks previews clearly and offers no silent play action without a voice or backing', () => {
    const html = renderToStaticMarkup(createElement(SoundDesk, {
      board, kit: defaultKit, scene: 1, onVoice: vi.fn(), onChange: vi.fn(),
    }));
    expect(html).toContain('Local preview');
    expect(html).toContain('Listen to scene 2');
    expect(html).toContain('Install an English voice');
    expect(html).toMatch(/<button[^>]+disabled/);
    expect(html).toMatch(/<input[^>]+type="range"[^>]+disabled/);
    expect(html).toContain('aria-pressed="true"');
    expect(html).not.toContain(scene.narration);
  });
});
