import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  CHUNK_SECONDS,
  DEFAULT_VOICE_PROFILE_CONFIG,
  VOICE_ACCEPTANCE_EXPERIMENT,
  SUGGESTIONS_FAILED,
  pronunciationProposalView,
  takesToHearText,
  wordsForSeconds,
  type EffectiveVoiceConfig,
  type ProjectDetailView,
  type VoiceChunkView,
  type VoiceConfigOverrides,
  type VoiceNamesView,
  type VoicePlanView,
  type VoicePronunciationView,
  type VoiceQaFinding,
  type VoiceRunView,
  type VoiceSettingDescriptor,
  type VoiceTakeConfigView,
  type VoiceView,
} from '@docengine/core';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sentenceSpans as engineSentences } from '../../../modules/voice/src/text.ts';
import { ELEVENLABS_MODELS } from '../../../packages/providers/src/elevenlabs/models.ts';
import { ELEVENLABS_SETTINGS } from '../../../packages/providers/src/elevenlabs/settings.ts';
import { sentVoiceSettings } from '../../../packages/providers/src/voice-settings.ts';
import type { AskFirst } from './components/ask-first.tsx';
import { ApiError } from './api.ts';
import { setDisplayCurrency } from './format.ts';
import { Gate, RecordCard, VoicePage } from './pages/VoicePage.tsx';
import {
  CHUNK_SIZES,
  approveAllText,
  configDifferences,
  configRows,
  costText,
  costWords,
  describeOverrides,
  experimentRuns,
  finalNote,
  isEmptyOverrides,
  notSentTo,
  originText,
  outsideNatural,
  overrideProblems,
  parseDirections,
  plansEstimate,
  noOwnVoiceLabel,
  noPhonemesText,
  oldNamesStop,
  oldReadingsNext,
  oldReadingsText,
  productionMode,
  productionModeWord,
  productionRefusal,
  profileLabel,
  pruneOverrides,
  namesHelp,
  notNeededText,
  plainSaying,
  plainStart,
  recordCard,
  recordPlanKey,
  recordRequest,
  recordsAllAgain,
  recordsNow,
  runOption,
  sameOverrides,
  sentenceSpans,
  settingProblem,
  sizeLabel,
  splitFindings,
  suggestError,
  suggestedText,
  approvedText,
  takeCostText,
  takeLabels,
  takesEstimate,
  versionEffective,
  voiceGateNote,
  voiceOpens,
} from './voice-plan.ts';

/** Every question drawn, with what its button and its "yes" do: the real one is drawn, and its props are kept. */
const drawn = vi.hoisted(() => [] as Parameters<typeof AskFirst>[0][]);
vi.mock('./components/ask-first.tsx', async (load) => {
  const real = await load<typeof import('./components/ask-first.tsx')>();
  const Kept: typeof AskFirst = (props) => {
    drawn.push(props);
    return createElement(real.AskFirst, props);
  };
  return { ...real, AskFirst: Kept };
});

describe('chunk sizes', () => {
  it('are the engine’s seconds at the narration rate: below, at and above the target', () => {
    const { natural, target } = CHUNK_SECONDS;
    expect(CHUNK_SIZES.map((s) => s.label)).toEqual(['≈5–8 s', '≈8–12 s', '≈12–20 s']);
    expect(CHUNK_SIZES.map((s) => s.chunking)).toEqual([
      { minWords: wordsForSeconds(natural.min), maxWords: wordsForSeconds(target.min) },
      { minWords: wordsForSeconds(target.min), maxWords: wordsForSeconds(target.max) },
      { minWords: wordsForSeconds(target.max), maxWords: wordsForSeconds(natural.max) },
    ]);
    expect(sizeLabel(CHUNK_SIZES[1]!.chunking)).toBe('20–30 words (≈8–12 s)');
  });

  it('match the acceptance experiment’s F and G', () => {
    const by = (letter: string) => VOICE_ACCEPTANCE_EXPERIMENT.variants.find((v) => v.label.startsWith(letter))!.chunking;
    expect(by('F')).toEqual(CHUNK_SIZES[0]!.chunking);
    expect(by('B')).toEqual(CHUNK_SIZES[1]!.chunking);
    expect(by('G')).toEqual(CHUNK_SIZES[2]!.chunking);
  });

  it('flag seconds outside the natural range only', () => {
    expect([4.9, 5, 12, 20, 20.1].map(outsideNatural)).toEqual([true, false, false, false, true]);
  });
});

describe('sentence numbers', () => {
  const texts = [
    'Dr. Brennan arrived. He left.',
    'J. P. Coen sailed for Batavia. Then?',
    'It cost 1.5 guilders… What changed hands was not a flower. It was a promise.',
    '"Why?" she asked. "Because the price had doubled."',
    'One sentence.\nA second block, a second sentence',
    'Was it c. 1637? Yes. No. 5 was sold e.g. in Haarlem.',
    '(See above.) Next, the courts.',
    'He waited...  Nothing came. etc. And then',
    'In 1637 a bulb sold for 5,200 guilders. Thijs bought one!',
    '',
  ];

  it('are the engine’s: the dashboard splits every text exactly as modules/voice does', () => {
    for (const t of texts) expect(sentenceSpans(t), t).toEqual(engineSentences(t));
  });
});

describe('directions', () => {
  it('read one line per sentence, by the chunk’s numbers', () => {
    expect(parseDirections('2: curious\n3: quiet, deliberate', 3)).toEqual([
      { sentence: 1, emotion: 'curious' },
      { sentence: 2, emotion: 'quiet', delivery: 'deliberate' },
    ]);
    expect(parseDirections('', 2)).toEqual([]);
  });

  it('refuse a sentence the chunk does not have (the engine would drop it and the take be paid for without it)', () => {
    expect(parseDirections('3: curious', 2)).toBeNull();
    expect(parseDirections('0: curious', 2)).toBeNull();
  });

  it('refuse the same sentence twice, and words the contract refuses', () => {
    expect(parseDirections('1: curious\n1: quiet', 2)).toBeNull();
    expect(parseDirections('1: a', 2)).toBeNull();
    expect(parseDirections(`1: ${'very '.repeat(8)}quiet`, 2)).toBeNull();
    expect(parseDirections('1 curious', 2)).toBeNull();
  });
});

describe('estimates before a confirmation', () => {
  const take = (characters: number | null, performanceText: string | null = null) => ({ characters, performanceText }) as VoiceChunkView['generations'][number];
  const chunk = (text: string, current: ReturnType<typeof take> | null, generations: ReturnType<typeof take>[] = current ? [current] : []) => ({ text, current, generations }) as VoiceChunkView;

  it('count what each chunk’s last take sent, priced at the run’s own rate', () => {
    const chunks = [chunk('a'.repeat(50), take(120)), chunk('b'.repeat(40), null, [take(null, 'x'.repeat(70)), take(90)]), chunk('c'.repeat(30), null)];
    const e = takesEstimate(chunks, 2, { characters: 1000, cost: { totalUsd: 0.08, basis: 'ESTIMATED' } }, false);
    expect(e).toEqual({ takes: 6, characters: 2 * (120 + 90 + 30), costUsd: (0.08 / 1000) * 480, mock: false });
    expect(costWords(e)).toBe('~$0.04 estimated');
  });

  it('never make a price up', () => {
    const e = takesEstimate([chunk('abc', take(3))], 1, { characters: 0, cost: { totalUsd: 0, basis: null } }, false);
    expect(e.costUsd).toBeNull();
    expect(costWords(e)).toBe('cost unknown (no price yet)');
    expect(costWords(takesEstimate([chunk('abc', take(3))], 1, { characters: 10, cost: { totalUsd: 1, basis: 'MOCK' } }, true))).toBe('MOCK voice: no cost');
  });

  it('total a comparison, unpriced when any variant is', () => {
    const plan = (characters: number, estimatedCostUsd: number | null, costBasis: VoicePlanView['estimate']['costBasis']) => ({ estimate: { chunks: 3, characters, estimatedCostUsd, costBasis } }) as VoicePlanView;
    expect(plansEstimate([plan(100, 0.01, 'ESTIMATED'), plan(200, 0.02, 'ESTIMATED')])).toEqual({ takes: 6, characters: 300, costUsd: 0.03, mock: false });
    expect(plansEstimate([plan(100, 0.01, 'ESTIMATED'), plan(200, null, 'UNPRICED')]).costUsd).toBeNull();
    expect(plansEstimate([plan(100, 0, 'MOCK'), plan(200, 0, 'MOCK')])).toMatchObject({ costUsd: 0, mock: true });
  });
});

describe('a comparison’s runs', () => {
  const run = (number: number, experiment: string | null, variant: string | null) => ({ number, experiment, variant });
  const runs = [run(1, null, null), run(2, 'X', 'A'), run(3, 'X', 'B'), run(4, 'X', 'A'), run(5, 'X', 'B'), run(6, 'Y', 'A'), run(7, null, null), run(8, 'X', 'A'), run(9, 'X', 'B'), run(10, 'X', 'C')].reverse();
  const numbers = (n: number) => experimentRuns(runs, n).map((r) => r.number);

  it('are one job’s consecutive runs of one name; a repeated label starts the next job', () => {
    expect(numbers(3)).toEqual([2, 3]);
    expect(numbers(4)).toEqual([4, 5]);
    expect(numbers(9)).toEqual([8, 9, 10]);
    expect(numbers(6)).toEqual([6]);
  });

  it('are none for a run outside any comparison', () => {
    expect(numbers(1)).toEqual([]);
    expect(numbers(7)).toEqual([]);
  });
});

/**
 * The engine's own wording (modules/voice config.ts and cost.ts), loaded when
 * the test runs: those modules reach the provider package, which the
 * dashboard's typecheck does not compile, so they are typed here by their
 * signatures.
 */
interface EngineWords {
  describeOverrides(o: VoiceConfigOverrides | null): string;
  configDifferences(a: EffectiveVoiceConfig, b: EffectiveVoiceConfig, form: 'RUN'): string[];
  costText(characters: number, reported: readonly { name: string; quantity: number }[]): string;
}
const modules = ['../../../modules/voice/src/config.ts', '../../../modules/voice/src/cost.ts'];
const engine = async (): Promise<EngineWords> => Object.assign({}, ...(await Promise.all(modules.map((m) => import(/* @vite-ignore */ m)))));

