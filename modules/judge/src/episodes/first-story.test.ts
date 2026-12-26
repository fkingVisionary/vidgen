import { AnimationRenderJobInput, OWNER_HOLD_WORDS, ownerFixes, ownerHold } from '@docengine/core';
import { WHOLE_BOARD } from '@docengine/database';
import { describe, expect, it } from 'vitest';
import { candidateSnap, memberSnap, snapshotOf } from '../../../../test/fixtures/episode-director.ts';
import { episodeCard, type AttentionEpisode } from '../attention.ts';
import { memberHold } from '../autopilot.ts';
import type { DirectorCtx, EpisodeSnapshot, ResumeSnap } from './director-ctx.ts';
import { decideCommissioning } from './steps/commissioning.ts';
import { applyFirstStory, askedNext, decideFirstStory, firstScriptKey, firstStoryPending, firstStoryReplacement, firstWatchBudgetKey, firstWatchKey, firstWatchRefusedKey, keptOf, loadFirstStory, ownerScriptBrief, storiesTargetNow, storyBeingMade, type FirstStoryLoad } from './steps/first-story.ts';
import { decideScripting } from './steps/scripting.ts';

/**
 * "Make one story first" (PILOT-SAFE-1, SW-040), the Director's pure parts: one story while the option waits, the two
 * stops on it, a change acted on once, the rest released; and the Autopilot's wait lifted for the story let through.
 */

const P1 = '00000000-0000-7000-8000-0000000000a1';
const SCRIPT = '00000000-0000-7000-8000-0000000000b1';
const PASS = '00000000-0000-7000-8000-0000000000c1';
const RENDER = '00000000-0000-7000-8000-0000000000d1';
const RENDER_PASS = '00000000-0000-7000-8000-0000000000e1';
const at = (iso: string) => new Date(iso);

/** An episode (3 stories) made one story first, at SCRIPTING with story 1 (K1) accepted and at `status`. */
function oneFirst(o: { status?: EpisodeSnapshot['members'][number]['status']; go?: boolean; rest?: boolean; resumes?: ResumeSnap[]; commissions?: number } = {}): EpisodeSnapshot {
  const base = snapshotOf({ episode: { status: 'SCRIPTING', storiesTarget: 3, pitchedStories: 3, oneStoryFirst: true, firstStoryProjectId: o.go ? P1 : null, restStartedAt: o.rest ? at('2026-12-04T11:50:00.000Z') : null, firstCommissions: o.commissions ?? 1 } });
  const candidates = base.candidates.map((c, i) => (i === 0 ? { ...c, status: 'ACCEPTED' as const, projectId: P1 } : c));
  const members = [memberSnap(1, { projectId: P1, status: o.status ?? 'SCRIPT_APPROVED', activeJobs: [], lastResearchJob: null, architecture: { version: 1, estimatedSec: 300 }, script: { version: 1, estimatedSec: 300 } })];
  return { ...base, candidates, members, resumes: o.resumes ?? [] };
}

const load = (o: Partial<FirstStoryLoad> = {}): FirstStoryLoad => ({ projectId: P1, script: { id: SCRIPT, version: 1, judgementId: PASS }, render: null, revisedAt: null, renderedAt: null, renderFailed: false, ...o });
const answer = (action: ResumeSnap['action'], key: string, note: string | null = null, iso = '2026-12-04T11:40:00.000Z'): ResumeSnap => ({ id: `r-${action}`, action, escalationKey: key, candidateKey: null, kind: key.startsWith('first-script') ? 'first-script' : 'first-watch', code: key.split(':')[0]!, createdAt: at(iso), note });

