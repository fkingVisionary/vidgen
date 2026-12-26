/**
 * The owner's way through the pilot as it is (KI-985): one episode of FOUR stories, one story first, every step a tap
 * (Manual), against a running rehearsal server (server.ts). It asks what the web app asks, taps what the pages offer,
 * and stops with a plain reason where an owner could not go on: a hold that offers no choice, a hold that comes back
 * after it was answered, a button that is off, or nothing that moves. It never approves the finished video, so nothing
 * is published.
 *
 * After story 1 the page asks "Which story next?" (KI-1008): the third one is asked for alone, made and watched, and the
 * other two are started there with "Make all the others now".
 *
 * On the way one story's outline, one script and the presenter's lines each fail their check once, a storyboard has a
 * part that could not be planned, the model is overloaded once, the voice service is down while the last two stories are
 * recorded, the drawing service is down during one render and out of credit at another, and the Judge asks to drop a
 * story that is already made. Each is answered by what the page offers for it. Where a page says that the budget is too
 * small, the budget is raised first, to the sum the page names.
 *
 * Not played: a channel that makes the steps itself (any level above Manual), the topic ideas, the "Why?" asked after a
 * decision, a server that is started again on purpose, and the approval of the finished video. The rehearsal of
 * PILOT-DRY-2 (2026-12-06) was the last to play those.
 *
 *   BASE=http://127.0.0.1:3471 REHEARSAL_DIR=… pnpm exec tsx scripts/rehearsal/journey.ts all|report|<part>
 *
 * `all` plays the parts not played yet, in order; a part's name plays up to the end of that part. Every tap, stop and
 * find is saved as it happens ($REHEARSAL_DIR/journey.json), so a run that was ended goes on where it was. `report`
 * (and the end of `all`) writes report.txt: the stops, what was found, the taps, the prices against the ledger, and the
 * checks; it ends with an error when one of them does not hold. scripts/rehearsal/run.sh starts the server around it.
 */
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type {
  EpisodeCapChange,
  EpisodeFinalView,
  EpisodeFirstStoryView,
  EpisodeNeedView,
  EpisodePageView,
  HealthView,
  InboxView,
  NextStoryOption,
  OwnerHoldChoice,
  RenderAgainView,
} from '../../packages/core/src/index.ts';
import {
  BUDGET_WORDS,
  budgetChangedWords,
  budgetHoldHint,
  budgetInput,
  canChangeBudget,
  choiceCost,
  dollars,
  SHEET_WORDS,
} from '../../apps/web/src/episode-plan.ts';
import {
  changeProblem,
  FIRST_STORY_WORDS,
  fixCost,
  makeNextMoney,
  makeNextNote,
  makeNextPrices,
  makeRestMoney,
  makeRestNote,
  makeRestPrices,
  naming,
} from '../../apps/web/src/first-story-plan.ts';
import { WATCH_WORDS } from '../../apps/web/src/episode-final-plan.ts';
import { isWanted, PART_NAMES, USAGE, type PartName } from './begin.ts';
import { FIX_READ, FIX_THIS, REHEARSAL_FAULTS, RehearsalMemory, type RehearsalFault } from './faults.ts';
import { ProjectPages, type FaultAt } from './owner-steps.ts';
import {
  BASE,
  dollarsIn,
  down,
  mend,
  OPENED,
  Phone,
  Refused,
  sameHold,
  sleep,
  Stuck,
  type MoneyAt,
  type TapFor,
} from './phone.ts';
import { Pictures } from './pictures.ts';
import { prices } from './prices.ts';

const CHANNEL = 'say-what';
const TOPIC = 'Money that stopped working';
const NAMED = ['Hanoi rat bounty, 1902', 'Diocletian’s price edict, 301 AD', 'Kipper- und Wipperzeit, 1620s'];
const STORIES = 4;

const phone = new Phone();
const m = phone.memory;

/** What the rehearsal's own reading of the ledger answers (server.ts). */
interface Ledger {
  usd: number;
  unpriced: number;
  projects: { id: string; title: string; kind: string; status: string; usd: number }[];
  jobs: { id: string; projectId: string; type: string; status: string; attempts: number; usd: number }[];
  publications: number;
}
interface Moving {
  file: string | null;
  event: { createdAt: string; message: string } | null;
  call: { startedAt: string; completedAt: string | null } | null;
  job: { updatedAt: string } | null;
  running: { type: string; status: string }[];
}
const ledgerOf = (id: string) => phone.get<Ledger>(`/api/rehearsal/ledger?episodeId=${id}`);
const episodeOf = (id: string) => phone.get<EpisodePageView>(`/api/episodes/${id}`);
const cents = (usd: number) => Math.round(usd * 100);

// ── The parts ────────────────────────────────────────────────────────────────

interface Part {
  name: PartName;
  /** The most it may take. Other work runs beside a rehearsal, so it is generous: what stands still is found sooner. */
  minutes: number;
  /** What is set to go wrong during it. */
  faults?: readonly RehearsalFault[];
  done: (e: EpisodePageView) => boolean;
}

const madeStories = (e: EpisodePageView) => e.progress.stories.filter((s) => s.state === 'DONE').length;
const beyond = (e: EpisodePageView, ...statuses: string[]) => !['PITCHING', 'PITCHED', ...statuses].includes(e.status);

