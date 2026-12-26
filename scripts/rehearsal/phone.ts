/**
 * The owner's phone in the rehearsal (KI-985): what it asks the server, every tap it makes, and what it found on the
 * way. It sends the requests the web app sends (apps/web/src/api.ts), in the web app's words, and nothing else; what
 * is said on a page is read from the same functions the pages read it from.
 *
 * What it remembers is in $REHEARSAL_DIR/journey.json, saved after every tap, so that a run goes on where it stopped.
 */
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { faultFile, type RehearsalFault } from './faults.ts';
import { MOST_SCREENS, type Pictures, type Touch } from './pictures.ts';

export const BASE = process.env.BASE ?? 'http://127.0.0.1:3471';
const DIR = process.env.REHEARSAL_DIR ?? '.';
const LOG = resolve(DIR, 'journey.jsonl');
const STATE = resolve(DIR, 'journey.json');

/** Whom a tap is counted for: a story by the number it was picked with, the presenter's lines, or the episode. */
export type TapFor = `story ${number}` | 'presenter' | 'episode';

/** One tap on the phone. */
export interface Tap {
  at: string;
  part: string;
  for: TapFor;
  /** The page, by its address. */
  page: string;
  /** The words tapped: a button's, a link's, a tick's, or the "Yes" of a question. */
  tapped: string;
  /** The price shown with it, in the page's words (absent: none is shown). */
  price?: string;
  /** The question asked before it, in the page's words. */
  asked?: string;
  /** The job it started, for the price to be held against what the ledger says of that job. */
  jobId?: string;
  /** The failed job it tries again ("Retry"). */
  retryOf?: string;
  /**
   * The price shown, in US$ from and to (absent: the page gives no figure). `limit`: `to` is the most it may cost, and
   * `from` the estimate beside it (0: none).
   */
  usd?: { from: number; to: number; limit?: true };
  /** It starts work that can cost money, and the page names no figure. */
  unpriced?: true;
}

/** One stop: what the page said, what it offered, and what was chosen. */
export interface Stop {
  at: string;
  part: string;
  for: TapFor;
  code: string;
  said: string;
  details: string | null;
  offered: string[];
  chosen: string | null;
  /** When the hold began, as the page says (absent: it is not a hold of the episode's). */
  since?: string | null;
  /** The server took the answer. Absent on a hold: none was sent, or it did not get through. */
  answered?: true;
}

/** A thing that went another way than an owner needs it to. */
export interface Find {
  part: string;
  where: string;
  said: string;
  better: string;
}

export interface MoneyAt {
  part: string;
  shownUsd: number;
  ledgerUsd: number;
  stories: { n: number; shownUsd: number | null; ledgerUsd: number }[];
}

export interface Memory {
  episodeId: string | null;
  doneParts: string[];
  fixAsked: number;
  /** How many stagings had read the whole of "Fix this" when story 1 came back, before any other story was staged. */
  fixRead: number;
  /** The story asked for alone after story 1, and what had a project when it was there to watch (KI-1008). */
  next: { key: string; title: string; started: string[] } | null;
  /** Each story's number when it was picked, by its project: the running order gives them others. */
  stories: Record<string, number>;
  armed: RehearsalFault[];
  taps: Tap[];
  stops: Stop[];
  finds: Find[];
  /** What was spent when each part ended, as the page said it and as the ledger holds it. */
  money: MoneyAt[];
  /** Each time the budget was changed, and what the page then said. */
  budget: string[];
}

const EMPTY: Memory = {
  episodeId: null,
  doneParts: [],
  fixAsked: 0,
  fixRead: 0,
  next: null,
  stories: {},
  armed: [],
  taps: [],
  stops: [],
  finds: [],
  money: [],
  budget: [],
};

export class Phone {
  readonly memory: Memory = existsSync(STATE)
    ? { ...EMPTY, ...(JSON.parse(readFileSync(STATE, 'utf8')) as Partial<Memory>) }
    : structuredClone(EMPTY);
  /** The part being played. */
  part = '';
  /** Takes the pictures, where the run was asked for them (journey.ts opens it). */
  camera: Pictures | null = null;
  /** When this run began. What stopped an earlier one may be tried once more: it was started again for that. */
  private readonly began = new Date().toISOString();

