import { SAY_WHAT_SFX, sayWhatGuide } from '@docengine/channel';
import { ChannelStyleGuideContent, NewChannelGuideContent, historyEconomicsGuide, type ChannelSfx } from '@docengine/core';
import { MockVoiceProvider, ProviderError, type SoundEffectRequest, type SoundEffectResult, type StorageProvider } from '@docengine/providers';
import type { Database } from '@docengine/database';
import type { EffectLevelReport } from '@docengine/render';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { CHOREOGRAPHY_TOKENS_PER_SHOT, SFX_TOKENS_PER_SHOT, choreographyOutputTokens, sfxUpperUsd } from '../stage/estimate.ts';
import { choreographySystemPrompt } from '../stage/prompts.ts';
import { SOUND_ASKS, ServiceWait } from '../stage/service-wait.ts';
import { ChoreographyOutput } from '../stage/schemas.ts';
import { INFORMATION_CHECKS, effectCues, sfxChecks } from './checks.ts';
import { ensureSounds, type SoundLibraryDeps, type SoundScope } from './library.ts';
import { MIN_BED_MS, SPOT_FADE_IN_MS, normaliseSound, planSounds, sfxCacheKey, soundRequestText, type SoundScene, type SoundWord } from './plan.ts';
import { AMBIENCE_LOOP_SECONDS, ChoreographyWithSoundOutput, SFX_PROMPT_VERSION, choreographySchema, soundSection, sfxOf, type SceneSoundOutput } from './prompt.ts';

/**
 * Sound effects planned from the choreographer's answers (SW-030): the
 * channel gate (off: the prompt, schema and estimate are what they were),
 * the plan's rules, the shared library's key, the checks.
 */

const sayWhat = ChannelStyleGuideContent.parse(NewChannelGuideContent.parse(sayWhatGuide()));
const { sfx: _sfx, ...profileWithout } = sayWhat.profile;
const sayWhatWithout = ChannelStyleGuideContent.parse({ ...sayWhat, profile: profileWithout });
const history = historyEconomicsGuide('2026-12-01T00:00:00.000Z');
const SFX: ChannelSfx = { ...SAY_WHAT_SFX, ambience: { ...SAY_WHAT_SFX.ambience }, spot: { ...SAY_WHAT_SFX.spot }, fadeMs: { ...SAY_WHAT_SFX.fadeMs } };

describe('the channel gate', () => {
  it("is on for Say What? and off for History & Economics and a guide without the setting", () => {
    expect(sfxOf(sayWhat.profile)).toEqual(SAY_WHAT_SFX);
    expect(sfxOf(history.profile)).toBeNull();
    expect(sfxOf(sayWhatWithout.profile)).toBeNull();
    expect(SFX_PROMPT_VERSION).toBe('sfx-2');
  });

  it("off, the choreographer's system prompt is byte for byte what it was; on, it gains only the SOUND paragraph", () => {
    const on = choreographySystemPrompt(sayWhat);
    const off = choreographySystemPrompt(sayWhatWithout);
    expect(soundSection(sayWhatWithout)).toBe('');
    expect(soundSection(history)).toBe('');
    expect(off).not.toContain('THE SOUND');
    expect(choreographySystemPrompt(history)).not.toContain('THE SOUND');
    const section = soundSection(sayWhat);
    expect(section.startsWith('THE SOUND\n')).toBe(true);
    expect(on.replace(section, '')).toBe(off);
    // Placed after the channel's rules, before the closing instruction.
    expect(on.indexOf('THE SOUND')).toBeGreaterThan(on.indexOf("THE CHANNEL'S RULES"));
    expect(on.endsWith('Return one scene per shot given (shotKey as given), and the newCast items the scenes use.')).toBe(true);
    expect(section).toContain('4 a minute when the words have things to hear; none when they have not');
    expect(section).toContain("never the section's first words");
    expect(section.length).toBeLessThan(2600);
    // A channel with ambience only is told so.
    const bedsOnly = ChannelStyleGuideContent.parse({ ...sayWhat, profile: { ...sayWhat.profile, sfx: { ...SFX, spot: { dbBelowVoice: 20, maxPerMinute: 0 } } } });
    expect(soundSection(bedsOnly)).toContain('always empty (the channel uses ambience only)');
  });

  it('off, the answer schema is the one it always was (a scene with sound is refused); on, each scene may carry its sound', () => {
    expect(choreographySchema(history)).toBe(ChoreographyOutput);
    expect(choreographySchema(sayWhatWithout)).toBe(ChoreographyOutput);
    expect(choreographySchema(sayWhat)).toBe(ChoreographyWithSoundOutput);
    const scene = { shotKey: 's1', set: null, colour: null, actors: [], props: [], pops: [], shapes: [], camera: [] };
    const sound: SceneSoundOutput = { ambience: 'a busy harbour, gulls', effects: [{ cue: 'the door slams', what: 'a door', at: 'w3', length: 'medium' }] };
    const answer = (s: object) => ({ scenes: [s], newCast: { characters: [], poses: [], props: [], sets: [] } });
    expect(ChoreographyOutput.safeParse(answer(scene)).success).toBe(true);
    expect(ChoreographyOutput.safeParse(answer({ ...scene, sound })).success).toBe(false);
    expect(ChoreographyWithSoundOutput.parse(answer({ ...scene, sound })).scenes[0]!.sound).toEqual(sound);
    // Optional: a scene without sound still parses (no spot effects; the ambience of its set).
    expect(ChoreographyWithSoundOutput.safeParse(answer(scene)).success).toBe(true);
    expect(ChoreographyWithSoundOutput.safeParse(answer({ ...scene, sound: { ...sound, effects: [{ cue: 'x', what: 'x', at: 'w1', length: 'huge' }] } })).success).toBe(false);
    // SOUND-3: every effect says which words or action it illustrates.
    expect(ChoreographyWithSoundOutput.safeParse(answer({ ...scene, sound: { ...sound, effects: [{ what: 'a door', at: 'w3', length: 'medium' }] } })).success).toBe(false);
    expect(ChoreographyWithSoundOutput.safeParse(answer({ ...scene, sound: { ...sound, effects: Array(4).fill(sound.effects[0]) } })).success).toBe(false);
  });

  it("costs about 150 output tokens a shot more, and the estimate's sound bound only with the setting", () => {
    for (const n of [1, 2, 5, 10]) expect(choreographyOutputTokens(n)).toBe(choreographyOutputTokens(n, false));
    expect(choreographyOutputTokens(5)).toBe(5 * CHOREOGRAPHY_TOKENS_PER_SHOT);
    expect(choreographyOutputTokens(5, true)).toBe(5 * (CHOREOGRAPHY_TOKENS_PER_SHOT + SFX_TOKENS_PER_SHOT));
    // Two 20 s beds and four 5 s spot effects a minute, nothing reused: 300 s for a five-minute story ($0.60 at $0.12 a minute).
    const shots = [{ startMs: 0, endMs: 150_000 }, { startMs: 150_000, endMs: 300_000 }] as never;
    const priced = { soundEffectUsd: (s: number) => +(s * 0.002).toFixed(6) };
    expect(sfxUpperUsd({ shots, guide: { content: sayWhat } as never }, priced)).toBe(0.6);
    expect(sfxUpperUsd({ shots, guide: { content: history } as never }, priced)).toBe(0);
    expect(sfxUpperUsd({ shots, guide: { content: sayWhat } as never }, new MockVoiceProvider())).toBe(0);
    expect(sfxUpperUsd({ shots, guide: { content: sayWhat } as never }, {})).toBe(0);
  });
});

