import { describe, expect, it } from 'vitest';
import { AnimationRenderJobInput } from './animation.ts';
import { FIX_LINES, FIX_LINE_CHARS, OWNER_WATCHED, RENDER_WORDS_MAX, RenderAgainRequest, aimWords, fixLines, missingByReason, missingDrawings, missingSaidIn, missingSentence, ownerFixes, renderMoney, renderNeedUsd, watchedScenes } from './render-words.ts';

/**
 * KI-984: the owner's words on a finished video, in every form that sends them: the whole note in lines the render job
 * reads, the scenes it is about, the money asked for it, and the drawings the video was made without.
 */

const ID = '01900000-0000-7000-8000-000000000001';
/** The render job's input with these fixes, as AnimationService.render builds it. */
const readable = (fixes: Record<string, string[]>) =>
  AnimationRenderJobInput.safeParse({ renderId: ID, storyboardId: ID, version: 1, maxCostUsd: 3, estimateUsd: 0.6, requestedBy: 'owner', fixes }).success;
/** The words of the owner's fix lines put together again. */
const told = (fixes: Record<string, string[]>) =>
  fixes['*']!.map((l) => l.slice(OWNER_WATCHED.length).replace(/^\(about SH[^)]*\) /, '')).join(' ');
const squeezed = (s: string) => s.replace(/\s+/g, '');

describe('the longest note a form takes (KI-984)', () => {
  const SHORT = 'No. '; // the worst case for cutting at sentences: every line ends early
  const texts: [string, string][] = [
    ['plain sentences', 'Hold the map a little longer before the van leaves. '.repeat(60)],
    ['a long word after every short sentence', `${'The guard looks away from the door before the van arrives. '.repeat(4)}${'x'.repeat(300)} `.repeat(6)],
    ['very short sentences', SHORT.repeat(600)],
    ['no space at all', 'x'.repeat(3000)],
    ['characters written as two', '\u{1F600}'.repeat(1500)],
    ['shots by their keys', `In SH018 and SH019 the van is late. ${'The door opens too early and the guard looks away. '.repeat(60)}`],
    ['many shots by their keys', `${Array.from({ length: 24 }, (_, i) => `SH0${10 + i}`).join(', ')}: ${'the guard faces the door and the lamp is lit. '.repeat(60)}`],
  ];
  it.each(texts)('is told whole, in lines a render reads: %s', (_, text) => {
    const note = text.slice(0, RENDER_WORDS_MAX).replace(/[\uD800-\uDBFF]$/, '').trim();
    expect(note.length).toBeGreaterThan(RENDER_WORDS_MAX - 60);
    const fixes = ownerFixes(note);
    expect(readable(fixes)).toBe(true);
    expect(fixes['*']!.length).toBeLessThanOrEqual(FIX_LINES);
    expect(squeezed(told(fixes))).toBe(squeezed(note));
    for (const l of fixes['*']!) {
      expect(l.length).toBeLessThanOrEqual(FIX_LINE_CHARS);
      expect(l.startsWith(OWNER_WATCHED)).toBe(true);
      expect(l).not.toMatch(/[\uD800-\uDBFF]$/);
    }
  });

  it('cuts at sentences while that fits, and fills the lines only when it does not', () => {
    const note = 'The guard faces the door. '.repeat(40).trim();
    for (const l of fixLines([note])) expect(l.endsWith('door.')).toBe(true);
    // Sentences of 260: one a line, eight of them and two more notes would take more lines than a render reads.
    const long = `${'a '.repeat(129)}b. `.repeat(8).trim();
    const lines = fixLines([long, 'Second.', 'Third.']);
    expect(lines.slice(-2)).toEqual(['Second.', 'Third.']);
    expect(lines.slice(0, -2).join(' ')).toBe(long);
  });

  it('the request takes that much and no more, and none of what the server does not know', () => {
    const base = { storyboardId: ID, version: 2, confirm: true, maxCostUsd: 5 };
    expect(RenderAgainRequest.safeParse(base).success).toBe(true);
    expect(RenderAgainRequest.safeParse({ ...base, words: 'x'.repeat(RENDER_WORDS_MAX), watchedRenderId: ID, useInEpisode: true }).success).toBe(true);
    expect(RenderAgainRequest.safeParse({ ...base, words: 'x'.repeat(RENDER_WORDS_MAX + 1) }).success).toBe(false);
    expect(RenderAgainRequest.safeParse({ ...base, fixes: {} }).success).toBe(false);
  });
});

