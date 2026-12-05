import { CARTOON_RENDER_STYLE, RenderSpec, type RenderTitleFlashParams } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import {
  TITLE_FLASH_THEMES,
  TITLE_FLASH_TIMING,
  WHOOSH_LEAD_MS,
  buildTitleFlashSpec,
  chooseFlashCast,
  chooseTitleFlashTheme,
  entranceOf,
  shownWord,
  titleFlashMs,
  titleFlashSounds,
  titleLines,
  type FlashCharacter,
  type FlashWord,
} from './title-flash.ts';

/** "Money That Stopped Working" as local speech read it (ms on the narration's clock). */
const WORDS: FlashWord[] = [
  { text: 'Money', startMs: 0, endMs: 283 },
  { text: 'That', startMs: 283, endMs: 538 },
  { text: 'Stopped', startMs: 538, endMs: 1062 },
  { text: 'Working.', startMs: 1062, endMs: 1658 },
];

const person = (key: string, storyKey: string, poses: string[], basis = 'GENERIC'): FlashCharacter => ({ key, name: key, basis, storyKey, poses: Object.fromEntries(poses.map((p) => [p, `cast/characters/${key}/${p}.png`])) });
const CAST = {
  characters: [
    { key: 'a', name: 'A', storyKey: 'S1', stand: 'cast/characters/a/cheer.png', standPose: 'cheer', run: 'cast/characters/a/walk.png' },
    { key: 'b', name: 'B', storyKey: 'S2', stand: 'cast/characters/b/cheer.png', standPose: 'cheer', run: 'cast/characters/b/walk.png' },
  ],
  props: [{ key: 'coins', name: 'Coins', storyKey: 'S1', file: 'cast/props/coins.png' }],
};

const build = (words: FlashWord[] = WORDS, lateMs = 25) =>
  buildTitleFlashSpec({ segmentKey: 'COLD_OPEN', words, narrationMs: Math.max(...words.map((w) => w.endMs)), lateMs, theme: 'money', cast: CAST, style: CARTOON_RENDER_STYLE, width: 1920, height: 1080, narrationFile: 'narration/COLD_OPEN.wav' });
const paramsOf = (spec: RenderSpec) => spec.scenes[0]!.params as RenderTitleFlashParams;

describe('the title flash spec', () => {
  it("lands each word on its spoken onset as heard: the lead, the word's start and the narration's lateness", () => {
    const f = build();
    const words = paramsOf(f.spec).words;
    expect(words.map((w) => w.text)).toEqual(['Money', 'That', 'Stopped', 'Working']);
    expect(words.map((w) => w.atMs)).toEqual(WORDS.map((w) => TITLE_FLASH_TIMING.leadMs + w.startMs + 25));
    // A word read later lands later, by the same amount.
    const later = build(WORDS.map((w, i) => (i === 2 ? { ...w, startMs: w.startMs + 200 } : w)));
    expect(paramsOf(later.spec).words[2]!.atMs - words[2]!.atMs).toBe(200);
  });

  it('is one title-flash scene, valid, with no captions and its own quick fades', () => {
    const f = build();
    expect(RenderSpec.safeParse(f.spec).success).toBe(true);
    expect(f.spec.scenes).toHaveLength(1);
    expect(f.spec.scenes[0]!.template).toBe('title-flash');
    expect(f.spec.captions).toBeUndefined();
    expect(f.spec.narrator).toBeUndefined();
    expect(f.spec.boundary).toEqual({ fadeInMs: 100, dipOutMs: 100 });
  });

  it('fits 3 to 5 seconds, the people running off after the whole title has landed', () => {
    for (const narrationMs of [300, 900, 1658, 2600, 3300]) {
      const { durationMs, tailMs } = titleFlashMs(narrationMs);
      expect(durationMs).toBeGreaterThanOrEqual(3000);
      expect(durationMs).toBeLessThanOrEqual(5000);
      expect(tailMs).toBeGreaterThanOrEqual(TITLE_FLASH_TIMING.minTailMs);
    }
    const f = build();
    expect(f.durationMs).toBeGreaterThanOrEqual(3000);
    expect(f.durationMs).toBeLessThanOrEqual(5000);
    const p = paramsOf(f.spec);
    const lastLand = Math.max(...p.words.map((w) => w.atMs));
    for (const a of p.actors) {
      expect(a.runOff.atMs).toBeGreaterThan(lastLand);
      expect(a.runOff.atMs).toBeLessThan(f.durationMs);
    }
    // A title read too slowly for 5 s keeps its whole read and the run-off: never cut.
    expect(titleFlashMs(4200).durationMs).toBe(TITLE_FLASH_TIMING.leadMs + 4200 + TITLE_FLASH_TIMING.minTailMs);
  });

  it('stacks the title in short lines and slams its first and last words', () => {
    expect(titleLines(['MONEY', 'THAT', 'STOPPED', 'WORKING'])).toEqual([0, 0, 1, 2]);
    expect(titleLines(['SAY', 'WHAT?'])).toEqual([0, 0]);
    expect(titleLines(['IMPOSSIBLE'])).toEqual([0]);
    const lines = [0, 0, 1, 2];
    expect(lines.map((_, i) => entranceOf(i, lines))).toEqual(['slam', 'slide-right', 'slide-left', 'slam']);
    // Nothing drops onto a lower line (it would fall through the words above); a lower line's first word never slides in from the right.
    const long = [0, 0, 0, 1, 1, 1, 2, 2, 2];
    const entrances = long.map((_, i) => entranceOf(i, long));
    expect(entrances).toEqual(['slam', 'slide-right', 'drop', 'slide-left', 'pop', 'slide-right', 'pop', 'slide-right', 'slam']);
    for (const [i, e] of entrances.entries()) if (long[i]! > 0) expect(e, String(i)).not.toBe('drop');
    expect(shownWord('"Working."')).toBe('Working');
    expect(shownWord('What?')).toBe('What?');
  });

  it("puts the people either side, facing the middle, and the theme's sounds on the words and the run-off", () => {
    const f = build();
    const p = paramsOf(f.spec);
    // Each runs off by the side they came in from: never across the title.
    expect(p.actors.map((a) => [a.x, a.flip, a.enter.from, a.runOff.to])).toEqual([
      [0.115, false, 'left', 'left'],
      [0.885, true, 'right', 'right'],
    ]);
    expect(p.colours).toEqual(TITLE_FLASH_THEMES.money.colours);
    expect(f.sounds.map((s) => s.kind)).toEqual(['impact', 'whoosh', 'whoosh', 'impact', 'sting']);
    expect(f.sounds[1]!.startMs).toBe(p.words[1]!.atMs - WHOOSH_LEAD_MS);
    expect(f.sounds.at(-1)!.startMs).toBe(f.runOffMs);
    for (const [i, s] of f.sounds.entries()) {
      expect(s.endMs).toBeLessThanOrEqual(f.sounds[i + 1]?.startMs ?? f.durationMs);
    }
  });

  it('a long title has a sound per line, not per word', () => {
    const words = Array.from({ length: 9 }, (_, i) => ({ atMs: 400 + i * 250, entrance: i === 0 ? ('slam' as const) : ('pop' as const), line: Math.floor(i / 3) }));
    expect(titleFlashSounds(words, 3000, 4000, 'say-what').filter((s) => s.kind !== 'sting')).toHaveLength(3);
  });
});

