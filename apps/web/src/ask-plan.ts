import {
  AUTONOMY_LEVELS,
  type AutonomyLevel,
  type ChannelAutonomyView,
  type EpisodeCost,
  type EpisodeStatus,
  type VoiceRetryView,
} from '@docengine/core';
import { cardOffer } from './attention-plan.ts';
import { dollars } from './episode-plan.ts';
import { withLocal } from './format.ts';
import { levelName } from './judge-plan.ts';
import { spanWords } from './making-plan.ts';

/**
 * The one question before a tap that spends money on a story's pages, where the button shows no price (KI-911): asked
 * once, answered "Yes, go ahead" or "Not now" (components/ask-first.tsx), and "yes" makes the call the button made.
 */
export const ASK_WORDS = {
  /** A finished film packaged for the first time: one paid call writes the words, and the thumbnails are drawn from them. */
  packageFirst: 'Package this video? Titles, a description and thumbnails are made for it. It can spend money.',
  /** The same again: what is shown is replaced, the owner's picks among it too. */
  packageAgain: 'Package this video again? New titles, a new description and new thumbnails are made, and they replace the ones shown here. It can spend money.',
  /** A film approved for publishing at once: it goes to YouTube, as visible as the owner chose. */
  publish: {
    public: 'Publish this video to YouTube as Public? Anyone can find and watch it as soon as the upload ends.',
    unlisted: 'Publish this video to YouTube as Unlisted? Only people with the link can watch it.',
    private: 'Publish this video to YouTube as Private? Only you can see it.',
  },
  /** The same with a time to go public: YouTube keeps it private until then, whatever privacy is chosen. */
  publishAt: (when: string) => `Approve this video and schedule it on YouTube? It goes up as Private and turns Public on ${when}.`,
  /** A failed job run again: what it already paid for is kept and used, but for what RETRY_KEEPS says. */
  retry: 'Try this again? It can spend money. Work already paid for is reused, unless the studio was updated since.',
  /** KI-993: a stopped recording run again, by what is still to be made of it (retryAsk). */
  retryVoice: (parts: number, price: string) =>
    `Try this again? It records the ${parts === 1 ? '1 part' : `${parts} parts`} still to be made, ` +
    `for about ${price}. Parts already recorded are kept and not paid for again.`,
  /**
   * The same with nothing to ask the voice for: every part is made, or was refused for its own words, which a retry
   * does not ask for again (KI-993). It says so, or the owner taps it for nothing.
   */
  retryVoiceNothing:
    'Try this again? It records nothing new, so it costs nothing. A part the voice refused for its own words has to ' +
    'be put right on the Voice page first.',
  /** The same on a practice run. */
  retryVoicePractice: 'Try this again? This is a practice run, so it costs nothing.',
  /** The price line under the button of a stopped recording. */
  retryVoicePrice: (price: string) => `About ${price}`,
  /** One paid look by the Judge. */
  judge: 'Ask the Judge? It costs about $0.15.',
  /** The same look where the page cannot tell whether it is paid for here: the most it can cost. */
  judgeAtMost: 'Ask the Judge? It costs at most about $0.15.',
  /** The same look on a practice run: the Judge is a stand-in there, and nothing is paid. */
  judgePractice: 'Ask the Judge? This is a practice run, so it costs nothing.',
  /** A step started by hand, by its button's own words ("Run Research"). */
  run: (label: string) => `${label}? It can spend money.`,
  /** The studio's own checker sent to look at once: what it does, and what that can cost (the Judge's price above). */
  autopilot: 'Run the autopilot now? The studio’s own checker looks at this now and does only what the channel lets it do on its own. A look costs about $0.15. A step it starts can cost more.',
  autopilotPractice: 'Run the autopilot now? The studio’s own checker looks at this now and does only what the channel lets it do on its own. This is a practice run, so it costs nothing.',
} as const;

/**
 * What a Retry reuses, where a step's answers are kept (a script, the presenter's lines, a storyboard, a story's
 * structure), KI-974. They are kept with the instructions they were asked by: where an update of the studio changed
 * those since, all of them are asked for anew, at the step's usual price. The pages promised that none is paid twice.
 */
export const RETRY_KEEPS =
  'Retry goes on from the answers already received: they are not paid again, unless the studio was updated since. ' +
  'Then it may start again, at its usual price.';

/** What a page knows of the studio's providers (the health view's list): which of them are stand-ins. */
type Providers = readonly { kind: string; mock: boolean }[] | null | undefined;

