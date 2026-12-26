import { STORY_LIMITS } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { SAY_WHAT_PROFILE_V1 } from '../../../test/fixtures/say-what-profile.ts';
import { DEFAULT_STORY_CONFIG, scaleStoryConfig } from './config.ts';
import { sizingMinutes } from './style.ts';
import {
  DEFAULT_STORY_FRAMING,
  NO_FICTION_IN_THE_STORY,
  PROMPT_VERSION,
  anglesSystemPrompt,
  approvedLines,
  architectRevisionSystemPrompt,
  architectSystemPrompt,
  criticSystemPrompt,
  miningSystemPrompt,
  opportunitiesSystemPrompt,
  reviewSystemPrompt,
  selectionSystemPrompt,
  storyEditorSystemPrompt,
  storyPromptVersion,
  withStoryFictionPolicy,
} from './prompts.ts';

/**
 * The story stages read the project's channel: the pack and selection sizes
 * scale with the production's minutes, and the prompts name the kind of film
 * the channel makes. History & Economics (and every project in no channel)
 * keeps both exactly as they were — see also prompts-frozen.test.ts.
 */

const target = { minSec: 240, maxSec: 420, targetSec: 330 };
const SAY_WHAT_FRAMING = SAY_WHAT_PROFILE_V1.narrative!.framing!;

describe('the story configuration for the production\'s minutes', () => {
  it('a production of 15 minutes or more keeps the configuration, the same object', () => {
    expect(scaleStoryConfig(DEFAULT_STORY_CONFIG, { min: 10, max: 15 })).toBe(DEFAULT_STORY_CONFIG);
    expect(scaleStoryConfig(DEFAULT_STORY_CONFIG, { min: 8, max: 15 })).toBe(DEFAULT_STORY_CONFIG);
    expect(scaleStoryConfig(DEFAULT_STORY_CONFIG, { min: 20, max: 30 })).toBe(DEFAULT_STORY_CONFIG);
  });

  it('a 4–7 minute story: a smaller pack and selection, as many candidates mined as it needs, costs and efforts kept', () => {
    const cfg = scaleStoryConfig(DEFAULT_STORY_CONFIG, { min: 4, max: 7 });
    expect(cfg.limits).toEqual({ candidates: { fail: 3, min: 7, max: 14 }, selection: { min: 2, max: 5 } });
    // The pack's minimum and the top-up headroom.
    expect(cfg.mineCount).toBe(11);
    expect(cfg.mineCount).toBeGreaterThanOrEqual(cfg.limits.candidates.min);
    const { limits: _l, mineCount: _m, ...rest } = cfg;
    const { limits: _bl, mineCount: _bm, ...base } = DEFAULT_STORY_CONFIG;
    expect(rest).toEqual(base);
    // The default configuration is untouched.
    expect(DEFAULT_STORY_CONFIG.limits).toBe(STORY_LIMITS);
    expect(DEFAULT_STORY_CONFIG.mineCount).toBe(24);
  });

  it('never mines more than the base configuration', () => {
    for (let max = 1; max <= 20; max++) expect(scaleStoryConfig(DEFAULT_STORY_CONFIG, { min: 1, max }).mineCount).toBeLessThanOrEqual(DEFAULT_STORY_CONFIG.mineCount);
  });

  it("is sized for the project's own target when it set a longer one, never below its format's", () => {
    const story = { min: 4, max: 7 };
    const own = (min: number, max: number, explicit = true) => ({ targetMinutesExplicit: explicit, targetMinutesMin: min, targetMinutesMax: max });
    expect(sizingMinutes(story, own(10, 15))).toEqual({ min: 10, max: 15 });
    expect(sizingMinutes(story, own(3, 5))).toBe(story);
    // Following its format: the format's minutes.
    expect(sizingMinutes(story, own(4, 7, false))).toBe(story);
    // A 15-minute format (History & Economics, no channel) is sized in full whatever the project's own target.
    for (const [min, max] of [[3, 5], [8, 12], [10, 15]] as const) expect(scaleStoryConfig(DEFAULT_STORY_CONFIG, sizingMinutes({ min: 8, max: 15 }, own(min, max)))).toBe(DEFAULT_STORY_CONFIG);
  });
});