describe("the shared library's key", () => {
  it('is the kind, the length and the description, normalised: the same sound is made once', () => {
    expect(sfxCacheKey('spot', 'short', 'Typewriter, close, 1920s')).toBe('sfx-1/spot/short/typewriter, close, 1920s');
    expect(sfxCacheKey('spot', 'short', '  TYPEWRITER,   close, 1920s.  ')).toBe(sfxCacheKey('spot', 'short', 'Typewriter, close, 1920s'));
    expect(sfxCacheKey('spot', 'short', 'Typewriter, close, 1920s!')).toBe(sfxCacheKey('spot', 'short', 'typewriter, close, 1920s'));
    expect(sfxCacheKey('spot', 'long', 'Typewriter, close, 1920s')).not.toBe(sfxCacheKey('spot', 'short', 'Typewriter, close, 1920s'));
    expect(sfxCacheKey('ambience', 'bed', 'rain on a window')).not.toBe(sfxCacheKey('spot', 'medium', 'rain on a window'));
    expect(normaliseSound('A “quiet” counting‑house')).toBe('a "quiet" counting-house');
    // One key, one request.
    expect(soundRequestText('ambience', 'Rain on a WINDOW.')).toBe('rain on a window. Steady background ambience, no music, no clear speech.');
    expect(soundRequestText('spot', 'A door slams')).toBe('a door slams. A single clean sound effect, no music, no speech.');
  });
});

/** A five-scene story on the output timeline: a title, then section A (market, market, office) and section B (office). */
const scenes: SoundScene[] = [
  { id: 'title', shotKey: null, startMs: 0, endMs: 3000, sectionKey: null, place: null },
  { id: 's1', shotKey: 's1', startMs: 3000, endMs: 9000, sectionKey: 'A', place: 'cast/sets/market.png', action: 'A merchant drops coins on a table. A door creaks open behind him.' },
  { id: 's2', shotKey: 's2', startMs: 9000, endMs: 15_000, sectionKey: 'A', place: 'cast/sets/market.png', action: 'A clerk walks in, rings a bell and shuffles paper.' },
  { id: 's3', shotKey: 's3', startMs: 15_000, endMs: 21_000, sectionKey: 'A', place: 'cast/sets/office.png', action: 'A clerk at a typewriter; a judge strikes a gavel; coins on the desk.' },
  { id: 's4', shotKey: 's4', startMs: 21_000, endMs: 30_000, sectionKey: 'B', place: 'cast/sets/office.png' },
];
/** A word every 500 ms from 3.2 s ("w0" at 3200, "w1" at 3700, ...). */
const words: SoundWord[] = Array.from({ length: 54 }, (_, i) => ({ id: `w${i}`, startMs: 3200 + i * 500, endMs: 3600 + i * 500 }));
const wordAt = (ms: number) => words.find((w) => w.startMs >= ms)!.id;
const MARKET = 'A busy 1630s Dutch market, murmuring crowd';
const OFFICE = 'a quiet counting-house, a ticking clock';

