import { AI_PATTERN_LABELS } from '@docengine/core';
import { aiSignals, overThreshold } from '@docengine/writing';
import { describe, expect, it } from 'vitest';
import { DIOCLETIAN, HANOI, KIPPER, PILOT_STORIES, SYNTHETIC_STORIES, frameWriterOutput, framingBlock, storyBlock, type FrameWriterOutput } from '../../../test/fixtures/episode-frame.ts';
import { BANNED_BRIDGES, episodeWriterSystemPrompt } from './episode-prompts.ts';
import { checkHouseVoice, frameReport, houseVoiceForRepair, validateFrame, type FrameCheckBlock, type FrameCheckSection, type FrameFinding, type FrameRules } from './episode.ts';

// KI-898: the presenter's parts are read by the coded house-voice checks a story's narration gets, and by the list of
// bridges the writer's prompt bans. What they find is a warning: reported, never a reason to repair or to refuse.

const framing = (text: string): FrameCheckBlock => ({ text, infoClass: 'FRAMING', claimKeys: [] });
const doc = (text: string, claimKeys: string[]): FrameCheckBlock => ({ text, infoClass: 'DOCUMENTED', claimKeys });
const section = (key: string, seq: number, blocks: FrameCheckBlock[]): FrameCheckSection => ({ seq, key, blocks });
const at = (fs: readonly FrameFinding[]) => fs.map((f) => [f.kind, f.severity, f.section, f.part, f.ref]);
const details = (fs: readonly FrameFinding[]) => fs.map((f) => f.detail);
const T1 = new Set(['T1']);

/** A two-story episode's four parts, with budgets no test text misses. */
const budget = { min: 1, max: 200, target: 20 };
const RULES: FrameRules = {
  parts: [
    { seq: 1, key: 'COLD_OPEN', words: budget, ahead: ['S1', 'S2'] },
    { seq: 2, key: 'INTRO', words: budget, ahead: ['S1', 'S2'] },
    { seq: 3, key: 'T1', words: budget, ahead: ['S2'] },
    { seq: 4, key: 'CONCLUSION', words: budget, ahead: [] },
  ],
  resolvable: new Set<string>(),
  payoff: new Set<string>(),
  storyCount: 2,
};
const frame = (o: Partial<Record<'COLD_OPEN' | 'INTRO' | 'T1' | 'CONCLUSION', FrameCheckBlock[]>>): FrameCheckSection[] => [
  section('COLD_OPEN', 1, o.COLD_OPEN ?? [framing('Some true stories sound made up.')]),
  section('INTRO', 2, o.INTRO ?? [framing('Hello, and welcome.')]),
  section('T1', 3, o.T1 ?? [framing('A town that trusted its clock, whichever way it ran.')]),
  section('CONCLUSION', 4, o.CONCLUSION ?? [framing('That is all from me for today.')]),
];
const voice = (fs: readonly FrameFinding[]) => fs.filter((f) => f.kind === 'HOUSE_VOICE');

describe('stock phrases in the presenter\'s parts (the stories\' own list)', () => {
  it('a stock phrase is a warning on its block, naming the phrase and the fix', () => {
    const found = checkHouseVoice([section('INTRO', 2, [framing('Hello, and welcome.'), framing("Buckle up. You won't believe what happened next.")])]);
    expect(found).toEqual([
      {
        kind: 'HOUSE_VOICE',
        severity: 'WARNING',
        section: 2,
        part: 'INTRO',
        ref: '2.2',
        detail: 'Section 2 (INTRO), block 2.2: "buckle up", "you won\'t believe" are stock phrases: say it in the presenter\'s own plain words, or cut it',
      },
    ]);
  });

  it("finds every stock phrase the writer's prompt names, with a typographic apostrophe too, and a saved block by its key", () => {
    for (const phrase of ['little did they know', 'buckle up', "you won't believe", "here's where things get interesting", 'you won’t believe']) {
      const found = checkHouseVoice([section('COLD_OPEN', 1, [{ key: '1.7', ...framing(`Well, ${phrase}, and the town never forgot it.`) }])]);
      expect(at(found), phrase).toEqual([['HOUSE_VOICE', 'WARNING', 1, 'COLD_OPEN', '1.7']]);
      expect(found[0]!.detail, phrase).toContain('is a stock phrase');
    }
  });

  it('a phrase the presenter quotes is not the presenter\'s phrasing', () => {
    expect(checkHouseVoice([section('T1', 3, [doc('The poster promised "a perfect storm" of bargains, and the shop stayed empty.', ['S1:C001'])])])).toEqual([]);
  });
});