describe("the story prompts name the channel's kind of film", () => {
  const framed = (framing: string) => ({
    mining: miningSystemPrompt(framing),
    critic: criticSystemPrompt(framing),
    architect: architectSystemPrompt(target, framing),
    architectRevision: architectRevisionSystemPrompt(target, framing),
    storyEditor: storyEditorSystemPrompt(target, framing),
    review: reviewSystemPrompt(target, framing),
    opportunities: opportunitiesSystemPrompt(target, framing),
    angles: anglesSystemPrompt(target, 3, framing),
  });
  const defaults = {
    mining: miningSystemPrompt(),
    critic: criticSystemPrompt(),
    architect: architectSystemPrompt(target),
    architectRevision: architectRevisionSystemPrompt(target),
    storyEditor: storyEditorSystemPrompt(target),
    review: reviewSystemPrompt(target),
    opportunities: opportunitiesSystemPrompt(target),
    angles: anglesSystemPrompt(target, 3),
  };

  it('the default framing is the default profile\'s, and gives the prompts as they always were', () => {
    expect(DEFAULT_STORY_FRAMING).toBe('historical documentary');
    expect(framed(DEFAULT_STORY_FRAMING)).toEqual(defaults);
  });

  it("a Say What? project's prompts name its framing where the default names a historical documentary, a true story where it names history, and differ in nothing else", () => {
    expect(SAY_WHAT_FRAMING).toBe('illustrated true-story documentary');
    const sayWhat = framed(SAY_WHAT_FRAMING);
    expect(sayWhat.mining).toMatch(/^You are the story producer of a premium illustrated true-story documentary series\./);
    expect(sayWhat.critic).toMatch(/^You are the senior editor of a premium illustrated true-story documentary series /);
    // Where the default's words name history, and what a true story's prompts say instead.
    const history: [said: string, byDefault: string][] = [
      ['not like an expert writing', 'not like a historian writing'],
      ['experience this story?', 'experience this history?'],
      ['→ consequence → revelation.', '→ consequence → historical revelation.'],
      ['inside the event:', 'inside the historical event:'],
      ['An event without human stakes', 'A historical event without human stakes'],
      ['Cover the whole story:', 'Cover the whole history:'],
      ['SUBJECT VALUE:', 'HISTORICAL VALUE:'],
      ['significance: how much it mattered\n', 'significance: how much it mattered to the history\n'],
      ['An important event with no human story', 'A historically important event with no human story'],
      ['It is never a real person.', 'It is never a historical person.'],
      ['documented details', 'historical details'],
      ['understand the truth while', 'understand the historical truth while'],
      ['never to the truth:', 'never to historical truth:'],
    ];
    for (const [name, text] of Object.entries(sayWhat)) {
      // Nothing says history but a narrative mode's name.
      expect(text.replaceAll('HISTORICAL_MYSTERY', ''), name).not.toMatch(/histor/i);
      const byDefault = history.reduce((t, [said, was]) => t.replaceAll(said, was), text.replaceAll(SAY_WHAT_FRAMING, DEFAULT_STORY_FRAMING));
      expect(byDefault, name).toBe(defaults[name as keyof typeof defaults]);
    }
  });

  it('the selection prompt asks for the selection limits it is given', () => {
    expect(selectionSystemPrompt(target)).toContain('select between 5 and 10 primary units');
    expect(selectionSystemPrompt(target, { min: 2, max: 5 })).toContain('select between 2 and 5 primary units');
    expect(selectionSystemPrompt(target, STORY_LIMITS.selection)).toBe(selectionSystemPrompt(target));
  });
});