describe('the theme', () => {
  it('is chosen by a fixed rule: the same inputs, the same theme', () => {
    const a = { title: 'Money That Stopped Working', theme: 'fixes that backfired', stories: ['The Great Hanoi Rat Massacre', "Diocletian's Price Edict", 'The Kipper- und Wipperzeit'] };
    const one = chooseTitleFlashTheme(a);
    expect(one).toEqual(chooseTitleFlashTheme({ ...a, stories: [...a.stories] }));
    expect(one.key).toBe('money');
    expect(one.matched).toEqual(expect.arrayContaining(['money', 'edict']));
  });

  it('reads detective cases, disasters and the brand look', () => {
    expect(chooseTitleFlashTheme({ title: 'Impossible Cold Cases That Were Finally Solved' }).key).toBe('case-file');
    expect(chooseTitleFlashTheme({ title: 'The Fire Nobody Could Stop', theme: 'disasters' }).key).toBe('disaster');
    expect(chooseTitleFlashTheme({ title: 'Five Very Odd Hats' })).toMatchObject({ key: 'say-what', matched: [] });
    // A tie goes to the earlier theme.
    expect(chooseTitleFlashTheme({ title: 'Mystery Money' }).key).toBe('case-file');
  });
});

describe('the cast', () => {
  it("takes one runner per story in the running order, never a real person or one who cannot run, and the theme's props first", () => {
    const stories = [
      { key: 'S1', characters: [person('king', 'S1', ['neutral', 'walk'], 'REAL_LABELLED'), person('clerk', 'S1', ['neutral'])], props: [{ key: 'crate', name: 'Crate', description: 'a wooden crate', storyKey: 'S1', file: 'cast/props/crate.png' }] },
      { key: 'S2', characters: [person('trader', 'S2', ['cheer', 'walk']), person('buyer', 'S2', ['neutral', 'walk'])], props: [{ key: 'coin-purse', name: 'Coin purse', description: 'a purse of coins', storyKey: 'S2', file: 'cast/props/coin-purse.png' }] },
      { key: 'S3', characters: [person('minter', 'S3', ['shocked', 'walk'])], props: [] },
    ];
    const c = chooseFlashCast(stories, 'money');
    expect(c.characters.map((x) => [x.key, x.standPose])).toEqual([
      ['trader', 'cheer'],
      ['minter', 'shocked'],
    ]);
    expect(c.props.map((p) => p.key)).toEqual(['coin-purse', 'crate']);
    expect(c.notes.join(' ')).toMatch(/king \(a real person/);
    // One story: two from it.
    expect(chooseFlashCast([stories[1]!], 'money').characters.map((x) => x.key)).toEqual(['trader', 'buyer']);
    // Nobody who can run: the title alone.
    expect(chooseFlashCast([stories[0]!], 'money').characters).toEqual([]);
  });
});
