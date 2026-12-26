import { createHash } from 'node:crypto';
import { Rubric, spokenWordCount, type EpisodeScriptMeta } from '@docengine/core';
import { EvidenceBase } from '@docengine/story/shared';
import { fakeEvidenceInput } from '@docengine/story/testing';
import { describe, expect, it } from 'vitest';
import { EPISODE_SCRIPT_RUBRIC, EPISODE_SCRIPT_TITLE_FLASH_RUBRIC, episodeScriptRubric } from './episode-rubric.ts';
import { FRAME_STYLE_OVERRIDE, TITLE_FLASH_STYLE_OVERRIDE, episodeFactCheckSystemPrompt, episodeRepairSystemPrompt, episodeWriterSystemPrompt, frameStyleOverride } from './episode-prompts.ts';
import { FACT_ISSUE_KINDS, EpisodeFactCheckOutput, FactCheckOutput } from './schemas.ts';
import {
  askAim,
  checkIntroSpoilers,
  checkTitleFlash,
  episodeTitleOf,
  framePrechecks,
  frameReport,
  frameRulesOf,
  lowEnd,
  renderFrameContext,
  storySpecifics,
  titleFlashBlock,
  validateFrame,
  wordBudget,
  type EpisodeFrameContext,
  type FrameCheckBlock,
  type FrameCheckSection,
  type FrameFinding,
  type FrameRulesContext,
  type StorySpecifics,
} from './episode.ts';

/**
 * The episode's opening (SW-033): a title flash whose words are the episode's title, written by code, then an intro of
 * about 20 seconds that spoils no story. A format without the style (a teaser) keeps its prompts byte for byte.
 */

const framing = (text: string): FrameCheckBlock => ({ text, infoClass: 'FRAMING', claimKeys: [] });
const doc = (text: string, claimKeys: string[]): FrameCheckBlock => ({ text, infoClass: 'DOCUMENTED', claimKeys });
const section = (key: string, seq: number, blocks: FrameCheckBlock[]): FrameCheckSection => ({ seq, key, blocks });
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

/** The pilot's three stories (SW-017), as their scripts name them (a few lines each). */
const PILOT = {
  S1: [
    'In 1902, Hanoi had a rat problem.',
    'The French colonial government under Paul Doumer offered a bounty: one cent for every rat tail handed in.',
    'Within weeks, officials noticed rats running through the streets without tails.',
    'By 1902 the city was counting more than 20,000 tails in a single day.',
  ],
  S2: [
    'In 301 AD, the Roman emperor Diocletian had a problem with prices.',
    'His Edict on Maximum Prices fixed the cost of more than 1,000 goods, from a pound of pork to a lawyer\'s fee.',
    'Merchants in Nicomedia simply stopped selling.',
  ],
  S3: [
    'In the 1620s, the German lands were at war, and the coins in people\'s pockets were shrinking.',
    'Mints across the Holy Roman Empire clipped and debased their coins in what came to be called the Kipper- und Wipperzeit.',
    'In Augsburg, prices rose tenfold within a few years.',
  ],
} as const;
const OWN = ['Say What?', 'That Actually Happened.', 'Professor Quill', 'Money that stopped working'];
const SPECIFICS: StorySpecifics[] = Object.entries(PILOT).map(([key, texts]) => storySpecifics(key, texts, OWN));

/** A theme-level intro of about 20 seconds at 150 words a minute (about 50 words). */
const GOOD_INTRO = [
  "Hi, I'm Professor Quill, and this is Say What? That Actually Happened.",
  'Today is about money that stopped working: three times someone in charge tried to fix a problem with a rule, and the rule fought back.',
  "Each one sounded sensible on paper. Here's the first.",
];

describe("the title flash's title (episodeTitleOf)", () => {
  it("is the episode's theme as the owner approved it: spaces collapsed, no closing full stop, a capital first, at most 100 characters", () => {
    expect(episodeTitleOf('money that stopped working.')).toBe('Money that stopped working');
    expect(episodeTitleOf('  Fixes   that backfired :  ')).toBe('Fixes that backfired');
    expect(episodeTitleOf('')).toBe('');
    const long = episodeTitleOf(`${'word '.repeat(30)}end`);
    expect(long.length).toBeLessThanOrEqual(100);
    expect(long.endsWith('word')).toBe(true);
  });
});

