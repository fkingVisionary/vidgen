import {
  plainError,
  takesAllApproved,
  type ChosenRunInput,
  type JobType,
  type NarrationRunView,
  type ProjectDetailView,
  type ProjectStatus,
} from '@docengine/core';
import { renderState } from './animation-plan.ts';
import { withLocal } from './format.ts';
import { stageSaid } from './judge-plan.ts';

/**
 * A project's next step, for a producer who should not need instructions:
 * one plain sentence and one button that goes there, with the right voice
 * run chosen. Derived from where the project stands — its status, the
 * chosen voice run (core's chosenRun) and its takes, the whole narration,
 * the newest storyboard version and any job running — from an approved
 * script to an approved storyboard and its animated render (never started
 * from here: the button opens the Animation page, where the paid render is
 * confirmed), and a failed narration (tried again from the project's jobs)
 * or planning job (started again from its page). Earlier and later stages
 * keep their own next actions (null), as does a stage whose engine is a MOCK placeholder
 * here (it is run from the project page).
 */

export interface NextStep {
  /** What to do next, in one sentence. */
  text: string;
  /** The one button: its words and where it goes, with the part of the page to open at (#…). */
  action: { label: string; to: string };
  /** TODO: the person's turn; WAIT: a job is running; DONE: nothing left to do here. */
  tone: 'TODO' | 'WAIT' | 'DONE';
  /**
   * A line under the sentence, where the step has one: why the render step names no price (KI-911), or why the
   * narration stopped (KI-970).
   */
  note?: string;
}

/** Where a next step's button goes on a page: the run's takes, the VOICE gate, the plan form, the decision. */
// `progress` and `open` are on the Animation page: the line that says how far a render is, and the render that is open
// (its video, or why it failed). A button that only named the page did nothing when tapped on that page itself.
export const ANCHORS = { takes: 'takes', names: 'old-names', gate: 'narration-gate', plan: 'plan', decision: 'decision', render: 'render', progress: 'render-progress', open: 'open-render', judge: 'judge', jobs: 'jobs' } as const;

/** What the project page says to do about a step that failed, above its jobs: Retry it there, or on its own page. */
export const failedWay = (step: NextStep | null): string =>
  !step || step.action.to.endsWith(`#${ANCHORS.jobs}`)
    ? 'Retry the failed job below, or rewind.'
    : 'Start it again from its page (the next step above), or rewind.';