const PLAYED: Record<PartName, Omit<Part, 'name'>> = {
  start: { minutes: 30, done: (e) => beyond(e) },
  'story-1': { minutes: 150, done: (e) => e.openHold?.kind === 'first-watch' },
  // The change is asked for in it: it ends when one story is asked for next, or all the others at once.
  'fix-and-next': { minutes: 150, done: (e) => e.firstStory?.stage === 'REST' || (e.firstStory?.n ?? 1) > 1 },
  // The one story asked for: it ends when the others are started.
  'story-2': { minutes: 200, done: (e) => e.firstStory?.stage === 'REST' },
  // The running order is made as the last script is approved, so what the Judge says of it is set before that.
  scripts: { minutes: 120, faults: ['judge-drop'], done: (e) => beyond(e, 'COMMISSIONING', 'SCRIPTING') },
  'running-order': {
    minutes: 60,
    faults: ['presenter-check'],
    done: (e) => beyond(e, 'COMMISSIONING', 'SCRIPTING', 'ORDERING'),
  },
  'stories-3-and-4': { minutes: 230, done: (e) => madeStories(e) === STORIES },
  'presenter-and-assembly': { minutes: 230, done: (e) => e.status === 'AWAITING_APPROVAL' && !e.openHold },
};
const PARTS: readonly Part[] = PART_NAMES.map((name) => ({ name, ...PLAYED[name] }));

/**
 * What is set to go wrong as a story comes to a step, by the number it was picked with. The stories are made side by
 * side, so another one may reach the service first and meet it instead.
 */
const STORY_FAULTS: Record<number, ReturnType<typeof faultsAt>> = {
  2: faultsAt({ STORY_ARCHITECTURE: 'story-check', VISUAL_PLAN: 'model-busy', ANIMATION_RENDER: 'pictures-down' }),
  3: faultsAt({ SCRIPT: 'script-check', VISUAL_PLAN: 'board-check', ANIMATION_RENDER: 'no-credit' }),
  4: faultsAt({ VOICE: 'voice-down' }),
};
function faultsAt(of: Partial<Record<Parameters<FaultAt>[0], RehearsalFault>>): FaultAt {
  return (step) => of[step] ?? null;
}

// ── One look at the episode's page ───────────────────────────────────────────

/** What the page says, kept where it changed, and what Home and the page then show. */
async function look(e: EpisodePageView): Promise<void> {
  const p = e.progress;
  const now = [
    phone.said('episode: now', `${p.now.sentence}${p.now.more ? ` ${p.now.more}` : ''}`),
    phone.said(
      'episode: needs you',
      p.needsYou.map((n) => `${n.title}: ${n.detail ?? ''} [${n.action}]`).join(' | '),
    ),
  ];
  for (const s of p.stories) {
    if (s.projectId && !m.stories[s.projectId]) m.stories[s.projectId] = s.n;
    const was = s.projectId && m.stories[s.projectId];
    const who = was && was !== s.n ? `story ${was}, now number ${s.n}` : `story ${s.n}`;
    const line = `${s.step ?? 'done'}: ${s.doing}${s.needsYou ? ` (${s.needsYou})` : ''}`;
    now.push(phone.said(`episode: ${who}`, line));
  }
  if (p.frame) phone.said('episode: presenter', p.frame.steps.map((s) => `${s.label}: ${s.state}`).join(', '));
  if (p.channelNote) phone.said('episode: channel note', p.channelNote.sentence);
  if (!now.includes(true)) return;
  await phone.picture(`episode ${p.now.sentence}`, `/episodes/${e.id}`);
  await phone.picture(`home ${p.now.sentence}`, '/');
}

/** Once the page says that a render waits for the drawing service, the service answers again. */
async function drawingAgain(e: EpisodePageView): Promise<void> {
  if (!down('pictures-down')) return;
  const waiting = e.progress.stories.find((s) => /not answering|is having trouble/.test(s.doing));
  const since = Date.parse(m.taps.findLast((t) => t.tapped.startsWith('Render the animated'))?.at ?? '');
  if (!waiting && !(Date.now() - since > 6 * 60_000)) return;
  if (!waiting) {
    phone.find({
      where: 'episode page: a render while the drawing service is down',
      said: e.progress.stories.map((s) => s.doing).join(' | '),
      better: 'That the render waits for the drawing service, and that nothing is lost.',
    });
  }
  const slug = waiting?.href?.split('/')[2];
  if (slug) await phone.picture('a render that waits for the drawing service', `/projects/${slug}/animation`);
  mend('pictures-down');
}

const storyOf = (e: EpisodePageView, projectId: string | undefined): TapFor => {
  if (projectId === e.frameProjectId) return 'presenter';
  const n = projectId && m.stories[projectId];
  return n ? `story ${n}` : 'episode';
};

/** The pages of this run, kept: each knows the status it was last pictured in. */
const opened = new Map<string, ProjectPages>();

/** The page of a story, or of the presenter's lines, with what is to go wrong on it. */
function pagesOf(e: EpisodePageView, projectId: string): ProjectPages {
  const who = storyOf(e, projectId);
  const known = opened.get(`${who} ${projectId}`);
  if (known) return known;
  const pages = new ProjectPages(phone, who, projectId, STORY_FAULTS[Number(who.replace('story ', ''))]);
  opened.set(`${who} ${projectId}`, pages);
  return pages;
}

