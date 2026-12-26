import { describe, expect, it } from 'vitest';
import {
  DIRECT_REVIEW_BAR,
  DIRECT_REVIEW_CHARS_PER_SCENE,
  DIRECT_REVIEW_MAX_SHARE,
  DIRECT_REVIEW_MAX_TOKENS,
  DIRECT_REVIEW_PROMPT_VERSION,
  DIRECT_REVIEW_SHOTS_PER_CALL,
  DirectReviewOutput,
  DirectReviewSaved,
  NEW_STORY_CHARS,
  dangersOf,
  directReviewCalls,
  directReviewCast,
  directReviewOutputTokens,
  directReviewPrompt,
  directReviewSteps,
  directReviewSystemPrompt,
  directReviewVersion,
  namesOf,
  redirectStep,
  reviewRuns,
  reviewStep,
  seenThere,
  stagingText,
  toRedirect,
  withRedirected,
} from './direct-review.ts';
import { facingDanger } from './danger.ts';
import { faceTheAction } from './places.ts';
import { TURNED_TO } from './prop-cuts.ts';
import { applyStagingRules } from './rules.ts';
import type { ChoreographyOutput, SceneOutput } from './schemas.ts';
import type { CastPlan, ShotInput, StageWord } from './types.ts';

/**
 * DIRECT-REVIEW (SW-133, KI-874): the director's reading of the first staging, before anything is drawn. The pure
 * parts: what the director is shown, which scenes are sent back (and how many at most), how their new staging takes the
 * first one's place, and the checkpoint steps the render keeps them under.
 */

/** Ten words, 400 ms each from 1 s: w0 "the" at 1000 … w9 at 4600. */
const TEXT = ['the', 'judge', 'reads', 'the', 'verdict', 'and', 'the', 'court', 'goes', 'quiet'];
const words: StageWord[] = TEXT.map((text, i) => ({ id: `w${i}`, text, startMs: 1000 + i * 400, endMs: 1000 + i * 400 + 350, ...(i === 9 ? { written: 'quiet.' } : {}) }));

const shot = (key: string, startMs = 1000, endMs = 5000, beatTitle: string | null = 'The verdict (test)') => ({ key, startMs, endMs, beatTitle }) as unknown as ShotInput;

function scene(shotKey: string, o: Partial<SceneOutput> = {}): SceneOutput {
  return {
    shotKey,
    set: 'courtroom',
    colour: null,
    actors: [
      { id: 'a1', character: 'judge', subjectKey: null, x: 0.5, height: 0.6, flip: false, enter: { at: 'w0', from: 'none' }, exit: null, poses: [{ at: 'w4', pose: 'gavel' }], talk: [{ from: 'w1', to: 'w4' }], hops: [], sizeGag: false },
      { id: 'a2', character: 'clerk', subjectKey: null, x: 0.8, height: 0.55, flip: true, enter: { at: 'w2', from: 'right' }, exit: { at: 'w8', to: 'right' }, poses: [], talk: [], hops: ['w7'], sizeGag: false },
    ],
    props: [{ id: 'p1', prop: 'gavel', height: 0.1, keys: [{ at: 'w0', x: 0.45, y: 0.7, rotation: 0 }], arc: 0, landing: 'none', placement: 'rests', danger: null }],
    pops: [],
    shapes: [],
    camera: [{ at: 'w4', zoom: 1.4, x: 0.5, y: 0.4, ease: 'snap' }],
    ...o,
  } as SceneOutput;
}

const names = new Map([
  ['judge', 'the judge'],
  ['clerk', 'the court clerk'],
  ['gavel', 'a wooden gavel'],
  ['courtroom', 'the courtroom'],
]);

const answer = (scenes: SceneOutput[], newCast: Partial<ChoreographyOutput['newCast']> = {}): ChoreographyOutput => ({ scenes, newCast: { characters: [], poses: [], props: [], sets: [], ...newCast } });

