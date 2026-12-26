import { sayWhatGuide } from '@docengine/channel';
import { ChannelStyleGuideContent, NewChannelGuideContent, RenderStageParams, historyEconomicsGuide, type StageActor, type StageProp } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { HISTORY_ECONOMICS_FIXTURE, SAY_WHAT_FIXTURE } from '../bench/fixtures.ts';
import { visualPolicy } from '../visual-policy.ts';
import { buildScenes } from './build.ts';
import { DEFAULT_PROP_SIZE, checkCastPlan, type ArtDirectionOutput } from './direction.ts';
import { MAX_PROP_HEIGHT, PERSON_HEIGHT, plannedPropHeight, type PlannedScene } from './plan.ts';
import { largeKindsNamed } from './place-words.ts';
import { holdsStanding } from './prop-cuts.ts';
import { MAX_LARGE_PROP_HEIGHT, drawnAsOf, inTheHand, largeKindOf, largeSprites, likelySizeOf } from './scale.ts';
import { largeThingOf, realSizeOf, sizeOnlyOf, thingHead } from './scale.ts';
import { spritePath, type CastIndex } from './types.ts';

/**
 * ACT-1 (KI-843): a tall thing that stands on the ground is drawn at its real height. Story 1's robbers' "long ladder"
 * (the library's "A long straight grey aluminium ladder with evenly spaced rungs") was a hand-held object to the art
 * director, cut to the hand-held cap: half the robber's height beside it, a toy, where the story's ladder goes twenty
 * feet down to a balcony.
 */

const sayWhat = ChannelStyleGuideContent.parse(NewChannelGuideContent.parse(sayWhatGuide()));
const sw = visualPolicy(sayWhat.profile);
const fx = SAY_WHAT_FIXTURE;
const empty: CastIndex = { characters: [], props: [], sets: [] };
const ad = (props: ArtDirectionOutput['props']): ArtDirectionOutput => ({ period: 'today', characters: [], props, sets: [], unseen: [], notes: [] });
const swPlan = (out: ArtDirectionOutput, cast: CastIndex = empty) => checkCastPlan(out, { shots: fx.shots, subjects: fx.subjects, cast, visual: sw, people: true });

describe('a tall thing that stands on the ground is known by its name and drawn at its real height', () => {
  it('a ladder, a stepladder, a lamp post, a flagpole, an easel and a coat stand', () => {
    expect(largeKindOf('Long ladder', 'A long straight grey aluminium ladder with evenly spaced rungs.')).toEqual({ kind: 'ladder', size: 1.5 });
    expect(largeKindOf('an extension ladder')).toEqual({ kind: 'ladder', size: 1.5 });
    expect(largeKindOf('ladders')).toEqual({ kind: 'ladder', size: 1.5 });
    for (const name of ['a step ladder', 'stepladder', 'a paint-spattered stepladder']) expect(largeKindOf(name), name).toEqual({ kind: 'stepladder', size: 0.9 });
    for (const name of ['a lamp post', 'Victorian street lamp', 'lamppost']) expect(largeKindOf(name), name).toEqual({ kind: 'lamp post', size: 1.6 });
    for (const name of ['a flagpole', 'the flag pole', 'flagstaff']) expect(largeKindOf(name), name).toEqual({ kind: 'flagpole', size: 1.6 });
    for (const name of ["an artist's easel", 'a coat stand', 'a hat stand']) expect(largeKindOf(name), name).toEqual({ kind: 'easel', size: 1 });
  });

  it('a rope ladder, a part of one, a thing on one and a small copy of one are not', () => {
    for (const name of ['a rope ladder', 'ladder rungs', "a ladder's rung", 'a painting on an easel', 'a flag', 'a toy ladder', 'a model of a lamp post', 'a photo of the ladder', 'a lamp']) expect(largeKindOf(name), name).toBeNull();
  });

  it("the art director's hand-sized ladder is its kind's size, large, on Say What?", () => {
    const p = swPlan(ad([{ key: 'long-ladder', name: 'Long ladder', description: 'A long straight grey aluminium ladder with evenly spaced rungs.', reuse: false, sizeVsPerson: 0.5 }]));
    const ladder = p.props.find((x) => x.key === 'long-ladder');
    expect(ladder).toMatchObject({ sizeVsPerson: 1.5, large: true });
    expect(p.notes.some((n) => n.includes('"long-ladder" is a ladder: 1.5'))).toBe(true);
    // Taller than a standing adult, under the large cap; it was cut to the hand-held cap, about half an adult.
    expect(plannedPropHeight('long-ladder', p)).toBeCloseTo(1.5 * PERSON_HEIGHT, 3);
    expect(plannedPropHeight('long-ladder', p)).toBeGreaterThan(PERSON_HEIGHT);
    expect(plannedPropHeight('long-ladder', p)).toBeLessThanOrEqual(MAX_LARGE_PROP_HEIGHT);
    expect(plannedPropHeight('long-ladder', { ...p, props: p.props.map((x) => ({ ...x, large: false })) })).toBe(MAX_PROP_HEIGHT);
    expect(MAX_PROP_HEIGHT).toBeLessThan(PERSON_HEIGHT * 0.6);
    // A large prop: on the floor behind the people, its drawing among the plan's large sprites.
    expect(largeSprites(p).has(spritePath.prop('long-ladder'))).toBe(true);
  });

  it("a reused library ladder is sized by the library's own words, whatever the plan calls it", () => {
    const cast: CastIndex = { characters: [], sets: [], props: [{ key: 'long-ladder', name: 'Long ladder', description: 'A long straight grey aluminium ladder with evenly spaced rungs.' }] };
    const p = swPlan(ad([{ key: 'long-ladder', name: 'the way down', description: 'what they climb down', reuse: true, sizeVsPerson: 0.3 }]), cast);
    expect(p.props.find((x) => x.key === 'long-ladder')).toMatchObject({ reuse: true, sizeVsPerson: 1.5, large: true });
  });
});

