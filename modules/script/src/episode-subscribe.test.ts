import { ChannelPublishing, Rubric, masterResolutionOf, spokenWordCount, subscribeAskOf, type EpisodeScriptMeta } from '@docengine/core';
import { EvidenceBase } from '@docengine/story/shared';
import { fakeEvidenceInput } from '@docengine/story/testing';
import { describe, expect, it } from 'vitest';
import { EPISODE_SCRIPT_RUBRIC, EPISODE_SCRIPT_TITLE_FLASH_RUBRIC, SUBSCRIBE_TRANSITIONS_QUESTION, episodeScriptRubric } from './episode-rubric.ts';
import { episodeFactCheckSystemPrompt, episodeRepairSystemPrompt } from './episode-prompts.ts';
import {
  SUBSCRIBE_ASK_AIM_WORDS,
  SUBSCRIBE_ASK_MAX_WORDS,
  askAim,
  checkSubscribeAsk,
  framePrechecks,
  frameReport,
  frameRulesOf,
  renderFrameContext,
  subscribeAskPart,
  validateFrame,
  wordBudget,
  type EpisodeFrameContext,
  type FrameCheckBlock,
  type FrameCheckSection,
  type FramePart,
} from './episode.ts';

/**
 * The episode's one ask to subscribe (SW-055): the owner wants viewers asked to subscribe once, "generally in the first
 * 30% … but not to early maybe after the first story". The transition after the first story opens with it, the checks
 * hold it to one short line of the presenter's own, and a channel that does not ask keeps everything as it was.
 */

const framing = (text: string): FrameCheckBlock => ({ text, infoClass: 'FRAMING', claimKeys: [] });
const doc = (text: string, claimKeys: string[]): FrameCheckBlock => ({ text, infoClass: 'DOCUMENTED', claimKeys });
const section = (key: string, seq: number, blocks: FrameCheckBlock[]): FrameCheckSection => ({ seq, key, blocks });

const ASK = "If you're enjoying these, subscribe: there are plenty more where they came from.";
const BRIDGE = 'Now, from a city counting rat tails to an emperor counting prices.';

/** A frame with its ask where it belongs: T1 opens with it, then bridges. */
const frame = (t1: FrameCheckBlock[], other: Partial<Record<'INTRO' | 'T2' | 'CONCLUSION', FrameCheckBlock[]>> = {}): FrameCheckSection[] => [
  section('INTRO', 2, other.INTRO ?? [framing("Hi, I'm Professor Quill, and this is Say What? That Actually Happened.")]),
  section('T1', 3, t1),
  section('T2', 4, other.T2 ?? [framing('And that brings us to the last one.')]),
  section('CONCLUSION', 5, other.CONCLUSION ?? [framing('Every one of these sounded sensible on paper. See you next time.')]),
];
const kinds = (f: ReturnType<typeof checkSubscribeAsk>) => f.map((x) => [x.kind, x.severity, x.ref ?? null]);

describe('the channel setting (publishing.subscribeAsk, publishing.resolution)', () => {
  it('both are optional: a channel without them asks nothing and finishes at 1080p, as before', () => {
    const parsed = ChannelPublishing.parse({});
    expect(parsed.subscribeAsk).toBeUndefined();
    expect(parsed.resolution).toBeUndefined();
    expect(subscribeAskOf({ publishing: parsed })).toBeNull();
    expect(masterResolutionOf({ publishing: parsed })).toBe('1080p');
    const set = ChannelPublishing.parse({ subscribeAsk: 'after-first-story', resolution: '2160p' });
    expect([set.subscribeAsk, set.resolution]).toEqual(['after-first-story', '2160p']);
  });

  it("reads 'after-first-story' and '2160p'; anything else is refused", () => {
    expect(subscribeAskOf({ publishing: { subscribeAsk: 'after-first-story' } })).toBe('after-first-story');
    expect(masterResolutionOf({ publishing: { resolution: '2160p' } })).toBe('2160p');
    expect(subscribeAskOf(null)).toBeNull();
    expect(masterResolutionOf(undefined)).toBe('1080p');
    const shape = ChannelPublishing.shape;
    expect(shape.subscribeAsk.safeParse('after-first-story').success).toBe(true);
    expect(shape.subscribeAsk.safeParse('at-the-end').success).toBe(false);
    expect(shape.resolution.safeParse('2160p').success).toBe(true);
    expect(shape.resolution.safeParse('1440p').success).toBe(false);
  });
});