describe("the director's view of a scene (stagingText, directReviewPrompt)", () => {
  it('names who is on stage, where and when by the words said, the objects and the camera', () => {
    const text = stagingText(scene('SH001'), { shot: shot('SH001'), words, names });
    expect(text.split('\n')).toEqual([
      'set: the courtroom',
      "- the judge (a1) at x 0.50, 0.60 of the picture tall, facing right; there from 'the' (0.0 s); poses: gavel on 'verdict' (1.6 s); talks 'judge' (0.4 s)-'verdict' (1.6 s)",
      "- the court clerk (a2) at x 0.80, 0.55 of the picture tall, facing left; enters from the right on 'reads' (0.8 s); leaves to the right on 'goes' (3.2 s); hops on 'court' (2.8 s)",
      "- object a wooden gavel (rests), 0.10 tall, at (0.45, 0.70) on 'the' (0.0 s)",
      "camera: zoom 1.40 at (0.50, 0.40) snap on 'verdict' (1.6 s)",
    ]);
  });

  it('says an empty scene, a plain colour, a danger and a still camera as such; an unknown key or word as itself', () => {
    const text = stagingText(scene('SH002', { set: null, colour: '#223344', actors: [], props: [{ id: 'p1', prop: 'bomb', height: 0.2, keys: [{ at: 'w99', x: 0.5, y: 0.8, rotation: 0 }], arc: 0, landing: 'none', placement: 'rests', danger: true }], camera: [] }), { shot: shot('SH002'), words, names });
    expect(text.split('\n')).toEqual(['set: a plain colour (#223344)', 'people: nobody', '- object bomb (rests, a danger), 0.20 tall, at (0.50, 0.80) on word w99', 'camera: still, wide']);
  });

  it("gives each scene its length, beat, words as written, the storyboard's brief and its staging, in order", () => {
    const prompt = directReviewPrompt({
      title: 'The verdict (test)',
      shots: [
        { shot: shot('SH001', 1000, 3000), brief: 'The judge reads the verdict | must show: the gavel', scene: scene('SH001') },
        { shot: shot('SH002', 3000, 5000, null), brief: 'The court falls silent', scene: scene('SH002') },
      ],
      words,
      names,
      total: 40,
    });
    expect(prompt).toContain('Story: The verdict (test)\n2 scene(s) of the story\'s 40, in order.');
    expect(prompt).toContain('## SH001 (2.0 s) — The verdict (test)\nWords: "the judge reads the verdict"\nBrief: The judge reads the verdict | must show: the gavel\nStaging:\nset: the courtroom');
    // A shot without a beat title has none; the words are the ones said within it, as the script writes them.
    expect(prompt).toContain('## SH002 (2.0 s)\nWords: "and the court goes quiet."');
    expect(prompt.indexOf('## SH001')).toBeLessThan(prompt.indexOf('## SH002'));
  });

  it("the director's brief: staging only, the 1 to 10 scale and its bar, concrete notes, no words on screen", () => {
    const system = directReviewSystemPrompt();
    expect(system).toMatch(/Score each scene from 1 to 10/);
    expect(system).toMatch(/5-6: generic\. The right people are there but they stand about/);
    expect(system).toMatch(/For each scene under 7, give up to three notes/);
    expect(system).toMatch(/Never ask for words on screen/);
    expect(system).toMatch(/Judge the staging only/);
    expect(DIRECT_REVIEW_BAR).toBe(7);
  });

  it('POINT-1 (KI-881): words pointing at something not on stage score as confusing, and the notes name the object, never a figure', () => {
    const system = directReviewSystemPrompt();
    expect(DIRECT_REVIEW_PROMPT_VERSION).toBe('direct-review-2');
    expect(system).toMatch(/3-4: confusing or wrong\..*what the words point at is not on stage \("look at that billion" with no money in the picture\)/);
    expect(system).toMatch(/Where the words point at something .* name the object of the story that shows it on that word: money as the money itself .*never a written figure\. Never ask for words on screen\./);
  });

  it('names each key by the cast plan, then by a new cast an answer asked for (the plan wins)', () => {
    const plan = { characters: [{ key: 'judge', name: 'Judge Maria Lopez' }], props: [{ key: 'gavel', name: 'gavel' }], sets: [{ key: 'courtroom', name: 'Crown court' }] } as unknown as CastPlan;
    const extra = answer([], { characters: [{ key: 'usher', name: 'the usher' }, { key: 'judge', name: 'not this one' }] as ChoreographyOutput['newCast']['characters'], props: [{ key: 'papers', name: 'a stack of papers' }] as ChoreographyOutput['newCast']['props'] });
    const got = namesOf(plan, [null, extra]);
    expect(Object.fromEntries(got)).toEqual({ judge: 'Judge Maria Lopez', gavel: 'gavel', courtroom: 'Crown court', usher: 'the usher', papers: 'a stack of papers' });
    expect(namesOf(null, []).size).toBe(0);
  });
});