describe('the plan', () => {
  const answers = new Map<string, SceneSoundOutput>([
    ['s1', { ambience: MARKET, effects: [{ cue: 'drops coins', what: 'coins on a table', at: wordAt(4000), length: 'short' }, { cue: 'a door creaks open', what: 'a door creaks open', at: wordAt(7000), length: 'medium' }] }],
    ['s3', { ambience: OFFICE, effects: [{ cue: 'a clerk at a typewriter', what: 'a typewriter', at: wordAt(16_000), length: 'long' }] }],
    ['s4', { ambience: `${OFFICE}.`, effects: [] }],
  ]);
  const plan = planSounds({ scenes, words, answers, sfx: SFX, durationMs: 30_000 });

  it('keeps each section clear from its start to its first word plus 2.5 s', () => {
    expect(plan.clear).toEqual([
      { sectionKey: 'A', startMs: 3000, endMs: 5700 },
      { sectionKey: 'B', startMs: 21_000, endMs: 23_700 },
    ]);
  });

  it('lays a bed per run of one place in a section (a scene without an answer takes its set’s), after the clear span, never across sections', () => {
    const beds = plan.sounds.filter((s) => s.role === 'ambience');
    expect(beds.map((b) => [b.id, b.description, b.startMs, b.endMs, b.fadeInMs, b.fadeOutMs, b.scenes])).toEqual([
      ['amb-1', MARKET, 5700, 15_000, 800, 800, ['s1', 's2']],
      ['amb-2', OFFICE, 15_000, 21_000, 800, 800, ['s3']],
      ['amb-3', `${OFFICE}.`, 23_700, 30_000, 800, 800, ['s4']],
    ]);
    expect(plan.inherited).toEqual(['s2']);
    // One sound in the library for the two office beds: the same key.
    expect(beds[1]!.key).toBe(beds[2]!.key);
    expect(beds.every((b) => b.loop && b.seconds === AMBIENCE_LOOP_SECONDS && b.length === 'bed')).toBe(true);
  });

  it('puts spot effects on their words inside their scenes, never over a section’s first words, attack kept', () => {
    const spots = plan.sounds.filter((s) => s.role === 'spot');
    expect(spots.map((s) => [s.id, s.description, s.startMs, s.endMs, s.fadeInMs, s.fadeOutMs, s.seconds, s.word])).toEqual([
      ['spot-1', 'a door creaks open', 7200, 9000, 5, 300, 3, wordAt(7000)],
      ['spot-2', 'a typewriter', 16_200, 21_000, 5, 300, 5, wordAt(16_000)],
    ]);
    // 5 ms: no click from a file that starts off zero, and the attack kept (it was 20 ms, which took the attack off).
    expect(SPOT_FADE_IN_MS).toBe(5);
    expect(plan.dropped).toEqual([{ what: `"coins on a table" on ${wordAt(4000)} (s1)`, why: "over the narrator's first words of section A" }]);
  });

  it('keeps at most maxPerMinute spot effects in any minute, none on top of another, the later dropped', () => {
    const many = new Map<string, SceneSoundOutput>([
      ['s2', { ambience: null, effects: [{ cue: 'walks in', what: 'footsteps', at: wordAt(9500), length: 'medium' }, { cue: 'rings a bell', what: 'a bell', at: wordAt(10_000), length: 'short' }, { cue: 'shuffles paper', what: 'paper', at: wordAt(13_000), length: 'short' }] }],
      ['s3', { ambience: null, effects: [{ cue: 'strikes a gavel', what: 'a gavel', at: wordAt(15_500), length: 'short' }, { cue: 'coins on the desk', what: 'coins', at: wordAt(18_000), length: 'short' }] }],
    ]);
    const p = planSounds({ scenes, words, answers: many, sfx: { ...SFX, spot: { dbBelowVoice: 20, maxPerMinute: 3 } }, durationMs: 30_000 });
    expect(p.sounds.map((s) => s.description)).toEqual(['footsteps', 'paper', 'a gavel']);
    expect(p.dropped.map((d) => d.why)).toEqual(['on top of another spot effect', 'more than 3 in a minute']);
    // null ambience is silence, and nothing inherits it.
    expect(p.sounds.some((s) => s.role === 'ambience')).toBe(false);
    // Ambience only: every spot effect is left out.
    const beds = planSounds({ scenes, words, answers: many, sfx: { ...SFX, spot: { dbBelowVoice: 20, maxPerMinute: 0 } }, durationMs: 30_000 });
    expect(beds.sounds).toEqual([]);
    expect(new Set(beds.dropped.map((d) => d.why))).toEqual(new Set(['the channel has ambience only']));
  });

  it('drops what it cannot place: an unknown word, a word of another scene, a bed too short once clear', () => {
    const odd = new Map<string, SceneSoundOutput>([
      ['s1', { ambience: 'wind', effects: [{ cue: 'a knock', what: 'a knock', at: 'w999', length: 'short' }, { cue: 'a door', what: 'a door', at: wordAt(20_000), length: 'short' }] }],
    ]);
    const short = [{ ...scenes[1]!, endMs: 5700 + MIN_BED_MS - 1 }];
    const p = planSounds({ scenes: short, words, answers: odd, sfx: SFX, durationMs: 30_000 });
    expect(p.sounds).toEqual([]);
    expect(p.dropped.map((d) => d.why)).toEqual(["shorter than 3 s once the section's first words are clear", 'its word is not in the brief', 'its word is not in its scene']);
  });

  it('places nothing without answers or sets', () => {
    expect(planSounds({ scenes, words, answers: new Map(), sfx: SFX, durationMs: 30_000 }).sounds).toEqual([]);
  });
});

