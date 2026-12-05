import { balancedByEra, bandLimits, eraPoints, eraRange, eraScopeWords, eraSpread, inEraScope, rangeWords, recentFrom, sumUsd, type ChannelProfile, type EpisodeTopicIdeasView, type EraPolicy, type GuideRule, type TopicIdeasFreshView } from '@docengine/core';
import { libraryCaller } from '@docengine/animation';
import { channelConfigById } from '@docengine/channel';
import type { ChannelTopicIdeas, Database } from '@docengine/database';
import { ConflictError, DomainError, NotFoundError, silentLogger, type Logger } from '@docengine/pipeline';
import { ProviderError, type ProviderSet } from '@docengine/providers';
import { z } from 'zod';
import { ideaWords, repeats } from '../ideas.ts';

/**
 * Topic ideas for the New video sheet's "What's it about?" (TOPICS-1): topics only, a few words each ("Fixes that
 * made things worse"), never stories: the research finds the stories once the owner picks a topic and taps Find
 * stories. One call to the AI provider makes a set for any channel from its newest guide (what it is, its subjects,
 * its personality, its never rules), leaving out the topics and themes its episodes were pitched with; the set is
 * stored per channel (channel_topic_ideas), so the list opens at once and costs nothing per visit.
 *
 * The call goes the pitch writer's way: the AI slot, the Ideas agent's model (IDEAS_MODEL; unset: the provider's
 * default), the provider_calls ledger (no project), and a MOCK provider answers from its registered fixture, labelled
 * MOCK. A bad answer (one the schema refuses, or one with too few new topics) is asked again once.
 *
 * A set is made in the background when readiness is read for a channel that can start an episode and has none, or
 * fewer than REFILL_BELOW unused topics (not again within REFILL_PAUSE_MS of the last attempt); and when the owner taps
 * "Fresh ideas". The row's making_since is the claim: two sets of a channel are never made at once.
 *
 * A channel with an era policy (its commissioning's `era`, ERA-1, SW-036; Say What? is mixed) is asked another way:
 * each topic with its era span ("1902", "2010s", "301 AD and 2008"), and a topic outside the channel's years is left
 * out (inEraScope). Mixed: about `modernShare` (default half) from the last `recentYears` years; code checks the spread
 * (eraSpread) and, when one band holds too many, asks once more, telling the writer what was wrong; a second lopsided
 * answer is cut to a spread the policy accepts (balancedByEra), and is a bad answer if fewer than MIN_KEPT topics are
 * left. Historic and modern: the years only, no spread. The set is stored with each topic's era, and the dropdown
 * shows it beside the topic. A channel without the policy is asked, checked and stored byte for byte as before.
 */

export const TOPIC_IDEAS_TASK = 'episode.topic-ideas';
export const TOPIC_IDEAS_PROMPT_VERSION = 'topic-ideas-1.0-2026-12-05';
/** A channel with an era policy is asked under its own task (its MOCK answer carries eras) and prompt version. */
export const TOPIC_IDEAS_ERA_TASK = 'episode.topic-ideas.era';
export const TOPIC_IDEAS_ERA_PROMPT_VERSION = 'topic-ideas-1.1-era-2026-12-06';
/** An era label's longest wording (characters). */
export const ERA_LABEL_MAX_CHARS = 40;
/** How many topics one call asks for. */
export const TOPIC_IDEAS_ASKED = 15;
/** A topic's longest wording (characters). */
export const TOPIC_MAX_CHARS = 48;
/** Fewer unused topics than this: a new set is made in the background when readiness is read. */
export const REFILL_BELOW = 5;
/** The channel's newest episodes whose topics and themes count as used. */
export const USED_LOOKBACK = 50;
/** No background set is started within this long of the last attempt (made or failed): a channel never loops. */
export const REFILL_PAUSE_MS = 10 * 60_000;
/** A claim older than this is taken as dead (the process stopped under it). */
export const MAKING_STALE_MS = 5 * 60_000;
/** An answer that keeps fewer new topics than this is a bad answer. */
const MIN_KEPT = REFILL_BELOW;
const MAX_TOKENS = 8_000;
const ATTEMPTS = 2;

/** What the sheet says when no set could be made (the API's words; the sheet adds what the owner can do). */
export const TOPIC_IDEAS_FAILED = "Couldn't get topic ideas just now";
/** The owner's tap on "Fresh ideas" while a set is being made. */
export const TOPIC_IDEAS_BUSY = 'Topic ideas are being made right now: they will be on the list in a moment';

/** The answer: topics only. Each at most TOPIC_MAX_CHARS characters with no digits (the channel's no-numbers rule). */
const TopicLine = z
  .string()
  .trim()
  .min(3)
  .max(TOPIC_MAX_CHARS)
  .refine((t) => !/\d/.test(t), 'a topic has no digits');
