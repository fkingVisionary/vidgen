import {
  EPISODE_PROGRESS_WORDS,
  plainError,
  takesAllApproved,
  type ChosenRunInput,
  type EpisodeStoryLineView,
  type EpisodeSummaryView,
  type JobType,
  type NarrationRunView,
  type ProjectDetailView,
  type ProjectStatus,
} from '@docengine/core';
import { approvedVersion, renderJobs, renderRetry, renderState } from './animation-plan.ts';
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
 * keep their own next actions (null), as does a stage whose engine is a MOCK
 * placeholder here (it is run from the project page). A part of an episode
 * has its own steps (KI-975): a story is recorded whole, never auditioned,
 * and waits where its episode does; the presenter's lines end once they are
 * approved.
 */

export interface NextStep {
  /** What to do next, in one sentence. */
  text: string;
  /** The one button: its words and where it goes, with the part of the page to open at (#…). */
  action: { label: string; to: string };
  /** TODO: the person's turn; WAIT: a job is running; DONE: nothing left to do here. */
  tone: 'TODO' | 'WAIT' | 'DONE';
  /**
   * A line under the sentence, where the step has one: why the render step names no price (KI-911), or why a
   * recording stopped (KI-970).
   */
  note?: string;
}

/** Where a next step's button goes on a page: the run's takes, the VOICE gate, the plan form, the decision. */
// `progress` and `open` are on the Animation page: the line that says how far a render is, and the render that is open
// (its video, or why it failed). A button that only named the page did nothing when tapped on that page itself.
export const ANCHORS = { takes: 'takes', names: 'old-names', gate: 'narration-gate', plan: 'plan', decision: 'decision', render: 'render', progress: 'render-progress', open: 'open-render', judge: 'judge', jobs: 'jobs' } as const;

/** The checks of the script under review found what stops its approval (KI-974): its own page has the way on. */
export const scriptToFix = (
  p: Pick<ProjectDetailView, 'status'> & Partial<Pick<ProjectDetailView, 'script'>>,
): boolean => p.status === 'SCRIPT_REVIEW' && p.script?.status === 'IN_REVIEW' && !p.script.qualityPassed;

/** What the project page says to do about a step that failed, above its jobs: Retry it there, or on its own page. */
export const failedWay = (step: NextStep | null): string =>
  !step || step.action.to.endsWith(`#${ANCHORS.jobs}`)
    ? 'Retry the failed job below, or rewind.'
    : 'Start it again from its page (the next step above), or rewind.';

/**
 * The note on the tab of a paid step that its episode, or a question to the owner, holds back (KI-975; null: nothing
 * does, and the tab says that it is ready). Read where a story's recording or its storyboard would be next. An episode
 * on hold over the story waits for its owner, as the card says, and not the story for the episode.
 */
export function heldBackNote(step: NextStep | null): string | null {
  if (!step || step.tone === 'DONE') return null;
  const { to } = step.action;
  if (to.startsWith('/episodes/')) return step.tone === 'TODO' ? 'waits for you' : 'waits for its episode';
  if (to.endsWith('/voice?tab=pronunciation')) return 'names to check';
  return step.tone === 'TODO' && to.endsWith(`#${ANCHORS.judge}`) ? 'waits for you' : null;
}

