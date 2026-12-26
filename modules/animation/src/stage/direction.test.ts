import { sayWhatGuide } from '@docengine/channel';
import {
  ChannelStyleGuideContent,
  NewChannelGuideContent,
  RenderStageParams,
  historyEconomicsGuide,
  storyIsModern,
  type ShotSpec,
} from '@docengine/core';
import { subject } from '@docengine/storyboard/testing';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { mockPainting } from '@docengine/providers';
import { storyAnchors } from '../cast/anchors.ts';
import { visualPolicy } from '../visual-policy.ts';
import {
  BIG_THINGS_RULE,
  FRAMED_PICTURE,
  PAINTING_REVIEW_RULE,
  PAINTING_RULE,
  PLACE_PART_RULE,
  SAME_PERSON_REVIEW_RULE,
  SAME_PERSON_RULE,
  abstractPlace,
  castReviewPrompt,
  notAThing,
  periodAs,
  planTold,
  plannedThing,
  samePersonDrawn,
  storyLook,
  thingNamed,
  thingsNamed,
  type ReviewProp,
} from './direction.ts';
import { ART_DIRECTION_MAX_TOKENS, ART_DIRECTION_MAX_TOKENS_CAP, ArtDirectionOutput, artDirectionMaxTokens, artDirectionPrompt, artDirectionSystemPrompt, checkCastPlan, contactSheet, derivedCastPlan, leftOutNote, periodOf, reviewTiles, REVIEW_TILES } from './direction.ts';
import { DEFAULT_LOOK_THRESHOLD, batches, lookImages, lookSystemPrompt, sampleTimes, scoreOf } from './look.ts';
import { placesOf, vehiclesThatFit } from './places.ts';
import { spritePath, type CastIndex, type ShotInput, type StageWord } from './types.ts';

const guide = historyEconomicsGuide('2026-12-01T00:00:00.000Z');
const sayWhat = ChannelStyleGuideContent.parse(NewChannelGuideContent.parse(sayWhatGuide()));

function spec(o: Partial<ShotSpec> = {}): ShotSpec {
  return {
    purpose: 'p',
    description: 'Florists argue in a tavern back room (test).',
    composition: 'c',
    shotType: 'WIDE',
    camera: { angle: 'eye level', lens: null },
    movement: { motion: null, intensity: 'LOW', note: '' },
    environment: { subjectKey: null, description: 'A tavern back room' },
    objects: [],
    lighting: 'candlelight',
    mood: 'm',
    transitionIn: 'CUT',
    transitionOut: 'CUT',
    continuity: { subjectKeys: [], notes: [] },
    mustShow: [],
    mustAvoid: [],
    specifics: [],
    overlays: [],
    uncertaintyDevice: 'NONE',
    dataSpec: null,
    depiction: 'RECONSTRUCTED',
    styleOverrides: {},
    notes: [],
    ...o,
  };
}
const detail = { role: 'PRIMARY' as const, action: 'argues', interactions: [], likeness: 'PERIOD_GENERIC' as const, speaks: null };
const shot = (o: Partial<ShotInput> = {}): ShotInput => ({ key: 'SH001', sectionKey: 'SC01', startMs: 0, endMs: 4000, treatment: 'CINEMATIC_RECONSTRUCTION', infoClass: 'RECONSTRUCTION', spec: spec(), subjects: [], beatFunctions: [], beatTitle: null, sourcedImage: null, ...o });

const THIJS = subject('CS01', { name: 'Thijs', kind: 'CHARACTER', castKind: 'FICTIONAL_COMPOSITE', basis: 'FICTION', era: 'Haarlem, 1637', clothing: 'a green doublet and a felt hat' });
const FLORISTS = subject('CS02', { name: 'The florists of the tavern colleges', kind: 'CHARACTER', castKind: 'REAL_GROUP', basis: 'DOCUMENTED', era: 'Haarlem, 1637', clothing: null });
const empty: CastIndex = { characters: [], props: [], sets: [] };

const answer = (o: Partial<ArtDirectionOutput> = {}): ArtDirectionOutput => ({
  period: 'Haarlem, 1637',
  characters: [
    { key: 'thijs', name: 'Thijs', subjectKey: 'CS01', alsoPlays: [], basis: 'FICTION', reuse: false, description: 'a lanky young man', costume: 'a green doublet, white falling collar, brown breeches, a felt hat', features: 'a red nose', role: 'a florist', genericFigure: null },
    { key: 'florists', name: 'The florists', subjectKey: 'CS02', alsoPlays: [], basis: 'GENERIC', reuse: false, description: 'merchants', costume: 'black coats, white ruffs, black hats', features: 'clay pipes', role: 'traders', genericFigure: null },
    { key: 'ghost', name: 'Ghost', subjectKey: null, alsoPlays: [], basis: 'FICTION', reuse: true, description: 'a man', costume: 'a coat', features: 'a hat', role: 'x', genericFigure: null },
  ],
  props: [{ key: 'price-sign', name: 'Sign', description: 'a sign with prices written on it', reuse: false, sizeVsPerson: 0.12 }, { key: 'clay-pipe', name: 'Pipe', description: 'a long white clay pipe', reuse: false, sizeVsPerson: 0.12 }],
  sets: [{ key: 'back-room', name: 'Back room', description: 'a tavern back room with a long table', reuse: false, shots: ['SH001', 'SH999'] }],
  unseen: [],
  notes: [],
  ...o,
});