export const TopicIdeasOutput = z.object({ topics: z.array(TopicLine).min(MIN_KEPT).max(20) }).strict();
export type TopicIdeasOutput = z.infer<typeof TopicIdeasOutput>;

/** An era label: the year, decade or century of the stories a topic has in mind ("1902", "2010s", "301 AD and 2008"). */
const EraLabel = z
  .string()
  .trim()
  .min(1)
  .max(ERA_LABEL_MAX_CHARS)
  .refine((e) => eraPoints(e, new Date().getUTCFullYear()).length > 0, 'an era names a year, a decade, a century or the present');
/** One topic of a channel with an era policy: the topic (as any channel's) and its era span. */
export const EraTopicLine = z.object({ topic: TopicLine, era: EraLabel }).strict();
export type EraTopicLine = z.infer<typeof EraTopicLine>;
/** The answer of a channel with an era policy: each topic with its era. */
export const EraTopicIdeasOutput = z.object({ topics: z.array(EraTopicLine).min(MIN_KEPT).max(20) }).strict();
export type EraTopicIdeasOutput = z.infer<typeof EraTopicIdeasOutput>;

/** The MOCK provider's answer: placeholders labelled MOCK, never ideas presented as real. */
const MOCK_WORDS = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel', 'india', 'juliett', 'kilo', 'lima', 'mike', 'november', 'oscar'] as const;
export const MOCK_TOPIC_IDEAS: TopicIdeasOutput = { topics: MOCK_WORDS.map((w) => `MOCK topic idea ${w}`) };
/** The MOCK eras: a spread Say What?'s policy accepts (in 2026: 8 recent, 6 earlier, 1 of both), labelled MOCK by their topics. */
const MOCK_ERAS = ['1902', '2010s', '301 AD and 2008', '1620s', '2019', '17th century', '2008', 'present', '1990s', '1518', '2021', '1850s', '1990s and 2020s', '1959', '2015'] as const;
/** The MOCK answer for a channel with an era policy: the same placeholders, each with an era. */
export const MOCK_ERA_TOPIC_IDEAS: EraTopicIdeasOutput = { topics: MOCK_TOPIC_IDEAS.topics.map((topic, i) => ({ topic, era: MOCK_ERAS[i]! })) };
/** The fixtures the MOCK AI provider is created with (the composition root registers them). */
export const TOPIC_IDEAS_MOCK_FIXTURES: Record<string, unknown> = { [TOPIC_IDEAS_TASK]: MOCK_TOPIC_IDEAS, [TOPIC_IDEAS_ERA_TASK]: MOCK_ERA_TOPIC_IDEAS };

// ── Used topics ──────────────────────────────────────────────────────────────

/** A topic's key: lower case, accents and punctuation gone, single spaces. */
export function topicKey(topic: string): string {
  return topic
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Whether the topic is one the channel used: the same words, or a close repeat of one (repeats: shared content words). */
export function isUsedTopic(topic: string, used: readonly string[]): boolean {
  const key = topicKey(topic);
  if (!key) return true;
  return used.some((u) => topicKey(u) === key) || (ideaWords(topic).size > 0 && repeats(topic, used) !== null);
}

/** The topics no episode used, in order, each once. */
export function unusedTopics(topics: readonly string[], used: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of topics) {
    const key = topicKey(t);
    if (!key || seen.has(key) || isUsedTopic(t, used)) continue;
    seen.add(key);
    out.push(t);
  }
  return out;
}

/** The topics and themes of the channel's newest USED_LOOKBACK episodes (an episode counts once it is pitched). */
export async function usedTopics(db: Database, channelId: string): Promise<string[]> {
  const rows = await db.episode.findMany({ where: { channelId }, orderBy: { createdAt: 'desc' }, take: USED_LOOKBACK, select: { theme: true, settings: true } });
  const seen = new Set<string>();
  const out: string[] = [];
  for (const r of rows) {
    const asked = (r.settings as { topic?: unknown } | null)?.topic;
    for (const t of [typeof asked === 'string' ? asked : null, r.theme]) {
      const key = t ? topicKey(t) : '';
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push(t!.trim());
    }
  }
  return out;
}

// ── The refill rule ──────────────────────────────────────────────────────────

type RowState = Pick<ChannelTopicIdeas, 'generatedAt' | 'failedAt' | 'makingSince'>;

/** A set is being made: claimed, and the claim not stale. */
export const isMaking = (row: Pick<RowState, 'makingSince'> | null, now: Date, staleMs = MAKING_STALE_MS): boolean => !!row?.makingSince && now.getTime() - row.makingSince.getTime() < staleMs;

/**
 * Whether reading readiness starts a set in the background: the channel can start an episode, none is being made, it
 * has fewer than REFILL_BELOW unused topics (none counts), and its last attempt (made or failed) is older than the pause.
 */