describe('which scenes a note is about (PAGES-4)', () => {
  const scenes = watchedScenes([
    { shotKey: null, startMs: 0, endMs: 4_000 },
    { shotKey: 'SH001', startMs: 4_000, endMs: 60_000 },
    { shotKey: 'SH018', startMs: 185_000, endMs: 194_400 },
    { shotKey: 'SH019', startMs: 194_400, endMs: 240_000 },
    { shotKey: 'SH020a', startMs: 240_000, endMs: 250_000 },
  ]);
  const about = (note: string) => aimWords(note, scenes).scenes.map((s) => s.n);

  it.each<[string, string[], string]>([
    ['At 3:12 the guard is behind the desk', ['18'], 'At 3:12 (SH018) the guard is behind the desk'],
    // The scene that second belongs to: the cut is in the middle of 3:14.
    ['At 3:14 the lamp is off', ['19'], 'At 3:14 (SH019) the lamp is off'],
    ['In scene 18 the van is late', ['18'], 'In scene 18 (SH018) the van is late'],
    ['Scenes 18, 19 and 20a are too dark', ['18', '19', '20a'], 'Scenes 18, 19 and 20a (SH018, SH019, SH020A) are too dark'],
    ['Scenes 18 to 20 are too dark', ['18', '19'], 'Scenes 18 to 20 (SH018, SH019) are too dark'],
    // A stretch of time is every scene shown in it, not its first and its last.
    ['From 3:06-3:10 nobody moves', ['18'], 'From 3:06-3:10 (SH018) nobody moves'],
    ['From 0:10 to 4:05 the van is missing', ['1', '18', '19', '20a'], 'From 0:10 to 4:05 (SH001, SH018, SH019, SH020A) the van is missing'],
    ['3:10 - 4:05: too dark', ['18', '19', '20a'], '3:10 - 4:05 (SH018, SH019, SH020A): too dark'],
    ['Between 3:10 and 4:05 it is too dark', ['18', '19', '20a'], 'Between 3:10 and 4:05 (SH018, SH019, SH020A) it is too dark'],
    ['Around 3:12 and 4:05 there is a white flicker', ['18', '20a'], 'Around 3:12 (SH018) and 4:05 (SH020A) there is a white flicker'],
    ['From 4:05 to 0:10 it is wrong', ['1', '20a'], 'From 4:05 to 0:10 (SH020A, SH001) it is wrong'],
    // The same times as people type them on a phone.
    ['At 3.12 there is a flicker', ['18'], 'At 3.12 (SH018) there is a flicker'],
    ['at 3 min 12 the guard faces away', ['18'], 'at 3 min 12 (SH018) the guard faces away'],
    ['Around 4 minutes and 5 seconds he is gone', ['20a'], 'Around 4 minutes and 5 seconds (SH020A) he is gone'],
    ['From 3m10s to 4m05s it is too dark', ['18', '19', '20a'], 'From 3m10s to 4m05s (SH018, SH019, SH020A) it is too dark'],
    ['From 3.10-4.05 it is too dark', ['18', '19', '20a'], 'From 3.10-4.05 (SH018, SH019, SH020A) it is too dark'],
    ['Make scene 19, 2 seconds longer', ['19'], 'Make scene 19 (SH019), 2 seconds longer'],
    ['SH001 is fine', ['1'], 'SH001 is fine'],
    // A number of people or things behind a scene's is not a scene: they lost it, and the render was told of others too.
    ['In scene 18, 3 guards stand too close', ['18'], 'In scene 18 (SH018), 3 guards stand too close'],
    ['Between scene 18 and 19 people walk past', ['18'], 'Between scene 18 (SH018) and 19 people walk past'],
    ['In scene 1, 20 people should be seen', ['1'], 'In scene 1 (SH001), 20 people should be seen'],
    ['Change scene 18 to 19 guards', ['18'], 'Change scene 18 (SH018) to 19 guards'],
    ['In scenes 18 and 19, 1 guard is missing', ['18', '19'], 'In scenes 18 and 19 (SH018, SH019), 1 guard is missing'],
    ['In scene 18, 19 guards and 20 dogs run', ['18'], 'In scene 18 (SH018), 19 guards and 20 dogs run'],
    ['In scene 18, 19 and 20 guards run', ['18'], 'In scene 18 (SH018), 19 and 20 guards run'],
    ['In scene 18, 1 is too many', ['18'], 'In scene 18 (SH018), 1 is too many'],
    // … and a list of scenes still is one, however it is written.
    ['Scene 1, 18 and 19 are too dark', ['1', '18', '19'], 'Scene 1, 18 and 19 (SH001, SH018, SH019) are too dark'],
    ['Scene 1, 18, 19: wrong', ['1', '18', '19'], 'Scene 1, 18, 19 (SH001, SH018, SH019): wrong'],
    ['The van is late in scene 18, 19. It is dark', ['18', '19'], 'The van is late in scene 18, 19 (SH018, SH019). It is dark'],
    ['Scene 18 and 19 are too dark', ['18', '19'], 'Scene 18 and 19 (SH018, SH019) are too dark'],
    ['The van is late in scene 18 & 19.', ['18', '19'], 'The van is late in scene 18 & 19 (SH018, SH019).'],
    ['Scenes 18 and 19 guards face away', ['18', '19'], 'Scenes 18 and 19 (SH018, SH019) guards face away'],
    ['Scenes 1, 18, and 19 feel slow', ['1', '18', '19'], 'Scenes 1, 18, and 19 (SH001, SH018, SH019) feel slow'],
    ['Scenes 18, 19 need more light', ['18', '19'], 'Scenes 18, 19 (SH018, SH019) need more light'],
    ['Scene 18: the van is late', ['18'], 'Scene 18 (SH018): the van is late'],
    ['In scene 3:12 the lamp is off', ['18'], 'In scene 3:12 (SH018) the lamp is off'],
    ['Scene 18-19: too dark', ['18', '19'], 'Scene 18-19 (SH018, SH019): too dark'],
  ])('%s', (note, named, words) => {
    expect(about(note)).toEqual(named);
    expect(aimWords(note, scenes).words).toBe(words);
  });

  it.each(['The music is too loud everywhere', 'He was shot 3 times', 'It happened at 3:12 am', 'It happened at 3:12 p.m. that day', 'It ran for 1:02:33', 'A 3:12.5 clip', 'It opened at 3.12 pm', 'Make him about 1.50 metres tall',
    'Version 3.12 was better', 'Slow it down to 1.25 times', 'The sum is about 3.12 million', 'The first 3 minutes are great'])('names no scene: %s', (note) => {
    expect(aimWords(note, scenes)).toEqual({ scenes: [], unknown: [], words: note });
  });

  it('says a time or a scene the video does not have, and reads nothing with no video', () => {
    expect(aimWords('At 9:30 and in scene 77 it is dark', scenes)).toMatchObject({ scenes: [], unknown: ['9:30', 'scene 77'] });
    expect(aimWords('At 3:12 it is dark', [])).toEqual({ scenes: [], unknown: [], words: 'At 3:12 it is dark' });
  });

  it('a report that lists its scenes in a way that cannot be read has none: the words go as they were written', () => {
    for (const junk of [null, undefined, 'x', {}, [{ id: 3 }], [null]]) expect(watchedScenes(junk)).toEqual([]);
    expect(aimWords('At 1:10 the van is wrong', []).words).toBe('At 1:10 the van is wrong');
  });

  it('a long note with many times is still told whole', () => {
    const note = `${'At 3:12 look. At 4:01 look. '.repeat(80)}`.slice(0, RENDER_WORDS_MAX).trim();
    const aimed = aimWords(note, scenes);
    expect(aimed.scenes.map((s) => s.n)).toEqual(['18', '20a']);
    expect(readable(ownerFixes(aimed.words))).toBe(true);
    expect(squeezed(told(ownerFixes(aimed.words)))).toBe(squeezed(aimed.words));
  });
});