/** Does the one thing the page asks for now. False: it asks for nothing that can be done yet. */
async function act(e: EpisodePageView): Promise<boolean> {
  const hold = e.openHold;
  if (hold && !hold.atGate1 && hold.choices.length && (await answer(e, hold))) return true;
  if (e.status === 'PITCHED' && !e.topUps?.pending) return start(e);
  for (const need of e.progress.needsYou) {
    if (need.projectId && (await step(e, need))) return true;
  }
  if (hold && !hold.atGate1 && !hold.choices.length && !e.progress.needsYou.some((n) => n.projectId)) {
    phone.stop({
      for: 'episode',
      code: hold.code ?? hold.kind ?? 'hold',
      said: hold.sentence,
      details: hold.details,
      offered: [],
      chosen: null,
      since: hold.at,
    });
    throw new Stuck(`The episode is on hold and offers no choice: ${hold.sentence}`);
  }
  return false;
}

/** When a card of the episode's page was first found with nothing to do behind it, by what it says. */
const nothingBehind = new Map<string, number>();

/**
 * Pages an owner cannot go on with. The others are gone on with first, so that one run finds all there is to find; the
 * run ends with the first of these once nothing else is left to do (play()).
 */
const stuckAt = new Map<string, Stuck | Refused>();

async function step(e: EpisodePageView, need: EpisodeNeedView): Promise<boolean> {
  if (stuckAt.has(need.projectId!)) return false;
  const done = await pagesOf(e, need.projectId!)
    .next()
    .catch((err: unknown) => {
      if (!(err instanceof Stuck || err instanceof Refused)) throw err;
      stuckAt.set(need.projectId!, err);
      phone.log('stuck-at', { who: storyOf(e, need.projectId!), why: err.message });
      return null;
    });
  if (!done) return false;
  const key = `${need.projectId} ${need.title} ${need.detail}`;
  if (done.tapped) {
    nothingBehind.delete(key);
    return true;
  }
  // The page was read a moment before the story's: only what stays so is a card that leads nowhere.
  const since = nothingBehind.get(key) ?? Date.now();
  nothingBehind.set(key, since);
  if (Date.now() - since > 60_000) {
    phone.find({
      where: `episode page, card "${need.title}" [${need.action}]`,
      said: `${need.detail ?? ''} (its page: ${done.why})`,
      better: 'The card should lead to something to do, or not be there.',
    });
  }
  return false;
}

/** Gate 1: the picks, "Make one story first" left on, Start. */
async function start(e: EpisodePageView): Promise<boolean> {
  const page = `/episodes/${e.id}`;
  const pinned = e.picks.filter((p) => p.pinned);
  const picked = e.picks.filter((p) => !p.pinned && p.status === 'PITCHED').slice(0, STORIES - pinned.length);
  phone.said(
    'episode: the stories to pick',
    e.picks.map((p) => `${p.title} (${p.year}, ${p.place})${p.pinned ? ' asked for' : ''}`).join(' | '),
  );
  if (pinned.length + picked.length !== STORIES) {
    throw new Stuck(
      `Start needs ${STORIES} stories, and the page has ${pinned.length} asked for and ${picked.length} to pick`,
    );
  }
  if (!e.oneStoryFirstDefault) {
    throw new Stuck('"Make one story first" is not on by itself for a channel’s first episode');
  }
  const picks = picked.map((p) => ({ tap: p.title }));
  await phone.picture('the stories picked', page, [...picks, { look: 'Make one story first' }]);
  await phone.picture('Start tapped', page, [...picks, { tap: SHEET_WORDS.start }]);
  for (const p of picked) phone.tap({ for: 'episode', page, tapped: `Pick “${p.title}”` });
  phone.tap({ for: 'episode', page, tapped: SHEET_WORDS.start });
  const first = picked.map((p) => p.key);
  const decision = { decision: 'APPROVE', ...(first.length ? { first } : {}), oneStoryFirst: true };
  await phone.send('POST', `/api/episodes/${e.id}/decision`, decision);
  return true;
}

// ── The holds ────────────────────────────────────────────────────────────────

/** Which of a hold's choices is taken: the first of these it offers. What is made is kept, nothing is thrown away. */
const TAKEN = [
  'ACCEPT',
  'PROCEED',
  'GRANT',
  'CONTINUE',
  'KEEP_LOOKING',
  'SWAP',
  'REOPEN',
  'REPLACE',
  'DROP',
  'REPITCH',
] as const;

async function answer(e: EpisodePageView, hold: NonNullable<EpisodePageView['openHold']>): Promise<boolean> {
  const code = hold.code ?? hold.kind ?? 'hold';
  // The page may be read once more before the answer has cleared the hold: the same hold, not another. One whose answer
  // did not get through is answered again by the next run: it was passed over for ever, and the run ended with
  // "Nothing has moved" in place of the reason.
  if (m.stops.some((s) => s.answered && sameHold(s, { code, since: hold.at }))) return false;
  const watch = hold.kind === 'first-watch';
  const before = phone.stopsOfThisRun().filter((s) => s.since !== undefined);
  const again = before.filter((s) => s.code === code && s.said === hold.sentence).length;
  if (again > (watch ? m.fixAsked : 0)) {
    throw new Stuck(`The same hold came back after it was answered: ${hold.sentence}`);
  }
  const who = storyOf(e, e.progress.needsYou.find((n) => n.kind === 'HOLD')?.projectId);
  const offered = hold.choices.map((c) => `${c.label}${costOf(c)}`);
  const taken =
    watch && m.fixAsked === 0
      ? hold.choices.find((c) => c.action === 'CHANGE')
      : TAKEN.map((a) => hold.choices.find((c) => c.action === a)).find(Boolean);
  const stop = phone.stop({
    for: who,
    code,
    said: hold.sentence,
    details: hold.details,
    offered,
    chosen: taken?.label ?? null,
    since: hold.at,
  });
  if (!taken) throw new Stuck(`The hold offers nothing to go on with: ${hold.sentence}`);
  for (const c of hold.choices) {
    phone.said(`hold ${code}: ${c.action}`, `${c.label}${costOf(c)}${c.confirm ? ` / ${c.confirm}` : ''}`);
  }
  if (hold.kind === 'first-watch' || hold.kind === 'first-script') await firstStory(e, taken);
  else await goOn(e, hold.sentence, who, taken);
  phone.answered(stop);
  return true;
}

