import { describe, expect, it } from 'vitest';
import { EPISODE_JOB_TYPES } from './contracts/episode.ts';
import { JOB_TYPES, PROJECT_STATUSES, type ProjectKind, type ProjectStatus } from './enums.ts';
import {
  ARTIFACT_SIDE_JOBS,
  FRAME_JOBS,
  FRAME_NEXT,
  FRAME_STATUSES,
  SIDE_JOBS,
  STATUS_DEFINITIONS,
  assertTransition,
  canTransition,
  forwardStatus,
  frameJobRefusal,
  getAvailableActions,
  getTransitionKind,
  isSideJob,
  jobPhase,
  resolveApproval,
  resolveEnqueue,
  startsNewPhaseRun,
  statusIndex,
  type AvailableActions,
} from './pipeline.ts';

const HAPPY_PATH: ProjectStatus[] = PROJECT_STATUSES.filter((s) => s !== 'FAILED');

describe('pipeline definition', () => {
  it('follows the canonical status order on the happy path, from IDEA to PUBLISHED', () => {
    const walked: ProjectStatus[] = ['IDEA'];
    let current: ProjectStatus | null = 'IDEA';
    while ((current = forwardStatus(current)) !== null) walked.push(current);
    expect(walked).toEqual(HAPPY_PATH);
  });

  it('assigns every phase job type to exactly one status, and side jobs to none', () => {
    for (const type of JOB_TYPES) {
      const owners = PROJECT_STATUSES.filter((s) => STATUS_DEFINITIONS[s].jobs.includes(type));
      if (isSideJob(type)) {
        expect(owners, type).toEqual([]);
        expect(() => jobPhase(type)).toThrow(/side job/);
        continue;
      }
      expect(owners, type).toHaveLength(1);
      expect(jobPhase(type)).toBe(owners[0]);
    }
  });

  it('runs story angles as a side job in the story statuses, without starting or advancing anything', () => {
    expect(SIDE_JOBS.STORY_ANGLES).toEqual(['STORY_SELECTION', 'STORY_REVIEW', 'STORY_APPROVED']);
    for (const s of ['STORY_SELECTION', 'STORY_REVIEW', 'STORY_APPROVED'] as const) {
      expect(resolveEnqueue(s, 'STORY_ANGLES')).toEqual({ ok: true, enterStatus: null });
      expect(getAvailableActions(s).sideJobs).toEqual(['STORY_ANGLES']);
      expect(getAvailableActions(s).runnableJobs).not.toContain('STORY_ANGLES');
    }
    for (const s of ['RESEARCH_COMPLETE', 'STORY_MINING', 'STORY_ARCHITECTING', 'SCRIPT_DRAFT', 'FAILED'] as const) {
      expect(resolveEnqueue(s, 'STORY_ANGLES').ok, s).toBe(false);
      expect(getAvailableActions(s).sideJobs).toEqual([]);
    }
    // The architecture still starts from the selection as before.
    expect(resolveEnqueue('STORY_SELECTION', 'STORY_ARCHITECTURE')).toEqual({ ok: true, enterStatus: 'STORY_ARCHITECTING' });
  });

  it('gives every non-FAILED status a dashboard stage', () => {
    for (const s of HAPPY_PATH) expect(STATUS_DEFINITIONS[s].stage, s).not.toBeNull();
  });

  it('has exactly the seven human review points, each with approve and reject targets', () => {
    const gated = PROJECT_STATUSES.filter((s) => STATUS_DEFINITIONS[s].gate);
    expect(gated).toEqual(['RESEARCH_REVIEW', 'STORY_REVIEW', 'SCRIPT_REVIEW', 'VOICE_REVIEW', 'STORYBOARD_REVIEW', 'VISUAL_REVIEW', 'QA']);
    for (const s of gated) {
      const gate = STATUS_DEFINITIONS[s].gate!;
      // Rejection always goes back, approval always goes forward.
      expect(statusIndex(gate.onReject)).toBeLessThan(statusIndex(s));
      expect(statusIndex(gate.onApprove)).toBeGreaterThan(statusIndex(s));
    }
  });

  it('mines stories, lets the editor curate, then architects; a human approves before anything moves on', () => {
    expect(forwardStatus('RESEARCH_COMPLETE')).toBe('STORY_MINING');
    expect(jobPhase('STORY_MINING')).toBe('STORY_MINING');
    expect(getTransitionKind('STORY_MINING', 'STORY_SELECTION')).toBe('COMPLETE');
    expect(getTransitionKind('STORY_SELECTION', 'STORY_ARCHITECTING')).toBe('START');
    expect(jobPhase('STORY_ARCHITECTURE')).toBe('STORY_ARCHITECTING');
    expect(getTransitionKind('STORY_ARCHITECTING', 'STORY_REVIEW')).toBe('COMPLETE');
    expect(getTransitionKind('STORY_REVIEW', 'STORY_APPROVED')).toBe('APPROVE');
    // Reject → rework: back to the editor's selection, where the architecture can be regenerated.
    expect(getTransitionKind('STORY_REVIEW', 'STORY_SELECTION')).toBe('REJECT');
    // Approval does not start the script: that is a separate, human-initiated START.
    expect(STATUS_DEFINITIONS.STORY_APPROVED.onJobsComplete).toBeUndefined();
    expect(getTransitionKind('STORY_APPROVED', 'SCRIPT_DRAFT')).toBe('START');
    // Another mining pass from selection or review is a rewind.
    expect(getTransitionKind('STORY_SELECTION', 'STORY_MINING')).toBe('REWIND');
    expect(getTransitionKind('STORY_REVIEW', 'STORY_MINING')).toBe('REWIND');
  });

  it('requires storyboard approval before any visual generation (cost control)', () => {
    expect(jobPhase('VISUAL_GENERATION')).toBe('VISUAL_GENERATING');
    expect(getTransitionKind('VISUAL_PLANNING', 'VISUAL_GENERATING')).toBeNull();
    // Approving the storyboard reaches a milestone; generation is a separate START from it.
    expect(getTransitionKind('STORYBOARD_REVIEW', 'STORYBOARD_APPROVED')).toBe('APPROVE');
    expect(getTransitionKind('STORYBOARD_REVIEW', 'VISUAL_GENERATING')).toBeNull();
    expect(getTransitionKind('STORYBOARD_APPROVED', 'VISUAL_GENERATING')).toBe('START');
    expect(getTransitionKind('STORYBOARD_REVIEW', 'VISUAL_PLANNING')).toBe('REJECT');
  });

  it('makes an approved storyboard a milestone that runs nothing and starts nothing by itself', () => {
    const def = STATUS_DEFINITIONS.STORYBOARD_APPROVED;
    expect(def).toEqual({ stage: 'STORYBOARD', stageState: 'COMPLETE', jobs: [], next: 'VISUAL_GENERATING' });
    expect(STATUS_DEFINITIONS.STORYBOARD_REVIEW.gate).toEqual({ gate: 'STORYBOARD', onApprove: 'STORYBOARD_APPROVED', onReject: 'VISUAL_PLANNING' });
    expect(statusIndex('STORYBOARD_APPROVED')).toBe(statusIndex('STORYBOARD_REVIEW') + 1);
    // Nothing runs in the milestone, so nothing can fail there.
    expect(canTransition('STORYBOARD_APPROVED', 'FAILED')).toBe(false);
    // An edit reopens the review; a re-plan goes further back.
    expect(getTransitionKind('STORYBOARD_APPROVED', 'STORYBOARD_REVIEW')).toBe('REWIND');
    expect(getTransitionKind('STORYBOARD_APPROVED', 'VISUAL_PLANNING')).toBe('REWIND');
    expect(getAvailableActions('STORYBOARD_APPROVED')).toMatchObject({ gate: null, startsPhase: 'VISUAL_GENERATING', sideJobs: [] });
  });

  it('plans a storyboard preview as a side job while the narration is reviewed or complete, never moving the project', () => {
    expect(isSideJob('STORYBOARD_PREVIEW')).toBe(true);
    expect(SIDE_JOBS.STORYBOARD_PREVIEW).toEqual(['VOICE_REVIEW', 'VOICE_COMPLETE']);
    expect(() => jobPhase('STORYBOARD_PREVIEW')).toThrow(/side job/);
    for (const s of ['VOICE_REVIEW', 'VOICE_COMPLETE'] as const) {
      expect(resolveEnqueue(s, 'STORYBOARD_PREVIEW')).toEqual({ ok: true, enterStatus: null });
      expect(getAvailableActions(s).sideJobs).toEqual(['STORYBOARD_PREVIEW']);
      expect(getAvailableActions(s).runnableJobs).not.toContain('STORYBOARD_PREVIEW');
    }
    for (const s of ['SCRIPT_APPROVED', 'VOICE_GENERATING', 'VISUAL_PLANNING', 'STORYBOARD_REVIEW', 'STORYBOARD_APPROVED', 'FAILED'] as const) {
      expect(resolveEnqueue(s, 'STORYBOARD_PREVIEW').ok, s).toBe(false);
    }
    // The phase job still starts from the VOICE milestone.
    expect(resolveEnqueue('VOICE_COMPLETE', 'VISUAL_PLAN')).toEqual({ ok: true, enterStatus: 'VISUAL_PLANNING' });
    expect(getAvailableActions('VOICE_COMPLETE')).toMatchObject({ runnableJobs: ['VISUAL_PLAN'], startsPhase: 'VISUAL_PLANNING', sideJobs: ['STORYBOARD_PREVIEW'] });
  });

  it('renders an animation as a side job its approved storyboard allows, whatever the status (even FAILED), never moving the project', () => {
    expect(ARTIFACT_SIDE_JOBS).toContain('ANIMATION_RENDER');
    expect(isSideJob('ANIMATION_RENDER')).toBe(true);
    expect(() => jobPhase('ANIMATION_RENDER')).toThrow(/side job/);
    for (const s of PROJECT_STATUSES) {
      expect(resolveEnqueue(s, 'ANIMATION_RENDER')).toEqual({ ok: true, enterStatus: null });
      // The status alone cannot say: the dashboard's side jobs never list it.
      expect(getAvailableActions(s).sideJobs).not.toContain('ANIMATION_RENDER');
      expect(getAvailableActions(s).runnableJobs).not.toContain('ANIMATION_RENDER');
    }
  });

  it("runs an anthology episode's jobs as artifact side jobs: allowed in any status of its frame project, never moving it", () => {
    expect(ARTIFACT_SIDE_JOBS).toEqual(['ANIMATION_RENDER', ...EPISODE_JOB_TYPES]);
    for (const type of EPISODE_JOB_TYPES) {
      expect(isSideJob(type), type).toBe(true);
      expect(() => jobPhase(type)).toThrow(/side job/);
      for (const s of PROJECT_STATUSES) {
        expect(resolveEnqueue(s, type), `${s} ${type}`).toEqual({ ok: true, enterStatus: null });
        expect(getAvailableActions(s).sideJobs).not.toContain(type);
        expect(getAvailableActions(s).runnableJobs).not.toContain(type);
      }
    }
  });
});