/**
 * KI-911: is a look by the Judge a practice run here? True where the provider it uses is a stand-in, false where it
 * is the real one, null where the page cannot tell (the list is not read yet, or does not name that provider).
 */
export function judgePractice(providers: Providers): boolean | null {
  const ai = providers?.find((p) => p.kind === 'AI');
  return ai ? ai.mock : null;
}

/** Is everything a practice run here? Only then does a step the studio starts on its own cost nothing for sure. */
export const allPractice = (providers: Providers): boolean => !!providers && providers.length > 0 && providers.every((p) => p.mock);

/**
 * KI-911: the question before a look by the Judge. Its price is said only where it is paid: on a practice run it costs
 * nothing, and where the page cannot tell, the price is the most it can cost ("at most about").
 */
export const judgeAsk = (practice: boolean | null | undefined): string => (practice === true ? ASK_WORDS.judgePractice : practice === false ? ASK_WORDS.judge : ASK_WORDS.judgeAtMost);

/** KI-911: the question before the studio's own checker is sent to look at once. */
export const autopilotAsk = (practice: boolean): string => (practice ? ASK_WORDS.autopilotPractice : ASK_WORDS.autopilot);

/**
 * The question before a failed job is run again from the story's own page, and the price line under its button.
 *
 * KI-993: a stopped recording is asked about with what the parts still to be made cost, where the server can tell
 * (`recordings`: NarrationSummaryView.retries). Home's card for the same job names the usual cost of the whole step,
 * which a long recording can pass and one with a part left never comes near.
 *
 * Any other job is asked about as Home's card for it does (what it may spend, an estimate and from where, and what the
 * video has spent of its cap), taken from the queue's card that makes this very call. With no such card (the queue is
 * not read, or its card only links because the retry would pass the cap) no figure is made up: only that it can spend
 * money.
 */
export function retryAsk(
  jobId: string,
  cards: readonly Parameters<typeof cardOffer>[0][] | null | undefined,
  recordings?: readonly VoiceRetryView[],
): { question: string; price: string | null } {
  const recording = recordings?.find((r) => r.jobId === jobId);
  if (recording?.mock) return { question: ASK_WORDS.retryVoicePractice, price: null };
  if (recording?.parts === 0) return { question: ASK_WORDS.retryVoiceNothing, price: null };
  if (recording) {
    const price = withLocal(dollars(recording.aboutUsd), recording.aboutUsd);
    return { question: ASK_WORDS.retryVoice(recording.parts, price), price: ASK_WORDS.retryVoicePrice(price) };
  }
  const post = `/api/jobs/${jobId}/retry`; // the call api.retryJob makes, and the one a card's Retry carries
  for (const card of cards ?? []) {
    const offer = cardOffer(card);
    if (offer.mode === 'call' && offer.post === post) return { question: offer.confirm, price: offer.price };
  }
  return { question: ASK_WORDS.retry, price: null };
}

/**
 * The question before a finished film is approved for publishing: that it goes to YouTube, and how visible it will be.
 * With a time to go public (already written for the reader, "25 Dec 2026, 09:00") it says that instead: the upload is
 * private until then, whatever privacy is chosen.
 */
export const publishAsk = (privacy: keyof typeof ASK_WORDS.publish, when: string | null): string => (when ? ASK_WORDS.publishAt(when) : ASK_WORDS.publish[privacy]);

// ── Raising a channel's level (KI-975) ───────────────────────────────────────

/** Whether `to` lets the studio do more on its own than `from`: only that is asked about. */
export const raisesLevel = (from: AutonomyLevel, to: AutonomyLevel): boolean =>
  AUTONOMY_LEVELS.indexOf(to) > AUTONOMY_LEVELS.indexOf(from);

/**
 * The statuses in which an episode's stories are being made: only there does the level move them (the episode's own
 * page reads it the same way, episode-views.ts). Before them it waits for the owner's Start at any level; after them
 * every story is made.
 */
const STORIES_MADE: readonly EpisodeStatus[] = ['COMMISSIONING', 'SCRIPTING', 'ORDERING', 'NARRATING', 'PRODUCING'];
const BEFORE_START: readonly EpisodeStatus[] = ['PITCHING', 'PITCHED'];

/** What an open episode has spent, may spend and is expected to cost: what the question names. */
type EpisodeMoney = Pick<EpisodeCost, 'spentUsd' | 'capUsd' | 'expectedTotalUsd'>;

/** "about $35 (about A$50)", in whole dollars as every expected cost is said (expectedWords). */
const aboutUsd = (usd: number): string => {
  const whole = Math.max(1, Math.round(usd));
  return `about ${withLocal(dollars(whole), whole)}`;
};

