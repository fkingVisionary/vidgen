/**
 * The steps an owner takes on a story's own pages, and on the presenter's (KI-985): one step at a time, the one the
 * project stands at, in the words of the button that takes it. What each page offers is read from the function or the
 * reading the page takes it from, so where a page would show a grey button, or none, there is none here either. Three
 * buttons a page shows by the project's status alone, and so does this: "Approve research", "Run Story Mining" and
 * "Approve Story Architecture".
 */
import {
  PRONUNCIATION_METHOD_LABELS,
  PRONUNCIATION_PROPOSAL_WORDS,
  PRONUNCIATION_STATUS_LABELS,
  stepAsk,
  stepPrice,
  type AnimationEstimateView,
  type EditorialAction,
  type EpisodeSummaryView,
  type HealthView,
  type InboxView,
  type JobView,
  type PricedStep,
  type ProjectDetailView,
  type ResearchView,
  type ScriptView,
  type StoryView,
  type StoryboardInputsView,
  type StoryboardView,
  type VoicePlanView,
  type VoiceView,
} from '../../packages/core/src/index.ts';
import {
  approvedVersion,
  confirmText,
  estimateText,
  renderJobs,
  renderLabel,
  renderRequest,
  renderRetry,
  renderState,
} from '../../apps/web/src/animation-plan.ts';
import { retryAsk } from '../../apps/web/src/ask-plan.ts';
import { asksEpisode, nextStep, ownRenders, storyOnEpisode, type NextStep } from '../../apps/web/src/next-step.ts';
import { decidedVersion } from '../../apps/web/src/research-plan.ts';
import { recordedAgain, scriptFix, scriptFixWords } from '../../apps/web/src/script-fix.ts';
import { STORY_FIX_WORDS, storyFix } from '../../apps/web/src/story-fix.ts';
import { blockingFix, fixWords } from '../../apps/web/src/storyboard-fix.ts';
import { approvalNeeds, planDefaults } from '../../apps/web/src/storyboard-plan.ts';
import { namesHelp, recordCard, recordRequest, type RecordCardWords } from '../../apps/web/src/voice-plan.ts';
import type { RehearsalFault } from './faults.ts';
import { dollarsIn, down, mend, Stuck, type Phone, type TapFor } from './phone.ts';
import type { Touch } from './pictures.ts';

/** What one look at a project's page came to: a tap, or nothing for the owner to do there now (and why). */
export type Step = { tapped: true } | { tapped: false; why: string };
const TAPPED: Step = { tapped: true };
const waits = (why: string): Step => ({ tapped: false, why });

/** What goes wrong at a step of this project, if anything: said before the tap that is to meet it. */
export type FaultAt = (
  step: 'STORY_ARCHITECTURE' | 'SCRIPT' | 'VOICE' | 'VISUAL_PLAN' | 'ANIMATION_RENDER',
) => RehearsalFault | null;