  save(): void {
    writeFileSync(STATE, JSON.stringify(this.memory, null, 2));
  }

  log(kind: string, data: Record<string, unknown> = {}): void {
    const line = JSON.stringify({ at: new Date().toISOString(), part: this.part, kind, ...data });
    appendFileSync(LOG, `${line}\n`);
    console.log(line.slice(0, 900));
  }

  /** What the page at this address shows now, kept as a picture. One that cannot be taken stops nothing. */
  async picture(name: string, path: string, touches: readonly Touch[] = []): Promise<void> {
    // Stories 1, 3 and 4 have the pages of story 2, the first one an owner meets all of them with.
    const most = /^story [134] /.test(name) ? MOST_SCREENS.again : MOST_SCREENS.all;
    await this.camera?.take(name, path, touches, most).catch((err: unknown) => {
      this.log('no-picture', { name, path, why: err instanceof Error ? err.message : String(err) });
    });
  }

  /** A read, tried again while the server cannot be reached (as a page does): a restart is not a failure. */
  async get<T>(path: string): Promise<T> {
    for (let i = 0; ; i++) {
      try {
        return await this.send<T>('GET', path);
      } catch (err) {
        if (err instanceof Refused || i >= 60) throw err;
        await sleep(2_000);
      }
    }
  }