describe('machine-writing patterns in the presenter\'s parts (the stories\' own fingerprints and thresholds)', () => {
  it('a pattern that is out on sight is a warning with its name', () => {
    const imagine = checkHouseVoice([section('COLD_OPEN', 1, [framing('Imagine a town where every clock runs backwards.')])]);
    expect(at(imagine)).toEqual([['HOUSE_VOICE', 'WARNING', 1, 'COLD_OPEN', '1.1']]);
    expect(imagine[0]!.detail).toBe(`Section 1 (COLD_OPEN), block 1.1: reads as machine-written (${AI_PATTERN_LABELS.imagine_opener}): say it plainly, the facts carry the drama`);
    const pair = checkHouseVoice([section('T1', 3, [framing('The plan? Simple. The result? Chaos.')])]);
    expect(details(pair)).toEqual([`Section 3 (T1), block 3.1: reads as machine-written (${AI_PATTERN_LABELS.qa_pair}): say it plainly, the facts carry the drama`]);
  });

  it('a pattern that is fine once warns only when it piles up, counted over the parts together', () => {
    const once = [section('INTRO', 2, [framing('It was not luck, but planning.')]), section('T1', 3, [framing('A town that trusted its clock.')])];
    expect(checkHouseVoice(once)).toEqual([]);
    const twice = [section('INTRO', 2, [framing('It was not luck, but planning.')]), section('T1', 3, [framing('It was not greed, but fear.')])];
    expect(at(checkHouseVoice(twice))).toEqual([
      ['HOUSE_VOICE', 'WARNING', 2, 'INTRO', '2.1'],
      ['HOUSE_VOICE', 'WARNING', 3, 'T1', '3.1'],
    ]);
    expect(checkHouseVoice(twice)[0]!.detail).toContain(AI_PATTERN_LABELS.contrast_formula);
  });

  it('a cold open may tease by asking; two questions in a row are still found', () => {
    expect(checkHouseVoice([section('COLD_OPEN', 1, [framing('Why would a town set its watches by a clock that ran backwards? Nobody asked for forty-one days.')])])).toEqual([]);
    const two = checkHouseVoice([section('COLD_OPEN', 1, [framing('Why would a town trust a broken clock? And who was winding it at night?')])]);
    expect(details(two)).toEqual([`Section 1 (COLD_OPEN), block 1.1: reads as machine-written (${AI_PATTERN_LABELS.rhetorical_question}): say it plainly, the facts carry the drama`]);
    // How many questions are asked is not counted: three in one part, none of them next to another, are no finding,
    // though the engine's own count is over its threshold here (more than one a minute).
    const spread = [section('COLD_OPEN', 1, [framing('Why would a town trust a broken clock? Nobody in the square thought to ask.'), framing('Who wound it every night? The ledger of the works names nobody at all.'), framing('And what did it cost them? The town never added it up.')])];
    const engine = aiSignals(spread[0]!.blocks.map((b, i) => ({ key: `1.${i + 1}`, section: 1, text: b.text, infoClass: b.infoClass, speakerId: null, claimKeys: [] })));
    expect(overThreshold(engine, 30)).toContain('rhetorical_question');
    expect(checkHouseVoice(spread)).toEqual([]);
  });

  it('what the picture shows is not the presenter\'s rule: a line the engine reads as describing the picture is no finding', () => {
    for (const text of ['You can see the cracks in the dome from here.', 'He nods and smiles.', 'Here we see the square at dawn.']) {
      // The engine does flag it (a story's narration is told to leave it to the visuals); the presenter is the picture.
      expect(aiSignals([{ key: '2.1', section: 2, text, infoClass: 'FRAMING', speakerId: null, claimKeys: [] }]).map((x) => x.pattern), text).toContain('visual_description');
      expect(checkHouseVoice([section('INTRO', 2, [framing(text)])]), text).toEqual([]);
    }
  });

  it('a finding is its own block\'s, even where two blocks show one key', () => {
    // A saved key beside a block numbered from its place: both read "2.2".
    const found = checkHouseVoice([section('INTRO', 2, [framing('Hello, and welcome.'), { key: '2.2', ...framing('Plain words, nothing else.') }, framing('Buckle up.')])]);
    expect(found.map((f) => [f.ref, f.detail])).toEqual([['2.3', 'Section 2 (INTRO), block 2.3: "buckle up" is a stock phrase: say it in the presenter\'s own plain words, or cut it']]);
    const twins = checkHouseVoice([section('INTRO', 2, [{ key: '2.1', ...framing('Buckle up.') }, { key: '2.1', ...framing('Plain words, nothing else.') }])]);
    expect(twins.map((f) => f.detail)).toEqual(['Section 2 (INTRO), block 2.1: "buckle up" is a stock phrase: say it in the presenter\'s own plain words, or cut it']);
  });
});

