import { AnimationRenderJobInput } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { candidateSnap, memberSnap, snapshotOf } from '../../../../test/fixtures/episode-director.ts';
import { episodeCard, type AttentionEpisode } from '../attention.ts';
import { memberHold } from '../autopilot.ts';
import type { EpisodeSnapshot, ResumeSnap } from './director-ctx.ts';
import { decideCommissioning } from './steps/commissioning.ts';
import { decideFirstStory, firstScriptKey, firstStoryPending, firstStoryReplacement, firstWatchKey, ownerFixes, ownerScriptBrief, storiesTargetNow, type FirstStoryLoad } from './steps/first-story.ts';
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

const load = (o: Partial<FirstStoryLoad> = {}): FirstStoryLoad => ({ projectId: P1, script: { id: SCRIPT, version: 1, judgementId: PASS }, render: null, revisedAt: null, renderedAt: null, ...o });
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
    expect(read).toMatchObject({ kind: 'EPISODE_HOLD', label: 'Waiting for you: read story 1’s script', actions: [{ label: 'Read the script', href: '/episodes/ep-1#first-story' }] });
    expect(read.sentence).toBe('Read the script of “The Tulip”, the first story, before anything is recorded. Nothing has been spent on the other stories yet.');
    const watch = episodeCard(episode('first-watch'))!;
    expect(watch).toMatchObject({ label: 'Waiting for you: watch story 1', actions: [{ label: 'Watch story 1' }] });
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