describe('one story while the option waits', () => {
  it('tells one story until "Make the rest", then all of them', () => {
    expect(firstStoryPending(oneFirst().episode)).toBe(true);
    expect(storiesTargetNow(oneFirst())).toBe(1);
    expect(storiesTargetNow(oneFirst({ rest: true }))).toBe(3);
    const off = snapshotOf({ episode: { storiesTarget: 3 } });
    expect(firstStoryPending(off.episode)).toBe(false);
    expect(storiesTargetNow(off)).toBe(3);
  });

  it('commissions the first story by rank alone, and nothing more until it is released', () => {
    const s = snapshotOf({ episode: { storiesTarget: 3, pitchedStories: 3, oneStoryFirst: true, firstCommissions: 0 } });
    expect(decideCommissioning(s)).toMatchObject({ kind: 'act', action: { kind: 'COMMISSION', candidateKey: 'K1', replacement: false } });
    // K1 in research: nothing else is commissioned (no research of K2 or K3).
    const researching = { ...s, episode: { ...s.episode, firstCommissions: 1 }, candidates: s.candidates.map((c, i) => (i === 0 ? { ...c, status: 'RESEARCHING' as const, projectId: 'proj-1' } : c)), members: [memberSnap(1)] };
    expect(decideCommissioning(researching)).toEqual({ kind: 'wait', why: '1 story is still in research' });
    // Accepted: SCRIPTING, with the others waiting.
    const accepted = { ...researching, candidates: researching.candidates.map((c, i) => (i === 0 ? { ...c, status: 'ACCEPTED' as const } : c)), members: [memberSnap(1, { status: 'STORY_APPROVED', activeJobs: [], lastResearchJob: null })] };
    expect(decideCommissioning(accepted)).toEqual({ kind: 'status', to: 'SCRIPTING', reason: 'The first story is accepted: it is made first, and the other 2 wait until the owner has watched it' });
  });

  it('counts a replacement of story 1 once, and the others as first commissions after "Make the rest"', () => {
    expect(firstStoryReplacement(oneFirst({ commissions: 1 }))).toBe(true);
    expect(firstStoryReplacement(oneFirst({ commissions: 1, rest: true }))).toBe(false);
    expect(firstStoryReplacement(oneFirst({ commissions: 3, rest: true }))).toBe(true);
  });

  it('is exactly as before with the option off', () => {
    const s = snapshotOf({ episode: { storiesTarget: 3 } });
    expect(decideCommissioning(s)).toMatchObject({ kind: 'act', action: { kind: 'COMMISSION', candidateKey: 'K1', replacement: false } });
    expect(decideFirstStory(s, [], null)).toBeNull();
  });
});

describe('Stop 1: read story 1’s script', () => {
  it('waits while the script is written, then holds the episode before anything is voiced', () => {
    expect(decideScripting(oneFirst({ status: 'SCRIPT_REVIEW' }), load({ script: null }))).toMatchObject({ kind: 'wait', why: expect.stringMatching(/is being written/) });
    const d = decideScripting(oneFirst(), load());
    expect(d).toMatchObject({ kind: 'hold', hold: { kind: 'first-script', code: 'first-script', key: firstScriptKey(P1, PASS) } });
    expect((d as { hold: { choices: { action: string }[] } }).hold.choices.map((c) => c.action)).toEqual(['CONTINUE', 'CHANGE']);
  });

  it('revises the script with the owner’s words once, then waits for the Judge', () => {
    const key = firstScriptKey(P1, PASS);
    const asked = oneFirst({ resumes: [answer('CHANGE', key, 'Start with the fire')] });
    expect(decideScripting(asked, load())).toEqual({ kind: 'act', action: { kind: 'FIRST_REVISE', projectId: P1, candidateKey: 'K1', baseVersion: 1, words: 'Start with the fire' }, why: expect.any(String) });
    expect(decideScripting(asked, load({ revisedAt: at('2026-12-04T11:41:00.000Z') }))).toMatchObject({ kind: 'wait', why: expect.stringMatching(/being changed as the owner asked/) });
    // The revision passed: a new pass, a new stop.
    expect(decideScripting(asked, load({ script: { id: SCRIPT, version: 2, judgementId: RENDER_PASS }, revisedAt: at('2026-12-04T11:41:00.000Z') }))).toMatchObject({ kind: 'hold', hold: { key: firstScriptKey(P1, RENDER_PASS) } });
    expect(ownerScriptBrief('Start with the fire')).toMatch(/^The owner read this script before it was voiced and asked for this change, in their words: "Start with the fire"\./);
  });
});