describe('which part asks (subscribeAskPart, askAim)', () => {
  const parts = [
    { key: 'COLD_OPEN', role: 'COLD_OPEN' },
    { key: 'INTRO', role: 'INTRO' },
    { key: 'T1', role: 'TRANSITION' },
    { key: 'T2', role: 'TRANSITION' },
    { key: 'T3', role: 'TRANSITION' },
    { key: 'CONCLUSION', role: 'CONCLUSION' },
  ];

  it('the transition after the first story asks, where the channel asks; none does where it does not', () => {
    expect(subscribeAskPart(parts, 'after-first-story')).toBe('T1');
    expect(subscribeAskPart(parts, null)).toBeNull();
    expect(subscribeAskPart(parts.filter((p) => p.role !== 'TRANSITION'), 'after-first-story')).toBeNull();
  });

  it("in a four-story episode the ask lands about a quarter of the way in: after the first story, before the 30% the owner named", () => {
    // Cold open 45 s, intro 20 s, four stories of eight minutes, transitions of 10 s, a conclusion of 60 s.
    const before = 45 + 20 + 8 * 60;
    const total = before + 3 * 10 + 3 * 8 * 60 + 60;
    expect(before / total).toBeGreaterThan(0.2);
    expect(before / total).toBeLessThan(0.3);
  });

  it("the asking part's aim grows by the ask's words, never past its maximum (its planned length holds)", () => {
    const words = wordBudget({ min: 5, max: 15 });
    expect(askAim(words, words.target)).toBe(Math.min(words.max, words.target + SUBSCRIBE_ASK_AIM_WORDS));
    expect(askAim(words, words.target)).toBeLessThanOrEqual(words.max);
    expect(askAim({ max: 100 }, 20)).toBe(20 + SUBSCRIBE_ASK_AIM_WORDS);
  });
});

describe('the checks (checkSubscribeAsk)', () => {
  it('T1 opening with one short FRAMING ask, then the bridge: nothing to find', () => {
    expect(spokenWordCount(ASK)).toBeLessThanOrEqual(SUBSCRIBE_ASK_MAX_WORDS);
    expect(checkSubscribeAsk(frame([framing(ASK), framing(BRIDGE)]), 'T1')).toEqual([]);
    // "Subscribing" asks too.
    expect(checkSubscribeAsk(frame([framing('Consider subscribing, there is plenty more to come.'), framing(BRIDGE)]), 'T1')).toEqual([]);
  });

  it('a missing ask is a problem of the part that should open with it', () => {
    const f = checkSubscribeAsk(frame([framing(BRIDGE)]), 'T1');
    expect(kinds(f)).toEqual([['SUBSCRIBE', 'PROBLEM', null]]);
    expect(f[0]!.detail).toContain('Section 3 (T1): it opens with the episode\'s one ask to subscribe, which it does not say');
  });

  it('a second ask, in the same part or another, is a problem; the conclusion is the usual place a writer slips one in', () => {
    const twice = checkSubscribeAsk(frame([framing(`${ASK} Seriously, subscribe.`), framing(BRIDGE)]), 'T1');
    expect(twice.find((x) => x.severity === 'PROBLEM')?.detail).toContain('asks the viewer to subscribe 2 times: ask once');
    const outro = checkSubscribeAsk(frame([framing(ASK), framing(BRIDGE)], { CONCLUSION: [framing("That's all for today. Don't forget to subscribe!")] }), 'T1');
    expect(kinds(outro)).toEqual([['SUBSCRIBE', 'PROBLEM', '5.1']]);
    expect(outro[0]!.detail).toContain('only T1 asks the viewer to subscribe, once');
  });

  it('a story\'s own word is no ask: "subscribers", "subscription", "subscribed", and any line that cites the record', () => {
    const story = [framing('A newspaper lost half its subscribers in a week, and its subscription office closed.'), framing('Everyone had subscribed.')];
    expect(checkSubscribeAsk(frame([framing(ASK), framing(BRIDGE)], { T2: story }), 'T1')).toEqual([]);
    const quoted = [doc('The advertisement read: subscribe today and save.', ['S2:C004'])];
    expect(checkSubscribeAsk(frame([framing(ASK), framing(BRIDGE)], { T2: quoted }), 'T1')).toEqual([]);
  });

  it('the ask is the presenter\'s own line: in a block that states facts it is a problem', () => {
    const f = checkSubscribeAsk(frame([doc(`${ASK} The rat bounty paid one cent a tail.`, ['S1:C001']), framing(BRIDGE)]), 'T1');
    expect(kinds(f)).toEqual([['SUBSCRIBE', 'PROBLEM', '3.1']]);
    expect(f[0]!.detail).toContain('a FRAMING block of its own that cites no claim');
  });

  it('a long ask, or one in the last block where the hook goes, is a warning', () => {
    const long = 'If you have been enjoying these strange true stories so far then please do subscribe to the channel because there are many more.';
    expect(spokenWordCount(long)).toBeGreaterThan(SUBSCRIBE_ASK_MAX_WORDS);
    expect(kinds(checkSubscribeAsk(frame([framing(long), framing(BRIDGE)]), 'T1'))).toEqual([['SUBSCRIBE', 'WARNING', '3.1']]);
    expect(kinds(checkSubscribeAsk(frame([framing(BRIDGE), framing(ASK)]), 'T1'))).toEqual([['SUBSCRIBE', 'WARNING', '3.2']]);
    // A one-block transition may carry the ask and the bridge together.
    expect(checkSubscribeAsk(frame([framing(`${ASK} ${BRIDGE}`)]), 'T1')).toEqual([]);
  });

  it('runs only where the channel asks: validateFrame reports every finding, the pre-checks only the problems', () => {
    const sections = frame([framing(BRIDGE), framing(ASK)], { CONCLUSION: [framing('Subscribe for more!')] });
    const rules = { resolvable: new Set<string>(), payoff: new Set<string>(), parts: [] } as unknown as Parameters<typeof validateFrame>[1];
    expect(validateFrame(sections, rules).filter((f) => f.kind === 'SUBSCRIBE')).toEqual([]);
    const asked = validateFrame(sections, { ...rules, subscribeAsk: { key: 'T1' } }).filter((f) => f.kind === 'SUBSCRIBE');
    expect(asked.map((f) => f.severity).sort()).toEqual(['PROBLEM', 'WARNING']);

    const meta = {
      parts: [],
      stories: [],
      order: [],
      ownWords: [],
      unchecked: [],
      subscribeAsk: { key: 'T1' },
    } as unknown as EpisodeScriptMeta;
    const pre = framePrechecks(meta, sections).filter((f) => f.kind === 'SUBSCRIBE');
    expect(pre.map((f) => f.severity)).toEqual(['PROBLEM']);
    expect(framePrechecks({ ...meta, subscribeAsk: undefined } as EpisodeScriptMeta, sections).filter((f) => f.kind === 'SUBSCRIBE')).toEqual([]);
  });
});

