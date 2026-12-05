import type { ProviderSettingValues } from '@docengine/core';
import { audioMetadata } from '../audio.ts';
import { ProviderError } from '../types.ts';
import { renderSegments } from '../voice-markup.ts';
import { normalizeVoiceSettings, sentVoiceSettings } from '../voice-settings.ts';
import {
  soundEffectProblem,
  type AudioMetadata,
  type CharacterAlignment,
  type NarrationRequest,
  type NarrationResult,
  type PerformanceSegment,
  type RenderedNarration,
  type SoundEffectRequest,
  type SoundEffectResult,
  type Voice,
  type VoiceCheck,
  type VoiceModelCapabilities,
  type VoiceProvider,
  type WordTiming,
} from '../voice.ts';
import { MOCK_FAIL_MARKER, MOCK_LABEL, mockId, mockInfo, mockMeta } from './common.ts';
import { MOCK_SOUND_LICENCE, synthesizeMockSoundEffect } from './sound-effects.ts';
import { MOCK_VOICE_SETTINGS } from './voice-settings.ts';
import { synthesizeMockNarration } from './wav.ts';

/** Typical documentary narration pace at speed 1.0. */
export const MOCK_WORDS_PER_MINUTE = 150;

/** Silence the mock leaves for a pause tag. */
const MOCK_PAUSE_MS: Record<string, number> = { '[pause]': 500, '[long pause]': 1100 };

const MOCK_CAPABILITIES: Omit<VoiceModelCapabilities, 'model'> = {
  directions: true,
  pauses: 'TAGS',
  phonemes: true,
  contextText: true,
  stitching: true,
  languageCode: true,
  maxCharacters: 10_000,
  known: true,
};

/**
 * MOCK narration: returns a real WAV (a short beep, then silence) whose
 * duration matches what the text would take to read aloud, with character
 * timestamps shaped like a tag-aware provider's (markup characters take no
 * time; pause tags leave silence). No speech is synthesised.
 */
export class MockVoiceProvider implements VoiceProvider {
  readonly info = mockInfo('VOICE');
  readonly defaults = { model: 'mock', voiceId: 'mock-narrator-deep', outputFormat: 'wav_22050' };
  readonly settings = MOCK_VOICE_SETTINGS;
  readonly models: readonly string[] = ['mock'];

  capabilities(model: string): VoiceModelCapabilities {
    return { model, ...MOCK_CAPABILITIES };
  }

  normalizeSettings(input: Readonly<Record<string, unknown>>): { settings: ProviderSettingValues; problems: string[] } {
    return normalizeVoiceSettings(this.settings, input);
  }

  sentSettings(settings: Readonly<ProviderSettingValues>, model: string): { sent: ProviderSettingValues; ignored: string[] } {
    return sentVoiceSettings(this.settings, settings, model);
  }

  render(segments: readonly PerformanceSegment[], model: string): RenderedNarration {
    return renderSegments(segments, this.capabilities(model));
  }

  async getVoices(): Promise<Voice[]> {
    return [
      { id: 'mock-narrator-deep', name: `[${MOCK_LABEL}] Deep documentary narrator`, language: 'en' },
      { id: 'mock-narrator-warm', name: `[${MOCK_LABEL}] Warm documentary narrator`, language: 'en' },
    ];
  }

  async generateNarration(req: NarrationRequest): Promise<NarrationResult> {
    if (req.text.includes(MOCK_FAIL_MARKER)) throw new ProviderError('mock', 'Simulated TTS failure', true);
    if (!req.text.replace(/\[[^\]]*\]/g, '').trim()) throw new ProviderError('mock', 'Narration text is empty', false);