describe('Stop 2: watch story 1', () => {
  it('waits while story 1 is made, then holds the episode with the finished story', () => {
    expect(decideScripting(oneFirst({ go: true, status: 'VOICE_COMPLETE' }), load())).toMatchObject({ kind: 'wait', why: expect.stringMatching(/voiced, storyboarded and rendered/) });
    const render = { id: RENDER, storyboardId: 'sb', storyboardVersion: 1, judgementId: RENDER_PASS };
    const d = decideScripting(oneFirst({ go: true, status: 'STORYBOARD_APPROVED' }), load({ render }));
    expect(d).toMatchObject({ kind: 'hold', hold: { kind: 'first-watch', code: 'first-watch', key: firstWatchKey(P1, RENDER_PASS) } });
  });

  it('renders story 1 again with the owner’s words once, and waits for the new render', () => {
    const render = { id: RENDER, storyboardId: 'sb', storyboardVersion: 1, judgementId: RENDER_PASS };
    const s = oneFirst({ go: true, status: 'STORYBOARD_APPROVED', resumes: [answer('CHANGE', firstWatchKey(P1, RENDER_PASS), 'The narrator covers the map')] });
    expect(decideScripting(s, load({ render, renderedAt: at('2026-12-04T11:00:00.000Z') }))).toMatchObject({ kind: 'act', action: { kind: 'FIRST_RENDER_AGAIN', storyboardId: 'sb', words: 'The narrator covers the map' } });
    expect(decideScripting(s, load({ render, renderedAt: at('2026-12-04T11:45:00.000Z') }))).toMatchObject({ kind: 'wait', why: expect.stringMatching(/rendered again/) });
  });

  it('after "Make the rest", goes back to COMMISSIONING for the others, and counts story 1 as scripted', () => {
    const released = oneFirst({ go: true, rest: true, status: 'STORYBOARD_APPROVED' });
    expect(decideScripting(released, null)).toEqual({ kind: 'status', to: 'COMMISSIONING', reason: 'The owner watched the first story and chose to make the rest: the other 2 stories are commissioned' });
    const all = { ...released, episode: { ...released.episode, firstCommissions: 3 } };
    all.candidates = all.candidates.map((c, i) => (i === 1 || i === 2 ? { ...c, status: 'ACCEPTED' as const, projectId: `proj-${i + 1}` } : c));
    all.members = [...all.members, memberSnap(2, { status: 'SCRIPT_APPROVED', activeJobs: [], lastResearchJob: null, script: { version: 1, estimatedSec: 300 } }), memberSnap(3, { status: 'SCRIPT_APPROVED', activeJobs: [], lastResearchJob: null, script: { version: 1, estimatedSec: 300 } })];
    expect(decideScripting(all, null)).toMatchObject({ kind: 'status', to: 'ORDERING' });
  });
});

/**
 * KI-1008, "You choose the next story": story 1 (K1) watched and kept, and one of the others asked for next. The answer
 * is all the Director reads of it: the story kept (`keptStory`) and the one named (`candidateKey`).
 */
