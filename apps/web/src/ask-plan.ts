import { cardOffer } from './attention-plan.ts';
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
  /** A failed job run again: what it already paid for is kept and used. */
  retry: 'Try this again? It can spend money. Work already paid for is reused.',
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
 * The question before a failed job is run again from the story's own page, and the price line under its button: the
 * ones Home's card for the same job asks with (what it may spend, an estimate and from where, and what the video has
 * spent of its cap), taken from the queue's card that makes this very call. With no such card (the queue is not read,
 * or its card only links because the retry would pass the cap) no figure is made up: only that it can spend money.
 */
export function retryAsk(jobId: string, cards: readonly Parameters<typeof cardOffer>[0][] | null | undefined): { question: string; price: string | null } {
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