/** The start of a button's words, to find it by on its page: the price after them is written another way there. */
const known = (words: string): string => words.replace(/ \((?:about|~|paid).*$/, '').slice(0, 60);

export class ProjectPages {
  private status: string | null = null;

  constructor(
    private readonly phone: Phone,
    private readonly who: TapFor,
    private readonly projectId: string,
    private readonly faultAt: FaultAt = () => null,
  ) {}

  private read = <T>(path = ''): Promise<T> => this.phone.get<T>(`/api/projects/${this.projectId}${path}`);
  private post = <T>(path: string, body: unknown = {}): Promise<T> =>
    this.phone.send<T>('POST', `/api/projects/${this.projectId}${path}`, body);

  private meet(step: Parameters<FaultAt>[0]): void {
    const fault = this.faultAt(step);
    if (fault) this.phone.arm(fault);
  }

  /** One of the priced steps: its button, the question with the usual price, "Yes". */
  private async priced(
    p: ProjectDetailView,
    page: string,
    label: string,
    step: PricedStep,
    send: () => Promise<JobView>,
  ): Promise<Step> {
    const asked = stepAsk(label, step);
    await this.ask({ page: `/projects/${p.slug}/${page}`, tapped: label, asked, price: stepPrice(step) }, send);
    return TAPPED;
  }

  /** A button that asks first, and the job it starts (`retryOf`: the failed one it tries again). */
  private async ask(
    t: { page: string; tapped: string; asked: string; price?: string; retryOf?: string },
    send: () => Promise<JobView>,
  ): Promise<void> {
    const usd = dollarsIn(t.price ?? t.asked);
    await this.shows(t.page, 'before');
    // On the Voice page a button of the same words stands first: it opens the card with the price, and that one asks.
    const tap1 = { tap: known(t.tapped) };
    await this.shows(t.page, t.tapped, t.page.endsWith('/voice') ? [tap1, tap1] : [tap1]);
    const tap = this.phone.tapAsked({ for: this.who, ...t, ...(usd ? { usd } : {}) });
    this.phone.started(tap, (await send()).id);
    await this.shows(t.page, `under way after ${t.tapped}`);
  }

  /** What one of the pages shows, as a picture. */
  private shows = (page: string, when: string, touches: readonly Touch[] = []): Promise<void> =>
    this.phone.picture(`${this.who} ${page.split('/').at(-1)} ${when}`, page, touches);

  /** The step the project stands at: taken, or why there is none now. */
  async next(): Promise<Step> {
    const p = await this.read<ProjectDetailView>();
    // Once per status of the project: this is read at every look.
    if (this.status !== p.status) await this.phone.picture(`${this.who} project ${p.status}`, `/projects/${p.slug}`);
    this.status = p.status;
    const running = p.jobs.find((j) => j.status === 'QUEUED' || j.status === 'RUNNING');
    if (running) return waits(`${running.type} is ${running.status.toLowerCase()}`);
    switch (p.status) {
      case 'RESEARCH_REVIEW':
        return this.approveResearch(p);
      case 'RESEARCH_COMPLETE':
        return this.priced(p, 'story', 'Run Story Mining', 'STORY_MINING', () => this.post('/story/mine'));
      case 'STORY_SELECTION':
        return this.architecture(p);
      case 'STORY_REVIEW':
        return this.approve(p, 'story', 'Approve Story Architecture', 'STORY');
      case 'STORY_APPROVED':
        return this.writeScript(p);
      case 'SCRIPT_REVIEW':
        return this.script(p);
      case 'SCRIPT_APPROVED':
      case 'VOICE_GENERATING':
      case 'VOICE_REVIEW':
      case 'VOICE_COMPLETE':
      case 'VISUAL_PLANNING':
      case 'STORYBOARD_REVIEW':
      case 'STORYBOARD_APPROVED':
        return this.fromVoiceOn(p);
      case 'FAILED':
        return this.failed(p);
      default:
        return waits(`it is ${p.status}`);
    }
  }

  private async approve(
    p: ProjectDetailView,
    page: string,
    label: string,
    gate: string,
    artifactId?: string,
  ): Promise<Step> {
    await this.shows(`/projects/${p.slug}/${page}`, `to approve ${gate}`);
    await this.shows(`/projects/${p.slug}/${page}`, label, [{ tap: known(label) }]);
    this.phone.tap({ for: this.who, page: `/projects/${p.slug}/${page}`, tapped: label });
    await this.post('/approvals', { gate, decision: 'APPROVED', ...(artifactId ? { artifactId } : {}) });
    return TAPPED;
  }

  private async approveResearch(p: ProjectDetailView): Promise<Step> {
    const v = await this.read<ResearchView>('/research');
    return this.approve(p, 'research', 'Approve research', 'RESEARCH', decidedVersion(v.versions[0] ?? null));
  }

  private async architecture(p: ProjectDetailView): Promise<Step> {
    const v = await this.read<StoryView>('/story');
    if (v.selection.problem) {
      throw new Stuck(`${this.who}: "Generate Story Architecture" is off: ${v.selection.problem}`);
    }
    this.meet('STORY_ARCHITECTURE');
    const label = 'Generate Story Architecture';
    return this.priced(p, 'story', label, 'STORY_ARCHITECTURE', () => this.post('/story/architecture'));
  }

  /** A button the page greys or leaves out, giving its reason, is where an owner is stuck. */
  private on(label: string, action: EditorialAction): void {
    if (!action.allowed) throw new Stuck(`${this.who}: "${label}" is off: ${action.reason}`);
  }

  private async writeScript(p: ProjectDetailView): Promise<Step> {
    const label = 'Generate Script Draft';
    this.on(label, (await this.read<ScriptView>('/script')).editorial.generate);
    this.meet('SCRIPT');
    return this.priced(p, 'script', label, 'SCRIPT', () => this.post('/script'));
  }

  /** The script's gate: the approval, or the one button for what stops it. */
  private async script(p: ProjectDetailView): Promise<Step> {
    const v = await this.read<ScriptView>('/script');
    if (v.editorial.approve.allowed) return this.approve(p, 'script', 'Approve Entire Script', 'SCRIPT');
    const s = v.script;
    const fix = s && scriptFix(s, v.editorial);
    if (!s || !fix) {
      throw new Stuck(
        `${this.who}: the script cannot be approved (${v.editorial.approve.reason}) and nothing is offered`,
      );
    }
    const page = `/projects/${p.slug}/script`;
    const words = scriptFixWords(fix, s.version, p.kind === 'EPISODE_FRAME', recordedAgain(p));
    this.phone.stop({
      for: this.who,
      code: 'script-check',
      said: `The script cannot be approved: ${v.editorial.approve.reason ?? ''}`,
      details: s.blocking.join(' | ') || null,
      offered: [words.button],
      chosen: words.button,
    });
    await this.ask({ page, tapped: words.button, asked: words.question }, () =>
      fix.does === 'FACT_CHECK'
        ? this.post('/script/fact-check', { baseVersion: s.version })
        : this.post('/script/revise', { baseVersion: s.version, sections: fix.sections, brief: fix.brief.text }),
    );
    return TAPPED;
  }

  /** The page's own "Next step" card, with what the episode's page says of the story where the card asks for it. */
  private async card(p: ProjectDetailView): Promise<NextStep | null> {
    const health = await this.phone.get<HealthView>('/api/health');
    const episodes = asksEpisode(p)
      ? (await this.phone.get<{ items: EpisodeSummaryView[] }>('/api/episodes')).items
      : [];
    const unmade = approvedVersion(p) !== null && renderState(ownRenders(p)) === 'NONE';
    const e = unmade ? await this.read<AnimationEstimateView>('/animation/estimate').catch(() => null) : null;
    const price = unmade ? { estimateUsd: e?.totalUsd ?? null } : null;
    return nextStep({ ...p, line: storyOnEpisode(p.id, episodes) }, health.realStages, price);
  }

  private async fromVoiceOn(p: ProjectDetailView): Promise<Step> {
    const card = await this.card(p);
    if (!card) throw new Stuck(`${this.who}: its page names no next step (${p.status})`);
    this.phone.said(`${this.who}: next step`, `${card.text}${card.note ? ` ${card.note}` : ''} [${card.action.label}]`);
    if (card.tone !== 'TODO') return waits(card.text);
    switch (p.status) {
      case 'SCRIPT_APPROVED':
      case 'VOICE_GENERATING':
        return this.record(p);
      case 'VOICE_REVIEW':
        return this.listen(p);
      case 'VOICE_COMPLETE':
      case 'VISUAL_PLANNING':
        return this.plan(p);
      case 'STORYBOARD_REVIEW':
        return this.storyboard(p);
      default:
        return this.render(p, card);
    }
  }

  /** "Record the whole story": the names to decide first, one tap each, then the price and "Yes". */
  private async record(p: ProjectDetailView): Promise<Step> {
    const page = `/projects/${p.slug}/voice`;
    const plan = await this.post<VoicePlanView>('/voice/plan', { scope: { kind: 'FULL' }, options: {} });
    const v = await this.read<VoiceView>('/voice');
    const card = recordCard(p.kind, plan, v.pronunciations);
    if (card.names.length) return this.decideNames(p, v, card);
    if (!card.question) throw new Stuck(`${this.who}: the recording cannot be started: ${card.blocked}`);
    this.phone.said(`${this.who}: record card`, [card.label, ...(card.facts ?? []), card.warning ?? ''].join(' | '));
    this.meet('VOICE');
    await this.ask(
      { page, tapped: card.label, asked: card.question, price: card.facts?.at(-1) },
      async () => (await this.post<{ job: JobView }>('/voice/runs', recordRequest(plan))).job,
    );
    return TAPPED;
  }

  /**
   * The names the recording waits for, each in its own row: "Use this" where the page suggests how it is said, else the
   * row's own boxes, its status set to Approved and saved.
   */
  private async decideNames(
    p: ProjectDetailView,
    v: VoiceView,
    card: Pick<RecordCardWords, 'blocked' | 'names'>,
  ): Promise<Step> {
    const page = `/projects/${p.slug}/voice`;
    const W = PRONUNCIATION_PROPOSAL_WORDS;
    const open = 'Decide the names';
    this.phone.stop({
      for: this.who,
      code: 'names',
      said: card.blocked ?? '',
      details: null,
      offered: [open],
      chosen: open,
    });
    await this.shows(page, 'names to decide');
    await this.phone.picture(`${this.who} the names`, `${page}?tab=pronunciation`);
    this.phone.tap({ for: this.who, page, tapped: open });
    v = await this.namesAtOnce(p, v);
    for (const name of card.names) {
      const row = v.pronunciations.find((x) => x.term === name);
      if (row?.status === 'APPROVED') continue;
      if (!row) throw new Stuck(`${this.who}: "${name}" is to be decided, and the page does not list it`);
      const say = row.proposal ?? { method: row.method, pronunciation: row.pronunciation };
      if (row.proposal) {
        this.phone.tap({
          for: this.who,
          page,
          tapped: `${W.use} (${name}: ${row.proposal.saying}, ${row.proposal.sureness})`,
        });
      } else {
        this.phone.tap({ for: this.who, page, tapped: `Status of ${name}: ${PRONUNCIATION_STATUS_LABELS.APPROVED}` });
        this.phone.tap({ for: this.who, page, tapped: `Save (${name}: ${PRONUNCIATION_METHOD_LABELS[row.method]})` });
        const shows = [PRONUNCIATION_METHOD_LABELS[row.method], PRONUNCIATION_STATUS_LABELS[row.status], 'Save'];
        this.phone.find({
          where: `Voice page, the names (${this.who})`,
          said: `${card.blocked} [${shows.join(' · ')}]`,
          better: this.phone.memory.taps.some((t) => t.for !== this.who && t.tapped.includes(`(${name}: `))
            ? 'What was decided for a name on a story holds for the whole episode.'
            : 'A suggestion with one button for each name, as an episode made by itself has.',
        });
      }
      const pronunciation = say.method === 'DEFAULT' ? null : say.pronunciation;
      await this.phone.send('PATCH', `/api/voice/pronunciations/${row.id}`, {
        method: say.method,
        pronunciation,
        status: 'APPROVED',
      });
    }
    return TAPPED;
  }

  /** What stands over the names (KI-993): suggestions asked for, then the taps that decide several at once. */
  private async namesAtOnce(p: ProjectDetailView, v: VoiceView): Promise<VoiceView> {
    const page = `/projects/${p.slug}/voice?tab=pronunciation`;
    const { ask } = namesHelp(v);
    if (ask) {
      await this.phone.picture(`${this.who} ${ask.label}`, page, [{ tap: ask.label.slice(0, 22) }]);
      const usd = dollarsIn(ask.label);
      this.phone.tap({ for: this.who, page, tapped: ask.label, price: ask.label, ...(usd ? { usd } : {}) });
      await this.post('/voice/pronunciations/suggest');
      v = await this.read<VoiceView>('/voice');
      await this.phone.picture(`${this.who} the names with suggestions`, page);
    }
    const { useAll, asWritten } = namesHelp(v);
    for (const all of [useAll, asWritten]) {
      if (!all) continue;
      this.phone.tap({ for: this.who, page, tapped: all.label });
      await this.post('/voice/pronunciations/approve', { names: all.names });
    }
    return this.read<VoiceView>('/voice');
  }

  private async listen(p: ProjectDetailView): Promise<Step> {
    const v = await this.read<VoiceView>('/voice');
    const page = `/projects/${p.slug}/voice`;
    const full = v.runs.find((r) => r.kind === 'FULL' && !r.stale);
    if (!full) return this.record(p);
    if ((full.takes.APPROVED ?? 0) < full.chunkCount) {
      const label = 'Approve all takes without blocking findings';
      await this.shows(page, 'to listen to');
      await this.shows(page, label, [{ tap: label }]);
      this.phone.tap({ for: this.who, page, tapped: label });
      const done = await this.phone.send<{ approved: number }>('POST', `/api/voice/runs/${full.id}/approve-all`);
      if (!done.approved) throw new Stuck(`${this.who}: "${label}" approved none of the ${full.chunkCount} takes`);
      return TAPPED;
    }
    const waiting = v.editorial.approve.waits;
    if (!v.editorial.approve.allowed || waiting) {
      throw new Stuck(`${this.who}: "Approve narration" is off: ${waiting ?? v.editorial.approve.reason}`);
    }
    return this.approve(p, 'voice', 'Approve narration', 'VOICE');
  }

  /** The storyboard's planning: the tick with its ceiling, then the button. */
  private async plan(p: ProjectDetailView): Promise<Step> {
    const page = `/projects/${p.slug}/storyboard`;
    const label = 'Plan the storyboard';
    this.on(label, (await this.read<StoryboardView>('/storyboard')).editorial.generate);
    const inputs = await this.read<StoryboardInputsView>('/storyboard/inputs');
    const narration = planDefaults(p, inputs);
    if (!narration) throw new Stuck(`${this.who}: no narration is offered to plan the storyboard on`);
    this.meet('VISUAL_PLAN');
    const price = `at most $${inputs.planningCeilingUsd.toFixed(2)}`;
    await this.shows(page, 'to plan');
    await this.shows(page, label, [{ tap: 'I confirm' }, { look: label }]);
    this.phone.tap({ for: this.who, page, tapped: 'I confirm a paid planning job', price });
    const usd = { from: 0, to: inputs.planningCeilingUsd, limit: true as const };
    const tap = this.phone.tap({ for: this.who, page, tapped: label, price, usd });
    const body = { narration, selectionRevision: inputs.profile.revision, confirm: true };
    this.phone.started(tap, (await this.post<{ job: JobView }>('/storyboard/generate', body)).job.id);
    await this.shows(page, 'being planned');
    return TAPPED;
  }

  private async storyboard(p: ProjectDetailView): Promise<Step> {
    const page = `/projects/${p.slug}/storyboard`;
    const view = await this.read<StoryboardView>('/storyboard');
    const v = view.storyboard;
    if (!v) throw new Stuck(`${this.who}: the storyboard to review is not on its page`);
    const expectedVersion = view.versions[0]!.version;
    const needs = approvalNeeds(v);
    await this.shows(page, needs.length ? 'with findings' : 'to approve');
    if (!needs.length) {
      const label = `Approve v${v.version}`;
      this.on(label, view.editorial.decide);
      await this.shows(page, label, [{ tap: 'Approve v' }]);
      this.phone.tap({ for: this.who, page, tapped: label });
      await this.phone.send('POST', `/api/storyboards/${v.id}/decision`, { decision: 'APPROVED', expectedVersion });
      return TAPPED;
    }
    const fix = blockingFix(v);
    const offered = fix && view.editorial.regenerateBeats.allowed ? fixWords(fix).button : null;
    const said = `Approval needs: ${needs.join('; ')}`;
    const found = v.qa.live.filter((f) => f.severity === 'BLOCKING').map((f) => f.detail);
    this.phone.stop({
      for: this.who,
      code: 'storyboard-check',
      said,
      details: found.join(' | ') || null,
      offered: offered ? [offered] : [],
      chosen: offered,
    });
    if (!fix || !offered) throw new Stuck(`${this.who}: ${said}, and the page offers no fix`);
    // The button waits for its tick, as the plan's own does.
    await this.shows(page, offered, [{ tap: 'I confirm' }, { look: known(offered) }]);
    mend('board-check');
    this.phone.tap({ for: this.who, page, tapped: 'I confirm a paid planning job' });
    const tap = this.phone.tap({ for: this.who, page, tapped: offered });
    const body = { beatKeys: fix.beatKeys, instructions: fix.instructions, expectedVersion: v.version, confirm: true };
    this.phone.started(
      tap,
      (await this.phone.send<{ job: JobView }>('POST', `/api/storyboards/${v.id}/regenerate-beats`, body)).job.id,
    );
    return TAPPED;
  }

  /** The video: the tick with its estimate, then the paid button. One that failed goes on from its Retry. */
  private async render(p: ProjectDetailView, card: NextStep): Promise<Step> {
    const state = renderState(ownRenders(p));
    if (state === 'DONE') return waits(card.text);
    const page = `/projects/${p.slug}/animation`;
    const failed = state === 'FAILED' ? renderJobs(ownRenders(p))[0] : undefined;
    if (failed && renderRetry(failed.error)) return this.renderAgain(page, failed);
    const e = await this.read<AnimationEstimateView>('/animation/estimate');
    if (e.blocked) throw new Stuck(`${this.who}: the video cannot be made: ${e.blocked}`);
    this.phone.said(`${this.who}: render form`, estimateText(e));
    this.meet('ANIMATION_RENDER');
    await this.shows(page, 'to render');
    await this.shows(page, 'render confirmed', [{ tap: 'I confirm a paid render' }, { look: 'Render the animated video (paid' }]);
    this.phone.tap({ for: this.who, page, tapped: confirmText(e) });
    const usd = { from: e.totalUsd ?? 0, to: e.ceilingUsd, limit: true as const };
    const tap = this.phone.tap({ for: this.who, page, tapped: renderLabel(e), price: estimateText(e), usd });
    this.phone.started(tap, (await this.post<{ job: JobView }>('/animation/renders', renderRequest(e))).job.id);
    await this.shows(page, 'render under way');
    return TAPPED;
  }

  /** "Retry" under a render that stopped, once what stopped it is put right (the drawing service's account here). */
  private async renderAgain(page: string, job: Pick<JobView, 'id' | 'error'>): Promise<Step> {
    const { question, price } = await this.askedOf(job.id);
    this.phone.stop({
      for: this.who,
      code: 'render-stopped',
      said: `${page}: the render stopped`,
      details: job.error,
      offered: [`Retry${price ? ` (${price})` : ''}`],
      chosen: 'Retry',
    });
    mend('no-credit');
    await this.ask({ page, tapped: 'Retry', asked: question, retryOf: job.id, ...(price ? { price } : {}) }, () =>
      this.phone.send<JobView>('POST', `/api/jobs/${job.id}/retry`),
    );
    return TAPPED;
  }

  /** What a Retry asks: a recording's from its own project, any other job's from its card on Home. */
  private async askedOf(jobId: string, recordings?: ProjectDetailView['narration']['retries']) {
    return retryAsk(jobId, (await this.phone.get<InboxView>('/api/inbox')).cards, recordings);
  }

  /** A step that failed: what its page puts first. */
  private async failed(p: ProjectDetailView): Promise<Step> {
    const job = p.jobs.find((j) => j.status === 'FAILED');
    const from = p.failedFromStatus;
    const stopped = (page: string, offered: string[], why: string | null) =>
      this.phone.stop({
        for: this.who,
        code: `failed ${from}`,
        said: `${page}: it stopped`,
        details: why,
        offered,
        chosen: offered[0] ?? null,
      });
    if (from?.startsWith('STORY_')) {
      const page = `/projects/${p.slug}/story`;
      const v = await this.read<StoryView>('/story');
      const type = from === 'STORY_ARCHITECTING' ? 'STORY_ARCHITECTURE' : 'STORY_MINING';
      const fix = storyFix(from, p.jobs.find((j) => j.type === type && j.status === 'FAILED')?.error, v);
      if (fix.main === 'CORRECT') {
        stopped(
          page,
          [STORY_FIX_WORDS.correct, STORY_FIX_WORDS.again],
          `${STORY_FIX_WORDS.why.CORRECT} ${fix.findings.join(' | ')}`,
        );
        await this.ask(
          { page, tapped: STORY_FIX_WORDS.correct, asked: STORY_FIX_WORDS.correctAsk(fix.baseVersion) },
          () =>
            this.post('/story/architecture/revise', {
              baseVersion: fix.baseVersion,
              brief: fix.brief.text,
              aspects: [],
            }),
        );
        return TAPPED;
      }
      if (fix.main === 'MINE_AGAIN') {
        stopped(
          page,
          [STORY_FIX_WORDS.mineAgain, STORY_FIX_WORDS.again],
          `${STORY_FIX_WORDS.why.MINE_AGAIN} ${fix.findings.join(' | ')}`,
        );
        await this.ask({ page, tapped: STORY_FIX_WORDS.mineAgain, asked: STORY_FIX_WORDS.mineAsk }, () =>
          this.post('/story/mine', { notes: fix.brief.text }),
        );
        return TAPPED;
      }
    }
    if (from === 'VISUAL_PLANNING') {
      stopped(`/projects/${p.slug}/storyboard`, ['Plan the storyboard'], job?.error ?? null);
      return this.plan(p);
    }
    if (!job) throw new Stuck(`${this.who}: it failed at ${from}, and no failed job is on its page`);
    // The service that was down is up again, as an owner reads in its own word that it is.
    if (from === 'VOICE_GENERATING' && down('voice-down')) mend('voice-down');
    const ask = await this.askedOf(job.id, p.narration.retries);
    stopped(`/projects/${p.slug}`, [`Retry${ask.price ? ` (${ask.price})` : ''}`], job.error);
    await this.ask(
      {
        page: `/projects/${p.slug}#jobs`,
        tapped: 'Retry',
        asked: ask.question,
        retryOf: job.id,
        ...(ask.price ? { price: ask.price } : {}),
      },
      () => this.phone.send<JobView>('POST', `/api/jobs/${job.id}/retry`),
    );
    return TAPPED;
  }
}