describe('one story at a time: the story its owner asked for next (KI-1008)', () => {
  const P3 = '00000000-0000-7000-8000-0000000000a3';
  const P2 = '00000000-0000-7000-8000-0000000000a2';
  const kept = (projectId: string, next: string | null, iso = '2026-12-04T11:40:00.000Z'): ResumeSnap => ({ ...answer('CONTINUE', firstWatchKey(projectId, RENDER_PASS), null, iso), candidateKey: next, keptStory: projectId });
  const render = { id: RENDER, storyboardId: 'sb', storyboardVersion: 1, judgementId: RENDER_PASS };
  type Row = [key: string, projectId: string | null, status?: 'PITCHED' | 'RESEARCHING' | 'ACCEPTED' | 'REJECTED', member?: Partial<EpisodeSnapshot['members'][number]>];
  /** A 4-story episode whose first four suggested stories stand as `rows` say, in their stored order (resume's ranks). */
  function atATime(rows: Row[], o: { status?: 'SCRIPTING' | 'COMMISSIONING'; go?: string | null; rest?: boolean; resumes?: ResumeSnap[]; commissions?: number } = {}): EpisodeSnapshot {
    const restStartedAt = o.rest ? at('2026-12-04T11:50:00.000Z') : null;
    const base = snapshotOf({ episode: { status: o.status ?? 'SCRIPTING', storiesTarget: 4, pitchedStories: 4, oneStoryFirst: true, firstStoryProjectId: o.go ?? null, restStartedAt, firstCommissions: o.commissions ?? rows.filter((r) => r[1]).length } });
    const number = (key: string) => Number(key.slice(1));
    const candidates = rows.map(([key, projectId, status], i) => candidateSnap(number(key), { rank: i + 1, projectId, status: status ?? (projectId ? 'ACCEPTED' : 'PITCHED') }));
    const members = rows.flatMap(([key, projectId, , m]) => (projectId ? [memberSnap(number(key), { projectId, status: 'STORYBOARD_APPROVED', activeJobs: [], lastResearchJob: null, script: { version: 1, estimatedSec: 300 }, ...m })] : []));
    return { ...base, candidates, members, resumes: o.resumes ?? [] };
  }
  const live = (s: EpisodeSnapshot) => s.candidates.filter((c) => c.projectId && c.status !== 'REJECTED');

  it('opens one place for it, and none for the others', () => {
    const asked = atATime([['K1', P1], ['K3', null], ['K2', null], ['K4', null]], { resumes: [kept(P1, 'K3')] });
    expect([...keptOf(asked)]).toEqual([P1]);
    expect(askedNext(asked)?.key).toBe('K3');
    expect(storiesTargetNow(asked)).toBe(2);
    // Started, watched and kept in its turn: one more place each time, up to the episode's stories.
    const second = atATime([['K1', P1], ['K3', P3], ['K4', null], ['K2', null]], { resumes: [kept(P1, 'K3'), kept(P3, 'K4', '2026-12-04T11:55:00.000Z')] });
    expect([askedNext(second)?.key, storiesTargetNow(second)]).toEqual(['K4', 3]);
    // Everything asked for at once: all of them, and nothing is asked for by name.
    const rest = atATime([['K1', P1], ['K2', null], ['K3', null], ['K4', null]], { rest: true, resumes: [kept(P1, null)] });
    expect([askedNext(rest), storiesTargetNow(rest)]).toEqual([null, 4]);
    // An answer written before a story could be named kept nothing by name: the option reads as it did.
    const old = atATime([['K1', P1], ['K2', null]], { resumes: [answer('CONTINUE', firstWatchKey(P1, RENDER_PASS))] });
    expect([keptOf(old).size, askedNext(old), storiesTargetNow(old)]).toEqual([0, null, 1]);
    // With the option off the answers are never read.
    expect(askedNext({ ...asked, episode: { ...asked.episode, oneStoryFirst: false } })).toBeNull();
  });

  it('sends the episode back for that story alone, and starts it, whatever the rank says', () => {
    const rows: Row[] = [['K1', P1], ['K2', null], ['K3', null], ['K4', null]];
    const asked = { resumes: [kept(P1, 'K3')] };
    const title = candidateSnap(3).title;
    expect(decideScripting(atATime(rows, asked), null)).toEqual({ kind: 'status', to: 'COMMISSIONING', reason: `The owner watched story 1 and asked for K3 "${title}" next: it is commissioned on its own` });
    // Read again from the same facts after a restart: the same story, once, as a first commission.
    for (let i = 0; i < 2; i++) expect(decideCommissioning(atATime(rows, { ...asked, status: 'COMMISSIONING' }))).toMatchObject({ kind: 'act', action: { kind: 'COMMISSION', candidateKey: 'K3', replacement: false } });
    // In research: nothing else starts. Accepted: on to its script, with the two after it waiting.
    const researching: Row[] = [['K1', P1], ['K3', P3, 'RESEARCHING', { status: 'RESEARCHING', activeJobs: ['RESEARCH'] }], ['K2', null], ['K4', null]];
    expect(decideCommissioning(atATime(researching, { ...asked, status: 'COMMISSIONING' }))).toEqual({ kind: 'wait', why: '1 story is still in research' });
    const accepted: Row[] = [['K1', P1], ['K3', P3, 'ACCEPTED', { status: 'STORY_APPROVED' }], ['K2', null], ['K4', null]];
    expect(decideCommissioning(atATime(accepted, { ...asked, status: 'COMMISSIONING' }))).toEqual({ kind: 'status', to: 'SCRIPTING', reason: 'Story 2 is accepted: it is made next, and the 2 after it wait until the owner has watched it' });
  });

  it('a story whose research fails is replaced once, by one story, and no second one starts beside it', () => {
    const rows: Row[] = [['K1', P1], ['K3', P3, 'REJECTED', { status: 'FAILED', failedFromStatus: 'RESEARCHING', archived: true }], ['K2', null], ['K4', null]];
    const failed = atATime(rows, { status: 'COMMISSIONING', resumes: [kept(P1, 'K3')] });
    // Asked for once: a story that was started is never asked for again, so the next one is the replacement it is.
    expect(askedNext(failed)).toBeNull();
    expect(storiesTargetNow(failed)).toBe(2);
    expect(firstStoryReplacement(failed)).toBe(true);
    const d = decideCommissioning(failed);
    expect(d).toMatchObject({ kind: 'act', action: { kind: 'COMMISSION', replacement: true } });
    const inPlace = atATime([rows[0]!, rows[1]!, ['K2', P2, 'RESEARCHING', { status: 'RESEARCHING', activeJobs: ['RESEARCH'] }], rows[3]!], { status: 'COMMISSIONING', resumes: [kept(P1, 'K3')], commissions: 2 });
    expect(decideCommissioning(inPlace)).toEqual({ kind: 'wait', why: '1 story is still in research' });
  });

  it('is written with no stop of its own, made once its script is approved, and watched as story 2', () => {
    const resumes = [kept(P1, 'K3')];
    const story = (status: EpisodeSnapshot['members'][number]['status'], o: { go?: string; script?: boolean } = {}) =>
      atATime([['K1', P1], ['K3', P3, 'ACCEPTED', { status, ...(o.script === false ? { script: null } : {}) }], ['K2', null], ['K4', null]], { resumes, go: o.go });
    const x = (o: Partial<FirstStoryLoad> = {}) => load({ projectId: P3, ...o });
    expect(storyBeingMade(story('SCRIPT_REVIEW'), live(story('SCRIPT_REVIEW')))).toMatchObject({ story: { key: 'K3' }, n: 2 });
    expect(decideScripting(story('SCRIPT_REVIEW', { script: false }), x({ script: null }))).toMatchObject({ kind: 'wait', why: expect.stringMatching(/^story 2 K3 ".*" is being written: it is made once its script is approved$/) });
    // Never the stop to read a script, whoever approved it.
    for (const judgementId of [PASS, null]) {
      expect(decideScripting(story('SCRIPT_APPROVED'), x({ script: { id: SCRIPT, version: 1, judgementId } }))).toMatchObject({ kind: 'act', action: { kind: 'FIRST_PASSED', projectId: P3, candidateKey: 'K3' } });
    }
    expect(decideScripting(story('VOICE_COMPLETE', { go: P3 }), x())).toMatchObject({ kind: 'wait', why: expect.stringMatching(/^story 2 .* is being voiced, storyboarded and rendered/) });
    const d = decideScripting(story('STORYBOARD_APPROVED', { go: P3 }), x({ render: { ...render, advice: { verdict: 'PASS', summary: 'It holds (test).' } } }));
    expect(d).toMatchObject({ kind: 'hold', hold: { kind: 'first-watch', code: 'first-watch', key: firstWatchKey(P3, RENDER_PASS), numbers: { story: 2 } } });
    const { hold } = d as Extract<typeof d, { kind: 'hold' }>;
    expect(hold.message).toMatch(/^Story K3 ".*" is finished: watch it before the next story is made\. "Make the rest" keeps this render as story 2\./);
    expect(ownerHold({ kind: hold.kind, code: hold.code, message: hold.message, choices: hold.choices, titles: { K3: 'The Heist' } }).sentence).toBe('Watch “The Heist”, finished. The next story starts when you say so.');
    // "Fix this" on it: the same fix as story 1's, on this story.
    const fix = { ...story('STORYBOARD_APPROVED', { go: P3 }), resumes: [...resumes, answer('CHANGE', firstWatchKey(P3, RENDER_PASS), 'Move the map', '2026-12-04T11:55:00.000Z')] };
    expect(decideScripting(fix, x({ render, renderedAt: at('2026-12-04T11:50:00.000Z') }))).toMatchObject({ kind: 'act', action: { kind: 'FIRST_RENDER_AGAIN', projectId: P3, candidateKey: 'K3', words: 'Move the map' } });
  });

  it('let through, it is told so, for nothing else wakes it; never where the episode changed meanwhile', async () => {
    const rows: Row[] = [['K1', P1], ['K3', P3, 'ACCEPTED', { status: 'SCRIPT_APPROVED' }], ['K2', null]];
    const s = atATime(rows, { resumes: [kept(P1, 'K3')] });
    const through = async (row: { firstStoryProjectId?: string; holdReason?: string }) => {
      const did: string[] = [];
      const episode = {
        findUnique: async () => ({ frameProjectId: 'frame' }),
        findUniqueOrThrow: async () => ({ ...s.episode, holdReason: null, ...row }),
        update: async (q: { data: { firstStoryProjectId: string } }) => {
          did.push(`let through ${q.data.firstStoryProjectId}`);
        },
      };
      const db = {
        $transaction: async (go: (tx: unknown) => Promise<boolean>) => {
          const done = await go({ $queryRaw: async () => [], episode });
          if (done) did.push('committed');
          return done;
        },
      };
      const nudgeMembers = (ids: readonly string[]) => void did.push(`woke ${ids.join()}`);
      const ctx = { db, logger: { info: () => {} }, nudgeMembers };
      const passed = { kind: 'FIRST_PASSED', projectId: P3, candidateKey: 'K3', scriptVersion: 1 } as const;
      return [await applyFirstStory(ctx as unknown as DirectorCtx, s, passed), did];
    };
    expect(await through({})).toEqual(['did', [`let through ${P3}`, 'committed', `woke ${P3}`]]);
    // Another story was let through, or the episode is held: nobody is woken.
    const nothing = [{ wait: 'the episode changed meanwhile' }, []];
    expect(await through({ firstStoryProjectId: P2 })).toEqual(nothing);
    expect(await through({ holdReason: 'budget: short' })).toEqual(nothing);
  });

  it('with the last story asked for, the episode goes on as any other: no stop after it', () => {
    const done = [kept(P1, 'K3'), kept(P3, 'K2', '2026-12-04T11:50:00.000Z'), kept(P2, 'K4', '2026-12-04T11:59:00.000Z')];
    const P4 = '00000000-0000-7000-8000-0000000000a4';
    const three: Row[] = [['K1', P1], ['K3', P3], ['K2', P2]];
    const last = atATime([...three, ['K4', null]], { rest: true, status: 'COMMISSIONING', go: P2, resumes: done });
    expect(decideCommissioning(last)).toMatchObject({ kind: 'act', action: { kind: 'COMMISSION', candidateKey: 'K4', replacement: false } });
    const all = atATime([...three, ['K4', P4, 'ACCEPTED', { status: 'SCRIPT_APPROVED' }]], { rest: true, go: P2, resumes: done });
    expect(decideScripting(all, null)).toMatchObject({ kind: 'status', to: 'ORDERING' });
  });

  it('a kept story that left the episode since is no place kept: one story is made in its place', () => {
    const s = atATime([['K1', P1, 'REJECTED'], ['K3', P3], ['K2', null]], { resumes: [kept(P1, 'K3')] });
    expect(keptOf(s).size).toBe(0);
    expect(storiesTargetNow(s)).toBe(1);
  });

  it('says the story by its number on the Needs-you card', () => {
    const card = episodeCard({
      id: 'ep-1',
      title: 'Experiments that went horribly wrong',
      status: 'SCRIPTING',
      holdReason: 'first-watch: Story K3 "The Tulip" …',
      heldAt: at('2026-12-04T11:00:00.000Z'),
      statusAt: at('2026-12-04T10:00:00.000Z'),
      escalation: { kind: 'first-watch', code: 'first-watch', message: 'Story K3 "The Tulip" is finished: watch it before the next story is made', choices: [{ action: 'CONTINUE', label: 'go' }, { action: 'CHANGE', label: 'change' }], numbers: { story: 2 } },
      titles: { K3: 'The Tulip' },
      named: [],
      findingMore: false,
      channelStatus: 'ACTIVE',
      channel: null,
      mock: true,
    } as unknown as AttentionEpisode)!;
    expect(card).toMatchObject({ label: 'Waiting for you: watch story 2', sentence: 'Watch “The Tulip”, finished. The next story starts when you say so.', actions: [{ label: 'Watch the story', href: '/episodes/ep-1#first-story' }] });
  });
});