describe('the bridges a transition never says', () => {
  it("are the writer's prompt's own list: the prompt is built from it", () => {
    const sentence = 'Never "next up", "our next story", "moving on", "but first", "stay tuned", "coming up", "without further ado", "speaking of".';
    expect(`Never ${BANNED_BRIDGES.map((p) => `"${p}"`).join(', ')}.`).toBe(sentence);
    expect(episodeWriterSystemPrompt()).toContain(`A transition is a bridge, not a summary and not a trailer. ${sentence}`);
    expect(episodeWriterSystemPrompt('TITLE_FLASH')).toContain(sentence);
  });

  it('each one is a warning in a transition, in any case, with the fix', () => {
    for (const phrase of BANNED_BRIDGES) {
      const text = `${phrase[0]!.toUpperCase()}${phrase.slice(1)}, a lighthouse with nobody in it.`;
      const found = checkHouseVoice([section('T1', 3, [framing(text)])], { bridges: T1 });
      expect(at(found), phrase).toEqual([['HOUSE_VOICE', 'WARNING', 3, 'T1', '3.1']]);
      expect(found[0]!.detail, phrase).toBe(`Section 3 (T1), block 3.1: "${phrase}" reads as announcing the next story instead of bridging to it: carry the last story's payoff to the question the next one answers, and cut any announcement`);
    }
    const two = checkHouseVoice([section('T1', 3, [framing('But first, stay tuned.')])], { bridges: T1 });
    expect(details(two)).toEqual(['Section 3 (T1), block 3.1: "but first", "stay tuned" read as announcing the next story instead of bridging to it: carry the last story\'s payoff to the question the next one answers, and cut any announcement']);
    // The list is literal: an innocent use is found too, which is why the finding says "reads as" and stays a warning.
    const innocent = checkHouseVoice([section('T1', 3, [framing('The sun was coming up over the harbour.')])], { bridges: T1 });
    expect(at(innocent)).toEqual([['HOUSE_VOICE', 'WARNING', 3, 'T1', '3.1']]);
    expect(innocent[0]!.detail).toContain('"coming up" reads as announcing the next story');
  });

  it('whole words only, never inside a quotation, and only in a part named as a transition', () => {
    const clean = ['An upcoming uprising closed the harbour.', 'The buttress stood, but firstly the roof went.', 'The sign read "coming up: the lion", and no lion came.'];
    for (const text of clean) expect(checkHouseVoice([section('T1', 3, [framing(text)])], { bridges: T1 }), text).toEqual([]);
    expect(checkHouseVoice([section('CONCLUSION', 4, [framing('Next up, a week of rest for me.')])], { bridges: T1 })).toEqual([]);
    expect(checkHouseVoice([section('T1', 3, [framing('Next up, a lighthouse with nobody in it.')])])).toEqual([]);
  });

  it('validateFrame knows the transitions from the running order: the parts between two stories', () => {
    const line = 'Next up, a lighthouse with nobody in it.';
    const everywhere = frame({ COLD_OPEN: [framing(line)], INTRO: [framing(line)], T1: [framing(line)], CONCLUSION: [framing(line)] });
    expect(at(voice(validateFrame(everywhere, RULES)))).toEqual([['HOUSE_VOICE', 'WARNING', 3, 'T1', '3.1']]);
    // A version saved before the story count was kept: the longest list of stories ahead is the count.
    const { storyCount: _none, ...older } = RULES;
    expect(at(voice(validateFrame(everywhere, older)))).toEqual([['HOUSE_VOICE', 'WARNING', 3, 'T1', '3.1']]);
    // Three stories: both transitions, and neither the opening parts nor the conclusion.
    const three: FrameRules = {
      ...RULES,
      storyCount: 3,
      parts: [
        { seq: 1, key: 'COLD_OPEN', words: budget, ahead: ['S1', 'S2', 'S3'] },
        { seq: 2, key: 'INTRO', words: budget, ahead: ['S1', 'S2', 'S3'] },
        { seq: 3, key: 'T1', words: budget, ahead: ['S2', 'S3'] },
        { seq: 4, key: 'T2', words: budget, ahead: ['S3'] },
        { seq: 5, key: 'CONCLUSION', words: budget, ahead: [] },
      ],
    };
    const parts = three.parts.map((p) => section(p.key, p.seq, [framing(line)]));
    expect(at(voice(validateFrame(parts, three)))).toEqual([
      ['HOUSE_VOICE', 'WARNING', 3, 'T1', '3.1'],
      ['HOUSE_VOICE', 'WARNING', 4, 'T2', '4.1'],
    ]);
  });
});