/** One of a hold's own choices, on the episode's page: tapped, asked about where the page asks, and sent. */
async function goOn(e: EpisodePageView, said: string, who: TapFor, taken: OwnerHoldChoice): Promise<void> {
  // "Raise the budget below, then tap “Go on”": the page's own order.
  if (budgetHoldHint(e) && taken.action === 'CONTINUE') await raiseBudget(e, budgetNamed(said), taken.label);
  const page = `/episodes/${e.id}`;
  await phone.picture(`hold ${taken.label}`, page, [{ tap: taken.label }]);
  const asks = choiceCost(taken.aboutUsd) || taken.confirm;
  const price = costOf(taken).trim();
  const usd = dollarsIn(price);
  const tap = { for: who, page, tapped: taken.label, ...(price ? { price } : {}), ...(usd ? { usd } : {}) };
  if (asks) phone.tapAsked({ ...tap, asked: taken.confirm ?? `${taken.label}?${costOf(taken)}` });
  else phone.tap(tap);
  await phone.send('POST', `/api/episodes/${e.id}/resume`, {
    action: taken.action,
    ...(taken.named === undefined ? {} : { named: taken.named }),
    ...(taken.candidateKey === undefined ? {} : { candidateKey: taken.candidateKey }),
  });
}

/** The budget a hold asks for: the largest sum its sentence names (the whole episode's, where it says that too). */
function budgetNamed(sentence: string): number {
  const named = [...sentence.matchAll(/\$([\d,]+(?:\.\d+)?)/g)].map((x) => Number(x[1]!.replaceAll(',', '')));
  if (!named.length) throw new Stuck(`The page asks for a bigger budget and does not say how big: ${sentence}`);
  return Math.max(...named);
}

/**
 * "Change budget", in the card of the episode's cost: opened, the sum the page named typed, saved. It pays for nothing
 * and answers no hold. Nothing is done where the budget is that big already (a run that was ended in between).
 */
async function raiseBudget(e: EpisodePageView, toUsd: number, before: string): Promise<void> {
  const from = e.progress.budget.capUsd;
  if (from >= toUsd) return;
  const page = `/episodes/${e.id}`;
  const typed = budgetInput(String(toUsd), from);
  if (typed.capUsd === null) {
    throw new Stuck(`"${BUDGET_WORDS.open}" does not take ${dollars(toUsd)}: ${typed.problem}`);
  }
  const box = { tap: '[data-change-budget-open]' };
  await phone.picture('Change budget', page, [box]);
  await phone.picture('Change budget typed', page, [box, { type: String(toUsd) }]);
  phone.tap({ for: 'episode', page, tapped: BUDGET_WORDS.open });
  phone.tap({ for: 'episode', page, tapped: `${BUDGET_WORDS.save} (${BUDGET_WORDS.label}: ${toUsd})` });
  const changed = await phone.send<EpisodeCapChange>('POST', `/api/episodes/${e.id}/cap`, { capUsd: typed.capUsd });
  const words = budgetChangedWords(changed);
  phone.said('episode: budget', words);
  m.budget.push(`before "${before}": ${words}`);
  phone.save();
}

const costOf = (c: OwnerHoldChoice): string => {
  const cost = choiceCost(c.aboutUsd);
  return cost ? ` (${cost})` : '';
};

