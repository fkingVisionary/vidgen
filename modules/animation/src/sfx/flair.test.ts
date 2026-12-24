import { SAY_WHAT_SFX, sayWhatGuide } from '@docengine/channel';
import { ChannelSfx, ChannelStyleGuideContent, NewChannelGuideContent, historyEconomicsGuide } from '@docengine/core';
import { gapsFromWords, levelEffects, type EffectLevelReport, type PlannedEffect } from '@docengine/render';
import { describe, expect, it } from 'vitest';
import { SAY_WHAT_SFX_FLAIR, SAY_WHAT_SFX_UNDER_WORDS_DB } from '../channel/say-what-seed.ts';
import { sfxUpperUsd } from '../stage/estimate.ts';
import { choreographySystemPrompt } from '../stage/prompts.ts';
import { ChoreographyOutput } from '../stage/schemas.ts';
import { effectCues, flairReport, sfxChecks } from './checks.ts';
import { FLAIR_KINDS, FLAIR_SOUNDS, FLAIR_SPACING_MS, SPOT_OVER_SPEECH_DB, WHOOSH_LEAD_MS, flairMoments, flairOf, mixEffectsOf, spotFigure, stressedSentence, wordsUnder } from './flair.ts';
import { contentWords, cueFits, isGeneric, meaningless } from './meaning.ts';
import { planSounds, type SoundScene, type SoundWord } from './plan.ts';
import { choreographySchema, soundSection, type SceneSoundOutput } from './prompt.ts';

/**
 * Sound effects that mean something (SOUND-3): the cue rule (an effect is kept only when the words or the action it
 * illustrates are in its shot), the whoosh only on a cut to a new place or time, the impact only on the stressed
 * reveal, no pops, the levels (under the words 20 dB under the voice, in a pause 16, beds 26 under speech) and the
 * spacing and ceiling. A profile at SW-030's 20 dB keeps SFX-1's plan with the same rule of meaning; a channel without
 * sound effects has the prompt and schema it always had.
 */

const FLAIR = ChannelSfx.parse(SAY_WHAT_SFX_FLAIR);
const SUBTLE = ChannelSfx.parse(SAY_WHAT_SFX);
const sayWhat = ChannelStyleGuideContent.parse(NewChannelGuideContent.parse(sayWhatGuide()));
const withFlair = ChannelStyleGuideContent.parse({ ...sayWhat, profile: { ...sayWhat.profile, sfx: FLAIR } });
const history = historyEconomicsGuide('2026-12-01T00:00:00.000Z');

/** A story of sentences: each word 300 ms with 100 ms between, 700 ms after a sentence; every scene starts on a sentence. */
const SENTENCES: [scene: string, text: string][] = [
  ['s1', 'In sixteen thirty six a single tulip bulb sold for more than a house.'],
  ['s1', 'The buyers paid in coins.'],
  ['s2', 'They made a chalk mark on a slate.'],
  ['s3', 'In the tavern, rats scurried under the benches.'],
  ['s4', 'Back at the market the price kept rising.'],
  ['s5', 'At the auction the bidding simply stopped.'],
  ['s5', 'Nobody bought.'],
  ['s6', 'In the court a clerk wrote the order with a quill.'],
  ['s7', 'So the judges let everyone pay a small part.'],
];
const PLACES: Record<string, [place: string, section: string, purpose: string | null]> = {
  s1: ['market', 'A', null],
  s2: ['market', 'A', null],
  s3: ['tavern', 'A', null],
  s4: ['market', 'A', null],
  s5: ['auction', 'B', 'reveal'],
  s6: ['court', 'B', null],
  s7: ['court', 'B', 'turn'],
};
const words: SoundWord[] = [];
const sceneSpans = new Map<string, { startMs: number; endMs: number }>();
let t = 3000;
for (const [scene, text] of SENTENCES) {
  const span = sceneSpans.get(scene) ?? { startMs: t, endMs: t };
  text.split(' ').forEach((w, i, all) => {
    words.push({ id: `w${words.length}`, startMs: t, endMs: t + 300, text: w });
    t += i === all.length - 1 ? 1000 : 400;
  });
  sceneSpans.set(scene, { startMs: span.startMs, endMs: t });
}
const DURATION = t;
const scenes: SoundScene[] = [
  { id: 'title', shotKey: null, startMs: 0, endMs: 3000, sectionKey: null, place: null },
  ...Object.entries(PLACES).map(([id, [place, section, purpose]]) => ({ id, shotKey: id, ...sceneSpans.get(id)!, sectionKey: section, place, purpose, beat: id, action: id === 's6' ? 'A clerk writes at a desk with a quill and an ink pot.' : '' })),
];
const word = (text: string) => words.find((w) => w.text!.replace(/[.,]/g, '') === text)!;