/** What the episode is still expected to spend (null: not known, or nothing more is counted). */
const stillUsd = (cost: EpisodeMoney): number | null =>
  cost.expectedTotalUsd !== null && cost.expectedTotalUsd > cost.spentUsd ? cost.expectedTotalUsd - cost.spentUsd : null;

/**
 * What one episode may still cost: the estimate beside its budget. A budget is where an episode stops and asks
 * (KI-934), so an estimate over what is left of it is said as that, never as "never more than".
 */
function episodeMoneyWords(cost: EpisodeMoney): string {
  const still = stillUsd(cost);
  const spent = cost.spentUsd >= 1 ? `, of which about ${dollars(Math.round(cost.spentUsd))} is spent` : '';
  if (cost.capUsd === null) {
    return still === null
      ? 'It can spend up to what is left of the budget.'
      : `Expected still to spend: ${aboutUsd(still)}, never more than the episode’s budget.`;
  }
  const budget = `the episode’s budget of ${dollars(cost.capUsd)}`;
  const left = cost.capUsd - cost.spentUsd;
  if (left <= 0) return `It has reached ${budget}, so it stops and asks you before it spends more.`;
  if (still === null) return `It can spend up to what is left of ${budget}${spent}.`;
  if (still > left) {
    const over = `That is more than is left of ${budget}${spent}: it stops there and asks you.`;
    return `Expected still to spend: ${aboutUsd(still)}. ${over}`;
  }
  return `Expected still to spend: ${aboutUsd(still)}, never more than ${budget}${spent}.`;
}

/** The same of several open episodes, each with its own budget. */
function episodesMoneyWords(costs: readonly EpisodeMoney[]): string {
  const still = costs.map(stillUsd);
  const each = 'Each episode stops and asks you at its own budget.';
  if (still.some((usd) => usd === null)) return `They can spend up to what is left of their budgets. ${each}`;
  const all = still.reduce<number>((sum, usd) => sum + (usd ?? 0), 0);
  return `Expected still to spend: ${aboutUsd(all)} in all. ${each}`;
}

/** The episodes that do not move at any level: the owner has not started them yet (null: there is none). */
function ideasWords(ideas: number): string | null {
  if (ideas === 0) return null;
  return ideas === 1
    ? 'A new episode still waits for your Start.'
    : `${ideas} new episodes still wait for your Start.`;
}

/**
 * KI-975: the one question before a channel's level is raised. Saving it starts paid work on the channel's open videos,
 * so it says what goes on by itself, about what that costs and where it stops, and what stays the owner's. Null when
 * nothing is raised: lowering the level spends nothing and is saved at once.
 *
 * `autonomy` is what the server says of a raise; not known, it is worded as if the autopilot is on, so that nothing is
 * promised to stay still. `episodes` are the channel's open ones; null when they could not be read. Only one whose
 * stories are being made is counted, and its money: a new one still waits for its Start, and one that is being
 * finished or is finished has no story left to make.
 */
export function autonomyAsk(o: {
  name: string;
  from: AutonomyLevel;
  to: AutonomyLevel;
  autonomy: ChannelAutonomyView | null | undefined;
  episodes: readonly { status: EpisodeStatus; cost: EpisodeMoney }[] | null | undefined;
}): string | null {
  if (!raisesLevel(o.from, o.to)) return null;
  const { autonomy: a, episodes } = o;
  const head = `Set ${o.name} to ${levelName(o.to)}?`;
  if (a && !a.autopilotOn) {
    const off = 'Nothing starts now: the studio’s autopilot is switched off, so every step still waits for you.';
    return `${head} ${off} Once it is switched on, this channel’s open videos move on by themselves.`;
  }
  const making = episodes?.filter((e) => STORIES_MADE.includes(e.status)) ?? [];
  const ideas = ideasWords(episodes?.filter((e) => BEFORE_START.includes(e.status)).length ?? 0);
  if (a && (a.wouldMove === 0 || (episodes && !making.length && a.films === 0))) {
    const none = a.wouldMove === 0 ? 'No video of this channel is open' : 'No story of this channel is being made';
    const now = ideas ? `Nothing starts now. ${ideas}` : `${none}, so nothing starts now.`;
    const later = 'The videos you start here later are made without asking you at each step.';
    return `${head} ${now} ${later} You still approve the idea and the finished video.`;
  }
  const makes = (what: string) => `${head} The studio then makes ${what} on its own, without asking at each step.`;
  const yours = (one: boolean) => `You still approve ${one ? 'the' : 'each'} finished video.`;
  if (making.length) {
    const one = making.length === 1;
    const its = ideas ? 'the stories of the episode you started' : 'this episode’s stories';
    const what = one ? its : `the stories of ${making.length} open episodes`;
    const money = one ? episodeMoneyWords(making[0]!.cost) : episodesMoneyWords(making.map((e) => e.cost));
    return [makes(what), money, yours(one), othersWords(a?.films ?? null), ideas].filter(Boolean).join(' ');
  }
  // No episode in the making, or the list could not be read: only what is sure is said, and no figure is made up.
  const one = !!episodes && a?.films === 1;
  const what = one ? 'this channel’s open video' : 'every open video of this channel';
  const money = `It can spend up to what is left of ${one ? 'its budget' : 'each one’s budget'}.`;
  return [makes(what), money, yours(one), ideas].filter(Boolean).join(' ');
}