/** The two stops of "Make one story first", in the section that holds them: read, watched, changed, gone on with. */
async function firstStory(e: EpisodePageView, taken: OwnerHoldChoice): Promise<void> {
  const W = FIRST_STORY_WORDS;
  const page = `/episodes/${e.id}`;
  const v = await phone.get<EpisodeFirstStoryView>(`/api/episodes/${e.id}/first-story`);
  const who: TapFor = `story ${v.n ?? 1}`;
  const heldAt = v.heldAt ? { heldAt: v.heldAt } : {};
  if (v.judge) phone.said(`${who}: the Judge`, `${v.judge.verdict}: ${v.judge.summary} ${v.judge.notes.join(' ')}`);
  if (v.stop === 'WATCH' && !v.video) throw new Stuck('Story 1 waits to be watched, and there is no video to play');
  if (v.video) await playable(v.video.url, who);
  const approved = m.taps.find((t) => t.for === 'story 1' && t.tapped === 'Approve Entire Script');
  if (v.stop === 'READ' && approved) {
    phone.find({
      where: 'episode page: the script of story 1',
      said: e.openHold?.sentence ?? naming(W.read.title, v.story?.title),
      better: 'Its script was approved on its own page before: the owner is asked once, not twice.',
    });
  }
  if (taken.action === 'CHANGE') {
    const problem = changeProblem(FIX_THIS);
    if (problem) throw new Stuck(`"${W.watch.fix}" does not take the note: ${problem}`);
    const again = await phone.get<RenderAgainView>(`/api/projects/${v.story!.projectId}/animation/again`);
    const cost = fixCost(again);
    if (cost.off) throw new Stuck(`"${W.watch.fix}" cannot be sent: ${cost.line}`);
    const price = cost.line;
    const said = dollarsIn(price);
    const usd = said && { from: said.from, to: again.limitUsd ?? said.to, limit: true as const };
    const box = [{ tap: W.watch.fix }, { type: FIX_THIS }];
    await phone.picture('Fix this', page, [{ tap: W.watch.fix }]);
    await phone.picture('Fix this written', page, box);
    await phone.picture('Fix this sent', page, [...box, { tap: W.send }]);
    if (!usd) {
      phone.find({
        where: `episode page: "${W.watch.fix}", before "${W.send}"`,
        said: naming(W.watch.fixNote, v.story?.title),
        better: 'What the new video can cost, and one question before it is paid for, as "Make the rest" has.',
      });
    }
    phone.tap({ for: who, page, tapped: W.watch.fix });
    phone.tapAsked({
      for: who,
      page,
      tapped: `${W.send} (${FIX_THIS.length} characters)`,
      asked: cost.ask,
      ...(usd ? { price, usd } : { unpriced: true }),
    });
    await phone.send('POST', `/api/episodes/${e.id}/resume`, { action: 'CHANGE', note: FIX_THIS, ...heldAt });
    m.fixAsked += 1;
    phone.save();
    return;
  }
  if (v.stop === 'WATCH') {
    if (!m.next) m.fixRead = new RehearsalMemory().count(FIX_READ);
    const asked = m.next ? undefined : thirdOf(v.next ?? []);
    if (asked) return oneNext(e, v, asked);
    if (m.next) m.next.started = e.progress.stories.flatMap((s) => (s.projectId ? [s.title] : []));
    if (v.next?.length) await phone.picture('Make all the others now', page, [{ tap: W.next.all }]);
    e = await enoughForTheRest(e, v);
  }
  const note = v.stop === 'WATCH' ? restNote(e, v) : naming(W.read.looksGoodNote, v.story?.title);
  phone.said('story 1: before going on', note);
  const usd = dollarsIn(note);
  const words =
    v.stop === 'WATCH'
      ? v.next?.length
        ? { tapped: W.next.all, asked: W.next.allAsk }
        : { tapped: W.watch.makeRest, asked: W.watch.makeRestAsk }
      : { tapped: W.read.looksGood, asked: naming(W.read.looksGoodAsk, v.story?.title) };
  await phone.picture(words.tapped, page, [{ tap: words.tapped }]);
  phone.tapAsked({
    for: v.stop === 'WATCH' ? 'episode' : who,
    page,
    ...words,
    price: note,
    ...(usd ? { usd } : { unpriced: true }),
  });
  await phone.send('POST', `/api/episodes/${e.id}/resume`, { action: 'CONTINUE', ...heldAt });
}

/** The third story of the episode: the second of those that can be asked for after story 1. */
const thirdOf = (options: readonly NextStoryOption[]): NextStoryOption | undefined => options[1] ?? options[0];

/**
 * "Which story next?" (KI-1008): one story marked and asked for alone, the budget raised first where the card says it is
 * too small for that one.
 */
async function oneNext(e: EpisodePageView, v: EpisodeFirstStoryView, option: NextStoryOption): Promise<void> {
  const W = FIRST_STORY_WORDS.next;
  const page = `/episodes/${e.id}`;
  const label = naming(W.make, option.title);
  const pick = { tap: option.title };
  const options = v.next ?? [];
  phone.said('Which story next?', options.map((o) => `“${o.title}”: ${o.pitch}`).join(' | '));
  await phone.picture('Which story next', page, [pick, { look: label }]);
  await phone.picture('Which story next, asked', page, [pick, { tap: label }]);
  const note = (at: EpisodePageView) =>
    makeNextNote({
      title: option.title,
      last: v.rest.stories <= 1,
      watched: { title: v.story?.title, costUsd: v.rest.spentUsd },
      budget: at.progress.budget,
      shareUsd: at.storyCapUsd,
      canRaise: canChangeBudget(at.status),
      ...makeNextPrices(at.openHold),
    });
  const { needUsd } = makeNextMoney(e.progress.budget, e.storyCapUsd);
  if (needUsd !== null) {
    phone.said('one story next: the budget is too small', note(e));
    await raiseBudget(e, needUsd, label);
    e = await episodeOf(e.id);
  }
  phone.said('one story next: before going on', note(e));
  const usd = dollarsIn(note(e));
  phone.tap({ for: 'episode', page, tapped: `“${option.title}”` });
  phone.tapAsked({
    for: 'episode',
    page,
    tapped: label,
    asked: naming(W.ask, option.title),
    price: note(e),
    ...(usd ? { usd } : { unpriced: true }),
  });
  const answer = { action: 'CONTINUE', candidateKey: option.key, ...(v.heldAt ? { heldAt: v.heldAt } : {}) };
  await phone.send('POST', `/api/episodes/${e.id}/resume`, answer);
  m.next = { key: option.key, title: option.title, started: [] };
  phone.save();
}