describe('the gate, the numbers and the prompt', () => {
  it("Say What?'s guide v7 numbers: beds 26 dB under the voice under speech and 18 between, spots 16 in a pause and 20 under the words, at most 6 a minute", () => {
    expect(SAY_WHAT_SFX_FLAIR).toEqual({ ambience: { underSpeechDbBelowVoice: 26, betweenSpeechDbBelowVoice: 18 }, spot: { dbBelowVoice: 16, maxPerMinute: 6 }, fadeMs: { min: 300, max: 800 }, toleranceDb: 2, sectionClearMs: 2500 });
    expect(SAY_WHAT_SFX_UNDER_WORDS_DB).toBe(SPOT_OVER_SPEECH_DB);
    expect(flairOf(FLAIR)).toBe(true);
    expect(flairOf(SUBTLE)).toBe(false);
    expect([spotFigure(FLAIR, true), spotFigure(FLAIR, false)]).toEqual([20, 16]);
    // SW-030's numbers: every spot keeps its 20 dB.
    expect([spotFigure(SUBTLE, true), spotFigure(SUBTLE, false)]).toEqual([20, 20]);
  });

  it('guide v7 mixes as heard (spot effects without the duck, every figure after it); SW-030 at 20 dB mixes as it did', () => {
    expect(mixEffectsOf([], FLAIR)).toEqual({ cues: [], rule: FLAIR, heard: true });
    expect(mixEffectsOf([], SUBTLE)).toEqual({ cues: [], rule: SUBTLE });
  });

  it('the sound paragraph asks for meaning first: a cue per effect, nothing abstract, specific beats generic, when in doubt nothing', () => {
    const section = soundSection(withFlair);
    expect(section).toContain('"cue": the words it illustrates, quoted from the shot');
    expect(section).toContain('Never for an abstract idea');
    expect(section).toContain('Specific beats generic');
    expect(section).toContain('When in doubt, nothing');
    // Say What?'s era policy (SW-036, mixed): its examples are modern and historic side by side.
    expect(section).toContain('coins clinking into a wooden box');
    expect(section).toContain('a phone vibrating on a desk');
    expect(section).toContain('6 a minute when the words have things to hear; none when they have not');
    expect(section).not.toMatch(/pause/i);
    expect(choreographySystemPrompt(withFlair)).toContain(section);
  });

  it("History & Economics' prompt and schema are what they were (no sound at all)", () => {
    expect(soundSection(history)).toBe('');
    expect(choreographySystemPrompt(history)).not.toContain('THE SOUND');
    expect(choreographySchema(history)).toBe(ChoreographyOutput);
  });

  it('the estimate: the spot effects at the ceiling, long, and the whoosh and the impact once', () => {
    const shots = [{ startMs: 0, endMs: 150_000 }, { startMs: 150_000, endMs: 300_000 }] as never;
    const priced = { soundEffectUsd: (s: number) => +(s * 0.002).toFixed(6) };
    // Five minutes: 5 × (2 beds × 20 s + 6 × 5 s) + 2 × 1.5 s = 353 s.
    expect(sfxUpperUsd({ shots, guide: { content: withFlair } as never }, priced)).toBe(0.706);
    expect(sfxUpperUsd({ shots, guide: { content: sayWhat } as never }, priced)).toBe(0.6);
  });
});