/** The page a next step's button opens ("/projects/tulip-mania/storyboard"): its pill in the project's tabs is the one marked. */
export const stepPage = (s: NextStep) => s.action.to.split(/[?#]/)[0]!;

/** "Voice run 3 (C expressive)", "Voice run 5 (audition)". */
export const runName = (r: Pick<NarrationRunView, 'number' | 'variant' | 'kind'>) => `Voice run ${r.number} (${r.variant ?? (r.kind === 'FULL' ? 'the whole script' : r.kind.toLowerCase())})`;

const VOICE_STEPS: readonly ProjectStatus[] = ['SCRIPT_APPROVED', 'VOICE_GENERATING', 'VOICE_REVIEW'];
const BOARD_STEPS: readonly ProjectStatus[] = ['VOICE_COMPLETE', 'VISUAL_PLANNING', 'STORYBOARD_REVIEW', 'STORYBOARD_APPROVED'];

type Project = Pick<ProjectDetailView, 'slug' | 'status' | 'failedFromStatus' | 'jobs' | 'storyboard' | 'narration'> & Partial<Pick<ProjectDetailView, 'autopilot'>>;

/** What the Animation page's estimate says a render would cost (null: not known yet), for the render step's words. */
export interface RenderHint {
  estimateUsd: number | null;
  /** KI-911: why there is no estimate, in a sentence, where the server gave a reason that is no fault (null: none). */
  note?: string | null;
}

const dollars = (n: number) => withLocal(`$${n.toFixed(2)}`, n);

/**
 * The next step, with the autopilot in front for a project whose channel is
 * at L1: "Autopilot is working on this (stage X)" while it is, else "Waiting
 * for you: <gate>" with its reason and the stage's own button (Gate 1: the
 * dossier; Gate 2: the finished video; otherwise the Judge panel).
 */
export function nextStep(p: Project, realStages: readonly string[], render: RenderHint | null = null): NextStep | null {
  return withAutopilot(p, stageStep(p, realStages, render));
}

export function withAutopilot(p: Pick<Project, 'slug' | 'autopilot'>, step: NextStep | null): NextStep | null {
  const a = p.autopilot;
  if (!a || a.state === 'OFF') return step;
  const base = `/projects/${p.slug}`;
  const panel = { label: 'Open the Judge panel', to: `${base}#${ANCHORS.judge}` };
  // KI-911: the stage is said without the server's label for the step ("Gate 1: …"); the button still goes by it.
  if (a.state === 'WORKING') return { text: `Autopilot is working on this (${stageSaid(a.stage) ?? 'the next stage'}).`, action: { label: 'Watch the Judge panel', to: panel.to }, tone: 'WAIT' };
  const action = a.stage?.startsWith('Gate 1') ? { label: 'Review the research dossier', to: `${base}/research` } : a.stage?.startsWith('Gate 2') ? { label: 'Watch the animated video', to: `${base}/animation#${ANCHORS.open}` } : (step?.action ?? panel);
  return { text: `Waiting for you: ${stageSaid(a.stage) ?? 'the next step'}.${a.reason ? ` ${a.reason}` : ''}`, action, tone: 'TODO' };
}

function stageStep(p: Project, realStages: readonly string[], render: RenderHint | null): NextStep | null {
  const base = `/projects/${p.slug}`;
  const running = (types: readonly JobType[]) => p.jobs.some((j) => types.includes(j.type) && (j.status === 'QUEUED' || j.status === 'RUNNING'));
  const todo = (text: string, label: string, to: string): NextStep => ({ text, action: { label, to }, tone: 'TODO' });
  const voice = {
    audition: () => todo('Choose a narrator: audition voices on the Voice page.', 'Audition voices', `${base}/voice?tab=generate`),
    whole: (before = '') => todo(`${before}Narrate the whole script: an audition is not the film's final narration.`, 'Narrate the whole script', `${base}/voice?tab=generate&scope=full`),
    takes: (r: NarrationRunView, then = '') => todo(`Approve the takes of ${runName(r)}: ${r.takes.approved} of ${r.takes.total} approved${then ? `; then ${then}` : ''}.`, `Approve run ${r.number}'s takes`, `${base}/voice?run=${r.number}#${ANCHORS.takes}`),
  };
  const board = {
    planning: (): NextStep => ({ text: 'The storyboard is being planned: the Storyboard page updates when it is saved.', action: { label: 'Watch it on the Storyboard page', to: `${base}/storyboard` }, tone: 'WAIT' }),
    plan: (text: string, run?: number) => todo(text, 'Plan the storyboard', `${base}/storyboard${run ? `?run=${run}` : ''}#${ANCHORS.plan}`),
    review: (v: number) => todo(`Review storyboard v${v} and approve it.`, `Review storyboard v${v}`, `${base}/storyboard?v=${v}#${ANCHORS.decision}`),
  };
  /**
   * An approved storyboard with no finished render: render the animated
   * version (the button only opens the Animation page, where the paid
   * render is confirmed); one running: wait; the last one failed: see why.
   * Null once a render has finished, or where the render is a MOCK stage.
   */
  const animate = (v: number): NextStep | null => {
    if (!realStages.includes('ANIMATION_RENDER')) return null;
    const page = `${base}/animation`;
    switch (renderState(p)) {
      case 'RUNNING':
        return { text: 'The animated video is being rendered: the Animation page shows its progress.', action: { label: 'Watch it on the Animation page', to: `${page}#${ANCHORS.progress}` }, tone: 'WAIT' };
      case 'FAILED':
        // The page opens the failed render: the button lands on why it failed, not on the form for a new paid render.
        return todo('Rendering the animated video failed: see why on the Animation page and render it again.', 'Open the Animation page', `${page}#${ANCHORS.open}`);
      case 'DONE':
        return null;
      default: {
        const about = render?.estimateUsd != null ? ` (about ${dollars(render.estimateUsd)})` : '';
        const step = todo(`Storyboard v${v} is approved: render the animated version${about}. You confirm the cost on the Animation page first.`, `Render the animated version${about}`, `${page}#${ANCHORS.render}`);
        return render?.note ? { ...step, note: render.note } : step;
      }
    }
  };

  if (p.status === 'FAILED') {
    if (p.failedFromStatus === 'VOICE_GENERATING' && realStages.includes('VOICE')) {
      // KI-970: from its Retry, which makes only the missing parts. The Voice page has none: its button, where this
      // step used to lead, buys every part of the narration again.
      const text =
        'Making the narration stopped. Retry on its failed job makes only the parts that are missing; ' +
        'a new narration pays for all of them again.';
      const failed = p.jobs.find((j) => j.type === 'VOICE' && j.status === 'FAILED');
      // Why, in the job's own plain words, without what the service answered.
      const [why] = (plainError(failed?.error, 400) ?? '').split(' It said: ');
      const step = todo(text, 'Open its jobs', `${base}#${ANCHORS.jobs}`);
      return why ? { ...step, note: why } : step;
    }
    // A failed plan is started again from its page.
    if (p.failedFromStatus === 'VISUAL_PLANNING' && realStages.includes('VISUAL_PLAN')) return board.plan('Planning the storyboard failed: plan it again.');
    return null;
  }

  if (VOICE_STEPS.includes(p.status)) {
    if (!realStages.includes('VOICE')) return null;
    if (p.status === 'VOICE_GENERATING' || running(['VOICE'])) return { text: 'The narration is being generated: the Voice page fills in as each chunk is done.', action: { label: 'Watch it on the Voice page', to: `${base}/voice` }, tone: 'WAIT' };
    const { chosen, full } = p.narration;
    if (!chosen) return voice.audition();
    if (chosen.stale) return todo(`${runName(chosen)} narrates an older version of the script: audition the approved script.`, 'Audition voices', `${base}/voice?tab=generate`);
    // Once the whole script is narrated, its takes and then the VOICE gate come first.
    if (p.status === 'VOICE_REVIEW' && full) {
      if (full.takes.approved < full.takes.total) return voice.takes(full);
      // KI-973: the button "Approve the narration" refuses while a part says a corrected name the old way.
      if (full.oldNames) {
        const one = full.oldNames === 1;
        const [parts, it] = one ? ['part still says', 'it'] : ['parts still say', 'them'];
        const text = `${full.oldNames} ${parts} a name the old way: record ${it} again, then approve the narration.`;
        return todo(text, `Record ${one ? 'that part' : 'those parts'} again`, `${base}/voice?run=${full.number}#${ANCHORS.names}`);
      }
      return todo('Every take of the whole narration is approved: approve the narration on the Voice page.', 'Approve the narration', `${base}/voice?run=${full.number}#${ANCHORS.gate}`);
    }
    const storyboardable = p.status === 'VOICE_REVIEW' && realStages.includes('VISUAL_PLAN');
    // The newest storyboard counts when it is planned on the chosen run (another run's is an earlier try).
    const s = p.storyboard && p.storyboard.narration.runId === chosen.id ? p.storyboard : null;
    if (storyboardable && running(['STORYBOARD_PREVIEW', 'VISUAL_PLAN'])) return board.planning();
    if (!s || !storyboardable) {
      if (chosen.takes.approved < chosen.takes.total) return voice.takes(chosen);
      return storyboardable ? board.plan(`Plan the storyboard for ${runName(chosen)}.`, chosen.number) : voice.whole();
    }
    if (s.stale) return todo(`Storyboard v${s.version} no longer matches its narration: open it to re-time or plan it again.`, `Open storyboard v${s.version}`, `${base}/storyboard?v=${s.version}`);
    switch (s.status) {
      case 'IN_REVIEW':
      case 'CHANGES_REQUESTED':
        return s.narration.approval === 'UNREVIEWED' ? voice.takes(chosen, `approve storyboard v${s.version}`) : board.review(s.version);
      case 'APPROVED':
        return animate(s.version) ?? voice.whole(`Storyboard v${s.version} is approved. `);
      default:
        // An approved version stays approved while newer ones are edited (§18): a rejected edit leaves it standing.
        if (s.approved && !s.approved.stale) return animate(s.approved.version) ?? voice.whole(`Storyboard v${s.version} was ${s.status === 'REJECTED' ? 'rejected' : 'not reviewed'}; v${s.approved.version} stays approved. `);
        return board.plan(`Storyboard v${s.version} was ${s.status === 'REJECTED' ? 'rejected' : 'not reviewed'}: plan the storyboard for ${runName(chosen)} again.`, chosen.number);
    }
  }

  if (BOARD_STEPS.includes(p.status)) {
    if (!realStages.includes('VISUAL_PLAN')) return null;
    if (running(['VISUAL_PLAN', 'STORYBOARD_PREVIEW'])) return board.planning();
    const s = p.storyboard;
    switch (p.status) {
      case 'VOICE_COMPLETE':
        return board.plan('The narration is approved: plan the storyboard of the whole film on it.');
      case 'VISUAL_PLANNING':
        return board.plan('The storyboard was sent back: plan it again.');
      case 'STORYBOARD_REVIEW':
        return s ? board.review(s.version) : board.plan('Plan the storyboard.');
      default: {
        const approved = s ? (s.status === 'APPROVED' ? s.version : s.approved && !s.approved.stale ? s.approved.version : null) : null;
        const step = approved !== null ? animate(approved) : null;
        if (step) return step;
        if (realStages.includes('ANIMATION_RENDER') && renderState(p) === 'DONE')
          return { text: 'The animated video is rendered: watch it and leave review notes on the Animation page.', action: { label: 'Watch the animated video', to: `${base}/animation#${ANCHORS.open}` }, tone: 'DONE' };
        return { text: 'The storyboard is approved. The animated video is made from it, on the Animation page.', action: { label: 'Open the storyboard', to: `${base}/storyboard` }, tone: 'DONE' };
      }
    }
  }
  return null;
}

/** Where a storyboard preview is planned on any run; after them, only on the narration the VOICE gate approved. */
const PREVIEW_ON_ANY: readonly ProjectStatus[] = ['VOICE_REVIEW', 'VOICE_COMPLETE'];
const GATE_ONLY: readonly ProjectStatus[] = ['VISUAL_PLANNING', 'STORYBOARD_REVIEW', 'STORYBOARD_APPROVED'];

/**
 * "Storyboard this run →" on the Voice page: the Storyboard page with the
 * run chosen, or why not yet — its takes to approve first, another script,
 * no assembly, or a status where only the narration the VOICE gate
 * approved is storyboarded. Null: no storyboard from here (its engine is a
 * MOCK placeholder, or the project is past it).
 */
export function storyboardRun(
  p: Pick<ProjectDetailView, 'slug' | 'status'>,
  r: Pick<ChosenRunInput, 'number' | 'stale' | 'chunkCount' | 'takes'> & { assembly: { status: string } | null },
  realStages: readonly string[],
): { to: string; reason: null } | { to: null; reason: string } | null {
  if (!realStages.includes('VISUAL_PLAN')) return null;
  const no = (reason: string) => ({ to: null, reason });
  if (p.status === 'SCRIPT_APPROVED' || p.status === 'VOICE_GENERATING') return no('A storyboard is planned once the voice job has finished');
  if (!PREVIEW_ON_ANY.includes(p.status) && !GATE_ONLY.includes(p.status)) return null;
  if (r.stale) return no('This run narrates an older version of the script');
  if (!r.assembly) return no('This run is not assembled yet');
  if (GATE_ONLY.includes(p.status) && r.assembly.status !== 'APPROVED') return no("The storyboard is now planned on the film's approved narration");
  if (!takesAllApproved(r)) return no("Approve this run's takes first");
  return { to: `/projects/${p.slug}/storyboard?run=${r.number}#${ANCHORS.plan}`, reason: null };
}