describe('KI-981: the words for ships that steam and cars that are saloons', () => {
  it('a steamer and a steamship are ships, and one for the kitchen is none', () => {
    for (const name of ['Steamer', 'Paddle steamer', 'The old steamship', 'Paddle steamers']) {
      expect(largeKindOf(name), name).toEqual({ kind: 'ship', size: 1.6 });
    }
    expect(largeThingOf('Paddle steamer')).toBe(largeThingOf('Steamship'));
    for (const name of ['Bamboo steamer', 'Rice steamer', 'Clothes steamer']) {
      expect(largeKindOf(name), name).toBeNull();
    }
  });

  it('a saloon is a car with its doors, its make or its colour said; any other is a bar', () => {
    const car = ['Saloon car', 'Four-door saloon', 'a 4-door 1960s saloon', 'Black saloon', 'Nissan Cedric saloon'];
    for (const name of [...car, 'a dark blue Toyota Corolla saloon', 'a black four-door Nissan Cedric saloon']) {
      expect(largeKindOf(name), name).toEqual({ kind: 'car', size: 0.8 });
    }
    const bar = ['Saloon', 'The old saloon', 'Western saloon', 'a red wooden saloon', 'Saloon door'];
    for (const name of [...bar, 'Black saloon bar', 'a dusty saloon with a white piano', 'the Silver Dollar saloon']) {
      expect(largeKindOf(name), name).toBeNull();
    }
    // A place's words: the bar has no car standing in it.
    expect([...largeKindsNamed('Saloon', 'a dusty old saloon with swinging doors').keys()]).toEqual([]);
    expect([...largeKindsNamed('Yard', 'a yard with a black saloon parked by the gate').keys()]).toEqual(['car']);
  });

  it("the cars of story 2's Tokyo are cars by their model alone, and what is only named after one is none", () => {
    for (const name of ['Nissan Cedric', 'The stolen Toyota Corolla', 'Toyota Crown', 'Corolla']) {
      expect(largeKindOf(name), name).toEqual({ kind: 'car', size: 0.8 });
      expect(drawnAsOf(name), name).toBe('car');
    }
    for (const name of ['Nissan Cedric key', 'Toy Corolla', 'Photo of the Nissan Cedric', 'Crown', 'Skyline']) {
      expect(largeKindOf(name), name).toBeNull();
    }
  });
});