describe('getTransitionKind', () => {
  it.each([
    ['IDEA', 'RESEARCHING', 'START'],
    ['RESEARCHING', 'RESEARCH_REVIEW', 'COMPLETE'],
    ['RESEARCH_REVIEW', 'RESEARCH_COMPLETE', 'APPROVE'],
    ['RESEARCH_REVIEW', 'RESEARCHING', 'REJECT'],
    ['SCRIPT_REVIEW', 'SCRIPT_DRAFT', 'REJECT'],
    ['QA', 'APPROVED', 'APPROVE'],
    ['QA', 'EDITING', 'REJECT'],
    ['APPROVED', 'PUBLISHED', 'COMPLETE'],
    ['VOICE_GENERATING', 'FAILED', 'FAIL'],
    ['VISUAL_REVIEW', 'SCRIPT_DRAFT', 'REWIND'],
    ['APPROVED', 'IDEA', 'REWIND'],
  ] as const)('%s → %s is %s', (from, to, kind) => {
    expect(getTransitionKind(from, to)).toBe(kind);
  });

  it.each([
    ['RESEARCHING', 'RESEARCH_COMPLETE'], // cannot skip research review
    ['SCRIPT_DRAFT', 'SCRIPT_APPROVED'], // cannot skip script review
    ['SCRIPT_REVIEW', 'VOICE_GENERATING'], // cannot skip a milestone
    ['EDITING', 'APPROVED'], // cannot skip render + QA
    ['IDEA', 'PUBLISHED'],
    ['RESEARCH_REVIEW', 'FAILED'], // nothing runs in a review status, so nothing can fail there
    ['IDEA', 'IDEA'],
  ] as const)('%s → %s is illegal', (from, to) => {
    expect(getTransitionKind(from, to)).toBeNull();
    expect(() => assertTransition(from, to)).toThrow(/Illegal project status transition/);
  });

  it('treats PUBLISHED as terminal', () => {
    for (const to of PROJECT_STATUSES) expect(canTransition('PUBLISHED', to)).toBe(false);
  });

  it('only lets a FAILED project recover to where it failed, or rewind before that', () => {
    const ctx = { failedFrom: 'VOICE_GENERATING' as const };
    expect(getTransitionKind('FAILED', 'VOICE_GENERATING', ctx)).toBe('RECOVER');
    expect(getTransitionKind('FAILED', 'SCRIPT_DRAFT', ctx)).toBe('REWIND');
    expect(getTransitionKind('FAILED', 'VISUAL_PLANNING', ctx)).toBeNull(); // would skip ahead
    expect(getTransitionKind('FAILED', 'APPROVED', ctx)).toBeNull();
    expect(getTransitionKind('FAILED', 'VOICE_GENERATING')).toBeNull(); // unknown origin → refuse
  });

  it('allows every status with jobs to fail, and no status without jobs', () => {
    for (const s of PROJECT_STATUSES) {
      if (s === 'FAILED') continue;
      expect(canTransition(s, 'FAILED'), s).toBe(STATUS_DEFINITIONS[s].jobs.length > 0);
    }
  });

  it('only rewinds backwards', () => {
    for (const from of HAPPY_PATH) {
      for (const to of HAPPY_PATH) {
        if (getTransitionKind(from, to) === 'REWIND') {
          expect(statusIndex(to)).toBeLessThan(statusIndex(from));
        }
      }
    }
  });

  it('keeps the phase run across FAIL/RECOVER so succeeded work is not discarded', () => {
    expect(startsNewPhaseRun('FAIL')).toBe(false);
    expect(startsNewPhaseRun('RECOVER')).toBe(false);
    expect(startsNewPhaseRun('REWIND')).toBe(true);
    expect(startsNewPhaseRun('REJECT')).toBe(true);
  });
});