describe('meaning: an effect is kept only when its cue is in its shot', () => {
  it('matches a cue to the shot by its content words (quoted, or the action shown)', () => {
    expect(contentWords('Small claws scurrying across the stones')).toEqual(['small', 'claw', 'scurry', 'across', 'stone']);
    expect(cueFits('a chalk mark on a slate', 'They made a chalk mark on a slate.', '')).toBe('words');
    expect(cueFits('the clerk writes with a quill', 'In the court a clerk wrote the order with a quill', '')).toBe('words');
    expect(cueFits('dips the quill in ink', 'In the court the order was made', 'A clerk writes at a desk with a quill and an ink pot.')).toBe('action');
    expect(cueFits('coins clinking', 'They made a chalk mark on a slate.', 'a tavern')).toBeNull();
    expect(cueFits('the', 'the the', '')).toBeNull();
  });

  it('a generic accent names no thing; a concrete sound does', () => {
    for (const g of ['a soft whoosh', 'a small cartoon impact', 'a quick pop', 'a dramatic sting', 'a low boom']) expect(isGeneric(g)).toBe(true);
    for (const c of ['chalk squeaking on a slate', 'coins clinking into a wooden box', 'a heavy book thuds onto a desk', 'a hammer striking a coin die']) expect(isGeneric(c)).toBe(false);
  });

  it('drops an effect whose cue is not in its shot, one with no cue, and a generic one; keeps the ones that illustrate their words', () => {
    const answers = new Map<string, SceneSoundOutput>([
      ['s1', { ambience: 'a busy 1630s Dutch market', effects: [{ cue: 'paid in coins', what: 'coins clinking into a wooden box', at: word('coins').id, length: 'short' }, { cue: 'a fortune in gold', what: 'gold coins poured onto a table', at: word('house').id, length: 'short' }] }],
      ['s2', { ambience: null, effects: [{ cue: 'a chalk mark on a slate', what: 'chalk squeaking on a slate', at: word('chalk').id, length: 'short' }, { cue: 'a chalk mark', what: 'a soft whoosh', at: word('slate').id, length: 'short' }] }],
      ['s3', { ambience: 'a smoky 1630s tavern back room', effects: [{ cue: 'rats scurried', what: 'small claws scurrying across stone', at: word('rats').id, length: 'short' }] }],
      ['s4', { ambience: null, effects: [{ what: 'a crowd murmurs', at: word('price').id, length: 'short' } as never] }],
      ['s6', { ambience: null, effects: [{ cue: 'wrote the order with a quill', what: 'a quill scratching on parchment', at: word('quill').id, length: 'medium' }] }],
    ]);
    for (const sfx of [FLAIR, SUBTLE]) {
      const plan = planSounds({ scenes, words, answers, sfx, durationMs: DURATION });
      const kept = plan.sounds.filter((s) => s.role === 'spot' && (s.kind ?? 'action') === 'action');
      expect(kept.map((s) => [s.description, s.cue])).toEqual([
        ['coins clinking into a wooden box', 'paid in coins'],
        ['chalk squeaking on a slate', 'a chalk mark on a slate'],
        ['small claws scurrying across stone', 'rats scurried'],
        ['a quill scratching on parchment', 'wrote the order with a quill'],
      ]);
      const meaning = plan.dropped.filter((d) => d.meaning);
      expect(meaning.map((d) => d.why)).toEqual([
        'its cue "a fortune in gold" is not in its shot\'s words or what the shot shows',
        'generic ("a soft whoosh" names no thing in the shot)',
        'no cue: it does not say which words or action it illustrates',
      ]);
    }
    expect(meaningless({ what: 'a door', cue: 'the door' }, { words: 'the door slams', action: '' })).toBeNull();
  });

  it("each lands on (just before) its word, and the 'sfx' check says how many were left out for meaning", () => {
    const answers = new Map<string, SceneSoundOutput>([['s2', { ambience: null, effects: [{ cue: 'a chalk mark on a slate', what: 'chalk squeaking on a slate', at: word('chalk').id, length: 'short' }, { cue: 'a sale', what: 'a till rings', at: word('slate').id, length: 'short' }] }]]);
    const plan = planSounds({ scenes, words, answers, sfx: FLAIR, durationMs: DURATION });
    const chalk = plan.sounds.find((s) => s.description === 'chalk squeaking on a slate')!;
    expect(chalk.startMs).toBe(word('chalk').startMs - 60);
    expect(chalk.word).toBe(word('chalk').id);
    const [, info] = sfxChecks({ rule: FLAIR, placed: [], beds: 0, spots: 1, generated: 1, reused: 0, missing: [], clear: plan.clear, levels: null, mixedWithout: null, dropped: plan.dropped });
    expect(info!.detail).toContain("1 left out as not about its shot's words or action");
  });
});