    // Speed from the provider settings, else the shorthand from before them.
    const speed = req.settings.provider ? req.settings.provider.speed : req.settings.speed;
    const msPerWord = 60_000 / (MOCK_WORDS_PER_MINUTE * (typeof speed === 'number' && speed > 0 ? speed : 1));
    const chars: string[] = [];
    const startMs: number[] = [];
    const endMs: number[] = [];
    let clock = 0;
    const text = req.text;
    for (let i = 0; i < text.length; ) {
      if (text[i] === '[') {
        // Markup: its characters take no time; a pause tag leaves silence after it.
        const close = text.indexOf(']', i);
        const tag = close === -1 ? text.slice(i) : text.slice(i, close + 1);
        for (const ch of tag) {
          chars.push(ch);
          startMs.push(Math.round(clock));
          endMs.push(Math.round(clock));
        }
        clock += MOCK_PAUSE_MS[tag] ?? 0;
        i += tag.length;
        continue;
      }
      const m = /^[^\s[]+/.exec(text.slice(i));
      if (m) {
        // A word: its characters share the word's time evenly.
        const w = m[0];
        const per = msPerWord / w.length;
        for (const ch of w) {
          chars.push(ch);
          startMs.push(Math.round(clock));
          clock += per;
          endMs.push(Math.round(clock));
        }
        i += w.length;
        continue;
      }
      chars.push(text[i]!);
      startMs.push(Math.round(clock));
      endMs.push(Math.round(clock));
      i++;
    }
    const durationMs = Math.round(clock + 200);
    const characters: CharacterAlignment | null = req.withTimestamps ? { chars, startMs, endMs } : null;
    const audio = synthesizeMockNarration(durationMs);
    return {
      audio,
      mimeType: 'audio/wav',
      durationMs: audioMetadata(audio, 'audio/wav').durationMs,
      alignment: characters ? mockWords(characters) : null,
      characters,
      requestId: mockId('tts'),
      dictionary: null,
      meta: mockMeta([{ unit: 'CHARACTERS', quantity: req.text.length }], req.settings.model),
    };
  }

  /** A MOCK sound effect (synthetic noise of the asked length); a description with MOCK_FAIL fails as a provider outage would. */
  async soundEffect(req: SoundEffectRequest): Promise<SoundEffectResult> {
    req.signal?.throwIfAborted();
    const problem = soundEffectProblem(req);
    if (problem) throw new ProviderError('mock', problem, false);
    if (req.description.includes(MOCK_FAIL_MARKER)) throw new ProviderError('mock', 'Simulated sound effect failure', true);
    const bytes = synthesizeMockSoundEffect(req.description, req.seconds, req.loop);
    return {
      bytes,
      mimeType: 'audio/wav',
      durationMs: audioMetadata(bytes, 'audio/wav').durationMs,
      licence: { ...MOCK_SOUND_LICENCE },
      meta: mockMeta([{ unit: 'AUDIO_SECONDS', quantity: +req.seconds.toFixed(2) }], 'mock-sound-effects'),
    };
  }

  soundEffectUsd(_seconds: number): number {
    return 0;
  }

  /** Nothing to reach: the answer says so. */
  async check(): Promise<VoiceCheck> {
    return { ok: true, detail: `${MOCK_LABEL}: no voice provider to reach`, voiceName: `[${MOCK_LABEL}] Deep documentary narrator`, modelListed: true };
  }

  async getAudioMetadata(audio: Uint8Array, mimeType: string): Promise<AudioMetadata> {
    if (mimeType !== 'audio/wav' && mimeType !== 'audio/x-wav') {
      throw new ProviderError('mock', `MOCK voice provider can only inspect WAV audio, got ${mimeType}`, false);
    }
    return audioMetadata(audio, mimeType);
  }
}

function mockWords(c: CharacterAlignment): WordTiming[] {
  const out: WordTiming[] = [];
  let word = '';
  let start = 0;
  let end = 0;
  let inTag = false;
  c.chars.forEach((ch, i) => {
    if (ch === '[') inTag = true;
    if (inTag) {
      if (ch === ']') inTag = false;
      return;
    }
    if (/\s/.test(ch)) {
      if (word) out.push({ word, startMs: start, endMs: end });
      word = '';
      return;
    }
    if (!word) start = c.startMs[i]!;
    word += ch;
    end = c.endMs[i]!;
  });
  if (word) out.push({ word, startMs: start, endMs: end });
  return out;
}