/** What stands under "Make the rest". */
const restNote = (e: EpisodePageView, v: EpisodeFirstStoryView): string =>
  makeRestNote({
    stories: v.rest.stories,
    title: v.story?.title,
    firstCostUsd: v.rest.spentUsd,
    budget: e.progress.budget,
    canRaise: canChangeBudget(e.status),
    ...makeRestPrices(e.openHold),
  });

/**
 * Where the budget is too small for the other stories the stop puts "Change budget" first, and "Make the rest" under it
 * (FirstStory.tsx): taken in that order, to the sum the note names. The page read again after it must say it is enough.
 */
async function enoughForTheRest(e: EpisodePageView, v: EpisodeFirstStoryView): Promise<EpisodePageView> {
  const short = (at: EpisodePageView) => makeRestMoney(at.progress.budget, v.rest.stories);
  const { needUsd } = short(e);
  if (needUsd === null || !canChangeBudget(e.status)) return e;
  phone.said('story 1: the budget is too small', restNote(e, v));
  phone.tap({ for: 'episode', page: `/episodes/${e.id}#episode-budget`, tapped: BUDGET_WORDS.open });
  await raiseBudget(e, needUsd, FIRST_STORY_WORDS.watch.makeRest);
  const now = await episodeOf(e.id);
  if (short(now).short) {
    const says = restNote(now, v);
    throw new Stuck(`The budget was raised to ${dollars(needUsd)}, as the page said, and now it says: ${says}`);
  }
  return now;
}

/** A video plays: the phone's player asks for its first bytes. */
async function playable(url: string, what: string): Promise<void> {
  const res = await fetch(`${BASE}${url}`, { headers: { range: 'bytes=0-1023' } });
  const bytes = Buffer.from(await res.arrayBuffer());
  const type = res.headers.get('content-type') ?? '';
  const mp4 = bytes.subarray(4, 8).toString('latin1') === 'ftyp';
  phone.log('video', { what, status: res.status, type, range: res.headers.get('content-range'), mp4 });
  if (res.status !== 206 || !type.startsWith('video/') || !mp4) {
    phone.find({
      where: `${what}: its video`,
      said: `${res.status} ${type}`,
      better: 'A video the phone can play (ranged MP4).',
    });
  }
}

// ── Playing a part ───────────────────────────────────────────────────────────

/** Nothing runs and nothing new has happened for this long: the episode has stopped, whatever its page says. */
const STILL_MS = 6 * 60_000;
/** The same while a job runs: no call, no event, no word from the job itself and no file that grows. */
const STILL_RUNNING_MS = 25 * 60_000;

async function movedAgoMs(): Promise<{ ms: number; running: number; last: string }> {
  const x = await phone.get<Moving>('/api/rehearsal/moving');
  const times = [x.file, x.event?.createdAt, x.call?.startedAt, x.call?.completedAt, x.job?.updatedAt];
  const last = Math.max(0, ...times.filter((t) => !!t).map((t) => Date.parse(t!)));
  return { ms: Date.now() - last, running: x.running.length, last: x.event?.message ?? 'nothing yet' };
}

async function play(part: Part, id: string): Promise<void> {
  phone.part = part.name;
  const end = Date.now() + part.minutes * 60_000;
  let tapped = Date.now();
  for (const f of part.faults ?? []) phone.arm(f);
  for (;;) {
    const e = await episodeOf(id);
    await look(e);
    await drawingAgain(e);
    if (part.done(e)) break;
    if (['DENIED', 'REJECTED', 'CANCELLED'].includes(e.status)) {
      throw new Stuck(`The episode has ended: ${e.progress.now.sentence}`);
    }
    if (await act(e)) {
      tapped = Date.now();
      continue;
    }
    if (Date.now() > end) {
      throw new Stuck(
        `"${part.name}" is not done after ${part.minutes} minutes. The page says: ${e.progress.now.sentence}`,
      );
    }
    const moved = await movedAgoMs();
    if (stuckAt.size && !moved.running) throw [...stuckAt.values()][0]!;
    const still = Math.min(moved.ms, Date.now() - tapped);
    if (still > (moved.running ? STILL_RUNNING_MS : STILL_MS)) {
      // The last look: a step on a story's own page that the episode's page does not name.
      if (!(await hiddenStep(e))) {
        throw new Stuck(
          `Nothing has moved for ${Math.round(still / 60_000)} minutes (last: ${moved.last}). ` +
            `The page says: ${e.progress.now.sentence}`,
        );
      }
      tapped = Date.now();
    }
    await sleep(2_500);
  }
  await money(id);
  await phone.picture(`money after ${part.name}`, '/money');
  await phone.picture(`making after ${part.name}`, '/making');
  m.doneParts.push(part.name);
  phone.log('part-done', { taps: m.taps.length, stops: m.stops.length });
  phone.save();
}

async function hiddenStep(e: EpisodePageView): Promise<boolean> {
  const ids = [...e.progress.stories.map((s) => s.projectId), e.frameProjectId].filter((x): x is string => !!x);
  for (const id of ids) {
    if (!(await pagesOf(e, id).next()).tapped) continue;
    const t = m.taps.at(-1)!;
    phone.find({
      where: `episode page, ${storyOf(e, id)}`,
      said: `Nothing asks for the owner, while its own page waits for "${t.tapped}" (${t.page})`,
      better: 'The episode’s page says that it waits, with a link to the step.',
    });
    return true;
  }
  return false;
}