describe('costs', () => {
  it('read as the characters sent, with the provider’s own figure raw beside them (never as dollars)', () => {
    expect(costText(1577, [{ name: 'character-cost', quantity: 174 }])).toBe('sent 1,577 characters · provider reported 174 (character-cost header)');
    expect(costText(1, [])).toBe('sent 1 character · provider reported none');
    expect(costText(12345, [{ name: 'character-cost', quantity: 1200 }, { name: 'credits', quantity: 3 }])).toBe('sent 12,345 characters · provider reported 1,200 (character-cost header), 3 (credits header)');
  });

  it('say what the engine’s logs say, with the dashboard’s separator', async () => {
    const { costText: engineCostText } = await engine();
    for (const [n, r] of [[1577, [{ name: 'character-cost', quantity: 174 }]], [184, []], [1, [{ name: 'character-cost', quantity: 20 }]]] as const) expect(costText(n, r)).toBe(engineCostText(n, r).replace('; ', ' · '));
  });

  it('of a take: the estimate, its basis, and what was sent and reported', () => {
    const cost = { estimatedUsd: 0.12616, actualUsd: null, basis: 'ESTIMATED' as const, note: null, characters: 1577, reported: [{ name: 'character-cost', quantity: 174 }], reestimated: true };
    expect(takeCostText(cost)).toBe('~$0.1262 (estimated) · sent 1,577 characters · provider reported 174 (character-cost header)');
    expect(takeCostText({ ...cost, estimatedUsd: null, basis: null, characters: null, reported: [] })).toBe('unpriced');
    expect(takeCostText({ ...cost, actualUsd: 0, basis: 'MOCK', reported: [] })).toBe('$0.0000 (mock) · sent 1,577 characters · provider reported none');
  });
});

describe('provider settings in a form', () => {
  const d = (key: string, models: string[] | null, except?: string[]): VoiceSettingDescriptor => ({ key, label: key, help: '', kind: 'NUMBER', default: 0.5, min: 0, max: 1, models, ...(except ? { except } : {}), overridable: true });
  const settings = [d('warmth', null), d('breathy', ['studio-2', 'flash']), d('tempo', null, ['studio-3'])];

  it('say "not sent to {model}" by the model list, or by the exceptions when every model takes it', () => {
    expect(settings.map((x) => notSentTo(x, 'studio-2'))).toEqual([false, false, false]);
    expect(settings.map((x) => notSentTo(x, 'studio-3'))).toEqual([false, true, true]);
    // A model the provider does not know: every setting without a list, as the provider sends it.
    expect(settings.map((x) => notSentTo(x, 'next-model'))).toEqual([false, true, false]);
  });

  it('agree with the provider’s sentSettings for every ElevenLabs model and one it does not know', () => {
    const values = Object.fromEntries(ELEVENLABS_SETTINGS.map((x) => [x.key, x.default]));
    for (const model of [...Object.keys(ELEVENLABS_MODELS), 'eleven_next']) {
      const { ignored } = sentVoiceSettings(ELEVENLABS_SETTINGS, values, model);
      expect(ELEVENLABS_SETTINGS.filter((x) => notSentTo(x, model)).map((x) => x.key), model).toEqual(ignored);
    }
    expect(ELEVENLABS_SETTINGS.filter((x) => notSentTo(x, 'eleven_v4')).map((x) => x.key)).toEqual(['style', 'speakerBoost', 'speed']);
  });

  it('refuse a value outside the setting, never clamp it', () => {
    const choice: VoiceSettingDescriptor = { key: 'mood', label: 'Mood', help: '', kind: 'CHOICE', default: 'calm', choices: [{ value: 'calm', label: 'Calm' }, { value: 'warm', label: 'Warm' }], models: null, overridable: true };
    expect(settingProblem(settings[0]!, 0.4)).toBeNull();
    expect(settingProblem(settings[0]!, 1.2)).toBe('warmth: 0 to 1');
    expect(settingProblem(settings[0]!, Number.NaN)).toBe('warmth: a number');
    expect(settingProblem(choice, 'warm')).toBeNull();
    expect(settingProblem(choice, 'loud')).toBe('Mood: one of Calm, Warm');
  });
});

const effective = (over: Partial<EffectiveVoiceConfig> = {}): EffectiveVoiceConfig => ({
  ...structuredClone(DEFAULT_VOICE_PROFILE_CONFIG),
  providerSettings: { stability: 0.5, similarity: 0.75, style: 0, speakerBoost: true, speed: 1 },
  provider: 'elevenlabs',
  voiceId: 'voice-1',
  model: 'eleven_v4',
  language: 'en',
  outputFormat: 'mp3_44100_128',
  ...over,
});

describe('a configuration and where each setting came from', () => {
  it('lists every setting with its source: the profile unless the project, the run or a take set it', () => {
    const c = effective({ strategy: 'EXPRESSIVE', providerSettings: { stability: 0.4, similarity: 0.75, style: 0, speakerBoost: true, speed: 1 } });
    const rows = configRows(c, { 'providerSettings.stability': 'PROJECT', strategy: 'RUN', 'performanceRules.maxMarksPerChunk': 'TAKE' }, ELEVENLABS_SETTINGS, ['style', 'speakerBoost', 'speed']);
    const by = (path: string) => rows.find((r) => r.path === path)!;
    expect(by('providerSettings.stability')).toEqual({ path: 'providerSettings.stability', label: 'Stability', value: '0.4', source: 'PROJECT', note: null });
    expect(by('strategy')).toMatchObject({ value: 'Expressive moments', source: 'RUN' });
    expect(by('performanceRules.maxMarksPerChunk')).toMatchObject({ value: '2', source: 'TAKE' });
    expect(by('chunking')).toMatchObject({ value: '20–30 words (≈8–12 s)', source: 'PROFILE' });
    expect(by('context')).toMatchObject({ value: 'neighbouring text (200/120 chars)', source: 'PROFILE' });
    expect(by('performanceRules.paceSpeed').value).toBe('slow 0.94 · fast 1.06');
    expect(by('performanceRules.emotionWords').value).toBe('reflective: reflective · curious: curious · tense: tense · somber: somber · excited: excited');
    expect(by('performanceRules.deliveryWords').value).toBe('low energy: quiet · slow pace: deliberate · high energy: urgent · fast pace: brisk');
    expect(by('pronunciation').value).toBe("none (the project's approved list applies)");
    expect(rows.filter((r) => r.note).map((r) => [r.path, r.note])).toEqual([
      ['providerSettings.style', 'not sent to eleven_v4'],
      ['providerSettings.speakerBoost', 'not sent to eleven_v4'],
      ['providerSettings.speed', 'not sent to eleven_v4'],
    ]);
  });

  it('uses the descriptors for "not sent to" when the server does not say, and keeps a key no descriptor names', () => {
    const rows = configRows(effective({ model: 'eleven_v3', providerSettings: { stability: 0.5, similarity: 0.75, legacyKey: 'x' } }), {}, ELEVENLABS_SETTINGS);
    expect(rows.filter((r) => r.path.startsWith('providerSettings.')).map((r) => [r.label, r.value, r.note])).toEqual([
      ['Stability', '0.5', null],
      ['Similarity', '0.75', 'not sent to eleven_v3'],
      ['legacyKey', 'x', null],
    ]);
  });

  it('describes overrides as the engine does', async () => {
    const { describeOverrides: engineDescribe } = await engine();
    const cases: VoiceConfigOverrides[] = [
      {},
      { providerSettings: { stability: 0.4 } },
      { strategy: 'PLAIN' },
      { strategy: 'EXPRESSIVE', context: { previousChars: 0, nextChars: 0, stitch: false }, numberStyle: 'US', chunking: { minWords: 13, maxWords: 20 } },
      { performanceRules: { maxMarksPerChunk: 1, resetWord: 'plain', paceSpeed: { SLOW: 0.9, FAST: 1.1 }, emotionWords: { REFLECTIVE: null, CURIOUS: 'curious', TENSE: 'tense', SOMBER: 'somber', EXCITED: 'excited' } }, providerSettings: { stability: 0.3, speakerBoost: false } },
      { context: { previousChars: 200, nextChars: 120, stitch: true } },
    ];
    for (const o of cases) expect(describeOverrides(o), JSON.stringify(o)).toBe(engineDescribe(o));
    expect(describeOverrides({ providerSettings: { stability: 0.4 } })).toBe('stability 0.4');
    expect(describeOverrides({ strategy: 'EXPRESSIVE', providerSettings: { stability: 0.3 } })).toBe('performance expressive, stability 0.3');
    expect(describeOverrides(null)).toBe('none');
  });

  it('refuses overrides before they are sent: a take’s chunk size, settings the provider does not let be overridden, values out of range', () => {
    const fixed: VoiceSettingDescriptor = { key: 'warmth', label: 'Warmth', help: '', kind: 'NUMBER', default: 0.5, min: 0, max: 1, models: null, overridable: false };
    const settings = [...ELEVENLABS_SETTINGS, fixed];
    expect(overrideProblems({ providerSettings: { stability: 0.4 }, strategy: 'PLAIN' }, settings, 'PROJECT')).toEqual([]);
    expect(overrideProblems({ chunking: { minWords: 13, maxWords: 20 } }, settings, 'RUN')).toEqual([]);
    expect(overrideProblems({ chunking: { minWords: 13, maxWords: 20 } }, settings, 'TAKE')).toHaveLength(1);
    expect(overrideProblems({ providerSettings: { warmth: 0.2, stability: 1.4, tempo: 1 } }, settings, 'PROJECT')).toEqual(['Warmth: set on the profile only', 'Stability: 0 to 1', 'tempo: not a setting of this provider']);
    expect(overrideProblems({ chunking: { minWords: 30, maxWords: 20 } }, settings, 'PROJECT')).toEqual(['chunking.minWords: minWords must be below maxWords']);
  });

  it('reads a version as a configuration with no layers', () => {
    const c = effective();
    expect(versionEffective({ config: c, provider: 'elevenlabs', voiceId: 'voice-1', modelId: 'eleven_v4', language: 'en', outputFormat: 'mp3_44100_128' })).toEqual(c);
  });

  it('sends only what an editor set', () => {
    expect(pruneOverrides({ strategy: undefined, providerSettings: { stability: undefined }, performanceRules: {}, numberStyle: 'US' })).toEqual({ numberStyle: 'US' });
    expect(isEmptyOverrides({ providerSettings: {} })).toBe(true);
    expect(isEmptyOverrides({ providerSettings: { stability: 0.4 } })).toBe(false);
    expect(sameOverrides({ strategy: 'PLAIN', providerSettings: { speed: 1, stability: 0.4 } }, { providerSettings: { stability: 0.4, speed: 1 }, strategy: 'PLAIN', numberStyle: undefined })).toBe(true);
    expect(sameOverrides({ providerSettings: { stability: 0.4 } }, { providerSettings: { stability: 0.45 } })).toBe(false);
  });

  it('words a difference from the run as the engine does', async () => {
    const { configDifferences: engineDifferences } = await engine();
    const run = effective();
    const pairs: EffectiveVoiceConfig[] = [
      effective(),
      effective({ providerSettings: { ...run.providerSettings, stability: 0.4 } }),
      effective({ voiceId: 'voice-2', strategy: 'PLAIN', context: { previousChars: 0, nextChars: 0, stitch: false }, numberStyle: 'US' }),
      effective({ performanceRules: { ...run.performanceRules, maxMarksPerChunk: 1, paceSpeed: { SLOW: 0.9, FAST: 1.06 } } }),
      effective({ pronunciation: { rules: [{ term: 'Haarlem', method: 'ALIAS', pronunciation: 'Harlem' }, { term: 'Thijs', method: 'IPA', pronunciation: 'tɛis' }] } }),
    ];
    for (const b of pairs) expect(configDifferences(run, b)).toEqual(engineDifferences(run, b, 'RUN'));
    expect(configDifferences(run, pairs[1]!)).toEqual(['stability: 0.4 (run: 0.5)']);
    expect(configDifferences(run, pairs[4]!)).toEqual(['pronunciation rules: Haarlem (alias Harlem), Thijs (ipa tɛis) (run: none)']);
    // The same rules written with their keys in another order are the same rules.
    const reordered = effective({ pronunciation: { rules: [{ pronunciation: 'Harlem', method: 'ALIAS', term: 'Haarlem' } as never, { pronunciation: 'tɛis', term: 'Thijs', method: 'IPA' } as never] } });
    expect(configDifferences(pairs[4]!, reordered)).toEqual([]);
    expect(engineDifferences(pairs[4]!, reordered, 'RUN')).toEqual([]);
  });
});