describe('what a render again asks for (PATH-M2, DIRECTOR-3)', () => {
  it.each<[string, { totalUsd: number | null; ceilingUsd: number; left: number }, { remainingUsd: number; grantUsd: number; riseUsd: number }]>([
    ['under its share: nothing is asked', { totalUsd: 6, ceilingUsd: 25, left: 8 }, { remainingUsd: 8, grantUsd: 0, riseUsd: 0 }],
    ['exactly its share', { totalUsd: 6, ceilingUsd: 25, left: 6 }, { remainingUsd: 6, grantUsd: 0, riseUsd: 0 }],
    // What is asked for is what the render needs (12 for an estimate of 6), not its estimate alone.
    ['partly over: only what is missing', { totalUsd: 6, ceilingUsd: 25, left: 1.5 }, { remainingUsd: 1.5, grantUsd: 10.5, riseUsd: 10.5 }],
    ['used up', { totalUsd: 6, ceilingUsd: 25, left: 0 }, { remainingUsd: 0, grantUsd: 12, riseUsd: 12 }],
    // Story 1: US$79 of a US$16 share. The share has to rise by 75 for a render of up to 12, and 12 more is set aside.
    ['far over: the render is asked for, not the book-keeping', { totalUsd: 6, ceilingUsd: 25, left: -63 }, { remainingUsd: 0, grantUsd: 75, riseUsd: 12 }],
    ['never more than one render may cost', { totalUsd: 14, ceilingUsd: 25, left: 0 }, { remainingUsd: 0, grantUsd: 25, riseUsd: 25 }],
    ['over the most one render may cost: a larger share does not help', { totalUsd: 26, ceilingUsd: 25, left: 1 }, { remainingUsd: 1, grantUsd: 0, riseUsd: 0 }],
    ['not priced', { totalUsd: null, ceilingUsd: 25, left: -3 }, { remainingUsd: 0, grantUsd: 0, riseUsd: 0 }],
  ])('%s', (_, given, asked) => {
    expect(renderMoney(given)).toEqual(asked);
  });

  it('asked for by its owner, its share has to cover the drawings that need another try too', () => {
    const f = { totalUsd: 6, ceilingUsd: 25, left: 8 };
    expect(renderMoney({ ...f, whole: true })).toEqual({ remainingUsd: 8, grantUsd: 4, riseUsd: 4 });
    expect(renderMoney({ ...f, left: 12, whole: true })).toMatchObject({ grantUsd: 0 });
    expect(renderMoney({ ...f, totalUsd: 26, whole: true })).toMatchObject({ grantUsd: 0 });
  });

  it('a render needs up to twice its estimate, at least US$2 over it, and never more than one may cost', () => {
    const need = (totalUsd: number) => renderNeedUsd(totalUsd, 25);
    expect([0, 0.4, 6, 12.12, 20, 25].map(need)).toEqual([0, 2.4, 12, 24.24, 25, 25]);
    // Story 1's fourth render: estimated at 12.12, and it came to 23.80.
    expect(need(12.12)).toBeGreaterThan(23.8);
  });

  it('the raised share fits the render, whatever was overspent', () => {
    for (const left of [-120.37, -63, -0.01, 0, 0.005, 3.333]) {
      const m = renderMoney({ totalUsd: 6.123, ceilingUsd: 25, left });
      expect(left + m.grantUsd).toBeGreaterThanOrEqual(12.246 - 1e-9);
      expect(m.riseUsd).toBeLessThanOrEqual(12.246 + 0.02);
    }
  });
});

