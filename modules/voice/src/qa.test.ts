import { DEFAULT_DELIVERY, type PronunciationConfig, type VoiceQaFinding } from '@docengine/core';
import type { VoiceChunk, VoiceGeneration, VoiceGenerationStatus } from '@docengine/database';
import { ElevenLabsVoiceProvider } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { planChunks } from './chunking.ts';
import { prepareTake } from './prepare.ts';
import { rulesFor, type LexiconEntry } from './pronunciation.ts';
import { DEAD_AIR_LIMITS, SILENCE_LIMITS, UNTIMED_WORD_MS, configurationFindings, takeQa } from './qa.ts';
import {
  LISTEN_TAKES,
  PACE_LIMITS,
  assemblyMismatch,
  changedReadings,
  namesWithoutPhonemes,
  paceFindings,
  runQa,
  speakingRate,
  takeStatus,
  usableTake,
  worthAListen,
  type RunChunk,
  type RunNames,
} from './runs.ts';
import { toSpoken } from './spoken.ts';
import { wordSpans } from './text.ts';

/** Voice QA as it stands: the speaking rate, the current takes of a run, and the assembly against them. */

function take(id: string, over: Partial<VoiceGeneration> = {}): VoiceGeneration {
  return { id, generation: 1, status: 'IN_REVIEW', textHash: 'h', audioAssetId: `asset-${id}`, durationMs: 4000, qa: [], ...over } as VoiceGeneration;
}

function chunk(index: number, current: VoiceGeneration | null): RunChunk {
  return { id: `c${index}`, chunkIndex: index, textHash: 'h', blockKeys: [`1.${index + 1}`], blockHashes: {}, currentGenerationId: current?.id ?? null, current } as unknown as VoiceChunk & { current: VoiceGeneration | null };
}

const entry = (c: RunChunk, generationId: string) => ({ chunkId: c.id, chunkIndex: c.chunkIndex, generationId, generation: 1, sectionKey: 'SC01', blockKeys: c.blockKeys, startMs: 0, endMs: 1, gapAfterMs: 0 });

const qaOf = (chunks: RunChunk[]) => runQa({ kind: 'AUDITION', scriptVersion: 1, approved: { id: 's1', version: 1 }, scriptId: 's1', chunks, allBlockKeys: chunks.flatMap((c) => c.blockKeys), approvedBlockText: null, unresolved: [] });
const kinds = (fs: { kind: string; ref: string | null }[]) => fs.map((f) => `${f.kind} ${f.ref}`);

describe('speaking rate', () => {
  it('counts the words the voice says, not the written ones (a year or an amount is several spoken words)', () => {
    const canonical = 'In 1637 a single bulb sold for 5,200 guilders.';
    const spoken = toSpoken(canonical, { style: 'UK', aliases: [] }).text;
    // 9 written words, 13 spoken, over 6 s of speech: 90 a minute as written (slow), 130 as spoken.
    const words = wordSpans(canonical).map((w, i) => ({ word: w.word, start: w.start, end: w.end, startMs: 200 + i * 667, endMs: 200 + (i + 1) * 667 - 20 }));
    const qa = takeQa({ ref: '#1', canonical, durationMs: 6600, hasAudio: true, alignment: { source: 'PROVIDER', words, characters: null, unmatchedWords: 0 }, forms: [], spokenText: spoken, checks: [], mock: false });
    expect(qa.filter((f) => f.kind === 'DURATION_ANOMALY')).toEqual([]);
    // A rushed take is still caught on spoken words.
    const rushed = words.map((w, i) => ({ ...w, startMs: 100 + i * 180, endMs: 100 + (i + 1) * 180 - 10 }));
    expect(takeQa({ ref: '#1', canonical, durationMs: 1900, hasAudio: true, alignment: { source: 'PROVIDER', words: rushed, characters: null, unmatchedWords: 0 }, forms: [], spokenText: spoken, checks: [], mock: false }).map((f) => `${f.kind}:${f.severity}`)).toEqual(['DURATION_ANOMALY:BLOCKING']);
  });
});

