import { sayWhatGuide } from '@docengine/channel';
import { ChannelStyleGuideContent, NewChannelGuideContent, historyEconomicsGuide } from '@docengine/core';
import { ALL_MOCK, createProviders } from '@docengine/providers';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { afterSetPrompt, SAME_PLACE_AGAIN, setPrompt } from '../cast/prompts.ts';
import { SAME_PLACE_MIN, placeLikeness, samePlaceChecks } from '../cast/same-place.ts';
import { promptStyleOf } from '../cast/service.ts';
import { INFORMATION_CHECKS } from '../sfx/checks.ts';
import { afterSetNeeds, estimateRender } from './estimate.ts';
import type { RenderInputs } from './inputs.ts';
import { placeOfSet } from './place.ts';
import { castKeyOf, checkNewCast, placeOfAfter, setNeedOf } from './plan.ts';
import { afterNote, planBrief } from './prompts.ts';
import type { ChoreographyOutput } from './schemas.ts';
import { AFTER_SETS_MAX, afterDepthOf, afterSetsHeard, alreadySo, changesHeard, inAfterSets, outOfAfterSets, placeRootOf, placesAfter, stateCheck, withAfterPictures } from './state.ts';
import { spritePath, type CastIndex, type CastPlan, type ShotInput, type StageWord } from './types.ts';

/**
 * STATE-1 (KI-836, SW-097). Story 1's robbers smash the glass of the depot's roof pyramid and blow its steel doors, and
 * every later shot of the roof and the depot showed them whole: a set is one picture of a place. A place the narration
 * changes for good is now staged, from the change on, in another picture of it painted from its own picture with only
 * that change; the detector reads the narration strictly (never a legend, a question, a change only meant, or another
 * sense of the word), for any story.
 */