/** Story 1's roof: the robber's `feeding-ladder` drawing has a ladder in his hands, a hand's size, beside the long ladder. */
const ROOF = 'cast/sets/set-flat-depot-roof.png';
const LADDER = 'cast/props/long-ladder.png';
const SACK = 'cast/props/sack-of-cash.png';
const MS = 4000;
const pose = (name: string) => `cast/characters/a-masked-man/${name}.png`;
const robber = (poses: [number, string][]): StageActor => ({ id: 'a1', poses: poses.map(([atMs, name]) => ({ atMs, sprite: pose(name) })), x: 0.7, y: 0.95, height: 0.5, enter: { atMs: 0, from: 'none' }, hops: [], talk: [], zIndex: 10 });
const thing = (sprite: string, o: Partial<StageProp> = {}): StageProp => ({ id: 'p1', sprite, height: 0.4, keys: [{ atMs: 0, x: 0.35, y: 0.9, rotation: 0 }], arc: 0, zIndex: 9, placement: 'rests', ...o });
const roof = (actors: StageActor[], props: StageProp[]) =>
  RenderStageParams.parse({ set: { background: ROOF, colour: '#ffffff' }, actors, props, pops: [], shapes: [], camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }] }, effects: [] });
const planned = (p: RenderStageParams): PlannedScene => ({ id: 'SH001', shotKey: 'SH001', startMs: 0, endMs: MS, template: 'stage', params: p, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [] });
const built = (p: RenderStageParams, o: { large?: boolean; has?: (path: string) => boolean } = {}) => {
  const b = buildScenes({ planned: [planned(p)], has: o.has ?? (() => true), anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: 60_000, motion: 'cartoon', spriteAspect: () => 0.5, ...(o.large === false ? {} : { large: { sprites: new Set([LADDER]), maxHeight: MAX_LARGE_PROP_HEIGHT } }) });
  const params = b.final[0]!.params as RenderStageParams;
  return { poses: params.actors[0]!.poses.map((x) => [x.atMs, /([^/]+)\.png$/.exec(x.sprite)![1]]), notes: b.reports[0]!.notes, valid: RenderStageParams.safeParse(params).success };
};

describe('a large thing standing in the shot is not drawn again in someone\'s hands (KI-843)', () => {
  it("a pose's drawing has the standing thing in hand only where its name says it holds it", () => {
    const large = (sprite: string) => sprite === LADDER;
    const holds = holdsStanding({ props: [thing(LADDER)] }, large);
    for (const name of ['feeding-ladder', 'carrying-the-ladder', 'running-with-ladders', 'holding-ladder-steady']) expect(holds(pose(name)), name).toBe(true);
    // At the top of it, climbing it, pointing at it, or holding something else: not in their hands.
    for (const name of ['ladder-top-hammer-shoulder', 'climbing-ladder', 'climbing-down', 'pointing-at-ladder', 'carrying-sack', 'base']) expect(holds(pose(name)), name).toBe(false);
    // Not standing: riding on a shape, a piece of the set, or not a large thing at all.
    expect(holdsStanding({ props: [thing(LADDER, { attachTo: 's1' })] }, large)(pose('feeding-ladder'))).toBe(false);
    expect(holdsStanding({ props: [thing(LADDER, { piece: true })] }, large)(pose('feeding-ladder'))).toBe(false);
    expect(holdsStanding({ props: [thing(SACK)] }, large)(pose('carrying-sack'))).toBe(false);
  });

  it('the person holds the drawing they had before it instead; with no large things, the shot is as staged', () => {
    const shot = roof([robber([[0, 'glass-gives-way'], [2000, 'feeding-ladder']])], [thing(LADDER)]);
    const b = built(shot);
    expect(b.poses).toEqual([[0, 'glass-gives-way']]);
    expect(b.valid).toBe(true);
    expect(b.notes).toEqual(
      expect.arrayContaining([
        '1 drawing(s) of someone with a large thing in their hands that the shot shows standing not shown (a-masked-man/feeding-ladder): the person holds another drawing of theirs in the shot (KI-843)',
      ]),
    );
    // The one after it where none comes before; one that does not hold it is kept.
    expect(built(roof([robber([[0, 'feeding-ladder'], [2000, 'climbing-down']])], [thing(LADDER)])).poses).toEqual([[0, 'climbing-down']]);
    expect(built(shot, { large: false }).poses).toEqual([
      [0, 'glass-gives-way'],
      [2000, 'feeding-ladder'],
    ]);
  });

  it('with no drawing of theirs in the shot to stand in, their own reference drawing does; with none, it is shown as drawn and said', () => {
    const shot = roof([robber([[0, 'feeding-ladder']])], [thing(LADDER)]);
    expect(built(shot).poses).toEqual([[0, 'base']]);
    const kept = built(shot, { has: (path) => !path.endsWith('/base.png') });
    expect(kept.poses).toEqual([[0, 'feeding-ladder']]);
    expect(kept.notes).toEqual(
      expect.arrayContaining([
        '1 drawing(s) of someone with a large thing in their hands that the shot shows standing shown as drawn, no other drawing of the person in the shot to stand in (a-masked-man/feeding-ladder): the thing is on screen twice (KI-843)',
      ]),
    );
  });
});