describe('resolveEnqueue', () => {
  it('runs a job in its own phase', () => {
    expect(resolveEnqueue('RESEARCHING', 'RESEARCH')).toEqual({ ok: true, enterStatus: null });
    expect(resolveEnqueue('VISUAL_GENERATING', 'INFOGRAPHIC')).toEqual({ ok: true, enterStatus: null });
  });

  it('starts the next phase from a milestone', () => {
    expect(resolveEnqueue('IDEA', 'RESEARCH')).toEqual({ ok: true, enterStatus: 'RESEARCHING' });
    expect(resolveEnqueue('RESEARCH_COMPLETE', 'STORY_MINING')).toEqual({ ok: true, enterStatus: 'STORY_MINING' });
    expect(resolveEnqueue('STORY_SELECTION', 'STORY_ARCHITECTURE')).toEqual({ ok: true, enterStatus: 'STORY_ARCHITECTING' });
    expect(resolveEnqueue('SCRIPT_APPROVED', 'VOICE')).toEqual({ ok: true, enterStatus: 'VOICE_GENERATING' });
  });

  it('refuses jobs outside the current phase', () => {
    expect(resolveEnqueue('IDEA', 'SCRIPT').ok).toBe(false);
    expect(resolveEnqueue('RESEARCH_REVIEW', 'STORY_MINING').ok).toBe(false); // research must be approved first
    expect(resolveEnqueue('RESEARCH_COMPLETE', 'STORY_ARCHITECTURE').ok).toBe(false); // mining comes first
    expect(resolveEnqueue('STORY_REVIEW', 'SCRIPT').ok).toBe(false);
    expect(resolveEnqueue('SCRIPT_REVIEW', 'VOICE').ok).toBe(false);
    expect(resolveEnqueue('STORYBOARD_REVIEW', 'VISUAL_GENERATION').ok).toBe(false);
    expect(resolveEnqueue('FAILED', 'RESEARCH').ok).toBe(false);
  });

  it('starts visual generation only from the approved-storyboard milestone (the API refuses it while the storyboard stage is real)', () => {
    expect(resolveEnqueue('STORYBOARD_APPROVED', 'VISUAL_GENERATION')).toEqual({ ok: true, enterStatus: 'VISUAL_GENERATING' });
    expect(resolveEnqueue('STORYBOARD_APPROVED', 'INFOGRAPHIC')).toEqual({ ok: true, enterStatus: 'VISUAL_GENERATING' });
    expect(resolveEnqueue('STORYBOARD_APPROVED', 'VISUAL_PLAN').ok).toBe(false);
    for (const s of ['VOICE_COMPLETE', 'VISUAL_PLANNING', 'STORYBOARD_REVIEW'] as const) {
      expect(resolveEnqueue(s, 'VISUAL_GENERATION').ok, s).toBe(false);
      expect(resolveEnqueue(s, 'INFOGRAPHIC').ok, s).toBe(false);
    }
  });
});