describe('the drawings a video was made without (PHONE-5)', () => {
  const reason = 'failed the asset QA after its regenerations';
  const report = (missingCast: { kind: string; key: string; reason: string }[], ok = missingCast.length === 0) => ({
    missingCast,
    checks: [{ name: 'probe', ok: true, detail: '' }, { name: 'cast-qa', ok, detail: '' }],
    castPlan: { characters: [{ key: 'pieter', name: 'Pieter van Dam' }] },
  });

  it('says how many and the first few names, in words', () => {
    const m = missingDrawings(report([
      { kind: 'character', key: 'pieter', reason },
      { kind: 'pose', key: 'pieter/arms-crossed', reason },
      { kind: 'prop', key: 'white-van', reason },
      { kind: 'set', key: 'police_station', reason },
      { kind: 'prop', key: 'safe', reason },
    ]))!;
    expect(m).toEqual({ count: 5, names: ['Pieter van Dam', 'one pose of Pieter van Dam', 'white van', 'police station', 'safe'] });
    const said = missingSentence(m);
    expect(said).toBe('5 drawings could not be made, so the video is without them: Pieter van Dam, one pose of Pieter van Dam, white van and 2 more.');
    expect(missingSaidIn(`Story K2 "The Van" is rendered. ${said} The Judge only advised on it (REJECT): no.`)).toBe(said);
  });

  it('one is one, and two are two', () => {
    expect(missingSentence(missingDrawings(report([{ kind: 'prop', key: 'safe', reason }]))!)).toBe('1 drawing could not be made, so the video is without it: safe.');
    expect(missingSentence(missingDrawings(report([{ kind: 'prop', key: 'safe', reason }, { kind: 'prop', key: 'van', reason }]))!)).toBe('2 drawings could not be made, so the video is without them: safe and van.');
  });

  it('says nothing where nothing is missing, the check passed, or the report cannot be read', () => {
    expect(missingDrawings(report([]))).toBeNull();
    expect(missingDrawings(report([{ kind: 'prop', key: 'safe', reason }], true))).toBeNull();
    expect(missingDrawings({ missingCast: [{ kind: 'prop', key: 'safe', reason }] })).toBeNull();
    for (const bad of [null, undefined, 'x', 3, { missingCast: 'x' }]) expect(missingDrawings(bad)).toBeNull();
    expect(missingSaidIn('Story K2 "The Van" is rendered.')).toBeNull();
  });

  it('groups them by why, the largest first', () => {
    const groups = missingByReason([
      { key: 'a', reason: "over the render's ceiling of $25" },
      { key: 'b', reason },
      { key: 'c', reason: 'its picture failed a check (two hands) and no redraw passed the asset QA' },
      { key: 'd', reason: 'its picture was not checked by the asset QA (the check gave no usable answer)' },
      { key: 'e', reason: 'The provider answered 402' },
    ]);
    expect(groups.map((g) => [g.why, g.items.map((i) => i.key).join('')])).toEqual([
      ['It did not pass the picture check', 'bc'],
      ['The render had reached the most it may cost', 'a'],
      ['Its picture could not be checked', 'd'],
      ['It could not be drawn', 'e'],
    ]);
  });
});