describe('what the owner approved reaches the planner (KI-996)', () => {
  const story = { kind: 'EPISODE_STORY', description: 'A bridge is gone by lunch.', metadata: { researchBrief: ['Be careful: two of the men are alive.', ' ', 7] } };

  it("a story of an episode: its hook and the pitch's cautions, marked as no evidence", () => {
    expect(approvedLines(story)).toEqual([
      '',
      '# What was approved',
      expect.stringMatching(/It is not evidence: cite nothing from it/),
      '- Hook: A bridge is gone by lunch.\n- Be careful: two of the men are alive.',
    ]);
  });

  it('any other project, and a story without them: nothing', () => {
    for (const p of [{ ...story, kind: 'STANDARD' }, { ...story, description: null, metadata: null }, { ...story, description: ' ', metadata: { researchBrief: 'x' } }]) expect(approvedLines(p)).toEqual([]);
  });

  it('of a pitch as long as real ones are, the cautions arrive whole; its event and evidence notes are left out', () => {
    // The lines the pitch keeps (researchBrief in modules/judge/src/episodes/story-project.ts), at the lengths of the pilot's pitches.
    const words = (n: number) => 'word '.repeat(n / 5).trim();
    const cautions = ['Caution (real people): LIVING men were convicted, and one of them was cleared: say only what the court found.', 'Caution (contested history): the blame is DISPUTED, and the museum and the police each tell it their own way.'];
    const brief = (angle: number) => ['Event: A museum theft, 2010', `Angle: ${words(angle)}`, `Evidence: ${words(430)}`, ...cautions];
    const text = (angle: number) => approvedLines({ ...story, description: words(170), metadata: { researchBrief: brief(angle) } }).at(-1)!;
    expect(text(250)).toBe([`- Hook: ${words(170)}`, ...cautions.map((c) => `- ${c}`), `- Angle: ${words(250)}`].join('\n'));
    expect(text(250)).not.toMatch(/Event:|Evidence:/);
    // Too long: the angle is cut, at a word.
    for (const long of [text(600), text(5000)]) {
      expect(long.length).toBeLessThanOrEqual(800);
      for (const c of cautions) expect(long).toContain(`- ${c}\n`);
      expect(long).toMatch(/word …$/);
    }
    // However long the cautions are, none is cut: the angle gives way.
    const many = approvedLines({ ...story, metadata: { researchBrief: ['Angle: the clerk who stayed', ...cautions.map((c) => c.repeat(4))] } }).at(-1)!;
    for (const c of cautions) expect(many).toContain(c.repeat(4));
    expect(many).not.toContain('Angle:');
  });
});

describe("the channel's fiction policy in the story prompts (KI-972)", () => {
  it('allowed: every prompt, and the version its progress is kept under, as they always were', () => {
    for (const prompt of [miningSystemPrompt(), architectSystemPrompt(target), anglesSystemPrompt(target, 3)]) expect(withStoryFictionPolicy(prompt, 'allowed')).toBe(prompt);
    expect(storyPromptVersion('allowed')).toBe(PROMPT_VERSION);
  });

  it('forbidden: the policy comes last, names every device the prompts offer, and still lets the narrator say "you"', () => {
    expect(SAY_WHAT_PROFILE_V1.narrative!.fictionDevices).toBe('forbidden');
    const prompt = withStoryFictionPolicy(architectSystemPrompt(target), 'forbidden');
    expect(prompt).toBe(`${architectSystemPrompt(target)}\n\n${NO_FICTION_IN_THE_STORY}`);
    const offered = [miningSystemPrompt(), architectSystemPrompt(target), anglesSystemPrompt(target, 3)].join('\n');
    for (const device of ['POV_PROXY', 'FICTIONAL_COMPOSITE', 'INVENTED', 'FICTION', 'VIEWER_POV', 'COMPANION']) {
      expect(offered, device).toContain(device);
      expect(NO_FICTION_IN_THE_STORY, device).toContain(device);
    }
    expect(NO_FICTION_IN_THE_STORY).toContain('The narrator may still speak to the viewer as "you"');
    expect(storyPromptVersion('forbidden')).toBe(`${PROMPT_VERSION}+no-fiction-1`);
  });
});