describe("the frame's quality report", () => {
  it('shows the ask check only on a frame written with the ask: FAIL on a problem, WARN on a warning', () => {
    const extra = { factCheck: { verdict: 'fine (test)', issues: [] }, carried: [], unavailable: null, stories: [] };
    expect(frameReport([], extra).checks.some((c) => c.id === 'episode.subscribe')).toBe(false);
    const ok = frameReport([], { ...extra, subscribeAsk: true }).checks.find((c) => c.id === 'episode.subscribe');
    expect(ok).toMatchObject({ status: 'PASS', label: 'One ask to subscribe, straight after the first story' });
    const missing = checkSubscribeAsk(frame([framing(BRIDGE)]), 'T1');
    expect(frameReport(missing, { ...extra, subscribeAsk: true }).checks.find((c) => c.id === 'episode.subscribe')?.status).toBe('FAIL');
    const last = checkSubscribeAsk(frame([framing(BRIDGE), framing(ASK)]), 'T1');
    expect(frameReport(last, { ...extra, subscribeAsk: true }).checks.find((c) => c.id === 'episode.subscribe')?.status).toBe('WARN');
  });
});

describe("the writer's context, the repair and the fact check", () => {
  const part = (seq: number, key: string, role: FramePart['role'], s: { min: number; max: number }, between: [string, string] | null, ahead: string[], title: string, ask = false): FramePart => ({
    seq,
    key,
    role,
    seconds: s,
    words: wordBudget(s),
    aim: ask ? askAim(wordBudget(s), wordBudget(s).target) : wordBudget(s).target,
    between,
    ahead,
    title,
    ...(ask ? { subscribeAsk: true } : {}),
  });
  const union = EvidenceBase.union([
    { prefix: 'S1', base: new EvidenceBase(fakeEvidenceInput()) },
    { prefix: 'S2', base: new EvidenceBase(fakeEvidenceInput()) },
  ]);
  const keys = [...union.claims.keys()];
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
  const context = (ask: boolean): EpisodeFrameContext =>
    ({
      episode: { id: 'e', theme: 'Money that stopped working', logline: 'Three times money broke.', whyItWorks: 'Because.', orderVersion: 1 },
      order: ['COLD_OPEN', 'INTRO', 'S1', 'T1', 'S2', 'CONCLUSION'],
      parts: [
        part(1, 'COLD_OPEN', 'COLD_OPEN', { min: 30, max: 60 }, null, ['S1', 'S2'], 'Cold open'),
        part(2, 'INTRO', 'INTRO', { min: 20, max: 40 }, null, ['S1', 'S2'], 'Introduction'),
        part(3, 'T1', 'TRANSITION', { min: 5, max: 15 }, ['S1', 'S2'], ['S2'], 'T1 (S1 → S2)', ask),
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
      subscribeAsk: ask ? { key: 'T1' } : null,
    }) as EpisodeFrameContext;

  it('the asking part says so on its line, and one section tells the writer how to ask; without the ask neither appears', () => {
    const asked = renderFrameContext(context(true));
    const plain = renderFrameContext(context(false));
    expect(asked).toContain('3. T1 — T1 (S1 → S2): ');
    expect(asked).toContain('; it opens with the ask to subscribe (below)');
    expect(asked).toContain('# The ask to subscribe (T1, straight after S1)');
    expect(asked).toContain(`one short sentence of at most ${SUBSCRIBE_ASK_MAX_WORDS} words that says the word "subscribe"`);
    expect(asked).toContain('No other part asks the viewer to subscribe, and no part asks them to like, comment or turn on notifications.');
    expect(plain).not.toContain('subscribe');
    // Writing T1 alone, the writer is still told how to ask.
    expect(renderFrameContext(context(true), new Set([3]))).toContain('# The ask to subscribe (T1, straight after S1)');
  });

  it('the rules read the ask from the context', () => {
    expect(frameRulesOf(context(true)).subscribeAsk).toEqual({ key: 'T1' });
    expect(frameRulesOf(context(false)).subscribeAsk).toBeUndefined();
  });

  it('the repair and the fact check are told of the ask only where the episode asks', () => {
    for (const opening of ['TEASER', 'TITLE_FLASH'] as const) {
      const repair = episodeRepairSystemPrompt(opening, { subscribeAsk: true });
      expect(repair.startsWith(episodeRepairSystemPrompt(opening))).toBe(true);
      expect(repair).toContain('THE ASK TO SUBSCRIBE. A missing ask is one short FRAMING sentence that says "subscribe"');
      expect(episodeRepairSystemPrompt(opening, { subscribeAsk: false })).toBe(episodeRepairSystemPrompt(opening));
      const fact = episodeFactCheckSystemPrompt(opening, { subscribeAsk: true });
      expect(fact.startsWith(episodeFactCheckSystemPrompt(opening))).toBe(true);
      expect(fact).toContain("is the channel's own FRAMING line and states no fact: leave it exactly as it is");
      expect(episodeFactCheckSystemPrompt(opening, {})).toBe(episodeFactCheckSystemPrompt(opening));
    }
  });
});

describe("the frame's rubric with the ask", () => {
  it('judges the transitions expecting the one ask (version +subscribe); every other criterion is word for word the same', () => {
    for (const [opening, base] of [
      ['TEASER', EPISODE_SCRIPT_RUBRIC],
      ['TITLE_FLASH', EPISODE_SCRIPT_TITLE_FLASH_RUBRIC],
    ] as const) {
      const r = episodeScriptRubric(opening, { subscribeAsk: true });
      expect(Rubric.safeParse(r).success).toBe(true);
      expect(r.version).toBe(`${base.version}+subscribe`);
      expect(r.criteria.map((c) => [c.id, c.weight, c.passAt])).toEqual(base.criteria.map((c) => [c.id, c.weight, c.passAt]));
      expect(r.criteria.find((c) => c.id === 'transitions')!.question).toBe(SUBSCRIBE_TRANSITIONS_QUESTION);
      expect(r.criteria.filter((c) => c.id !== 'transitions')).toEqual(base.criteria.filter((c) => c.id !== 'transitions'));
      expect(episodeScriptRubric(opening, { subscribeAsk: false })).toBe(base);
    }
    expect(SUBSCRIBE_TRANSITIONS_QUESTION).toContain('an ask anywhere else, or a second one, fails this criterion');
  });
});