describe("the presenter's own words are read as a quotation is", () => {
  const OWN = ['Say What?', 'That Actually Happened.', 'The Night That Changed Everything', 'Moving On'];

  it("a channel's name that ends in a question mark is no question", () => {
    const text = 'Welcome back to Say What? Ever wondered why a clock would run backwards?';
    expect(checkHouseVoice([section('INTRO', 2, [framing(text)])], { ownWords: OWN })).toEqual([]);
    // Without the name it reads as two questions in a row: the name is what makes the difference.
    expect(details(checkHouseVoice([section('INTRO', 2, [framing(text)])]))).toEqual([`Section 2 (INTRO), block 2.1: reads as machine-written (${AI_PATTERN_LABELS.rhetorical_question}): say it plainly, the facts carry the drama`]);
    expect(checkHouseVoice([section('CONCLUSION', 4, [framing('Thanks for watching Say What? That Actually Happened.')])], { ownWords: OWN })).toEqual([]);
  });

  it('a title that holds a flagged phrase or a banned bridge is no finding, in any case and spacing', () => {
    const title = 'This is The Night That Changed Everything.';
    expect(checkHouseVoice([section('INTRO', 2, [framing(title)])]).length).toBe(1);
    expect(checkHouseVoice([section('INTRO', 2, [framing(title)])], { ownWords: OWN })).toEqual([]);
    expect(checkHouseVoice([section('INTRO', 2, [framing('This is the night  that changed everything.')])], { ownWords: OWN })).toEqual([]);
    const bridge = 'From Moving On, the town that packed itself up, to a lighthouse with nobody in it.';
    expect(checkHouseVoice([section('T1', 3, [framing(bridge)])], { bridges: T1 }).length).toBe(1);
    expect(checkHouseVoice([section('T1', 3, [framing(bridge)])], { bridges: T1, ownWords: OWN })).toEqual([]);
  });

  it("the writer's phrasing beside them is still found, and validateFrame hands the rules' own words on", () => {
    const text = 'This is Say What? Buckle up.';
    expect(details(checkHouseVoice([section('INTRO', 2, [framing(text)])], { ownWords: OWN }))).toEqual(['Section 2 (INTRO), block 2.1: "buckle up" is a stock phrase: say it in the presenter\'s own plain words, or cut it']);
    const intro = frame({ INTRO: [framing('Welcome back to Say What? Ever wondered why a clock would run backwards?')] });
    expect(voice(validateFrame(intro, { ...RULES, ownWords: OWN }))).toEqual([]);
    expect(at(voice(validateFrame(intro, RULES)))).toEqual([['HOUSE_VOICE', 'WARNING', 2, 'INTRO', '2.1']]);
  });
});

describe('a title flash is not the writer\'s', () => {
  it('the title read aloud is never checked for its voice: code writes it, and no rewrite may change it', () => {
    const title = 'The Night That Changed Everything';
    const sections = frame({ COLD_OPEN: [framing(title)] });
    expect(validateFrame(sections, { ...RULES, opening: { title, specifics: [] } })).toEqual([]);
    // The same words as a teaser the writer wrote are the writer's.
    expect(at(voice(validateFrame(sections, RULES)))).toEqual([['HOUSE_VOICE', 'WARNING', 1, 'COLD_OPEN', '1.1']]);
  });
});