describe('KI-982: what the director of a new story is told besides', () => {
  const plan = {
    characters: [
      { key: 'judge', name: 'Judge Maria Lopez', subjectKey: 'CS01' },
      { key: 'clerk', name: 'the court clerk', subjectKey: null },
      { key: 'clerk-2', name: 'the court clerk', subjectKey: null },
      // Drawings the art director gave people who are never shown: one named with them, one by the subject alone.
      { key: 'pilot', name: 'a masked pilot', subjectKey: null },
      { key: 'boss', name: 'the boss', subjectKey: 'CS09' },
    ],
    props: [{ key: 'gavel', name: 'a gavel' }],
    sets: [{ key: 'courtroom', name: 'Crown court' }, { key: 'street', name: 'the street' }],
    unseen: [
      { subjectKey: 'CS08', name: 'Goran Bojovic', why: 'a private person', characters: ['pilot'] },
      { subjectKey: 'CS09', name: 'the man who planned it', why: 'never named', characters: [] },
    ],
  } as unknown as CastPlan;

  it('the story by name in three lists, and who is never shown apart: in no other list', () => {
    expect(directReviewCast(plan)).toEqual({
      people: ['Judge Maria Lopez', 'the court clerk'],
      things: ['a gavel'],
      places: ['Crown court', 'the street'],
      neverShown: ['Goran Bojovic', 'the man who planned it'],
    });
    // Someone the first staging asks for is one of them: his scene is read with them in it.
    const asked = { scenes: [], newCast: { characters: [{ key: 'porter', name: 'a porter' }] } };
    const people = directReviewCast(plan, [asked as unknown as ChoreographyOutput, null]).people;
    expect(people).toEqual(['Judge Maria Lopez', 'the court clerk', 'a porter']);
  });

  it('someone never shown whom the first staging asks for all the same is in no other list either', () => {
    // By the key of the drawing the plan has of them, for their subject, or under their name alone.
    const asked = {
      scenes: [],
      newCast: {
        characters: [
          { key: 'pilot', name: 'the pilot again', subjectKey: null },
          { key: 'planner', name: 'a planner', subjectKey: 'CS09' },
          { key: 'goran', name: 'goran bojovic ', subjectKey: null },
          { key: 'porter', name: 'a porter', subjectKey: null },
        ],
      },
    } as unknown as ChoreographyOutput;
    const lists = directReviewCast(plan, [asked]);
    expect(lists.people).toEqual(['Judge Maria Lopez', 'the court clerk', 'a porter']);
    expect(lists.neverShown).toEqual(['Goran Bojovic', 'the man who planned it']);
  });

  const told = {
    ...shot('SH001'),
    spec: { purpose: 'Reveal the decoys', mood: 'Quiet, sombre' },
  } as unknown as ShotInput;
  const ask = (o: Partial<Parameters<typeof directReviewPrompt>[0]> = {}) =>
    directReviewPrompt({
      title: 'T',
      shots: [{ shot: told, brief: 'B', scene: scene('SH001') }],
      words,
      names,
      total: 1,
      newStory: true,
      cast: directReviewCast(plan),
      ...o,
    });

  it('each list is said once, before the scenes; an empty one leaves no label', () => {
    expect(ask().split('\n').slice(0, 7)).toEqual([
      'Story: T',
      "1 scene(s) of the story's 1, in order.",
      "The story's people: Judge Maria Lopez; the court clerk",
      "The story's things: a gavel",
      "The story's places: Crown court; the street",
      'Never shown in this video: Goran Bojovic; the man who planned it',
      '',
    ]);
    const none = ask({ cast: { people: ['Judge Maria Lopez'], things: [], places: [], neverShown: [] } });
    expect(none).toContain("The story's people: Judge Maria Lopez\n\n## SH001");
    expect(none).not.toMatch(/things:|places:|Never shown/);
  });

  it("a scene's purpose and mood stand beside its brief; an empty part leaves no label", () => {
    const line = (spec: object) => {
      const moved = { ...told, spec } as unknown as ShotInput;
      return ask({ shots: [{ shot: moved, brief: 'B', scene: scene('SH001') }] });
    };
    expect(ask()).toContain('Brief: B\nPurpose: Reveal the decoys | Mood: Quiet, sombre\nStaging:');
    expect(
      line({ purpose: 'Reveal the decoys', mood: ' ' })
    ).toContain('Brief: B\nPurpose: Reveal the decoys\nStaging:');
    expect(line({ purpose: '', mood: 'Quiet' })).toContain('Brief: B\nMood: Quiet\nStaging:');
    expect(line({ purpose: '', mood: '' })).toContain('Brief: B\nStaging:');
    // A shot with no spec to read (as every older test here has) is no fault.
    expect(
      directReviewPrompt({
        title: 'T',
        shots: [{ shot: shot('SH001'), brief: 'B', scene: scene('SH001') }],
        words,
        names,
        total: 1,
        newStory: true,
      })
    ).toContain('Brief: B\nStaging:');
  });

  it('what the story was sent back for is said to him: once where every scene has it, else at its scene', () => {
    const read = (key: string, asked?: string[]) => {
      return { shot: { ...told, key }, brief: 'B', scene: scene(key), ...(asked ? { asked } : {}) };
    };
    const all = 'Sent back with this asked of every scene: ';
    const one = 'Sent back with this asked of this scene: ';
    const run = ask({
      shots: [
        read('SH001', ['the judge holds the gavel', 'slower']),
        read('SH002', ['slower']),
        read('SH003', ['slower']),
      ],
    });
    expect(run).toContain(`it\n${all}slower\n\n## SH001`);
    expect(run).toContain(`Mood: Quiet, sombre\n${one}the judge holds the gavel\nStaging:`);
    expect(run.split('Sent back with').length - 1).toBe(2);
    // A run of one scene, and one where a scene has none.
    expect(ask({ shots: [read('SH001', ['slower'])] })).toContain(`${one}slower\nStaging:`);
    const some = ask({ shots: [read('SH001', ['slower']), read('SH002')] });
    expect(some).toContain(`${one}slower\nStaging:`);
    expect(some).not.toContain(all);
    // Nothing asked leaves no label; and no other story is told of it.
    expect(ask({ shots: [read('SH001', [])] })).not.toContain('Sent back with');
    const other = { title: 'T', shots: [read('SH001', ['slower'])], words, names, total: 1 };
    expect(directReviewPrompt(other)).not.toContain('slower');
  });

  it('no way is said for someone the stage may turn to a danger or a thing on their other side', () => {
    const one = scene('SH001').actors[1]!;
    const person = (id: string, x: number, o: Partial<SceneOutput['actors'][number]> = {}) => ({
      ...one,
      id,
      x,
      exit: null,
      enter: { at: 'w0', from: 'none' as const },
      ...o,
    });
    const thing = (x: number, o: Partial<SceneOutput['props'][number]> = {}) => ({
      ...scene('SH001').props[0]!,
      prop: 'bomb',
      keys: [{ at: 'w0', x, y: 0.9, rotation: 0 }],
      ...o,
    });
    const looking = { poses: [{ at: 'w1', pose: 'pointing-at-screen' }] };
    const talking = { ...looking, talk: [{ from: 'w1', to: 'w4' }] };
    const dangers = new Set(['bomb']);
    const rows: [string, SceneOutput['actors'], SceneOutput['props'], (string | null)[]][] = [
      ['a watcher at 0.3 with a danger at 0.1', [person('w', 0.3)], [thing(0.1, { danger: true })], [null]],
      ['the same, known by its name', [person('w', 0.3)], [thing(0.1)], [null]],
      ['the same, not known of in this scene', [person('w', 0.3)], [thing(0.1, { danger: false })], ['right']],
      ['a danger where they face anyway', [person('w', 0.3)], [thing(0.7)], ['right']],
      ['a danger that left the picture', [person('w', 0.3)], [thing(-0.2)], ['right']],
      ['two, one either side of it', [person('a', 0.2), person('b', 0.6)], [thing(0.4)], ['right', 'left']],
      ['two, both to the left of it', [person('a', 0.2), person('b', 0.4)], [thing(0.8)], ['right', null]],
      ['pointing at a thing behind them', [person('w', 0.7, looking)], [thing(0.9, { prop: 'tv' })], [null]],
      ['speaking as they do', [person('w', 0.7, talking)], [thing(0.9, { prop: 'tv' })], ['left']],
      ['a thing behind them, and no such pose', [person('w', 0.7)], [thing(0.9, { prop: 'tv' })], ['left']],
    ];
    // Every word the stage turns them for (KI-983), and none of those that only look about.
    for (const word of TURNED_TO) {
      const pose = { poses: [{ at: 'w1', pose: `${word}-at-tv` }] };
      rows.push([`${word} at a thing behind them`, [person('w', 0.7, pose)], [thing(0.9, { prop: 'tv' })], [null]]);
    }
    const about = { poses: [{ at: 'w1', pose: 'looking-around' }] };
    rows.push(['looking about them', [person('w', 0.7, about)], [thing(0.9, { prop: 'tv' })], ['left']]);
    for (const [name, actors, props, want] of rows) {
      const ctx = { shot: shot('SH001'), words, names, newStory: true, dangers };
      const said = stagingText(scene('SH001', { actors, props }), ctx).split('\n').filter((l) => l.startsWith('- the'));
      expect(said.map((l) => /, facing (left|right);/.exec(l)?.[1] ?? null), name).toEqual(want);
      // A way not said leaves no gap in the line.
      expect(said.every((l) => /tall(?:, facing (?:left|right))?; there from 'the' \(0\.0 s\)/.test(l))).toBe(true);
    }
    // The first row as the stage builds it: he is turned to the danger, away from the middle.
    const built = {
      actors: [
        {
          id: 'w',
          x: 0.3,
          poses: [{ atMs: 0, sprite: 'cast/characters/w/base.png' }],
          enter: { atMs: 0, from: 'here' },
        },
      ],
      props: [{ sprite: 'cast/props/bomb.png', keys: [{ atMs: 0, x: 0.1, y: 0.9 }] }],
    } as unknown as Parameters<typeof faceTheAction>[0];
    const toward = facingDanger(built, { keys: ['bomb'], watchers: ['w'], moved: 0, wary: 0, shifted: 0 });
    expect(faceTheAction(built, 4_000, new Set(), undefined, toward).params.actors[0]!.flip).toBe(true);
    expect(faceTheAction(built, 4_000, new Set()).params.actors[0]!.flip ?? false).toBe(false);
  });

  it('a danger is one a scene marks, or one named or described as one, whoever asked for it', () => {
    const props = [
      { key: 'box', name: 'a box', description: 'a plain cardboard box' },
      { key: 'parcel', name: 'a parcel', description: 'a parcel taken for a bomb' },
      { key: 'gavel', name: 'a gavel' },
    ];
    const marked = scene('SH001', { props: [{ ...scene('SH001').props[0]!, prop: 'box', danger: true }] });
    const stick = { key: 'stick', name: 'a stick of dynamite', description: 'red' };
    const answers = [answer([marked], { props: [stick] }), null];
    expect([...dangersOf({ props } as unknown as CastPlan, answers)]).toEqual(['box', 'parcel', 'stick']);
    expect(dangersOf({ props: props.slice(2) } as unknown as CastPlan).size).toBe(0);
  });

  it('each person faces the way the stage turns them, whatever the answer said', () => {
    const one = scene('SH001').actors[1]!;
    const person = (id: string, x: number, o: Partial<SceneOutput['actors'][number]> = {}) => ({
      ...one,
      id,
      x,
      flip: false,
      exit: null,
      enter: { at: 'w0', from: 'none' as const },
      ...o,
    });
    const rows: [string, SceneOutput['actors'], ('left' | 'right')[]][] = [
      ['a clerk at 0.8 the answer faced right', [person('judge', 0.5), person('clerk', 0.8)], ['right', 'left']],
      ['one alone at 0.4', [person('clerk', 0.4, { flip: true })], ['right']],
      ['one alone in the middle', [person('clerk', 0.5, { flip: true })], ['right']],
      ['one alone at 0.7', [person('clerk', 0.7)], ['left']],
      ['three of them', [person('a', 0.2), person('b', 0.5), person('c', 0.8)], ['right', 'right', 'left']],
      // Crowded: spread out first and faced after, so the middle one no longer stands right of the middle.
      ['two of three crowded', [person('a', 0.3), person('b', 0.5), person('c', 0.55)], ['right', 'right', 'left']],
      ['the same, further left', [person('a', 0.2), person('b', 0.5), person('c', 0.6)], ['right', 'right', 'left']],
      ['two crowded on the right', [person('a', 0.4), person('b', 0.6), person('c', 0.65)], ['right', 'right', 'left']],
    ];
    for (const [name, actors, want] of rows) {
      const text = stagingText(scene('SH001', { actors }), { shot: shot('SH001'), words, names, newStory: true });
      expect([...text.matchAll(/facing (left|right)/g)].map((m) => m[1]), name).toEqual(want);
      // And that is the way the build stands them as the scene opens (or as they come on).
      const ruled = applyStagingRules(
        actors.map(
          (a) => ({
            id: a.id,
            x: a.x,
            y: 0.95,
            height: 0.6,
            poses: [{ atMs: 0, sprite: `cast/characters/${a.id}/base.png` }],
            enter: {
              atMs: a.enter.from === 'none' ? 0 : 800,
              from: a.enter.from === 'none' ? ('here' as const) : a.enter.from,
            },
            hops: [],
            talk: [],
            zIndex: 10,
          })
        ),
        [],
      );
      const stage = {
        set: { colour: '#dddddd' },
        actors: ruled,
        props: [],
        pops: [],
        shapes: [],
        camera: { keys: [] },
        effects: [],
      } as unknown as Parameters<typeof faceTheAction>[0];
      const built = faceTheAction(stage, 4_000, new Set()).params.actors;
      expect(built.map((a) => (a.flip ? 'left' : 'right')), name).toEqual(want);
    }
    // No other story is told of it: the answer's own turn stands in its text.
    expect(
      stagingText(
        scene('SH001', { actors: [person('clerk', 0.4, { flip: true })] }),
        { shot: shot('SH001'), words, names },
      )
    ).toContain('facing left');
  });

  it('no way is said for someone the stage may face another way: there before, or alone and walking on', () => {
    const one = scene('SH001').actors[1]!;
    const person = (character: string, x: number, o: Partial<SceneOutput['actors'][number]> = {}) => ({
      ...one,
      id: character,
      character,
      x,
      exit: null,
      enter: { at: 'w0', from: 'none' as const },
      ...o,
    });
    const leaves = { exit: { at: 'w8', to: 'right' as const } };
    const walksOn = { enter: { at: 'w2', from: 'left' as const } };
    const sits = { poses: [{ at: 'w1', pose: 'seated-at-desk' }] };
    const court = (key: string, actors: SceneOutput['actors'], set: string | null = 'courtroom') =>
      scene(key, { set, actors, props: [] });
    const two = [person('judge', 0.3), person('clerk', 0.7)];
    // Each row: the scenes before, the scene read, and the way he is told each of its people will face.
    const rows: [string, SceneOutput[], SceneOutput, (string | null)[]][] = [
      ['alone, and new to the story', [], court('SH002', [person('judge', 0.7)]), ['left']],
      // The build may bring them on by the other side, or have them there from the cut.
      ['alone, walking on', [], court('SH002', [person('judge', 0.7, walksOn)]), [null]],
      [
        'two, one of them walking on',
        [],
        court('SH002', [person('judge', 0.7, walksOn), person('clerk', 0.3)]),
        ['left', 'right'],
      ],
      ['alone, there yet from the scene before', [court('SH001', two)], court('SH002', [person('judge', 0.3)]), [null]],
      ['the same, staged to walk on', [court('SH001', two)], court('SH002', [person('judge', 0.3, walksOn)]), [null]],
      [
        'the same, after a scene of another place without them',
        [court('SH001', two), court('SH003', [person('usher', 0.5)], 'street')],
        court('SH002', [person('judge', 0.3)]),
        [null],
      ],
      [
        'alone, sent off by the scene just before: they stay, for this one opens on them (KI-795)',
        [court('SH001', [person('judge', 0.7, leaves)])],
        court('SH002', [person('judge', 0.7)]),
        [null],
      ],
      [
        'alone, back in a place they left',
        [court('SH001', [person('judge', 0.7, leaves)]), court('SH003', [], 'street')],
        court('SH002', [person('judge', 0.7)]),
        ['left'],
      ],
      [
        'the same, on the other side: they are stood where they stood',
        [court('SH001', [person('judge', 0.7, leaves)]), court('SH003', [], 'street')],
        court('SH002', [person('judge', 0.3)]),
        [null],
      ],
      [
        'alone, last seen in another place',
        [court('SH001', two, 'street')],
        court('SH002', [person('judge', 0.7)]),
        ['left'],
      ],
      ['two, where they were', [court('SH001', two)], court('SH002', two), ['right', 'left']],
      [
        'two, changed over',
        [court('SH001', two)],
        court('SH002', [person('judge', 0.8), person('clerk', 0.2)]),
        [null, null],
      ],
      [
        'one of the two seated all through',
        [court('SH001', two)],
        court('SH002', [person('judge', 0.3, sits), person('clerk', 0.7)]),
        [null, 'left'],
      ],
      [
        'a scene with no place borrows the one before',
        [court('SH001', two)],
        court('SH002', [person('judge', 0.3)], null),
        [null],
      ],
    ];
    for (const [name, before, read, want] of rows) {
      const seen = seenThere([...before, read]);
      const request = { title: 'T', words, names, total: 1, newStory: true, seen };
      const said = directReviewPrompt({ ...request, shots: [{ shot: shot('SH002'), brief: 'B', scene: read }] });
      const people = said.split('\n').filter((l) => /^- .* of the picture tall/.test(l));
      expect(people.map((l) => /, facing (left|right);/.exec(l)?.[1] ?? null), name).toEqual(want);
    }
    // Another picture of a place is that place.
    const placeOf = (set: string) => set.replace(/-after$/, '');
    const after = [court('SH001', two), court('SH002', [person('judge', 0.3)], 'courtroom-after')];
    expect(seenThere(after).get('SH002')!.size).toBe(0);
    expect([...seenThere(after, placeOf).get('SH002')!]).toEqual([['judge', { x: 0.3, still: true }]]);

    // As the stage builds it: alone at 0.7 they face left; there yet from the scene before, the way they faced.
    const lone = {
      actors: [
        {
          id: 'judge',
          x: 0.7,
          poses: [{ atMs: 0, sprite: 'cast/characters/judge/base.png' }],
          enter: { atMs: 0, from: 'here' },
        },
      ],
      props: [],
    } as unknown as Parameters<typeof faceTheAction>[0];
    expect(faceTheAction(lone, 4_000, new Set()).params.actors[0]!.flip).toBe(true);
    expect(faceTheAction(lone, 4_000, new Set(['judge'])).params.actors[0]!.flip ?? false).toBe(false);
  });

  it('his brief says each new thing once, and no other story is told it; the bar is as it was', () => {
    const system = directReviewSystemPrompt(true);
    const added = [
      'is right: never mark it down for that',
      'You may ask for one more ordinary person',
      'never for a new thing or place',
      'Ask for a different place, not a turn.',
      'may be turned to that instead. The staging says how each will face, where that can be told beforehand.',
      'never mark a scene down for it, and never ask for the opposite',
      'through several beats; a reveal or a turn staged like any other shot.',
      'Read the scenes in order. Where three or more in a row show the same people in the same place',
    ];
    for (const words_ of added) {
      expect(system.split(words_).length - 1, words_).toBe(1);
      expect(directReviewSystemPrompt()).not.toContain(words_);
    }
    // The bar, and who decides the score, are as they were.
    expect(system).toContain('only a scene you score under 7 is staged again');
    expect(system).toMatch(/For each scene under 7, give up to three notes/);
  });

  it("a new story's reads are kept under their own version and priced with what they are told besides", () => {
    expect([
      directReviewVersion(),
      directReviewVersion(false),
      directReviewVersion(true),
    ]).toEqual(['direct-review-2', 'direct-review-2', 'direct-review-2+new-story-1']);
    const [first] = directReviewCalls(20, 5, true).reads;
    const once = directReviewSystemPrompt(true).length + NEW_STORY_CHARS.perRead;
    const chars = once + 15 * (DIRECT_REVIEW_CHARS_PER_SCENE + NEW_STORY_CHARS.perScene);
    expect(first).toEqual({ chars, outputTokens: directReviewOutputTokens(15) });
    expect(directReviewCalls(20, 5, true).sentBackCalls).toBe(directReviewCalls(20, 5).sentBackCalls);
  });
});