describe('the title flash (checkTitleFlash, titleFlashBlock)', () => {
  const title = 'Money that stopped working';

  it("the COLD_OPEN's one block is the title exactly: a FRAMING line citing no claim", () => {
    const block = titleFlashBlock(title);
    expect(block.text).toBe(title);
    expect(block.infoClass).toBe('FRAMING');
    expect(block.claimKeys).toEqual([]);
    expect(checkTitleFlash(section('COLD_OPEN', 1, [block]), title)).toEqual([]);
  });

  it('anything else is a TITLE problem: other words, a greeting, a teaser, a second block, a claim', () => {
    const kinds = (blocks: FrameCheckBlock[]) => checkTitleFlash(section('COLD_OPEN', 1, blocks), title).map((f) => [f.kind, f.severity, f.section]);
    expect(kinds([framing('Money that stopped working!')])).toEqual([['TITLE', 'PROBLEM', 1]]);
    expect(kinds([framing(`Hello! ${title}`)])).toEqual([['TITLE', 'PROBLEM', 1]]);
    expect(kinds([framing(title), framing('Three stories you will not believe.')])).toEqual([['TITLE', 'PROBLEM', 1]]);
    expect(kinds([doc(title, ['S1:C001'])])).toEqual([['TITLE', 'PROBLEM', 1]]);
    expect(checkTitleFlash(section('COLD_OPEN', 1, [framing('Something else')]), title)[0]!.detail).toBe(
      `Section 1 (COLD_OPEN): a title flash reads the episode's title and nothing else, "${title}", as one FRAMING line citing no claim (it says "Something else")`,
    );
  });
});

describe("the stories' specifics (storySpecifics)", () => {
  it("reads each story's people, places, figures and dates from its script, and leaves the presenter's own words out", () => {
    const [s1, s2, s3] = SPECIFICS;
    expect(s1!.names).toEqual(expect.arrayContaining(['hanoi', 'french', 'paul', 'doumer']));
    expect(s1!.figures).toEqual(expect.arrayContaining([1902, 20000]));
    expect(s2!.names).toEqual(expect.arrayContaining(['roman', 'diocletian', 'edict', 'nicomedia']));
    expect(s2!.figures).toEqual(expect.arrayContaining([301, 1000]));
    expect(s3!.names).toEqual(expect.arrayContaining(['german', 'holy', 'empire', 'kipper', 'wipperzeit', 'augsburg']));
    expect(s3!.figures).toEqual([1620]);
    // A word the script writes in lower case somewhere is no name; a small number is no key figure.
    expect(s1!.names).not.toContain('within');
    expect(s1!.figures).not.toContain(1);
    // The channel's and the presenter's names, the tagline and the theme are the presenter's own.
    expect(storySpecifics('S9', ['Say What? viewers met Professor Quill in Hanoi.'], OWN).names).toEqual(['hanoi']);
  });

  it('a plain word is no name by itself, whatever name it stands in; a name of such words alone is kept whole (KI-979)', () => {
    const texts = ['Out in New South Wales they fought the Great Emu War.', 'Many had served in the First World War, and some called it the Great War.', 'Nobody told Emu Joy, or the Bank.'];
    expect(storySpecifics('S1', texts).names).toEqual(['emu', 'first world war', 'great war', 'joy', 'south', 'wales']);
    // The episode's own theme is the presenter's, whole or in part.
    expect(storySpecifics('S1', texts, ['The Great War']).names).not.toContain('great war');
    expect(storySpecifics('S1', texts, ['Great failures']).names).toContain('great war');
  });

  it('reads calendar dates as keys', () => {
    expect(storySpecifics('S1', ['The bounty ended on 3 May 1902, and nobody missed it.']).dates).toEqual(['3 may', 'may 1902']);
  });
});