export function refillDue(o: { ready: boolean; row: RowState | null; unused: number; now: Date; pauseMs?: number; staleMs?: number }): boolean {
  if (!o.ready || o.unused >= REFILL_BELOW || isMaking(o.row, o.now, o.staleMs)) return false;
  const pause = o.pauseMs ?? REFILL_PAUSE_MS;
  const recent = (d: Date | null | undefined) => !!d && o.now.getTime() - d.getTime() < pause;
  return !recent(o.row?.generatedAt) && !recent(o.row?.failedAt);
}

/** The last attempt failed and no set was made since. */
export const lastFailed = (row: Pick<RowState, 'generatedAt' | 'failedAt'> | null): boolean => !!row?.failedAt && (!row.generatedAt || row.failedAt > row.generatedAt);

// ── The prompt ───────────────────────────────────────────────────────────────

export const TOPIC_IDEAS_SYSTEM = [
  "You suggest topics for a documentary channel's episodes. An episode tells several true stories on one topic; a topic is a few words that name what the stories have in common.",
  'You suggest topics only. Never name a story, a person, a place or a date: the studio researches the stories once the owner picks a topic.',
  'Every topic must be one that many real, well-documented stories can fill, from different places and times. Never a topic that needs invented or exaggerated stories.',
].join('\n');

/**
 * The system for a channel with an era policy: the same, but each topic carries its era beside it (never in it), and
 * the last line says which times the channel tells (eraScopeWords).
 */
export function topicIdeasEraSystem(era: EraPolicy, year: number): string {
  const lines = TOPIC_IDEAS_SYSTEM.split('\n');
  const scope =
    era.mix === 'mixed' && !era.years
      ? 'The channel tells modern and historic stories alike: a topic may be all modern, all historic, or both.'
      : `The channel tells ${eraScopeWords(era, year)}: every topic draws on stories from those times.`;
  return [
    lines[0]!,
    'You suggest topics only. Never name a story, a person, a place or a date in a topic: the studio researches the stories once the owner picks a topic. Beside each topic you give only its era: the year, decade or century its stories come from.',
    lines[2]!,
    scope,
  ].join('\n');
}

/** The never rules every channel's topics keep (its own hard failures and guide rules are added to them). */
export const TOPIC_NEVER = [
  'listicle hype ("crazy", "insane", "you won\'t believe", "shocking")',
  'numbers in a topic: no digits, no counts, no years',
  'mockery of victims: a topic about a disaster, a crime or a cruelty is about what happened, never a joke at the expense of the people it happened to',
  'invented drama: nothing the records cannot support',
] as const;

/** The shapes that work for long curiosity documentaries (described, never another channel's own wording). */
export const TOPIC_FORMATS = [
  'superlatives: the worst, strangest, deadliest or most expensive of something in history',
  'things that turned out to be true',
  'mysteries finally solved',
  'places almost no one may visit',
  'the surprising origins of famous things',
  'myths most people still believe',
  'jobs and inventions of the past',
] as const;

/**
 * The shapes for a channel with an era policy (ERA-1): the same kinds of topic with no time of their own, and one more
 * that names the recent. Never "in history" or "of the past": the era comes from the topic.
 */
export const ERA_TOPIC_FORMATS = [
  'superlatives: the worst, strangest, deadliest or most expensive of something, from any time',
  'things that turned out to be true',
  'mysteries finally solved',
  'places almost no one may visit',
  'the surprising origins of famous things',
  'myths most people still believe',
  'jobs and inventions that vanished, or arrived too early',
  'things that happened in our own lifetimes and still sound made up',
] as const;

/** The shapes for a channel of modern stories only (an era policy of 'modern'): the same kinds of topic, in our own times. */
export const MODERN_TOPIC_FORMATS = [
  'superlatives: the worst, strangest, costliest or most expensive of something in our own times',
  'things that turned out to be true',
  'mysteries finally solved',
  'places almost no one may visit',
  'the surprising origins of famous things',
  'myths most people still believe',
  'inventions and launches that backfired',
  'things that happened in our own lifetimes and still sound made up',
] as const;

/** The shapes a channel with an era policy is shown: mixed any time, historic the past (TOPIC_FORMATS), modern our own times. */
export const eraTopicFormats = (era: EraPolicy): readonly string[] => (era.mix === 'historic' ? TOPIC_FORMATS : era.mix === 'modern' ? MODERN_TOPIC_FORMATS : ERA_TOPIC_FORMATS);

/** Examples of eras for each policy: labels only, never stories to pitch (mixed: modern and historic side by side). */
const ERA_EXAMPLES: Record<EraPolicy['mix'], string> = {
  mixed: '"1902", "2010s", "17th century", "301 AD and 2008", "2019 and 2023", "1850s and 1990s"',
  historic: '"1902", "17th century", "1630s", "301 AD", "1850s and 1890s", "5th century BC"',
  modern: '"2010s", "2019", "1990s", "2008", "2019 and 2023", "present"',
};

