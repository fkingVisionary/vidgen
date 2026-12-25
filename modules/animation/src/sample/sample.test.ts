import { DomainError, type StageContext } from '@docengine/pipeline';
import { ALL_MOCK, createProviders, type VoiceProvider } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import type { EffectiveGuide } from '../channel/service.ts';
import { SAMPLE_DEFAULT_CAP_USD, SAMPLE_FIXTURES, SampleJobInput, isSampleInput, type SampleFixtureKey } from './contract.ts';
import { wordSpans } from '@docengine/voice';
import { SAMPLE_LEAD_MS, SAMPLE_TAIL_MS, linesOf, nominalLines, sampleRenderInputs } from './inputs.ts';
import { sameWord, writtenOf } from '../stage/written.ts';
import { voiceUsd } from './narration.ts';
import { labelSample } from './render.ts';
import { SAMPLE_BLOCKING_JOBS, StartSampleBody, busyReason, overCap, ownerFailure, sampleCap } from './service.ts';

/** A sample's cap and its refusals (pure); the fixtures' narration; the fixture timed on a narration; the ledger label. */

const MOCK_META = { provider: 'fake', mock: true, usage: [] };
const est = (voice: number | null, ai: number | null, images: number | null, total: number | null) => ({ usd: { voice, ai, images, total } });