describe("the intro's spoiler check (checkIntroSpoilers)", () => {
  const intro = (...texts: string[]) => section('INTRO', 2, texts.map(framing));
  const said = (s: FrameCheckSection) => checkIntroSpoilers(s, SPECIFICS, 3);

  it('passes a theme-level intro: the greeting, the tagline, the theme and why the stories belong together, and the number of stories', () => {
    expect(said(intro(...GOOD_INTRO))).toEqual([]);
    // About 20 seconds at 150 words a minute.
    const words = GOOD_INTRO.reduce((n, t) => n + spokenWordCount(t), 0);
    expect(words).toBeGreaterThanOrEqual(wordBudget({ min: 15, max: 25 }).min);
    expect(words).toBeLessThanOrEqual(wordBudget({ min: 15, max: 25 }).max);
  });

  it("catches a story's name or place, with the story it belongs to", () => {
    const found = said(intro('Hi, I am Professor Quill.', 'From Hanoi to the court of Diocletian, money misbehaved.'));
    expect(found.map((f) => [f.kind, f.severity, f.section, f.ref, f.count])).toEqual([['INTRO_SPOILER', 'PROBLEM', 2, '2.2', 2]]);
    expect(found[0]!.detail).toBe(
      `Section 2 (INTRO), block 2.2: the intro says "Hanoi" (S1), "Diocletian" (S2): it gives the theme and the promise only, never a story's people, places, dates or figures (say what the stories share, not what is in them)`,
    );
    expect(said(intro('Tonight we visit Augsburg.'))[0]!.detail).toContain('"Augsburg" (S3)');
  });

  it.each<[string, string[]]>([
    ['Great to have you back.', []],
    ['New here? Pull up a chair.', []],
    ['First, a warning.', []],
    ['Hello! War, money and birds.', []],
    ['The Great Emu War.', ['"Emu" (S1)']],
    ['We start in New South Wales.', ['"South" (S1)', '"Wales" (S1)']],
    ['It began after the First World War.', ['"First World War" (S1, S2)']],
    ['Some call it the Great War.', ['"Great War" (S2)']],
  ])('an everyday word that stands in a story’s name is free, the name is not: %s', (line, says) => {
    const specifics = [
      storySpecifics('S1', ['Out in New South Wales they fought the Great Emu War.', 'Many had served in the First World War.']),
      storySpecifics('S2', ['It was the First World War, which they called the Great War.']),
    ];
    const found = checkIntroSpoilers(intro(line), specifics, 3);
    expect(found.map((f) => f.detail.match(/the intro says (.*?): it gives/)![1]!.split(/, (?=")/))).toEqual(says.length ? [says] : []);
  });

  it("catches a story's date or key figure, a calendar date and an era, but not the number of stories", () => {
    expect(said(intro('It starts in 1902.'))[0]!.detail).toContain('"1902" (S1)');
    expect(said(intro('Twenty thousand tails a day.'))[0]!.detail).toContain('"Twenty thousand" (S1)');
    expect(said(intro('A story from the 1620s.'))[0]!.detail).toContain('"1620s"');
    expect(said(intro('A story from the seventeenth century.'))[0]!.detail).toContain('"seventeenth century"');
    expect(said(intro('It ended on 3 May 1902.'))[0]!.detail).toContain('"3 May 1902"');
    expect(said(intro('Three stories, one theme.'))).toEqual([]);
  });

  it('catches a claim cited in the intro: it states no story fact', () => {
    const found = checkIntroSpoilers(section('INTRO', 2, [doc('Rats without tails ran through the streets.', ['S1:C003'])]), SPECIFICS, 3);
    expect(found.map((f) => f.kind)).toEqual(['INTRO_SPOILER']);
    expect(found[0]!.detail).toContain('"S1:C003" (S1)');
    expect(found[0]!.detail).toContain('and cites no claim');
  });
});

describe("a title-flash episode's checks (validateFrame, framePrechecks)", () => {
  const title = 'Money that stopped working';
  const meta: EpisodeScriptMeta = {
    episodeId: 'episode-test',
    orderVersion: 1,
    parts: [
      { seq: 1, key: 'COLD_OPEN', words: wordBudget({ min: 3, max: 5 }), ahead: ['S1', 'S2', 'S3'] },
      { seq: 2, key: 'INTRO', words: wordBudget({ min: 15, max: 25 }), ahead: ['S1', 'S2', 'S3'] },
      { seq: 3, key: 'T1', words: wordBudget({ min: 5, max: 15 }), ahead: ['S2', 'S3'] },
      { seq: 4, key: 'T2', words: wordBudget({ min: 5, max: 15 }), ahead: ['S3'] },
      { seq: 5, key: 'CONCLUSION', words: { min: 1, max: 200, target: 100 }, ahead: [] },
    ],
    stories: ['S1', 'S2', 'S3'].map((key) => ({ key, projectId: `p-${key}`, scriptId: `s-${key}`, scriptVersion: 1, voiceAssemblyId: null, cited: ['C001'], payoff: [] })),
    ownWords: OWN,
    opening: { style: 'TITLE_FLASH', title, specifics: SPECIFICS },
  };
  const transition = (seq: number, key: string) => section(key, seq, [framing('And that was only the beginning of the trouble with rules about money.')]);
  const frame = (introLines: readonly string[], cold: FrameCheckBlock[] = [titleFlashBlock(title)]) => [
    section('COLD_OPEN', 1, cold),
    section('INTRO', 2, introLines.map(framing)),
    transition(3, 'T1'),
    transition(4, 'T2'),
    section('CONCLUSION', 5, [framing('That is all for today. That Actually Happened.')]),
  ];

  it('a title flash has no word budget (the title runs as long as it runs), and a theme-level intro passes', () => {
    expect(framePrechecks(meta, frame(GOOD_INTRO))).toEqual([]);
    // Four words for a 3–5 s part (7–12 words) would be a budget problem in any other part.
    expect(spokenWordCount(title)).toBeLessThan(meta.parts[0]!.words.min * 0.85);
  });

  it("sends back an intro that names a story, and a cold open that is not the title, each by its section", () => {
    const found = framePrechecks(meta, frame(['Hi, I am Professor Quill. That Actually Happened.', 'Tonight: Hanoi, Diocletian and the Kipper- und Wipperzeit, from 301 to the 1620s, and nobody saw it coming.'], [framing('Welcome back!')]));
    // (The short intro misses its budget, and its framing line's numbers are figures too: those are the checks' own.)
    expect(found.filter((f) => f.kind === 'TITLE' || f.kind === 'INTRO_SPOILER').map((f) => [f.kind, f.section, f.count ?? 1])).toEqual([
      ['TITLE', 1, 1],
      ['INTRO_SPOILER', 2, 6],
    ]);
    const detail = found.find((f) => f.kind === 'INTRO_SPOILER')!.detail;
    for (const said of ['"Hanoi" (S1)', '"Diocletian" (S2)', '"Kipper" (S3)', '"Wipperzeit" (S3)', '"1620s"', '"301" (S2)']) expect(detail).toContain(said);
  });

  it('a teaser episode (no opening recorded) is checked as before: its cold open keeps its budget, its intro no spoiler check', () => {
    const { opening: _opening, ...teaser } = meta;
    const found = framePrechecks(teaser, frame(['Tonight: Hanoi and Diocletian.']));
    expect(found.map((f) => f.kind)).toEqual(['WORDS', 'WORDS']);
  });

  it('a frame run checks the same (validateFrame with the rules of its context)', () => {
    const ctx: FrameRulesContext = {
      parts: meta.parts,
      stories: meta.stories.map((s) => ({ key: s.key, title: `Story ${s.key}`, cited: s.cited, payoff: s.payoff })),
      union: EvidenceBase.union([{ prefix: 'S1', base: new EvidenceBase(fakeEvidenceInput()) }]),
      episode: { theme: 'Money that stopped working', logline: '' },
      channel: { name: 'Say What?', tagline: 'That Actually Happened.', presenter: { castKey: 'host', name: 'Professor Quill', aliases: [] } },
      flash: { title, specifics: SPECIFICS },
    };
    const rules = frameRulesOf(ctx);
    expect(rules.opening).toEqual({ title, specifics: SPECIFICS });
    const kinds = validateFrame(frame(['Tonight, Hanoi.']), rules).filter((f) => f.severity === 'PROBLEM').map((f) => [f.kind, f.section]);
    expect(kinds).toContainEqual(['INTRO_SPOILER', 2]);
    expect(kinds.some(([k, s]) => k === 'WORDS' && s === 1)).toBe(false);
    expect(frameRulesOf({ ...ctx, flash: null }).opening).toBeUndefined();
  });
});

describe("the prompts: a teaser's byte for byte, a title flash's own", () => {
  // The prompts' hashes at 93a0940, before SW-033: a format without the style gets exactly these. The writer's, the
  // repair's and the override's were taken again at KI-979 (episode-script-1.3), which changed what a transition ends
  // on, the conclusion's last surprise and the one payoff claim a transition may cite, for both kinds of opening. The
  // writer's, the repair's and the fact checker's were taken again at KI-999 (episode-script-1.4): the picture nobody
  // draws is no longer asked for, an interpretation is somebody's, and the fact checker is told of the stories it sees.
  const BEFORE = {
    writer: '999c2b86d908739fb43ad26f3507fa4f368a10c82c53e5a4298ccd167d46effd',
    repair: '810fdfa089bc89776e559cd28b1980295b159b05edd6359f4924cf15ed8425ed',
    fact: 'fcec474f9eb24e866605160b832699a9bd271bde17acff8bedc612e636b47c79',
    override: '6db86d6415a3dc95be200807676c05f14739717d6c375efd02560cdf96fa7398',
    context: '1c39edc07506589b47c14942b5caf507fd31289187c691fa18bf48e37b8d76fb',
    contextOnly: '998fe41abc7f90c182666a80f39af6c03c5d85d2c8fccd025a09acaf3262b523',
  };

  /** A writer's context (the parts and two stories), as a teaser's frame run renders it. */
  const context = (): EpisodeFrameContext => {
    const union = EvidenceBase.union([
      { prefix: 'S1', base: new EvidenceBase(fakeEvidenceInput()) },
      { prefix: 'S2', base: new EvidenceBase(fakeEvidenceInput()) },
    ]);
    const keys = [...union.claims.keys()];
    const part = (seq: number, key: string, role: 'COLD_OPEN' | 'INTRO' | 'TRANSITION' | 'CONCLUSION', s: { min: number; max: number }, between: [string, string] | null, ahead: string[], title: string) => ({ seq, key, role, seconds: s, words: wordBudget(s), aim: wordBudget(s).target, between, ahead, title });
    const own = (key: string) => keys.filter((k) => k.startsWith(`${key}:`)).map((k) => k.split(':')[1]!);
    const story = (key: string) => ({
      key,
      projectId: `p-${key}`,
      title: `Story ${key}`,
      centralQuestion: 'Why?',
      coldOpen: { text: 'An opening line.', basis: 'FACT' },
      scriptId: 's',
      scriptVersion: 1,
      voiceAssemblyId: null,
      measured: false,
      seconds: 300,
      hook: [{ key: '1.1', text: 'Hook text.', infoClass: 'DOCUMENTED', claimKeys: ['C001'] }],
      ending: [{ key: '9.1', text: 'End text.', infoClass: 'DOCUMENTED', claimKeys: ['C002'] }],
      cited: own(key).slice(0, 4),
      payoff: [],
      teaseable: own(key).slice(0, 2),
      other: [],
      evidence: null as never,
      narration: [],
    });
    return {
      episode: { id: 'e', theme: 'Money that stopped working', logline: 'Three times money broke.', whyItWorks: 'Because.', orderVersion: 1 },
      order: ['COLD_OPEN', 'INTRO', 'S1', 'T1', 'S2', 'CONCLUSION'],
      parts: [
        part(1, 'COLD_OPEN', 'COLD_OPEN', { min: 30, max: 60 }, null, ['S1', 'S2'], 'Cold open'),
        part(2, 'INTRO', 'INTRO', { min: 20, max: 40 }, null, ['S1', 'S2'], 'Introduction'),
        part(3, 'T1', 'TRANSITION', { min: 5, max: 15 }, ['S1', 'S2'], ['S2'], 'T1 (S1 → S2)'),
        part(4, 'CONCLUSION', 'CONCLUSION', { min: 45, max: 90 }, null, [], 'Conclusion'),
      ],
      stories: [story('S1'), story('S2')],
      window: { minSec: 600, maxSec: 900 },
      storiesSec: 600,
      frameTargetSec: 120,
      tight: false,
      channel: { name: 'Say What?', tagline: 'That Actually Happened.', promise: 'Stories.', presenter: { castKey: 'host', name: 'Quill', aliases: [] }, personality: ['curious'], framing: 'documentary', delivery: 'warm', guide: null },
      style: null as never,
      fictionDevices: 'forbidden',
      union,
      opening: 'TEASER',
      flash: null,
    };
  };

  it('a teaser (no style, the default) gets every prompt and the context exactly as before SW-033', () => {
    expect(sha(episodeWriterSystemPrompt())).toBe(BEFORE.writer);
    expect(sha(episodeWriterSystemPrompt('TEASER'))).toBe(BEFORE.writer);
    expect(sha(episodeRepairSystemPrompt('TEASER'))).toBe(BEFORE.repair);
    expect(sha(episodeFactCheckSystemPrompt('TEASER'))).toBe(BEFORE.fact);
    expect(sha(frameStyleOverride('TEASER'))).toBe(BEFORE.override);
    expect(sha(FRAME_STYLE_OVERRIDE)).toBe(BEFORE.override);
    expect(sha(renderFrameContext(context()))).toBe(BEFORE.context);
    expect(sha(renderFrameContext(context(), new Set([3])))).toBe(BEFORE.contextOnly);
  });

  it("KI-999: every kind the fact checker is told to report is one its answer may hold; a story's checker has no SPOILER", () => {
    const issue = (kind: string) => ({ verdict: 'test', issues: [{ ref: '2.1', severity: 'CRITICAL', kind, note: 'test' }], edits: [], removals: [], insertions: [] });
    for (const style of ['TEASER', 'TITLE_FLASH'] as const) {
      const named = [...episodeFactCheckSystemPrompt(style).matchAll(/\bkind ([A-Z_]+)/g)].map((m) => m[1]!);
      expect(named, style).toContain('SPOILER');
      for (const kind of named) expect(EpisodeFactCheckOutput.safeParse(issue(kind)).success, `${style}: ${kind}`).toBe(true);
    }
    expect(FactCheckOutput.safeParse(issue('SPOILER')).success).toBe(false);
    // An answer saved before the kind was there still reads.
    for (const kind of FACT_ISSUE_KINDS) expect(EpisodeFactCheckOutput.safeParse(issue(kind)).success).toBe(true);
  });

  it('KI-999: the fact checker keeps the thought that carries one story into the next, and gives it its claim', () => {
    for (const style of ['TEASER', 'TITLE_FLASH'] as const) {
      const fact = episodeFactCheckSystemPrompt(style);
      expect(fact).toContain("states a fact found in a story ALREADY PLAYED by then is not cut: keep its words, and give it that story block's class (DOCUMENTED or UNCERTAIN) and claims");
      expect(fact).toContain('Never do so in the INTRO, and never with a claim of a story still to come.');
      expect(fact).toContain('only the frame may be changed');
      // The one ending a link may tell early is the one the next story opens on (checkSpoilers' own exception).
      expect(fact).toContain("What a story's own first two lines say is no spoiler in the transition straight into it.");
      expect(fact).toContain('An edit that makes a block FRAMING cites no claims.');
      const writer = episodeWriterSystemPrompt(style);
      // An interpretation is somebody's, to the writer and to the checker (ROWS3-4).
      for (const prompt of [fact, writer]) expect(prompt).toContain('A claim marked INTERPRETATION is what somebody concluded, not what happened');
      // No picture is asked for that nothing draws, and a story's title is no exception in the intro (PLAYHOST-8).
      expect(writer).not.toMatch(/visualIntent|title card|a caption/);
      expect(writer).toContain("the stories' titles (not in the INTRO)");
    }
  });

  it("KI-999: the length a finding names is the length the writer was asked for, in a normal episode and a tight one", () => {
    const c = context();
    const asked = (tight: boolean): EpisodeFrameContext => ({ ...c, tight, parts: c.parts.map((p) => ({ ...p, aim: tight ? lowEnd(p.words) : p.key === 'T1' ? askAim(p.words, p.words.target) : p.words.target })) });
    for (const run of [asked(false), asked(true)]) {
      const rules = frameRulesOf(run);
      const prompt = renderFrameContext(run);
      for (const p of run.parts) {
        const inPrompt = new RegExp(`${p.seq}\\. ${p.key} — [^\\n]*aim for about (\\d+)`).exec(prompt)?.[1];
        const long: FrameCheckSection = { seq: p.seq, key: p.key, blocks: [{ text: `${'word '.repeat(p.words.max * 2)}.`, infoClass: 'FRAMING', claimKeys: [] }] };
        const told = validateFrame([long], rules).find((f) => f.kind === 'WORDS')!.detail;
        expect(/about (\d+) words$/.exec(told)?.[1], p.key).toBe(inPrompt);
      }
    }
  });

  it('KI-979: a transition ends on what the next line answers, and only the link into a story may cite what it opens on', () => {
    for (const style of ['TEASER', 'TITLE_FLASH'] as const) {
      const writer = episodeWriterSystemPrompt(style);
      expect(writer).toContain("It ends on the question or turn that the next story's first line answers, never the line itself, and it never says the last story's closing line again.");
      expect(writer).toContain('may be cited in the transition straight into it, and nowhere earlier; say no more of it than the story\'s first two lines say.');
      // The writer is given no claim the episode has not used, so it is not asked for one (HOST-3).
      expect(writer).toContain('a connection between two stories the viewer did not see coming, or a small detail a story only touched on');
      expect(writer).not.toContain('a verified claim the episode has not used');
      expect(frameStyleOverride(style)).toContain("Each transition ends on the question or turn that the next story's first line answers, never the line itself.");
      // The Judge's rubric asks for what the writer was told, with the ask to subscribe or without it.
      const rubrics = [false, true].map((subscribeAsk) => episodeScriptRubric(style, { subscribeAsk }));
      const asked = rubrics.map((r) => r.criteria.find((c) => c.id === 'transitions')!.question);
      for (const q of asked) expect(q).toContain("to the question the next story's first line answers, without saying that line itself");
      expect([writer, frameStyleOverride(style), ...asked].join('\n')).not.toContain("the next story's hook");
    }
  });

  it("KI-979: a story's whole narration, and the payoff claims it opens on, are shown where the writer needs them", () => {
    const c = context();
    const middle = { key: '4.2', text: 'In the middle, a cat signed the register (test).', infoClass: 'DOCUMENTED', claimKeys: ['C002', 'C003'] };
    const stories = c.stories.map((s) => ({ ...s, payoff: ['C001', 'C003'], narration: [...s.hook, middle, ...s.ending] }));
    const text = renderFrameContext({ ...c, stories }, null, { narration: true });
    // Each block with the claims it cites, so a callback to its fact cites the right one.
    expect(text).toContain(
      [
        'Its whole narration, for callbacks only, never retell it (a fact you call back to still cites its claim, shown with its block):',
        '  [1.1 DOCUMENTED · S2:C001] Hook text.',
        '  [4.2 DOCUMENTED · S2:C002, S2:C003] In the middle, a cat signed the register (test).',
        '  [9.1 DOCUMENTED · S2:C002] End text.',
      ].join('\n'),
    );
    // Only the writer's own call is given it: the repair, which renders the same context, is not paid to read it again.
    expect(renderFrameContext({ ...c, stories })).not.toContain('a cat signed the register');
    // S2 opens on its payoff claim C001: T1 alone may cite it. No transition leads into S1, so nothing is said of it.
    expect(text).toContain("S2 opens on S2:C001 as well: T1 alone, straight before it, may cite it, and says no more of it than the story's first two lines say.");
    expect(text).not.toContain('S1 opens on');
  });

  it("a title flash's writer never writes the cold open; its intro is the theme and the promise, about twenty seconds, spoiling nothing", () => {
    const writer = episodeWriterSystemPrompt('TITLE_FLASH');
    expect(writer).toContain("- COLD_OPEN: a title flash. The episode opens on its title, read aloud as its words flash onto the screen, and nothing else. It is written for you, word for word: never write it");
    expect(writer).toContain('- INTRO: about twenty seconds, straight after the title.');
    expect(writer).toContain("Never spoil or explain any story: no story's people, names, places, dates, figures, events or outcomes, and no claim (every block of it is FRAMING).");
    expect(writer).toContain('(INTRO, T1, …, CONCLUSION; never the COLD_OPEN)');
    expect(writer).not.toContain('Tease the episode');
    // The transitions and the conclusion are the teaser's, word for word.
    const line = (p: string, key: string) => p.split('\n').find((l) => l.startsWith(`- ${key}`));
    for (const key of ['Each transition', 'CONCLUSION']) expect(line(writer, key)).toBe(line(episodeWriterSystemPrompt(), key));
    expect(episodeRepairSystemPrompt('TITLE_FLASH')).toContain("An INTRO that names a story's person, place, date or figure, or cites a claim, is rewritten as FRAMING lines of the theme and the promise");
    expect(episodeFactCheckSystemPrompt('TITLE_FLASH')).toContain("a story's person, name, place, date, figure, event or outcome in the INTRO is a spoiler. Report each one as CRITICAL, kind SPOILER");
    expect(frameStyleOverride('TITLE_FLASH')).toBe(TITLE_FLASH_STYLE_OVERRIDE);
    expect(TITLE_FLASH_STYLE_OVERRIDE).toContain('The episode opens on its title, read aloud (the COLD_OPEN, written for you); the INTRO follows straight after it.');
  });

  it("a title flash's context shows the title, marks the cold open as written by code and lists what the intro never says", () => {
    const c = context();
    const flash: EpisodeFrameContext = { ...c, opening: 'TITLE_FLASH', flash: { title: 'Money that stopped working', specifics: [{ story: 'S1', names: ['hanoi'], figures: [1902], dates: [] }] }, parts: c.parts.map((p) => (p.key === 'COLD_OPEN' ? { ...p, seconds: { min: 3, max: 5 }, title: 'Title flash' } : p)) };
    const text = renderFrameContext(flash);
    expect(text).toContain('Title (the episode opens on it, read aloud): "Money that stopped working"');
    expect(text).toContain('1. COLD_OPEN — Title flash: "Money that stopped working", the title read aloud (3–5 s); written for you: do not write it');
    expect(text).toContain("# What the INTRO never says (each story's names, figures and dates, from its script): the theme and the promise only\nS1: Hanoi, 1902");
    expect(renderFrameContext(flash, new Set([2]))).toContain('code  1. COLD_OPEN — Title flash');
  });
});

describe("KI-979: the frame's quality report on its opening", () => {
  const extra = { factCheck: { verdict: 'fine (test)', issues: [] }, carried: [], unavailable: null, stories: [] };
  const opening = (findings: FrameFinding[], titleFlash?: boolean) => frameReport(findings, { ...extra, ...(titleFlash === undefined ? {} : { titleFlash }) }).checks.find((c) => c.id === 'episode.opening');

  it('has a check of its own on a title-flash episode; a teaser is not shown one', () => {
    expect(opening([], true)).toMatchObject({ status: 'PASS', detail: 'None found', label: 'The title said word for word, and an intro that gives no story away' });
    expect(opening([])).toBeUndefined();
    expect(opening([], false)).toBeUndefined();
  });

  it('fails on an intro that gives a story away and on a title said wrong, naming their parts', () => {
    const said = checkIntroSpoilers(section('INTRO', 2, [framing('Tonight, Hanoi.')]), SPECIFICS, 3);
    const title = checkTitleFlash(section('COLD_OPEN', 1, [framing('Welcome back!')]), 'Money that stopped working');
    const report = frameReport([...said, ...title], { ...extra, titleFlash: true });
    expect(report.passed).toBe(false);
    expect(report.checks.filter((c) => c.status === 'FAIL').map((c) => [c.id, c.metric, c.sections])).toEqual([['episode.opening', 2, [1, 2]]]);
  });
});

describe("the frame's SCRIPT rubric by its opening", () => {
  it('a teaser is judged on episode-script.3; a title flash judges the intro on its new job (a spoiler fails it) and not the cold open as a tease', () => {
    expect(episodeScriptRubric()).toBe(EPISODE_SCRIPT_RUBRIC);
    expect(episodeScriptRubric('TEASER')).toBe(EPISODE_SCRIPT_RUBRIC);
    const r = episodeScriptRubric('TITLE_FLASH');
    expect(r).toBe(EPISODE_SCRIPT_TITLE_FLASH_RUBRIC);
    expect(Rubric.safeParse(r).success).toBe(true);
    expect(r.version).toBe('episode-script.4-title-flash');
    expect(r.criteria.map((c) => [c.id, c.weight, c.passAt])).toEqual([
      ['intro', 3, 7],
      ['transitions', 2, 6],
      ['conclusion', 1.5, 6],
      ['accuracy', 3, 7],
      ['presenter-voice', 1.5, 6],
    ]);
    expect(r.criteria[0]!.question).toContain("a story's person, place, date, figure, event or outcome in it fails this criterion");
    expect(r.criteria.reduce((n, c) => n + c.weight, 0)).toBe(EPISODE_SCRIPT_RUBRIC.criteria.reduce((n, c) => n + c.weight, 0));
  });
});