describe('the production profile', () => {
  const profile = { name: 'Tulip narrator', version: 1 } as VoicePlanView['profile'];

  it('says how its version is chosen', () => {
    expect(productionMode({ mode: 'FOLLOW', profile, newer: null })).toBe('follows the current version');
    expect(productionMode({ mode: 'PIN', profile, newer: { id: 'x', version: 2 } })).toBe('pinned to v1 (v2 available)');
    expect(productionMode({ mode: 'PIN', profile, newer: null })).toBe('pinned to v1');
    expect(productionMode({ mode: 'DEFAULT', profile, newer: null })).toBe('library default');
  });

  it("says when it is the channel's voice (the project chose none)", () => {
    expect(productionMode({ mode: 'CHANNEL', profile, newer: null })).toBe("the channel's voice (follows its current version)");
    expect(productionMode({ mode: 'CHANNEL', profile, newer: null, channel: { name: 'Say What?', family: { id: 'f', name: 'Say What narrator' }, requireExplicit: true } })).toBe("Say What?'s voice (follows its current version)");
    expect(['FOLLOW', 'PIN', 'DEFAULT'].map((mode) => productionModeWord({ mode: mode as 'FOLLOW' | 'PIN' | 'DEFAULT' }))).toEqual(['follows', 'pinned', 'library default']);
    // The channel's voice is never called the library default.
    expect(productionModeWord({ mode: 'CHANNEL', channel: { name: 'Say What?', family: { id: 'f', name: 'Say What narrator' }, requireExplicit: true } })).toBe("Say What?'s voice");
  });

  it('offers no voice of the project’s own as following the channel, in a channel; as the library default, out of one', () => {
    const house = { name: 'House narrator', version: 3 };
    expect(noOwnVoiceLabel(null, house)).toBe('The library default (House narrator v3)');
    expect(noOwnVoiceLabel(null, null)).toBe('The library default');
    expect(noOwnVoiceLabel({ name: 'Say What?', family: { id: 'f', name: 'Say What narrator' }, requireExplicit: true }, house)).toBe("Follow Say What?'s voice (Say What narrator, its current version)");
    expect(noOwnVoiceLabel({ name: 'Say What?', family: null, requireExplicit: true }, house)).toBe("Follow Say What?'s voice (none set yet: no run until the channel has one)");
    expect(noOwnVoiceLabel({ name: 'History & Economics', family: null, requireExplicit: false }, house)).toBe("Follow History & Economics's voice (none set: the library default (House narrator v3))");
  });

  it('is refused for a run’s chunks with its reason: a problem, another language or another output format', () => {
    const run = effective();
    expect(productionRefusal(run, { problem: null, effective: effective({ voiceId: 'other' }), profile })).toBeNull();
    expect(productionRefusal(run, { problem: 'Profile Tulip narrator v1 is for mock; the configured voice provider is elevenlabs', effective: null, profile: null })).toMatch(/is for mock/);
    expect(productionRefusal(run, { problem: null, effective: null, profile: null })).toMatch(/no production profile yet/);
    expect(productionRefusal(run, { problem: null, effective: effective({ language: 'es' }), profile })).toBe('The production profile Tulip narrator v1 is for es; this run is en');
    expect(productionRefusal(run, { problem: null, effective: effective({ outputFormat: 'wav_22050' }), profile })).toMatch(/^The production profile Tulip narrator v1 makes wav_22050 and this run is mp3_44100_128: clips of one run share a format/);
  });
});

describe('profiles and takes', () => {
  it('name a version, and its family’s name now after a rename', () => {
    expect(profileLabel({ name: 'Tulip narrator', version: 2, familyName: 'Tulip narrator' })).toBe('Tulip narrator v2');
    expect(profileLabel({ name: 'House narrator', version: 1, familyName: 'Classic narrator' })).toBe('House narrator v1 (now Classic narrator)');
    expect(profileLabel({ name: 'House narrator', version: 1, familyName: null })).toBe('House narrator v1');
  });

  it('say how a version was made', () => {
    expect(originText({ kind: 'RUN', runId: 'r', run: 3, projectId: 'p', project: 'tulip-mania', experiment: 'Acceptance experiment', variant: 'C expressive', takeId: null, reconstructed: true })).toBe(
      'saved from voice run 3 of tulip-mania (Acceptance experiment — C expressive), reconstructed from before saved profiles',
    );
    expect(originText({ kind: 'RUN', runId: 'r', run: 9, projectId: 'p', project: 'tulip-mania', experiment: null, variant: null, takeId: 't', reconstructed: false })).toBe('saved from a take of voice run 9 of tulip-mania');
    expect(originText({ kind: 'EDIT', basedOnVersion: 1 })).toBe('an edit of v1');
    expect(originText({ kind: 'DUPLICATE', fromFamily: 'House narrator', fromVersion: 2 })).toBe('a duplicate of House narrator v2');
    expect(originText({ kind: 'LEGACY' })).toBe('made before saved profiles');
  });

  it('label a take by what it was made with: nothing for the run’s configuration', () => {
    const ref = { familyId: null, familyName: 'Tulip narrator', versionId: '0', version: 2, name: 'Tulip narrator' };
    const take = (c: Partial<VoiceTakeConfigView>): VoiceTakeConfigView => ({ base: 'RUN', override: null, profile: ref, reconstructed: false, differs: [], identityDiffers: false, ...c });
    expect(takeLabels(take({}), null)).toEqual({ production: null, override: null, differs: null });
    expect(takeLabels(take({ base: 'PRODUCTION', differs: ['stability: 0.4 (run: 0.5)'] }), null)).toEqual({ production: 'production profile · Tulip narrator v2', override: null, differs: 'differs from the run: stability: 0.4 (run: 0.5)' });
    expect(takeLabels(take({ override: { strategy: 'PLAIN' }, differs: ['performance: plain (run: expressive)'] }), null)).toEqual({ production: null, override: 'temporary override · performance plain', differs: 'differs from the run: performance: plain (run: expressive)' });
    // An A/B take's strategy is its variant: no override label for it alone.
    expect(takeLabels(take({ override: { strategy: 'EXPRESSIVE' }, differs: ['performance: expressive (run: restrained)'] }), 'B expressive')).toEqual({ production: null, override: null, differs: null });
    expect(takeLabels(take({ override: { strategy: 'EXPRESSIVE', providerSettings: { stability: 0.3 } }, differs: ['performance: expressive (run: restrained)', 'stability: 0.3 (run: 0.5)'] }), 'B expressive')).toEqual({
      production: null,
      override: 'temporary override · stability 0.3',
      differs: 'differs from the run: stability: 0.3 (run: 0.5)',
    });
  });
});