  async send<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await fetch(`${BASE}${path}`, {
      method,
      headers: {
        ...(method === 'GET' ? {} : { 'x-studio-action': '1' }),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const data: unknown = await res.json().catch(() => null);
    if (!res.ok) {
      const said = data && typeof data === 'object' && 'message' in data ? String(data.message) : `HTTP ${res.status}`;
      throw new Refused(res.status, `${method} ${path}`, said);
    }
    return data as T;
  }

  /** One tap; and one more before it where another page was open: the card or the link that leads to this one. */
  tap(t: Omit<Tap, 'at' | 'part'>): Tap {
    const at = () => ({ at: new Date().toISOString(), part: this.part });
    const open = this.memory.taps.at(-1);
    if (!open || pathOf(open.page) !== pathOf(t.page))
      this.memory.taps.push({ ...at(), for: t.for, page: t.page, tapped: OPENED });
    const tap: Tap = { ...at(), ...t };
    this.memory.taps.push(tap);
    this.log('tap', { ...t });
    this.save();
    return tap;
  }

  /** A button that asks first: the button, then "Yes, go ahead". Two taps, and the question is kept with the second. */
  tapAsked(t: Omit<Tap, 'at' | 'part' | 'asked'> & { asked: string }, yes = 'Yes, go ahead'): Tap {
    const { asked, ...button } = t;
    this.tap({ for: t.for, page: t.page, tapped: t.tapped, ...(t.price ? { price: t.price } : {}) });
    return this.tap({ ...button, tapped: yes, asked });
  }

  /** The job a tap started, once the server has answered. A job that no price was named for is a find. */
  started(tap: Tap, jobId: string): void {
    tap.jobId = jobId;
    if (!tap.usd) tap.unpriced = true;
    this.save();
    if (tap.usd) return;
    this.find({
      where: `${tap.page}: a tap that starts paid work`,
      said: tap.asked ?? `[${tap.tapped}]`,
      better: 'What it can cost, in dollars, before the tap that starts it.',
    });
  }

  /** The stops met since this run began, the oldest first. */
  stopsOfThisRun(): Stop[] {
    return this.memory.stops.filter((s) => s.at >= this.began);
  }

  /**
   * A stop on the way. The same one again, after what the page offered was done, is where an owner is stuck. A hold
   * whose answer did not get through in an earlier run is one stop, met now, and not a second one.
   */
  stop(s: Omit<Stop, 'at' | 'part' | 'answered'>): Stop {
    const key = (x: Pick<Stop, 'for' | 'code' | 'said' | 'details'>) =>
      JSON.stringify([x.for, x.code, x.said, x.details]);
    const before = s.since === undefined && this.stopsOfThisRun().some((x) => key(x) === key(s));
    const open = s.since === undefined ? -1 : this.memory.stops.findIndex((x) => !x.answered && sameHold(x, s));
    const stop: Stop = { at: new Date().toISOString(), part: this.part, ...s };
    if (open >= 0) this.memory.stops.splice(open, 1);
    this.memory.stops.push(stop);
    this.log('stop', { ...s });
    this.save();
    this.readable(`${s.for}: the stop "${s.code}"`, [s.said, s.details, ...s.offered].filter(Boolean).join(' '));
    if (before) throw new Stuck(`${s.for}: the same stop came back after "${s.chosen}": ${s.details ?? s.said}`);
    return stop;
  }

  /** The server took the answer to a hold: only now is it one a later run leaves alone. */
  answered(stop: Stop): void {
    stop.answered = true;
    this.save();
  }

  private readonly shown = new Map<string, string>();

  /** What a page says at one place, kept when it changes (true), and looked over for words no owner should read. */
  said(where: string, text: string): boolean {
    if (this.shown.get(where) === text) return false;
    this.shown.set(where, text);
    this.log('page', { where, text });
    this.readable(where, text);
    return true;
  }

  private readable(where: string, said: string): void {
    const odd = oddWords(said);
    if (odd.length) this.find({ where, said, better: `Words that are not for an owner: ${odd.join(', ')}` });
  }

  /** Once for each place and sentence, however often the page is read. */
  find(f: Omit<Find, 'part'>): void {
    if (this.memory.finds.some((x) => x.where === f.where && x.said === f.said)) return;
    this.memory.finds.push({ part: this.part, ...f });
    this.log('find', { ...f });
    this.save();
  }

  /** Makes one thing go wrong, once in a run (faults.ts). */
  arm(fault: RehearsalFault): void {
    if (this.memory.armed.includes(fault)) return;
    writeFileSync(faultFile(DIR, fault), '');
    this.memory.armed.push(fault);
    this.log('fault-armed', { fault });
    this.save();
  }
}

/** The same hold of the episode's: the same kind of stop, begun at the same moment. */
export const sameHold = (a: Pick<Stop, 'code' | 'since'>, b: Pick<Stop, 'code' | 'since'>): boolean =>
  a.code === b.code && a.since === b.since;

/** The service that was down answers again. */
export const mend = (fault: RehearsalFault): void => rmSync(faultFile(DIR, fault), { force: true });
export const down = (fault: RehearsalFault): boolean => existsSync(faultFile(DIR, fault));

/** The server said no, in its own words. */
export class Refused extends Error {
  constructor(
    readonly status: number,
    readonly call: string,
    readonly said: string,
  ) {
    super(`${call} was refused (${status}): ${said}`);
    this.name = 'Refused';
  }
}

/** The rehearsal cannot go on as an owner could: the run ends here, saying why. */
export class Stuck extends Error {
  override readonly name = 'Stuck';
}

/** The words of the tap that opens a page, where the page before it was another one. */
export const OPENED = '(opened the page)';
const pathOf = (page: string): string => page.split(/[?#]/)[0]!;

/** What only a program says: an empty value, a placeholder left open, a code, an id, a shot's, beat's or part's key. */
export function oddWords(text: string): string[] {
  const kinds = [
    /\b(?:undefined|null|NaN|\[object Object\])\b/g,
    /\{\w+\}/g,
    /\b[A-Z]{2,}(?:_[A-Z0-9]+)+\b/g,
    /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g,
    /\bK\d{1,2}\b/g,
    /\b(?:SH|VB)\d{2,}\b|\([TS]\d\)/g,
    /\$-|\$\d+\.\d{3,}/g,
  ];
  return [...new Set(kinds.flatMap((re) => text.match(re) ?? []))];
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** The dollars a page's words name, from and to: "about US$1 to 2", "about $1.20 (A$1.74)". Null: none is named. */
export function dollarsIn(words: string): { from: number; to: number } | null {
  // The reader's own currency stands beside it in brackets; it is the same price again.
  const usd = words.replace(/A\$[\d.,]+/g, '');
  const m = /\$([\d,]+(?:\.\d+)?)(?: to \$?([\d,]+(?:\.\d+)?))?/.exec(usd);
  if (!m) return null;
  const n = (s: string) => Number(s.replaceAll(',', ''));
  return { from: n(m[1]!), to: n(m[2] ?? m[1]!) };
}