describe('the Autopilot lets the story through once its script was read', () => {
  const story = (status: 'SCRIPT_APPROVED' | 'VOICE_COMPLETE', go: string | null) => memberHold({ kind: 'EPISODE_STORY', status, episode: { status: 'SCRIPTING', firstStoryGo: go }, candidate: { status: 'ACCEPTED' }, projectId: P1 });
  it('holds story 1 before "Looks good", and lets it be voiced, storyboarded and rendered after', () => {
    expect(story('SCRIPT_APPROVED', null)).toMatch(/stories are narrated once the running order has passed/);
    expect(story('SCRIPT_APPROVED', P1)).toBeNull();
    expect(story('VOICE_COMPLETE', P1)).toBeNull();
    // Another story is never let through by it.
    expect(memberHold({ kind: 'EPISODE_STORY', status: 'SCRIPT_APPROVED', episode: { status: 'SCRIPTING', firstStoryGo: P1 }, candidate: { status: 'ACCEPTED' }, projectId: 'other' })).toMatch(/narrated once/);
    // An episode that is over still holds it.
    expect(memberHold({ kind: 'EPISODE_STORY', status: 'SCRIPT_APPROVED', episode: { status: 'CANCELLED', firstStoryGo: P1 }, candidate: { status: 'ACCEPTED' }, projectId: P1 })).toMatch(/cancelled/);
  });
});