describe('reviewing a run', () => {
  const none = { approved: 0, skipped: 0, alreadyApproved: 0, blocked: [], waiting: [], listen: [], listenMore: 0 };
  const result = (r: Partial<Parameters<typeof approveAllText>[0]>) => ({ ...none, total: 11, ...r });

  it('say what "Approve all takes" did in plain words', () => {
    expect(approveAllText(result({ approved: 11 }))).toBe('Approved 11 takes');
    expect(approveAllText(result({ approved: 1, total: 1 }))).toBe('Approved 1 take');
    // The Tulip Mania press that showed "0 approved": every take was approved already.
    expect(approveAllText(result({ alreadyApproved: 11 }))).toBe('All 11 takes were already approved');
    expect(approveAllText(result({ alreadyApproved: 1, total: 1 }))).toBe('The take was already approved');
    expect(approveAllText(result({ approved: 9, skipped: 2, blocked: ['#4', '#7'] }))).toBe('Approved 9; 2 need a look first (blocking findings on #4, #7)');
    expect(approveAllText(result({ skipped: 1, alreadyApproved: 10, blocked: ['#4'] }))).toBe('None approved; 1 needs a look first (blocking findings on #4); 10 were already approved');
    expect(approveAllText(result({ approved: 3, alreadyApproved: 8 }))).toBe('Approved 3 takes; 8 were already approved');
    expect(approveAllText(result({ alreadyApproved: 10, waiting: ['#5'] }))).toBe('No take was approved; 10 were already approved; 1 has no take to approve yet (#5)');
    expect(approveAllText(result({ total: 0 }))).toBe('This run has no takes yet');
  });

  it('say which parts still say a corrected name the old way, and what recording them again costs (KI-973)', () => {
    // One part for each price.
    const parts = (...usd: (number | null)[]) =>
      usd.map((estimatedUsd, i) => ({ chunkId: `c${i}`, ref: `#${i + 1}`, terms: ['Thijs'], estimatedUsd }));
    const it = (...usd: (number | null)[]) => oldReadingsText(parts(...usd), { mock: false, it: true });
    const p = 0.0167;
    expect(it(p, p, p)).toBe('3 parts still say it the old way: record them again, about US$0.05');
    expect(it(0.02)).toBe('1 part still says it the old way: record it again, about US$0.02');
    expect(it(0.004)).toBe('1 part still says it the old way: record it again, under US$0.01');
    expect(it(p, null)).toBe('2 parts still say it the old way: record them again, the cost is not known yet');
    expect(it()).toBeNull();
    expect(oldReadingsText(parts(p, p), { mock: false })).toBe(
      '2 parts still say a name the old way: record them again, about US$0.03',
    );
    expect(oldReadingsText(parts(0), { mock: true, it: true })).toBe(
      '1 part still says it the old way: record it again, MOCK voice: no cost',
    );
  });

  it('offer to record them again only where that undoes nothing (KI-973)', () => {
    type Page = Parameters<typeof oldReadingsNext>[0];
    const old = { runId: 'r1', run: 1, mock: false, kept: null, parts: [], noPhonemes: [] };
    const page = (status: string, over: Partial<Page> = {}): Page => ({
      project: { status },
      oldReadings: old,
      editorial: { generate: { allowed: true, reason: null }, approve: { allowed: true, reason: null } },
      activeJob: null,
      ...over,
    });
    expect(oldReadingsNext(page('VOICE_REVIEW'), 2)).toEqual({ offer: true, note: null });
    expect(oldReadingsNext(page('VOICE_COMPLETE'), 2)).toEqual({
      offer: true,
      note: 'The narration is approved: once these parts are recorded, it needs approving again.',
    });
    // Story 1 is finished and stands at VOICE_COMPLETE: a take for a cent or two would undo its storyboard and video.
    const finished = oldReadingsNext(page('VOICE_COMPLETE', { oldReadings: { ...old, kept: 'STORYBOARD' } }), 1);
    expect(finished.offer).toBe(false);
    expect(finished.note).toMatch(/^The storyboard is already timed on this recording, so the story keeps it/);
    // The presenter's narration is never timed on a storyboard: the episode keeps it once his parts are made.
    const frame = oldReadingsNext(page('VOICE_COMPLETE', { oldReadings: { ...old, kept: 'PRESENTER_PARTS' } }), 1);
    expect(frame.offer).toBe(false);
    expect(frame.note).toMatch(/^The presenter's parts are already made, so the episode keeps the recording/);
    const one = [{ chunkId: 'c1', ref: '#1', terms: ['Thijs'], estimatedUsd: 0.05 }];
    expect(oldReadingsText(one, { mock: false, it: true, offer: finished.offer })).toBe(
      '1 part still says it the old way',
    );
    const closed = { generate: { allowed: false, reason: 'x' }, approve: { allowed: false, reason: 'x' } };
    expect(oldReadingsNext(page('STORYBOARD_REVIEW', { editorial: closed }), 1).offer).toBe(false);
    const running = page('VOICE_GENERATING', { editorial: closed, activeJob: {} as Page['activeJob'] });
    expect(oldReadingsNext(running, 1).note).toMatch(/^A voice job is running/);
  });

  it('stops the approval of the whole narration while a part says it the old way, not of one that is kept (KI-973)', () => {
    const old = (n: number, kept: 'STORYBOARD' | null = null) =>
      ({ oldReadings: { kept, parts: Array.from({ length: n }, () => ({})) } }) as unknown as Parameters<typeof oldNamesStop>[0];
    expect(oldNamesStop(old(1))).toBe('1 part still says a name the old way: record it again first, in the box at the top of the run.');
    expect(oldNamesStop(old(2))).toBe('2 parts still say a name the old way: record them again first, in the box at the top of the run.');
    for (const none of [old(0), old(2, 'STORYBOARD'), { oldReadings: null }]) expect(oldNamesStop(none)).toBeNull();

    const gate = (v: Parameters<typeof oldNamesStop>[0]) => {
      const editorial = { approve: { allowed: true, reason: null } };
      const view = { ...v, runs: [], project: { status: 'VOICE_REVIEW' }, editorial } as unknown as VoiceView;
      const node = createElement(MemoryRouter, null, createElement(Gate, { view, projectId: 'p1' }));
      return renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, node));
    };
    const off = (html: string, label: string) => new RegExp(`<button disabled=""[^>]*>${label}</button>`).test(html);
    expect(off(gate(old(1)), 'Approve narration')).toBe(true);
    // Sending it back stays open.
    expect(off(gate(old(1)), 'Send back')).toBe(false);
    expect(gate(old(1))).toContain('1 part still says a name the old way');
    expect(off(gate(old(0)), 'Approve narration')).toBe(false);
  });

  it('say that a voice cannot use phonemes, and what to do instead (KI-973)', () => {
    expect(noPhonemesText([])).toBeNull();
    expect(noPhonemesText(['Thijs'])).toBe(
      'This voice cannot use the phonemes given for Thijs: choose "Say it as (alias)" and write how it sounds.',
    );
  });

  it('put the takes worth a listen in one line for the activity log (KI-973)', () => {
    expect(takesToHearText({ listen: [], listenMore: 0 })).toBeNull();
    const listen = [
      { why: '"1637" was read as "sixteen thirty-seven"', refs: ['#3', '#7'] },
      { why: 'read unusually fast or slow', refs: ['#4'] },
    ];
    expect(takesToHearText({ listen, listenMore: 2 })).toBe(
      '"1637" was read as "sixteen thirty-seven" (#3, #7); read unusually fast or slow (#4); and 2 more',
    );
  });

  // The Tulip Mania audition's QA: two red findings that stop only the final narration, the takes' own findings beside them.
  const qa: VoiceQaFinding[] = [
    { kind: 'TAKE_UNREVIEWED', severity: 'BLOCKING', ref: '#1', detail: 'Take 1 is not approved yet' },
    { kind: 'TAKE_UNREVIEWED', severity: 'BLOCKING', ref: '#2', detail: 'Take 1 is not approved yet' },
    { kind: 'MISSING_ALIGNMENT', severity: 'BLOCKING', ref: '#4', detail: 'No timestamps came back' },
    { kind: 'TAKE_REJECTED', severity: 'BLOCKING', ref: '#7', detail: 'The current take (2) was rejected' },
    { kind: 'MOCK_AUDIO', severity: 'WARNING', ref: '#1', detail: 'MOCK audio' },
    { kind: 'SPOKEN_FORM_CHECK', severity: 'WARNING', ref: '#3', detail: '"1637" was read as "sixteen thirty-seven"' },
    { kind: 'INCOMPLETE_NARRATION', severity: 'BLOCKING', ref: null, detail: 'An audition run narrates 10 of 80 blocks: only a full run can be approved as the narration' },
    { kind: 'PRONUNCIATION_UNRESOLVED', severity: 'BLOCKING', ref: null, detail: 'Pronunciations to decide: Gaergoedt, Haarlem, Thijs' },
    { kind: 'CONFIGURATION_DIFFERS', severity: 'WARNING', ref: '#2', detail: "Chunk 2's take 2 was made with a temporary override" },
  ];

  it('split the findings into what stops approving takes and what stops the final narration', () => {
    const split = splitFindings(qa);
    expect(split.toReview).toBe(2);
    expect(split.takes.map((f) => f.kind)).toEqual(['MISSING_ALIGNMENT', 'TAKE_REJECTED']);
    // A take made with another voice is a warning: worth a listen, it stops neither a take nor the final narration.
    expect(split.checks.map((f) => f.kind)).toEqual(['MOCK_AUDIO', 'SPOKEN_FORM_CHECK', 'CONFIGURATION_DIFFERS']);
    expect(split.final.map((f) => f.kind)).toEqual(['INCOMPLETE_NARRATION', 'PRONUNCIATION_UNRESOLVED']);
    expect(split.final.every((f) => f.severity === 'BLOCKING')).toBe(true);
    expect(splitFindings([])).toEqual({ toReview: 0, takes: [], checks: [], final: [] });
  });

  it('say what the final-narration findings do not stop', () => {
    expect(finalNote({ kind: 'AUDITION', stale: false })).toMatch(/^None of this stops approving takes or storyboarding this audition/);
    expect(finalNote({ kind: 'SECTION', stale: false })).toMatch(/storyboarding this run:/);
    expect(finalNote({ kind: 'FULL', stale: false })).toMatch(/^These stop this run being approved as the film's final narration/);
    expect(finalNote({ kind: 'AUDITION', stale: true })).toMatch(/older version of the script: it can no longer be storyboarded/);
    // A part of an episode is recorded whole, and nothing is storyboarded from a part of it (KI-975).
    const note = (kind: 'FULL' | 'AUDITION', stale = false) => finalNote({ kind, stale }, 'EPISODE_STORY');
    expect(note('AUDITION')).toBe('This run is only a part: what counts is a recording of the whole story.');
    expect(note('FULL')).toBe('These stop the narration being approved; they do not stop approving its takes.');
    expect(finalNote({ kind: 'FULL', stale: true }, 'EPISODE_FRAME')).toMatch(/record the presenter’s lines again\.$/);
  });

  it('list every run with its approved takes, the chosen one starred', () => {
    const r = { number: 3, label: 'Acceptance experiment — C expressive', variant: 'C expressive', stale: false, chunkCount: 11, takes: { APPROVED: 4, IN_REVIEW: 7 } };
    expect(runOption(r, true)).toBe('Run 3 · C expressive · 4/11 approved · ★ your chosen run');
    expect(runOption({ ...r, number: 1, variant: null, label: 'Opening audition: blocks 1.1–1.4 (about 40 s planned)', takes: {}, stale: true }, false)).toBe('Run 1 · Opening audition: blocks 1.1–1.4 (about 40 s planned) · 0/11 approved · older script');
  });
});

/** A name on the voice page: detected and undecided, with the suggestion given. */
const nameRow = (
  term: string,
  suggestion: [method: 'DEFAULT' | 'ALIAS' | 'IPA', pronunciation: string | null] | null = null,
  over: Partial<VoicePronunciationView> = {},
): VoicePronunciationView => ({
  id: `id-${term}`,
  term,
  kind: 'NAME',
  method: 'DEFAULT',
  pronunciation: null,
  status: 'PENDING',
  source: 'DETECTED',
  hint: null,
  notes: null,
  updatedBy: null,
  updatedAt: '2026-12-26T00:00:00.000Z',
  withdrawn: null,
  proposal: pronunciationProposalView(
    suggestion && { method: suggestion[0], pronunciation: suggestion[1], confidence: 0.9, note: 'A town.' },
  ),
  ...over,
});
const askable = (without: number, over: Partial<VoiceNamesView> = {}): VoiceNamesView => ({
  without,
  asks: without,
  estimateUsd: 0.05,
  mock: false,
  approves: false,
  onItsWay: false,
  failed: false,
  unanswered: [],
  ...over,
});