describe('the art director', () => {
  it('reads the continuity specs, the shots and the library, with the anchors', () => {
    const p = artDirectionPrompt({ title: 'Tulip Mania', period: 'Haarlem, 1637', shots: [shot({ subjects: [{ subjectKey: 'CS01', detail }] })], words: [], subjects: [THIJS, FLORISTS], cast: empty });
    expect(p).toContain('CS02 The florists of the tavern colleges (character, real GROUP');
    expect(p).toContain('clothing: a green doublet');
    expect(p).toContain('SH001: Florists argue');
    expect(artDirectionSystemPrompt(guide, { character: true, set: true })).toMatch(/ONE PERSON PER CHARACTER[\s\S]*PERIOD COSTUME[\s\S]*CHARACTER STYLE ANCHOR|CHARACTER STYLE ANCHOR[\s\S]*ONE PERSON PER CHARACTER/);
    expect(periodOf([THIJS, FLORISTS], 'x')).toBe('Haarlem, 1637');
  });

  it('KI-981: a new story is told three rules more, and any other prompt is as it was', () => {
    const anchored = { character: true, set: true };
    const rules = [PAINTING_RULE, BIG_THINGS_RULE, PLACE_PART_RULE];
    const told = artDirectionSystemPrompt(sayWhat, anchored, true);
    const before = artDirectionSystemPrompt(sayWhat, anchored);
    for (const rule of rules) expect(told).toContain(rule);
    for (const rule of rules) expect(before).not.toContain(rule);
    // A painting and a record are no longer among what is never drawn; everything else that was still is.
    expect(before).toContain('Never a scan, page, painting, portrait, record, view, reflection, light, window glow');
    expect(told).toContain('Never a scan, page, view, reflection, light, window glow or anything abstract');
    // Nothing but these is new: without them it is the prompt of story 1, word for word.
    const back = [
      [` ${PAINTING_RULE}`, ''],
      ['Never a scan, page, view, ', 'Never a scan, page, painting, portrait, record, view, '],
      [`\n${BIG_THINGS_RULE}`, ''],
      [` ${PLACE_PART_RULE}`, ''],
    ] as const;
    expect(back.reduce((s, [a, b]) => s.replace(a, b), told)).toBe(before);
    // A channel with no staging rules is told none of them.
    expect(artDirectionSystemPrompt(guide, anchored, true)).toBe(artDirectionSystemPrompt(guide, anchored));
    // KI-983: a table is had once, in the place, as a prop or in the drawing of who sits at it.
    for (const said of ['is laid on top of that one', 'never both', 'in their pose: cast no table for them']) {
      expect(BIG_THINGS_RULE).toContain(said);
    }
  });

  it("KI-981: a new story's shots say what they must show, and who is one person at two ages", () => {
    const must = (detail: string) => ({ detail, claimKeys: [], origin: 'STORYBOARD' as const });
    const [boy, man, florists] = [
      subject('CS11', { name: 'Tom as a boy', kind: 'CHARACTER', castId: 'R1', castKind: 'REAL_ROLE' }),
      subject('CS12', { name: 'Tom at sixty', kind: 'CHARACTER', castId: 'R1', castKind: 'REAL_ROLE' }),
      // Several subjects of one group share its cast id and are several people.
      [FLORISTS, { ...FLORISTS, key: 'CS03' }].map((s) => ({ ...s, spec: { ...s.spec, castId: 'G1' } })),
    ];
    const mustShow = [must('A crowbar on the step'), must('The open safe')];
    const shots = [shot({ spec: spec({ mustShow }) }), shot({ key: 'SH002' })];
    const subjects = [boy!, man!, ...florists!];
    const brief = { title: 't', period: 'p', shots, words: [], subjects, cast: empty, people: true };
    const lines = artDirectionPrompt({ ...brief, newStory: true }).split('\n');
    expect(lines.filter((l) => l.includes('must show'))).toEqual([
      expect.stringMatching(/^- SH001: .* \| must show: A crowbar on the step; The open safe/),
    ]);
    expect(lines.filter((l) => l.includes(SAME_PERSON_RULE))).toEqual([`- CS11 and CS12 are ${SAME_PERSON_RULE}`]);
    // Story 1, and a channel with no people in every shot: the brief as it was.
    const was = artDirectionPrompt(brief);
    expect(was).not.toMatch(/must show|SAME PERSON/);
    const still = { ...brief, people: false };
    expect(artDirectionPrompt({ ...still, newStory: true })).toBe(artDirectionPrompt(still));

    // The review of their drawings is told the same, where both are on its sheet, one of them in a pose only.
    const played = [
      { key: 'tom-boy', subjectKey: 'CS11' },
      { key: 'tom', subjectKey: 'CS12' },
      { key: 'florist-1', subjectKey: 'CS03' },
      { key: 'passer-by', subjectKey: null },
    ];
    const onePerson = samePersonDrawn(played, subjects);
    expect(onePerson).toEqual([['tom-boy', 'tom']]);
    const item = (kind: 'character' | 'pose', key: string) => ({ kind, key, bytes: new Uint8Array() });
    const items = [item('character', 'florist-1'), item('character', 'tom'), item('pose', 'tom-boy/running')];
    const asked = { period: 'p', items, anchored: true };
    expect(castReviewPrompt({ ...asked, onePerson }).split('\n').at(-1)).toBe(
      `tom-boy and tom are ${SAME_PERSON_REVIEW_RULE}`,
    );
    const alone = { ...asked, items: items.slice(0, 2) };
    expect(castReviewPrompt({ ...alone, onePerson })).toBe(castReviewPrompt(alone));
  });

  it('KI-981: a portrait drawn as a framed landscape is no fault, for the cast review and for the look judge', () => {
    const portrait = { key: 'portrait', name: 'Portrait of the Duke', description: FRAMED_PICTURE, drawnAs: null };
    const crowbar = { key: 'crowbar', name: 'Crowbar', description: 'a black iron crowbar', drawnAs: null };
    const review = (props: ReviewProp[]) => castReviewPrompt({ period: 'p', items: [], anchored: true, props });
    expect(review([crowbar, portrait]).split('\n').at(-1)).toBe(PAINTING_REVIEW_RULE);
    expect(review([crowbar])).not.toContain(PAINTING_REVIEW_RULE);
    expect(lookSystemPrompt(sayWhat, true, true)).toMatch(/drawn as a framed landscape .* never a fault/);
    expect(lookSystemPrompt(sayWhat, true)).not.toContain('framed landscape');
  });

  it('KI-929: takes the period from the most named era that says when, and from the most named one where none does', () => {
    const of = (...eras: (string | null)[]) => periodOf(eras.map((era) => ({ ...THIJS, spec: { ...THIJS.spec, era } })), 'the fallback');
    expect(of('Sweden', 'Sweden', 'Sweden', '1998, Stockholm', 'the nineties', '1998, Stockholm')).toBe('1998, Stockholm');
    expect(of('Sweden', 'Sweden', 'late twentieth century')).toBe('late twentieth century');
    expect(of('Sweden', 'Sweden', 'contemporary Stockholm')).toBe('contemporary Stockholm');
    // As before: the most named era, whether it says when or not, and the fallback when no subject has one.
    expect(of('Haarlem, 1637', 'Haarlem, 1637', 'Amsterdam, 1636')).toBe('Haarlem, 1637');
    expect(of('Sweden', 'Sweden', 'Stockholm')).toBe('Sweden');
    expect(of(null, null)).toBe('the fallback');
  });

  it('NS-2: says the look a render will pick before it is paid for, and where the pick rests on weak ground', () => {
    const of = (...eras: [string | null, number][]) => eras.flatMap(([era, n]) => Array.from({ length: n }, () => ({ ...THIJS, spec: { ...THIJS.spec, era } })));
    // A channel with a modern figure and place approved, and one with its usual anchors only.
    const anchor = '00000000-0000-7000-8000-000000000001';
    const twoLooks: typeof guide = { ...guide, visualStyle: { ...guide.visualStyle, modernAnchors: { character: anchor, set: anchor } } };
    const look = (subjects: ReturnType<typeof of>, topic = 'the topic', g = twoLooks) => storyLook(subjects, topic, g, 2026);

    // Plainly said, either way: nothing to warn of.
    expect(look(of(['2009, Stockholm', 6], ['Sweden', 3]))).toEqual({ period: '2009, Stockholm', modern: true, unsure: null });
    expect(look(of(['Haarlem, 1637', 5], ['Dutch Republic', 2]))).toEqual({ period: 'Haarlem, 1637', modern: false, unsure: null });
    expect(look(of(['Dutch Golden Age', 4]))).toEqual({ period: 'Dutch Golden Age', modern: false, unsure: null });
    expect(look(of(['modern-day Tokyo', 4]))).toEqual({ period: 'modern-day Tokyo', modern: true, unsure: null });
    // One subject of today beside a period story (a museum, a historian) is not a mix worth a warning.
    expect(look(of(['Haarlem, 1637', 8], ['present day museum', 1])).unsure).toBeNull();

    // A place and no time: taken for the past, and said so.
    expect(look(of(['Tokyo', 5]))).toEqual({ period: 'Tokyo', modern: false, unsure: 'Its time and place name no year, so it is taken for a story of the past.' });
    // No era on any subject: the topic is read (its latest year wins), and said so.
    expect(look(of([null, 4]), 'A 1630s Dutch tulip contract that a court in 2008 finally ruled on')).toEqual({
      period: 'A 1630s Dutch tulip contract that a court in 2008 finally ruled on', modern: true, unsure: 'None of its people and places says when the story is set, so its time is read from its topic.',
    });
    // Partly of today, partly of the past: the count is given.
    expect(look(of(['1637, Haarlem', 4], ['2008, New York', 3]))).toEqual({ period: '1637, Haarlem', modern: false, unsure: 'Its people and places are partly of today and partly of the past: 3 of 7 name a recent time.' });
    expect(look(of(['2008, New York', 4], ['1637, Haarlem', 2])).unsure).toBe('Its people and places are partly of today and partly of the past: 4 of 6 name a recent time.');

    // A channel with one look has nothing to pick: only a story of today is remarked on.
    expect(look(of(['Tokyo', 5]), 'the topic', guide)).toEqual({ period: 'Tokyo', modern: false, unsure: null });
    expect(look(of(['Haarlem, 1637', 5]), 'the topic', guide)).toEqual({ period: 'Haarlem, 1637', modern: false, unsure: null });
    expect(look(of(['2009, Stockholm', 5]), 'the topic', guide)).toEqual({
      period: '2009, Stockholm', modern: false, unsure: "This is a story of today, and the channel has no modern figure and place yet: it is drawn with the channel's usual ones.",
    });
  });

  it("NS-2: the owner's own choice of look stands over what the story says, and a place alone is told it is of today", () => {
    const of = (era: string, n = 4) => Array.from({ length: n }, () => ({ ...THIJS, spec: { ...THIJS.spec, era } }));
    const anchor = '00000000-0000-7000-8000-000000000001';
    const twoLooks: typeof guide = { ...guide, visualStyle: { ...guide.visualStyle, modernAnchors: { character: anchor, set: anchor } } };
    expect(storyLook(of('Tokyo'), 't', twoLooks, 2026, 'MODERN')).toEqual({ period: 'Tokyo, present day', modern: true, unsure: null });
    expect(storyLook(of('Tokyo'), 't', twoLooks, 2026, 'PERIOD')).toEqual({ period: 'Tokyo', modern: false, unsure: null });
    expect(storyLook(of('2009, Stockholm'), 't', twoLooks, 2026, 'PERIOD')).toEqual({ period: '2009, Stockholm', modern: false, unsure: null });
    // The render picks the same: the anchors of the choice.
    expect(storyAnchors(twoLooks, 'Haarlem, 1637', 'MODERN')).toEqual({ anchors: { character: anchor, set: anchor }, modern: true });
    expect(storyAnchors(twoLooks, '2009, Stockholm', 'PERIOD')).toEqual({ anchors: guide.visualStyle.anchors, modern: false });
    // On a channel with one look a choice changes nothing, and it still says so.
    expect(storyLook(of('2009, Stockholm'), 't', guide, 2026, 'MODERN')).toMatchObject({ modern: false, unsure: expect.stringContaining('no modern figure and place yet') });
    expect(storyAnchors(guide, '2009, Stockholm', 'MODERN').modern).toBe(false);
    // Only a label that says no time at all is given one.
    expect(periodAs('Tokyo', 'MODERN')).toBe('Tokyo, present day');
    for (const said of ['1970s Japan', 'Dutch Golden Age', 'modern-day Tokyo', 'present day']) expect(periodAs(said, 'MODERN')).toBe(said);
    for (const c of ['PERIOD', null, undefined] as const) expect(periodAs('Tokyo', c)).toBe('Tokyo');
    expect(periodAs('x'.repeat(200), 'MODERN').length).toBeLessThanOrEqual(200);
  });

  it('KI-929: an era that says when is never outranked, whether or not its year can be read', () => {
    const of = (...eras: [string, number][]) => periodOf(eras.flatMap(([era, n]) => Array.from({ length: n }, () => ({ ...THIJS, spec: { ...THIJS.spec, era } }))), 'the fallback');
    // One subject of the present day (a museum, a historian) leaves a period story the period piece it is.
    for (const [period, other] of [
      ['Ancient Rome, 44 BC', 'present day, Rome'],
      ['9th century, Wessex', 'today, the British Museum'],
      ['800s, Scandinavia', 'contemporary Oslo'],
      ['79 AD, Pompeii', '2019, Naples'],
      ['Dutch Golden Age', 'present day'],
      ['Victorian London', '2024, a London archive'],
      ['the Roman Empire', '2019, a museum in Rome'],
      ['third century BCE, Alexandria', 'the nineties, Cairo'],
    ] as const) {
      expect(of([period, 8], [other, 2])).toBe(period);
      expect(storyIsModern(of([period, 8], [other, 2]), 50, 2026)).toBe(false);
    }
    // A year the parser reads is the same: the most named era stands.
    expect(of(['1630s, Dutch Republic', 6], ['2008, New York', 2], ['present day', 1])).toBe('1630s, Dutch Republic');
    expect(of(['2009, Stockholm', 6], ['Sweden', 3], ['present day courtroom', 1])).toBe('2009, Stockholm');
  });

  it('KI-929: where the most named era names only a place, the eras that say when are weighed, modern against period', () => {
    const of = (...eras: [string, number][]) => periodOf(eras.flatMap(([era, n]) => Array.from({ length: n }, () => ({ ...THIJS, spec: { ...THIJS.spec, era } }))), 'the fallback');
    expect(of(['Sweden', 5], ['2009, Stockholm', 3], ['present day courtroom', 1])).toBe('2009, Stockholm');
    expect(of(['Stockholm, Sweden', 5], ['present day courtroom', 2])).toBe('present day courtroom');
    expect(of(['Dutch Republic', 6], ['1630s, Haarlem', 3], ['present day museum', 1])).toBe('1630s, Haarlem');
    expect(of(['Sweden', 6], ['1950s, Stockholm', 2], ['present day', 1])).toBe('1950s, Stockholm');
    // Not the first era that happens to be readable: the look most of the dated subjects have.
    expect(of(['Amsterdam', 5], ['2008, New York', 2], ['1637, Haarlem', 2], ['1636, Amsterdam', 1])).toBe('1637, Haarlem');
    expect(of(['Amsterdam', 5], ['1637, Haarlem', 2], ['2008, New York', 2])).toBe('1637, Haarlem');
    expect(of(['Sweden', 9], ['Stockholm, 23 September', 4], ['2009, Stockholm', 1])).toBe('2009, Stockholm');
  });

  it('checks the plan: groups split, reuse only of approved items, text refused, every shot a set', () => {
    const plan = checkCastPlan(answer(), { shots: [shot({ subjects: [{ subjectKey: 'CS01', detail }, { subjectKey: 'CS02', detail }] })], subjects: [THIJS, FLORISTS], cast: empty });
    expect(plan.characters.map((c) => c.key)).toEqual(['thijs', 'florists-1', 'florists-2', 'florists-3', 'ghost']);
    expect(plan.characters.find((c) => c.key === 'ghost')!.reuse).toBe(false);
    for (const c of plan.characters) expect(c.costume.length).toBeGreaterThan(3);
    expect(plan.props.map((p) => p.key)).toEqual(['clay-pipe']);
    expect(plan.sets).toEqual([{ key: 'back-room', name: 'Back room', description: 'a tavern back room with a long table', reuse: false, shots: ['SH001'] }]);
    expect(plan.notes.join('\n')).toMatch(/group/);
  });

  it('derives a plan from the continuity specs when there is no call: one person each, a costume always', () => {
    const plan = derivedCastPlan({ shots: [shot({ subjects: [{ subjectKey: 'CS02', detail }] })], subjects: [THIJS, FLORISTS], cast: empty, period: 'Haarlem, 1637' });
    expect(plan.source).toBe('derived');
    expect(plan.characters).toHaveLength(3);
    for (const c of plan.characters) {
      expect(c.costume).toMatch(/Haarlem, 1637|period/);
      expect(c.group).not.toBeNull();
    }
    expect(plan.sets).toHaveLength(1);
  });

  describe('KI-978: with staging rules only the writing goes out of an item, never the item', () => {
    const LOBBY = {
      key: 'bank-lobby',
      name: 'Bank lobby',
      description: 'A cream bank lobby with a long counter and a blank notice board, no signs, no words.',
      reuse: false,
      shots: ['SH001', 'SH002', 'SH003', 'SH004', 'SH005'],
    };
    const prop = (key: string, name: string, description: string, reuse = false) => ({
      key,
      name,
      description,
      reuse,
      sizeVsPerson: 0.2,
    });
    const shots = LOBBY.shots.map((key) =>
      shot({ key, spec: spec({ environment: { subjectKey: null, description: 'A bank lobby with a glass door' } }) }),
    );
    const plan = (o: Partial<ArtDirectionOutput>, cast = empty, staged = true) =>
      checkCastPlan(answer({ characters: [], props: [], sets: [], ...o }), { shots, subjects: [], cast, staged });

    it('one lobby serves all its shots, in its own words without the ones that deny writing', () => {
      const p = plan({ sets: [LOBBY] });
      expect(p.sets).toEqual([
        { ...LOBBY, description: 'A cream bank lobby with a long counter and a blank notice board.' },
      ]);
      expect(p.notes).toContain(
        'set "bank-lobby": "no signs, no words" taken out of its words: nothing written is drawn',
      );
      // Everywhere else the place was refused and is still: its shots take the place made from their own words.
      expect(plan({ sets: [LOBBY] }, empty, false).sets.map((x) => x.key)).toEqual(['set-a-bank-lobby-with-a-glass']);
    });

    it('a thing with nothing left is drawn blank, a place with nothing left as its first shot has it', () => {
      const p = plan({
        props: [
          prop('letter', 'Letter', 'a folded blank letter in an envelope'),
          prop('poster', 'WANTED poster', 'large red letters across the front'),
          prop('helicopter', 'Police helicopter', 'a white helicopter with skids, no lettering or numbers'),
        ],
        sets: [{ ...LOBBY, description: 'no signs, no text' }],
      });
      expect(p.props.map((x) => x.description)).toEqual([
        'a folded blank letter in an envelope',
        'a plain blank poster',
        'a white helicopter with skids',
      ]);
      expect(p.sets).toEqual([{ ...LOBBY, description: 'A bank lobby with a glass door' }]);
      expect(p.notes.filter((n) => n.includes('taken out of its words'))).toHaveLength(3);
      expect(planTold(p.notes)).toEqual(['writing taken out of the words of 3 drawing(s)']);
    });

    it('a denial goes with its whole list of places, and dictated words go alone, in clothes, things and sets', () => {
      const p = plan({
        characters: [
          ['guard', 'a navy police uniform, no badges on the chest or sleeves, black boots'],
          ['inmate', 'an orange jumpsuit, no lettering on the back or legs, white trainers'],
          ['officer', 'a yellow vest marked POLICE over a dark blue uniform, black boots'],
          ['player', 'a football shirt number 9, white shorts'],
        ].map(([key, costume]) => ({
          key: key!,
          name: `The ${key}`,
          subjectKey: null,
          alsoPlays: [],
          basis: 'GENERIC' as const,
          reuse: false,
          description: 'a man',
          costume: costume!,
          features: 'a hat',
          role: 'x',
          genericFigure: null,
        })),
        props: [
          prop('helicopter', 'Helicopter', 'a helicopter with skids, no lettering or numbers on the tail or belly'),
          prop('tram', 'Tram', 'a blue tram number 7'),
        ],
        sets: [{ ...LOBBY, description: 'Rows of desks and old computers, no text on the screens, papers or signs.' }],
      });
      expect(p.characters.map((c) => c.costume)).toEqual([
        'a navy police uniform, black boots',
        'an orange jumpsuit, white trainers',
        'a yellow vest over a dark blue uniform, black boots',
        'a football shirt, white shorts',
      ]);
      expect(p.props.map((x) => x.description)).toEqual(['a helicopter with skids', 'a blue tram']);
      expect(p.sets.map((x) => x.description)).toEqual(['Rows of desks and old computers.']);
      // The note names all of what went, and nothing that stayed.
      expect(p.notes.filter((n) => n.includes('taken out of its words')).join('\n')).toContain('"marked POLICE" taken');
    });

    it('a reused item is as it was drawn, whatever its words deny', () => {
      const words = 'an open blank book, no writing';
      const p = plan(
        { props: [prop('book', 'Book', words, true)], sets: [{ ...LOBBY, reuse: true }] },
        {
          characters: [],
          props: [{ key: 'book', name: 'Book', description: words }],
          sets: [{ key: 'bank-lobby', name: 'Bank lobby', description: LOBBY.description }],
        },
      );
      expect(p.props).toEqual([prop('book', 'Book', words, true)]);
      expect(p.sets).toEqual([{ ...LOBBY, reuse: true }]);
      expect(p.notes).toEqual([]);
    });

    it('a place is judged by its own noun, and one that is none is said', () => {
      for (const name of [
        'Print works',
        'Record office',
        'Museum archive',
        'Bank print room',
        'Portrait gallery',
        'A bank lobby. A painting hangs there',
      ])
        expect({ name, none: abstractPlace(name) }).toEqual({ name, none: false });
      for (const name of [
        'A page of the court file',
        'Close-up of the engraving',
        'Old painting of a harbour',
        'Archive scan',
        'The court record',
      ])
        expect({ name, none: abstractPlace(name) }).toEqual({ name, none: true });
      const p = plan({
        sets: [
          { ...LOBBY, key: 'record-office', name: 'Record office', description: 'an office with shelves' },
          { ...LOBBY, key: 'page', name: 'A page of the court file', description: 'a page', shots: [] },
        ],
      });
      expect(p.sets.map((x) => x.key)).toEqual(['record-office']);
      expect(p.notes).toEqual([
        'set "page" refused: "A page of the court file" is not a place; its shots are staged where the story is',
      ]);
      expect(planTold(p.notes)).toEqual(['1 item(s) of the plan refused (the report says why)']);
    });

    it('one person each for people whose description has a group word, and every word but the writing kept', () => {
      const person = (key: string, name: string, o: Partial<ArtDirectionOutput['characters'][number]> = {}) => ({
        key,
        name,
        subjectKey: null,
        alsoPlays: [],
        basis: 'GENERIC' as const,
        reuse: false,
        description: 'a man',
        costume: `a coat for ${key}`,
        features: 'a hat',
        role: 'x',
        genericFigure: null,
        ...o,
      });
      const p = plan({
        characters: [
          person('student', 'The student', { description: 'a lanky college student in his early twenties' }),
          person('benton', 'Harold Benton', {
            basis: 'REAL_LABELLED',
            description: 'a stocky family man',
            genericFigure: 'a generic stocky family man',
          }),
          person('boss', 'The boss of the gang', {
            costume: 'a plain navy police uniform without badges, black shoes',
          }),
          person('crew', 'Helicopter crew member', {
            costume: 'an orange prison jumpsuit with a number on the chest, white trainers',
          }),
          person('officer', 'Police officer 1', {
            costume: 'Navy jumper, navy trousers, navy peaked cap with a plain round badge',
          }),
          person('clerk', 'Clerk', { costume: 'no text, no logo' }),
          person('reporter', 'Reporter', { description: 'a thin man, a pen in one hand and writing on a notepad' }),
        ],
      });
      const keys = ['student', 'benton', 'boss', 'crew', 'officer', 'clerk', 'reporter'];
      expect(p.characters.map((c) => c.key)).toEqual(keys);
      expect(p.characters[6]!.description).toBe('a thin man, a pen in one hand and writing on a notepad');
      expect(p.characters.map((c) => c.costume).slice(2, 6)).toEqual([
        'a plain navy police uniform, black shoes',
        'an orange prison jumpsuit, white trainers',
        'Navy jumper, navy trousers, navy peaked cap with a plain round badge',
        'plain everyday clothes of the period, a hat or cap, sturdy shoes',
      ]);
      expect(p.characters[0]!.description).toBe('a lanky college student in his early twenties');
      expect(p.notes.some((n) => n.includes('refused') || n.includes('is a group'))).toBe(false);
    });
  });

  it('composes one labelled contact sheet', async () => {
    const sprite = await mockPainting('a figure, plain pure white background', 1, 128, 128);
    const set = await mockPainting('a set', 1, 192, 108);
    const sheet = await contactSheet([{ kind: 'character', key: 'thijs', bytes: sprite }, { kind: 'set', key: 'back-room', bytes: set }, { kind: 'prop', key: 'clay-pipe', bytes: sprite }]);
    const m = await sharp(sheet).metadata();
    expect([m.width, m.height]).toEqual([2 * 256, 2 * (256 + 34)]);
  });
});