/** The page a next step's button opens ("/projects/tulip-mania/storyboard"): its pill in the project's tabs is the one marked. */
export const stepPage = (s: NextStep) => s.action.to.split(/[?#]/)[0]!;

/** "Voice run 3 (C expressive)", "Voice run 5 (audition)". */
export const runName = (r: Pick<NarrationRunView, 'number' | 'variant' | 'kind'>) => `Voice run ${r.number} (${r.variant ?? (r.kind === 'FULL' ? 'the whole script' : r.kind.toLowerCase())})`;

const VOICE_STEPS: readonly ProjectStatus[] = ['SCRIPT_APPROVED', 'VOICE_GENERATING', 'VOICE_REVIEW'];
const BOARD_STEPS: readonly ProjectStatus[] = ['VOICE_COMPLETE', 'VISUAL_PLANNING', 'STORYBOARD_REVIEW', 'STORYBOARD_APPROVED'];

/** A story as its episode's page says it: how it stands there, in that page's words, and the page's address. */
export type StoryOnEpisode = Pick<EpisodeStoryLineView, 'state' | 'doing' | 'asks'> & { href: string };

/**
 * `episode`: the episode a part of it belongs to, where the project's view names it (null: none, or not known).
 * `line`: a story's own line on that episode (storyOnEpisode; null or absent: not known), which is read only where the
 * step depends on it (asksEpisode).
 */
type Project = Pick<ProjectDetailView, 'slug' | 'status' | 'failedFromStatus' | 'jobs' | 'storyboard' | 'narration'> &
  Partial<Pick<ProjectDetailView, 'autopilot' | 'kind' | 'script'>> & {
    episode?: { href: string } | null;
    line?: StoryOnEpisode | null;
  };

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
  const step = stageStep(p, realStages, render);
  // Nothing is left on the presenter's own page once his lines are approved, whatever the autopilot does next.
  if (p.kind === 'EPISODE_FRAME' && step?.tone === 'DONE' && p.autopilot?.state !== 'WAITING') return step;
  // Switched off, the autopilot asks for the next step of any project: a story that waits for its episode has none yet,
  // and one it is on hold over, or with names to check, has that to answer first. What the studio itself asks about it
  // (an escalation) is said by the autopilot, with its reason.
  const ofEpisode = step !== null && step.text === episodeFirst(p)?.text && p.line?.asks !== 'ESCALATION';
  if (ofEpisode && p.autopilot?.state === 'WAITING') {
    return step;
  }
  return withAutopilot(p, step);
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

/** The voice job that failed, whose Retry stands in the project's jobs (undefined: they show none to try again). */
const failedRecording = (p: Pick<Project, 'jobs'>) => p.jobs.find((j) => j.type === 'VOICE' && j.status === 'FAILED');

/** The steps a project's page can name, each with its button: a film's and a story's are made of the same ones. */
function stepsOf(p: Project, realStages: readonly string[], render: RenderHint | null) {
  const base = `/projects/${p.slug}`;
  const running = (types: readonly JobType[]) => p.jobs.some((j) => types.includes(j.type) && (j.status === 'QUEUED' || j.status === 'RUNNING'));
  const todo = (text: string, label: string, to: string): NextStep => ({ text, action: { label, to }, tone: 'TODO' });
  const voice = {
    audition: () => todo('Choose a narrator: audition voices on the Voice page.', 'Audition voices', `${base}/voice?tab=generate`),
    whole: (before = '') => todo(`${before}Narrate the whole script: an audition is not the film's final narration.`, 'Narrate the whole script', `${base}/voice?tab=generate&scope=full`),
    takes: (r: NarrationRunView, then = '') => todo(`Approve the takes of ${runName(r)}: ${r.takes.approved} of ${r.takes.total} approved${then ? `; then ${then}` : ''}.`, `Approve run ${r.number}'s takes`, `${base}/voice?run=${r.number}#${ANCHORS.takes}`),
    /**
     * KI-973: every take is approved and a name was corrected since. The button "Approve the narration" refuses while
     * a part says it the old way, so the step is to record that part again (null: no part does).
     */
    names: (full: NarrationRunView): NextStep | null => {
      if (!full.oldNames) return null;
      const one = full.oldNames === 1;
      const [parts, it] = one ? ['part still says', 'it'] : ['parts still say', 'them'];
      const text = `${full.oldNames} ${parts} a name the old way: record ${it} again, then approve the narration.`;
      const label = `Record ${one ? 'that part' : 'those parts'} again`;
      return todo(text, label, `${base}/voice?run=${full.number}#${ANCHORS.names}`);
    },
    /**
     * KI-970: a recording that stopped goes on from the Retry of its job, on the project's own page, which makes only
     * the missing parts. The Voice page has none: its button buys every part again.
     */
    retry: (text: string): NextStep => {
      // Why, in the job's own plain words, without what the service answered.
      const [why] = (plainError(failedRecording(p)?.error, 400) ?? '').split(' It said: ');
      const step = todo(text, 'Open its jobs', `${base}#${ANCHORS.jobs}`);
      return why ? { ...step, note: why } : step;
    },
  };
  const board = {
    planning: (): NextStep => ({ text: 'The storyboard is being planned: the Storyboard page updates when it is saved.', action: { label: 'Watch it on the Storyboard page', to: `${base}/storyboard` }, tone: 'WAIT' }),
    plan: (text: string, run?: number) => todo(text, 'Plan the storyboard', `${base}/storyboard${run ? `?run=${run}` : ''}#${ANCHORS.plan}`),
    review: (v: number) => todo(`Review storyboard v${v} and approve it.`, `Review storyboard v${v}`, `${base}/storyboard?v=${v}#${ANCHORS.decision}`),
  };
  // The page opens the failed render: the button lands on why it failed and on its Retry, which goes on from what is
  // paid for (KI-984), not on the form for a new paid render. One that could not start has no Retry (renderRetry).
  const renderFailed = () => {
    const then = renderRetry(renderJobs(p)[0]?.error)
      ? 'The Animation page says why. Retry there goes on from what is paid for.'
      : 'See why on the Animation page, and render it again there.';
    const text = `Rendering the animated video failed. ${then}`;
    return todo(text, 'Open the Animation page', `${base}/animation#${ANCHORS.open}`);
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
    switch (renderState(ownRenders(p))) {
      case 'RUNNING':
        return { text: 'The animated video is being rendered: the Animation page shows its progress.', action: { label: 'Watch it on the Animation page', to: `${page}#${ANCHORS.progress}` }, tone: 'WAIT' };
      case 'FAILED':
        return renderFailed();
      case 'DONE':
        return null;
      default: {
        const about = render?.estimateUsd != null ? ` (about ${dollars(render.estimateUsd)})` : '';
        const step = todo(`Storyboard v${v} is approved: render the animated version${about}. You confirm the cost on the Animation page first.`, `Render the animated version${about}`, `${page}#${ANCHORS.render}`);
        return render?.note ? { ...step, note: render.note } : step;
      }
    }
  };
  return { base, running, todo, voice, board, animate, renderFailed };
}

function stageStep(p: Project, realStages: readonly string[], render: RenderHint | null): NextStep | null {
  if (p.kind === 'EPISODE_STORY') return storyStep(p, realStages, render);
  if (p.kind === 'EPISODE_FRAME') return frameStep(p, realStages);
  const { base, running, todo, voice, board, animate } = stepsOf(p, realStages, render);

  if (p.status === 'FAILED') {
    if (p.failedFromStatus === 'VOICE_GENERATING' && realStages.includes('VOICE')) {
      return voice.retry(
        'Making the narration stopped. Retry on its failed job makes only the parts that are missing; ' +
          'a new narration pays for all of them again.',
      );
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
      return (
        voice.names(full) ??
        todo(
          'Every take of the whole narration is approved: approve the narration on the Voice page.',
          'Approve the narration',
          `${base}/voice?run=${full.number}#${ANCHORS.gate}`,
        )
      );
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
        const seen = rendered(p, realStages);
        if (seen) return seen;
        return { text: 'The storyboard is approved. The animated video is made from it, on the Animation page.', action: { label: 'Open the storyboard', to: `${base}/storyboard` }, tone: 'DONE' };
      }
    }
  }
  return null;
}

/** The project's animated video is made: watch it. */
const watchIt = (p: Pick<Project, 'slug'>): NextStep => ({
  text: 'The animated video is rendered: watch it and leave review notes on the Animation page.',
  action: { label: 'Watch the animated video', to: `/projects/${p.slug}/animation#${ANCHORS.open}` },
  tone: 'DONE',
});

/** A finished render: watch it (null: none has finished, or the render is a MOCK stage). */
const rendered = (p: Project, realStages: readonly string[]): NextStep | null =>
  realStages.includes('ANIMATION_RENDER') && renderState(ownRenders(p)) === 'DONE' ? watchIt(p) : null;

// ── The parts of an episode (KI-975) ─────────────────────────────────────────

/** A recording sent back with only some parts wrong: those can be recorded again in their run, for less. */
const partsWords = (run: number) =>
  `Only some parts wrong? Record those again in voice run ${run}: it costs less than all of it.`;

/**
 * The cheaper way on beside a whole new recording, with where it is: the Retry of the recording that failed, or the run
 * that was sent back (null: neither, there is only the whole of it to record). `first`: it is what to try first, as the
 * failure itself says to press Retry; a send-back may be about all of it.
 */
export function recordAside(
  p: Pick<Project, 'slug' | 'status' | 'failedFromStatus' | 'narration' | 'jobs'>,
): (Pick<NextStep, 'text' | 'action'> & { first: boolean }) | null {
  const base = `/projects/${p.slug}`;
  if (p.status === 'FAILED') {
    if (p.failedFromStatus !== 'VOICE_GENERATING' || !failedRecording(p)) return null;
    const text = 'Recording it failed. What was made before is kept: Retry records only what is missing.';
    return { text, action: { label: 'Open its jobs to retry', to: `${base}#${ANCHORS.jobs}` }, first: true };
  }
  const run = p.status === 'VOICE_GENERATING' ? p.narration.full?.number : undefined;
  if (run === undefined) return null;
  const takes = `${base}/voice?run=${run}#${ANCHORS.takes}`;
  return { text: partsWords(run), action: { label: `Open voice run ${run}`, to: takes }, first: false };
}

/** The one link to a whole recording: the Voice page opened to record all of it, with its price on top. */
const recordAll = (p: Project, label: string, text: string, note?: string): NextStep => ({
  text,
  action: { label, to: `/projects/${p.slug}/voice?tab=generate&scope=full` },
  tone: 'TODO',
  ...(note ? { note } : {}),
});

/**
 * The storyboard of the whole of a story: planned after its narration was approved, or (KI-992) approved from a preview
 * of its whole recording, as the pilot's first story was. The server says which previews are that (`wholeStory`), and
 * the episode takes the video made from one.
 */
const coversStory = (s: Pick<ProjectDetailView, 'storyboard'>['storyboard']): boolean =>
  !!s && (s.scope === 'FULL' || s.wholeStory === true);

/**
 * The renders that are of a story's approved storyboard: those asked for since it was approved. One from before was
 * made from another storyboard (a preview, or the version this one replaced), so it is neither the story's video nor
 * its failure, and its episode does not count it (KI-659). One that still runs always counts: no other can start beside
 * it. Of a film, and of a story with only a preview of a part approved: every render.
 */
export function ownRenders(p: Pick<Project, 'kind' | 'storyboard' | 'jobs'>): Pick<ProjectDetailView, 'jobs'> {
  const s = p.storyboard;
  if (p.kind !== 'EPISODE_STORY' || !coversStory(s) || s?.status !== 'APPROVED' || !s.decidedAt) return p;
  const approvedAt = Date.parse(s.decidedAt);
  const runs = (status: string) => status === 'QUEUED' || status === 'RUNNING';
  return { jobs: p.jobs.filter((j) => runs(j.status) || Date.parse(j.createdAt) >= approvedAt) };
}

/** The newest render of the approved storyboard failed, after another of it had finished. */
const failedAfterDone = (p: Pick<Project, 'kind' | 'storyboard' | 'jobs'>): boolean => {
  const own = ownRenders(p);
  return renderState(own) === 'DONE' && renderJobs(own)[0]?.status === 'FAILED';
};

/**
 * Whether a story's step depends on what its episode's page says of it, so that the episodes are read (a free read):
 *   - before its narration and before its storyboard: both are paid for, and the episode may have to settle its running
 *     order or its running time first;
 *   - its narration approved and a preview storyboard rendered (VOICE_COMPLETE as well): an episode takes a video only
 *     from the storyboard of the whole story (KI-927), so the render of a preview of a part is the story's only where
 *     the episode has it all the same;
 *   - its newest render failed after one had finished: whether the finished one still stands.
 */
export const asksEpisode = (p: Pick<Project, 'kind' | 'status' | 'storyboard' | 'jobs'>): boolean =>
  p.kind === 'EPISODE_STORY' &&
  (p.status === 'SCRIPT_APPROVED' ||
    p.status === 'VOICE_COMPLETE' ||
    (p.status === 'STORYBOARD_APPROVED' && failedAfterDone(p)));

/** The story's line on its episode, found by its project, as the episode's page says it (null: none names it). */
export function storyOnEpisode(
  projectId: string,
  episodes: readonly {
    href: string;
    journey: { lanes: readonly Pick<EpisodeSummaryView['journey']['lanes'][number], 'n' | 'projectId'>[] };
    progress: { stories: readonly Pick<EpisodeStoryLineView, 'n' | 'state' | 'doing' | 'asks'>[] };
  }[],
): StoryOnEpisode | null {
  for (const e of episodes) {
    const lane = e.journey.lanes.find((l) => l.projectId === projectId);
    const line = lane && e.progress.stories.find((x) => x.n === lane.n);
    if (line) return { state: line.state, doing: line.doing, ...(line.asks ? { asks: line.asks } : {}), href: e.href };
  }
  return null;
}

/** The waits in which the episode may still cut the story's script: before its order, before its time is measured. */
const MAY_BE_CUT: readonly string[] = [EPISODE_PROGRESS_WORDS.wait.ORDER, EPISODE_PROGRESS_WORDS.wait.RUNTIME];

/**
 * What comes first on a story's episode, in place of a step that costs money (null: nothing there, or not known). A
 * script cut to fit after its narration was recorded is recorded, and paid for, again; and a story storyboarded before
 * the running time is checked can no longer be cut. What the owner is asked about the story is answered before its next
 * step is paid for too: the hold on its episode, its names on the Voice page, and what the studio itself asks in the
 * Judge panel. The tabs stay open to an owner who goes ahead all the same.
 */
export function episodeFirst(p: Pick<Project, 'slug' | 'line'>): NextStep | null {
  const { line } = p;
  if (!line || (line.state !== 'WAIT' && !line.asks)) return null;
  const { doing, href } = line;
  const text = doing.replace(/\.?$/, '.');
  if (line.asks === 'NAMES') {
    const names = { label: 'Check the names', to: `/projects/${p.slug}/voice?tab=pronunciation` };
    return { text, action: names, tone: 'TODO' };
  }
  if (line.asks === 'ESCALATION') {
    const panel = { label: 'Open the Judge panel', to: `/projects/${p.slug}#${ANCHORS.judge}` };
    return { text, action: panel, tone: 'TODO' };
  }
  const action = { label: 'Open the episode', to: href };
  if (line.asks) return { text, action, tone: 'TODO' };
  const note = 'Until then its episode may still shorten this story.';
  return { text, action, tone: 'WAIT', ...(MAY_BE_CUT.includes(doing) ? { note } : {}) };
}

/**
 * A story of an episode. Its narrator is the channel's, so it is never auditioned: the step is always to record all of
 * it, and only a whole recording of the approved script counts as recorded (an audition, a part, or a recording of an
 * older script does not). Its storyboard and its video are made from that recording, never from a preview of a part.
 * Where its episode's page says that it waits, or asks the owner something about it, so does its step: neither the
 * recording nor the storyboard is asked for.
 */
function storyStep(p: Project, realStages: readonly string[], render: RenderHint | null): NextStep | null {
  const { base, running, todo, voice, board, animate, renderFailed } = stepsOf(p, realStages, render);
  const first = episodeFirst(p);
  const real = (stage: JobType) => realStages.includes(stage);
  const record = (text: string, note?: string) => recordAll(p, 'Record the whole story', text, note);

  if (p.status === 'FAILED') {
    if (p.failedFromStatus === 'VOICE_GENERATING' && real('VOICE')) {
      // As a film's (KI-970). With no failed job to try again, all of it is recorded again.
      if (!failedRecording(p)) return record('Recording the story failed: record all of it again.');
      return voice.retry(
        'Recording the story stopped. Retry on its failed job makes only the parts that are missing; ' +
          'a new recording pays for all of them again.',
      );
    }
    if (p.failedFromStatus === 'VISUAL_PLANNING' && real('VISUAL_PLAN')) {
      return board.plan('Planning the storyboard failed: plan it again.');
    }
    return null;
  }

  if (VOICE_STEPS.includes(p.status)) {
    if (!real('VOICE')) return null;
    if (running(['VOICE'])) {
      const text = 'The story is being recorded: the Voice page fills in as each part is done.';
      return { text, action: { label: 'Watch it on the Voice page', to: `${base}/voice` }, tone: 'WAIT' };
    }
    const { chosen, full } = p.narration;
    // Nothing runs though it is being recorded by its status: the narration was sent back, and waits for the owner.
    if (p.status === 'VOICE_GENERATING') {
      const note = full ? partsWords(full.number) : undefined;
      return record('The narration was sent back: record the story again.', note);
    }
    if (p.status === 'VOICE_REVIEW' && full) {
      if (full.takes.approved < full.takes.total) return voice.takes(full);
      return (
        voice.names(full) ??
        todo(
          'Every take of the story is approved: approve the narration on the Voice page.',
          'Approve the narration',
          `${base}/voice?run=${full.number}#${ANCHORS.gate}`,
        )
      );
    }
    if (p.status === 'SCRIPT_APPROVED' && first) return first;
    if (chosen?.stale) return record('The script has changed since it was recorded: record the whole story again.');
    if (chosen && !full) return record('Record the whole story: a recording of a part of it is not its narration.');
    return record('Record the whole story. You see the price before it starts.');
  }

  if (BOARD_STEPS.includes(p.status)) {
    if (!real('VISUAL_PLAN')) return null;
    if (running(['VISUAL_PLAN', 'STORYBOARD_PREVIEW'])) return board.planning();
    const s = p.storyboard;
    const approved = approvedVersion(p);
    /** Its own storyboard is approved: rendered, looked at where that failed, or watched. */
    const approvedBoard = (): NextStep => {
      // A newer render that failed is the owner's to look at, unless the episode goes on with the finished one.
      const stands = p.line && p.line.state !== 'FAILED';
      if (real('ANIMATION_RENDER') && failedAfterDone(p) && !stands) return renderFailed();
      const step = approved !== null ? (animate(approved) ?? rendered(p, realStages)) : null;
      if (step) return step;
      const text = 'The storyboard is approved. The story’s video is made from it, on the Animation page.';
      return { text, action: { label: 'Open the storyboard', to: `${base}/storyboard` }, tone: 'DONE' };
    };
    switch (p.status) {
      case 'VOICE_COMPLETE': {
        const plan = board.plan('The narration is approved: plan the storyboard of the whole story on it.');
        const state = renderState(ownRenders(p));
        const whole = s?.narration.runKind === 'FULL' && !(s.status === 'APPROVED' && s.stale);
        // KI-992: approved from a preview of its whole recording, a story keeps its narration's status, and its
        // storyboard and its video are its own all the same: they are never asked for again.
        if (s?.wholeStory && whole) {
          if (approved !== null) return approvedBoard();
          if (s.status === 'IN_REVIEW' || s.status === 'CHANGES_REQUESTED') return board.review(s.version);
        }
        if (approved === null || !whole || state === 'NONE') return first ?? plan;
        // Its own storyboard: watched, or rendered again. A render that runs is said as such, whatever it is made from.
        if (s.scope === 'FULL' || state === 'RUNNING') return animate(approved) ?? rendered(p, realStages) ?? plan;
        // Made beside the pipeline from a preview, and in its episode: it is made, and "plan its storyboard" would ask
        // for it all again (KI-656).
        if (p.line?.state === 'DONE') return real('ANIMATION_RENDER') ? watchIt(p) : plan;
        // Any other render of a preview is never the story's (KI-927): one that failed is not offered to be paid for
        // again, and one that finished is not called done.
        if (first) return first;
        if (state === 'FAILED' || !real('ANIMATION_RENDER')) return plan;
        if (p.line) {
          const note = 'The video there is was made from a preview storyboard: the episode does not use it.';
          return { ...plan, note };
        }
        return todo(
          'A video of this story was made from a preview storyboard. Its episode says whether it uses that video.',
          p.episode ? 'Open the episode' : 'Find the episode in Making',
          p.episode?.href ?? '/making',
        );
      }
      case 'VISUAL_PLANNING':
        return board.plan('The storyboard was sent back: plan it again.');
      case 'STORYBOARD_REVIEW':
        return s?.scope === 'FULL' ? board.review(s.version) : board.plan('Plan the storyboard of the whole story.');
      default:
        return s && !coversStory(s)
          ? board.plan('Plan the storyboard of the whole story: the approved one covers only a part of it.')
          : approvedBoard();
    }
  }
  return null;
}

/**
 * The presenter's lines of an episode: read, recorded, listened to, approved. His pictures are the episode's own jobs,
 * so no storyboard and no render is ever named here, and after the approval the button goes back to the episode (to
 * Making, where the project's view does not name the episode).
 */
function frameStep(p: Project, realStages: readonly string[]): NextStep | null {
  const { base, running, todo, voice } = stepsOf(p, realStages, null);
  const record = (text: string, note?: string) => recordAll(p, 'Record the presenter’s lines', text, note);
  if (p.status === 'SCRIPT_REVIEW') {
    if (!realStages.includes('SCRIPT')) return null;
    if (scriptToFix(p)) {
      return todo(
        'The checks of the presenter’s lines found something to fix. ' +
          'The script page says what, and how to have it fixed.',
        'See what to fix',
        `${base}/script`,
      );
    }
    return todo('Read the presenter’s lines, then approve them.', 'Read the presenter’s lines', `${base}/script`);
  }
  if (p.status === 'VOICE_COMPLETE') {
    const action = p.episode
      ? { label: 'Open the episode', to: p.episode.href }
      : { label: 'Find the episode in Making', to: '/making' };
    return { text: 'The presenter’s lines are done: the episode goes on by itself.', action, tone: 'DONE' };
  }
  if (!realStages.includes('VOICE')) return null;
  if (p.status === 'FAILED') {
    if (p.failedFromStatus !== 'VOICE_GENERATING') return null;
    // As a film's (KI-970). With no failed job to try again, all of them are recorded again.
    if (!failedRecording(p)) return record('Recording the presenter’s lines failed: record them all again.');
    return voice.retry(
      'Recording the presenter’s lines stopped. Retry on its failed job makes only the parts that are missing; ' +
        'a new recording pays for all of them again.',
    );
  }
  if (!VOICE_STEPS.includes(p.status)) return null;
  if (running(['VOICE'])) {
    const text = 'The presenter’s lines are being recorded: the Voice page fills in as each part is done.';
    return { text, action: { label: 'Watch it on the Voice page', to: `${base}/voice` }, tone: 'WAIT' };
  }
  const { chosen, full } = p.narration;
  if (p.status === 'VOICE_GENERATING') {
    const note = full ? partsWords(full.number) : undefined;
    return record('The recording was sent back: record the presenter’s lines again.', note);
  }
  if (p.status === 'VOICE_REVIEW' && full) {
    const { approved, total } = full.takes;
    if (approved < total) {
      return todo(
        `Listen to the presenter’s lines, then approve them: ${approved} of ${total} approved.`,
        'Listen to the lines',
        `${base}/voice?run=${full.number}#${ANCHORS.takes}`,
      );
    }
    return (
      voice.names(full) ??
      todo(
        'Every line is approved: approve the presenter’s narration on the Voice page.',
        'Approve the narration',
        `${base}/voice?run=${full.number}#${ANCHORS.gate}`,
      )
    );
  }
  if (chosen?.stale) return record('The lines have changed since they were recorded: record them all again.');
  return record('Record the presenter’s lines, all of them. You see the price before it starts.');
}

/** Where a storyboard preview is planned on any run; after them, only on the narration the VOICE gate approved. */
const PREVIEW_ON_ANY: readonly ProjectStatus[] = ['VOICE_REVIEW', 'VOICE_COMPLETE'];
const GATE_ONLY: readonly ProjectStatus[] = ['VISUAL_PLANNING', 'STORYBOARD_REVIEW', 'STORYBOARD_APPROVED'];

/**
 * "Storyboard this run →" on the Voice page: the Storyboard page with the
 * run chosen, or why not yet — its takes to approve first, another script,
 * no assembly, or a status where only the narration the VOICE gate
 * approved is storyboarded. Null: no storyboard from here (its engine is a
 * MOCK placeholder, or the project is past it; the presenter of an episode
 * has none). A story of an episode is storyboarded from its approved
 * narration only: before the approval it would be a preview (KI-975).
 * `step`: the next step the page shows on top; where the episode holds the
 * storyboard back, this button says the same.
 */
export function storyboardRun(
  p: Pick<ProjectDetailView, 'slug' | 'status'> & Partial<Pick<ProjectDetailView, 'kind'>>,
  r: Pick<ChosenRunInput, 'number' | 'stale' | 'chunkCount' | 'takes'> &
    Partial<Pick<NarrationRunView, 'kind'>> & { assembly: { status: string } | null },
  realStages: readonly string[],
  step: NextStep | null = null,
): { to: string; reason: null } | { to: null; reason: string } | null {
  if (!realStages.includes('VISUAL_PLAN') || p.kind === 'EPISODE_FRAME') return null;
  const no = (reason: string) => ({ to: null, reason });
  if (p.kind === 'EPISODE_STORY' && PREVIEW_ON_ANY.includes(p.status)) {
    if (r.kind !== 'FULL') return no('A story is storyboarded from a recording of the whole of it');
    if (p.status === 'VOICE_REVIEW') return no('Approve the narration first: the storyboard is planned on it');
    if (r.assembly && !r.stale && r.assembly.status !== 'APPROVED') {
      return no('The storyboard is planned on the story’s approved narration');
    }
  }
  if (p.status === 'SCRIPT_APPROVED' || p.status === 'VOICE_GENERATING') return no('A storyboard is planned once the voice job has finished');
  if (!PREVIEW_ON_ANY.includes(p.status) && !GATE_ONLY.includes(p.status)) return null;
  if (r.stale) return no('This run narrates an older version of the script');
  if (!r.assembly) return no('This run is not assembled yet');
  if (GATE_ONLY.includes(p.status) && r.assembly.status !== 'APPROVED') return no("The storyboard is now planned on the film's approved narration");
  if (!takesAllApproved(r)) return no("Approve this run's takes first");
  if (p.kind === 'EPISODE_STORY' && step && heldBackNote(step)) return no(step.text.replace(/\.$/, ''));
  return { to: `/projects/${p.slug}/storyboard?run=${r.number}#${ANCHORS.plan}`, reason: null };
}