describe("a sample's cap", () => {
  it('is $3 unless the request says otherwise, and never above ANIMATION_MAX_COST_USD (400 CAP_ABOVE_LIMIT)', () => {
    expect(SAMPLE_DEFAULT_CAP_USD).toBe(3);
    expect(sampleCap(undefined, 3)).toBe(3);
    expect(sampleCap(undefined, 10)).toBe(3);
    // A server whose ceiling is below $3: the default is the ceiling.
    expect(sampleCap(undefined, 2)).toBe(2);
    expect(sampleCap(2.5, 3)).toBe(2.5);
    expect(sampleCap(5, 5)).toBe(5);
    let refused: unknown;
    try {
      sampleCap(3.01, 3);
    } catch (err) {
      refused = err;
    }
    expect(refused).toBeInstanceOf(DomainError);
    expect(refused).toMatchObject({ httpStatus: 400, code: 'CAP_ABOVE_LIMIT' });
    expect((refused as Error).message).toBe("A sample may spend at most $3 (the server's limit for any one video): choose $3 or less.");
  });

  it('takes only a positive maxCostUsd and nothing else in the body', () => {
    expect(StartSampleBody.parse({})).toEqual({});
    expect(StartSampleBody.parse({ maxCostUsd: 1.5 })).toEqual({ maxCostUsd: 1.5 });
    for (const bad of [{ maxCostUsd: 0 }, { maxCostUsd: -1 }, { maxCostUsd: '3' }, { maxCostUsd: 2, fixture: 'tulip-mania' }]) expect(StartSampleBody.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  });

  it('refuses an estimate that passes the cap or cannot be priced, in plain words', () => {
    expect(overCap(est(0.01, 0.5, 0.4, 0.91), 3, 3)).toBeNull();
    expect(overCap(est(0.01, 1.99, 1, 3), 3, 3)).toBeNull();
    expect(overCap(est(0.2, 2.5, 1, 3.7), 3, 5)).toBe('This sample is expected to cost about $3.70, more than the $3 limit: raise the limit (up to $5).');
    // At the server's ceiling there is nothing to raise it to.
    expect(overCap(est(0.2, 2.5, 1, 3.7), 3, 3)).toBe('This sample is expected to cost about $3.70, more than the $3 limit.');
    expect(overCap(est(null, 0.5, 0.4, null), 3, 3)).toMatch(/^The sample cannot be priced \(the voice has no price for it\)/);
    expect(overCap(est(0.01, null, 0.4, null), 3, 3)).toMatch(/^The sample cannot be priced \(the AI or image provider has no price for it\)/);
  });
});

describe("a sample's refusals while something renders (409)", () => {
  it('never runs beside a sample or any render, story or episode', () => {
    expect([...SAMPLE_BLOCKING_JOBS]).toEqual(['ANIMATION_RENDER', 'EPISODE_FRAME_RENDER', 'EPISODE_ASSEMBLE']);
  });

  it('says which in plain words: another sample, a story render, an episode', () => {
    const sample = { renderId: '0190a1b2-0000-7000-8000-000000000001', sample: { channelId: '0190a1b2-0000-7000-8000-000000000002', fixture: 'dancing-plague' }, maxCostUsd: 3, estimateUsd: 0.9, requestedBy: 'owner' };
    expect(busyReason({ type: 'ANIMATION_RENDER', input: sample, project: { title: 'The Dancing Plague' } })).toEqual({ code: 'SAMPLE_RUNNING', message: 'A sample is already being made. Wait for it to finish: one sample at a time.' });
    expect(busyReason({ type: 'ANIMATION_RENDER', input: { renderId: 'r', storyboardId: 's', version: 2 }, project: { title: 'Tulip Mania' } })).toEqual({
      code: 'RENDER_RUNNING',
      message: '"Tulip Mania" is being rendered right now. A sample waits until no video is rendering, so it never slows real work down: try again once it is done.',
    });
    for (const type of ['EPISODE_FRAME_RENDER', 'EPISODE_ASSEMBLE'] as const) expect(busyReason({ type, input: {}, project: { title: 'x' } })).toMatchObject({ code: 'RENDER_RUNNING', message: expect.stringMatching(/^An episode is being put together right now/) });
  });

  it("tells a sample's job input from a storyboard render's", () => {
    const input = { renderId: '0190a1b2-0000-7000-8000-000000000001', sample: { channelId: '0190a1b2-0000-7000-8000-000000000002', fixture: 'tulip-mania' }, maxCostUsd: 3, estimateUsd: null, requestedBy: 'owner' };
    expect(SampleJobInput.parse(input)).toEqual(input);
    expect(isSampleInput(input)).toBe(true);
    expect(isSampleInput({ renderId: 'r', storyboardId: 's', version: 1, maxCostUsd: 3 })).toBe(false);
    expect(isSampleInput(null)).toBe(false);
    expect(SampleJobInput.safeParse({ ...input, sample: { ...input.sample, fixture: 'the-south-sea-bubble' } }).success).toBe(false);
    expect(SampleJobInput.safeParse({ ...input, maxCostUsd: 0 }).success).toBe(false);
  });

  it("says a job's failure in plain words (null when there is none)", () => {
    expect(ownerFailure(null)).toBeNull();
    expect(ownerFailure('Error: the next take (≈ $0.0400) would pass the ceiling of $3')).toBe('It stopped so as not to spend more than its limit: the next take (≈ $0.0400) would pass the ceiling of $3');
    expect(ownerFailure('The voice provider refused the take: quota')).toMatch(/^It stopped while making the narration: /);
    expect(ownerFailure('ffmpeg exited with code 1')).toMatch(/^It stopped while the video was being put together \(a technical fault, not something you did\)/);
    expect(ownerFailure('something else')).toBe('It stopped: something else');
    // The code's own name for the error is not shown, and "captions" is not a spending limit.
    expect(ownerFailure('NonRetryableError: The sample is over its cap of $3.00')).toBe('It stopped so as not to spend more than its limit: The sample is over its cap of $3.00');
    expect(ownerFailure('Error: The captions could not be read')).toBe('It stopped: The captions could not be read');
  });
});

describe("the samples' narration (written once into the fixtures)", () => {
  it.each(Object.keys(SAMPLE_FIXTURES) as SampleFixtureKey[])('%s: one line a shot, in order, about 15 to 30 seconds read at a calm pace', (key) => {
    const fixture = SAMPLE_FIXTURES[key];
    const lines = linesOf(fixture);
    expect(lines.map((l) => l.shotKey)).toEqual(fixture.shots.map((s) => s.key));
    const words = lines.reduce((n, l) => n + wordSpans(l.text).length, 0);
    expect(words).toBeGreaterThan(40);
    expect(words).toBeLessThan(80);
    const nominal = nominalLines(fixture);
    const ms = nominal.at(-1)!.endMs + SAMPLE_TAIL_MS;
    expect(ms).toBeGreaterThanOrEqual(15_000);
    expect(ms).toBeLessThanOrEqual(32_000);
  });

  it('is refused where a shot has no line', () => {
    const fixture = SAMPLE_FIXTURES['tulip-mania'];
    expect(() => linesOf({ ...fixture, narration: fixture.narration!.slice(1) })).toThrow(/has no narration line for each of its shots/);
    expect(() => linesOf({ ...fixture, narration: undefined })).toThrow(/has no narration line/);
  });

  it('is priced by the characters sent (0 on a MOCK voice, null without a price)', () => {
    const mock = createProviders(ALL_MOCK).voice;
    expect(voiceUsd(mock, 'any', 400)).toBe(0);
    const priced = { info: { kind: 'VOICE', name: 'fake-voice', mock: false, rates: [{ provider: 'fake-voice', model: 'm1', unit: 'CHARACTERS', usdPerUnit: 0.0001 }] } } as unknown as Pick<VoiceProvider, 'info'>;
    expect(voiceUsd(priced, 'm1', 400)).toBeCloseTo(0.04, 6);
    expect(voiceUsd(priced, 'unlisted-model', 400)).toBeNull();
  });
});

describe('the fixture timed on its narration', () => {
  it("starts each shot just before its line is heard and runs it to the next; the last runs on after the last word", () => {
    const fixture = SAMPLE_FIXTURES['dancing-plague'];
    const before = structuredClone(fixture.shots);
    const lines = nominalLines(fixture);
    // The drawings the owner asked for again are the next video's (KI-966): a sample neither draws nor prices them.
    const inputs = sampleRenderInputs({ fixture, lines, guide: { channelId: 'c' } as unknown as EffectiveGuide, cast: { characters: [], props: [], sets: [], asked: [{ kind: 'prop', key: 'police-car' }] } });
    expect(inputs.cast).toEqual({ characters: [], props: [], sets: [] });
    expect(inputs.shots.map((s) => s.key)).toEqual(fixture.shots.map((s) => s.key));
    expect(inputs.shots[0]!.startMs).toBe(0);
    for (let i = 1; i < lines.length; i++) {
      const prevEnd = lines[i - 1]!.words.at(-1)!.endMs;
      expect(inputs.shots[i]!.startMs).toBe(Math.max(prevEnd, lines[i]!.words[0]!.startMs - SAMPLE_LEAD_MS));
      expect(inputs.shots[i - 1]!.endMs).toBe(inputs.shots[i]!.startMs);
    }
    expect(inputs.shots.at(-1)!.endMs).toBe(lines.at(-1)!.words.at(-1)!.endMs + SAMPLE_TAIL_MS);
    // Every word, with its id, on the narration's clock; each shot's delivery emotion from its line.
    const all = lines.flatMap((l) => l.words);
    expect(inputs.words.map((w) => w.id)).toEqual(all.map((_, i) => `w${i}`));
    expect(inputs.words.map((w) => [w.text, w.startMs, w.endMs])).toEqual(all.map((w) => [w.word, w.startMs, w.endMs]));
    expect(inputs.shots.map((s) => s.emotion)).toEqual(fixture.narration!.map((l) => l.emotion));
    expect(inputs.emotions).toEqual(fixture.narration!.map((l) => l.emotion));
    expect(inputs.shots[0]!.opener).toBe(true);
    // The fixture itself is untouched.
    expect(fixture.shots).toEqual(before);
  });

  it('gives the captions each word as the line writes it, with its punctuation and capitals (SW-031); everything else reads the bare word', () => {
    const fixture = SAMPLE_FIXTURES['dancing-plague'];
    const inputs = sampleRenderInputs({ fixture, lines: nominalLines(fixture), guide: { channelId: 'c' } as unknown as EffectiveGuide, cast: { characters: [], props: [], sets: [] } });
    const shown = inputs.words.map((w) => w.written ?? w.text).join(' ');
    expect(shown).toBe(fixture.narration!.map((l) => l.text).join(' '));
    expect(shown).toContain("Later tales said fifteen died a day. The records? They don't say so. In the end, the dancers");
    // Only the words whose written form differs carry one.
    expect(inputs.words.filter((w) => w.written).map((w) => w.written)).toEqual(expect.arrayContaining(['1518.', 'day.', 'records?', 'so.', 'end,', "doctors'"]));
    expect(inputs.words.every((w) => w.written !== w.text)).toBe(true);
  });
});

describe('a word as the script writes it', () => {
  it('takes the punctuation around it from its piece of the text, the opening mark on the first word and the closing on the last', () => {
    const text = '“Hot blood,” said the doctors—twice. The cure? More dancing… (really).';
    const spans = wordSpans(text);
    expect(writtenOf(text, spans)).toEqual(['“Hot', 'blood,”', 'said', 'the', 'doctors—', 'twice.', 'The', 'cure?', 'More', 'dancing…', '(really).']);
    expect(writtenOf("They don't say so.", wordSpans("They don't say so."))).toEqual(['They', "don't", 'say', 'so.']);
    // A written form of another word is never used.
    expect(sameWord('day', 'day.')).toBe('day.');
    expect(sameWord('day', 'night.')).toBeUndefined();
    expect(sameWord('day', undefined)).toBeUndefined();
  });
});

describe("the ledger label of a sample's calls", () => {
  it("adds the sample's id to every call's request, and leaves another job's context as it is", async () => {
    const seen: unknown[] = [];
    const ctx = { callProvider: async (_slot: unknown, _op: unknown, fn: () => Promise<unknown>, opts: { request?: unknown } = {}) => (seen.push(opts.request), fn()) } as unknown as StageContext;
    expect(labelSample(ctx, null)).toBe(ctx);
    const labelled = labelSample(ctx, 's-1');
    await labelled.callProvider('ai', 'generateObject', async () => ({ meta: MOCK_META }), { request: { task: 'animation.choreograph' } });
    await labelled.callProvider('voice', 'generateNarration', async () => ({ meta: MOCK_META }), {});
    await labelled.callProvider('image', 'generate', async () => ({ meta: MOCK_META }), { request: 'a prompt' } as never);
    expect(seen).toEqual([{ task: 'animation.choreograph', sample: 's-1' }, { sample: 's-1' }, { sample: 's-1', request: 'a prompt' }]);
  });
});