describe('silence in a take (KI-915)', () => {
  const canonical = 'One two three four five six seven eight nine ten.';
  const spans = wordSpans(canonical);
  /** Ten words of 400 ms from `from`; `gapBefore`: silence added before the word at that index. */
  const timed = (from: number, gapBefore: { at: number; ms: number } | null = null) =>
    spans.map((w, i) => {
      const startMs = from + i * 400 + (gapBefore && i >= gapBefore.at ? gapBefore.ms : 0);
      return { word: w.word, start: w.start, end: w.end, startMs, endMs: startMs + 400 };
    });
  type Words = ReturnType<typeof timed>;
  const silences = (words: Words, durationMs: number, unmatchedWords = 0, renderedText?: string) =>
    takeQa({ ref: '#4', canonical, durationMs, hasAudio: true, alignment: { source: 'PROVIDER', words, characters: null, unmatchedWords }, forms: [], spokenText: canonical, checks: [], mock: false, ...(renderedText === undefined ? {} : { renderedText }) })
      .filter((f) => f.kind === 'EXCESSIVE_SILENCE')
      .map((f) => `${f.severity} ${f.ref} ${f.detail}`);
  /** The words end 4,000 ms after they start. */
  const SPEECH = 4000;

  it('names its limits, with dead air above the longest pause a script can ask for', () => {
    expect(SILENCE_LIMITS).toEqual({ leadingMs: 1200, trailingMs: 1500, insideMs: 2500 });
    expect(DEAD_AIR_LIMITS).toEqual({ leadingMs: 2500, trailingMs: 3000, insideMs: 5000 });
    // A break tag is capped at 3 s (voice-markup.ts).
    expect(DEAD_AIR_LIMITS.insideMs).toBeGreaterThanOrEqual(4000);
  });

  it('blocks audio that runs more than 3,000 ms past its last word, and only warns up to that', () => {
    expect(silences(timed(200), 200 + SPEECH + 3001)).toEqual(['BLOCKING #4 3.0 s of silence after the last word: dead air, the chunk needs a new take']);
    expect(silences(timed(200), 200 + SPEECH + 3000)).toEqual(['WARNING #4 3.0 s of silence after the last word']);
    expect(silences(timed(200), 200 + SPEECH + 1501)).toEqual(['WARNING #4 1.5 s of silence after the last word']);
    expect(silences(timed(200), 200 + SPEECH + 1500)).toEqual([]);
    expect(silences(timed(200), 200 + SPEECH + 20_000)).toEqual(['BLOCKING #4 20.0 s of silence after the last word: dead air, the chunk needs a new take']);
  });

  it('blocks audio that starts more than 2,500 ms before its first word, and only warns up to that', () => {
    expect(silences(timed(2501), 2501 + SPEECH + 200)).toEqual(['BLOCKING #4 2.5 s of silence before the first word: dead air, the chunk needs a new take']);
    expect(silences(timed(2500), 2500 + SPEECH + 200)).toEqual(['WARNING #4 2.5 s of silence before the first word']);
    expect(silences(timed(1201), 1201 + SPEECH + 200)).toEqual(['WARNING #4 1.2 s of silence before the first word']);
    expect(silences(timed(1200), 1200 + SPEECH + 200)).toEqual([]);
  });

  it('blocks a gap between two words longer than 5,000 ms, and only warns up to that: a deliberate pause never blocks', () => {
    expect(silences(timed(200, { at: 5, ms: 5001 }), 200 + SPEECH + 5001 + 200)).toEqual(['BLOCKING #4 5.0 s of silence before "six": dead air, the chunk needs a new take']);
    expect(silences(timed(200, { at: 5, ms: 5000 }), 200 + SPEECH + 5000 + 200)).toEqual(['WARNING #4 5.0 s of silence before "six"']);
    // The longest pause a script asks for (a 3 s break) warns at most.
    expect(silences(timed(200, { at: 5, ms: 3000 }), 200 + SPEECH + 3000 + 200)).toEqual(['WARNING #4 3.0 s of silence before "six"']);
    expect(silences(timed(200, { at: 5, ms: 2500 }), 200 + SPEECH + 2500 + 200)).toEqual([]);
  });

  it('reports each stretch of its own', () => {
    expect(silences(timed(3000, { at: 5, ms: 6000 }), 3000 + SPEECH + 6000 + 4000).map((f) => f.split(' ')[0])).toEqual(['BLOCKING', 'BLOCKING', 'BLOCKING']);
  });

  it('counts as dead air only what a word with no timestamp there cannot account for (2,000 ms a word)', () => {
    expect(UNTIMED_WORD_MS).toBe(2000);
    // "ten" has no timestamp: up to 2,000 ms after "nine" may be the word itself. The missing word is its own finding.
    const short = timed(200).slice(0, 9);
    const spoken = 200 + 9 * 400;
    expect(silences(short, spoken + 5000, 1)).toEqual(['WARNING #4 5.0 s of silence after the last word']);
    expect(silences(short, spoken + 5001, 1)).toEqual(['BLOCKING #4 5.0 s of silence after the last word: dead air, the chunk needs a new take']);
    // Likewise before the first timed word ("One" is not timed)…
    expect(silences(timed(4100).slice(1), 4100 + SPEECH + 200, 1)).toEqual(['WARNING #4 4.5 s of silence before the first word']);
    expect(silences(timed(4101).slice(1), 4101 + SPEECH + 200, 1)).toEqual(['BLOCKING #4 4.5 s of silence before the first word: dead air, the chunk needs a new take']);
    // …and between two ("six" is not timed: the gap is its 400 ms and the silence added).
    const holed = (ms: number) => timed(200, { at: 5, ms }).filter((_, i) => i !== 5);
    expect(silences(holed(6600), 200 + SPEECH + 6600 + 200, 1)).toEqual(['WARNING #4 7.0 s of silence before "seven"']);
    expect(silences(holed(6601), 200 + SPEECH + 6601 + 200, 1)).toEqual(['BLOCKING #4 7.0 s of silence before "seven": dead air, the chunk needs a new take']);
  });

  it('a tag sent before the first word may be what is heard there (KI-914): the stretch warns, and blocks only past what the tag accounts for', () => {
    const leading = (from: number, renderedText?: string) => silences(timed(from), from + SPEECH + 200, 0, renderedText);
    // A sigh of three seconds before the first word: said, never a take to buy again.
    expect(leading(3000, `[sighs] ${canonical}`)).toEqual(['WARNING #4 3.0 s of silence before the first word']);
    expect(leading(3000, canonical)).toEqual(['BLOCKING #4 3.0 s of silence before the first word: dead air, the chunk needs a new take']);
    expect(leading(3000)).toEqual(['BLOCKING #4 3.0 s of silence before the first word: dead air, the chunk needs a new take']);
    // The tag is counted like a word with no timestamp (2,000 ms): past that and the limit, it is dead air all the same.
    expect(leading(4500, `[sighs] ${canonical}`)).toEqual(['WARNING #4 4.5 s of silence before the first word']);
    expect(leading(4501, `[sighs] ${canonical}`)).toEqual(['BLOCKING #4 4.5 s of silence before the first word: dead air, the chunk needs a new take']);
    // Each tag it opens with counts: a vocal action and the direction after it.
    expect(leading(6500, `[sighs] [weary, slow] ${canonical}`)).toEqual(['WARNING #4 6.5 s of silence before the first word']);
    expect(leading(6501, `[sighs] [weary, slow] ${canonical}`)).toEqual(['BLOCKING #4 6.5 s of silence before the first word: dead air, the chunk needs a new take']);
    // A tag further in accounts for nothing before the first word, and a short stretch is still not a finding.
    expect(leading(3000, canonical.replace('six', '[pause] six'))).toEqual(['BLOCKING #4 3.0 s of silence before the first word: dead air, the chunk needs a new take']);
    expect(leading(1200, `[sighs] ${canonical}`)).toEqual([]);
    // Only the leading stretch: the end of the take is judged as before.
    expect(silences(timed(200), 200 + SPEECH + 3001, 0, `[sighs] ${canonical}`)).toEqual(['BLOCKING #4 3.0 s of silence after the last word: dead air, the chunk needs a new take']);
  });
});