describe('how names are said: suggestions, and several names at once (KI-993)', () => {
  const ALKMAAR = nameRow('Alkmaar', ['DEFAULT', null]);
  const HAARLEM = nameRow('Haarlem', ['ALIAS', 'HAR-lem']);
  const label = (rows: VoicePronunciationView[], names: VoiceNamesView | null) =>
    namesHelp({ pronunciations: rows, names }).ask?.label ?? null;
  const [A, B, C] = [nameRow('Alkmaar'), nameRow('Haarlem'), nameRow('Thijs')];

  it('offers suggestions while an undecided name has none, with the price the server gives on the button', () => {
    expect(label([A, B], askable(2))).toBe('Suggest how to say them (about $0.05)');
    // The figure is the server's own, never one of this page's.
    expect(label([A, B], askable(2, { estimateUsd: 0.07 }))).toBe('Suggest how to say them (about $0.07)');
    expect(label([A], askable(1))).toBe('Suggest how to say it (about $0.05)');
    expect(label([ALKMAAR, B, C], askable(2))).toBe('Suggest how to say the other 2 (about $0.05)');
    expect(label([ALKMAAR, HAARLEM, C], askable(1))).toBe('Suggest how to say the other one (about $0.05)');
    // One call takes 40 names: a longer list is asked about in parts, each with its price.
    expect(label([A, B, C], askable(57, { asks: 40 }))).toBe('Suggest how to say 40 of them (about $0.05)');
    expect(label([A, B], askable(2, { mock: true, estimateUsd: 0 }))).toBe(
      'Suggest how to say them (practice: it costs nothing)',
    );
    // Nothing to ask for: every one has a suggestion, they are on their way, or the server offers none here.
    expect(label([ALKMAAR, HAARLEM], askable(0))).toBeNull();
    expect(label([A, B], askable(2, { onItsWay: true }))).toBeNull();
    expect(label([A, B], null)).toBeNull();
  });

  it("writes the price in the owner's own currency too, where a rate is set", () => {
    setDisplayCurrency({ currency: 'AUD', rate: 1.5 });
    try {
      expect(label([A, B], askable(2))).toBe('Suggest how to say them (about $0.05, about A$0.08)');
    } finally {
      setDisplayCurrency(null);
    }
  });

  it('says what the tap will do: only suggest at Manual, decide the sure ones where the channel does so itself', () => {
    const note = (approves: boolean) => namesHelp({ pronunciations: [A], names: askable(1, { approves }) }).ask?.note;
    expect(note(false)).toBe('You get a suggestion beside each name. Nothing is decided until you tap.');
    expect(note(true)).toMatch(/^The names it is sure of are decided at once; each of the others gets a suggestion/);
  });

  it('says that they are on their way, that a tap failed, or which names got nothing, each with the way on', () => {
    const status = (over: Partial<VoiceNamesView>) =>
      namesHelp({ pronunciations: [A, B], names: askable(2, over) }).status;
    expect(status({})).toBeNull();
    expect(status({ onItsWay: true, failed: true })).toMatch(/^Suggestions are on their way\./);
    expect(status({ failed: true })).toBe(SUGGESTIONS_FAILED);
    expect(SUGGESTIONS_FAILED).toMatch(/nothing was decided\. Try again in a minute, or decide each name yourself/);
    expect(status({ unanswered: ['Haarlem'] })).toBe(
      'No suggestion came back for “Haarlem”: decide it yourself below.',
    );
    expect(status({ unanswered: ['A', 'B'] })).toBe(
      'No suggestion came back for “A” and “B”: decide them yourself below.',
    );
    expect(status({ unanswered: ['A', 'B', 'C', 'D', 'E'] })).toContain('for “A”, “B”, “C” and 2 more:');
  });

  it('takes every suggestion shown with one tap, from two on, and exactly those', () => {
    const { useAll, asWritten } = namesHelp({
      pronunciations: [
        ALKMAAR,
        HAARLEM,
        C,
        // Decided, flagged, being decided or no longer in the script: a tap for several leaves them alone.
        nameRow('Tulp', ['ALIAS', 'tulp'], { status: 'APPROVED', updatedBy: 'owner' }),
        nameRow('Delft', ['ALIAS', 'delft'], { status: 'FLAGGED', updatedBy: 'owner' }),
        nameRow('Leiden', ['ALIAS', 'LY-den'], { updatedBy: 'owner' }),
        nameRow('Meet Thijs', ['ALIAS', 'tice'], { withdrawn: 'Thijs' }),
        // And one no recording waits for: the voice profile's rule says it, or the script no longer does.
        nameRow('Gouda', ['ALIAS', 'GOW-da'], { notNeeded: { ruleSays: 'Say it like “HOW-da”' } }),
        nameRow('Texel', ['ALIAS', 'TES-sel'], { notNeeded: { ruleSays: null } }),
      ],
      names: askable(1),
    });
    expect(useAll).toEqual({
      label: 'Use all 2 suggestions',
      names: [
        { id: 'id-Alkmaar', method: 'DEFAULT', pronunciation: null },
        { id: 'id-Haarlem', method: 'ALIAS', pronunciation: 'HAR-lem' },
      ],
      says: [
        { term: 'Alkmaar', saying: 'Say it as it is written' },
        { term: 'Haarlem', saying: 'Say it like “HAR-lem”' },
      ],
    });
    expect(asWritten).toMatchObject({
      label: 'Say the other one as written',
      names: [{ id: 'id-Thijs', method: 'DEFAULT', pronunciation: null }],
    });
    expect(namesHelp({ pronunciations: [ALKMAAR, C], names: askable(1) }).useAll).toBeNull();
  });

  it('says the names without a suggestion as they are written with one tap, also with no suggestion at all', () => {
    const written = (rows: VoicePronunciationView[]) => namesHelp({ pronunciations: rows, names: null }).asWritten;
    expect(written([A, B, C])).toMatchObject({ label: 'Say all 3 of them as written' });
    expect(written([ALKMAAR, B, C])).toMatchObject({ label: 'Say the other 2 as written' });
    expect(written([ALKMAAR, B, C])!.names.map((n) => n.id)).toEqual(['id-Haarlem', 'id-Thijs']);
    // "As written" for a name the voice profile says already would switch the profile's rule off (KI-993).
    const ruled = nameRow('Haarlem', null, { notNeeded: { ruleSays: 'Say it like “HAR-lem”' } });
    const gone = nameRow('Leiden', null, { notNeeded: { ruleSays: null } });
    expect(written([A, ruled, C, gone])!.names.map((n) => n.id)).toEqual(['id-Alkmaar', 'id-Thijs']);
    expect(written([A, ruled, gone])).toBeNull();
    // One name has its own Save, and names that all have a suggestion have theirs.
    expect(written([A])).toBeNull();
    expect(written([ALKMAAR, HAARLEM])).toBeNull();
  });

  it('says of an open name that no recording waits for it, why, and what deciding it would do', () => {
    expect(notNeededText({ notNeeded: { ruleSays: 'Say it like “HAR-lem”' } })).toBe(
      'The voice profile already says how: Say it like “HAR-lem”. ' +
        'There is nothing to decide; what you save here takes its place in this project.',
    );
    expect(notNeededText({ notNeeded: { ruleSays: null } })).toBe(
      'No approved script says this name now, so no recording waits for it.',
    );
    for (const x of [{ notNeeded: null }, {}]) expect(notNeededText(x)).toBeNull();
  });

  it('says how many a tap decided, and leaves no doubt about a name that changed meanwhile', () => {
    expect(approvedText({ approved: 3, changed: [] })).toBe('3 names are decided.');
    expect(approvedText({ approved: 1, changed: ['Haarlem'] })).toBe(
      '1 name is decided. “Haarlem” was decided meanwhile and is left as it is.',
    );
    expect(approvedText({ approved: 0, changed: ['A', 'B'] })).toBe(
      'Your tap decided nothing: “A” and “B” were decided meanwhile and are left as they are.',
    );
    expect(approvedText({ approved: 0, changed: ['A'] })).toBe(
      'Your tap decided nothing: “A” was decided meanwhile and is left as it is.',
    );
    expect(suggestedText({ onItsWay: false, suggested: ['A'], approved: [] })).toBeNull();
    expect(suggestedText({ onItsWay: false, suggested: [], approved: ['A', 'B'] })).toBe(
      '2 names are decided: “A” and “B”.',
    );
  });

  it("a tap that failed says the server's sentence, or what is so when no answer came", () => {
    expect(suggestError(new ApiError(503, SUGGESTIONS_FAILED, null))).toBe(SUGGESTIONS_FAILED);
    for (const lost of [new TypeError('Failed to fetch'), new ApiError(504, 'HTTP 504', null)]) {
      const said = suggestError(lost);
      expect(said).toMatch(/^The answer did not reach this page\. .* wait a few minutes before you ask again\. /);
      // A server that stopped in the middle of the call has lost its answer: asking again is then paid again.
      expect(said).not.toMatch(/twice|paid/);
    }
  });

  it('decides one name the plain way: as it is written while the box is empty, else as the owner writes it', () => {
    const decided = { status: 'APPROVED' as const };
    const alias = { method: 'ALIAS' as const, pronunciation: 'HAR-lem' };
    const ipa = { method: 'IPA' as const, pronunciation: 'ˈhaːrlɛm' };
    const written = { method: 'DEFAULT', pronunciation: null, ...decided };
    const table: [string, Partial<VoicePronunciationView>, string, string, unknown][] = [
      ['new, box empty', {}, '', 'Say it as it is written', written],
      ['new, written', {}, ' HAR-lem ', 'Say it like “HAR-lem”', { ...alias, ...decided }],
      ['decided, as it is', { ...alias, ...decided }, 'HAR-lem', 'Say it like “HAR-lem”', null],
      ['decided, cleared', { ...alias, ...decided }, '', 'Say it as it is written', written],
      ['heard wrong', { ...alias, status: 'FLAGGED' }, 'HAR-lem', 'Say it like “HAR-lem”', { ...alias, ...decided }],
      // Sound letters are never lost by an empty box: only what is written there replaces them.
      ['sound letters, decided', { ...ipa, ...decided }, '', 'Say it as these sound letters show: ˈhaːrlɛm', null],
      ['sound letters, to check', ipa, '', 'Say it as these sound letters show: ˈhaːrlɛm', { ...ipa, ...decided }],
      ['sound letters, replaced', { ...ipa, ...decided }, 'HAR-lem', 'Say it like “HAR-lem”', { ...alias, ...decided }],
    ];
    for (const [what, over, text, says, input] of table) {
      expect(plainSaying(nameRow('Haarlem', null, over), text), what).toEqual({ says, input });
    }
    expect(plainStart(alias)).toBe('HAR-lem');
    expect(plainStart(ipa)).toBe('');
  });
});