describe('the Needs-you card of a stop', () => {
  const episode = (code: 'first-script' | 'first-watch'): AttentionEpisode => ({
    id: 'ep-1',
    title: 'Experiments that went horribly wrong',
    status: 'SCRIPTING',
    holdReason: `${code}: Story K1 "The Tulip" …`,
    heldAt: at('2026-12-04T11:00:00.000Z'),
    statusAt: at('2026-12-04T10:00:00.000Z'),
    escalation: { kind: code, code, message: 'Story K1 "The Tulip" …', choices: [{ action: 'CONTINUE', label: 'go' }, { action: 'CHANGE', label: 'change' }] },
    titles: { K1: 'The Tulip' },
    named: [],
    findingMore: false,
    channelStatus: 'ACTIVE',
    channel: null,
    mock: true,
  }) as unknown as AttentionEpisode;
  it('says which stop waits, and opens its section', () => {
    const read = episodeCard(episode('first-script'))!;
    expect(read).toMatchObject({ kind: 'EPISODE_HOLD', label: 'Waiting for you: read the first story’s script', actions: [{ label: 'Read the script', href: '/episodes/ep-1#first-story' }] });
    expect(read.sentence).toBe('Read the script of “The Tulip”, the first story, before anything is recorded. Nothing has been spent on the other stories yet.');
    const watch = episodeCard(episode('first-watch'))!;
    expect(watch).toMatchObject({ label: 'Waiting for you: watch the first story', actions: [{ label: 'Watch the story' }] });
  });
});