describe('a take read at another pace than its run (KI-915)', () => {
  const text = 'The price of one bulb doubled again before the year was out.';
  /** An approved take of `text` whose words each take `msPerWord`, `gapMs` apart: what a take already stores. */
  const paced = (id: string, msPerWord: number, over: Partial<VoiceGeneration> = {}, gapMs = 40, source: 'PROVIDER' | 'MOCK' = 'PROVIDER') => {
    const words = wordSpans(text).map((w, i) => ({ word: w.word, start: w.start, end: w.end, startMs: 100 + i * (msPerWord + gapMs), endMs: 100 + i * (msPerWord + gapMs) + msPerWord }));
    return take(id, { status: 'APPROVED', canonicalText: text, spokenText: text, alignment: { source, words, characters: null, unmatchedWords: 0 }, ...over } as Partial<VoiceGeneration>);
  };
  const run = (...takes: VoiceGeneration[]) => takes.map((t, i) => chunk(i, t));
  const pace = (chunks: RunChunk[]) => paceFindings(chunks).map((f) => `${f.kind}:${f.severity} ${f.ref} ${f.detail}`);

  it('measures characters a second over the time the words take, so a deliberate pause between them changes nothing', () => {
    // 49 characters said in 12 words of 300 ms: 3.6 s of speech.
    expect(speakingRate(paced('t', 300))).toBeCloseTo(49 / 3.6, 5);
    expect(speakingRate(paced('t', 300, {}, 2000))).toBeCloseTo(49 / 3.6, 5);
    // What the voice says is what is counted, where it is stored.
    expect(speakingRate(paced('t', 300, { spokenText: `${text} Sixteen thirty-seven.` }))).toBeCloseTo(69 / 3.6, 5);
    expect(speakingRate(paced('t', 300, { spokenText: null }))).toBeCloseTo(49 / 3.6, 5);
  });

  it('counts each stretch of speech once: the words of one spoken form share its time (KI-914)', () => {
    // "1637" is said as two words over one stretch of 800 ms: both carry its time.
    const dated = 'In 1637 the price of one bulb doubled again before the year was out.';
    const said = 'In sixteen thirty-seven the price of one bulb doubled again before the year was out.';
    const words = wordSpans(said).map((w, i) => ({ word: w.word, start: w.start, end: w.end, startMs: 100 + i * 340, endMs: 400 + i * 340 }));
    const [sixteen, thirtySeven] = [words[1]!, words[2]!];
    Object.assign(sixteen, { endMs: thirtySeven.endMs });
    Object.assign(thirtySeven, { startMs: sixteen.startMs });
    const t = take('t', { status: 'APPROVED', canonicalText: dated, spokenText: said, alignment: { source: 'PROVIDER', words, characters: null, unmatchedWords: 0 } } as Partial<VoiceGeneration>);
    // 13 words of 300 ms and the shared stretch of 640 ms, once: 4,540 ms (counted per word it was 5,180 ms).
    const characters = said.replace(/\s+/g, '').length;
    expect(speakingRate(t)).toBeCloseTo(characters / 4.54, 5);
    // Words that overlap in part, or come out of order, are counted the same way: the time covered.
    const overlapping = [
      { word: 'a', start: 0, end: 1, startMs: 1000, endMs: 2000 },
      { word: 'b', start: 2, end: 3, startMs: 0, endMs: 1500 },
      { word: 'c', start: 4, end: 5, startMs: 1200, endMs: 1300 },
      { word: 'd', start: 6, end: 7, startMs: 3000, endMs: 3500 },
    ];
    expect(speakingRate(take('t', { canonicalText: 'abcdefghij', spokenText: 'abcdefghij', alignment: { source: 'PROVIDER', words: overlapping, characters: null, unmatchedWords: 0 } } as Partial<VoiceGeneration>))).toBeCloseTo(10 / 2.5, 5);
  });

  it('measures nothing without provider timestamps for every word, or with too little speech', () => {
    expect(speakingRate(take('t'))).toBeNull();
    expect(speakingRate(paced('t', 300, {}, 40, 'MOCK'))).toBeNull();
    const partial = paced('t', 300);
    expect(speakingRate({ ...partial, alignment: { ...(partial.alignment as object), unmatchedWords: 1 } } as VoiceGeneration)).toBeNull();
    // 12 words of 166 ms: under the 2,000 ms a rate is measured over.
    expect(speakingRate(paced('t', 166))).toBeNull();
    expect(speakingRate(paced('t', 167))).not.toBeNull();
  });

  it('warns, and never blocks, on a take more than 35% from the median of its run; a take at 35% or under is not named', () => {
    expect(PACE_LIMITS).toEqual({ differsBy: 0.35, minTakes: 4, minSpeechMs: 2000 });
    // Median pace: 300 ms a word. 220 ms is 36% faster; 470 ms is 36% slower; 225 ms and 460 ms are inside 35%.
    expect(pace(run(paced('a', 300), paced('b', 300), paced('c', 300), paced('d', 220), paced('e', 470)))).toEqual([
      'DURATION_ANOMALY:WARNING #4 Read 36% faster than the rest of this narration (18.6 characters a second against 13.6): listen to it',
      'DURATION_ANOMALY:WARNING #5 Read 36% slower than the rest of this narration (8.7 characters a second against 13.6): listen to it',
    ]);
    expect(pace(run(paced('a', 300), paced('b', 300), paced('c', 300), paced('d', 225), paced('e', 460)))).toEqual([]);
    // An even count: the median is the middle two's mean.
    expect(pace(run(paced('a', 280), paced('b', 300), paced('c', 320), paced('d', 600))).map((f) => f.slice(0, 27))).toEqual(['DURATION_ANOMALY:WARNING #4']);
  });

  it('compares only current takes that can be heard and measured, and only in a run of at least four of them', () => {
    expect(pace(run(paced('a', 300), paced('b', 300), paced('c', 600)))).toEqual([]);
    // A failed take, one with no audio, and MOCK audio are no part of the run's pace.
    const others = [paced('x', 600, { status: 'FAILED' }), paced('y', 600, { audioAssetId: null }), paced('z', 600, {}, 40, 'MOCK')];
    expect(pace(run(paced('a', 300), paced('b', 300), paced('c', 300), ...others))).toEqual([]);
    expect(pace(run(paced('a', 300), paced('b', 300), paced('c', 300), ...others, paced('d', 600))).map((f) => f.slice(0, 27))).toEqual(['DURATION_ANOMALY:WARNING #7']);
  });

  it('is part of the live QA of a run, beside the findings each take recorded', () => {
    const slow = paced('d', 600, { qa: [{ kind: 'EXCESSIVE_SILENCE', severity: 'WARNING', ref: '#4', detail: '2.0 s of silence before the first word' }] } as Partial<VoiceGeneration>);
    expect(kinds(qaOf(run(paced('a', 300), paced('b', 300), paced('c', 300), slow)))).toEqual(['EXCESSIVE_SILENCE #4', 'DURATION_ANOMALY #4']);
    expect(qaOf(run(paced('a', 300), paced('b', 300), paced('c', 300), slow)).every((f) => f.severity === 'WARNING')).toBe(true);
  });
});