/** The evidence line every era policy keeps: a recent story as strict as an old one. */
const RECENT_EVIDENCE = '- A recent story needs the same evidence as an old one: named, dated and sourced (court records, official reports, published data, reporting by name and date), never rumour, and never a laugh at a living private person.';

/**
 * The era section of the prompt for a channel with an era policy: the times asked for (mixed: the spread; historic and
 * modern: the channel's years, no spread), and how each topic says its era.
 */
export function eraSection(era: EraPolicy, count: number, year: number): string {
  const since = recentFrom(year, era.recentYears);
  const range = eraRange(era, year);
  const label = `- Give each topic its era: the year, decade or century of the stories you have in mind, at most ${ERA_LABEL_MAX_CHARS} characters (${ERA_EXAMPLES[era.mix]}). The era is a label beside the topic: the topic itself still has no digits.`;
  if (era.mix !== 'mixed') {
    const what = era.mix === 'historic' ? 'This is a history channel: every topic draws on historic stories' : 'This channel tells modern stories: every topic draws on stories of our own times, very recent ones included';
    return [
      `WHEN THE STORIES HAPPENED (the channel's era policy: ${era.mix === 'historic' ? 'history only' : 'modern only'})`,
      `- ${what}, ${rangeWords(range!)}. A topic whose stories fall outside those years is left out.`,
      label,
      RECENT_EVIDENCE,
    ].join('\n');
  }
  const limits = bandLimits(count, era);
  const modern = era.modernShare ?? 0.5;
  const share =
    modern === 0.5
      ? `about as many should draw on stories from the last ${era.recentYears} years (since ${since}, very recent ones included) as on stories from before ${since}: at most ${limits.recent} of the ${count} in either`
      : `about ${Math.round(modern * 10)} in 10 should draw on stories from the last ${era.recentYears} years (since ${since}, very recent ones included) and the rest on stories from before ${since}: at most ${limits.recent} of the ${count} modern and at most ${limits.earlier} historic`;
  return [
    "WHEN THE STORIES HAPPENED (the channel's era policy: modern, historic or a mix)",
    '- This is not a history channel. An episode may be all modern, all historic, or a mix of both, as its topic decides.',
    ...(range ? [`- Every topic draws on stories ${rangeWords(range)}. A topic whose stories fall outside those years is left out.`] : []),
    `- Across these ${count} topics, ${share}. A topic whose stories span both counts half in each.`,
    label,
    RECENT_EVIDENCE,
  ].join('\n');
}

export interface TopicIdeasPromptInput {
  channel: { name: string; niche: string | null };
  profile: Pick<ChannelProfile, 'identity' | 'editorial'>;
  /** The guide's rules (only those about writing, or other, are read). */
  rules: readonly Pick<GuideRule, 'area' | 'text'>[];
  /** The topics and themes the channel's episodes were pitched with (newest first). */
  used: readonly string[];
  /** The topics of the channel's stored set (a new set suggests others). */
  current: readonly string[];
  count?: number;
  /** This year (the era policy's recent band is counted back from it; default: the clock's). */
  year?: number;
  /** Why the last answer was asked again: its era spread, in a sentence (an era policy only). */
  refused?: string | null;
}

const bullets = (lines: readonly string[], none = '- none') => (lines.length ? lines.map((l) => `- ${l}`).join('\n') : none);