describe('the generic accents: only where they mean something, never a pop', () => {
  it('a whoosh on a cut to a new place, once a section; none on a return, none out of the title card', () => {
    const moments = flairMoments(scenes, words);
    const whooshes = moments.filter((m) => m.kind === 'whoosh');
    // s3: the tavern, new in section A; s5: the auction, new in section B. Not s4 (back to the market), not s6 (a second new place in B), not s1 (out of the title).
    expect(whooshes.map((m) => [m.scene, m.atMs, m.cue])).toEqual([
      ['s3', sceneSpans.get('s3')!.startMs, 'a cut to a new place'],
      ['s5', sceneSpans.get('s5')!.startMs, 'a cut to a new place'],
    ]);
  });

  it('a whoosh on a move in time the storyboard marks (a TRANSITION beat), even in the same place', () => {
    const same: SoundScene[] = [
      { id: 'a', shotKey: 'a', startMs: 0, endMs: 5000, sectionKey: 'A', place: 'village', purpose: null, beat: 'b1' },
      { id: 'b', shotKey: 'b', startMs: 5000, endMs: 9000, sectionKey: 'A', place: 'village', purpose: 'transition', beat: 'b2' },
      { id: 'c', shotKey: 'c', startMs: 9000, endMs: 12_000, sectionKey: 'A', place: 'village', purpose: 'transition', beat: 'b2' },
    ];
    expect(flairMoments(same, []).map((m) => [m.kind, m.scene, m.cue])).toEqual([['whoosh', 'b', 'a move in place or time']]);
    // Without the beat, the same place is no cut to anywhere.
    expect(flairMoments(same.map((s) => ({ ...s, purpose: null })), [])).toEqual([]);
  });

  it('an impact only on the stressed sentence of a reveal or a turn (its shortest), once a section', () => {
    const impacts = flairMoments(scenes, words).filter((m) => m.kind === 'impact');
    // s5 is the reveal; its short sentence is "Nobody bought." s7 (a turn) is in the same section: none.
    expect(impacts.map((m) => [m.scene, m.word, m.atMs, m.cue])).toEqual([['s5', word('bought').id, word('bought').startMs, 'the reveal: "Nobody bought."']]);
    expect(stressedSentence(sceneSpans.get('s5')!, words)!.text).toBe('Nobody bought.');
    // A sentence begun before the scene is not its own.
    expect(stressedSentence({ startMs: word('bidding').startMs, endMs: sceneSpans.get('s5')!.endMs }, words)!.text).toBe('Nobody bought.');
    // No reveal, or no written words: no impact.
    expect(flairMoments(scenes.map((s) => ({ ...s, purpose: null })), words).filter((m) => m.kind === 'impact')).toEqual([]);
    expect(flairMoments(scenes, words.map(({ text: _t, ...w }) => w)).filter((m) => m.kind === 'impact')).toEqual([]);
  });

  it('KI-916: the full stop of "Mr.", of an initial or of a list number ends no sentence, so no impact lands on it', () => {
    const said = (texts: string[]) => texts.map((text, i) => ({ id: `w${i}`, text, startMs: i * 400, endMs: i * 400 + 300 }));
    const scene = { startMs: 0, endMs: 60_000 };
    // "Mr." read as a sentence was the shortest of the scene: the impact landed on it.
    expect(stressedSentence(scene, said(['Then', 'Mr.', 'Graanhout', 'sold', 'every', 'bulb.', 'Nobody', 'paid.']))!.text).toBe('Nobody paid.');
    expect(stressedSentence(scene, said(['It', 'went', 'to', 'J.', 'P.', 'Morgan', 'in', 'the', 'end.', 'He', 'kept', 'it.']))!.text).toBe('He kept it.');
    expect(stressedSentence(scene, said(['Three', 'steps:', '1.', 'Buy', 'the', 'bulbs.', '2.', 'Wait.']))!.text).toBe('2. Wait.');
    // A real one-word sentence is still the stressed one.
    expect(stressedSentence(scene, said(['The', 'hall', 'was', 'full.', 'Silence.']))!.text).toBe('Silence.');
  });

  it('there are no pops, and the plan has only actions, whooshes and impacts', () => {
    expect(FLAIR_KINDS).toEqual(['whoosh', 'impact']);
    expect(Object.keys(FLAIR_SOUNDS)).toEqual(['whoosh', 'impact']);
    const plan = planSounds({ scenes, words, answers: new Map(), sfx: FLAIR, durationMs: DURATION });
    expect(plan.sounds.map((s) => s.kind)).toEqual(['whoosh', 'whoosh', 'impact']);
    expect(plan.sounds.some((s) => /pop/i.test(s.description))).toBe(false);
    // SW-030's profile has no accents at all.
    expect(planSounds({ scenes, words, answers: new Map(), sfx: SUBTLE, durationMs: DURATION }).sounds).toEqual([]);
  });

  it('a whoosh ends at its cut (into a section: before its first words); the impact plays on its word', () => {
    const plan = planSounds({ scenes, words, answers: new Map(), sfx: FLAIR, durationMs: DURATION });
    const [w1, w2, impact] = plan.sounds;
    expect([w1!.startMs, w1!.endMs]).toEqual([sceneSpans.get('s3')!.startMs - WHOOSH_LEAD_MS, sceneSpans.get('s3')!.startMs]);
    expect(w2!.endMs).toBe(sceneSpans.get('s5')!.startMs);
    expect(impact!.startMs).toBe(word('bought').startMs - 60);
    expect(plan.dropped).toEqual([]);
  });
});