describe('the look judge (pure parts)', () => {
  it('samples two frames per scene, batches scenes, scores by the lowest criterion', () => {
    expect(sampleTimes({ startMs: 3000, endMs: 6000 })).toEqual([4000, 5000]);
    expect(batches([1, 2, 3, 4, 5]).map((b) => b.length)).toEqual([4, 1]);
    const scene = { id: 'SH001', shotKey: 'SH001', startMs: 0, endMs: 1, brief: 'b' };
    const s = scoreOf(scene, { id: 'SH001', styleMatch: 8, legibility: 4, composition: 7, onBrief: 9, physics: 8, issues: ['dark on dark'] }, DEFAULT_LOOK_THRESHOLD)!;
    expect(s).toMatchObject({ score: 4, ok: false, restaged: false, issues: ['dark on dark'] });
    // All five marks are kept with the score (KI-900): which mark set it can be said afterwards.
    expect(s).toMatchObject({ styleMatch: 8, legibility: 4, composition: 7, onBrief: 9, physics: 8 });
    // A floating object fails the scene however good the rest is.
    expect(scoreOf(scene, { id: 'SH001', styleMatch: 9, legibility: 9, composition: 9, onBrief: 9, physics: 3, issues: ['a pipe floats beside his face'] }, DEFAULT_LOOK_THRESHOLD)).toMatchObject({ score: 3, ok: false });
    expect(scoreOf(scene, undefined, 6)).toBeNull();
    const f = new Uint8Array([1]);
    expect(lookImages([scene], new Map([['SH001', [f, f]]]), f).map((i) => i.label)).toEqual(['STYLE ANCHOR', 'SH001 frame 1', 'SH001 frame 2']);
  });
});

describe('the art director budget (KI-598)', () => {
  it('keeps a sample at 12,000 output tokens and gives a whole story more, up to the cap', () => {
    expect(artDirectionMaxTokens(12)).toBe(ART_DIRECTION_MAX_TOKENS);
    expect(artDirectionMaxTokens(40)).toBe(ART_DIRECTION_MAX_TOKENS);
    expect(artDirectionMaxTokens(80)).toBe(24_000);
    expect(artDirectionMaxTokens(107)).toBe(ART_DIRECTION_MAX_TOKENS_CAP);
    expect(artDirectionMaxTokens(400)).toBe(ART_DIRECTION_MAX_TOKENS_CAP);
  });
});