/** The user message: the channel from its guide, its never rules, the formats, what not to repeat, and the ask. */
export function topicIdeasPrompt(a: TopicIdeasPromptInput): string {
  const id = a.profile.identity;
  const count = a.count ?? TOPIC_IDEAS_ASKED;
  const channel = [
    `- Name: ${a.channel.name}`,
    a.channel.niche ? `- Niche: ${a.channel.niche}` : null,
    `- What it is: ${id.descriptor}`,
    id.tagline ? `- Tagline: ${id.tagline}` : null,
    id.promise ? `- Its promise: ${id.promise}` : null,
    id.audience ? `- Audience: ${id.audience}` : null,
    a.profile.editorial.subjects.length ? `- Subjects: ${a.profile.editorial.subjects.join('; ')}` : null,
    id.personality.length ? `- Personality: ${id.personality.join(', ')}` : null,
  ].filter((x): x is string => x !== null);
  const never = [
    ...TOPIC_NEVER,
    ...a.profile.editorial.commissioning.hardFailures.map((h) => `a topic whose stories would fail this: ${h.replace(/\.$/, '')}`),
    ...a.rules.filter((r) => r.area === 'writing' || r.area === 'other').map((r) => r.text.replace(/\s+/g, ' ').trim()),
  ];
  const era = a.profile.editorial.commissioning.era;
  const year = a.year ?? new Date().getUTCFullYear();
  return [
    'THE CHANNEL',
    ...channel,
    '',
    'WHAT IT NEVER DOES',
    bullets(never),
    '',
    'SHAPES THAT WORK FOR LONG CURIOSITY DOCUMENTARIES (use them as shapes, in your own words, and vary them; a topic may follow none of them):',
    bullets(era ? eraTopicFormats(era) : TOPIC_FORMATS),
    '',
    ...(era ? [eraSection(era, count, year), ''] : []),
    'TOPICS AND THEMES THE CHANNEL HAS USED (never suggest one of these again, or one close to it):',
    bullets(a.used),
    '',
    'TOPICS ON ITS CURRENT LIST (suggest others):',
    bullets(a.current),
    '',
    `Suggest ${count} topics for this channel's episodes. Each one:`,
    `- a few words, at most ${TOPIC_MAX_CHARS} characters, in sentence case, with no full stop`,
    '- no digits and no numbers',
    "- in the channel's subjects and personality, and true to everything it never does",
    '- broad enough for at least five real, well-documented stories from different places and times',
    ...(era ? ['- with its era beside it, as above'] : []),
    'Make them different from each other in subject and in shape.',
    'Never name, quote or imitate another channel, programme, book or their titles: the wording is your own.',
    ...(era && a.refused ? ['', `YOUR LAST SET WAS ASKED AGAIN: ${a.refused}. Suggest a new set that keeps to the era policy.`] : []),
  ].join('\n');
}

// ── One set ──────────────────────────────────────────────────────────────────

export interface TopicIdeasDeps {
  db: Database;
  providers: Pick<ProviderSet, 'ai'>;
  /** The Ideas agent's model (IDEAS_MODEL; unset: the provider's default). */
  model?: string;
  logger?: Logger;
  /** Overrides for tests: the refill pause and the stale claim (ms). */
  pauseMs?: number;
  staleMs?: number;
  /** Override for tests: this year, from which an era policy's recent band is counted back (default: the clock's). */
  year?: number;
}

export interface MadeTopicIdeas {
  /** The new topics, unused and each once (at most the number asked). */
  topics: string[];
  /** Each topic's era span, for a channel with an era policy (absent for any other channel). */
  eras?: Record<string, string>;
  mock: boolean;
  /** The calls' cost by the price table, a retry included; null when one of them is unpriced. */
  costUsd: number | null;
  /** The model that answered (null: not reported). */
  model: string | null;
  /** How many calls were made (2: the first answer was bad). */
  calls: number;
}

/** No set could be made: the owner is told in plain words (503), and the sheet keeps what it has. */
export class TopicIdeasFailedError extends DomainError {
  constructor(readonly why: string) {
    super(TOPIC_IDEAS_FAILED, 503, 'TOPIC_IDEAS_UNAVAILABLE');
  }
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * One set of topic ideas for the channel: one call (a second when the first answer is bad), each in the ledger. The
 * answer's topics are kept when new (not used by the channel, not twice); fewer than MIN_KEPT kept is a bad answer.
 */
export async function makeTopicIdeas(deps: TopicIdeasDeps, channelId: string, current: readonly string[] = []): Promise<MadeTopicIdeas> {
  const { db, providers } = deps;
  const [config, used] = await Promise.all([channelConfigById(db, channelId), usedTopics(db, channelId)]);
  const channel = config.channel!;
  const era = config.profile.editorial.commissioning.era;
  if (era) return makeEraTopicIdeas(deps, { channel, profile: config.profile, rules: config.guide?.content.rules ?? [], used, current, era });
  const content = topicIdeasPrompt({ channel: { name: channel.name, niche: channel.niche }, profile: config.profile, rules: config.guide?.content.rules ?? [], used, current });
  const call = libraryCaller(db, providers as ProviderSet, {});
  const callIds: string[] = [];
  let problem = 'no answer';
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    try {
      const r = await call(
        'ai',
        'generateObject',
        () =>
          providers.ai.generateObject({
            task: TOPIC_IDEAS_TASK,
            schema: TopicIdeasOutput,
            schemaName: 'TopicIdeas',
            system: TOPIC_IDEAS_SYSTEM,
            messages: [{ role: 'user', content }],
            effort: 'low',
            maxTokens: MAX_TOKENS,
            ...(deps.model ? { model: deps.model } : {}),
          }),
        { request: { task: TOPIC_IDEAS_TASK, channel: channel.slug, count: TOPIC_IDEAS_ASKED, attempt, promptVersion: TOPIC_IDEAS_PROMPT_VERSION }, summarize: (x) => ({ topics: x.object.topics.length }), onRecorded: (id) => callIds.push(id) },
      );
      const kept = unusedTopics(r.object.topics, used).slice(0, TOPIC_IDEAS_ASKED);
      if (kept.length >= MIN_KEPT) {
        const cost = await costOf(db, callIds);
        return { topics: kept, mock: r.meta.mock, costUsd: cost, model: r.meta.model ?? null, calls: callIds.length };
      }
      problem = `the answer kept ${kept.length} new topics of ${r.object.topics.length}`;
    } catch (err) {
      // A bad answer (the schema refused it) is retryable; anything else (a refusal, no MOCK fixture, a cut-off answer) is not asked again.
      if (!(err instanceof ProviderError) || !err.retryable) throw new TopicIdeasFailedError(message(err));
      problem = message(err);
    }
    (deps.logger ?? silentLogger).warn({ channelId, attempt, problem }, 'topic ideas: a bad answer');
  }
  throw new TopicIdeasFailedError(problem);
}