describe('the effects the mixer takes, and the checks', () => {
  const plan = planSounds({
    scenes,
    words,
    answers: new Map<string, SceneSoundOutput>([['s1', { ambience: MARKET, effects: [{ cue: 'a door creaks open', what: 'a door', at: wordAt(7000), length: 'medium' }] }]]),
    sfx: SFX,
    durationMs: 30_000,
  });
  const file = (key: string, durationMs: number, reused = false) => [key, { key, assetId: `asset-${durationMs}`, storageKey: `library/x/${durationMs}`, mimeType: 'audio/mpeg', durationMs, reused }] as const;

  it('a spot effect is cut to its file (it plays once); a sound not had is left out', () => {
    const [bed, door] = plan.sounds;
    const got = effectCues(plan, { files: new Map([file(bed!.key, 20_000, true), file(door!.key, 1200)]) }, (k) => `/tmp/${k.length}`);
    expect(got.cues.map((c) => [c.id, c.role, c.loop, c.startMs, c.endMs, c.fadeInMs, c.fadeOutMs])).toEqual([
      ['amb-1', 'ambience', true, 5700, 15_000, 800, 800],
      ['spot-1', 'spot', false, 7200, 8400, 5, 300],
    ]);
    expect(got.placed.map((p) => [p.id, p.reused])).toEqual([
      ['amb-1', true],
      ['spot-1', false],
    ]);
    expect(effectCues(plan, { files: new Map([file(bed!.key, 20_000)]) }, () => 'x').cues.map((c) => c.id)).toEqual(['amb-1']);
  });

  const levels = (o: Partial<EffectLevelReport> = {}): EffectLevelReport => ({
    rule: { ...SFX, busSpeechDb: 20, busGapDb: 18, momentaryMs: 400, windowMs: 3000, gapMinMs: 1500 },
    voiceLufs: -20,
    effects: [
      { index: 0, id: 'amb-1', file: 'a', role: 'ambience', startMs: 5700, endMs: 15_000, speechGainDb: -30, gapGainDb: -18, speechRatioDb: 30.2, gapRatioDb: 18.1, peakRatioDb: null, ok: true, passes: 1 },
      { index: 1, id: 'spot-1', file: 'b', role: 'spot', startMs: 7200, endMs: 8400, speechGainDb: -20, gapGainDb: -20, speechRatioDb: null, gapRatioDb: null, peakRatioDb: 20.4, ok: true, passes: 1 },
    ],
    bus: { speechRatioDb: 21, gapRatioDb: 18.1, belowMusicDb: 2.5, ok: true },
    ok: true,
    ...o,
  });
  const base = { rule: SFX, placed: [{ id: 'amb-1', role: 'ambience' as const, description: MARKET, key: 'k', startMs: 5700, endMs: 15_000, assetId: 'a', reused: false }], beds: 1, spots: 1, generated: 2, reused: 0, missing: [], clear: plan.clear, levels: levels(), mixedWithout: null };

  it("'sfx-levels' passes a mix inside the rule and says the measures", () => {
    const [lv, info] = sfxChecks(base);
    expect(lv).toEqual({ name: 'sfx-levels', ok: true, detail: '2 effect(s) keep the rule: ambience 30.2 dB under the voice under speech (aim 30), 18.1 dB between (aim 18); spot effects 20.4 dB under the voice (aim 20); all 2.5 dB under the music' });
    expect(info).toEqual({ name: 'sfx', ok: true, detail: '1 ambience bed(s) and 1 spot effect(s) in the mix (2 generated, 0 reused)' });
  });

  it("'sfx-levels' fails a mix that breaks the rule, or an effect over a section's first words", () => {
    const short = levels({ ok: false, effects: [{ ...levels().effects[0]!, ok: false, speechRatioDb: 27.5 }, levels().effects[1]!] });
    expect(sfxChecks({ ...base, levels: short })[0]).toMatchObject({ ok: false, detail: 'amb-1 more than 2 dB short of the rule (see the sfx levels report)' });
    const above = levels({ ok: false, bus: { speechRatioDb: 21, gapRatioDb: 18, belowMusicDb: -0.4, ok: false } });
    expect(sfxChecks({ ...base, levels: above })[0]!.detail).toContain('all effects together break the rule');
    const early = { ...base, placed: [{ ...base.placed[0]!, startMs: 4000 }] };
    expect(sfxChecks(early)[0]).toMatchObject({ ok: false, detail: "amb-1 over a section's first words (see the sfx levels report)" });
  });

  it("'sfx' names the beds held down so far that they are hard to hear, and says where they are over a rest in the music (KI-983)", () => {
    const [bed, spot] = levels().effects;
    const info = (effects: EffectLevelReport['effects'], bus: Partial<EffectLevelReport['bus']> = {}) => sfxChecks({ ...base, levels: levels({ effects, bus: { ...levels().bus, ...bus } }) })[1]!;
    const plain = '1 ambience bed(s) and 1 spot effect(s) in the mix (2 generated, 0 reused)';
    // 27 under its aim under speech, 20 between: 20 under wherever it is loudest. It is information: the check still passes.
    expect(info([{ ...bed!, speechRatioDb: 57, gapRatioDb: 38 }, spot!])).toEqual({ name: 'sfx', ok: true, detail: `${plain}; 1 ambience bed(s) may be hard to hear, more than 6 dB quieter than the aim: amb-1 by 20.0 dB` });
    // Not one near its aim in the pauses, one only 6 dB under it, or a spot effect; a figure that was not measured does not count.
    for (const e of [{ ...bed!, speechRatioDb: 57 }, { ...bed!, speechRatioDb: 36, gapRatioDb: 24 }, { ...bed!, speechRatioDb: null, gapRatioDb: null }]) expect(info([e, { ...spot!, peakRatioDb: 40 }]).detail).toBe(plain);
    expect(info([{ ...bed!, speechRatioDb: null, gapRatioDb: 30 }]).detail).toContain('amb-1 by 12.0 dB');
    expect(info([bed!, spot!], { restsBelowMusicDb: -30 }).detail).toBe(`${plain}; ambience up to 30.0 dB over the music where the music rests`);
    expect(info([bed!, spot!], { restsBelowMusicDb: 2 }).detail).toBe(plain);
  });

  it("'sfx' says what could not be had and never counts; a story without its sounds still passes 'sfx-levels'", () => {
    const none = { ...base, placed: [], beds: 0, spots: 0, generated: 0, levels: null, missing: [{ key: 'k', why: 'the provider failed: down' }, { key: 'j', why: 'the provider failed: down' }] };
    const [lv, info] = sfxChecks(none);
    expect(lv).toEqual({ name: 'sfx-levels', ok: true, detail: 'no sound effects in the mix' });
    expect(info).toEqual({ name: 'sfx', ok: false, detail: '0 ambience bed(s) and 0 spot effect(s) in the mix (0 generated, 0 reused); 2 could not be had (the provider failed: down): the story renders without them' });
    expect(sfxChecks({ ...none, missing: [], mixedWithout: 'the mix with them failed: x' })[1]).toMatchObject({ ok: false, detail: expect.stringContaining('mixed without them: the mix with them failed: x') });
    expect(INFORMATION_CHECKS).toEqual(['music', 'sfx', 'continuity', 'flight', 'solids', 'heads', 'groups', 'danger', 'state', 'kinds', 'cast-keys', 'file-picture', 'file-sound', 'file-scan', 'shown', 'narration-level']);
  });
});