describe('which drawings the cast review sees (KI-963)', () => {
  const of = (kind: 'set' | 'character' | 'pose' | 'prop', keys: readonly string[]) => keys.map((key) => ({ kind, key }));
  const n = (prefix: string, count: number) => Array.from({ length: count }, (_, i) => `${prefix}-${String(i + 1).padStart(2, '0')}`);
  const scenesOf = (who: string) => ({ zeno: 20, abel: 2, bram: 9 })[who] ?? 0;

  it('sees everything of a cast that fits, with nothing left out', () => {
    const drawn = [...of('prop', n('prop', 4)), ...of('pose', ['abel/points', 'zeno/runs']), ...of('character', ['abel', 'zeno']), ...of('set', n('place', 3))];
    const tiles = reviewTiles(drawn, { propsApart: true, scenesOf });
    expect(tiles.items.map((t) => t.key)).toEqual(['place-01', 'place-02', 'place-03', 'abel', 'zeno', 'zeno/runs', 'abel/points']);
    expect(tiles.props).toHaveLength(4);
    expect(tiles.leftOut).toEqual([]);
    expect(leftOutNote(tiles.leftOut)).toBeNull();
  });

  it("a cast of 67 drawings and 32 props: every place and person is seen, then the poses of whoever is seen most, and the rest is counted", () => {
    const poses = ['abel', 'bram', 'zeno'].flatMap((who) => n(`${who}/pose`, 13));
    const drawn = [...of('set', n('place', 15)), ...of('character', ['abel', 'bram', 'zeno', ...n('person', 10)]), ...of('pose', poses), ...of('prop', n('prop', 32))];
    const tiles = reviewTiles(drawn, { propsApart: true, scenesOf });
    expect(tiles.items).toHaveLength(REVIEW_TILES);
    expect(tiles.items.filter((t) => t.kind !== 'pose')).toHaveLength(28);
    // Two places are left on the sheet: the poses of the person in 20 scenes, never those of the first in the alphabet.
    expect(tiles.items.slice(28).map((t) => t.key)).toEqual(['zeno/pose-01', 'zeno/pose-02']);
    expect(tiles.props).toHaveLength(REVIEW_TILES);
    expect(tiles.leftOut).toHaveLength(39);
    expect(leftOutNote(tiles.leftOut)).toMatch(/^39 drawings had no room on the review's sheet and were looked at by their own check only: zeno\/pose-03, .*, …$/);
    expect(leftOutNote(tiles.leftOut.slice(0, 1))).toBe("1 drawing had no room on the review's sheet and was looked at by its own check only: zeno/pose-03");
  });

  it('where not all fit, a drawing a finished video shows gives its place to one that no video has shown (KI-965)', () => {
    const drawn = [...of('set', n('place', 20)), ...of('character', n('person', 12)), ...of('pose', ['zeno/runs', 'abel/points'])];
    const stands = (t: { key: string }) => t.key.startsWith('place') || t.key === 'person-01';
    const tiles = reviewTiles(drawn, { propsApart: true, scenesOf, stands });
    // The eleven new people and the two poses are all seen; four of the places shown before are not. The order is as ever.
    expect(tiles.items.map((t) => t.kind)).toEqual([...Array(17).fill('set'), ...Array(11).fill('character'), 'pose', 'pose']);
    expect(tiles.items.map((t) => t.key)).not.toContain('person-01');
    expect(tiles.leftOut.map((t) => t.key)).toEqual(['place-18', 'place-19', 'place-20', 'person-01']);
    // Where all fit, nothing changes.
    expect(reviewTiles(drawn.slice(0, 25), { propsApart: true, scenesOf, stands })).toEqual(reviewTiles(drawn.slice(0, 25), { propsApart: true, scenesOf }));
  });

  it('keeps props last on the one sheet where they have none of their own', () => {
    const tiles = reviewTiles([...of('prop', n('prop', 5)), ...of('set', n('place', 28))], { propsApart: false, scenesOf });
    expect(tiles.items.slice(-2).map((t) => t.key)).toEqual(['prop-01', 'prop-02']);
    expect(tiles.leftOut).toHaveLength(3);
  });
});

describe('KI-981: the things and places the shots promise', () => {
  it.each([
    ['A painting', null],
    ["The stolen painting 'Harbour at night'", null],
    ['Street light', null],
    ['Red warning lights', null],
    ['Window grille', null],
    ['Trapdoor lever', null],
    ['Shop till', null],
    ['Record player', null],
    ['Court document', null],
    ['Rope ladder down the wall', null],
    ['A window', 'PLACE'],
    ['Broken window with a hole', 'PLACE'],
    ['A pair of old windows', 'PLACE'],
    ['Vault door', 'PLACE'],
    ['Wall', 'PLACE'],
    ['Shadow of a man', 'ABSTRACT'],
    ['Page of the court file', 'ABSTRACT'],
    ['Scan', 'ABSTRACT'],
    ['Reflection in the glass', 'ABSTRACT'],
    ['Orange glow', 'ABSTRACT'],
    ['The view from the roof', 'ABSTRACT'],
    ['Blue light', 'ABSTRACT'],
    ['Sourced engraving of the market', 'ABSTRACT'],
    // What is missing from a place is a part of it too, and a thing's name does not end at its first "and" or comma.
    ['Hole in the roof', 'PLACE'],
    ['Roof hole', 'PLACE'],
    ['A gap in the fence', 'PLACE'],
    ['Skylight', 'PLACE'],
    ['Hole punch', null],
    ['Glass and steel door', 'PLACE'],
    ['Big, broken window', 'PLACE'],
    ['Black and white photograph', null],
  ])('%s, by its noun: %s', (name, not) => expect(notAThing(name)).toBe(not));

  it('a channel without staging rules reads every word of the key and the name, as it did', () => {
    const was = { staged: false };
    expect(notAThing('Window grille', was)).toBe('PLACE');
    expect(notAThing('Grille', { ...was, key: 'window-grille' })).toBe('PLACE');
    expect(notAThing('Street light', was)).toBe('ABSTRACT');
    expect(notAThing('A clay pipe', was)).toBeNull();
  });

  const TAG = 's0a1b2c';
  const keys = { tag: TAG, guarded: true };
  const must = (detail: string) => ({ detail, claimKeys: [], origin: 'STORYBOARD' as const });
  const things = (...names: string[]) => names.map((name) => ({ name, basis: 'INVENTED' as const, claimKeys: [] }));
  const CLERK = subject('P1', {
    name: 'The clerk',
    kind: 'CHARACTER',
    castKind: 'REAL_ROLE',
    basis: 'DOCUMENTED',
    clothing: 'a grey suit and a red scarf',
  });
  const at = (
    key: string,
    objects: string[],
    shows: string[],
    o: Partial<ShotSpec> = {},
    rest: Partial<ShotInput> = {},
  ) =>
    shot({
      key,
      subjects: [{ subjectKey: 'P1', detail }],
      spec: spec({
        environment: { subjectKey: null, description: 'A plain office with a filing cabinet' },
        objects: things(...objects),
        mustShow: shows.map(must),
        ...o,
      }),
      ...rest,
    });
  type Row = ArtDirectionOutput['props'][number];
  const row = (key: string, name: string, description = `a ${name.toLowerCase()}`, o: Partial<Row> = {}): Row => ({
    key,
    name,
    description,
    reuse: false,
    sizeVsPerson: 0.2,
    ...o,
  });
  type Ctx = Parameters<typeof checkCastPlan>[1];
  const plan = (shots: ShotInput[], props: Row[] = [], o: Partial<Ctx> = {}, sets: ArtDirectionOutput['sets'] = []) =>
    checkCastPlan(answer({ characters: [], props, sets }), {
      shots,
      subjects: [CLERK],
      cast: { ...empty, keys },
      visual: visualPolicy(sayWhat.profile),
      people: true,
      ...o,
    });
  const bare = (p: ReturnType<typeof plan>) => p.props.map((x) => x.key.replace(`-${TAG}`, ''));

  it("a must-show's thing the plan forgot is drawn, the most used first, under the story's key", () => {
    const shots = [
      at('SH001', ['Bent crowbar on the step', 'Bundle of zip ties'], ['The clerk picks the zip ties up']),
      at('SH002', ['Sledgehammer, its head wet'], ['He lifts the hammer']),
      at('SH003', ['The sledgehammer'], ['The sledgehammer on the floor']),
      at('SH004', ['Two gold bars'], ['The gold bars in a row']),
    ];
    const p = plan(shots);
    expect(p.props).toEqual([
      row(`sledgehammer-${TAG}`, 'Sledgehammer', 'a single Sledgehammer', { sizeVsPerson: 0.45 }),
      row(`bundle-of-zip-ties-${TAG}`, 'Bundle of zip ties', 'Bundle of zip ties'),
      row(`two-gold-bars-${TAG}`, 'Two gold bars', 'Two gold bars'),
    ]);
    expect(p.notes).toContain(
      `prop "sledgehammer-${TAG}" added, 0.45 of a person's height: the storyboard has "Sledgehammer" in ` +
        'SH002, SH003, and the plan had no drawing of it',
    );
    // The crowbar is on the list and nowhere promised; story 1's plan is given nothing.
    expect(plan(shots, [], { cast: { ...empty, keys: { tag: TAG, guarded: false } } }).props).toEqual([]);
    expect(plan(shots, [], { cast: empty }).props).toEqual([]);
  });

  it('what is said over the shot promises its thing too, and what the script stresses', () => {
    const heard: StageWord[] = ['the', 'crowbar', 'bends'].map((text, i) => ({
      id: `w${i}`,
      text,
      startMs: i * 300,
      endMs: i * 300 + 200,
    }));
    const quiet = at('SH001', ['Crowbar'], []);
    expect(bare(plan([quiet]))).toEqual([]);
    expect(bare(plan([quiet], [], { words: heard }))).toEqual(['crowbar']);
    expect(bare(plan([{ ...quiet, emphasis: [{ text: 'the crowbar', level: 'STRONG' }] }]))).toEqual(['crowbar']);
  });

  it('what the plan draws, the place has or its people wear is not drawn again; another thing of its noun is', () => {
    const shots = [
      at(
        'SH001',
        ['Cash box', 'Filing cabinet by the wall', 'Red scarf', 'Getaway car'],
        ['The cash box beside the filing cabinet, the scarf and the car'],
      ),
    ];
    const car = row('van', 'Blue estate car');
    expect(bare(plan(shots, [row('box', 'Box'), car]))).toEqual(['box', 'van']);
    expect(bare(plan(shots, [row('box', 'Tin', 'a metal cash box'), car]))).toEqual(['box', 'van']);
    const decoy = row('box', 'Decoy box', 'a black decoy box with wires');
    expect(bare(plan(shots, [decoy, car]))).toEqual(['box', 'van', 'cash-box']);
  });

  it('a sign, a window, a glow, a graphic, a person and a word card never become a prop', () => {
    const names = ['Exit sign', 'Broken window', 'Orange glow', 'Map pin at the port', 'Dotted arc', 'Two guards'];
    const more = ["Place card 'Lund, Sweden'", 'The clerk', 'Office desk', 'Balcony', 'Clock inset'];
    const all = [...names, ...more];
    expect(plan([at('SH001', all, all)]).props).toEqual([]);
  });

  it('its writing goes out of its words, a thing of a size has it, and a drawing the story has is used again', () => {
    const names = ["Report with an 'Illustration' label", 'Bank safe', 'A painting'];
    const shots = [at('SH001', names, ['The report, the safe and the painting'])];
    const lib = { key: `bank-safe-${TAG}`, name: 'Bank safe', description: 'a round green safe' };
    const p = plan(shots, [], { cast: { ...empty, props: [lib], keys } });
    expect(p.props).toEqual([
      row(`report-${TAG}`, 'Report', 'a single Report'),
      { ...lib, reuse: true, sizeVsPerson: 0.5, large: true },
      row(`painting-${TAG}`, 'painting', FRAMED_PICTURE, { sizeVsPerson: 0.45 }),
    ]);
    const lines = p.notes.filter((n) => n.includes("of a person's height"));
    expect(lines).toHaveLength(3);
    expect(lines[1]).toMatch(/^prop "bank-safe-s0a1b2c" added, 0\.5 of a person's height, on the floor behind the peo/);
  });

  it('a shot with nobody in it shows its thing without where it lies', () => {
    const nobody = { subjects: [] };
    const shots = [
      at('SH001', ['A window', 'GPS unit on the seat, its screen lit'], [], {}, nobody),
      at('SH002', ['Sacks of cash by the wall'], [], {}, nobody),
      at('SH003', ['The GPS unit'], [], {}, nobody),
    ];
    const drawn = [
      row(`gps-unit-${TAG}`, 'GPS unit', 'a single GPS unit'),
      row(`sacks-of-cash-${TAG}`, 'Sacks of cash', 'Sacks of cash', { sizeVsPerson: 0.45 }),
    ];
    expect(plan(shots).props).toEqual(drawn);
    expect(plan(shots).notes).toContain(
      `prop "gps-unit-${TAG}" added, 0.2 of a person's height: the storyboard has "GPS unit" in SH001, SH003, ` +
        'and the plan had no drawing of it',
    );
    // Story 1's words, kept: its drawings are filed under them.
    expect(plan(shots, [], { cast: empty }).props[0]!.key).toBe('gps-unit-on-the-seat-its-screen-lit');
  });

  it.each([
    // A word that joins or places ends a name only after a thing: each of these was "a single Black", "… Tall", ….
    ['Black and white photograph on the wall', 'Black and white photograph'],
    ['Blue and white police tape', 'Blue and white police tape'],
    ['Police blue and white tape', 'Police blue and white tape'],
    ['Tall standing lamp', 'Tall standing lamp'],
    ['Red hanging lantern', 'Red hanging lantern'],
    ['Old worn boots', 'Old worn boots'],
    ['Old, worn boots on the step', 'Old worn boots'],
    ['Built in safe behind a picture', 'Built in safe'],
    ['Hand held radio', 'Hand held radio'],
    ['Walk through metal detector', 'Walk through metal detector'],
    ['Lost and found box', 'Lost and found box'],
    ['Two parked police helicopters', 'Two parked police helicopters'],
    // … and after one it does, as it did.
    ['The old ledger, open on the desk', 'old ledger'],
    ['GPS unit on the seat, its screen lit', 'GPS unit'],
    ['Crowbar and torch', 'Crowbar'],
    ['Two plastic boxes carried by the figure', 'Two plastic boxes'],
    ['Scoreboard standing on the floor', 'Scoreboard'],
    ['Drawn magazine held open', 'Drawn magazine'],
    ['Ladder still in the hole', 'Ladder'],
    ['Old and grey in the van', 'Old and grey'],
  ])('%s is drawn as: %s', (object, name) => expect(thingNamed(object)).toBe(name));

  it('a name that says no thing, and a sliding door of glass, are never drawn', () => {
    const names = ['Glass sliding door', 'Big sliding door', 'White with a blue band', 'Black and white'];
    expect(plan([at('SH001', names, names)]).props).toEqual([]);
    expect(plan(names.map((n, i) => at(`SH00${i}`, [n], [], {}, { subjects: [] }))).props).toEqual([]);
  });

  it.each([
    // [the object, what the shot must show, its place], and whether it is drawn.
    ['Stolen painting', 'The stolen painting under his arm', 'a gallery with paintings on the walls', true],
    ['Painting', 'He carries the bag and the painting', 'a gallery with paintings on the walls', true],
    ['Painting', "The painting in the thief's hands", 'a gallery with paintings on the walls', true],
    ['Painting', 'The painting on the wall', 'a gallery with paintings on the walls', false],
    ['Metal cash box', 'The metal cash box', 'a steel room with rows of safe deposit boxes along the walls', true],
    ['Black duffel bag', 'The duffel bag', 'a baggage hall with bags on a belt', true],
    ['Jewellery case', 'The jewellery case', 'a shop with a long glass display case', true],
    ['Tickets', 'The tickets', 'a ticket office with a clock', true],
    ['Laptop', 'The clerk holds the laptop up', 'an office with a laptop on the desk', true],
    ['Laptop', 'The laptop', 'an office with a laptop on the desk', false],
    ['GPS', 'The GPS', 'an office with a GPS unit on the desk', false],
    ['Steel safe', 'The open safe', 'a back room with a safe in the wall', false],
    ['Crates', 'The crates', 'a yard with crates stacked high', false],
    ['Filing cabinet', 'He holds the phone beside the filing cabinet', 'an office with a filing cabinet', false],
    ['Glass pyramid', 'The glass pyramid and the stolen bag', 'a flat roof with a glass pyramid', false],
    ['Red scarf', 'The red scarf', 'a plain yard', false],
    ['Red scarf', 'The scarf held out of the window', 'a plain yard', true],
  ])('%s, "%s", in %s: drawn %s', (object, shows, description, drawn) => {
    const p = plan([at('SH001', [object], [shows], { environment: { subjectKey: null, description } })]);
    expect(p.props.map((x) => x.name)).toEqual(drawn ? [object] : []);
    // What is left to its place or its people is said, with the thing and where it is.
    const said = p.notes.filter((n) => n.startsWith(`no prop added for "${object}" (SH001): its `));
    expect(said).toHaveLength(drawn ? 0 : 1);
    if (!drawn && object !== 'Red scarf') expect(said[0]).toContain(`its place "${p.sets[0]!.key}" has one`);
  });

  it('a thing one shot leaves to its place and another needs is drawn, and not said to be left', () => {
    const office = { environment: { subjectKey: null, description: 'an office with a laptop on the desk' } };
    const p = plan([at('SH001', ['Laptop'], ['The laptop'], office), at('SH002', ['Laptop'], ['The laptop'])]);
    expect(p.props.map((x) => x.name)).toEqual(['Laptop']);
    expect(p.notes.some((n) => n.startsWith('no prop added'))).toBe(false);
  });

  it('a thing code adds is about its real size, and the note says which', () => {
    const sizes = [
      ['Sledgehammer', 0.45],
      ['Chainsaw', 0.45],
      ['Black duffel bag', 0.45],
      ['Jet-fuel tank', 0.6],
      ['Oil drum', 0.5],
      ['Pig', 0.45],
      ['Tall standing lamp', 0.6],
      ['Blue and white police van', 1.1],
      ['Toy rifle', 0.2],
      ['Ledger', 0.2],
    ] as const;
    const shots = sizes.map(([name], i) => at(`SH00${i}`, [name], [`The ${name}`]));
    const p = plan(shots);
    expect(Object.fromEntries(p.props.map((x) => [x.name, x.sizeVsPerson]))).toEqual(Object.fromEntries(sizes));
    for (const [name, size] of sizes) {
      const said = p.notes.filter((n) => n.includes(`the storyboard has "${name}"`));
      expect(said, name).toEqual([expect.stringContaining(` added, ${size} of a person's height`)]);
    }
    // Shown by itself too; story 1's are as they were.
    const alone = [at('SH001', ['Sledgehammer'], [], {}, { subjects: [] })];
    expect(plan(alone).props[0]).toMatchObject({ sizeVsPerson: 0.45 });
    expect(plan(alone, [], { cast: empty }).props[0]).toMatchObject({ sizeVsPerson: 0.2 });
  });

  it('sixteen are drawn, and the ones there is no room for are named once, for whoever watches', () => {
    const names = ['crowbar', 'trumpet', 'lantern'];
    const shots = names.map((n, i) => at(`SH00${i + 1}`, [n], [`The ${n} on the floor`]));
    const p = plan(shots, Array.from({ length: 15 }, (_, i) => row(`thing-${i}`, `Thing ${i}`)));
    expect(p.props).toHaveLength(16);
    expect(bare(p).at(-1)).toBe('crowbar');
    expect(planTold(p.notes)).toEqual(["the shots name more things than a plan's 16, left out: trumpet, lantern"]);
    expect(planTold(plan(shots).notes)).toEqual([]);
  });

  const given = (n: number) => Array.from({ length: n }, (_, i) => row(`thing-${i}`, `Thing ${i}`));
  const nobody = { subjects: [] };

  it('the things of shots with nobody in them count with the promised ones: sixteen in all, most used first', () => {
    const names = ['Kettle', 'Trumpet', 'Lantern', 'Ledger', 'Globe', 'Compass', 'Teapot'];
    const alone = names.map((n, i) => at(`SH01${i}`, [n], [], {}, nobody));
    const crown = [1, 2, 3].map((i) => at(`SH02${i}`, ['Golden crown'], ['The golden crown on its cushion']));
    const p = plan([...alone, ...crown], given(10));
    // Each of the seven was drawn before the crown had its turn: seventeen things, and no crown.
    expect(p.props).toHaveLength(16);
    expect(bare(p).slice(10)).toEqual(['golden-crown', 'kettle', 'trumpet', 'lantern', 'ledger', 'globe']);
    expect(planTold(p.notes)).toEqual(["the shots name more things than a plan's 16, left out: Compass, Teapot"]);
    // Of two of one shot each, the promised one; one that both show counts twice.
    const last = [...alone, at('SH031', ['Medal'], ['The medal on the step'])];
    expect(bare(plan(last, given(15))).at(-1)).toBe('medal');
    expect(bare(plan([...last, at('SH032', ['Globe'], ['The globe'])], given(15))).at(-1)).toBe('globe');
    // A shot with nobody in it that has no drawing of its thing is one the note names too.
    expect(plan(last, given(16)).props).toHaveLength(16);
  });

  it('every thing left out is named with its shots in a note of its own, and the line of the render is short', () => {
    const names = ['anvil', 'bell', 'candle', 'drum', 'flute', 'globe', 'harp', 'kettle', 'ledger', 'medal', 'trophy'];
    const shots = names.flatMap((n, i) => [at(`SH1${i}`, [n], [`The ${n}`]), at(`SH2${i}`, [n], [`The ${n}`])]);
    const { notes } = plan(shots, given(16));
    expect(planTold(notes)).toHaveLength(1);
    expect(planTold(notes)[0]).toMatch(/: anvil, bell, candle, drum, flute, globe, harp, kettle and 3 more$/);
    const all = notes.filter((n) => n.startsWith('every thing left out for want of room, with its shots: '));
    expect(all).toHaveLength(1);
    names.forEach((n, i) => expect(all[0]).toContain(`"${n}" (SH1${i}, SH2${i})`));
  });

  it.each([
    // [what the shot must show, the plan's vehicle, its words, whether another is drawn, whether a note says it is not]
    ['Police car', 'Getaway car', 'a small blue hatchback', true, false],
    ['Police van', 'White getaway van', 'a white van', true, false],
    ['Stolen van', 'Police van', 'a police van', true, false],
    ['Ambulance', 'White getaway van', 'a white van', true, false],
    ['Taxi', 'Getaway car', 'a red car', true, false],
    ['White van', 'Getaway van', 'a dark blue van', true, false],
    ['Danish police car', 'Swedish police car', 'a police car', true, false],
    ['Patrol car', 'Police car', 'a police car', false, false],
    ['Helicopter with rotors turning', 'Police helicopter', 'a police helicopter', false, false],
    ['White van', 'Getaway van', 'a white van', false, false],
    // Named by its look, as the art director is told to: it is taken for the story's, and the note says so.
    ['Getaway car', 'Dark blue estate car', 'a dark blue estate car', false, true],
    ['Getaway vehicle', 'White transit van', 'a white van', false, true],
    ["The robbers' helicopter", 'The abandoned Bell 206 JetRanger', 'a red helicopter', false, true],
  ])('%s beside the plan\'s %s (%s): drawn too %s', (object, name, description, drawn, told) => {
    for (const people of [{}, nobody]) {
      const p = plan([at('SH001', [object], [`${object} by the gate`], {}, people)], [row('its', name, description)]);
      expect(p.props).toHaveLength(drawn ? 2 : 1);
      const said = p.notes.filter((n) => n.endsWith(`(SH001): the plan's "${name}" is taken for it`));
      expect(said).toHaveLength(told ? 1 : 0);
    }
  });

  it.each([
    ['Violin', 'Violin case', true],
    ['Violin case', 'Violin', true],
    ['Safe', 'Safe key', true],
    ['Microphone', 'Phone', true],
    ['Violin', 'The case of the violin', true],
    ['Suitcase', 'Glass display case', true],
    ['Sledgehammer', 'Toy hammer', true],
    ['Vending machine', 'Cash machine', true],
    ['Sledgehammer', 'Hammer', false],
    ['Telephone', 'Phone', false],
    ['GPS', 'GPS unit', false],
    ['GPS unit', 'GPS device', false],
    ['TV', 'Radio', true],
    ['TV', 'Old television', false],
    ['Cash', 'Sacks of cash', false],
    ['Gold coins', 'Bag of silver coins', true],
    ['Ladder', 'Rope ladder', false],
    ['Street lamp', 'Lamp post', false],
  ])('%s beside the plan\'s %s: drawn too %s', (object, name, drawn) => {
    const p = plan([at('SH001', [object], [`The ${object} on the table`])], [row('its', name)]);
    expect(p.props.map((x) => x.name)).toEqual([name, ...(drawn ? [object] : [])]);
  });

  // Story 2's own cars as its storyboard may have them: the bank's, and the one the thief had stolen before.
  const vehicle = (key: string, name: string, description: string, palette: string[] = []) =>
    subject(key, { name, kind: 'VEHICLE', description, visualIdentity: { palette, silhouette: null, props: [] } });
  const CEDRIC = vehicle('V1', "The bank's Nissan Cedric", 'A black four-door Nissan Cedric saloon.', ['black']);
  const COROLLA = vehicle('V2', "The thief's Toyota Corolla", 'A small dark blue Toyota Corolla, a 1960s saloon.', [
    'dark blue',
  ]);
  const cars = { subjects: [CLERK, CEDRIC, COROLLA] };
  const bank = (name: string, description: string) => row('bank-car', name, description, { sizeVsPerson: 0.8 });
  const takenFor = (p: ReturnType<typeof plan>) => p.notes.filter((n) => n.includes('is taken for it'));
  const undrawn = (p: ReturnType<typeof plan>) => p.notes.filter((n) => n.startsWith('not drawn, for no word says'));

  it.each([
    // [what the shot must show, the plan's car, its words]: a second one was added, a fifth of a person tall.
    ['Nissan Cedric', 'Black saloon car', 'a black four-door Nissan Cedric saloon car'],
    ['Nissan Cedric', 'Black saloon car', 'a black four-door saloon, a 1960s Nissan Cedric with chrome bumpers'],
    ['Nissan Cedric', 'Nissan Cedric saloon', 'a black four-door saloon'],
    ['Black Nissan Cedric', 'Black bank car', 'a black four-door Nissan Cedric'],
    ['Black Nissan Cedric', 'Black bank car', 'a black car with metal boxes in its boot'],
    ["The bank's Nissan Cedric", 'Black saloon car', 'a black four-door Nissan Cedric saloon car'],
    ['Black Cedric', 'Black saloon car', 'a black four-door Nissan Cedric saloon car'],
    ['Nissan', 'Black saloon car', 'a black Nissan saloon car'],
    ['Bank car', 'Black Cedric', 'a black Nissan Cedric, four doors'],
  ])("the story's own car is drawn once: %s beside the plan's %s, %s", (object, name, description) => {
    for (const people of [{}, nobody]) {
      const shots = [at('SH001', [object], [`${object} by the gate`], {}, people)];
      const p = plan(shots, [bank(name, description)], cars);
      expect(p.props).toHaveLength(1);
      expect(p.props[0]).toMatchObject({ key: `bank-car-${TAG}`, sizeVsPerson: 0.8, large: true });
      expect(takenFor(p)).toEqual([]);
      expect(undrawn(p)).toEqual([]);
    }
  });

  it.each([
    // [the shot's, the plan's car, its words, whether another is drawn, what the note says]
    ['Nissan Cedric', 'Black saloon car', 'a black four-door Nissan Cedric saloon car', false, null],
    ['Nissan Cedric', 'Black bank car', 'a black car with metal boxes in its boot', false, 'may be it'],
    ['Stolen Toyota Corolla', 'Black bank car', 'a black car', false, 'may be it'],
    ['Stolen Toyota Corolla', 'Black saloon car', 'a black four-door Nissan Cedric saloon car', true, null],
    ['Toyota Crown', 'Dark blue car', 'a dark blue Toyota Corolla car', true, null],
    ['Black Nissan Cedric', 'Dark blue car', 'a dark blue car', true, null],
    ['Volvo 240', 'Black bank car', 'a black car', false, 'not drawn'],
    ['BMW R1200', 'Black bank car', 'a black car', false, 'not drawn'],
  ])(
    'where the storyboard has no such car, %s beside %s, %s, is never a toy: another %s, %s',
    (object, name, words, another, said) => {
      const p = plan([at('SH001', [object], [`The ${object}`])], [bank(name, words)]);
      expect(p.props.slice(1).map((x) => [x.name, x.sizeVsPerson])).toEqual(another ? [[`${object} car`, 0.8]] : []);
      expect(p.notes.filter((n) => n.includes('may be it'))).toEqual(
        said === 'may be it' ? [`no prop added for "${object}" (SH001): the plan's "${name}" may be it`] : [],
      );
      expect(undrawn(p)).toEqual(
        said === 'not drawn' ? [`not drawn, for no word says what kind of vehicle it is: "${object}" (SH001)`] : [],
      );
      expect(planTold(p.notes)).toEqual(undrawn(p));
      expect(takenFor(p)).toEqual([]);
    },
  );

  it("the story's car alone is added as a car, at a car's size and in its own words; a toy of one stays small", () => {
    const shots = [
      at('SH001', ['Stolen Toyota Corolla'], ['The Corolla under its cover']),
      at('SH002', ['Toyota Corolla'], ['The Toyota Corolla']),
      at('SH003', ['Toy Corolla', 'Photo of the Nissan Cedric'], ['The toy Corolla and the photo']),
    ];
    const p = plan(shots, [], cars);
    expect(p.props.map((x) => [x.name, x.sizeVsPerson, !!x.large])).toEqual([
      ["thief's Toyota Corolla car", 0.8, true],
      ['Toy Corolla', 0.2, false],
      ['Photo of the Nissan Cedric', 0.2, false],
    ]);
    expect(p.props[0]!.description).toBe("a single thief's Toyota Corolla car, dark blue");
    expect(p.notes.join('\n')).toContain('has "Stolen Toyota Corolla" and "Toyota Corolla" in SH001, SH002, and');
  });

  it('its kind is read from the storyboard wherever its words say it, and from no thing that is in it', () => {
    const named = (name: string, description: string, object: string, kind: 'VEHICLE' | 'OBJECT' = 'VEHICLE') =>
      plan([at('SH001', [object], [`The ${object}`])], [], {
        subjects: [CLERK, { ...vehicle('V1', name, description), spec: { ...CEDRIC.spec, name, description, kind } }],
      });
    const made = (p: ReturnType<typeof plan>) => p.props.map((x) => [x.sizeVsPerson, !!x.large]);
    expect(made(named('Nissan Cedric', 'The car the bank uses for its rounds.', 'Cedric'))).toEqual([[0.8, true]]);
    expect(made(named('Air One', 'Red and white, a helicopter of the coastguard.', 'Air One'))).toEqual([[1.5, true]]);
    expect(made(named('The Cedric', 'a small 1960s saloon', 'Cedric', 'VEHICLE'))).toEqual([[0.8, true]]);
    expect(made(named('The Steinway', 'a black grand piano', 'Steinway', 'OBJECT'))).toEqual([[0.7, true]]);
    // Said to be a vehicle and never which: it is named, and not drawn as a toy.
    const none = named('The Cedric', 'black, with four doors', 'Black Cedric');
    expect(none.props).toEqual([]);
    expect(undrawn(none)).toHaveLength(1);
    // What the car carries, and what shares a word with it, is a thing of its own.
    const van = ['The cash van', 'an armoured cash van with metal boxes in the back'] as const;
    for (const object of ['Metal boxes', 'Cash', 'Van key']) {
      const p = named(...van, object);
      expect(p.props.map((x) => [x.name, x.sizeVsPerson]), object).toEqual([[object, 0.2]]);
    }
    const flat = named('Two Gripen cut-outs', 'Two flat toy-like silhouettes on a stand.', 'Two flat Gripen cut-outs');
    expect(made(flat)).toEqual([[0.2, false]]);
  });

  it("story 2's two cars stay two, whatever the plan calls the one it draws", () => {
    const both = [
      at('SH001', ['Nissan Cedric'], ['The Nissan Cedric']),
      at('SH002', ['Stolen Toyota Corolla'], ['The Corolla']),
    ];
    const plans = [
      bank('Black saloon car', 'a black four-door Nissan Cedric saloon car'),
      bank('Black bank car', 'a black car'),
      bank('Old car', 'an old four-door car'),
    ];
    for (const own of plans) {
      const p = plan(both, [own], cars);
      const names = p.props.map((x) => x.name);
      expect(names, own.name).toContain("thief's Toyota Corolla car");
      expect(p.props.every((x) => x.sizeVsPerson === 0.8 && x.large), own.name).toBe(true);
      expect(takenFor(p), own.name).toEqual([]);
    }
    expect(plan(both, [plans[0]!], cars).props).toHaveLength(2);
    // The other way round, and with both in the plan.
    const corolla = row('getaway', 'Dark blue car', 'a small dark blue Toyota Corolla car', { sizeVsPerson: 0.8 });
    expect(plan(both, [corolla], cars).props.map((x) => x.name)).toEqual([
      'Dark blue car',
      "bank's Nissan Cedric car",
    ]);
    expect(plan(both, [corolla, plans[0]!], cars).props).toHaveLength(2);
    // The police's Toyota is not the thief's.
    const police = [at('SH001', ['Toyota Crown police car'], ['The police car'])];
    const names = plan(police, [corolla], cars).props.map((x) => x.name);
    expect(names).toEqual(['Dark blue car', 'Toyota Crown police car']);
  });

  it('the car a robber gets away in is the one car of his, by any word for him; the bank has the other', () => {
    const shots = [
      at('SH001', ['Getaway car'], ['The getaway car']),
      at('SH002', ['Toyota Corolla'], ['The Corolla']),
      at('SH003', ['Bank car'], ['The bank car']),
    ];
    const p = plan(shots, [], cars);
    expect(p.props.map((x) => [x.name, x.description])).toEqual([
      ["thief's Toyota Corolla car", "a single thief's Toyota Corolla car, dark blue"],
      ["bank's Nissan Cedric car", "a single bank's Nissan Cedric car, black"],
    ]);
    // Each shot with nobody in it shows its own car: the plan is read there without the storyboard.
    const shown = (object: string) => plannedThing(p, object)?.name;
    for (const object of ['Getaway car', 'Stolen Corolla', 'Toyota Corolla under a cover']) {
      expect(shown(object), object).toBe("thief's Toyota Corolla car");
    }
    for (const object of ['Bank car', 'Nissan Cedric with its doors open']) {
      expect(shown(object), object).toBe("bank's Nissan Cedric car");
    }
    expect(shown('Police car')).toBeUndefined();
    // Two cars that may be it, and no word says which: neither is shown for it.
    const byLook = [bank('Black saloon car', 'a black saloon car'), row('blue', 'Dark blue car', 'a dark blue car')];
    expect(plannedThing({ props: byLook }, 'Getaway car')).toBeUndefined();
    expect(plannedThing({ props: byLook.slice(0, 1) }, 'Getaway car')?.name).toBe('Black saloon car');
    expect(plannedThing({ props: byLook.slice(0, 1) }, 'Nissan Cedric')).toBeUndefined();
  });

  it("each of story 2's vehicles is drawn once, by its look in the plan and by any name in a shot", () => {
    const police = 'A Yamaha Sports 350R1 painted white by the robber, with a megaphone.';
    const subjects = [
      CLERK,
      vehicle('V1', "The bank's black Nissan Cedric", 'Four-door 1967 saloon with boxes in the boot.', ['black']),
      vehicle('V2', 'The stolen Toyota Corolla', 'A small dark blue saloon left ready near a temple.', ['dark blue']),
      vehicle('V3', 'The white police motorcycle', police, ['white']),
      vehicle('V4', 'The Prince Skyline', 'A silver 1960s car.', ['silver']),
    ];
    const said: [string, string][] = [
      ['1967 Nissan Cedric', 'V1'],
      ["The bank's car", 'V1'],
      ['Empty Cedric', 'V1'],
      ["Robber's car", 'V2'],
      ['Toyota Corolla E10', 'V2'],
      ['Motorcycle', 'V3'],
      ['Yamaha 350R1', 'V3'],
      ['Silver Skyline', 'V4'],
    ];
    const shots = said.map(([object], i) => at(`SH00${i + 1}`, [object], [`${object} by the wall`]));
    const byLook = [
      bank('Black four-door saloon car', 'a black 1960s four-door saloon car with chrome bumpers'),
      row('blue', 'Small dark blue car', 'a small dark blue 1960s saloon car', { sizeVsPerson: 0.8 }),
      row('motorcycle', 'White police motorcycle', 'a white motorcycle', { sizeVsPerson: 0.6 }),
      row('silver', 'Silver car', 'a silver 1960s car', { sizeVsPerson: 0.8 }),
    ];
    const p = plan(shots, byLook, { subjects });
    expect(p.props.map((x) => x.name)).toEqual(byLook.map((x) => x.name));
    // With none of them in the plan, code adds the four, each in the storyboard's own words and colours.
    const q = plan(shots, [], { subjects });
    expect(q.props.map((x) => `${x.name}, ${x.sizeVsPerson}`).sort()).toEqual([
      "bank's black Nissan Cedric car, 0.8",
      'stolen Toyota Corolla car, 0.8',
      'the Prince Skyline car, 0.8',
      'white police motorcycle, 0.6',
    ]);
    expect([...undrawn(p), ...undrawn(q), ...takenFor(p), ...takenFor(q)]).toEqual([]);
  });

  it("a getaway car that may be either of two, or somebody else's, is not drawn as one more", () => {
    const shots = [at('SH001', ['Getaway car'], ['The getaway car'])];
    const added = (...subjects: ReturnType<typeof vehicle>[]) => plan(shots, [], { subjects: [CLERK, ...subjects] });
    const maybe = (p: ReturnType<typeof plan>) => p.notes.filter((n) => n.includes('may be it'));
    const stolen = (key: string, name: string) => vehicle(key, name, 'A small car.');
    const two = added(stolen('V1', 'The stolen Cedric'), stolen('V2', 'The stolen Corolla'));
    expect(two.props).toEqual([]);
    const either = '"The stolen Cedric car" or "The stolen Corolla car"';
    expect(maybe(two)).toEqual([
      `no prop added for "Getaway car" (SH001): the storyboard's ${either} may be it`,
    ]);
    const held = added(vehicle('V1', 'The black car', 'A black Nissan Cedric that a robber stopped.'));
    expect(held.props).toEqual([]);
    expect(maybe(held)).toHaveLength(1);
    // The bank's, and the police's, are said to be another's: his is one more.
    for (const [name, words] of [["The bank's car", 'A black car.'], ['The police car', 'A white car.']] as const) {
      const p = added(vehicle('V1', name, `${words} A robber drives off in it.`));
      expect(p.props.map((x) => x.name), name).toEqual(['Getaway car']);
    }
  });

  it('a ship is known by its own name, and the cash by no cash van', () => {
    const titanic = vehicle('V1', 'The Titanic', 'An enormous ocean ship with four funnels.', ['black']);
    const shots = [
      at('SH001', ['Titanic'], ['The Titanic']),
      at('SH002', ['Titanic ticket'], ['The ticket']),
    ];
    const p = plan(shots, [], { subjects: [CLERK, titanic] });
    expect(p.props.map((x) => [x.name, x.sizeVsPerson])).toEqual([
      ['the Titanic ship', 1.6],
      ['Titanic ticket', 0.2],
    ]);
    expect(plannedThing(p, 'Titanic')?.name).toBe('the Titanic ship');
    const van = [at('SH001', ['Cash van'], ['The cash van']), at('SH002', ['Cash'], ['The cash'])];
    const q = plan(van);
    expect(q.props.map((x) => x.name)).toEqual(['Cash van', 'Cash']);
    expect(plannedThing({ props: q.props.slice(0, 1) }, 'Cash')).toBeUndefined();
  });

  it('what a maker of vehicles made is no vehicle where its name says what it is', () => {
    for (const object of ['Yamaha Guitar', 'Toyota Key', 'Bell Tower', 'Shallow ford', 'Honda generator']) {
      const p = plan([at('SH001', [object], [`The ${object}`])]);
      expect(undrawn(p), object).toEqual([]);
      expect(p.props.map((x) => x.name), object).toEqual([object]);
    }
  });

  it('a steamer is a ship and a saloon a car only where its words say so: the bar is a place', () => {
    const p = plan([at('SH001', ['Paddle steamer', 'Steamship'], ['The paddle steamer and the steamship'])]);
    expect(p.props.map((x) => [x.name, x.sizeVsPerson, x.large])).toEqual([['Paddle steamer', 1.6, true]]);
    const one = (object: string) => plan([at('SH001', [object], [`The ${object}`])]).props.map((x) => x.sizeVsPerson);
    expect(one('Steamship')).toEqual([1.6]);
    expect(one('Black saloon')).toEqual([0.8]);
    expect(one('Four-door saloon')).toEqual([0.8]);
    expect(one('Saloon')).toEqual([]);
    expect(one('Old western saloon')).toEqual([]);
  });

  it('a violin and its case are two things of the shots too, and each note says what its own shots call it', () => {
    const shots = [
      at('SH001', ['Violin case'], ['The violin case']),
      at('SH002', ['Violin'], ['He plays the violin']),
      at('SH003', ['Old violin'], ['The violin']),
    ];
    const p = plan(shots);
    expect(bare(p)).toEqual(['violin', 'violin-case']);
    expect(p.notes.join('\n')).toContain('the storyboard has "Violin" and "Old violin" in SH002, SH003, and');
    expect(p.notes.join('\n')).toContain('the storyboard has "Violin case" in SH001, and');
  });

  const REAL = ['Alarm panel', 'Washing line', 'Rolling pin', 'Bed sheet', 'Price tag', 'Metal barrier'];

  it('a thing whose noun may be a graphic is drawn where the word before it says it is a thing', () => {
    for (const name of [...REAL, 'Sheriff star', 'Paper map', 'Card reader', 'Toy soldier', 'Piggy bank']) {
      const p = plan([at('SH001', [name], [`The ${name} on the wall`])]);
      expect(p.props.map((x) => x.name), name).toEqual([name]);
      expect(p.notes.join(), name).not.toContain('not drawn by code');
    }
    // With nobody in the shot, by its noun alone, as it was; what is said to be a graphic is none there either.
    const alone = (name: string, rest: Partial<ShotInput> = {}) =>
      plan([at('SH001', [name], [], {}, { ...nobody, ...rest })]);
    for (const name of [...REAL, 'Sheriff star', 'Map of the museum']) {
      expect(alone(name).props.map((x) => x.name), name).toEqual([name]);
    }
    for (const name of ['Map pin at the port', 'Dotted route line', 'Two guards', 'Exit sign']) {
      expect(alone(name).props, name).toEqual([]);
      expect(alone(name).notes.join(), name).toMatch(/not drawn by code \(.*\): ".*" \(SH001\)$/);
    }
    // A staged map is its place's picture.
    expect(alone('Map of the coast', { treatment: 'MAP_ANIMATION', maps: false }).props).toEqual([]);
  });

  it('what a shot must show and code never draws is named once, with its shots; not what its place has', () => {
    const office = { environment: { subjectKey: null, description: 'an office with a big window' } };
    const shots = [
      at('SH001', ['Exit sign', 'Map of the museum'], ['The exit sign and the map']),
      at('SH002', ['Exit sign', 'Window', 'Map pin'], ['The exit sign over the window'], office),
    ];
    const said = plan(shots).notes.filter((n) => n.startsWith('not drawn by code'));
    expect(said).toEqual([
      'not drawn by code (writing, a graphic, a person, furniture or a part of its place): ' +
        '"Exit sign" (SH001, SH002), "Map of the museum" (SH001)',
    ]);
    // The art director may have drawn it.
    expect(plan(shots, [row('sign', 'Exit sign'), row('map', 'Map')]).notes.join()).not.toContain('not drawn by code');
  });

  it('a stolen canvas code adds is a framed picture somebody can carry', () => {
    const p = plan([at('SH001', ['Stolen canvas', 'Rolled canvas'], ['The stolen canvas and the rolled canvas'])]);
    expect(p.props).toEqual([
      row(`stolen-canvas-${TAG}`, 'Stolen canvas', FRAMED_PICTURE, { sizeVsPerson: 0.45 }),
      row(`rolled-canvas-${TAG}`, 'Rolled canvas', 'a single Rolled canvas', { sizeVsPerson: 0.45 }),
    ]);
  });

  it('a painting is a framed picture without a face; one of the library, and one nobody sees, keep their words', () => {
    const lib = { key: `old-master-${TAG}`, name: 'Painting', description: 'a painting of a man in a hat' };
    const p = plan(
      [at('SH001', [], [])],
      [
        row('portrait', 'Stolen portrait', 'a portrait of a duchess', { sizeVsPerson: 0.9 }),
        row('scream', 'The Scream', 'an oil painting of a screaming man'),
        row('wrapped', 'Wrapped painting', 'a flat parcel in brown paper'),
        row('frame', 'Picture frame', 'an empty gilt frame'),
        row('old-master', 'The old window', 'x', { reuse: true }),
      ],
      { cast: { ...empty, props: [lib], keys } },
    );
    expect(p.props.map((x) => x.description)).toEqual([
      FRAMED_PICTURE,
      FRAMED_PICTURE,
      'a flat parcel in brown paper',
      'an empty gilt frame',
      'x',
    ]);
    // It is carried off, so it is never one of the large things nobody holds.
    expect(p.props[0]).toMatchObject({ sizeVsPerson: 0.6 });
    expect(p.props[0]).not.toHaveProperty('large');
    // A channel without staging rules has no painting at all, as before.
    const never = plan([at('SH001', [], [])], [row('art', 'Painting')], { staged: false, people: false });
    expect(never.props).toEqual([]);
    expect(never.notes.join()).toContain('(a scan, page, painting, reflection or light)');
    // Here one is a thing, and what is refused is not said to be one.
    const glow = plan([at('SH001', [], [])], [row('glow', 'Orange glow')]);
    expect(glow.notes.join()).toContain('(a scan, page, reflection or light)');
  });

  it.each([
    // No word said of the picture's people or its dust lets a face through; a cloth is no painting.
    ['Stolen painting', 'a framed oil painting of a woman, covered in dust', true],
    ['Portrait of a duchess', 'an oil portrait of a lady, its back of brown board', true],
    ['Painting', 'an oil painting of a man in an empty room', true],
    ['Framed picture', 'a framed picture of a duchess', true],
    ['Stolen canvas', 'a framed canvas of a woman', true],
    ['Canvas', 'a green canvas tarpaulin', false],
    ['Folded canvas', 'a folded canvas sheet', false],
    ['Rolled painting', 'a rolled-up canvas tied with string', false],
    ['Painting', 'a painting covered with a grey blanket', false],
    ['Painting', 'an empty gilt frame', false],
  ])('%s, %s: a framed landscape %s', (name, description, framed) => {
    const p = plan([at('SH001', [], [])], [row('art', name, description)]);
    expect(p.props[0]!.description).toBe(framed ? FRAMED_PICTURE : description);
  });

  it.each([
    ['Left bank', 'the left bank of the river with stone steps and willow trees', true],
    ['Canal', 'a canal bank with a stone path at night', true],
    ['Office', 'an office on the left bank of the river, with a desk by its window', false],
    ['Bank', 'the front hall of a bank with a long counter', false],
  ])('KI-981: the boat paid for is on stage and its place asked for wide: %s, %s: %s', (name, description, there) => {
    const shots = [
      at('SH001', ['Rowing boat'], ['The rowing boat on the water'], {
        description: 'He rows a small boat away from the shore.',
      }),
    ];
    const p = plan(shots, [], {}, [{ key: 'bank', name, description, reuse: false, shots: ['SH001'] }]);
    expect(p.props.map((x) => x.name)).toEqual(['Rowing boat']);
    expect(p.sets[0]!.view === 'WIDE').toBe(there);
    const places = placesOf(p);
    const sprite = spritePath.prop(p.props[0]!.key);
    const boat = {
      id: 'p1',
      sprite,
      height: 0.3,
      keys: [{ atMs: 0, x: 0.5, y: 0.8, rotation: 0 }],
      arc: 0,
      zIndex: 5,
      placement: 'rests' as const,
    };
    const set = { background: spritePath.set(p.sets[0]!.key), colour: '#ffffff' };
    const staged = RenderStageParams.parse({
      set,
      actors: [],
      props: [boat],
      pops: [],
      shapes: [],
      camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }] },
      effects: [],
    });
    const room = places.rooms.get(set.background);
    const fit = vehiclesThatFit(staged, { room, painted: [], vehicles: places.vehicles });
    expect(fit.params.props).toHaveLength(there ? 1 : 0);
    expect(fit.notes.join()).toBe(there ? '' : 'prop p1 left out: a boat cannot be inside a room');
  });

  it('a place is asked for wide where a vehicle stands or flies, and where it is a map; an office is not', () => {
    const place = (key: string, name: string, description: string, shots: string[]) => ({
      key,
      name,
      description,
      reuse: false,
      shots,
    });
    const none = { objects: [] };
    const shots = [
      at('SH001', ['Police helicopter'], [], { ...none, objects: things('Police helicopter') }),
      at('SH002', ['Lamp'], []),
      at('SH003', [], ['A hot-air balloon over the field'], { description: 'A hot-air balloon rises over a crowd.' }),
      at('SH004', [], []),
      at('SH005', [], ['A card that shows the helicopter'], { description: 'The clerk turns a card over.' }),
      at('SH006', [], [], {}, { treatment: 'MAP_ANIMATION', maps: false }),
    ];
    const sets = [
      place('roof', 'Depot roof', 'a flat roof under an open sky', ['SH001']),
      place('office', 'Office', 'a plain office with a desk', ['SH002']),
      place('field', 'Field', 'an open field', ['SH003']),
      place('hangar', 'Hangar', 'a hangar with two helicopters parked inside', ['SH004']),
      place('dock', 'Dock', 'a wooden bench', ['SH005']),
      place('map', 'Map of the coast', 'the coast seen from high above', ['SH006']),
    ];
    const wide = (p: ReturnType<typeof plan>) => p.sets.filter((x) => x.view === 'WIDE').map((x) => x.name);
    expect(wide(plan(shots, [], {}, sets))).toEqual(['Depot roof', 'Field', 'Hangar', 'Map of the coast']);
    expect(wide(plan(shots, [], { cast: empty }, sets))).toEqual([]);
  });

  // An animal and what it pulls are one thing in the picture. "Horse and cart" was read as far as its "and": a lone
  // horse was drawn beside the cart the plan had, and the note said that the storyboard has a "Horse".
  const PAIR = 'The horse and cart in the street';
  const HARNESSED = 'a brown horse harnessed to a small wooden cart';
  const added = (p: ReturnType<typeof plan>) => p.notes.filter((n) => n.includes(' added, '));

  it.each([
    ['Horse and cart', PAIR, 1],
    ['The horse and cart in the street', PAIR, 1],
    ['Horse and carriage', 'The horse and carriage', 1],
    ['Horse-drawn cart', 'The cart outside the bank', 1],
    ['Hay cart pulled by a donkey', 'The hay cart in the lane', 0.8],
    ['Ox cart', 'The ox cart', 0.85],
    ['Donkey with a load on its back', 'The donkey on the path', 0.8],
  ])('%s is one drawing, whole and as tall as its animal, and the note has its own words', (object, shows, size) => {
    const name = object.replace(/^The | in the street$| on its back$/g, '');
    for (const shot of [at('SH001', [object], [shows]), at('SH001', [object], [], {}, nobody)]) {
      const p = plan([shot]);
      const made = { name, description: `a single ${name}`, sizeVsPerson: size, large: true };
      expect(p.props).toEqual([expect.objectContaining(made)]);
      expect(added(p)).toEqual([expect.stringContaining(`the storyboard has "${name}" in SH001, and the plan had no`)]);
    }
  });

  it.each([
    ['Horse and cart', 'Hay cart', 'a wooden cart of hay drawn by a brown horse'],
    ['Horse and cart', 'Horse-drawn cart', 'an old cart with two big wheels'],
    ['Horse and cart', 'The farmer', HARNESSED],
    ['Horse-drawn cart', 'Horse and cart', HARNESSED],
    ['Horse', 'Horse and cart', HARNESSED],
  ])("%s is the plan's %s, %s: nothing is added", (object, name, description) => {
    const p = plan([at('SH001', [object], [PAIR])], [row('it', name, description)]);
    expect(bare(p)).toEqual(['it']);
    expect(p.props[0]).toMatchObject({ sizeVsPerson: 1, large: true });
  });

  it.each([
    ['Cart', 'Horse and cart', HARNESSED],
    ['Horse and cart', 'Wagon', 'a wooden wagon drawn by a black pony'],
  ])("%s may be the plan's %s, %s: it is taken for it, and a note says so", (object, name, description) => {
    const p = plan([at('SH001', [object], [PAIR])], [row('it', name, description)]);
    expect(bare(p)).toEqual(['it']);
    expect(p.notes).toContain(`no prop added for "${object}" (SH001): the plan's "${name}" is taken for it`);
  });

  it.each([
    // Half of the pair is not the pair, and another pair is another.
    ['Horse and cart', 'Horse', 'a brown horse'],
    ['Horse and cart', 'Cart', 'a small wooden cart'],
    ['Horse-drawn cart', 'Cart', 'a small wooden cart'],
    ['Horse and cart', 'Ox cart', 'a cart pulled by two oxen'],
    ["The baker's horse and cart", "The milkman's horse and cart", HARNESSED],
    ['Luggage cart', 'Horse and cart', HARNESSED],
    ['Police horse', 'Horse and cart', HARNESSED],
  ])('%s is not the plan\'s %s, %s, and is drawn as well', (object, name, description) => {
    const shot = at('SH001', [object], [`${PAIR}, the luggage cart and the police horse`]);
    expect(plan([shot], [row('it', name, description)]).props).toHaveLength(2);
  });

  it('a shot of the cart alone and one of the pair, in either order, are one drawing', () => {
    const [cart, pair] = [at('SH001', ['Cart'], ['The cart']), at('SH002', ['Horse and cart'], [PAIR])];
    for (const shots of [[cart, pair], [pair, cart]]) {
      const p = plan(shots);
      expect(p.props.map((x) => x.name)).toEqual(['Horse and cart']);
      expect(added(p)).toHaveLength(1);
      expect(added(p)[0]).toContain('"Horse and cart" and "Cart" in SH00');
    }
  });

  it("a place has the pair only where its words have both, and the storyboard's own words may tell of the animal", () => {
    const shown = (description: string) =>
      plan([at('SH001', ['Horse and cart'], [PAIR], { environment: { subjectKey: null, description } })]).props.length;
    expect(shown('a street with a horse and cart')).toBe(0);
    expect(shown('a street with a horse at a trough')).toBe(1);
    expect(shown('a street with a cart')).toBe(1);
    const cart = subject('V1', { name: 'The milk cart', kind: 'VEHICLE', description: 'a cart pulled by a grey horse' });
    const p = plan([at('SH001', ['Milk cart'], ['The milk cart'])], [], { subjects: [CLERK, cart] });
    expect(p.props).toEqual([
      expect.objectContaining({ description: 'a single Milk cart, pulled by a grey horse', sizeVsPerson: 1 }),
    ]);
    const pair = subject('V1', { name: 'Horse and cart', kind: 'VEHICLE', description: 'a brown horse pulling a cart' });
    const own = plan([at('SH001', ['Horse and cart'], [PAIR])], [], { subjects: [CLERK, pair] });
    expect(own.props.map((x) => x.name)).toEqual(['Horse and cart']);
  });

  it("the art director's own pair is as tall as its animal in a new story; story 1's plan is as it was", () => {
    const props = [row('it', 'Hay cart', 'a wooden cart of hay pulled by a grey donkey', { sizeVsPerson: 0.6 })];
    const p = plan([at('SH001', [], [])], props);
    expect(p.props[0]).toMatchObject({ sizeVsPerson: 0.8, large: true });
    expect(p.notes).toContain(
      `prop "it-${TAG}" is a donkey with its cart: 0.8 of a person's height (not 0.6), on the floor behind the people`,
    );
    const old = { cast: empty };
    expect(plan([at('SH001', [], [])], props, old).props[0]).toMatchObject({ sizeVsPerson: 0.6 });
    for (const [object, size] of [['Horse-drawn cart', 0.6], ['Horse and cart', 1], ['Hammer and chisel', 0.2]]) {
      const was = plan([at('SH001', [object as string], [], {}, nobody)], [], old);
      expect(was.props).toEqual([expect.objectContaining({ name: object, sizeVsPerson: size })]);
    }
  });

  it.each([
    ['Hammer and chisel', ['Hammer', 'chisel']],
    ['Crowbar and torch', ['Crowbar', 'torch']],
    ['A crowbar and a torch on the bench', ['crowbar', 'torch']],
    ['Crowbar on the bench and a torch', ['Crowbar', 'torch']],
    ['Letter and envelope', ['Letter', 'envelope']],
    ['Crowbar, torch and rope', ['Crowbar', 'torch', 'rope']],
    ['Crowbar, a torch, two ropes and a sack', ['Crowbar', 'torch', 'two ropes', 'sack']],
    ['Barrel and horse and cart', ['Barrel', 'horse and cart']],
    // Made to be used as one, and drawn so.
    ['Bow and arrow', ['Bow and arrow']],
    ['A cup and saucer on the table', ['cup and saucer']],
    ['Salt and pepper shakers', ['Salt and pepper shakers']],
    ['Toy horse and cart on the shelf', ['Toy horse and cart']],
    ['Horse and cart sign over the door', ['Horse and cart sign']],
    // One thing after all: what describes it, what is said of it, and a maker's name.
    ['Black and white photograph on the wall', ['Black and white photograph']],
    ['Safe and wide open', ['Safe']],
    ['Painting and its frame', ['Painting']],
    ['Sledgehammer on the seat, its head wet and dusty', ['Sledgehammer']],
    ['Getaway car, engine running and doors open', ['Getaway car']],
    ['Smith and Wesson revolver', ['Smith and Wesson revolver']],
    ['Lost and found box', ['Lost and found box']],
    ['Police blue and white tape', ['Police blue and white tape']],
    ['Bag of cash and jewels', ['Bag of cash and jewels']],
    ['Safe with a dial and a handle', ['Safe with a dial and a handle']],
    ['Photograph of the manager and his wife', ['Photograph of the manager and his wife']],
    ['Photograph of the vault and the manager', ['Photograph of the vault and the manager']],
    ['Key of the safe and the crowbar', ['Key of the safe', 'crowbar']],
    ['Sacks of cash by the wall', ['Sacks of cash']],
  ])('%s names: %j', (object, names) => {
    expect(thingsNamed(object)).toEqual(names);
    expect(thingNamed(object)).toBe(names[0]);
  });

  it.each([
    ['Hammer and chisel', 'He opens the box with the hammer and chisel', ['Hammer', 'chisel']],
    ['Safe and dynamite', 'The safe and the dynamite', ['Safe', 'dynamite']],
    ['Crowbar and torch', 'The torch in his hand', ['Crowbar', 'torch']],
    ['Letter and envelope', 'The letter', ['Letter', 'envelope']],
  ])('%s, "%s": both are drawn, and each note has the words of the storyboard', (object, shows, names) => {
    for (const shot of [at('SH001', [object], [shows]), at('SH001', [object], [], {}, nobody)]) {
      const p = plan([shot]);
      expect(p.props.map((x) => x.name)).toEqual(names);
      for (const [i, n] of names.entries()) {
        const said = `the storyboard has "${object}" in SH001, and the plan had no drawing of "${n}"`;
        expect(added(p)[i]).toContain(said);
      }
    }
    // A plan that draws both in one picture has both of them.
    expect(plan([at('SH001', [object], [shows])], [row('both', object)]).props).toHaveLength(1);
    // What the plan draws is not drawn again; the other one is.
    const half = plan([at('SH001', [object], [shows])], [row('one', names[0]!)]);
    expect(half.props.map((x) => x.name)).toEqual(names);
    expect(added(half)).toHaveLength(1);
  });

  it('what is no thing to draw in a pair is named in a note, and never lost in silence', () => {
    const said = (object: string, o: Partial<ShotInput> = {}) => {
      const p = plan([at('SH001', [object], o.subjects ? [] : [`The ${object}`], {}, o)]);
      return [p.props.map((x) => x.name), p.notes.find((n) => n.startsWith('not drawn by code'))];
    };
    const no = 'not drawn by code (writing, a graphic, a person, furniture or a part of its place): ';
    for (const o of [{}, nobody]) {
      expect(said('Horse and rider', o)).toEqual([['Horse'], `${no}"rider" of "Horse and rider" (SH001)`]);
      expect(said('Safe and manager', o)).toEqual([['Safe'], `${no}"manager" of "Safe and manager" (SH001)`]);
      expect(said('Crowbar and broken window', o)).toEqual([
        ['Crowbar'],
        `${no}"broken window" of "Crowbar and broken window" (SH001)`,
      ]);
    }
  });

  it('the plan\'s drawing of either half, or of the pair under another name, is found for its shot', () => {
    const props = [{ key: 'c', name: 'Chisel', description: 'a steel chisel', reuse: false, sizeVsPerson: 0.2 }];
    expect(plannedThing({ props }, 'Hammer and chisel')?.key).toBe('c');
    const cart = [{ ...props[0]!, name: 'Hay cart', description: 'a cart of hay drawn by a horse' }];
    expect(plannedThing({ props: cart }, 'Horse and cart')?.key).toBe('c');
    expect(plannedThing({ props: [{ ...cart[0]!, description: 'a cart of hay' }] }, 'Horse and cart')).toBeUndefined();
  });

  it('a place where an animal in harness stands is asked for wide, as one with a vehicle is', () => {
    const place = { key: 'lane', name: 'Lane', description: 'a lane between two hedges', reuse: false, shots: ['SH001'] };
    const wide = (object: string) => plan([at('SH001', [object], [])], [], {}, [place]).sets[0]!.view;
    expect(wide('Horse and cart')).toBe('WIDE');
    expect(wide('Horse')).toBeUndefined();
  });
});