/**
 * One set for a channel with an era policy: each topic with its era. A topic whose era is outside the channel's years
 * (inEraScope: its `years`, else historic before the modern band, modern within it) is left out. For a mixed policy a
 * set whose spread it refuses (eraSpread) is asked again once, the writer told what was wrong, and a second lopsided
 * set is cut to a spread the policy accepts (balancedByEra); historic and modern have no spread. Too few left
 * (fewer than MIN_KEPT) is asked again once too, and then a bad answer, as for any channel.
 */
async function makeEraTopicIdeas(
  deps: TopicIdeasDeps,
  a: { channel: { slug: string; name: string; niche: string | null }; profile: ChannelProfile; rules: readonly GuideRule[]; used: readonly string[]; current: readonly string[]; era: EraPolicy },
): Promise<MadeTopicIdeas> {
  const { db, providers } = deps;
  const year = deps.year ?? new Date().getUTCFullYear();
  const mixed = a.era.mix === 'mixed';
  const call = libraryCaller(db, providers as ProviderSet, {});
  const callIds: string[] = [];
  let problem = 'no answer';
  let refused: string | null = null;
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    const content = topicIdeasPrompt({ channel: { name: a.channel.name, niche: a.channel.niche }, profile: a.profile, rules: a.rules, used: a.used, current: a.current, year, refused });
    try {
      const r = await call(
        'ai',
        'generateObject',
        () =>
          providers.ai.generateObject({
            task: TOPIC_IDEAS_ERA_TASK,
            schema: EraTopicIdeasOutput,
            schemaName: 'EraTopicIdeas',
            system: topicIdeasEraSystem(a.era, year),
            messages: [{ role: 'user', content }],
            effort: 'low',
            maxTokens: MAX_TOKENS,
            ...(deps.model ? { model: deps.model } : {}),
          }),
        {
          request: { task: TOPIC_IDEAS_ERA_TASK, channel: a.channel.slug, count: TOPIC_IDEAS_ASKED, attempt, promptVersion: TOPIC_IDEAS_ERA_PROMPT_VERSION, era: { ...a.era, year }, asked: refused ? 'again: the era policy' : null },
          summarize: (x) => ({
            topics: x.object.topics.length,
            outside: x.object.topics.filter((t) => !inEraScope(t.era, a.era, year)).length,
            ...(mixed ? { spread: eraSpread(x.object.topics.map((t) => t.era), a.era, year) } : {}),
          }),
          onRecorded: (id) => callIds.push(id),
        },
      );
      const eraOf = new Map<string, string>();
      for (const t of r.object.topics) if (!eraOf.has(t.topic)) eraOf.set(t.topic, t.era);
      const unused: EraTopicLine[] = unusedTopics(r.object.topics.map((t) => t.topic), a.used).map((topic) => ({ topic, era: eraOf.get(topic)! }));
      const inScope: EraTopicLine[] = unused.filter((k) => inEraScope(k.era, a.era, year));
      const outside: number = unused.length - inScope.length;
      const outsideWords: string | null = outside ? `${outside} of the ${unused.length} sit outside the channel's eras (${eraScopeWords(a.era, year)})` : null;
      let kept: EraTopicLine[] = inScope.slice(0, TOPIC_IDEAS_ASKED);
      const spread = mixed ? eraSpread(kept.map((k) => k.era), a.era, year) : null;
      const why: string = [outsideWords, spread && !spread.ok ? spread.problem : null].filter((x): x is string => !!x).join('; ');
      const tooFew = kept.length < MIN_KEPT;
      if ((tooFew || (spread && !spread.ok)) && attempt < ATTEMPTS) {
        refused = why || `only ${kept.length} topics were new`;
        problem = `the era policy: ${refused}`;
      } else {
        if (spread && !spread.ok) kept = balancedByEra(kept, (k) => k.era, a.era, year);
        if (kept.length >= MIN_KEPT && (!mixed || eraSpread(kept.map((k) => k.era), a.era, year).ok)) {
          const cost = await costOf(db, callIds);
          return { topics: kept.map((k) => k.topic), eras: Object.fromEntries(kept.map((k) => [k.topic, k.era])), mock: r.meta.mock, costUsd: cost, model: r.meta.model ?? null, calls: callIds.length };
        }
        problem = why ? `the era policy: ${why}; ${kept.length} topics were left` : `the answer kept ${kept.length} new topics of ${r.object.topics.length}`;
      }
    } catch (err) {
      if (!(err instanceof ProviderError) || !err.retryable) throw new TopicIdeasFailedError(message(err));
      problem = message(err);
    }
    (deps.logger ?? silentLogger).warn({ channelId: a.channel.slug, attempt, problem }, 'topic ideas: a bad answer');
  }
  throw new TopicIdeasFailedError(problem);
}