describe('resolveApproval', () => {
  it('approves and rejects at the matching gate', () => {
    expect(resolveApproval('SCRIPT_REVIEW', 'SCRIPT', 'APPROVED', { phaseJobsComplete: true })).toEqual({
      ok: true,
      nextStatus: 'SCRIPT_APPROVED',
    });
    expect(resolveApproval('SCRIPT_REVIEW', 'SCRIPT', 'REJECTED', { phaseJobsComplete: true })).toEqual({
      ok: true,
      nextStatus: 'SCRIPT_DRAFT',
    });
  });

  it('records a FLAG without moving the project', () => {
    expect(resolveApproval('RESEARCH_REVIEW', 'RESEARCH', 'FLAGGED', { phaseJobsComplete: true })).toEqual({
      ok: true,
      nextStatus: null,
    });
  });

  it('refuses the wrong gate or a non-gate status', () => {
    expect(resolveApproval('SCRIPT_REVIEW', 'RESEARCH', 'APPROVED', { phaseJobsComplete: true }).ok).toBe(false);
    expect(resolveApproval('SCRIPT_DRAFT', 'SCRIPT', 'APPROVED', { phaseJobsComplete: true }).ok).toBe(false);
  });

  it('refuses final approval until the automated QA job has succeeded', () => {
    expect(resolveApproval('QA', 'FINAL_VIDEO', 'APPROVED', { phaseJobsComplete: false }).ok).toBe(false);
    expect(resolveApproval('QA', 'FINAL_VIDEO', 'APPROVED', { phaseJobsComplete: true })).toEqual({
      ok: true,
      nextStatus: 'APPROVED',
    });
    // Rejecting does not need QA to have run.
    expect(resolveApproval('QA', 'FINAL_VIDEO', 'REJECTED', { phaseJobsComplete: false }).ok).toBe(true);
  });
});