describe('the Voice page of a part of an episode, and a link to the whole recording (KI-975)', () => {
  afterEach(() => vi.unstubAllGlobals());

  const said = (term: string, status: 'PENDING' | 'APPROVED', pronunciation: string | null = null) =>
    ({
      id: term,
      term,
      status,
      method: 'ALIAS',
      pronunciation,
      withdrawn: null,
    }) as VoiceView['pronunciations'][number];
  const plan = (over: Partial<VoicePlanView> = {}, estimate: Partial<VoicePlanView['estimate']> = {}) =>
    ({
      profile: { id: 'profile-1', name: 'The storyteller', version: 1 },
      chunks: [],
      estimate: {
        chunks: 26,
        words: 1200,
        characters: 7315,
        plannedSec: 482,
        estimatedCostUsd: 0.59,
        costBasis: 'ESTIMATED',
        costNote: '7315 characters × $0.080 per 1,000',
        needsConfirmation: true,
        ...estimate,
      },
      unresolvedPronunciations: [],
      blocked: null,
      configuration: { selectionRevision: 3 },
      ...over,
    }) as unknown as VoicePlanView;
  const run = (over: Partial<VoiceView['runs'][number]> = {}) =>
    ({
      id: 'run-9',
      number: 9,
      kind: 'FULL',
      label: 'The whole script',
      variant: null,
      stale: false,
      chunkCount: 26,
      takes: { IN_REVIEW: 26 },
      ...over,
    }) as VoiceView['runs'][number];
  const may = { allowed: true, reason: null };
  const voiceView = (over: Partial<VoiceView> = {}) =>
    ({
      project: { id: 'p2', slug: 'emu-war', title: 'The Great Emu War', status: 'SCRIPT_APPROVED' },
      script: { id: 'script-1', version: 2 },
      provider: {
        name: 'elevenlabs',
        mock: false,
        defaultModel: 'eleven_v4',
        defaultVoiceId: 'v',
        storage: 's3',
        durableStorage: true,
        settings: [],
        models: [],
      },
      production: {
        language: 'en',
        mode: 'CHANNEL',
        revision: 3,
        family: null,
        profile: null,
        newer: null,
        overrides: {},
        effective: null,
        problem: null,
        notices: [],
        channel: null,
      },
      library: [],
      runs: [],
      run: null,
      pronunciations: [],
      oldReadings: null,
      editorial: {
        generate: may,
        approve: { allowed: false, reason: 'The VOICE gate opens once a voice job has finished' },
      },
      activeJob: null,
      ...over,
    }) as unknown as VoiceView;
  type Kind = ProjectDetailView['kind'];

  it('opens an episode’s part on the whole of it, with what is not needed folded; a film on an audition, open', () => {
    expect(voiceOpens('FILM', undefined)).toMatchObject({
      scope: 'AUDITION',
      folded: false,
      tab: 'Audition & generate',
    });
    // A film's own step to the whole script opens on it, as it did.
    expect(voiceOpens('FILM', 'FULL')).toMatchObject({ scope: 'FULL', folded: true, tab: 'Audition & generate' });
    for (const kind of ['EPISODE_STORY', 'EPISODE_FRAME'] as const) {
      for (const linked of [undefined, 'FULL'] as const) {
        expect(voiceOpens(kind, linked)).toMatchObject({ scope: 'FULL', folded: true, tab: 'Record' });
      }
      expect(voiceOpens(kind, undefined).empty).not.toMatch(/audition/i);
      // What is said beside a run that is not the whole narration names the tab as this page has it.
      const what = kind === 'EPISODE_STORY' ? 'the whole story' : 'the presenter’s lines';
      expect(voiceOpens(kind, undefined).there).toBe(`Record ${what} on the Record tab`);
    }
    expect(voiceOpens('FILM', undefined).there).toBe('Narrate it on the Audition & generate tab');
  });

  it('beside a part or an old recording of a story, names the tab that is on the page', () => {
    const said = (kind: Kind, qa: 'INCOMPLETE_NARRATION' | 'STALE_SCRIPT') => {
      const stats = {
        averageChunkMs: null,
        longestChunkMs: null,
        shortestChunkMs: null,
        regenerations: 0,
        failures: 0,
        withAlignment: 0,
      };
      const shown = {
        ...run({ kind: qa === 'STALE_SCRIPT' ? 'FULL' : 'AUDITION', stale: qa === 'STALE_SCRIPT' }),
        scriptVersion: 1,
        strategy: 'natural',
        profile: { id: 'profile-1', name: 'The storyteller', version: 1 },
        characters: 900,
        cost: { totalUsd: 0, basis: 'MOCK', reported: [], reestimated: false },
        createdAt: '2026-12-25T00:00:00.000Z',
        configuration: {
          profile: { name: 'The storyteller', version: 1 },
          effective: DEFAULT_VOICE_PROFILE_CONFIG,
          provenance: {},
          ignored: [],
          overrides: {},
          reconstructed: false,
        },
        settings: { chunking: DEFAULT_VOICE_PROFILE_CONFIG.chunking, context: DEFAULT_VOICE_PROFILE_CONFIG.context },
        chunks: [],
        assembly: null,
        assemblies: [],
        qa: [{ kind: qa, severity: 'BLOCKING', ref: null, detail: 'Not the whole of it.' }],
        staleNote: null,
        stats,
      } as unknown as VoiceRunView;
      return page(kind, '?tab=run', { status: 'VOICE_REVIEW', view: { runs: [shown], run: shown } }).html;
    };
    for (const qa of ['INCOMPLETE_NARRATION', 'STALE_SCRIPT'] as const) {
      const story = said('EPISODE_STORY', qa);
      expect(story).toContain('>Record the whole story on the Record tab</button>');
      expect(story).toContain('>Record</button>');
      expect(story).not.toContain('Audition &amp; generate');
      expect(said('FILM', qa)).toContain('>Narrate it on the Audition &amp; generate tab</button>');
    }
  });

  it('opens with the record card only while recording it is what is next, never to pay for the same twice', () => {
    type Status = ProjectDetailView['status'];
    const now = (
      status: Status,
      over: Partial<VoiceView> = {},
      autopilot?: 'WORKING' | 'WAITING',
      from: Status | null = null,
    ) =>
      recordsNow(
        { status, failedFromStatus: from, ...(autopilot ? { autopilot: { state: autopilot } as never } : {}) },
        voiceView(over),
      );
    expect(now('SCRIPT_APPROVED')).toBe(true);
    expect(now('FAILED', { runs: [run()] }, undefined, 'VOICE_GENERATING')).toBe(true);
    // Something else failed, with the whole of it recorded: the page allows a new run, the card does not ask for one.
    expect(now('FAILED', { runs: [run()] }, undefined, 'VOICE_REVIEW')).toBe(false);
    expect(now('FAILED', { runs: [run()] }, undefined, 'VOICE_COMPLETE')).toBe(false);
    expect(now('VOICE_GENERATING', { runs: [run()] })).toBe(true); // sent back
    expect(now('VOICE_REVIEW')).toBe(true);
    expect(now('VOICE_REVIEW', { runs: [run({ kind: 'AUDITION' })] })).toBe(true);
    expect(now('VOICE_REVIEW', { runs: [run({ stale: true })] })).toBe(true);
    expect(now('VOICE_REVIEW', { runs: [run()] })).toBe(false); // recorded: it waits to be heard
    expect(now('VOICE_COMPLETE', { runs: [run()] })).toBe(false);
    const closed = { allowed: false, reason: 'A voice job is running' };
    expect(now('SCRIPT_APPROVED', { editorial: { generate: closed, approve: closed } })).toBe(false);
    expect(now('SCRIPT_APPROVED', {}, 'WORKING')).toBe(false);
    expect(now('SCRIPT_APPROVED', {}, 'WAITING')).toBe(true);
  });

  it('says on the Record tab that all of it is recorded already, before it is paid for again', () => {
    type Scope = Parameters<typeof recordsAllAgain>[0];
    const said = (status: ProjectDetailView['status'], runs: Parameters<typeof run>[0][], scope: Scope = 'FULL') =>
      recordsAllAgain(scope, { project: { status }, runs: runs.map((r) => run(r)) });
    expect(said('VOICE_REVIEW', [{}])).toMatch(/^All of it is already recorded: this records all of it again, at the/);
    const approved = said('VOICE_COMPLETE', [{}]);
    expect(approved).toMatch(/^All of it is already recorded and approved: .* needs your approval\.$/);
    // Not recorded whole, recorded from another script, sent back, or only a part of it asked for now.
    expect(said('VOICE_REVIEW', [])).toBeNull();
    expect(said('VOICE_REVIEW', [{ kind: 'AUDITION' }, { stale: true }])).toBeNull();
    expect(said('VOICE_GENERATING', [{}])).toBeNull();
    expect(said('VOICE_COMPLETE', [{}], 'SECTION')).toBeNull();
  });

  it('names on the project page whose narration is approved, and an audition only for a film', () => {
    expect(voiceGateNote('FILM')).toMatch(/^The film's final narration .* an audition is never the final narration\.$/);
    for (const [kind, whose] of [['EPISODE_STORY', 'The story’s'], ['EPISODE_FRAME', 'The presenter’s']] as const) {
      expect(voiceGateNote(kind)).toBe(
        `${whose} narration is approved on the Voice page, once all of it is recorded and every take is approved.`,
      );
    }
  });

  it('names the characters, the length and the price once, and asks with them before it starts', () => {
    expect(recordCard('EPISODE_STORY', plan())).toEqual({
      label: 'Record the whole story',
      facts: ['7,315 characters', 'about 8 min', '~$0.59 estimated'],
      question: 'Record the whole story now? 7,315 characters are sent to the voice, ~$0.59 estimated.',
      blocked: null,
      names: [],
      warning: null,
    });
    const lines = recordCard(
      'EPISODE_FRAME',
      plan({}, { characters: 900, plannedSec: 62, estimatedCostUsd: null, costBasis: 'UNPRICED' }),
    );
    expect(lines.label).toBe('Record the presenter’s lines');
    // A voice with no price: said, and no button that would spend an unknown amount; the ordinary way is named.
    expect(lines).toMatchObject({
      facts: ['900 characters', 'about 62 s', 'cost unknown (no price yet)'],
      question: null,
      names: [],
      blocked:
        'This voice has no price yet, so it is not started from this card. ' +
        'You can still record it the ordinary way below: Plan, then Generate.',
    });
    // A stand-in voice is named as one, and nothing is paid.
    const mock = recordCard('EPISODE_STORY', plan({}, { estimatedCostUsd: 0, costBasis: 'MOCK' }));
    expect(mock.facts).toContain('MOCK voice: no cost');
    expect(mock.question).toBe(
      'Record the whole story now? This is a practice voice: it costs nothing and speaks no words.',
    );
  });

  it('without a plan there is no price and nothing to say yes to', () => {
    expect(recordCard('EPISODE_STORY', null)).toEqual({
      label: 'Record the whole story',
      facts: null,
      question: null,
      blocked: null,
      names: [],
      warning: null,
    });
  });

  it('names what stops it: the names still to decide, or what the voice account says; a warning stops nothing', () => {
    const blocked = 'Decide the pronunciation list before generating the whole narration: Thijs, Haarlem';
    const waits = plan({ blocked, unresolvedPronunciations: ['Thijs', 'Haarlem'] });
    expect(recordCard('EPISODE_STORY', waits)).toMatchObject({
      question: null,
      names: ['Thijs', 'Haarlem'],
      blocked: 'First decide how these names are said: Thijs, Haarlem.',
    });
    // One decided since the plan was read.
    const one = recordCard('EPISODE_STORY', waits, [said('Thijs', 'APPROVED', 'Tice'), said('Haarlem', 'PENDING')]);
    expect(one.blocked).toBe('First decide how this name is said: Haarlem.');
    // All decided since: it does not go on asking for them.
    const all = [said('Thijs', 'APPROVED', 'Tice'), said('Haarlem', 'APPROVED', 'Harlem')];
    expect(recordCard('EPISODE_STORY', waits, all)).toMatchObject({
      question: null,
      names: [],
      blocked: 'The names are decided now: check again.',
    });
    const many = Array.from({ length: 9 }, (_, i) => `N${i + 1}`);
    expect(recordCard('EPISODE_STORY', plan({ blocked, unresolvedPronunciations: many })).blocked).toMatch(
      /said: N1, N2, N3, N4, N5 and 4 more\.$/,
    );
    const free =
      'The voice account is on the Free plan, which cannot be used for a published video. Upgrade it first.';
    expect(recordCard('EPISODE_STORY', plan({ blocked: free }))).toMatchObject({
      question: null,
      names: [],
      blocked: free,
    });
    const low = 'The voice account may run out of credits during this narration: 900 left, about 9,100 needed.';
    const warned = recordCard('EPISODE_STORY', plan({}, { costNote: `${low} 7315 characters × $0.080` }));
    expect(warned.warning).toContain(low);
    expect(warned.question).not.toBeNull();
  });

  it('reads the price again only when the script, the voice or the decided names change', () => {
    const key = (over: Partial<VoiceView> = {}) => JSON.stringify(recordPlanKey('p2', voiceView(over)));
    const first = key();
    // The first reading itself puts the names on the list, and they are decided one by one: no reading for each.
    expect(key({ pronunciations: [said('Thijs', 'PENDING'), said('Haarlem', 'PENDING')] })).toBe(first);
    expect(key({ pronunciations: [said('Thijs', 'APPROVED', 'Tice'), said('Haarlem', 'PENDING')] })).toBe(first);
    const decided = key({ pronunciations: [said('Thijs', 'APPROVED', 'Tice'), said('Haarlem', 'APPROVED', 'Harlem')] });
    expect(decided).not.toBe(first);
    expect(key({ pronunciations: [said('Haarlem', 'APPROVED', 'Harlem'), said('Thijs', 'APPROVED', 'Tice')] })).toBe(
      decided,
    );
    expect(
      key({ pronunciations: [said('Thijs', 'APPROVED', 'Tays'), said('Haarlem', 'APPROVED', 'Harlem')] }),
    ).not.toBe(decided);
    expect(key({ script: { id: 'script-2', version: 3 } })).not.toBe(first);
    expect(key({ production: { ...voiceView().production, revision: 4 } })).not.toBe(first);
    // KI-993: a name no recording waits for does not hold it back, decided or not.
    const spare = { ...said('Leiden', 'PENDING'), notNeeded: { ruleSays: null } };
    expect(key({ pronunciations: [said('Thijs', 'APPROVED', 'Tice'), said('Haarlem', 'APPROVED', 'Harlem'), spare] })).toBe(decided);
    // Nothing else on the page does: runs, jobs, takes.
    expect(key({ runs: [run()], editorial: { generate: may, approve: may } })).toBe(first);
  });

  /** The page as the server would draw it, with what it reads already read: no effects, no requests of its own. */
  function page(
    kind: Kind,
    search: string,
    over: {
      status?: ProjectDetailView['status'];
      from?: ProjectDetailView['status'];
      jobs?: Pick<ProjectDetailView['jobs'][number], 'type' | 'status'>[];
      view?: Partial<VoiceView>;
      plan?: VoicePlanView;
      /** The story's line on its episode (none: no episode names it). */
      line?: { state: string; doing: string; asks?: string };
    } = {},
  ) {
    const client = new QueryClient();
    const status = over.status ?? 'SCRIPT_APPROVED';
    const base = voiceView(over.view);
    const v = { ...base, project: { ...base.project, status } } as VoiceView;
    const project = {
      id: 'p2',
      slug: 'emu-war',
      title: 'The Great Emu War',
      kind,
      status,
      failedFromStatus: over.from ?? null,
      jobs: over.jobs ?? [],
      storyboard: null,
      script: { version: 2, status: 'APPROVED' },
      research: null,
      story: { pack: null, architecture: null },
      narration: { runs: v.runs.length, chosen: null, full: null },
      autopilot: { state: 'OFF' },
    };
    client.setQueryData(['project', 'emu-war'], project);
    client.setQueryData(['voice', 'emu-war', undefined], v);
    client.setQueryData(['health'], {
      realStages: ['SCRIPT', 'VOICE', 'VISUAL_PLAN', 'ANIMATION_RENDER'],
      episodes: true,
    });
    const episode = over.line && {
      href: '/episodes/ep-1',
      journey: { lanes: [{ n: 2, projectId: 'p2' }] },
      progress: { stories: [{ n: 2, ...over.line }] },
    };
    client.setQueryData(['episodes', 'all', status], episode ? [episode] : []);
    if (over.plan) client.setQueryData(recordPlanKey('p2', v), over.plan);
    const route = createElement(
      Routes,
      null,
      createElement(Route, { path: '/projects/:id/voice', element: createElement(VoicePage) }),
    );
    const html = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client },
        createElement(MemoryRouter, { initialEntries: [`/projects/emu-war/voice${search}`] }, route),
      ),
    );
    const plans = client
      .getQueryCache()
      .getAll()
      .filter((q) => q.queryKey[0] === 'voice-record-plan');
    return { html, plans, client };
  }
  const LINK = '?tab=generate&scope=full';

  it('a link to the whole recording: one card on top, its price and one button to tap, the tabs still there', () => {
    const { html, plans } = page('EPISODE_STORY', LINK, { plan: plan() });
    expect(html).toContain('7,315 characters · about 8 min · ~$0.59 estimated');
    expect(html).toMatch(
      /<button type="button" class="[^"]*min-h-11[^"]*"[^>]*data-record-all="true">Record the whole story<\/button>/,
    );
    expect(html.match(/data-record-card/g)).toHaveLength(1);
    // It stands before everything else to tap below the title, in place of the next-step card that led here.
    expect(html.indexOf('data-record-card')).toBeLessThan(html.indexOf('role="tablist"'));
    expect(html).not.toContain('data-next-step');
    for (const tab of ['Runs', 'Record', 'Pronunciation', 'Production profile'])
      expect(html).toContain(`>${tab}</button>`);
    // The ordinary way below it, set to the whole script, with the experiment folded under it.
    expect(html).toContain('<option value="FULL" selected="">The whole script</option>');
    expect(html).toMatch(/Plan \(nothing is generated\)[\s\S]*<details data-folded-experiment="true"><summary/);
    // Its price is read once: never again for a look away, a reconnection or a second visit.
    expect(plans).toHaveLength(1);
    const options = plans[0]!.options as Record<string, unknown>;
    expect(options.retry).toBe(false);
    const observed = plans[0]!.observers[0]?.options ?? options;
    expect(observed).toMatchObject({
      staleTime: Infinity,
      refetchOnMount: false,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
    });
  });

  it('reads that price with the free plan of the whole script, and nothing that is paid', async () => {
    const { plans } = page('EPISODE_FRAME', LINK);
    const asked: [string, unknown][] = [];
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
      // What the page reads for its amounts is no request about the voice.
      if (url !== '/api/display') asked.push([`${init?.method} ${url}`, JSON.parse(String(init?.body))]);
      return Promise.resolve(
        new Response(JSON.stringify(plan()), { status: 200, headers: { 'content-type': 'application/json' } }),
      );
    });
    await (plans[0]!.options.queryFn as () => Promise<unknown>)();
    expect(asked).toEqual([['POST /api/projects/p2/voice/plan', { scope: { kind: 'FULL' }, options: {} }]]);
  });

  it('until the price is read there is none, and the button cannot be tapped', () => {
    const { html } = page('EPISODE_STORY', LINK);
    expect(html).toContain('Reading the price');
    expect(html).toMatch(/<button type="button" disabled=""[^>]*data-record-all="true">/);
    expect(html).not.toMatch(/data-record-facts|\$\d/);
  });

  it('a story that waits for its episode is not asked to pay on that link either; the ordinary way stays', () => {
    const waits = { state: 'WAIT', doing: 'Waits for the running order' };
    const { html, plans } = page('EPISODE_STORY', LINK, { line: waits });
    expect(html).not.toContain('data-record-card');
    expect(html).toContain('data-next-step="WAIT"');
    expect(html).toContain('Waits for the running order.');
    expect(html).toContain('<option value="FULL" selected="">The whole script</option>');
    expect(plans).toHaveLength(0);
    // Once it is its turn, and for the presenter's lines, the card with the price.
    const turn = { state: 'YOU', doing: 'Waits for you: have it voiced' };
    expect(page('EPISODE_STORY', LINK, { plan: plan(), line: turn }).html).toContain('data-record-card');
    expect(page('EPISODE_FRAME', LINK, { plan: plan(), line: waits }).html).toContain('data-record-card');
  });

  it('nor one its owner is asked about first, and the empty run tab says the same (KI-975)', () => {
    const held = { state: 'YOU', doing: 'Waits for you: the episode is on hold over it', asks: 'HOLD' };
    const { html, plans } = page('EPISODE_STORY', LINK, { line: held });
    expect(html).not.toContain('data-record-card');
    expect(html).toContain('Open the episode');
    expect(plans).toHaveLength(0);
    // The tab that shows a recording says why there is none, and not how to make one.
    const empty = page('EPISODE_STORY', '', { line: { state: 'WAIT', doing: 'Waits for the running order' } }).html;
    expect(empty).toContain('Nothing is recorded yet. Waits for the running order.');
    const turn = page('EPISODE_STORY', '', { line: { state: 'YOU', doing: 'Waits for you: have it voiced' } }).html;
    expect(turn).toContain(voiceOpens('EPISODE_STORY', undefined).empty);
  });

  it('a voice with no price: the card says so and has no button that records', () => {
    const unpriced = plan({}, { estimatedCostUsd: null, costBasis: 'UNPRICED' });
    const { html } = page('EPISODE_STORY', LINK, { plan: unpriced });
    expect(html).toContain('cost unknown (no price yet)');
    expect(html).toContain('This voice has no price yet');
    expect(html).not.toContain('data-record-all');
    expect(html).toContain('Plan (nothing is generated)');
  });

  it('without that link, or once it is recorded: the next-step card, and no plan is asked for', () => {
    const recorded = {
      runs: [run()],
      editorial: { generate: may, approve: { ...may, waits: 'Listen first: 0 of 26 takes are approved' } },
    };
    for (const p of [
      page('EPISODE_STORY', ''),
      page('EPISODE_STORY', '?tab=generate'),
      page('EPISODE_STORY', LINK, { status: 'VOICE_REVIEW', view: recorded }),
    ]) {
      expect(p.html).not.toContain('data-record-card');
      expect(p.html).toContain('data-next-step');
      expect(p.plans).toHaveLength(0);
    }
    // The whole of it is chosen all the same for a part of an episode; a film still opens on an audition.
    expect(page('EPISODE_STORY', '?tab=generate').html).toContain('<option value="FULL" selected="">');
    const film = page('FILM', '?tab=generate').html;
    expect(film).toContain('<option value="AUDITION" selected="">Opening audition</option>');
    expect(film).not.toContain('data-folded-experiment');
    expect(film).toContain('Plan the acceptance experiment');
  });

  it('after a failure the card leads with Retry, which records only what is missing', () => {
    const stopped = { status: 'FAILED', from: 'VOICE_GENERATING', plan: plan() } as const;
    const failed = page('EPISODE_STORY', LINK, { ...stopped, jobs: [{ type: 'VOICE', status: 'FAILED' }] }).html;
    expect(failed).toContain('What was made before is kept: Retry records only what is missing.');
    const jobs = failed.match(/<a [^>]*href="\/projects\/emu-war#jobs"[^>]*>Open its jobs to retry<\/a>/)![0];
    expect(jobs).toMatch(/min-h-11/);
    expect(jobs).toMatch(/bg-sky-700/);
    // Recording all of it again comes after it, and is not the button that stands out.
    expect(failed.indexOf(jobs)).toBeLessThan(failed.indexOf('data-record-facts'));
    const all = failed.match(/<button [^>]*data-record-all="true">/)![0];
    expect(all).toMatch(/min-h-11/);
    expect(all).not.toMatch(/bg-sky-700/);
    // With nothing recorded before, or no failed job there to try again, there is only the one button.
    for (const over of [{ plan: plan() }, stopped]) {
      const only = page('EPISODE_STORY', LINK, over).html;
      expect(only).not.toContain('data-record-aside');
      expect(only.match(/<button [^>]*data-record-all="true">/)![0]).toMatch(/bg-sky-700/);
    }
  });

  it('the names: one button for suggestions with its price, the plain way first, the alphabets folded (KI-993)', () => {
    const rows = [nameRow('Alkmaar'), nameRow('Haarlem', null, { method: 'IPA', pronunciation: 'ˈhaːrlɛm' })];
    const names = askable(2);
    const { html } = page('EPISODE_STORY', '?tab=pronunciation', { view: { pronunciations: rows, names } });
    expect(html.match(/data-suggest-names/g)).toHaveLength(1);
    expect(html).toMatch(/<button [^>]*min-h-11[^>]*data-suggest-names="true">Suggest how to say them \(about /);
    expect(html).toContain('>Suggest how to say them (about $0.05)</button>');
    expect(html).toContain('>Say all 2 of them as written</button>');
    // Each name: the voice's own reading, the box, Save; everything it could be given before is under one tap.
    const [alkmaar, haarlem] = html.split('data-pronunciation="').slice(1) as [string, string];
    const parts = ['Say it as it is written', 'aria-label="Say Alkmaar like"', '>Save</button>', '<details'];
    const inOrder = parts.map((x) => alkmaar.indexOf(x));
    expect(inOrder).toEqual([...inOrder].sort((a, b) => a - b));
    expect(inOrder.every((at) => at >= 0)).toBe(true);
    expect(alkmaar).toContain('<summary class="inline-flex min-h-11');
    expect(alkmaar).toContain('>More ways to say it</summary>');
    for (const way of ['Phonemes (IPA)', 'Phonemes (CMU Arpabet)', 'Heard wrong']) {
      expect(alkmaar.indexOf(way), way).toBeGreaterThan(alkmaar.indexOf('<details'));
    }
    expect(alkmaar).toContain('aria-label="How Alkmaar is said"');
    expect(alkmaar).toContain('aria-label="Status of Alkmaar"');
    // A name said by sound letters shows them, and its box for them is open.
    expect(haarlem).toContain('Say it as these sound letters show: ˈhaːrlɛm');
    expect(haarlem).toMatch(/<details open=""/);
  });

  it('the names: one no recording waits for is not to check, says why, and can still be decided (KI-993)', () => {
    const rows = [
      nameRow('Alkmaar'),
      nameRow('Haarlem', null, { notNeeded: { ruleSays: 'Say it like “HAR-lem”' } }),
      nameRow('Leiden', null, { notNeeded: { ruleSays: null } }),
    ];
    const names = askable(1);
    const { html } = page('EPISODE_STORY', '?tab=pronunciation', { view: { pronunciations: rows, names } });
    expect(html).toContain('Pronunciation (1 to check)');
    expect(html).toContain('>Suggest how to say it (about $0.05)</button>');
    expect(html).not.toContain('data-decide-names');
    const [alkmaar, haarlem, leiden] = html.split('data-pronunciation="').slice(1) as [string, string, string];
    expect(alkmaar).toContain('>To check</span>');
    expect(alkmaar).not.toContain('data-not-needed');
    for (const [row, why] of [
      [haarlem, 'The voice profile already says how: Say it like “HAR-lem”.'],
      [leiden, 'No approved script says this name now'],
    ] as const) {
      expect(row).toContain('Not needed now</span>');
      expect(row).toContain(why);
      expect(row).toContain('>Save</button>');
    }
  });

  it('the record card: the suggestions beside "Decide the names", taken with one tap that counts them (KI-993)', () => {
    const blocked = 'Decide the pronunciation list before generating the whole narration: Alkmaar, Haarlem';
    const waits = plan({ blocked, unresolvedPronunciations: ['Alkmaar', 'Haarlem'] });
    const card = (rows: VoicePronunciationView[]) => {
      const { html } = page('EPISODE_STORY', LINK, { plan: waits, view: { pronunciations: rows } });
      return html.slice(html.indexOf('data-record-card'), html.indexOf('role="tablist"'));
    };
    const both = card([nameRow('Alkmaar', ['DEFAULT', null]), nameRow('Haarlem', ['ALIAS', 'HAR-lem'])]);
    expect(both).toContain('Decide the names ↓</button>');
    expect(both).toMatch(/<button [^>]*data-decide-names="2">Use all 2 suggestions<\/button>/);
    expect(both).toContain('Alkmaar</span>: Say it as it is written');
    expect(both).toContain('Haarlem</span>: Say it like “HAR-lem”');
    // With one suggestion or none the names are decided on their own tab.
    for (const haarlem of [nameRow('Haarlem', ['ALIAS', 'HAR-lem']), nameRow('Haarlem')]) {
      const rows = [nameRow('Alkmaar'), haarlem];
      expect(card(rows)).toContain('Decide the names ↓</button>');
      expect(card(rows)).not.toContain('data-decide-names');
    }
  });

  it('a "yes" sends the whole script, in the voice and settings its price was read for, confirmed', () => {
    expect(recordRequest(plan())).toEqual({
      scope: { kind: 'FULL' },
      productionVersionId: 'profile-1',
      selectionRevision: 3,
      options: {},
      confirm: true,
    });
  });

  it('on the page: a tap on the button asks, with the price, and sends nothing until "yes"', async () => {
    const sent: [string, unknown][] = [];
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') sent.push([url, JSON.parse(String(init.body))]);
      const answer = JSON.stringify({ job: { id: 'job-1' }, run: 12 });
      return Promise.resolve(new Response(answer, { headers: { 'content-type': 'application/json' } }));
    });
    const settled = () => new Promise((done) => setTimeout(done, 0));
    const client = new QueryClient();
    const view = voiceView();
    client.setQueryData(recordPlanKey('p2', view), plan());
    const project = { id: 'p2', slug: 'emu-war', kind: 'EPISODE_STORY', status: 'SCRIPT_APPROVED' };
    const opened: number[] = [];
    const card = createElement(RecordCard, {
      project: { ...project, narration: { chosen: null, full: null } } as unknown as ProjectDetailView,
      view,
      onQueued: (made: number) => opened.push(made),
      onNames: () => undefined,
    });
    drawn.length = 0;
    renderToStaticMarkup(
      createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, card)),
    );
    const box = drawn.at(-1)!;
    let asked = 0;
    const tapped = box.children(() => (asked += 1)) as ReactElement<{ onClick: () => void }>;
    tapped.props.onClick();
    await settled();
    expect([asked, sent.length]).toEqual([1, 0]);
    expect(box.question).toBe(
      'Record the whole story now? 7,315 characters are sent to the voice, ~$0.59 estimated.',
    );
    box.onYes();
    await settled();
    expect(sent).toEqual([['/api/projects/p2/voice/runs', recordRequest(plan())]]);
    expect(opened).toEqual([12]);
  });

  it('"Approve narration" waits, grey, with its count; "Send back" does not', () => {
    const gate = (waits: string | null, old = 0) => {
      const oldReadings = old ? { runId: 'run-9', run: 9, kept: null, parts: Array(old).fill({}) } : null;
      const editorial = { generate: may, approve: { ...may, waits } };
      const v = voiceView({ runs: [run()], oldReadings, editorial } as Partial<VoiceView>);
      const view = { ...v, project: { ...v.project, status: 'VOICE_REVIEW' } } as VoiceView;
      const drawn = createElement(MemoryRouter, null, createElement(Gate, { view, projectId: 'p2' }));
      return renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, drawn));
    };
    const button = (html: string, words: string) => html.match(new RegExp(`<button[^>]*>${words}</button>`))![0];
    const waiting = gate('Listen first: 3 of 26 takes are approved');
    expect(waiting).toContain('Listen first: 3 of 26 takes are approved.');
    expect(waiting).toContain('href="/projects/emu-war/voice?run=9#takes"');
    expect(button(waiting, 'Approve narration')).toMatch(/disabled=""[^>]*bg-stone-300/);
    expect(button(waiting, 'Send back')).not.toContain('disabled=""');
    const ready = gate(null);
    expect(button(ready, 'Approve narration')).not.toContain('disabled=""');
    expect(ready).not.toContain('data-approve-waits');

    // KI-973: what it waits for, each with its way there. A name said the old way comes before the listening, as the
    // take recorded in its place is the one to hear; so only one of the two says "first".
    const says = (html: string) =>
      [...html.matchAll(/<p [^>]*data-approve-waits="(\w+)">([^<]*)<a [^>]*href="([^"]*)"/g)].map((m) => m.slice(1));
    const LISTEN = 'Listen first: 3 of 26 takes are approved';
    const OLD = '1 part still says a name the old way: record it again first, in the box at the top of the run.';
    const names = ['names', `${OLD} `, '/projects/emu-war/voice?run=9#old-names'];
    const takes = (text: string) => ['takes', `${text}. `, '/projects/emu-war/voice?run=9#takes'];
    expect(says(gate(null))).toEqual([]);
    expect(says(gate(LISTEN))).toEqual([takes(LISTEN)]);
    expect(says(gate(null, 1))).toEqual([names]);
    expect(says(gate(LISTEN, 1))).toEqual([names, takes('Then listen: 3 of 26 takes are approved')]);
    for (const html of [gate(null, 1), gate(LISTEN, 1)]) {
      expect(button(html, 'Approve narration')).toMatch(/disabled=""[^>]*bg-stone-300/);
      expect(button(html, 'Send back')).not.toContain('disabled=""');
    }
  });
});