/** The cost of the calls by the price table (a failed call that billed nothing counts nothing); null if one is unpriced. */
async function costOf(db: Database, callIds: readonly string[]): Promise<number | null> {
  const rows = await db.providerCall.findMany({ where: { id: { in: [...callIds] } }, select: { costBasis: true, estimatedCostUsd: true, actualCostUsd: true } });
  if (rows.some((r) => r.costBasis === 'UNPRICED')) return null;
  return sumUsd(rows.map((r) => (r.actualCostUsd ?? r.estimatedCostUsd)?.toNumber() ?? 0));
}

// ── The service ──────────────────────────────────────────────────────────────

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A stored topic: a string, or (a channel with an era policy) the topic with its era. */
const storedTopic = (t: unknown): { topic: string; era: string | null } | null =>
  typeof t === 'string'
    ? { topic: t, era: null }
    : t && typeof t === 'object' && typeof (t as { topic?: unknown }).topic === 'string'
      ? { topic: (t as { topic: string }).topic, era: typeof (t as { era?: unknown }).era === 'string' ? (t as { era: string }).era : null }
      : null;
const storedOf = (row: Pick<ChannelTopicIdeas, 'topics'> | null) => (Array.isArray(row?.topics) ? (row.topics as unknown[]).map(storedTopic).filter((t) => t !== null) : []);
const topicsOf = (row: Pick<ChannelTopicIdeas, 'topics'> | null): string[] => storedOf(row).map((t) => t.topic);
/** The stored eras of the topics shown (none stored: undefined, so a channel without an era policy reads as before). */
const erasOf = (row: Pick<ChannelTopicIdeas, 'topics'> | null, shown: readonly string[]): { eras: Record<string, string> } | Record<string, never> => {
  const eras = new Map(storedOf(row).flatMap((t) => (t.era ? [[t.topic, t.era] as const] : [])));
  return eras.size ? { eras: Object.fromEntries(shown.flatMap((t) => (eras.has(t) ? [[t, eras.get(t)!]] : []))) } : {};
};

/** A channel as the service needs it. */
export interface TopicChannel {
  id: string;
  slug: string;
  name: string;
  status: string;
}

/**
 * The channels' stored topic ideas: what readiness shows (and the background set it starts), and "Fresh ideas".
 * Background sets run in this process; settled() waits for them (shutdown, tests).
 */
export class TopicIdeasService {
  private readonly logger: Logger;
  private readonly running = new Set<Promise<void>>();

  constructor(private readonly deps: TopicIdeasDeps) {
    this.logger = deps.logger ?? silentLogger;
  }

  /**
   * The channel's topic ideas for readiness: its stored set's unused topics. When the channel can start an episode
   * (`ready`) and refillDue says so, a set is claimed and made in the background (the answer never waits for it).
   */
  async view(channel: TopicChannel, o: { ready: boolean; actor: string }): Promise<EpisodeTopicIdeasView> {
    const { db } = this.deps;
    const [row, used] = await Promise.all([db.channelTopicIdeas.findUnique({ where: { channelId: channel.id } }), usedTopics(db, channel.id)]);
    const topics = unusedTopics(topicsOf(row), used);
    let making = isMaking(row, new Date(), this.deps.staleMs);
    if (!making && channel.status !== 'ARCHIVED' && refillDue({ ready: o.ready, row, unused: topics.length, now: new Date(), ...this.pause() })) {
      // Another reader claimed it (or made a set) since this one read the row: read it again, starting nothing.
      if (!(await this.claim(channel.id, o.actor, true))) return this.view(channel, { ...o, ready: false });
      this.background(channel, topicsOf(row));
      making = true;
    }
    return {
      topics,
      generatedAt: row?.generatedAt?.toISOString() ?? null,
      making,
      failed: !making && lastFailed(row),
      mock: row?.mock ?? false,
      costUsd: row?.costUsd === null || row?.costUsd === undefined ? null : row.costUsd.toNumber(),
      ...erasOf(row, topics),
    };
  }