describe('KI-981: things that are no large kind have a size of their own too', () => {
  it.each([
    ['Display case', 1],
    ['A museum display case', 1],
    ['Marble statue of a general', 1.1],
    ['Filing cabinet', 0.75],
    ['Server racks', 1.1],
    ['The bank safe', 0.5],
    ['Vault', 0.9],
    ['Hospital bed', 0.45],
    ['Bank counter', 0.6],
    ['Bronze cannon', 0.55],
    ['A German tank', 1.3],
    ['Tent', 1],
    ['Oak tree', 1.6],
    ['Railway carriage', 1.6],
    ['Dog', 0.35],
    ['A sheep', 0.5],
    ['Cow', 0.85],
    ['The stolen horse', 1],
    ['Emus', 1],
    ['A circus elephant', 1.6],
    ['Brown bear', 1],
  ])('%s: %s of a standing person, on the floor', (name, size) => {
    expect(realSizeOf(name)).toMatchObject({ size, large: true });
    // Sizes only: it is no large kind, or a place's words that name one would have it painted there.
    expect(largeKindOf(name)).toBeNull();
  });

  it('a cat, a coffin, a barrel and a crate are carried: their size, and never on the floor behind the people', () => {
    const carried = [['Cat', 0.15], ['Coffin', 0.35], ['Beer barrel', 0.5], ['Wooden crates', 0.5]] as const;
    for (const [name, size] of carried) expect(sizeOnlyOf(name), name).toMatchObject({ size, large: false });
  });

  it('another thing of the same word, a small one, one held and many together have no size here', () => {
    const others = ['Water cannon', 'Step counter', 'Hot dog', 'Teddy bear', 'Rocking horse', 'Carved wooden horse'];
    const more = ['Family tree', 'Flower bed', 'Gun barrel', 'Pole vault', 'Fish tank', 'Bear trap', 'Safe key'];
    const small = ['A small safe', 'Toy tank', 'Model of a tent', 'A pile of crates', 'Horse box', 'Dog lead'];
    for (const name of [...others, ...more, ...small]) expect(sizeOnlyOf(name), name).toBeNull();
    expect(sizeOnlyOf('Safe', 'a steel safe held in both hands')).toBeNull();
    expect(sizeOnlyOf('Statue', 'a small gilt statue')).toBeNull();
    // Held up or together by something is not held by somebody; where the name does not say, the description does.
    expect(sizeOnlyOf('Tent', 'a canvas tent held up by ropes')).toMatchObject({ kind: 'tent' });
    expect(sizeOnlyOf('Old Bess', 'a grey horse with a white nose')).toMatchObject({ kind: 'horse' });
  });

  it.each([
    ['Marble statue', 'a white marble statue of a general with a sword in his hand', 1.1],
    ['Statue', 'a stone statue of a woman, a torch in one hand', 1.1],
    ['Statue', 'a bronze statue of Atlas, the globe held in both hands', 1.1],
    ['Horse', 'a brown horse, a bucket carried on its back', 1],
    ['Horse', 'a grey horse held by its reins', 1],
    ['Grizzly bear', 'a brown bear with a fish in its hands', 1],
  ])('%s, "%s", is as tall as it is: what it holds is not what somebody holds it by', (name, description, size) => {
    expect(sizeOnlyOf(name, description)).toMatchObject({ size, large: true });
    const p = swPlan(ad([{ key: 'thing', name, description, reuse: false, sizeVsPerson: size }]));
    expect(p.props.find((x) => x.key === 'thing')).toMatchObject({ sizeVsPerson: size, large: true });
    expect(p.notes.join()).not.toContain('is a thing people hold');
  });

  it('one that is said to be held or carried whole is, and a robot is no thing of the hand for its flag', () => {
    const whole = ['a steel safe held in both hands', 'a grey safe, carried by two men', 'a pocket-sized safe'];
    for (const description of whole) expect(sizeOnlyOf('Safe', description), description).toBeNull();
    expect(inTheHand('Statue', 'a hand-held gilt statue')).toBe('HELD');
    expect(inTheHand('Statue', 'a statue of a miner with a hand-held lamp')).toBeNull();
    expect(inTheHand('Robot', 'a tin robot with a flag in its hand')).toBeNull();
    expect(inTheHand('Suit of armour', 'a steel suit of armour, a sword in its hand')).toBeNull();
  });

  it('a name does not end at the "and" or the comma between two words that describe one thing', () => {
    expect(largeKindOf('Blue and white police van')).toMatchObject({ kind: 'van' });
    expect(largeKindOf('Search and rescue helicopter')).toMatchObject({ kind: 'helicopter' });
    expect(sizeOnlyOf('Big, grey safe')).toMatchObject({ kind: 'safe' });
    expect(sizeOnlyOf('Built in safe')).toMatchObject({ kind: 'safe' });
    // Where a new thing starts, it ends: neither the van nor the horse is what the words are about.
    for (const text of ['Old and grey by the van', 'A torch and a van', 'White on the horse']) {
      expect(realSizeOf(text), text).toBeNull();
    }
    expect(thingHead('Black and white photograph of a horse')).toEqual(['black', 'and', 'white', 'photograph']);
    expect(thingHead('A full bottle of milk').at(-1)).toBe('bottle');
    expect(thingHead('Full bottle of milk').at(-1)).toBe('bottle');
    expect(thingHead('Suitcase full of cash')).toEqual(['suitcase']);
  });

  it('what code adds has a likely size by its noun, and none where nothing is known of it', () => {
    const sizes = [['Crowbar', 0.45], ['Stolen painting', 0.45], ['Lantern', 0.25], ['Fuel tank', 0.6]] as const;
    for (const [name, size] of sizes) expect(likelySizeOf(name), name).toBe(size);
    expect(likelySizeOf('A pile of crates')).toBe(0.5);
    for (const name of ['Toy rifle', 'Miniature fuel tank', 'Picture of a rifle', 'Cup', 'GPS unit']) {
      expect(likelySizeOf(name), name).toBeNull();
    }
  });

  it('what people hold is known by its noun, and by words that say it', () => {
    const small = ['Paper cup', 'Gold rings', 'A police torch', 'Watches'];
    const held = ['Umbrella', 'Sledgehammer', 'Rolled carpet', 'Rope ladder'];
    for (const name of small) expect(inTheHand(name), name).toBe('SMALL');
    for (const name of held) expect(inTheHand(name), name).toBe('HELD');
    expect(inTheHand('Trophy', 'a silver trophy held in both hands')).toBe('HELD');
    for (const name of ['Rocket', 'Robot', 'A tall pile of coins']) expect(inTheHand(name), name).toBeNull();
  });

  it('what a thief or the police carry is held whatever size the plan gives it, and never stands on the floor', () => {
    const carried = ['Stolen canvas', 'Rolled canvas', 'Lost masterpiece', 'Old tapestry', 'Riot shield'];
    for (const name of [...carried, 'Battering ram', 'Black holdall', 'Folded stretcher', 'Surfboard']) {
      const p = swPlan(ad([{ key: 'thing', name, description: name.toLowerCase(), reuse: false, sizeVsPerson: 0.8 }]));
      const made = p.props.find((x) => x.key === 'thing')!;
      expect(made, name).toMatchObject({ sizeVsPerson: 0.6 });
      expect(made, name).not.toHaveProperty('large');
    }
    expect(inTheHand('Giant cheque')).toBe('HELD');
    expect(likelySizeOf('Cheque')).toBe(0.15);
    expect(likelySizeOf('Metal barrier')).toBe(0.5);
  });

  const props = [
    { key: 'horse', name: 'Horse', description: 'a brown horse', reuse: false, sizeVsPerson: 0.4 },
    { key: 'crate', name: 'Crate', description: 'a wooden crate', reuse: false, sizeVsPerson: 0.3 },
    { key: 'safe', name: 'Safe', description: 'a grey steel safe', reuse: false, sizeVsPerson: 0.5 },
    { key: 'cup', name: 'Cup', description: 'a white cup', reuse: false, sizeVsPerson: 1.2 },
    { key: 'trophy', name: 'Trophy', description: 'a trophy held in both hands', reuse: false, sizeVsPerson: 1.2 },
    { key: 'robot', name: 'Robot', description: 'a tin robot', reuse: false, sizeVsPerson: 1.2 },
    { key: 'rocket', name: 'Rocket', description: 'a white rocket', reuse: false, sizeVsPerson: 4 },
    { key: 'chest', name: 'Chest', description: 'an oak chest', reuse: false, sizeVsPerson: 0.65 },
  ];

  it("the plan's sizes: the list's, a large one only where nobody holds it, and a note for each change", () => {
    const p = swPlan(ad(props));
    const of = (key: string) => p.props.find((x) => x.key === key)!;
    const seen = props.map(({ key }) => [key, of(key).sizeVsPerson, !!of(key).large]);
    expect(seen).toEqual([
      ['horse', 1, true],
      ['crate', 0.5, false],
      ['safe', 0.5, true],
      ['cup', DEFAULT_PROP_SIZE, false],
      ['trophy', 0.6, false],
      ['robot', 1.2, true],
      ['rocket', 1.6, true],
      ['chest', 0.6, false],
    ]);
    expect(p.notes.filter((n) => n.includes("of a person's height"))).toEqual([
      'prop "horse" is a horse: 1 of a person\'s height (not 0.4), on the floor behind the people',
      'prop "crate" is a crate: 0.5 of a person\'s height (not 0.3)',
      'prop "cup" is a thing people hold: 0.2 of a person\'s height (not 1.2)',
      'prop "trophy" is a thing people hold: 0.6 of a person\'s height (not 1.2)',
      'prop "robot": 1.2 of a person\'s height, as the plan says, on the floor behind the people',
      'prop "rocket": 1.6 of a person\'s height, as the plan says (not 4), on the floor behind the people',
      'prop "chest": 0.6 of a person\'s height (not 0.65)',
    ]);
    // Drawn as tall as a person, where the hand-held cap made it about half of one.
    expect(plannedPropHeight('horse', p)).toBeCloseTo(PERSON_HEIGHT, 3);
    expect(plannedPropHeight('cup', p)).toBeLessThan(0.15);
  });

  it('a channel that draws its things in the hand keeps every size as it was', () => {
    const { shots, subjects } = HISTORY_ECONOMICS_FIXTURE;
    const guide = historyEconomicsGuide('2026-12-01T00:00:00.000Z');
    const h = checkCastPlan(ad(props), { shots, subjects, cast: empty, visual: visualPolicy(guide.profile) });
    const mine = props.map(({ key }) => h.props.find((x) => x.key === key)!);
    expect(mine.map((x) => x.sizeVsPerson)).toEqual([0.4, 0.3, 0.5, 0.6, 0.6, 0.6, 0.6, 0.6]);
    expect(h.props.some((x) => 'large' in x)).toBe(false);
  });
});