describe('what the director reads in one call, and what its answer may hold', () => {
  it('reads neighbouring scenes in runs of 15', () => {
    const runs = reviewRuns(Array.from({ length: 32 }, (_, i) => i));
    expect(DIRECT_REVIEW_SHOTS_PER_CALL).toBe(15);
    expect(runs.map((r) => r.length)).toEqual([15, 15, 2]);
    expect(runs.flat()).toEqual(Array.from({ length: 32 }, (_, i) => i));
    expect(reviewRuns([])).toEqual([]);
  });

  it('a score from 1 to 10 with at most three notes; the saved read is the scores or why there are none', () => {
    expect(DirectReviewOutput.safeParse({ scenes: [{ shotKey: 'SH001', score: 4, issues: ['the judge faces away from the dock'] }] }).success).toBe(true);
    expect(DirectReviewOutput.safeParse({ scenes: [{ shotKey: 'SH001', score: 11, issues: [] }] }).success).toBe(false);
    expect(DirectReviewOutput.safeParse({ scenes: [{ shotKey: 'SH001', score: 4, issues: ['a', 'b', 'c', 'd'] }] }).success).toBe(false);
    expect(DirectReviewOutput.safeParse({ scenes: [{ shotKey: 'SH001', score: 4, issues: [], extra: 1 }] }).success).toBe(false);
    expect(DirectReviewSaved.parse({ scores: [], note: 'SH001: not read by the director (refused)' })).toEqual({ scores: [], note: 'SH001: not read by the director (refused)' });
  });

  it("prices a call at its scenes' share, between a floor and the answer's ceiling", () => {
    expect(directReviewOutputTokens(1)).toBe(1_500);
    expect(directReviewOutputTokens(15)).toBe(3_750);
    expect(directReviewOutputTokens(1_000)).toBe(DIRECT_REVIEW_MAX_TOKENS);
  });
});