describe('the levels: under the words quietly, a little louder in a pause', () => {
  const answers = new Map<string, SceneSoundOutput>([
    ['s1', { ambience: 'a busy 1630s Dutch market', effects: [{ cue: 'paid in coins', what: 'coins clinking into a wooden box', at: word('coins').id, length: 'short' }] }],
    ['s3', { ambience: 'a smoky 1630s tavern back room', effects: [{ cue: 'rats scurried', what: 'small claws scurrying across stone', at: word('rats').id, length: 'short' }] }],
  ]);
  const plan = planSounds({ scenes, words, answers, sfx: FLAIR, durationMs: DURATION });

  it('a spot over a word gets 20 dB under the voice, one wholly in a pause 16', () => {
    const spots = plan.sounds.filter((s) => s.role === 'spot');
    for (const s of spots) {
      const under = wordsUnder(s, words).length > 0;
      expect(s.underSpeech).toBe(under);
      expect(s.dbBelowVoice).toBe(under ? 20 : 16);
    }
    // The whoosh sits in the pause before its cut; the actions and the impact are on their words. The tavern's whoosh
    // is left out: the rats come 1.7 s after it, and what the words name comes first.
    expect(spots.map((s) => [s.kind, s.underSpeech, s.dbBelowVoice])).toEqual([
      ['action', true, 20],
      ['action', true, 20],
      ['whoosh', false, 16],
      ['impact', true, 20],
    ]);
    expect(plan.dropped).toEqual([{ what: `whoosh at ${(sceneSpans.get('s3')!.startMs / 1000).toFixed(1)} s (s3)`, why: 'closer than 2 s to another spot effect' }]);
  });

  // The mixer's measurement on scripted stems: 100 ms blocks of K-weighted energy, the voice at -20 LUFS over speech.
  const BLOCKS = Math.ceil(DURATION / 100);
  const energy = (lufs: number) => 10 ** ((lufs + 0.691) / 10);
  const gaps = gapsFromWords(words, DURATION);
  const speech: { startMs: number; endMs: number }[] = [];
  let at = 0;
  for (const g of gaps) {
    if (g.startMs > at) speech.push({ startMs: at, endMs: g.startMs });
    at = g.endMs;
  }
  if (at < DURATION) speech.push({ startMs: at, endMs: DURATION });
  const prefix = (e: Float64Array) => {
    const p = new Float64Array(e.length + 1);
    e.forEach((x, i) => (p[i + 1] = p[i]! + x));
    return p;
  };
  const voice = prefix(new Float64Array(BLOCKS).map((_, b) => (words.some((w) => b * 100 >= w.startMs && b * 100 < w.endMs) ? energy(-20) : 0)));
  /** Each effect delivered as loud as the voice; `ignore`: an effect the mixer cannot turn down (a fault). */
  const meter = (ignore?: string) => async (e: PlannedEffect) => {
    const out = new Float64Array(BLOCKS);
    for (let b = 0; b < BLOCKS; b++) {
      const ms = b * 100;
      if (ms < e.startMs || ms >= e.endMs) continue;
      const gain = e.id === ignore ? -16 : e.gaps.some((g) => ms >= g.startMs && ms < g.endMs) ? e.gapGainDb : e.speechGainDb;
      out[b] = energy(-20 + gain);
    }
    return out;
  };
  const files = new Map(plan.sounds.map((s) => [s.key, { key: s.key, assetId: s.key, storageKey: s.key, mimeType: 'audio/wav', durationMs: s.seconds * 1000, reused: false }]));
  const { cues, placed } = effectCues(plan, { files }, (k) => k);
  const level = (ignore?: string) => levelEffects({ cues, rule: FLAIR, durationMs: DURATION, voice, voiceLufs: -20, speech, gaps, meter: meter(ignore) });
  /** The band each effect may not be louder than: its figure less the tolerance. */
  const loudest = (e: EffectLevelReport['effects'][number]) => (e.role === 'ambience' ? { speech: FLAIR.ambience.underSpeechDbBelowVoice - 2, gap: FLAIR.ambience.betweenSpeechDbBelowVoice - 2 } : { peak: (e.targetDb ?? FLAIR.spot.dbBelowVoice) - 2 });

  it('the mixer puts every effect on its figure, and no effect is louder than its band', async () => {
    const { report } = await level();
    expect(report.ok).toBe(true);
    const spots = report.effects.filter((e) => e.role === 'spot');
    expect(spots.map((e) => e.targetDb)).toEqual([20, 20, 16, 20]);
    for (const e of report.effects) {
      const band = loudest(e);
      if (e.role === 'ambience') {
        expect(e.speechRatioDb!).toBeGreaterThanOrEqual(band.speech!);
        expect(e.speechRatioDb!).toBeCloseTo(26, 0);
        if (e.gapRatioDb !== null) expect(e.gapRatioDb).toBeGreaterThanOrEqual(band.gap!);
      } else {
        expect(e.peakRatioDb!).toBeGreaterThanOrEqual(band.peak!);
        expect(e.peakRatioDb!).toBeCloseTo(e.targetDb!, 0);
      }
    }
    const [lv] = sfxChecks({ rule: FLAIR, placed, beds: 3, spots: 4, generated: 6, reused: 0, missing: [], clear: plan.clear, levels: report, mixedWithout: null, flair: flairReport(placed, DURATION, []) });
    expect(lv).toMatchObject({ name: 'sfx-levels', ok: true });
    expect(lv!.detail).toContain('spot effects under the words 20.0 dB under the voice (aim 20)');
    expect(lv!.detail).toContain('spot effects in a pause 16.0 dB under the voice (aim 16)');
    expect(lv!.detail).toContain('ambience 26.0 dB under the voice under speech (aim 26)');
  });

  it('a spot under the words left louder than its band fails the check', async () => {
    const coins = cues.find((c) => c.dbBelowVoice === 20)!.id!;
    const { report } = await level(coins);
    const e = report.effects.find((x) => x.id === coins)!;
    expect(e.peakRatioDb).toBeCloseTo(16, 0);
    expect(e.ok).toBe(false);
    const [lv] = sfxChecks({ rule: FLAIR, placed, beds: 3, spots: 4, generated: 6, reused: 0, missing: [], clear: plan.clear, levels: report, mixedWithout: null, flair: flairReport(placed, DURATION, []) });
    expect(lv).toMatchObject({ ok: false });
    expect(lv!.detail).toContain(`${coins} more than 2 dB short of the rule`);
  });

  // As heard (KI-420): the voice's duck, a side-chain compressor keyed by the voice, takes 10 dB off under the words
  // here and nothing in the gaps. The spot effects play without it, the beds keep it, and every figure is measured after
  // it: the band proves what is heard.
  const DUCK = new Float64Array(BLOCKS).map((_, b) => (speech.some((s) => b * 100 >= s.startMs && b * 100 < s.endMs) ? 0.1 : 1));
  /** The mix as heard: a spot as metered (unducked), a bed through the duck. */
  const heardOf = (e: PlannedEffect, energies: Float64Array) => (e.unducked ? energies : energies.map((x, i) => x * DUCK[i]!));
  const levelHeard = (ignore?: string) => levelEffects({ cues, rule: FLAIR, durationMs: DURATION, voice, voiceLufs: -20, speech, gaps, meter: meter(ignore), heard: { duck: DUCK } });

  it('as heard: spot effects play without the duck, the beds keep it, and each lands on its figure after it', async () => {
    const { planned, report } = await levelHeard();
    expect(report).toMatchObject({ ok: true, heard: true });
    expect(planned.filter((p) => p.role === 'spot').every((p) => p.unducked === true)).toBe(true);
    expect(planned.filter((p) => p.role === 'ambience').some((p) => p.unducked)).toBe(false);
    // What is heard, recomputed here from the mix: a spot's loudest 400 ms and a bed's energy over the words it plays under.
    const heardDb = async (p: PlannedEffect) => {
      const e = heardOf(p, await meter()(p));
      if (p.role === 'spot') {
        let best = 0;
        for (let b = Math.floor(p.startMs / 100); b + 4 <= Math.ceil(p.endMs / 100) || b === Math.floor(p.startMs / 100); b++) best = Math.max(best, (e[b]! + e[b + 1]! + e[b + 2]! + e[b + 3]!) / 4);
        return -20 - (10 * Math.log10(best) - 0.691);
      }
      // A bed: the voice against the bed over the speech it plays under.
      let v = 0;
      let x = 0;
      for (let b = 0; b < BLOCKS; b++) if (b * 100 >= p.startMs && b * 100 < p.endMs && speech.some((s) => b * 100 >= s.startMs && b * 100 < s.endMs)) [v, x] = [v + voice[b + 1]! - voice[b]!, x + e[b]!];
      return 10 * Math.log10(v / x);
    };
    for (const p of planned) {
      const r = report.effects.find((e) => e.id === p.id)!;
      const heard = await heardDb(p);
      if (p.role === 'spot') {
        // Under the words about 20 dB under the voice, in a pause about 16: never louder than 18 or 14.
        const aim = wordsUnder(p, words).length > 0 ? 20 : 16;
        expect(r.targetDb).toBe(aim);
        expect(heard).toBeCloseTo(aim, 0);
        expect(heard).toBeGreaterThanOrEqual(aim - 2);
        expect(r.peakRatioDb!).toBeCloseTo(heard, 1);
      } else {
        // A bed is measured after the duck: 26 under the voice as heard, so it is set 10 dB louder under the words than
        // it would be without the duck, above its level in the gaps where it has any (nothing is taken off there).
        expect(r.speechRatioDb!).toBeCloseTo(26, 0);
        expect(heard).toBeGreaterThanOrEqual(FLAIR.ambience.underSpeechDbBelowVoice - 2);
        expect(Math.abs(heard - r.speechRatioDb!)).toBeLessThan(1.5);
        if (r.gapRatioDb !== null) expect(p.speechGainDb).toBeGreaterThan(p.gapGainDb);
        if (r.gapRatioDb !== null) expect(r.gapRatioDb).toBeGreaterThanOrEqual(FLAIR.ambience.betweenSpeechDbBelowVoice - 2);
      }
    }
    // Before the duck the same beds read 26 too: measured there, they would be heard 10 dB quieter than their figure.
    const before = (await level()).report.effects.filter((e) => e.role === 'ambience');
    const asHeard = report.effects.filter((e) => e.role === 'ambience');
    for (const [b, h] of before.map((e, i) => [e, asHeard[i]!] as const)) expect(h.speechGainDb - b.speechGainDb).toBeCloseTo(10, 0);
    const [lv] = sfxChecks({ rule: FLAIR, placed, beds: 3, spots: 4, generated: 6, reused: 0, missing: [], clear: plan.clear, levels: report, mixedWithout: null, flair: flairReport(placed, DURATION, []) });
    expect(lv).toMatchObject({ name: 'sfx-levels', ok: true });
    expect(lv!.detail).toContain('spot effects under the words 20.0 dB under the voice (aim 20)');
    expect(lv!.detail).toContain('spot effects in a pause 16.0 dB under the voice (aim 16)');
    expect(lv!.detail).toContain('measured as heard');
  });

  it('as heard: a spot left louder than its band (18 under the words) fails the check', async () => {
    const coins = cues.find((c) => c.dbBelowVoice === 20)!.id!;
    const { report } = await levelHeard(coins);
    const e = report.effects.find((x) => x.id === coins)!;
    expect(e.peakRatioDb).toBeCloseTo(16, 0);
    expect(e.ok).toBe(false);
    expect(report.ok).toBe(false);
  });
});