/**
 * The whole pipeline as data, for a project of `projectKind` (absent: as every caller passed it before projects had a
 * kind): the transition kind of every status pair (FAILED once for each status it can have failed from),
 * resolveEnqueue for every status and job type, and the actions offered in every status. The film table was
 * snapshotted before anthology episodes taught the pipeline a project kind: the file stays byte for byte as it is,
 * which is the proof that films are untouched.
 */
function pipelineTable(projectKind?: ProjectKind): string {
  const ctx = projectKind ? { projectKind } : {};
  const lines = ['# getTransitionKind(from, to): every legal pair (a pair not listed is illegal)'];
  for (const from of PROJECT_STATUSES) {
    for (const to of PROJECT_STATUSES) {
      const kind = getTransitionKind(from, to, ctx);
      if (kind) lines.push(`${from} → ${to}: ${kind}`);
    }
  }
  lines.push('', '# getTransitionKind(FAILED, to, { failedFrom }): every legal pair (a pair not listed is illegal)');
  for (const failedFrom of PROJECT_STATUSES) {
    for (const to of PROJECT_STATUSES) {
      const kind = getTransitionKind('FAILED', to, { ...ctx, failedFrom });
      if (kind) lines.push(`FAILED (from ${failedFrom}) → ${to}: ${kind}`);
    }
  }
  lines.push('', '# resolveEnqueue(status, type): every status and job type');
  for (const status of PROJECT_STATUSES) {
    for (const type of JOB_TYPES) {
      const r = resolveEnqueue(status, type, ctx);
      lines.push(`${status} + ${type}: ${r.ok ? `ok${r.enterStatus ? ` → ${r.enterStatus}` : ''}` : `refused: ${r.reason}`}`);
    }
  }
  lines.push('', '# getAvailableActions(status), and FAILED with each status it can have failed from');
  for (const status of PROJECT_STATUSES) lines.push(`${status}: ${JSON.stringify(getAvailableActions(status, ctx))}`);
  for (const failedFrom of PROJECT_STATUSES) lines.push(`FAILED (from ${failedFrom}): ${JSON.stringify(getAvailableActions('FAILED', { ...ctx, failedFrom }))}`);
  return `${lines.join('\n')}\n`;
}