describe('a run\'s current takes', () => {
  it('reads a take to review, or a current take made before IN_REVIEW existed, as not approved yet', () => {
    expect(kinds(qaOf([chunk(0, take('t0')), chunk(1, take('t1', { status: 'GENERATED' })), chunk(2, take('t2', { status: 'APPROVED' }))]))).toEqual(['TAKE_UNREVIEWED #1', 'TAKE_UNREVIEWED #2']);
    expect(takeStatus(take('t1', { status: 'GENERATED' }), 't1')).toBe('IN_REVIEW');
    // An A/B variant (not current) stays generated.
    expect(takeStatus(take('t1', { status: 'GENERATED' }), 't0')).toBe('GENERATED');
  });

  it('reports a current take whose audio is missing, once', () => {
    const lost = take('t0', { status: 'APPROVED', audioAssetId: null });
    expect(kinds(qaOf([chunk(0, lost)]))).toEqual(['MISSING_AUDIO #1']);
    const unmeasured = take('t0', { status: 'APPROVED', durationMs: null });
    expect(qaOf([chunk(0, unmeasured)])[0]!.detail).toMatch(/no stored audio of a measured length/);
    const recorded = take('t0', { status: 'APPROVED', audioAssetId: null, qa: [{ kind: 'MISSING_AUDIO', severity: 'BLOCKING', ref: '#1', detail: 'The take has no stored audio' }] });
    expect(kinds(qaOf([chunk(0, recorded)]))).toEqual(['MISSING_AUDIO #1']);
    // A take still being made has no audio yet: that is a pending take, not lost audio.
    expect(kinds(qaOf([chunk(0, take('t0', { status: 'PENDING', audioAssetId: null, durationMs: null }))]))).toEqual(['GENERATION_FAILED #1']);
  });

  it('places only takes with stored, measured audio that is to review or decided', () => {
    const statuses: VoiceGenerationStatus[] = ['PENDING', 'GENERATING', 'GENERATED', 'IN_REVIEW', 'FAILED', 'REJECTED', 'APPROVED', 'SUPERSEDED'];
    expect(statuses.filter((s) => usableTake(take('t', { status: s })))).toEqual(['GENERATED', 'IN_REVIEW', 'REJECTED', 'APPROVED']);
    expect(usableTake(take('t', { durationMs: 0 }))).toBe(false);
    expect(usableTake(null)).toBe(false);
  });
});