describe('spacing and the ceiling', () => {
  // A minute of words, every one of them naming a coin: an effect on each of 12 words 2.4 s apart, and one 1 s after the first.
  const dense: SoundWord[] = Array.from({ length: 150 }, (_, i) => ({ id: `d${i}`, startMs: 1000 + i * 400, endMs: 1300 + i * 400, text: 'coins' }));
  const one: SoundScene[] = [{ id: 'x', shotKey: 'x', startMs: 0, endMs: 61_000, sectionKey: null, place: 'counting-house' }];
  const effects = [0, 6, 12, 18, 24, 30, 36, 42, 48, 54, 60, 66].map((i) => ({ cue: 'coins', what: 'coins clinking into a wooden box', at: `d${i}`, length: 'short' as const }));
  const plan = planSounds({ scenes: one, words: dense, answers: new Map([['x', { ambience: null, effects: [...effects.slice(0, 2), { ...effects[0]!, at: 'd2' }] }]]), sfx: { ...FLAIR, spot: { ...FLAIR.spot, maxPerMinute: 99 } }, durationMs: 61_000 });

  it('never two within 2 s (none on top of another)', () => {
    const spots = plan.sounds.filter((s) => s.role === 'spot');
    expect(spots).toHaveLength(2);
    for (let i = 1; i < spots.length; i++) expect(spots[i]!.startMs - spots[i - 1]!.startMs).toBeGreaterThanOrEqual(FLAIR_SPACING_MS);
    expect(plan.dropped.map((d) => d.why)).toEqual(['on top of another spot effect']);
  });

  it('at most spot.maxPerMinute in any minute: a ceiling, the later left out (never a target: no answer, no effect)', () => {
    const many = planSounds({ scenes: one, words: dense, answers: new Map([['x', { ambience: null, effects: effects.slice(0, 3) }], ['y', { ambience: null, effects: [] }]]), sfx: { ...FLAIR, spot: { ...FLAIR.spot, maxPerMinute: 2 } }, durationMs: 61_000 });
    expect(many.sounds.map((s) => s.word)).toEqual(['d0', 'd6']);
    expect(many.dropped.map((d) => d.why)).toEqual(['more than 2 in a minute']);
    // Nothing to hear: nothing.
    expect(planSounds({ scenes: one, words: dense, answers: new Map([['x', { ambience: null, effects: [] }]]), sfx: FLAIR, durationMs: 61_000 }).sounds).toEqual([]);
  });

  it('when more want a place than the ceiling, what the words name comes first, then the impact, then the whoosh', () => {
    const three: SoundScene[] = [
      { id: 'a', shotKey: 'a', startMs: 0, endMs: 3000, sectionKey: 'A', place: 'market' },
      { id: 'b', shotKey: 'b', startMs: 3000, endMs: 20_000, sectionKey: 'A', place: 'tavern', purpose: 'reveal' },
    ];
    const ws: SoundWord[] = [
      { id: 'v0', startMs: 500, endMs: 800, text: 'Hello.' },
      { id: 'v1', startMs: 3100, endMs: 3400, text: 'Coins.' },
    ];
    const p = planSounds({ scenes: three, words: ws, answers: new Map([['b', { ambience: null, effects: [{ cue: 'coins', what: 'coins clinking', at: 'v1', length: 'short' }] }]]), sfx: { ...FLAIR, sectionClearMs: 0, spot: { ...FLAIR.spot, maxPerMinute: 1 } }, durationMs: 20_000 });
    expect(p.sounds.map((s) => s.kind)).toEqual(['action']);
    expect(p.dropped.map((d) => d.what.split(' ')[0])).toEqual(['impact', 'whoosh']);
  });
});