describe('the scenes sent back (toRedirect)', () => {
  const order = ['SH001', 'SH002', 'SH003', 'SH004', 'SH005', 'SH006', 'SH007', 'SH008', 'SH009', 'SH010'];
  const s = (shotKey: string, score: number, issues: string[] = []) => ({ shotKey, score, issues });

  it('sends back the scenes under the bar, the lowest first, at most the share of the staged scenes, in story order', () => {
    const scores = [s('SH001', 8), s('SH002', 3, ['the judge stands in the well']), s('SH003', 6.5, ['nobody reacts to the verdict']), s('SH004', 5, ['three people stand about']), s('SH005', 7), s('SH006', 2, ['nothing the words say is shown'])];
    // 10 staged × 0.3 = 3 at most: the 2, the 3 and the 5; the 6.5 waits.
    expect(toRedirect(scores, order, 10)).toEqual([s('SH002', 3, ['the judge stands in the well']), s('SH004', 5, ['three people stand about']), s('SH006', 2, ['nothing the words say is shown'])]);
    expect(DIRECT_REVIEW_MAX_SHARE).toBe(0.3);
  });

  it('sends back at least one when any is under the bar; none when none is', () => {
    expect(toRedirect([s('SH003', 4, ['x'])], order, 2)).toEqual([s('SH003', 4, ['x'])]);
    expect(toRedirect([s('SH003', 7), s('SH004', 9)], order, 10)).toEqual([]);
    expect(toRedirect([], order, 10)).toEqual([]);
  });

  it('asks a scene without notes to be staged more clearly; a key the story has not is never sent', () => {
    expect(toRedirect([s('SH009', 4), s('SH999', 1, ['x'])], order, 10)).toEqual([s('SH009', 4, ['the director scored the staging 4/10: stage what the words say more clearly'])]);
  });

  it('takes a bar and a share of its own', () => {
    const scores = [s('SH001', 6), s('SH002', 7), s('SH003', 8)];
    expect(toRedirect(scores, order, 10, { bar: 8.5, share: 0.2 }).map((x) => x.shotKey)).toEqual(['SH001', 'SH002']);
  });
});