describe('warnings only: reported, never a reason to repair or to refuse', () => {
  const sections = frame({
    INTRO: [framing("Hello, and welcome. Buckle up, you won't believe these.")],
    T1: [framing('Next up, a lighthouse with nobody in it.'), framing('Imagine an island with one lamp and no keeper.')],
  });
  const found = validateFrame(sections, RULES);

  it('every finding is a warning, so a frame with nothing else wrong has no problem', () => {
    expect(at(found)).toEqual([
      ['HOUSE_VOICE', 'WARNING', 2, 'INTRO', '2.1'],
      ['HOUSE_VOICE', 'WARNING', 3, 'T1', '3.1'],
      ['HOUSE_VOICE', 'WARNING', 3, 'T1', '3.2'],
    ]);
    expect(found.filter((f) => f.severity === 'PROBLEM')).toEqual([]);
  });

  it('the report shows them under their own check, WARN, and still passes; with none it reads PASS', () => {
    const extra = { factCheck: { verdict: 'fine (test)', issues: [] }, carried: [], unavailable: null, stories: [{ key: 'S1', measured: true }] };
    const report = frameReport(found, extra);
    expect(report.passed).toBe(true);
    expect(report.checks.filter((c) => c.status !== 'PASS').map((c) => [c.id, c.status, c.metric])).toEqual([['episode.house-voice', 'WARN', 3]]);
    const row = report.checks.find((c) => c.id === 'episode.house-voice')!;
    expect(row.label).toBe('House voice: no stock phrases, machine-writing patterns or announced bridges');
    expect(row.detail).toBe(details(found).join('; '));
    const clean = frameReport([], extra).checks.find((c) => c.id === 'episode.house-voice')!;
    expect([clean.status, clean.detail, clean.metric]).toEqual(['PASS', 'None found', 0]);
    // It sits with the other checks of the words, before the fact check's rows.
    const ids = report.checks.map((c) => c.id);
    expect(ids.indexOf('episode.house-voice')).toBe(ids.indexOf('episode.interiority') + 1);
    expect(ids.slice(ids.indexOf('episode.house-voice'), ids.indexOf('episode.fact-check'))).toEqual(['episode.house-voice', 'episode.echo']);
  });

  it('the repair is told none when there is no problem: a warning never starts one', () => {
    expect(found.length).toBe(3);
    expect(houseVoiceForRepair(found, [], new Set([1, 2, 3, 4]))).toEqual([]);
  });

  it('a repair that runs for a problem is told the warnings of the parts it mends, and of no other part', () => {
    const problem = (section: number | null, part: string | null): FrameFinding => ({ kind: 'SPOILER', severity: 'PROBLEM', section, part, ref: null, detail: 'spoiler (test)' });
    const all = new Set([1, 2, 3, 4]);
    // A problem in T1: its two warnings go along; the INTRO, which has no problem, keeps the writer's version anyway.
    expect(at(houseVoiceForRepair(found, [problem(3, 'T1')], all))).toEqual([
      ['HOUSE_VOICE', 'WARNING', 3, 'T1', '3.1'],
      ['HOUSE_VOICE', 'WARNING', 3, 'T1', '3.2'],
    ]);
    expect(at(houseVoiceForRepair(found, [problem(2, 'INTRO'), problem(3, 'T1')], all)).map((x) => x[4])).toEqual(['2.1', '3.1', '3.2']);
    // A problem elsewhere (the cold open, or a part missing altogether) sends none of them.
    expect(houseVoiceForRepair(found, [problem(1, 'COLD_OPEN')], all)).toEqual([]);
    expect(houseVoiceForRepair(found, [problem(null, null)], all)).toEqual([]);
    // A part this run does not write (a revision of the INTRO alone) is never sent, whatever the base's problems.
    expect(houseVoiceForRepair(found, [problem(3, 'T1')], new Set([2]))).toEqual([]);
    // A line that says a story's own line again (KI-979) is how the part sounds too: it goes along the same way.
    const echo: FrameFinding = { kind: 'ECHO', severity: 'WARNING', section: 3, part: 'T1', ref: '3.2', detail: 'echo (test)' };
    expect(houseVoiceForRepair([echo, ...found], [problem(3, 'T1')], all).map((f) => f.kind)).toEqual(['ECHO', 'HOUSE_VOICE', 'HOUSE_VOICE']);
    expect(houseVoiceForRepair([echo], [problem(1, 'COLD_OPEN')], all)).toEqual([]);
    // No other check's warning rides along: it is not made a problem by the back door.
    const long: FrameFinding = { kind: 'WORDS', severity: 'WARNING', section: 3, part: 'T1', ref: null, detail: 'long (test)' };
    expect(houseVoiceForRepair([long, ...found], [problem(3, 'T1')], all).map((f) => f.kind)).toEqual(['HOUSE_VOICE', 'HOUSE_VOICE']);
  });
});