/** The channel's open videos beside its episodes: its single films (null: not known how many). */
function othersWords(films: number | null): string | null {
  if (films === null) return 'Any other open video of this channel also moves on.';
  if (films === 0) return null;
  if (films === 1) return '1 other open video of this channel also moves on, within its own budget.';
  return `${films} other open videos of this channel also move on, each within its own budget.`;
}

/**
 * KI-975: what a saved level did, under the button. The number is what the server counts, the open projects the
 * autopilot looks at (`checked`), and is said as that: a finished story, or one that waits its turn, starts nothing.
 */
export function autonomySaved(o: {
  level: AutonomyLevel;
  checked: number;
  autonomy: ChannelAutonomyView | null | undefined;
}): string {
  const saved = `Saved: ${levelName(o.level)}.`;
  if (o.level === 'L0') return `${saved} Nothing new starts by itself; what is already running finishes.`;
  if (o.autonomy && !o.autonomy.autopilotOn) {
    return `${saved} Nothing starts: the studio’s autopilot is switched off.`;
  }
  if (o.checked === 0) return `${saved} No video of this channel is open, so nothing starts now.`;
  const count = `${o.checked} open ${o.checked === 1 ? 'project' : 'projects'}`;
  // An episode is several projects: the number would else read as so many videos.
  const parts = o.autonomy?.films === o.checked ? '' : ' (an episode counts as its stories and its presenter’s part)';
  const looks = `It checks ${count} now${parts} and starts only what is next.`;
  return `${saved} The studio now looks after this channel’s open videos by itself. ${looks}`;
}

/**
 * What the Save beside the level does (KI-975): a raise asks its question first and saves nothing yet; anything else
 * is saved at once; and nothing at all happens while the button is off.
 */
export function pressSave(o: { off: boolean; question: string | null; ask: () => void; save: () => void }): void {
  if (o.off) return;
  if (o.question) o.ask();
  else o.save();
}

/**
 * How long a job ran, in the words the Making board writes a span of time ("45 s", "23 min", "1 h 5 min"), never a
 * count of seconds with a decimal ("1380.0 s"). Under a second: "under 1 s". Not started or not ended: a dash.
 */
export function tookWords(fromIso: string | null, toIso: string | null): string {
  if (!fromIso || !toIso) return '—';
  const seconds = (Date.parse(toIso) - Date.parse(fromIso)) / 1000;
  if (!Number.isFinite(seconds)) return '—';
  return seconds < 1 ? 'under 1 s' : spanWords(seconds);
}

/**
 * KI-911: how long after the question opens a tap on "Yes, go ahead" is not taken. The question opens under the finger
 * that tapped the button, so the second tap of a double tap would otherwise land on "Yes" and spend the money unasked.
 */
export const ASK_ARM_MS = 350;

/** Whether "Yes" is taken now: only once the question has been open for ASK_ARM_MS (never while it is not open). */
export const armed = (openedAt: number | null, now: number): boolean => openedAt !== null && now - openedAt >= ASK_ARM_MS;

/**
 * Who asked for a render, for the owner: the studio's own machinery is "the system", a person is named. KI-911: the
 * owner's own taps reach the server under the name "dashboard", which is "you" to the owner ("asked for by you").
 */
const SYSTEM = new Set(['autopilot', 'director', 'judge', 'commissioning', 'seed', 'system']);
const OWNER = 'dashboard';
export function requesterWords(by: string | null | undefined): string | null {
  const who = by?.trim() ?? '';
  if (!who) return null;
  const name = who.toLowerCase();
  return name === OWNER ? 'you' : SYSTEM.has(name) ? 'the system' : who;
}