  /**
   * "Fresh ideas": a new set made now, replacing the stored one (404 for no channel, 409 for an archived channel or
   * while a set is being made, 503 in plain words when none could be made: the stored set is kept).
   */
  async fresh(ref: string, actor: string): Promise<TopicIdeasFreshView> {
    const { db } = this.deps;
    const channel = UUID.test(ref) ? await db.channel.findUnique({ where: { id: ref } }) : await db.channel.findUnique({ where: { slug: ref } });
    if (!channel || channel.internal) throw new NotFoundError('Channel', ref);
    if (channel.status === 'ARCHIVED') throw new ConflictError(`${channel.name} is archived: nothing new is made for it`);
    if (!(await this.claim(channel.id, actor, false))) throw new ConflictError(TOPIC_IDEAS_BUSY);
    const row = await db.channelTopicIdeas.findUnique({ where: { channelId: channel.id } });
    const made = await this.make(channel, topicsOf(row));
    return { topics: made.topics, mock: made.mock, costUsd: made.costUsd, ...(made.eras ? { eras: made.eras } : {}) };
  }

  /** Resolves once no background set is being made (shutdown, tests). */
  async settled(): Promise<void> {
    while (this.running.size) await Promise.allSettled([...this.running]);
  }

  private pause() {
    return { ...(this.deps.pauseMs !== undefined ? { pauseMs: this.deps.pauseMs } : {}), ...(this.deps.staleMs !== undefined ? { staleMs: this.deps.staleMs } : {}) };
  }

  /**
   * Claims the channel's set (making_since = now), in one statement: none is being made (or its claim is stale) and,
   * for a background refill, the last attempt is older than the pause. False: another set is being made (or was just).
   */
  private async claim(channelId: string, actor: string, refill: boolean): Promise<boolean> {
    const staleSec = (this.deps.staleMs ?? MAKING_STALE_MS) / 1000;
    const pauseSec = (this.deps.pauseMs ?? REFILL_PAUSE_MS) / 1000;
    const rows = await this.deps.db.$queryRaw<{ channel_id: string }[]>`
      INSERT INTO channel_topic_ideas (channel_id, making_since, requested_by)
      VALUES (${channelId}::uuid, now(), ${actor})
      ON CONFLICT (channel_id) DO UPDATE SET making_since = now(), requested_by = EXCLUDED.requested_by
       WHERE (channel_topic_ideas.making_since IS NULL OR channel_topic_ideas.making_since < now() - make_interval(secs => ${staleSec}::double precision))
         AND (NOT ${refill}::boolean
              OR ((channel_topic_ideas.generated_at IS NULL OR channel_topic_ideas.generated_at < now() - make_interval(secs => ${pauseSec}::double precision))
                  AND (channel_topic_ideas.failed_at IS NULL OR channel_topic_ideas.failed_at < now() - make_interval(secs => ${pauseSec}::double precision))))
      RETURNING channel_id`;
    return rows.length === 1;
  }

  /** Makes the claimed set and stores it (the claim released either way; a failure recorded with why). */
  private async make(channel: TopicChannel, current: readonly string[]): Promise<MadeTopicIdeas> {
    const { db } = this.deps;
    try {
      const made = await makeTopicIdeas(this.deps, channel.id, current);
      await db.channelTopicIdeas.update({
        where: { channelId: channel.id },
        data: { topics: made.eras ? made.topics.map((topic) => ({ topic, era: made.eras![topic]! })) : made.topics, generatedAt: new Date(), model: made.model, mock: made.mock, costUsd: made.costUsd, makingSince: null, failedAt: null, failure: null },
      });
      this.logger.info({ channelId: channel.id, topics: made.topics.length, calls: made.calls, mock: made.mock, costUsd: made.costUsd }, 'topic ideas made');
      return made;
    } catch (err) {
      const why = err instanceof TopicIdeasFailedError ? err.why : message(err);
      await db.channelTopicIdeas
        .update({ where: { channelId: channel.id }, data: { makingSince: null, failedAt: new Date(), failure: why.slice(0, 1000) } })
        .catch((e: unknown) => this.logger.error({ channelId: channel.id, err: message(e) }, 'topic ideas: the failure could not be recorded'));
      this.logger.warn({ channelId: channel.id, err: why }, 'topic ideas failed');
      throw err instanceof TopicIdeasFailedError ? err : new TopicIdeasFailedError(why);
    }
  }

  private background(channel: TopicChannel, current: readonly string[]): void {
    const work = this.make(channel, current).then(
      () => undefined,
      () => undefined, // recorded on the row and logged by make()
    );
    this.running.add(work);
    void work.finally(() => this.running.delete(work));
  }
}