describe('the new staging in place of the first (withRedirected)', () => {
  const first = [answer([scene('SH001'), scene('SH002')]), null, answer([scene('SH003')])];

  it("replaces the scenes sent back with the re-staging's, drops them from the first answer, adds the re-staging after", () => {
    const re = answer([scene('SH002', { set: 'dock' })], { characters: [{ key: 'usher', name: 'the usher' }] as ChoreographyOutput['newCast']['characters'] });
    const { answers, replaced } = withRedirected(first, [re], new Set(['SH002']));
    expect(replaced).toEqual(['SH002']);
    expect(answers).toHaveLength(4);
    expect(answers[0]!.scenes.map((x) => x.shotKey)).toEqual(['SH001']);
    expect(answers[1]).toBeNull();
    expect(answers[2]).toBe(first[2]);
    expect(answers[3]!.scenes).toEqual([scene('SH002', { set: 'dock' })]);
    expect(answers[3]!.newCast.characters.map((c) => c.key)).toEqual(['usher']);
    // The first answers are not changed in place.
    expect(first[0]!.scenes).toHaveLength(2);
  });

  it('never takes a scene it did not send back; one the re-staging left out keeps its first staging', () => {
    const re = answer([scene('SH001', { set: 'elsewhere' }), scene('SH003', { set: 'dock' })]);
    const { answers, replaced } = withRedirected(first, [re], new Set(['SH002', 'SH003']));
    expect(replaced).toEqual(['SH003']);
    expect(answers[0]).toBe(first[0]);
    expect(answers[2]!.scenes).toEqual([]);
    expect(answers[3]!.scenes.map((x) => [x.shotKey, x.set])).toEqual([['SH003', 'dock']]);
  });

  it('is the first answers as they were when the re-staging answered none of the scenes', () => {
    const { answers, replaced } = withRedirected(first, [answer([scene('SH009')])], new Set(['SH002']));
    expect(replaced).toEqual([]);
    expect(answers).toEqual(first);
  });
});