/** What the pages say was spent, against the ledger: read while nothing is spent, between two equal readings of it. */
async function money(id: string): Promise<void> {
  for (let i = 0; i < 20; i++) {
    const before = await ledgerOf(id);
    const e = await episodeOf(id);
    const after = await ledgerOf(id);
    if (before.usd !== after.usd) {
      await sleep(3_000);
      continue;
    }
    const inLedger = (projectId: string | null) => after.projects.find((p) => p.id === projectId)?.usd ?? 0;
    const stories = e.progress.stories
      .map((s) => ({ n: m.stories[s.projectId ?? ''] ?? s.n, shownUsd: s.spentUsd, ledgerUsd: inLedger(s.projectId) }))
      .sort((a, b) => a.n - b.n);
    m.money.push({ part: phone.part, shownUsd: e.cost.spentUsd, ledgerUsd: after.usd, stories });
    phone.log('money', { shown: e.cost.spentUsd, ledger: after.usd, stories });
    if (cents(e.cost.spentUsd) !== cents(after.usd)) {
      phone.find({
        where: 'episode page: spent',
        said: `$${e.cost.spentUsd}`,
        better: `The ledger holds $${after.usd}`,
      });
    }
    for (const s of stories) {
      if (s.shownUsd === null || cents(s.shownUsd) === cents(s.ledgerUsd)) continue;
      phone.find({
        where: `episode page: spent on story ${s.n}`,
        said: `$${s.shownUsd}`,
        better: `The ledger holds $${s.ledgerUsd}`,
      });
    }
    const cards = (await phone.get<InboxView>('/api/inbox')).cards;
    const of = (c: (typeof cards)[number]) => (c.production ? `${c.label} (${c.production.title})` : c.label);
    phone.said('home', cards.map((c) => `${of(c)}: ${c.sentence}${c.detail ? ` (${c.detail})` : ''}`).join(' | '));
    return;
  }
  phone.log('money-not-read', { why: 'something is always being paid for' });
}

/** The channel set to Manual, then "Find stories" with the topic and the three stories the owner has in mind. */
async function pitch(): Promise<string> {
  phone.part = 'start';
  const health = await phone.get<HealthView>('/api/health');
  const real = health.providers.filter((p) => !p.mock).map((p) => `${p.kind}:${p.name}`);
  const pretend = ['AI:fake-ai', 'VOICE:scripted-voice', 'IMAGE:scripted-images', 'STORAGE:rehearsal-disk'];
  const other = real.filter((p) => !pretend.includes(p));
  if (other.length) throw new Error(`Not a rehearsal server: ${other.join(', ')}`);
  phone.log('server', { pretend: real, mock: health.providers.filter((p) => p.mock).map((p) => p.kind) });
  await phone.send('PUT', `/api/channels/${CHANNEL}/autonomy`, { level: 'L0' });
  await phone.picture('home before anything', '/');
  await phone.picture('a new video', '/new');
  phone.tap({ for: 'episode', page: '/new-video', tapped: SHEET_WORDS.findStories });
  const body = { stories: STORIES, suggest: 6, topic: TOPIC, named: NAMED };
  return (await phone.send<{ id: string }>('POST', `/api/channels/${CHANNEL}/episodes/pitch`, body)).id;
}

// ── The report ───────────────────────────────────────────────────────────────

const sumOf = (ns: readonly number[]) => ns.reduce((a, b) => a + b, 0);
const usd = (n: number) => `$${n.toFixed(2)}`;