/**
 * A row of the film table as an episode's frame project has it ([] where it has none), rule by rule: the frame keeps
 * to its own statuses (FRAME_STATUSES) and jobs (FRAME_JOBS), and its IDEA starts its script. Every row these rules
 * do not name is the film's row as it is.
 */
function asFrameRow(row: string): string[] {
  const inFrame = (status: string) => (FRAME_STATUSES as readonly string[]).includes(status);
  const runsOnFrame = (type: string) => (FRAME_JOBS as readonly string[]).includes(type);
  // 1. Its IDEA starts its script, not research.
  if (row === 'IDEA → RESEARCHING: START') return ['IDEA → SCRIPT_DRAFT: START'];
  // 2. It never moves into a status outside its own: no start, rewind or recovery there.
  const move = /^(?:\w+|FAILED \(from \w+\)) → (\w+): \w+$/.exec(row);
  if (move) return inFrame(move[1]!) ? [row] : [];
  const enqueue = /^(\w+) \+ (\w+): /.exec(row);
  if (enqueue) {
    const [, status, type] = enqueue;
    // 3. It refuses every job but its script, its narration and the episode's own, in every status.
    if (!runsOnFrame(type!)) return [`${status} + ${type}: refused: ${type} does not run on an episode's frame project: it runs only its script (SCRIPT), its narration (VOICE) and the episode's own jobs`];
    // 4. Its IDEA starts its script, and nothing else of its own.
    if (status === 'IDEA' && type === 'SCRIPT') return ['IDEA + SCRIPT: ok → SCRIPT_DRAFT'];
    if (status === 'IDEA' && type === 'VOICE') return ["IDEA + VOICE: refused: An episode's frame project starts with its script (SCRIPT_DRAFT): VOICE jobs run in VOICE_GENERATING; the project is in IDEA"];
    return [row];
  }
  const offered = /^(\w+(?: \(from \w+\))?): (\{.*\})$/.exec(row);
  if (offered) {
    const [, status, json] = offered;
    const film = JSON.parse(json!) as AvailableActions;
    // 5. It is offered only its own jobs, phases and rewinds; at IDEA, its script.
    const atIdea = status === 'IDEA';
    const frame: AvailableActions = {
      runnableJobs: atIdea ? ['SCRIPT'] : film.runnableJobs.filter(runsOnFrame),
      sideJobs: film.sideJobs.filter(runsOnFrame),
      startsPhase: atIdea ? 'SCRIPT_DRAFT' : film.startsPhase && inFrame(film.startsPhase) ? film.startsPhase : null,
      gate: film.gate,
      rewindTargets: film.rewindTargets.filter(inFrame),
    };
    return [`${status}: ${JSON.stringify(frame)}`];
  }
  return [row]; // the section headings and the blank lines between them
}

describe('the film pipeline', () => {
  it('is byte for byte the table it was before projects had a kind', async () => {
    await expect(pipelineTable()).toMatchFileSnapshot('./__snapshots__/pipeline.film-table.txt');
  });

  it("is the table of a project whose kind is FILM, and of an episode's story", () => {
    const film = pipelineTable();
    expect(pipelineTable('FILM')).toBe(film);
    expect(pipelineTable('EPISODE_STORY')).toBe(film);
  });
});