describe('"Fix this" that comes to nothing (KI-968)', () => {
  const key = firstWatchKey(P1, RENDER_PASS);
  const advice = { verdict: 'PASS', summary: 'It holds (test).' };
  const render = { id: RENDER, storyboardId: 'sb', storyboardVersion: 1, judgementId: RENDER_PASS, advice };
  const story = (resumes: ResumeSnap[]) => oneFirst({ go: true, status: 'STORYBOARD_APPROVED', resumes });
  const asked = answer('CHANGE', key, 'Move the map', '2026-12-04T11:40:00.000Z');
  const tried = at('2026-12-04T11:45:00.000Z');
  const failed = load({ render, renderedAt: tried, renderFailed: true });
  const holdOf = (d: ReturnType<typeof decideScripting>) => {
    expect(d).toMatchObject({ kind: 'hold', hold: { kind: 'first-watch', code: 'first-watch', key } });
    const { hold } = d as Extract<typeof d, { kind: 'hold' }>;
    expect(hold.choices.map((c) => c.action)).toEqual(['CONTINUE', 'CHANGE']);
    return hold;
  };
  const said = ({ kind, code, message, choices }: ReturnType<typeof holdOf>) =>
    ownerHold({ kind, code, message, choices, titles: { K1: 'The Heist' } }).sentence;

  it('offers the finished render again, with both choices, once the new render failed; look after look', () => {
    // The failed render is newer than the answer: it counted as one being made, and the episode waited for it for ever.
    const hold = holdOf(decideScripting(story([asked]), failed));
    const why = 'The fix asked for on it was not made (its new render failed), so this render is still the one to keep';
    expect(hold.message).toContain(` ${why}. "Make the rest" keeps this render as story 1. `);
    expect(said(hold)).toBe(OWNER_HOLD_WORDS.firstWatchFailed.replace('{story}', '“The Heist”'));
    expect(decideScripting(story([asked]), failed)).toEqual(decideScripting(story([asked]), failed));
    // The same where the Judge had passed it.
    const passed = holdOf(decideScripting(story([asked]), { ...failed, render: { ...render, advice: undefined } }));
    expect(passed.message).toContain(`passed the Judge: watch it before the other stories are made. ${why}.`);
    expect(said(passed)).toMatch(/^Making “The Heist” again with your change did not finish\./);
    // Never said of a render no fix was asked for on.
    const unasked = holdOf(decideScripting(story([]), failed));
    expect(said(unasked)).toMatch(/^Watch “The Heist”, the first story, finished\./);
  });

  it('asks nothing while a render runs on it, and renders it again once for each new "Fix this"', () => {
    const waits = (why: string) => ({ kind: 'wait', why: expect.stringContaining(why) });
    const being = decideScripting(story([asked]), load({ render, renderedAt: tried }));
    expect(being).toMatchObject(waits("rendered again with the owner's fixes"));
    // Tried again from the story's own page: that one runs.
    const s = story([asked]);
    const running = { ...s, members: s.members.map((m) => ({ ...m, activeJobs: ['ANIMATION_RENDER' as const] })) };
    expect(decideScripting(running, failed)).toMatchObject(waits('being made again (ANIMATION_RENDER running on it)'));
    // Asked again after the failure: the newest answer is the one acted on, with its own words; its render then runs.
    const twice = story([asked, answer('CHANGE', key, 'Move the map to the left', '2026-12-04T11:50:00.000Z')]);
    const action = { kind: 'FIRST_RENDER_AGAIN', words: 'Move the map to the left' };
    expect(decideScripting(twice, failed)).toMatchObject({ kind: 'act', action });
    const second = { ...failed, renderedAt: at('2026-12-04T11:51:00.000Z') };
    expect(decideScripting(twice, { ...second, renderFailed: false })).toMatchObject({ kind: 'wait' });
    holdOf(decideScripting(twice, second));
  });

  it('offers it again once the owner went on from the hold that said it could not be rendered', () => {
    const refused = answer('CONTINUE', firstWatchRefusedKey(P1, 'sb'), null, '2026-12-04T11:42:00.000Z');
    const x = load({ render, renderedAt: at('2026-12-04T11:00:00.000Z') });
    // Before their answer the render is asked for; after it, it was asked for again and refused again, for ever.
    expect(decideScripting(story([asked]), x)).toMatchObject({ kind: 'act', action: { kind: 'FIRST_RENDER_AGAIN' } });
    const hold = holdOf(decideScripting(story([asked, refused]), x));
    expect(said(hold)).toBe(OWNER_HOLD_WORDS.firstWatchUnmade.replace('{story}', '“The Heist”'));
    // Asked for once more after that: tried once more.
    const later = answer('CHANGE', key, 'Now it can', '2026-12-04T11:55:00.000Z');
    const once = decideScripting(story([asked, refused, later]), x);
    expect(once).toMatchObject({ kind: 'act', action: { words: 'Now it can' } });
  });

  it.each(['', ':episode'])('offers it again once the owner kept it where its fix needed more money (key%s, KI-984)', (suffix) => {
    const kept = answer('ACCEPT', `${firstWatchBudgetKey(P1, asked.id)}${suffix}`, null, '2026-12-04T11:42:00.000Z');
    const x = load({ render, renderedAt: at('2026-12-04T11:00:00.000Z') });
    const hold = holdOf(decideScripting(story([asked, kept]), x));
    expect(said(hold)).toBe(OWNER_HOLD_WORDS.firstWatchUnmade.replace('{story}', '“The Heist”'));
    // Kept over the price of another change says nothing about this one.
    const other = { ...kept, escalationKey: `${firstWatchBudgetKey(P1, 'another')}${suffix}` };
    expect(decideScripting(story([asked, other]), x)).toMatchObject({ kind: 'act', action: { kind: 'FIRST_RENDER_AGAIN' } });
  });

  it('reads the newest render of the whole story, and whose it is once it ended without a video', async () => {
    type Newest = { status: string; job: { status: string } | null } | null;
    const read = async (newest: Newest, o: { level?: string; autopilot?: boolean } = {}) => {
      const none = async () => null;
      const db = {
        script: { findFirst: none },
        projectEvent: { findFirst: none },
        channel: { findUnique: async () => ({ autonomyLevel: o.level ?? 'L0' }) },
        animationRender: {
          findFirst: async (q: { where: { status?: string; storyboard: unknown } }) => {
            expect(q.where.storyboard).toMatchObject(WHOLE_BOARD);
            return q.where.status || !newest ? null : { createdAt: tried, ...newest };
          },
        },
      };
      const ctx = { db, deps: { autopilotEnabled: o.autopilot ?? true } } as unknown as DirectorCtx;
      const s = story([asked]);
      const x = await loadFirstStory(ctx, s, s.candidates.filter((c) => c.projectId === P1));
      return [x!.renderedAt, x!.renderFailed];
    };
    const row = (status: string, job: string | null = null) => ({ status, job: job ? { status: job } : null });
    expect(await read(null)).toEqual([null, false]);
    expect(await read(row('FAILED', 'FAILED'))).toEqual([tried, true]);
    // Its job was cancelled, or failed, before the render's own row was closed.
    expect(await read(row('QUEUED', 'CANCELLED'))).toEqual([tried, true]);
    expect(await read(row('RUNNING', 'FAILED'))).toEqual([tried, true]);
    const stands = [row('QUEUED', 'QUEUED'), row('RUNNING', 'RUNNING'), row('QUEUED'), row('SUCCEEDED', 'SUCCEEDED')];
    for (const r of stands) expect(await read(r)).toEqual([tried, false]);
    // Above L0 the story's Autopilot asks about a failed render itself; with the Autopilot off nobody else does.
    expect(await read(row('FAILED', 'FAILED'), { level: 'L1' })).toEqual([tried, false]);
    expect(await read(row('FAILED', 'FAILED'), { level: 'L1', autopilot: false })).toEqual([tried, true]);
  });
});

describe('"Fix this" at the second stop (KI-968)', () => {
  it('sends the whole note to the render, short or long, as fixes its job can read', () => {
    // The page takes up to 1,000 characters; over 460 the job could not read what it was sent, and failed every time.
    const short = 'Move the map to the side.';
    expect(ownerFixes(short)).toEqual({ '*': [`The owner watched this story and asked: ${short}`] });
    for (const n of [460, 461, 1000]) {
      const note = 'Hold the map for longer. '.repeat(40).slice(0, n - 1).trimEnd().padEnd(n, 'x');
      const fixes = ownerFixes(note);
      const input = { renderId: RENDER, storyboardId: SCRIPT, version: 1, maxCostUsd: 3, estimateUsd: 0.6, requestedBy: 'director', fixes };
      expect(AnimationRenderJobInput.safeParse(input).success, `${n} characters`).toBe(true);
      expect(fixes['*']!.map((l) => l.replace('The owner watched this story and asked: ', '')).join(' ')).toBe(note);
    }
  });
});