describe('the frames the episode tests write', () => {
  const OWN = ['Say What?', 'That Actually Happened.', 'Things that refused to behave', 'Money that stopped working'];
  const sectionsOf = (out: FrameWriterOutput): FrameCheckSection[] => out.parts.map((p, i) => ({ seq: i + 1, key: p.key, blocks: p.blocks.map((b) => ({ text: b.text, infoClass: b.infoClass, claimKeys: b.claimKeys })) }));
  const bridgesOf = (sections: readonly FrameCheckSection[]) => new Set(sections.filter((s) => /^T\d+$/.test(s.key)).map((s) => s.key));

  it('have nothing to find, for two to five stories and for the pilot\'s three, with and without the channel\'s own words', () => {
    const orders = [...[2, 3, 4, 5].map((n) => SYNTHETIC_STORIES.slice(0, n)), PILOT_STORIES];
    for (const order of orders) {
      const stories = order.map((story, i) => ({ key: `S${i + 1}`, story }));
      const sections = sectionsOf(frameWriterOutput(stories));
      const titles = stories.map((s) => s.story.title);
      expect(checkHouseVoice(sections, { ownWords: [...OWN, ...titles], bridges: bridgesOf(sections) }), titles.join(', ')).toEqual([]);
      expect(checkHouseVoice(sections, { bridges: bridgesOf(sections) }), titles.join(', ')).toEqual([]);
    }
  });

  it('nor have the two-story frames a fact check corrects and a revision rewrites', () => {
    const stories = SYNTHETIC_STORIES.slice(0, 2).map((story, i) => ({ key: `S${i + 1}`, story }));
    const written = frameWriterOutput(stories);
    // The fact checker's kept correction of the cold open's first tease, then a revision's new bridge.
    written.parts[0]!.blocks[1]!.text = 'In March 1892, after a repair, the town hall clock of Veldmoor started running backwards, and for forty-one days the whole town set its watches by it.';
    expect(checkHouseVoice(sectionsOf(written), { ownWords: OWN, bridges: T1 })).toEqual([]);
    written.parts[2]!.blocks = [
      framingBlock('A town that trusted its clock, whichever way it ran.', 'thinking', 'front'),
      storyBlock('S2', { infoClass: 'DOCUMENTED', claimKeys: ['C002'], text: 'On Saltrock, the fishermen logged the beam turning on schedule, every night.' }),
    ];
    expect(checkHouseVoice(sectionsOf(written), { ownWords: OWN, bridges: T1 })).toEqual([]);
  });

  it("nor has the pilot's frame under its money theme, which opens on its title", () => {
    const written: FrameWriterOutput = {
      parts: [
        {
          key: 'INTRO',
          blocks: [
            framingBlock("Hi, I'm your host, and this is Say What? That Actually Happened."),
            framingBlock('Today is about money that stopped working: three times, someone in charge tried to fix a problem with a simple rule, and the rule fought back.'),
            framingBlock("Each one made perfect sense on paper. Here's the first."),
          ],
        },
        { key: 'T1', blocks: [framingBlock(HANOI.frame.afterglow.text), storyBlock('S2', DIOCLETIAN.frame.hook)] },
        { key: 'T2', blocks: [framingBlock(DIOCLETIAN.frame.afterglow.text), storyBlock('S3', KIPPER.frame.hook)] },
        {
          key: 'CONCLUSION',
          blocks: [
            framingBlock('So what do a rat bounty, a price list and a pocketful of shrinking coins have in common? Each time, the people in charge tried to fix money with a rule, and the people with the money found a way around it.'),
            storyBlock('S1', HANOI.frame.landing),
            storyBlock('S2', DIOCLETIAN.frame.landing),
            storyBlock('S3', KIPPER.frame.landing),
            framingBlock('That is all from me for today. The next time someone promises a simple rule for money, remember these three. That Actually Happened.'),
          ],
        },
      ],
    };
    const sections = sectionsOf(written).map((s) => ({ ...s, seq: s.seq + 1 }));
    expect(checkHouseVoice(sections, { ownWords: OWN, bridges: bridgesOf(sections) })).toEqual([]);
  });
});