describe("the review's checkpoint steps (directReviewSteps)", () => {
  it('one read per 15 staged scenes, then the runs of the most it may send back', () => {
    expect(reviewStep(0)).toBe('direct.review');
    expect(reviewStep(2)).toBe('direct.review.3');
    expect(redirectStep(0)).toBe('redirect');
    expect(redirectStep(6)).toBe('redirect.7');
    // Story 1: 107 staged scenes, 8 reads; at most 32 sent back, in 7 runs of 5.
    const steps = directReviewSteps(107, 5);
    expect(steps.filter((x) => x.startsWith('direct.review'))).toHaveLength(8);
    expect(steps.filter((x) => x.startsWith('redirect'))).toEqual(['redirect', 'redirect.2', 'redirect.3', 'redirect.4', 'redirect.5', 'redirect.6', 'redirect.7']);
    expect(steps.indexOf('direct.review.8')).toBeLessThan(steps.indexOf('redirect'));
    expect(directReviewSteps(2, 5)).toEqual(['direct.review', 'redirect']);
  });
});

describe("the director's calls as a render's estimate prices them (directReviewCalls)", () => {
  it('a read per 15 staged scenes, each its scenes long, and the most runs it may send back', () => {
    const sys = directReviewSystemPrompt().length;
    // Story 1: 107 staged scenes, 7 reads of 15 and one of 2; at most 32 sent back, in 7 calls of 5.
    const c = directReviewCalls(107, 5);
    expect(c.reads).toHaveLength(8);
    expect(c.reads[0]).toEqual({ chars: sys + 15 * DIRECT_REVIEW_CHARS_PER_SCENE, outputTokens: directReviewOutputTokens(15) });
    expect(c.reads[7]).toEqual({ chars: sys + 2 * DIRECT_REVIEW_CHARS_PER_SCENE, outputTokens: directReviewOutputTokens(2) });
    expect(c.sentBackCalls).toBe(7);
    // As many calls as the steps the render may save.
    const steps = directReviewSteps(107, 5);
    expect(c.reads.length + c.sentBackCalls).toBe(steps.length);
    expect(directReviewCalls(0, 5)).toEqual({ reads: [], sentBackCalls: 0 });
    expect(directReviewCalls(2, 5).sentBackCalls).toBe(1);
  });
});