describe('where the sounds are kept (SFX_REUSE_ACROSS_VIDEOS)', () => {
  type Row = { id: string; kind: string; projectId: string | null; channelId: string | null; storageKey: string; mimeType: string; durationMs: number; isMock: boolean; metadata: { sfxKey: string; sfxRender: string } & Record<string, unknown> };
  type Where = { kind: string; projectId: string | null; channelId?: string | null; isMock?: boolean; metadata?: { path: string[]; equals: string }; AND?: { metadata: { path: string[]; equals: string } }[] };
  /** A database of sound rows in memory (the two calls the library makes, with the JSON path filters as Postgres reads them), and a storage that keeps puts. */
  const fakes = (rows: Row[] = []) => {
    const puts: string[] = [];
    const holds = (r: Row, m: { path: string[]; equals: string }) => (r.metadata as Record<string, unknown>)[m.path[0]!] === m.equals;
    const db = {
      mediaAsset: {
        findFirst: async ({ where }: { where: Where }) =>
          rows.find(
            (r) =>
              r.kind === where.kind &&
              r.projectId === where.projectId &&
              (where.channelId === undefined || r.channelId === where.channelId) &&
              (where.isMock === undefined || r.isMock === where.isMock) &&
              (!where.metadata || holds(r, where.metadata)) &&
              (where.AND ?? []).every((c) => holds(r, c.metadata)),
          ) ?? null,
        create: async ({ data }: { data: Row }) => {
          const row: Row = { ...data, channelId: data.channelId ?? null };
          rows.push(row);
          return row;
        },
      },
    } as unknown as Database;
    const put = async (key: string) => void puts.push(key);
    const storage = { info: { name: 'store' }, put } as unknown as StorageProvider;
    return { rows, puts, db, storage };
  };
  const sounds = planSounds({
    scenes,
    words,
    answers: new Map<string, SceneSoundOutput>([
      ['s1', { ambience: MARKET, effects: [{ cue: 'a door creaks open', what: 'a door', at: wordAt(7000), length: 'medium' }] }],
      ['s3', { ambience: OFFICE, effects: [] }],
      ['s4', { ambience: OFFICE, effects: [] }],
    ]),
    sfx: SFX,
    durationMs: 30_000,
  }).sounds;
  const PROJECT = '0190a000-0000-7000-8000-000000000001';
  const shared = (renderId = 'render-1'): SoundScope => ({ acrossVideos: true, projectId: PROJECT, renderId });
  const own = (renderId = 'render-1', projectId = PROJECT): SoundScope => ({ acrossVideos: false, projectId, renderId });
  const deps = (f: ReturnType<typeof fakes>, scope: SoundScope = shared(), voice = new MockVoiceProvider() as SoundLibraryDeps['voice'], fits = async () => true): SoundLibraryDeps & { asked: SoundEffectRequest[] } => {
    const asked: SoundEffectRequest[] = [];
    return { db: f.db, scope, storage: f.storage, voice, fits, signal: new AbortController().signal, asked, call: (fn) => fn().then((r) => (asked.push({} as SoundEffectRequest), r)) };
  };

  it('off (the default): a render generates its own sounds, reused within it (a retried mix too), never found by another render', async () => {
    const f = fakes();
    const first = await ensureSounds(deps(f, own('render-1')), sounds);
    // Two office beds share one key: three sounds, three generations, kept as the project's assets.
    expect(sounds).toHaveLength(4);
    expect([first.generated, first.reused, first.missing]).toEqual([3, 0, []]);
    expect(f.rows.map((r) => [r.kind, r.projectId, r.channelId, r.metadata.sfxRender, r.metadata.reuse])).toEqual([
      ['AMBIENCE', PROJECT, null, 'render-1', 'this-render'],
      ['AMBIENCE', PROJECT, null, 'render-1', 'this-render'],
      ['SFX', PROJECT, null, 'render-1', 'this-render'],
    ]);
    expect(f.puts.every((k) => k.startsWith(`projects/${PROJECT}/shared/`) && /\/(ambience|sfx)\//.test(k))).toBe(true);
    // The licence is kept either way.
    expect(f.rows[0]!.metadata).toMatchObject({ sfxKey: sounds[0]!.key, licence: expect.stringMatching(/^MOCK/), licenceUrl: null, origin: 'generated' });
    // The same render again (a retried mix): its own sounds, nothing generated.
    const retried = await ensureSounds(deps(f, own('render-1')), sounds);
    expect([retried.generated, retried.reused]).toEqual([0, 3]);
    // Another render, of the same project or another: it generates again.
    const second = await ensureSounds(deps(f, own('render-2')), sounds);
    expect([second.generated, second.reused]).toEqual([3, 0]);
    const elsewhere = await ensureSounds(deps(f, own('render-3', '0190a000-0000-7000-8000-000000000002')), sounds);
    expect([elsewhere.generated, elsewhere.reused]).toEqual([3, 0]);
    // Switched on later, the shared library starts empty: what each render kept stays with it.
    expect((await ensureSounds(deps(f, shared('render-4')), sounds)).generated).toBe(3);
  });

  it('on: each key is generated once into the shared library, with its licence, and every later video reuses it', async () => {
    const f = fakes();
    const first = await ensureSounds(deps(f, shared('render-1')), sounds);
    expect([first.generated, first.reused, first.missing]).toEqual([3, 0, []]);
    expect(f.rows.map((r) => [r.kind, r.projectId, r.channelId, r.metadata.reuse])).toEqual([
      ['AMBIENCE', null, null, 'across-videos'],
      ['AMBIENCE', null, null, 'across-videos'],
      ['SFX', null, null, 'across-videos'],
    ]);
    expect(f.puts.every((k) => /^library\/(ambience|sfx)\//.test(k))).toBe(true);
    expect(f.rows[0]!.metadata).toMatchObject({ sfxKey: sounds[0]!.key, description: MARKET, role: 'ambience', loop: true, seconds: 20, licence: expect.stringMatching(/^MOCK/), licenceUrl: null, request: soundRequestText('ambience', MARKET), sfxRender: 'render-1' });
    const again = await ensureSounds(deps(f, shared('render-2')), sounds);
    expect([again.generated, again.reused]).toEqual([0, 3]);
    expect(f.rows).toHaveLength(3);
  });

  it('a real provider never reuses a MOCK sound', async () => {
    const f = fakes();
    await ensureSounds(deps(f), sounds);
    const real = Object.assign(new MockVoiceProvider(), { info: { kind: 'VOICE' as const, name: 'real', mock: false, rates: [] } });
    const r = await ensureSounds(deps(f, shared('render-2'), real), sounds);
    expect([r.generated, r.reused]).toEqual([3, 0]);
  });

  it('buys no other sound for a storage that does not take this one: the next try goes on (KI-970)', async () => {
    const f = fakes();
    const down = new ProviderError('store', 'PUT a.mp3: HTTP 503', true, { status: 503 });
    const away = { ...f, storage: { ...f.storage, put: async () => Promise.reject(down) } };
    const first = deps(away, own());
    await expect(ensureSounds(first, sounds)).rejects.toBe(down);
    expect(first.asked).toHaveLength(1);
    expect((await ensureSounds(deps(f, own()), sounds)).generated).toBe(3);
  });

  describe('a voice service that does not answer, for a render that is tried again (KI-969)', () => {
    const busy = new ProviderError('x', 'HTTP 503: busy', true, { status: 503 });
    /** A voice that answers for these sounds only (by what they are asked for as); `asked`: what it was asked for. */
    const answering = (ok: (description: string, n: number) => boolean) => {
      const asked: string[] = [];
      const voice = new MockVoiceProvider();
      const make = voice.soundEffect.bind(voice);
      const soundEffect = async (req: SoundEffectRequest) => {
        asked.push(req.description);
        if (!ok(req.description, asked.length)) throw busy;
        return make(req);
      };
      return { voice: Object.assign(voice, { soundEffect }), asked };
    };
    const run = (f: ReturnType<typeof fakes>, v: ReturnType<typeof answering>, triesLeft: boolean) =>
      ensureSounds({ ...deps(f, own(), v.voice), waits: { triesLeft } }, sounds);

    it('ends the try after two in a row, so that no mix is saved without its sounds; the next try has them all', async () => {
      const f = fakes();
      const down = answering((_, n) => n === 1);
      await expect(run(f, down, true)).rejects.toBe(busy);
      expect(down.asked).toHaveLength(3);
      const back = answering(() => true);
      // The one sound made before is kept, and not bought again.
      expect(await run(f, back, true)).toMatchObject({ generated: 2, reused: 1, missing: [] });
      expect(back.asked).toHaveLength(2);
    });

    it('goes on without them in the last try, and asks for no more than two', async () => {
      const down = answering(() => false);
      const r = await run(fakes(), down, false);
      expect(down.asked).toHaveLength(2);
      const gone = 'the voice service is not answering: [x] HTTP 503: busy';
      expect(r.missing.map((m) => m.why)).toEqual(['the provider failed: [x] HTTP 503: busy', gone, gone]);
      expect(new Set(r.missing.map((m) => m.key)).size).toBe(3);
      expect(r.notes).toEqual([`no more sounds were asked for: ${gone}`]);
    });

    // One request that failed as the next sound came left its sound out of the finished video, with tries to spare.
    for (const triesLeft of [true, false]) {
      it(`asks once more for a sound that got no answer, after the rest (tries left: ${triesLeft})`, async () => {
        for (const missed of [1, 2, 3]) {
          const v = answering((_, n) => n !== missed);
          expect(await run(fakes(), v, triesLeft)).toMatchObject({ generated: 3, missing: [], notes: [] });
          expect(v.asked).toHaveLength(4);
          expect(v.asked[3]).toBe(v.asked[missed - 1]);
        }
      });
    }

    it('loses no sound to an outage of up to seven minutes, with the waits a render has; a longer one ends the try', async () => {
      const during = async (minutes: number) => {
        let at = 0;
        const sleep = async (ms: number) => void (at += ms);
        const clock = { now: () => at, sleep };
        const wait = new ServiceWait({ signal: new AbortController().signal, service: () => 'voice service', say: async () => {}, clock });
        const v = answering(() => at >= minutes * 60_000);
        const d = deps(fakes(), own(), v.voice);
        // Each request fails with an error of its own: the wait knows the ones it has given on.
        const own503 = () => Promise.reject(new ProviderError('x', 'HTTP 503: busy', true, { status: 503 }));
        const waited: typeof d.call = (fn, _request, usd) =>
          wait.outlast(() => fn().catch(own503), { usd, sound: { by: 'x', asks: SOUND_ASKS } });
        const r = await ensureSounds({ ...d, call: waited, waits: { triesLeft: true } }, sounds).catch((err: unknown) => err);
        return r instanceof ProviderError ? 'ends the try' : (r as { missing: unknown[] }).missing.length;
      };
      const outages = [1, 3, 4, 5, 6, 7, 8, 9];
      expect(await Promise.all(outages.map(during))).toEqual([...Array(6).fill(0), 'ends the try', 'ends the try']);
    });

    it('ends the try at one it does not make then either, though it makes the others; only the last try goes on', async () => {
      const f = fakes();
      const [first] = sounds;
      const text = soundRequestText(first!.role, first!.description);
      await expect(run(f, answering((d) => d !== text), true)).rejects.toBe(busy);
      // The next try asks for the missing one only.
      const last = answering((d) => d !== text);
      const missing = [{ key: first!.key }];
      expect(await run(f, last, false)).toMatchObject({ generated: 0, reused: 2, missing });
      expect(last.asked).toEqual([text, text]);
    });

    it('leaves out a sound that was made, and paid for, but cannot be used', async () => {
      const meta = { provider: 'x', mock: true, usage: [] };
      const unusable = new ProviderError('x', 'the returned audio could not be read', true, { status: 200, meta });
      const voice = Object.assign(new MockVoiceProvider(), { soundEffect: async () => Promise.reject(unusable) });
      const r = await ensureSounds({ ...deps(fakes(), own(), voice), waits: { triesLeft: true } }, sounds);
      expect(r.missing).toHaveLength(3);
    });

    // What the driver throws when the connection is gone (KI-970).
    const cut = new Error('Connection terminated unexpectedly');
    it('asks again for a sound whose call could not be noted down: nothing was asked for, and nobody refused it', async () => {
      const v = answering(() => true);
      const cutting = (at: (n: number) => boolean, triesLeft: boolean) => {
        let n = 0;
        const d = deps(fakes(), own(), v.voice);
        const { call } = d;
        const noted: typeof call = (fn, request, usd) => (at(++n) ? Promise.reject(cut) : call(fn, request, usd));
        return ensureSounds({ ...d, call: noted, waits: { triesLeft } }, sounds);
      };
      expect(await cutting((n) => n === 3, true)).toMatchObject({ generated: 3, missing: [] });
      expect(v.asked).toHaveLength(3);
      await expect(cutting(() => true, true)).rejects.toBe(cut);
      const { notes } = await cutting(() => true, false);
      expect(notes).toEqual(['no more sounds were asked for: the database is not answering: Connection terminated unexpectedly']);
    });

    it('keeps a sound that was paid for when the connection to the database drops as it is stored', async () => {
      vi.useFakeTimers();
      onTestFinished(() => void vi.useRealTimers());
      /** What came of the sounds while so many of their rows could not be written. */
      const stored = async (drops: number, triesLeft: boolean) => {
        const f = fakes();
        const { create } = f.db.mediaAsset;
        const dropping = async (args: Parameters<typeof create>[0]) => (drops-- > 0 ? Promise.reject(cut) : create(args));
        f.db.mediaAsset.create = dropping as unknown as typeof create;
        const v = answering(() => true);
        const settled = run(f, v, triesLeft).catch((err: unknown) => err);
        await vi.runAllTimersAsync();
        return { came: await settled, asked: v.asked.length };
      };
      expect(await stored(1, true)).toMatchObject({ came: { generated: 3, missing: [] }, asked: 3 });
      // Away for longer than it is waited for: the try ends, the last one too, and no other sound is bought.
      expect(await stored(Infinity, false)).toEqual({ came: cut, asked: 1 });
    });

    it('stores what was made through the wait for the storage', async () => {
      const f = fakes();
      let waited = 0;
      const storing = <T,>(store: () => Promise<T>) => (waited++, store());
      await ensureSounds({ ...deps(f, own()), waits: { triesLeft: true, storing } }, sounds);
      expect(waited).toBe(3);
    });
  });

  it('never fails: over the ceiling, a provider down, no credit (then nothing more is asked), no sound effects at all', async () => {
    const over = await ensureSounds(deps(fakes(), own(), undefined, async () => false), sounds);
    expect(over.generated).toBe(0);
    expect(over.missing.map((m) => m.why)).toEqual(Array(3).fill("generating it (≈ $0.000) would pass the render's ceiling"));
    const failing = (err: Error) => Object.assign(new MockVoiceProvider(), { soundEffect: async (): Promise<SoundEffectResult> => Promise.reject(err) });
    const down = await ensureSounds(deps(fakes(), own(), failing(new ProviderError('x', 'HTTP 503: busy', true, { status: 503 }))), sounds);
    expect(down.missing.map((m) => m.why)).toEqual(Array(3).fill('the provider failed: [x] HTTP 503: busy'));
    expect(down.notes).toEqual([]);
    const broke = await ensureSounds(deps(fakes(), own(), failing(new ProviderError('x', 'not enough credits', false, { status: 402 }))), sounds);
    expect(broke.missing.map((m) => m.why)).toEqual(['the provider failed: [x] not enough credits', 'the provider refused: [x] not enough credits', 'the provider refused: [x] not enough credits']);
    expect(broke.notes).toEqual(['no more sounds were asked for: the provider refused: [x] not enough credits']);
    const silent = Object.assign(new MockVoiceProvider(), { soundEffect: undefined });
    const none = await ensureSounds(deps(fakes(), own(), silent as unknown as SoundLibraryDeps['voice']), sounds);
    expect(none.missing.map((m) => m.why)).toEqual(Array(3).fill('the voice provider makes no sound effects'));
    // A plan whose sounds may not go in a public video (KI-867): asked once, nothing bought; a paid plan, or one that
    // could not be told, goes on; a mock voice is never asked.
    const onPlan = (commercial: boolean | null) => {
      const asked = { licence: 0, sounds: 0 };
      const real = Object.assign(new MockVoiceProvider(), {
        info: { kind: 'VOICE' as const, name: 'real', mock: false, rates: [] },
        licence: async () => (asked.licence++, { commercial, plan: commercial === false ? 'free' : 'creator', detail: commercial === false ? "the free plan: non-commercial only" : 'paid' }),
      });
      const make = real.soundEffect.bind(real);
      real.soundEffect = (req: SoundEffectRequest) => (asked.sounds++, make(req));
      return { real, asked };
    };
    const free = onPlan(false);
    const freeRun = await ensureSounds(deps(fakes(), own(), free.real), sounds);
    expect([freeRun.generated, free.asked]).toEqual([0, { licence: 1, sounds: 0 }]);
    expect(freeRun.missing.map((m) => m.why)).toEqual(Array(3).fill("the voice account's plan does not allow its sounds in a public video (the free plan: non-commercial only); nothing was spent"));
    expect(freeRun.notes).toEqual([`no more sounds were asked for: ${freeRun.missing[0]!.why}`]);
    for (const commercial of [true, null]) {
      const paid = onPlan(commercial);
      expect([(await ensureSounds(deps(fakes(), own(), paid.real), sounds)).generated, paid.asked]).toEqual([3, { licence: 1, sounds: 3 }]);
    }
    // A cancelled render stops.
    const ctl = new AbortController();
    ctl.abort();
    await expect(ensureSounds({ ...deps(fakes()), signal: ctl.signal }, sounds)).rejects.toThrow();
  });
});