describe('the assembly against the current takes', () => {
  const chunks = [chunk(0, take('t0')), chunk(1, take('t1')), chunk(2, null)];

  it('agrees when every usable current take is assembled and nothing else is', () => {
    expect(assemblyMismatch(chunks, { version: 2, entries: [entry(chunks[0]!, 't0'), entry(chunks[1]!, 't1')] })).toBeNull();
    // No take anywhere and no assembly: nothing to compare.
    expect(assemblyMismatch([chunk(0, null)], null)).toBeNull();
  });

  it('blocks when the assembly holds another take, leaves a take out, or holds a chunk with no usable take', () => {
    expect(assemblyMismatch(chunks, { version: 2, entries: [entry(chunks[0]!, 't0'), entry(chunks[1]!, 'old')] })).toMatchObject({ kind: 'ASSEMBLY_MISMATCH', severity: 'BLOCKING', ref: '#2', detail: expect.stringMatching(/^Assembly v2 does not hold the current take of chunk\(s\) #2/) });
    expect(assemblyMismatch(chunks, { version: 2, entries: [entry(chunks[0]!, 't0')] })).toMatchObject({ ref: '#2' });
    expect(assemblyMismatch(chunks, { version: 2, entries: [entry(chunks[0]!, 't0'), entry(chunks[1]!, 't1'), entry(chunks[2]!, 'gone')] })).toMatchObject({ ref: '#3' });
    expect(assemblyMismatch(chunks, null)).toMatchObject({ ref: null, detail: expect.stringMatching(/^Chunk\(s\) #1, #2 have takes but the run has no assembly yet/) });
    // Unreadable entries are not the current takes either.
    expect(assemblyMismatch(chunks, { version: 1, entries: 'garbage' })).toMatchObject({ kind: 'ASSEMBLY_MISMATCH' });
  });
});

describe('takes made with another voice than their run', () => {
  const ref = { familyId: '0199b3a0-0000-7000-8000-000000000001', familyName: 'Tulip narrator', versionId: '0199b3a0-0000-7000-8000-000000000002', version: 2, name: 'Tulip narrator' };
  const made = (generation: number, config: unknown) => ({ ...take(`t${generation}`, { generation }), config }) as VoiceGeneration;

  it('warns, from what each current take stored, when its voice differs from the run’s — never for performance alone or a take made before saved profiles', () => {
    const chunks = [
      chunk(0, made(1, null)),
      chunk(1, made(3, { base: 'PRODUCTION', override: null, profile: ref, differs: ['voice: v2 (run: v1)', 'stability: 0.4 (run: 0.5)'], identityDiffers: true })),
      chunk(2, made(2, { base: 'RUN', override: { providerSettings: { stability: 0.3 } }, profile: ref, differs: ['stability: 0.3 (run: 0.5)'], identityDiffers: true })),
      chunk(3, made(2, { base: 'RUN', override: { strategy: 'EXPRESSIVE' }, profile: ref, differs: ['performance: expressive (run: restrained)'], identityDiffers: false })),
      chunk(4, null),
    ];
    expect(configurationFindings(chunks)).toEqual([
      { kind: 'CONFIGURATION_DIFFERS', severity: 'WARNING', ref: '#2', detail: "Chunk 2's take 3 was made with the production profile Tulip narrator v2: voice: v2 (run: v1), stability: 0.4 (run: 0.5)" },
      { kind: 'CONFIGURATION_DIFFERS', severity: 'WARNING', ref: '#3', detail: "Chunk 3's take 2 was made with a temporary override: stability: 0.3 (run: 0.5)" },
    ]);
  });
});

describe('a name corrected after its take was made (KI-973)', () => {
  type ProfileRule = PronunciationConfig['rules'][number];
  const TEXT = 'Thijs met Pieter van Haarlem in 1637, and Haarlem never forgot it.';
  const entry = (term: string, over: Partial<LexiconEntry> = {}): LexiconEntry => ({
    term,
    kind: 'NAME',
    method: 'DEFAULT',
    pronunciation: null,
    status: 'APPROVED',
    source: 'DETECTED',
    hint: null,
    edited: true,
    ...over,
  });
  const alias = (term: string, said: string) => entry(term, { method: 'ALIAS', pronunciation: said });
  const ipa = (term: string, said: string) => entry(term, { method: 'IPA', pronunciation: said });
  const names = (entries: LexiconEntry[], over: Partial<RunNames> = {}): RunNames => ({
    entries,
    profileRules: [],
    stopsApproval: true,
    kept: null,
    ...over,
  });
  /** A take of TEXT made while the list read like this, as the stage makes one: `own` is its own profile's rules. */
  const made = (entries: LexiconEntry[], own: ProfileRule[] | null = null, model = 'eleven_v4') => {
    // It only prepares the text here: nothing is sent (the fetch is a stand-in).
    const provider = new ElevenLabsVoiceProvider({
      apiKey: 'test-key',
      model,
      outputFormat: 'mp3_44100_128',
      fetch: async () => new Response('{}'),
    });
    const facts = { delivery: DEFAULT_DELIVERY, infoClass: 'DOCUMENTED' as const };
    const block = { id: 'b1', key: '1.1', text: TEXT, speakerId: null, order: 0, ...facts };
    const [planned] = planChunks([{ id: 's', key: 'SC01', blocks: [block] }], { minWords: 150, maxWords: 200 });
    const { prepared } = prepareTake({
      chunk: planned!,
      blocks: new Map([['1.1', facts]]),
      strategy: 'PLAIN',
      numberStyle: 'UK',
      ...rulesFor(TEXT, entries, own ?? []),
      provider,
      model,
      settings: provider.normalizeSettings({}).settings,
      context: { previousText: null, nextText: null },
      seed: 7,
    });
    const config = own ? { effective: { pronunciation: { rules: own } } } : null;
    const of = { status: 'APPROVED', canonicalText: TEXT, prepared, config, provider: provider.info.name, model };
    return take('g1', of as unknown as Partial<VoiceGeneration>);
  };
  const said = (t: VoiceGeneration, n: RunNames) => changedReadings(t, n).map((c) => `${c.term}: ${c.was} -> ${c.now}`);

  it('finds the take made with another reading, and nothing where the reading is the same', () => {
    const old = [alias('Thijs', 'Tice')];
    expect(said(made(old), names([alias('Thijs', 'Tays')]))).toEqual(['Thijs: Tice -> Tays']);
    expect(said(made(old), names(old))).toEqual([]);
    // Given one, taken back, or given as sounds: each is another reading; a name the take does not say is none.
    expect(said(made([entry('Thijs')]), names(old))).toEqual(['Thijs: null -> Tice']);
    expect(said(made(old), names([entry('Thijs')]))).toEqual(['Thijs: Tice -> null']);
    expect(said(made(old), names([ipa('Thijs', 'tɛis')]))).toEqual(['Thijs: Tice -> /tɛis/']);
    expect(said(made([ipa('Thijs', 'tɛis')]), names([ipa('Thijs', '/tɛis/')]))).toEqual([]);
    expect(said(made(old), names([...old, alias('Texel', 'Tessel')]))).toEqual([]);
    // Said as it is written is the voice's own reading.
    expect(said(made([entry('Thijs')]), names([alias('Thijs', 'Thijs')]))).toEqual([]);
  });

  it('reads the longer name first, as the voice does', () => {
    const short = [alias('Haarlem', 'Harlem')];
    const both = [...short, alias('Pieter van Haarlem', 'Peter fan Harlem')];
    expect(said(made(short), names(both))).toEqual(['Pieter van Haarlem: null -> Peter fan Harlem']);
    expect(said(made(both), names(both))).toEqual([]);
  });

  it("uses the take's own profile rules, not the run's", () => {
    const rule = (term: string, pronunciation: string): ProfileRule => ({ term, method: 'ALIAS', pronunciation });
    const own = made([], [rule('Thijs', 'Tice')]);
    expect(said(own, names([], { profileRules: [rule('Thijs', 'Tays')] }))).toEqual([]);
    expect(said(own, names([alias('Thijs', 'Tays')]))).toEqual(['Thijs: Tice -> Tays']);
  });

  it('leaves out a name still to decide, a take whose making cannot be read, and how numbers are read', () => {
    const old = made([alias('Thijs', 'Tice')]);
    const pending = entry('Haarlem', { status: 'PENDING', edited: false });
    expect(said(old, names([alias('Thijs', 'Tays'), pending]))).toEqual(['Thijs: Tice -> Tays']);
    expect(said(old, names([entry('Thijs', { status: 'FLAGGED' })]))).toEqual([]);
    expect(said(take('g2', { canonicalText: TEXT, prepared: null }), names([alias('Thijs', 'Tays')]))).toEqual([]);
    // Recorded when 1637 was read as a quantity: no name, so no finding, whatever reads it now.
    const counted = structuredClone(made([])) as unknown as { prepared: { spokenForms: { spoken: string }[] } };
    counted.prepared.spokenForms[0]!.spoken = 'one thousand six hundred and thirty-seven';
    expect(said(counted as unknown as VoiceGeneration, names([]))).toEqual([]);
  });

  it('asks for no new take where the model takes no phonemes: it says so, until the name is given an alias', () => {
    const sounds = names([ipa('Thijs', 'tɛis')]);
    // Made with the phonemes given already, before they were, and with an alias that was right: each is the same.
    const before = [[ipa('Thijs', 'tɑis')], [entry('Thijs')], [alias('Thijs', 'Tice')]];
    for (const model of ['eleven_multilingual_v2', 'eleven_flash_v2_5', 'a-model-nobody-knows']) {
      for (const entries of [sounds.entries as LexiconEntry[], ...before]) {
        const old = chunk(0, made(entries, null, model));
        expect(said(old.current!, sounds), model).toEqual([]);
        expect(namesWithoutPhonemes([old], sounds)).toEqual(['Thijs']);
        const detail =
          'This voice cannot use the phonemes given for "Thijs": choose "Say it as (alias)" and write how it sounds';
        // Told, and never a block: no new take would settle it.
        expect(withNames([old], sounds)).toEqual([
          { kind: 'PRONUNCIATION_CHANGED', severity: 'WARNING', ref: null, detail },
        ]);
      }
    }
    // Given an alias, a new take says it: that is asked for again.
    const unsounded = chunk(0, made([entry('Thijs')], null, 'eleven_multilingual_v2'));
    expect(said(unsounded.current!, names([alias('Thijs', 'Tays')]))).toEqual(['Thijs: null -> Tays']);
    expect(namesWithoutPhonemes([unsounded], names([alias('Thijs', 'Tays')]))).toEqual([]);
    // A model that takes them is asked for a new take, as before.
    const v4 = chunk(0, made([entry('Thijs')]));
    expect(said(v4.current!, sounds)).toEqual(['Thijs: null -> /tɛis/']);
    expect(namesWithoutPhonemes([v4], sounds)).toEqual([]);
  });

  const withNames = (chunks: RunChunk[], n: RunNames) =>
    runQa({
      kind: 'FULL',
      scriptVersion: 1,
      approved: { id: 's1', version: 1 },
      scriptId: 's1',
      chunks,
      allBlockKeys: chunks.flatMap((c) => c.blockKeys),
      approvedBlockText: null,
      unresolved: [],
      names: n,
    });

  it('stops approval only while the voice is under review; later it is told, and blocks nothing', () => {
    const chunks = [chunk(0, made([alias('Thijs', 'Tice')])), chunk(1, take('b', { status: 'APPROVED' }))];
    const now = [alias('Thijs', 'Tays')];
    const detail = '"Thijs" is said as "Tice" in take 1 and is now to be said as "Tays": record this part again';
    const finding = { kind: 'PRONUNCIATION_CHANGED', ref: '#1', detail };
    expect(withNames(chunks, names(now))).toEqual([{ ...finding, severity: 'BLOCKING' }]);
    const later = withNames(chunks, names(now, { stopsApproval: false }));
    expect(later).toEqual([{ ...finding, severity: 'WARNING' }]);
    // A storyboard is timed on it: the finished story is told, and not asked to record anything.
    const told = (kept: RunNames['kept']) =>
      withNames(chunks, names(now, { stopsApproval: false, kept })).map((f) => [f.severity, f.detail]);
    const said = '"Thijs" is said as "Tice" in take 1 and is now to be said as "Tays". ';
    const story = 'The storyboard is timed on this recording, so the story keeps it';
    expect(told('STORYBOARD')).toEqual([['WARNING', said + story]]);
    // And so is an episode whose presenter's parts are made.
    const episode = "The presenter's parts are already made, so the episode keeps the recording they were made with";
    expect(told('PRESENTER_PARTS')).toEqual([['WARNING', said + episode]]);
    expect(withNames(chunks, names([alias('Thijs', 'Tice')]))).toEqual([]);
  });
});

describe('takes worth a listen after "Approve all" (KI-973)', () => {
  const f = (kind: VoiceQaFinding['kind'], n: number, detail = 'x'): VoiceQaFinding => ({
    kind,
    severity: 'WARNING',
    ref: `#${n}`,
    detail,
  });
  const guess = (n: number, written: string, said: string) =>
    f('SPOKEN_FORM_CHECK', n, `"${written}" was read as "${said}" — check it`);
  const year = (n: number) => guess(n, '1637', 'sixteen thirty-seven');
  const YEAR = '"1637" was read as "sixteen thirty-seven"';
  const refs = (...ns: number[]) => new Set(ns.map((n) => `#${n}`));
  const all = refs(...Array.from({ length: 20 }, (_, i) => i + 1));
  const PACE = 'read unusually fast or slow';
  const written = (n: number, what: string) =>
    f('SPOKEN_FORM_CHECK', n, `left as written (no spoken form): ${what}`);

  it('groups a guessed reading by its phrase, before the pace, whatever order they are found in', () => {
    const qa = [f('DURATION_ANOMALY', 2), year(3), guess(4, '10:1', 'ten to one'), year(7)];
    expect(worthAListen(qa, all)).toEqual({
      listen: [
        { why: YEAR, refs: ['#3', '#7'] },
        { why: '"10:1" was read as "ten to one"', refs: ['#4'] },
        { why: PACE, refs: ['#2'] },
      ],
      listenMore: 0,
    });
  });

  it('names five takes at most, says how many more there are, and counts a take once', () => {
    const qa = [...[1, 2, 3, 4].map(year), ...[1, 5, 6, 7].map((n) => f('DURATION_ANOMALY', n))];
    expect(LISTEN_TAKES).toBe(5);
    expect(worthAListen(qa, all)).toEqual({
      listen: [
        { why: YEAR, refs: ['#1', '#2', '#3', '#4'] },
        { why: PACE, refs: ['#1', '#5'] },
      ],
      listenMore: 2,
    });
  });

  it('puts the guesses first, and what was sent as it is written last, in plain words', () => {
    // Five early parts with a "9mm" or an "A320" in them took every place before a guessed year in a later one.
    const qa = [written(1, '9'), written(2, '320, &'), written(3, '9'), written(4, '18'), written(5, '7'), year(8)];
    expect(worthAListen([...qa, f('DURATION_ANOMALY', 9)], all)).toEqual({
      listen: [
        { why: YEAR, refs: ['#8'] },
        { why: PACE, refs: ['#9'] },
        { why: '"9" may not be read well', refs: ['#1', '#3'] },
        { why: '"320" may not be read well', refs: ['#2'] },
        { why: '"&" may not be read well', refs: ['#2'] },
      ],
      listenMore: 2,
    });
    // As a take's own check words it: the two are written apart, and must go on meeting.
    const made = takeQa({
      ref: '#1',
      canonical: 'He had a 9mm & 1637 bulbs.',
      durationMs: null,
      hasAudio: false,
      alignment: null,
      forms: toSpoken('He had a 9mm & 1637 bulbs.').forms,
      spokenText: toSpoken('He had a 9mm & 1637 bulbs.').text,
      checks: [],
      mock: false,
    });
    expect(worthAListen(made, all).listen.map((l) => l.why)).toEqual([
      '"1637" was read as "one thousand six hundred and thirty-seven"',
      '"9" may not be read well',
      '"&" may not be read well',
    ]);
  });

  it('leaves out what a listener could not decide on, takes not approved now, and what blocks', () => {
    const nothing = { listen: [], listenMore: 0 };
    const harmless: VoiceQaFinding['kind'][] = [
      'MOCK_AUDIO',
      'ALIGNMENT_INCOMPLETE',
      'EXCESSIVE_SILENCE',
      'CONFIGURATION_DIFFERS',
      'PERFORMANCE_CHECK',
    ];
    expect(worthAListen(harmless.map((k) => f(k, 1)), all)).toEqual(nothing);
    const blocking: VoiceQaFinding = { ...f('DURATION_ANOMALY', 1), severity: 'BLOCKING' };
    expect(worthAListen([year(3), blocking], refs(1, 2))).toEqual(nothing);
  });
});