describe("an anthology episode's frame project", () => {
  const frame = { projectKind: 'EPISODE_FRAME' } as const;

  it('starts its script from IDEA (FRAME_START): IDEA → SCRIPT_DRAFT is START only for EPISODE_FRAME', () => {
    expect(FRAME_NEXT).toEqual({ IDEA: 'SCRIPT_DRAFT' });
    expect(getTransitionKind('IDEA', 'SCRIPT_DRAFT', frame)).toBe('START');
    expect(resolveEnqueue('IDEA', 'SCRIPT', frame)).toEqual({ ok: true, enterStatus: 'SCRIPT_DRAFT' });
    expect(getAvailableActions('IDEA', frame)).toEqual({ runnableJobs: ['SCRIPT'], sideJobs: [], startsPhase: 'SCRIPT_DRAFT', gate: null, rewindTargets: [] });
    for (const ctx of [undefined, {}, { projectKind: 'FILM' }, { projectKind: 'EPISODE_STORY' }] as const) {
      expect(getTransitionKind('IDEA', 'SCRIPT_DRAFT', ctx)).toBeNull();
      expect(resolveEnqueue('IDEA', 'SCRIPT', ctx)).toEqual({ ok: false, reason: 'SCRIPT jobs run in SCRIPT_DRAFT; the project is in IDEA' });
    }
  });

  it('moves only through its script and narration, and runs only its script, its narration and the episode jobs', () => {
    expect(FRAME_STATUSES).toEqual(['IDEA', 'SCRIPT_DRAFT', 'SCRIPT_REVIEW', 'SCRIPT_APPROVED', 'VOICE_GENERATING', 'VOICE_REVIEW', 'VOICE_COMPLETE', 'FAILED']);
    expect(FRAME_JOBS).toEqual(['SCRIPT', 'VOICE', ...EPISODE_JOB_TYPES]);
    // Its happy path ends at VOICE_COMPLETE (its pictures are the episode's own jobs); a film's goes on.
    const walked: ProjectStatus[] = ['IDEA'];
    let current: ProjectStatus | null = 'IDEA';
    while ((current = forwardStatus(current, frame)) !== null) walked.push(current);
    expect(walked).toEqual(FRAME_STATUSES.filter((s) => s !== 'FAILED'));
    for (const ctx of [undefined, {}, { projectKind: 'FILM' }, { projectKind: 'EPISODE_STORY' }] as const) {
      expect(forwardStatus('IDEA', ctx)).toBe('RESEARCHING');
      expect(forwardStatus('VOICE_COMPLETE', ctx)).toBe('VISUAL_PLANNING');
    }
  });

  it('never researches: its IDEA starts nothing else', () => {
    expect(getTransitionKind('IDEA', 'RESEARCHING', frame)).toBeNull();
    expect(resolveEnqueue('IDEA', 'RESEARCH', frame)).toEqual({ ok: false, reason: "RESEARCH does not run on an episode's frame project: it runs only its script (SCRIPT), its narration (VOICE) and the episode's own jobs" });
    expect(resolveEnqueue('IDEA', 'VOICE', frame)).toEqual({ ok: false, reason: "An episode's frame project starts with its script (SCRIPT_DRAFT): VOICE jobs run in VOICE_GENERATING; the project is in IDEA" });
  });

  it('stops at VOICE_COMPLETE: no visual plan, storyboard preview or animation, and no way back into research or story', () => {
    // Its narration complete, it starts nothing and is offered only rewinds within its script and narration.
    expect(getTransitionKind('VOICE_COMPLETE', 'VISUAL_PLANNING', frame)).toBeNull();
    expect(getAvailableActions('VOICE_COMPLETE', frame)).toEqual({ runnableJobs: [], sideJobs: [], startsPhase: null, gate: null, rewindTargets: ['IDEA', 'SCRIPT_DRAFT', 'SCRIPT_REVIEW', 'SCRIPT_APPROVED', 'VOICE_GENERATING', 'VOICE_REVIEW'] });
    expect(getAvailableActions('VOICE_REVIEW', frame)).toMatchObject({ runnableJobs: [], sideJobs: [], gate: { gate: 'VOICE' } });
    // Each of these runs on a film; none runs on a frame, whatever its status.
    const filmOnly = [['VOICE_COMPLETE', 'VISUAL_PLAN'], ['VOICE_REVIEW', 'STORYBOARD_PREVIEW'], ['VOICE_COMPLETE', 'STORYBOARD_PREVIEW'], ['VOICE_COMPLETE', 'ANIMATION_RENDER'], ['RESEARCHING', 'RESEARCH'], ['STORY_MINING', 'STORY_MINING']] as const;
    for (const [status, type] of filmOnly) {
      expect(resolveEnqueue(status, type).ok, `${status} + ${type} on a film`).toBe(true);
      expect(resolveEnqueue(status, type, frame), `${status} + ${type}`).toEqual({ ok: false, reason: frameJobRefusal(type, frame) });
    }
    expect(frameJobRefusal('VISUAL_PLAN', frame)).toBe("VISUAL_PLAN does not run on an episode's frame project: it runs only its script (SCRIPT), its narration (VOICE) and the episode's own jobs");
    for (const ctx of [undefined, { projectKind: 'FILM' }, { projectKind: 'EPISODE_STORY' }] as const) {
      for (const type of JOB_TYPES) expect(frameJobRefusal(type, ctx)).toBeNull();
    }
    // Neither a rewind nor a recovery takes it into research or story, or past its narration.
    for (const to of PROJECT_STATUSES.filter((s) => !FRAME_STATUSES.includes(s))) {
      expect(getTransitionKind('VOICE_COMPLETE', to, frame), `VOICE_COMPLETE → ${to}`).toBeNull();
      expect(getTransitionKind('FAILED', to, { ...frame, failedFrom: 'VOICE_GENERATING' }), `FAILED → ${to}`).toBeNull();
    }
    expect(getTransitionKind('VOICE_COMPLETE', 'RESEARCHING')).toBe('REWIND');
    expect(getTransitionKind('VOICE_COMPLETE', 'STORY_APPROVED')).toBe('REWIND');
    expect(getTransitionKind('FAILED', 'SCRIPT_APPROVED', { ...frame, failedFrom: 'VOICE_GENERATING' })).toBe('REWIND');
  });

  it('narrates its script through the existing gates, and rewinds from VOICE_COMPLETE for a word fix', () => {
    const path: [ProjectStatus, ProjectStatus, string][] = [
      ['IDEA', 'SCRIPT_DRAFT', 'START'],
      ['SCRIPT_DRAFT', 'SCRIPT_REVIEW', 'COMPLETE'],
      ['SCRIPT_REVIEW', 'SCRIPT_APPROVED', 'APPROVE'],
      ['SCRIPT_REVIEW', 'SCRIPT_DRAFT', 'REJECT'],
      ['SCRIPT_APPROVED', 'VOICE_GENERATING', 'START'],
      ['VOICE_GENERATING', 'VOICE_REVIEW', 'COMPLETE'],
      ['VOICE_REVIEW', 'VOICE_COMPLETE', 'APPROVE'],
      ['VOICE_COMPLETE', 'SCRIPT_DRAFT', 'REWIND'],
      ['SCRIPT_DRAFT', 'FAILED', 'FAIL'],
    ];
    for (const [from, to, kind] of path) expect(getTransitionKind(from, to, frame), `${from} → ${to}`).toBe(kind);
    expect(getTransitionKind('FAILED', 'SCRIPT_DRAFT', { ...frame, failedFrom: 'SCRIPT_DRAFT' })).toBe('RECOVER');
    expect(resolveEnqueue('SCRIPT_APPROVED', 'VOICE', frame)).toEqual({ ok: true, enterStatus: 'VOICE_GENERATING' });
  });

  it("runs an episode's jobs in every status, never moving it (as on every project: the jobs route refuses them)", () => {
    for (const type of EPISODE_JOB_TYPES) {
      for (const s of PROJECT_STATUSES) expect(resolveEnqueue(s, type, frame), `${s} ${type}`).toEqual({ ok: true, enterStatus: null });
    }
  });

  it('differs from the film table exactly in the rows its own statuses, its own jobs and its IDEA change (asFrameRow)', () => {
    const film = pipelineTable().split('\n');
    const framed = pipelineTable('EPISODE_FRAME').split('\n');
    expect(framed).toEqual(film.flatMap(asFrameRow));
  });
});

describe('getAvailableActions', () => {
  it('offers the next phase from a milestone', () => {
    expect(getAvailableActions('IDEA')).toMatchObject({ runnableJobs: ['RESEARCH'], startsPhase: 'RESEARCHING', gate: null });
  });

  it('offers both parallel jobs while generating visuals', () => {
    expect(getAvailableActions('VISUAL_GENERATING').runnableJobs).toEqual(['VISUAL_GENERATION', 'INFOGRAPHIC']);
  });

  it('offers only the gate in a review status', () => {
    const a = getAvailableActions('STORYBOARD_REVIEW');
    expect(a.runnableJobs).toEqual([]);
    expect(a.gate?.gate).toBe('STORYBOARD');
    expect(a.rewindTargets).toContain('SCRIPT_DRAFT');
  });

  it('offers nothing to run for a FAILED project', () => {
    expect(getAvailableActions('FAILED', { failedFrom: 'EDITING' })).toMatchObject({ runnableJobs: [], startsPhase: null });
  });
});