async function report(id: string): Promise<boolean> {
  const e = await episodeOf(id);
  const final = await phone.get<EpisodeFinalView>(`/api/episodes/${id}/final`);
  const ledger = await ledgerOf(id);
  const last = m.money.at(-1);
  const { compared, left } = prices(m.taps, ledger.jobs);
  const people: TapFor[] = ['episode', 'story 1', 'story 2', 'story 3', 'story 4', 'presenter'];
  const holds = m.stops.filter((s) => s.since !== undefined);
  const twice = holds.filter((s, i) =>
    holds.some((x, k) => k < i && x.answered && x.code === s.code && x.said === s.said),
  );
  const finished = e.cuts.filter((c) => c.videoUrl);
  if (final.cut?.videoUrl) await playable(final.cut.videoUrl, 'the finished video');
  const checks: [string, boolean][] = [
    ['it waits for the last approval', e.status === 'AWAITING_APPROVAL' && !e.openHold],
    [
      'four stories are in it',
      madeStories(e) === STORIES && e.segments.filter((s) => s.storyProjectId).length === STORIES,
    ],
    ['there is one finished video', finished.length === 1 && !!final.cut?.videoUrl],
    [
      'no hold came twice (but the watching, once for each change asked for)',
      twice.length <= m.fixAsked && twice.every((s) => s.code === 'first-watch'),
    ],
    ['every hold offered a choice', holds.every((s) => s.offered.length > 0)],
    [
      'what the pages say was spent is what the ledger holds',
      !!last &&
        cents(last.shownUsd) === cents(last.ledgerUsd) &&
        last.stories.every((s) => cents(s.shownUsd ?? 0) === cents(s.ledgerUsd)),
    ],
    ['no step cost more than the price or the limit its page named', compared.every((p) => !p.over)],
    ['every priced call has a price in the ledger', ledger.unpriced === 0],
    [
      'only the story asked for next was started with it',
      !!m.next && m.next.started.length === 2 && m.next.started.includes(m.next.title),
    ],
    ['the whole of "Fix this" was read by those who staged story 1 again', m.fixRead > 0],
    ['everything that was to go wrong did', REHEARSAL_FAULTS.every((f) => m.armed.includes(f) && !down(f))],
    ['nothing was sent to a publisher', ledger.publications === 0 && final.publication === null],
  ];
  const mayApprove = final.canApprove ? 'it can be approved' : `it cannot be approved: ${final.cannotApprove}`;
  const fromTaps = sumOf(ledger.jobs.filter((j) => m.taps.some((t) => t.jobId === j.id)).map((j) => j.usd));
  const spentOf = (x: MoneyAt) => x.stories.map((s) => `${s.n}: ${usd(s.shownUsd ?? 0)} and ${usd(s.ledgerUsd)}`);
  const lines = [
    `The rehearsal of a four-story episode (KI-985): ${e.theme}. Every service was a stand-in.`,
    '',
    'CHECKS',
    ...checks.map(([what, ok]) => `  ${ok ? 'yes' : 'NO '}  ${what}`),
    `  The page of the finished video: ${mayApprove}. It was not.`,
    '',
    'TAPS',
    ...people.map((w) => {
      const own = m.taps.filter((t) => t.for === w);
      return `  ${w}: ${own.length} (${own.filter((t) => t.tapped === OPENED).length} of them to open a page)`;
    }),
    `  in all: ${m.taps.length}`,
    '',
    'STOPS',
    ...m.stops.flatMap((s) => [
      `  [${s.part}] ${s.for} · ${s.code}: ${s.said}`,
      `      offered: ${s.offered.join(' / ') || 'nothing'}`,
      `      taken: ${s.chosen ?? 'nothing'}`,
      ...(s.details ? [`      details: ${s.details.slice(0, 400)}`] : []),
    ]),
    '',
    'PRICES SAID BEFORE A TAP, AND WHAT IT CAME TO (the stand-ins’ prices are made up: only the sums can be compared)',
    ...compared.map((p) => `  ${p.over ? 'OVER ' : ''}${p.line}`),
    `  more than the estimate beside a limit: ${compared.filter((p) => p.overEstimate).length} of ${compared.length}`,
    '',
    'TAPS THAT SPEND MONEY AND ARE NOT IN THAT LIST (what they came to is in the sums below)',
    ...(left.length ? left.map((l) => `  ${l}`) : ['  none']),
    '',
    'THE BUDGET',
    ...(m.budget.length ? m.budget.map((b) => `  ${b}`) : ['  never changed']),
    '',
    'SPENT, AS THE PAGE SAYS AND AS THE LEDGER HOLDS',
    ...m.money.map(
      (x) => `  after ${x.part}: ${usd(x.shownUsd)} and ${usd(x.ledgerUsd)}; the stories ${spentOf(x).join(', ')}`,
    ),
    `  the jobs of the taps come to ${usd(fromTaps)} of ${usd(ledger.usd)}; the rest ran by itself`,
    '',
    'FOUND ON THE WAY',
    ...(m.finds.length
      ? m.finds.map((f) => `  [${f.part}] ${f.where}\n      said: ${f.said}\n      better: ${f.better}`)
      : ['  nothing']),
  ];
  const text = `${lines.join('\n')}\n`;
  writeFileSync(resolve(process.env.REHEARSAL_DIR ?? '.', 'report.txt'), text);
  console.log(text);
  return checks.every(([, ok]) => ok);
}

/** The last page before the video goes out, looked at from all sides. Nothing of it is answered. */
async function lastPage(id: string): Promise<void> {
  const page = `/episodes/${id}`;
  await phone.picture('the last page', page);
  await phone.picture('the last page, Approve', page, [{ tap: WATCH_WORDS.approve }]);
  await phone.picture('the last page, Not this one', page, [{ tap: WATCH_WORDS.notThis }]);
  await phone.picture('the last page, what goes out', page, [{ tap: WATCH_WORDS.goesOut }]);
  await phone.picture('home at the end', '/');
}

async function main(): Promise<void> {
  const [want = ''] = process.argv.slice(2);
  if (!isWanted(want)) throw new Error(USAGE);
  const upTo = want === 'all' ? PARTS.length - 1 : PARTS.findIndex((p) => p.name === want);
  if (upTo >= 0) {
    phone.camera = await Pictures.open(BASE);
    m.episodeId ??= await pitch();
    phone.save();
    for (const part of PARTS.slice(0, upTo + 1)) if (!m.doneParts.includes(part.name)) await play(part, m.episodeId);
  }
  if (!m.episodeId) throw new Error('No episode was started yet');
  if (want === 'all') await lastPage(m.episodeId);
  if (want === 'all' || want === 'report') process.exitCode = (await report(m.episodeId)) ? 0 : 1;
}

main()
  .catch((err: unknown) => {
    const stopped = err instanceof Stuck || err instanceof Refused;
    phone.log(stopped ? 'stuck' : 'error', { why: err instanceof Error ? err.message : String(err) });
    if (!stopped) console.error(err);
    process.exitCode = 1;
  })
  .finally(() => phone.camera?.close());