const MS = 4000;
const shotsOf = (n: number): ShotInput[] => Array.from({ length: n }, (_, k) => ({ key: `SH${k + 1}`, startMs: k * MS, endMs: (k + 1) * MS }) as ShotInput);
/** The narration over each shot, its words spread evenly over it. */
const narration = (over: Record<string, string>, shots: readonly ShotInput[]): StageWord[] =>
  shots.flatMap((s) => {
    const ws = (over[s.key] ?? '').split(/\s+/).filter(Boolean);
    const d = (s.endMs - s.startMs) / Math.max(1, ws.length);
    return ws.map((w, k) => ({ id: `${s.key}-${k}`, text: w.replace(/[^\w'’-]/g, ''), written: w, startMs: s.startMs + d * k, endMs: s.startMs + d * (k + 1) }));
  });
const say = (text: string) => narration({ SH1: text }, shotsOf(1));
const heard = (text: string, description: string) => changesHeard(say(text), description).map((c) => `${c.state}: ${c.parts.join(' + ')}`);
const planOf = (sets: { key: string; name?: string; description: string; shots: string[] }[]): CastPlan => ({ source: 'ai', period: 'today', characters: [], props: [], sets: sets.map((s) => ({ name: s.key, reuse: true, ...s })), notes: [] });
const empty: CastIndex = { characters: [], props: [], sets: [] };

// Story 1's roof and depot, as its art director described them.
const ROOF = 'a flat depot roof at night with a glass pyramid skylight and two beacons';
const DEPOT = 'a cash depot cut away like a doll house: the counting centre with a steel door, a bulletproof office window and the cash cage';

describe('the lasting changes the narration tells of (changesHeard)', () => {
  it("finds story 1's three: the roof glass broken, the depot's doors and office window blown open, the cage forced", () => {
    const glass = changesHeard(say('About half a dozen swings later the glass gives way and a ladder goes twenty feet down to a fifth-floor balcony'), ROOF);
    expect(glass).toEqual([{ state: 'broken', parts: ['glass'], heads: ['glass'], share: 8 / 21 }]);
    expect(heard('Inside, the explosives finally turn up. They blow a steel door, more doors and a bulletproof office window.', DEPOT)).toEqual(['blown open: steel doors + bulletproof office window']);
    expect(heard('Then the robbers cut through the cage locks with a chainsaw.', DEPOT)).toEqual(['forced open: cage']);
  });

  it('finds a change to any place, in any story, told in any of its usual ways', () => {
    const PLACE = 'a stone temple with a wooden door, a glass window, a tall tower, a barn, a gate, a stone wall, a bridge and the vault';
    const cases: [string, string[]][] = [
      ['The glass shattered and the door blew open.', ['broken: glass', 'blown open: door']],
      ['They smashed the window with a hammer.', ['broken: window']],
      ['The robbers broke down the door.', ['forced open: door']],
      ['The robbers broke the door down.', ['forced open: door']],
      ['They forced the door open.', ['forced open: door']],
      ['They kicked the gate in.', ['forced open: gate']],
      ['They forced open the gate.', ['forced open: gate']],
      ['The door burst open.', ['forced open: door']],
      ['The tower collapsed in 1902.', ['collapsed: tower']],
      ['The bridge fell down.', ['collapsed: bridge']],
      ['Invaders set fire to the barn.', ['burnt: barn']],
      ['They set the barn on fire.', ['burnt: barn']],
      ['Fire gutted the temple.', ['burnt: temple']],
      ['The river flooded the temple.', ['flooded: temple']],
      ['Soldiers tore down the wall and burned the gate.', ['torn down: wall', 'burnt: gate']],
      ['The soldiers breached the wall.', ['broken: wall']],
      ['An earthquake destroyed the temple in 1755.', ['in ruins: temple']],
      ['The tower was destroyed and the bridge collapsed.', ['in ruins: tower', 'collapsed: bridge']],
      ['The window was smashed.', ['broken: window']],
      ['The window broke.', ['broken: window']],
      ['The doors were blown off their hinges.', ['blown open: doors']],
      ['They blew a hole in the wall.', ['blown open: wall']],
      ['They blasted their way through the wall.', ['blown open: wall']],
      ['Somebody smashed the window and they ran.', ['broken: window']],
      // What it was done to, never what stood near the one who did it; the part as the set names it, no more.
      ['At the gate, a guard smashed the window.', ['broken: window']],
      ['At the gate, guards smashed windows.', ['broken: windows']],
      ['They smashed the old glass window.', ['broken: glass window']],
    ];
    for (const [text, want] of cases) expect([text, heard(text, PLACE)]).toEqual([text, want]);
  });

  it('never a change only told of, asked, meant or undone, a thing as it already is, a change to people, or another sense of the word', () => {
    const PLACE = 'a stone temple with a wooden door, a glass window, a tall tower, a barn, a gate, a stone wall, a bridge and the vault';
    for (const text of [
      // Negated, tried, meant.
      'They never broke the window.',
      'They tried to force open the gate.',
      'They would blow the vault.',
      'The plan was to blow the vault.',
      'They almost smashed the window.',
      // Hearsay: story 1's legend ("the story goes that they blew the skylight") is told, then shown wrong.
      'The story goes that they blew the vault with explosives.',
      'Legend has it that the monks burned the temple.',
      'Supposedly the tower collapsed in a storm.',
      'The vault, they say, was blown open.',
      'It is said the bridge was destroyed.',
      // Asked.
      'Did they really blow the vault?',
      // A thing as it is, not a change heard.
      'They climbed in through a broken window.',
      'The burnt barn still stands.',
      // Done to people.
      'Police blasted them with a water cannon at the gate.',
      'By the gate, police blasted them with tear gas.',
      // Done to a thing the set does not name: never to what stood by the one who did it.
      'The guard by the door smashed a bottle.',
      'The news destroyed him.',
      // Another sense of the word.
      'Then they break the news to the guard at the door.',
      'The guard at the door broke down in tears.',
      'He blew the whistle at the gate.',
      'The guard blew his whistle and the gate swung shut.',
      'The wind blew through the window.',
      'The thieves broke into the vault.',
      'The car smashed into the wall.',
      'He smashed his way into the vault.',
      'Firefighters burst through the door.',
      'They broke their promise at the gate.',
      'The bells broke the silence of the temple.',
      // A pronoun for the thing: what "it" is is not guessed.
      'They smashed it.',
    ]) expect([text, heard(text, PLACE)]).toEqual([text, []]);
  });

  it("only the parts the set's own words name: a door the place has not, the place's floor in another clause", () => {
    expect(heard('They smashed the window.', 'a flat roof with a glass pyramid')).toEqual([]);
    // "the glass gives way" over a roof that names no glass, and a floor named after "to" (where they went, not what broke).
    expect(heard('The glass gives way and a ladder goes down to the floor.', 'a flat roof with a skylight and a concrete floor')).toEqual([]);
  });

  it('alreadySo: a set already painted as it is after ("a broken glass pyramid") is not changed again', () => {
    expect(alreadySo('a roof with a broken glass pyramid', 'broken', 'glass')).toBe(true);
    expect(alreadySo('the pyramid glass, smashed to pieces', 'broken', 'glass')).toBe(true);
    expect(alreadySo('a depot with its steel doors blown off', 'blown open', 'door')).toBe(true);
    expect(alreadySo('a roof with a glass pyramid', 'broken', 'glass')).toBe(false);
    // The word of the state too far from the part's is of something else.
    expect(alreadySo('broken chairs by the far wall and then the glass of the roof', 'broken', 'glass')).toBe(false);
  });
});

/** Story 1 in small: the roof (its glass broken), the depot (its doors blown, then its cage forced). */
function story(over: Record<string, string> = {}) {
  const shots = shotsOf(6);
  const words = narration(
    {
      SH1: 'The robbers climb onto the depot roof with a sledgehammer.',
      SH2: 'Six swings later the glass gives way and a ladder goes twenty feet down.',
      SH3: 'Inside, the robbers find the counting centre.',
      SH4: 'Up top, a lookout waits by the hole.',
      SH5: 'Then they blow the steel door and the office window.',
      SH6: 'They cut through the cage with a chainsaw.',
      ...over,
    },
    shots,
  );
  const plan = planOf([
    { key: 'roof', name: 'Depot roof', description: ROOF, shots: ['SH1', 'SH2', 'SH4'] },
    { key: 'depot', name: 'Counting centre', description: DEPOT, shots: ['SH3', 'SH5', 'SH6'] },
  ]);
  return { shots, words, plan };
}
const ROOF_AFTER = castKeyOf('roof after glass broken');
const DEPOT_AFTER = castKeyOf('depot after door window blown open');
const DEPOT_AFTER_2 = castKeyOf(`${DEPOT_AFTER} after cage forced open`);
const shotsIn = (plan: CastPlan) => Object.fromEntries(plan.sets.map((s) => [s.key, s.shots]));

describe('a place as the story left it (placesAfter)', () => {
  it('stages each shot from the change on in another picture of the place, painted from the one before with only the change', () => {
    const { shots, words, plan } = story();
    const r = placesAfter(plan, shots, words);
    expect(shotsIn(r.plan)).toEqual({ roof: ['SH1'], depot: ['SH3'], [ROOF_AFTER]: ['SH2', 'SH4'], [DEPOT_AFTER]: ['SH5'], [DEPOT_AFTER_2]: ['SH6'] });
    expect([...r.moved]).toEqual([
      ['SH2', ROOF_AFTER],
      ['SH4', ROOF_AFTER],
      ['SH5', DEPOT_AFTER],
      ['SH6', DEPOT_AFTER_2],
    ]);
    // A later change makes another after set from the last one; each says what is changed since the one before.
    expect([...r.after]).toEqual([
      [ROOF_AFTER, { of: 'roof', change: 'its glass broken' }],
      [DEPOT_AFTER, { of: 'depot', change: 'its steel door and office window blown open' }],
      [DEPOT_AFTER_2, { of: DEPOT_AFTER, change: 'its cage forced open' }],
    ]);
    // Its words: the place's own and every change to it so far; it is to be painted (no library picture has it).
    const last = r.plan.sets.find((s) => s.key === DEPOT_AFTER_2)!;
    expect(last).toMatchObject({
      name: 'Counting centre (after: its steel door and office window blown open; its cage forced open)',
      description: `${DEPOT}; as it is after: its steel door and office window blown open; its cage forced open`,
      reuse: false,
      after: { of: DEPOT_AFTER, change: 'its cage forced open' },
    });
    expect(r.changes.map((c) => `${c.shot} ${c.set} ${c.state}`)).toEqual(['SH2 roof broken', 'SH5 depot blown open', `SH6 ${DEPOT_AFTER} forced open`]);
    expect(r.left).toEqual([]);
    expect(r.shownBefore).toEqual([]);
    expect(r.notes).toContain(`SH2: its glass broken (roof): SH2, SH4 are staged in ${ROOF_AFTER}, the same place as it is after, painted from its picture (KI-836)`);
    expect(stateCheck(r)).toEqual({ name: 'state', ok: true, detail: '3 lasting change(s) to a place heard; 3 shown, in 3 picture(s) of the place as it is after (4 shot(s) staged in them); 0 shot(s) after a change left in the place as it was' });
  });

  it('settled again, the plan comes back as it was: no change heard twice, nothing moved, nothing more made', () => {
    const { shots, words, plan } = story();
    const r = placesAfter(plan, shots, words);
    const again = placesAfter(r.plan, shots, words);
    expect(again.plan).toEqual(r.plan);
    expect(again.moved.size).toBe(0);
    expect(again.changes).toEqual([]);
    expect([...again.after]).toEqual([...r.after]);
  });

  it('a place with no change, or a change to a part its picture does not have, is left as it is', () => {
    const { shots, words, plan } = story({ SH2: 'Six swings later the hatch gives way.', SH5: 'They wait.', SH6: 'They wait some more.' });
    const r = placesAfter(plan, shots, words);
    expect(r.plan).toBe(plan);
    expect(r.after.size).toBe(0);
    expect(r.changes).toEqual([]);
  });

  it('a part already changed, told of again later, is not changed again: only what is new is', () => {
    const { shots, words, plan } = story({ SH5: 'Then they blow the steel door and the bulletproof office window.', SH6: 'They cut through the cage once the steel door was blown.' });
    expect(shotsIn(placesAfter(plan, shots, words).plan)).toEqual({ roof: ['SH1'], depot: ['SH3'], [ROOF_AFTER]: ['SH2', 'SH4'], [DEPOT_AFTER]: ['SH5'], [DEPOT_AFTER_2]: ['SH6'] });
  });

  it('a set whose own words already say the part is so (painted as it is after) is not painted again', () => {
    const { shots, words } = story({ SH5: 'They wait.', SH6: 'They wait some more.' });
    const plan = planOf([
      { key: 'roof', name: 'Depot roof', description: 'a flat depot roof at night with a broken glass pyramid skylight and two beacons', shots: ['SH1', 'SH2', 'SH4'] },
      { key: 'depot', name: 'Counting centre', description: DEPOT, shots: ['SH3', 'SH5', 'SH6'] },
    ]);
    const r = placesAfter(plan, shots, words);
    expect(r.plan).toBe(plan);
    expect(r.after.size).toBe(0);
  });

  it('the shot of the change: shown done where the change is heard in its first half and the place was shown before it', () => {
    // Heard late in its shot: the shot shows the place as it was, the next shot of the place as it is after.
    const late = story({ SH2: 'Down below nobody hears a thing as the glass gives way.' });
    expect(shotsIn(placesAfter(late.plan, late.shots, late.words).plan)[ROOF_AFTER]).toEqual(['SH4']);
    // Heard early over the place's first shot: its picture as it was is shown there (it is shown nowhere else).
    const first = story({ SH1: 'The glass gives way under the first swing.', SH2: 'Down they go.' });
    const r = placesAfter(first.plan, first.shots, first.words);
    expect(shotsIn(r.plan)).toMatchObject({ roof: ['SH1'], [ROOF_AFTER]: ['SH2', 'SH4'] });
    // A change over a place's last shot changes nothing seen.
    const lastShot = story({ SH2: 'Nothing yet.', SH4: 'At last the glass gives way.' });
    expect(placesAfter(lastShot.plan, lastShot.shots, lastShot.words).after.has(ROOF_AFTER)).toBe(false);
  });

  it('an after set a library already has is reused, not painted again', () => {
    const { shots, words, plan } = story();
    const r = placesAfter(plan, shots, words, { sets: [{ key: ROOF_AFTER, name: 'Depot roof (after: its glass broken)', description: '' }] });
    expect(r.plan.sets.find((s) => s.key === ROOF_AFTER)!.reuse).toBe(true);
    expect(r.plan.sets.find((s) => s.key === DEPOT_AFTER)!.reuse).toBe(false);
  });

  it('one that cannot be had leaves its shots in the place as it was, said so and counted', () => {
    const { shots, words, plan } = story();
    const r = placesAfter(plan, shots, words, null, new Set([ROOF_AFTER]));
    expect(r.after.has(ROOF_AFTER)).toBe(false);
    expect(shotsIn(r.plan)).toMatchObject({ roof: ['SH1', 'SH2', 'SH4'] });
    expect(r.left.map((c) => c.shot)).toEqual(['SH2']);
    expect(r.shownBefore).toEqual(['SH2', 'SH4']);
    expect(r.notes).toContain('SH2: its glass broken (roof); its picture as it is after could not be had, so SH2, SH4 show the place as it was (KI-836)');
    // The depot's changes are made all the same.
    expect(r.after.has(DEPOT_AFTER_2)).toBe(true);
    const check = stateCheck(r);
    expect(check.ok).toBe(false);
    expect(check.detail).toBe('3 lasting change(s) to a place heard; 2 shown, in 2 picture(s) of the place as it is after (2 shot(s) staged in them); 2 shot(s) after a change left in the place as it was: SH2, SH4');
  });

  it(`at most ${AFTER_SETS_MAX} a render, those the plan already has counted: the rest are left as they were, and said so`, () => {
    const shots = shotsOf(12);
    const over: Record<string, string> = {};
    const sets = Array.from({ length: 6 }, (_, k) => {
      over[`SH${2 * k + 1}`] = 'Rioters smashed the door.';
      return { key: `place-${k + 1}`, description: `a hall with a door, number ${k + 1}`, shots: [`SH${2 * k + 1}`, `SH${2 * k + 2}`] };
    });
    const words = narration(over, shots);
    const r = placesAfter(planOf(sets), shots, words);
    expect(r.after.size).toBe(AFTER_SETS_MAX);
    expect(r.left.map((c) => c.shot)).toEqual(['SH9', 'SH11']);
    expect(r.shownBefore).toEqual(['SH10', 'SH12']);
    expect(r.notes).toContain(`SH9: its door broken (place-5); this render has made its ${AFTER_SETS_MAX} pictures of places as they are after, so SH10 shows the place as it was (KI-836)`);
    // Settled again, the plan's own after sets count: none more is made, and the same are left.
    const again = placesAfter(r.plan, shots, words);
    expect(again.plan).toEqual(r.plan);
    expect(again.shownBefore).toEqual(['SH10', 'SH12']);
  });
});

describe('the staging of a place as the story left it', () => {
  const { shots, words, plan } = story();
  const r = placesAfter(plan, shots, words);
  const answer = (scenes: { shotKey: string; set: string | null }[]) => ({ scenes, newCast: { characters: [], poses: [], props: [], sets: [] } }) as unknown as ChoreographyOutput;

  it("inAfterSets: a scene in its place (any picture of it) is staged in the plan's picture for its shot; one put elsewhere is left", () => {
    const out = answer([
      { shotKey: 'SH2', set: 'roof' },
      { shotKey: 'SH4', set: 'depot' },
      { shotKey: 'SH6', set: DEPOT_AFTER },
      { shotKey: 'SH1', set: 'roof' },
      // Before the change, never in the picture after it (a re-staging may name any set it was briefed on).
      { shotKey: 'SH3', set: DEPOT_AFTER_2 },
    ]);
    expect(inAfterSets(out, r).scenes.map((s) => s.set)).toEqual([ROOF_AFTER, 'depot', DEPOT_AFTER_2, 'roof', 'depot']);
    // Nothing to move: the answer itself.
    const unmoved = answer([{ shotKey: 'SH1', set: 'roof' }]);
    expect(inAfterSets(unmoved, r)).toBe(unmoved);
    expect(inAfterSets(null, r)).toBeNull();
  });

  it('outOfAfterSets: an answer asked with after sets is staged in the places they began as (they are made again from the plan settled)', () => {
    const out = answer([
      { shotKey: 'SH2', set: ROOF_AFTER },
      { shotKey: 'SH6', set: DEPOT_AFTER_2 },
      { shotKey: 'SH3', set: null },
    ]);
    expect(outOfAfterSets(out, r.after).scenes.map((s) => s.set)).toEqual(['roof', 'depot', null]);
    const plain = answer([{ shotKey: 'SH1', set: 'roof' }]);
    expect(outOfAfterSets(plain, r.after)).toBe(plain);
    // And back again.
    expect(inAfterSets(outOfAfterSets(out, r.after), r).scenes.map((s) => s.set)).toEqual([ROOF_AFTER, DEPOT_AFTER_2, null]);
  });

  it('afterDepthOf and placeRootOf: the earlier picture is painted first, and is the place', () => {
    expect([afterDepthOf('depot', r.after), afterDepthOf(DEPOT_AFTER, r.after), afterDepthOf(DEPOT_AFTER_2, r.after)]).toEqual([0, 1, 2]);
    expect(placeRootOf(DEPOT_AFTER_2, r.after)).toBe('depot');
    expect(placeRootOf('roof', r.after)).toBe('roof');
  });

  it("withAfterPictures: what the place's first picture has (its own vehicles parked there, KI-803) its later pictures have", () => {
    const parked = new Map([[spritePath.set('roof'), ['getaway-helicopter']]]);
    const out = withAfterPictures(parked, r.after, spritePath.set)!;
    expect(out.get(spritePath.set(ROOF_AFTER))).toEqual(['getaway-helicopter']);
    expect(out.has(spritePath.set(DEPOT_AFTER))).toBe(false);
    // A later picture of a later picture: what the place's first picture has.
    const depot = withAfterPictures(new Map([[spritePath.set('depot'), ['van']]]), r.after, spritePath.set)!;
    expect([depot.get(spritePath.set(DEPOT_AFTER)), depot.get(spritePath.set(DEPOT_AFTER_2))]).toEqual([['van'], ['van']]);
    expect(withAfterPictures(undefined, r.after, spritePath.set)).toBeUndefined();
    expect(withAfterPictures(parked, new Map(), spritePath.set)).toBe(parked);
  });

  it('a scene in an after set is staged as its place: the stage takes its first picture as the place (who stood where, the camera)', () => {
    expect(placeOfAfter(r.plan, DEPOT_AFTER_2)).toEqual({ place: spritePath.set('depot') });
    expect(placeOfAfter(r.plan, ROOF_AFTER)).toEqual({ place: spritePath.set('roof') });
    expect(placeOfAfter(r.plan, 'roof')).toEqual({});
    expect(placeOfAfter(null, ROOF_AFTER)).toEqual({});
    expect(placeOfSet({ background: spritePath.set(ROOF_AFTER), place: spritePath.set('roof') })).toBe(spritePath.set('roof'));
    expect(placeOfSet({ background: spritePath.set(ROOF_AFTER), place: spritePath.set('roof'), floor: 'upper' })).toBe(placeOfSet({ background: spritePath.set('roof'), floor: 'upper' }));
    expect(placeOfSet({ background: spritePath.set('roof') })).toBe(spritePath.set('roof'));
  });

  it('the choreographer is told an after set is the same place as the story left it', () => {
    const set = r.plan.sets.find((s) => s.key === DEPOT_AFTER_2)!;
    expect(afterNote(set)).toBe(` — THE SAME PLACE AS set ${DEPOT_AFTER}, AS THE STORY LEFT IT: its cage forced open. Its people stand where they stood there; stage it as it is now`);
    expect(afterNote(r.plan.sets.find((s) => s.key === 'depot')!)).toBe('');
    expect(planBrief(r.plan, empty)).toContain(`(shots SH6)${afterNote(set)}`);
  });

  it('the cast asked for carries the place it is painted from and the change', () => {
    expect(setNeedOf({ key: 'SH6' } as ShotInput, r.plan).spec).toMatchObject({ key: DEPOT_AFTER_2, after: { of: DEPOT_AFTER, change: 'its cage forced open' } });
    expect(setNeedOf({ key: 'SH3' } as ShotInput, r.plan).spec).not.toHaveProperty('after');
    const req = checkNewCast({ characters: [], poses: [], props: [], sets: [] }, { subjects: [], cast: empty, plan: r.plan }, []);
    expect(req.sets.get(ROOF_AFTER)!.spec).toMatchObject({ after: { of: 'roof', change: 'its glass broken' } });
    expect(req.sets.has('roof')).toBe(false);
  });

  it("the render's report counts it (information, not a fault of the video)", () => {
    expect(INFORMATION_CHECKS).toContain('state');
  });
});

describe('an after set is painted from its place as it was (cast)', () => {
  const sayWhat = { content: ChannelStyleGuideContent.parse(NewChannelGuideContent.parse(sayWhatGuide())) };
  const style = promptStyleOf(sayWhat, true);

  it('told to paint the reference again, changed only so, never told the reference is another place', () => {
    const p = afterSetPrompt(style, ROOF, 'its glass broken');
    // Its light is the reference picture's (under flat light the words of the light are the renderer's tint).
    expect(p.prompt.startsWith(`background scene of ONE place: a flat depot roof with a glass pyramid skylight and two beacons. ${SAME_PLACE_AGAIN}, changed ONLY so: its glass broken. Show the change plainly`)).toBe(true);
    expect(p.prompt).toContain("Drawn in the reference's own drawing style: simple flat background");
    expect(p.prompt).not.toMatch(/DIFFERENT place|ONLY for its drawing style/);
    expect(p.prompt).toMatch(/no characters, no people, no text/);
    expect(p.negativePrompt).toBe(setPrompt(style, ROOF).negativePrompt);
  });

  /** A room: walls, a floor, a door, a window, a lamp. */
  const W = 960;
  const H = 540;
  const svg = async (body: string) => new Uint8Array(await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${body}</svg>`)).png().toBuffer());
  const ROOM = `<rect width="${W}" height="${H}" fill="#c9b48a"/><rect y="380" width="${W}" height="160" fill="#6b4f3a"/><rect x="80" y="120" width="180" height="260" fill="#3a3a3a"/><rect x="420" y="80" width="220" height="140" fill="#9fd3e6"/><rect x="700" y="250" width="160" height="130" fill="#8a2f2f"/><circle cx="530" cy="300" r="40" fill="#f0e0a0"/>`;

  it('the same place passes its likeness check: itself, its door blown and its window broken, regraded', async () => {
    const room = await svg(ROOM);
    expect(await placeLikeness(room, room)).toBe(1);
    const blown = await svg(`${ROOM}<rect x="80" y="120" width="180" height="260" fill="#111"/><polygon points="420,80 640,80 560,220 470,200" fill="#20303a"/>`);
    expect(await samePlaceChecks(blown, room)).toEqual({ likeness: expect.any(Number), problems: [] });
    expect(await placeLikeness(blown, room)).toBeGreaterThanOrEqual(SAME_PLACE_MIN);
    const regraded = new Uint8Array(await sharp(room).modulate({ brightness: 0.6, saturation: 0.5 }).png().toBuffer());
    expect(await placeLikeness(regraded, room)).toBeGreaterThanOrEqual(0.95);
  });

  it('a picture painted afresh (another view, another layout) fails it, and is told to paint the very same place', async () => {
    const room = await svg(ROOM);
    const other = await svg(`<rect width="${W}" height="${H}" fill="#3d5a80"/><rect x="600" y="60" width="300" height="420" fill="#e0c068"/><rect x="40" y="300" width="400" height="200" fill="#98c1d9"/><circle cx="250" cy="150" r="90" fill="#ee6c4d"/>`);
    const check = await samePlaceChecks(other, room);
    expect(check.likeness).toBeLessThan(SAME_PLACE_MIN);
    expect(check.problems).toEqual([expect.stringMatching(/^the picture is not the place in the reference picture \(likeness -?\d\.\d\d, at least 0\.5 wanted\): paint the very same view, layout, colours and light again, changed only as told$/)]);
  });
});

describe('the estimate counts the pictures of places as the story left them', () => {
  const sayWhat = ChannelStyleGuideContent.parse(NewChannelGuideContent.parse(sayWhatGuide()));
  it(`one for each shot a lasting change to a place is heard over, at most ${AFTER_SETS_MAX}; none on a channel that stages none`, () => {
    const { shots, words } = story();
    expect(afterSetsHeard(shots, words)).toBe(3);
    const quiet = story({ SH2: 'They wait.', SH5: 'They wait.', SH6: 'They wait.' });
    expect(afterSetsHeard(quiet.shots, quiet.words)).toBe(0);
    // Told of only, or of another sense of the word: nothing to paint.
    const told = story({ SH2: 'The story goes that they blew the skylight.', SH5: 'Then they break the news to the guard.', SH6: 'They wait.' });
    expect(afterSetsHeard(told.shots, told.words)).toBe(0);
    const many = shotsOf(6);
    const smashed = narration(Object.fromEntries(many.map((x) => [x.key, 'They smashed the window.'])), many);
    expect(afterSetsHeard(many, smashed)).toBe(AFTER_SETS_MAX);
    const needs = afterSetNeeds({ shots, words, guide: { content: sayWhat } });
    expect(needs.map((n) => n.kind)).toEqual(['set', 'set', 'set']);
    expect(afterSetNeeds({ shots, words, guide: { content: historyEconomicsGuide('2026-12-01T00:00:00.000Z') } })).toEqual([]);
    // In the render's estimate: three sets more than the same story told with no change.
    const SPEC = { purpose: 'p', description: 'A shot (test).', composition: 'c', shotType: 'WIDE', camera: { angle: 'eye level', lens: null }, movement: { motion: null, intensity: 'LOW', note: '' }, environment: { subjectKey: null, description: ROOF }, objects: [], lighting: 'night', mood: 'm', transitionIn: 'CUT', transitionOut: 'CUT', continuity: { subjectKeys: [], notes: [] }, mustShow: [], mustAvoid: [], specifics: [], overlays: [], uncertaintyDevice: 'NONE', dataSpec: null, depiction: 'RECONSTRUCTED', styleOverrides: {}, notes: [] };
    const staged = shots.map((x) => ({ ...x, sectionKey: 'SC01', treatment: 'CINEMATIC_RECONSTRUCTION', infoClass: 'RECONSTRUCTION', spec: SPEC, subjects: [] }));
    const inputs = (w: StageWord[]): RenderInputs => ({ shots: staged, subjects: [], words: w, cast: empty, guide: { channelId: 'channel', channelSlug: 'say-what', guideId: 'guide', version: 1, content: sayWhat }, storyboard: null, sourced: new Map(), notes: [] }) as unknown as RenderInputs;
    const mock = createProviders(ALL_MOCK);
    const [changed, unchanged] = [estimateRender(inputs(words), mock, 'Test'), estimateRender(inputs(quiet.words), mock, 'Test')];
    expect([changed.newSets - unchanged.newSets, changed.newImages - unchanged.newImages]).toEqual([3, 3]);
  });
});
