import { boardCounts, deriveProgress, type FilmSnapshot } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { CTX, SCENARIOS, ago, approvedFilm, escalation, film, job, publication, render, verdict } from '../../../packages/core/src/production-progress.fixtures.ts';
import { connectionCard, deriveAttention, episodeCard, ideaCard, productionCard, retryBasis, retryCall, type AttentionEpisode, type AttentionFilm, type AttentionHome, type RetryEstimate } from './attention.ts';

const HOME: AttentionHome = { ideaIds: new Set(), videoProjectIds: new Set() };
const of = (snapshot: FilmSnapshot, ctx = CTX): AttentionFilm => ({ snapshot, progress: deriveProgress(snapshot, ctx) });
const card = (snapshot: FilmSnapshot, home = HOME, estimates?: ReadonlyMap<string, RetryEstimate>) => productionCard(of(snapshot), home, estimates);
const link = (key: string, label: string, href: string, note: string | null = null) => ({ key, label, href, post: null, priceUsd: null, confirm: null, note });
const scenario = (name: string) => {
  const s = SCENARIOS[name];
  if (!s) throw new Error(`no scenario ${name}`);
  return productionCard(of(s.snapshot, { ...CTX, ...s.ctx }), HOME);
};
const failedResearch = (over: Partial<Parameters<typeof job>[2]> = {}) => film('FAILED', { failedFrom: 'RESEARCHING', latest: [job('RESEARCH', 'FAILED', { attempts: 3, error: 'The research provider answered 503 three times\n  at call', ...over })] });

describe('a production card', () => {
  it('is made exactly for the films the board counts as "needs you"', () => {
    const films = Object.values(SCENARIOS).map((s) => of(s.snapshot, { ...CTX, ...s.ctx }));
    const { attention } = deriveAttention({ serverNow: CTX.now, films, ideas: [], connections: [], home: HOME });
    expect(attention.productions).toBe(boardCounts(films.map((f) => f.progress)).needsYou);
  });

  it('offers Retry of the job that failed the film as a call, asked once with its estimate and the spend against the cap, and the film beside it', () => {
    const c = card(failedResearch())!;
    expect(c).toMatchObject({ kind: 'JOB_FAILED', group: 'FAILED', sentence: 'Research failed after 3 tries', detail: 'The research provider answered 503 three times', code: 'JOB_FAILED' });
    expect(c.actions).toEqual([
      {
        key: 'RETRY',
        label: 'Retry',
        href: '/projects/the-great-emu-war',
        post: '/api/jobs/job-research/retry',
        priceUsd: 4.5,
        confirm: "Retry: Research. It may spend about $4.50, an estimate from this step's usual cost. This video has spent $0.00 of its $15.00 cap.",
        note: null,
      },
      link('OPEN', 'Open', '/projects/the-great-emu-war'),
    ]);
  });

  it("prices the retry with the Autopilot's estimate, and says where it comes from", () => {
    // The film's last script run cost $6: stepEstimateUsd's figure, priced and named as this film's last run.
    const script = film('FAILED', { failedFrom: 'SCRIPT_DRAFT', spend: { spentUsd: 3.1, includesEstimates: false, unpricedCalls: 0 }, latest: [job('SCRIPT', 'FAILED', { id: 'job-script' })] });
    const c = card(script, HOME, new Map([['job-script', { usd: 6, basis: retryBasis('SCRIPT', 6) }]]))!;
    expect(c.actions[0]).toMatchObject({ key: 'RETRY', priceUsd: 6, confirm: "Retry: Script. It may spend about $6.00, an estimate from this film's last run of it. This video has spent $3.10 of its $15.00 cap." });
    expect([retryBasis('SCRIPT', 2), retryBasis('RESEARCH', 2.4), retryBasis('RESEARCH', 7)]).toEqual(['USUAL', 'CEILING', 'LAST_RUN']);
    // A mock film says a real run's cost is what the figure is.
    expect(card(film('FAILED', { failedFrom: 'RESEARCHING', mock: true, latest: [job('RESEARCH', 'FAILED')] }))!.actions[0]!.confirm).toBe(
      "Retry: Research. This film ran on mock providers; a real run would cost about $4.50, an estimate from this step's usual cost. This video has spent $0.00 of its $15.00 cap.",
    );
  });

  it('links to the film instead of retrying when the video is over its cap, or the retry would take it past', () => {
    const over = card(failedResearch({}), HOME);
    expect(over!.actions[0]!.post).not.toBeNull();
    const spent = (spentUsd: number) => film('FAILED', { failedFrom: 'RESEARCHING', spend: { spentUsd, includesEstimates: false, unpricedCalls: 0 }, latest: [job('RESEARCH', 'FAILED')] });
    expect(card(spent(30))!.actions).toEqual([link('OPEN', 'Open', '/projects/the-great-emu-war', 'Not retried from here: this video has spent $30.00, over its $15.00 cap. Open it to decide.')]);
    expect(card(spent(12))!.actions).toEqual([link('OPEN', 'Open', '/projects/the-great-emu-war', 'Not retried from here: about $4.50 more would take this video past its $15.00 cap ($12.00 spent). Open it to decide.')]);
    // Up to the cap exactly: the call, asked once.
    expect(card(spent(10.5))!.actions[0]!.key).toBe('RETRY');
    // A channel cap is the cap.
    const capped = film('FAILED', { failedFrom: 'RESEARCHING', cap: { usd: 4, source: 'channel' }, latest: [job('RESEARCH', 'FAILED')] });
    expect(card(capped)!.actions[0]).toMatchObject({ key: 'OPEN', post: null, note: 'Not retried from here: about $4.50 more would take this video past its $4.00 cap ($0.00 spent). Open it to decide.' });
  });

  it('links to the film instead when the retry route would refuse the job, or it has no price', () => {
    // Of an earlier phase sequence: it cannot recover the film.
    expect(retryCall(failedResearch({ phaseSeq: 0 }))).toBeNull();
    // Not of the phase the film failed in.
    expect(retryCall(film('FAILED', { failedFrom: 'SCRIPT_DRAFT', latest: [job('RESEARCH', 'FAILED')] }))).toBeNull();
    // Held by the hard stop on visual generation.
    expect(retryCall(film('FAILED', { failedFrom: 'VISUAL_GENERATING', latest: [job('VISUAL_GENERATION', 'FAILED')] }))).toBeNull();
    // A step with no estimate (the edit) is not called from a card.
    expect(retryCall(film('FAILED', { failedFrom: 'EDITING', latest: [job('EDIT', 'FAILED')] }))).toBeNull();
    // Queued again already.
    expect(retryCall(film('FAILED', { failedFrom: 'RESEARCHING', active: [job('RESEARCH', 'QUEUED')], latest: [job('RESEARCH', 'FAILED', { id: 'job-old' })] }))).toBeNull();
    // A storyboard job while another storyboard job runs (the route's requireNoStoryboardJob).
    expect(retryCall(film('FAILED', { failedFrom: 'VISUAL_PLANNING', active: [job('STORYBOARD_PREVIEW', 'RUNNING')], latest: [job('VISUAL_PLAN', 'FAILED')] }))).toBeNull();
    expect(retryCall(film('FAILED', { failedFrom: 'VISUAL_PLANNING', latest: [job('VISUAL_PLAN', 'FAILED')] }))).not.toBeNull();
    const c = card(film('FAILED', { failedFrom: 'EDITING', latest: [job('EDIT', 'FAILED')] }))!;
    expect(c.actions).toEqual([link('OPEN', 'Open', '/projects/the-great-emu-war')]);
  });

  it('never calls anything but a retry: a nudge, a render again and every gate are links', () => {
    for (const [name, s] of Object.entries(SCENARIOS)) {
      const c = productionCard(of(s.snapshot, { ...CTX, ...s.ctx }), HOME);
      for (const a of c?.actions ?? []) {
        if (a.post !== null) {
          expect(a.key, name).toBe('RETRY');
          expect(a.priceUsd, name).toBeGreaterThan(0);
          // Asked once, with its price.
          expect(a.confirm, name).toContain('It may spend about $');
        } else expect([a.priceUsd, a.confirm], name).toEqual([null, null]);
      }
    }
    expect(scenario('the Autopilot is idle (nothing started for ten minutes)')!.actions).toEqual([link('NUDGE', 'Nudge', '/projects/the-great-emu-war#judge')]);
    expect(scenario('render failed')!).toMatchObject({ kind: 'RENDER_FAILED', actions: [{ key: 'RENDER_AGAIN', href: '/projects/the-great-emu-war/animation#render', post: null }] });
  });

  it('tells the budget stops apart by the escalation key', () => {
    expect(scenario('escalation by code: over budget')).toMatchObject({ kind: 'COST_OVERRUN', group: 'STOPPED', label: 'Over its budget', sentence: 'Stopped at the budget cap' });
    expect(scenario('escalation by key: the render is above the cap per render')).toMatchObject({ kind: 'RENDER_CAP', label: 'Render above its cap' });
    expect(scenario('escalation with neither: the Judge passed it, but the budget')).toMatchObject({ kind: 'BUDGET_STOP', label: 'Stopped at a budget cap' });
  });

  it('gives each escalation its kind, and one it cannot tell a generic one', () => {
    expect(scenario('escalation with neither: the Judge passed it to the owner')).toMatchObject({ kind: 'JUDGE_ESCALATED', group: 'ESCALATED' });
    expect(scenario('escalation by code: the send-back limit')).toMatchObject({ kind: 'SEND_BACK_LIMIT' });
    expect(scenario('escalation by key: the Judge could not answer')).toMatchObject({ kind: 'JUDGE_UNAVAILABLE' });
    expect(scenario('escalation by key: the channel guide cannot be read')).toMatchObject({ kind: 'CONFIG', group: 'STOPPED', actions: [{ key: 'OPEN_CHANNEL', href: '/channels/odd-history' }] });
    expect(scenario('escalation by key: a decision that moved nothing')).toMatchObject({ kind: 'STUCK' });
    expect(scenario('escalation by key: the next step could not start')).toMatchObject({ kind: 'CANNOT_START' });
    expect(scenario('an escalation of an unknown kind')).toMatchObject({ kind: 'ESCALATION', label: 'Escalated to you' });
  });

  it('opens Gate 2 on Home where the video is listed, and on the Animation page where it is not', () => {
    const s = approvedFilm({ level: 'L0', render: render('SUCCEEDED', { judgement: verdict('SEND_BACK', 10, true) }) });
    const listed = card(s, { ideaIds: new Set(), videoProjectIds: new Set([s.project.id]) })!;
    expect(listed).toMatchObject({ kind: 'GATE_2_FILM', group: 'DECISION', sentence: 'The Judge says it is not ready. Watch it and decide' });
    // A video the Judge sent back: the card opens it, it never approves it.
    expect(listed.actions).toEqual([link('WATCH_VIDEO', 'Watch the video', `/#video-${s.project.id}`)]);
    expect(card(s)!.actions[0]!.href).toBe('/projects/the-great-emu-war/animation');
    // A failed upload opens Gate 2 again, the same way: "Open the video" (it approves nothing), its reason without the provider's raw body.
    const error = 'the sign-in no longer works ({"error":"invalid_grant","error_description":"Bad Request"}): reconnect the channel\n  at upload';
    const failed = approvedFilm({ fromIdea: true, render: render('SUCCEEDED', { judgement: verdict('PASS', 40), packagedAt: ago(38) }), publication: publication('FAILED', { error }) });
    expect(card(failed)).toMatchObject({ kind: 'UPLOAD_FAILED', group: 'FAILED', label: 'Not published', sentence: 'The upload failed', detail: 'The sign-in no longer works: reconnect the channel', actions: [{ key: 'APPROVE_AGAIN', label: 'Open the video', href: '/projects/the-great-emu-war/animation', post: null }] });
  });

  it('is a stage gate at L0, with its anchor', () => {
    expect(card(film('VOICE_REVIEW', { level: 'L0', narration: { runs: 1, whole: true } }))).toMatchObject({
      kind: 'STAGE_GATE',
      sentence: 'Your call: the narration',
      actions: [{ key: 'REVIEW_VOICE', label: 'Review the narration', href: '/projects/the-great-emu-war/voice#narration-gate', post: null }],
    });
  });

  it('is not made for a paused channel, an archived film, a running job, or a mock film without saying so', () => {
    expect(card(film('SCRIPT_REVIEW', { level: 'L0', channelStatus: 'PAUSED' }))).toBeNull();
    // An approved upload the pause holds is no stall; one stuck mid-upload still is.
    expect(scenario('paused channel: an approved upload not started waits for the channel, not stalled')).toBeNull();
    expect(scenario('an upload stuck mid-way on a paused channel is still stuck')).toMatchObject({ kind: 'STALLED', group: 'FAILED' });
    expect(card(film('FAILED', { failedFrom: 'RESEARCHING', channelStatus: 'PAUSED', latest: [job('RESEARCH', 'FAILED')] }))).toBeNull();
    expect(card(film('SCRIPT_REVIEW', { level: 'L0', archived: true }))).toBeNull();
    expect(card(film('SCRIPT_DRAFT', { active: [job('SCRIPT', 'RUNNING')] }))).toBeNull();
    expect(card(film('SCRIPT_REVIEW', { level: 'L0', mock: true }))!.mock).toBe(true);
  });
});

describe('the other cards and the queue', () => {
  const idea = { id: 'idea-1', title: 'The Emu War', createdAt: ago(300), channel: { id: 'c1', slug: 'odd-history', name: 'Odd History' }, mock: true };

  it('opens a Gate 1 idea on Home, or on its channel when Home does not list it', () => {
    expect(ideaCard(idea, { ideaIds: new Set(['idea-1']), videoProjectIds: new Set() })).toMatchObject({
      id: 'GATE_1_IDEA:idea-1',
      kind: 'GATE_1_IDEA',
      group: 'DECISION',
      subject: { type: 'IDEA', title: 'The Emu War', href: '/#idea-idea-1' },
      production: null,
      sentence: 'Approve it to start its research, or deny it',
      actions: [{ key: 'DECIDE_IDEA', label: 'Decide', href: '/#idea-idea-1', post: null, priceUsd: null }],
      mock: true,
    });
    expect(ideaCard(idea, HOME).actions[0]!.href).toBe('/channels/odd-history');
  });

  it("says a channel's publishing account is in error, with the error's first line in plain words", () => {
    expect(connectionCard({ channel: idea.channel, error: 'invalid_grant: Token has been expired or revoked. {"error":"invalid_grant"}\nstack', since: ago(60) })).toMatchObject({
      kind: 'CHANNEL_ERROR',
      group: 'FAILED',
      detail: 'invalid_grant: Token has been expired or revoked.',
      actions: [{ key: 'OPEN_CHANNEL', label: 'Open the channel', href: '/channels/odd-history', post: null }],
    });
  });

  it('orders failures and stops before what was passed on and the gates, the oldest first, and counts what runs', () => {
    const films = [
      of(film('SCRIPT_REVIEW', { level: 'L0', since: 600, title: 'Old gate' })),
      of(failedResearch()),
      of(film('SCRIPT_APPROVED', { level: 'L1', since: 20, title: 'Over budget', lastAction: escalation({ code: 'budget', key: 'budget:x', message: 'Cost overrun' }) })),
      of(film('SCRIPT_DRAFT', { active: [job('SCRIPT', 'RUNNING')], title: 'Running' })),
    ].map((f, i) => ({ ...f, progress: { ...f.progress, id: `film-${i}` } }));
    const { cards, attention } = deriveAttention({ serverNow: CTX.now, films, ideas: [idea], connections: [], home: HOME });
    // The gate has waited ten hours, the idea five.
    expect(cards.map((c) => c.kind)).toEqual(['JOB_FAILED', 'COST_OVERRUN', 'STAGE_GATE', 'GATE_1_IDEA']);
    expect(attention).toEqual({ count: 4, productions: 3, running: 1, serverNow: CTX.now });
  });
});

describe("an episode's cards (V3)", () => {
  const ID = '0190a5a4-0000-7000-8000-000000000001';
  const episode = (o: Partial<AttentionEpisode> = {}): AttentionEpisode => ({
    id: ID,
    title: 'Fixes that backfired',
    status: 'PITCHED',
    holdReason: null,
    heldAt: null,
    choices: 0,
    statusAt: ago(30),
    channel: { id: 'c1', slug: 'say-what', name: 'Say What?' },
    mock: false,
    ...o,
  });
  const NAMED_HOLD = 'pitch: We could not confirm "Diocletian\'s price edict, 301 AD": a search for it found nothing, so it cannot be researched. Gate 1 waits until it is answered.';

  it('a pitched episode: one card, its stories ready to pick, opening its page', () => {
    expect(episodeCard(episode())).toEqual({
      id: `GATE_1_EPISODE:${ID}`,
      kind: 'GATE_1_EPISODE',
      group: 'DECISION',
      subject: { type: 'PRODUCTION', id: ID, title: 'Fixes that backfired', href: `/episodes/${ID}` },
      production: { kind: 'EPISODE', id: ID, slug: `episode-${ID}`, title: 'Fixes that backfired', href: `/episodes/${ID}` },
      episode: { id: ID, title: 'Fixes that backfired', href: `/episodes/${ID}` },
      channel: { id: 'c1', slug: 'say-what', name: 'Say What?' },
      label: 'Gate 1: a new episode',
      sentence: 'Your stories are ready to pick',
      detail: null,
      since: ago(30),
      code: null,
      actions: [link('CHOOSE_STORIES', 'Pick the stories', `/episodes/${ID}`)],
      mock: false,
    });
  });

  it("a hold with choices: one card with its sentence (not a Gate 1 card as well), since it was held", () => {
    const c = episodeCard(episode({ holdReason: NAMED_HOLD, heldAt: ago(5), choices: 3 }))!;
    expect(c).toMatchObject({
      id: `EPISODE_HOLD:${ID}`,
      kind: 'EPISODE_HOLD',
      group: 'ESCALATED',
      label: 'An episode on hold',
      sentence: 'We could not confirm "Diocletian\'s price edict, 301 AD": a search for it found nothing, so it cannot be researched. You can pick the stories once it is answered.',
      since: ago(5),
      actions: [link('OPEN', 'Open the episode', `/episodes/${ID}`)],
    });
    // A hold later in the episode's life, too.
    expect(episodeCard(episode({ status: 'COMMISSIONING', holdReason: 'budget: The next story would pass the episode cap', heldAt: ago(5), choices: 1 }))).toMatchObject({ kind: 'EPISODE_HOLD', sentence: 'The next story would pass the episode cap' });
  });

  it("a weak pitch's hold (no choices) is decided at Gate 1: the Gate 1 card, saying why in its detail", () => {
    expect(episodeCard(episode({ holdReason: 'pitch: Only four stories scored well enough', heldAt: ago(5) }))).toMatchObject({ kind: 'GATE_1_EPISODE', sentence: 'Your stories are ready to pick', detail: 'Only four stories scored well enough' });
  });

  it('nothing for an episode that waits on nothing of the owner', () => {
    expect(episodeCard(episode({ status: 'COMMISSIONING' }))).toBeNull();
    expect(episodeCard(episode({ status: 'PITCHING' }))).toBeNull();
  });

  it('the badge counts them like any other card', () => {
    const episodes = [episode(), episode({ id: 'e2', status: 'SCRIPTING', holdReason: 'job-failed: The script failed', heldAt: ago(50), choices: 1 }), episode({ id: 'e3', status: 'SCRIPTING' })];
    const { cards, attention } = deriveAttention({ serverNow: CTX.now, films: [], ideas: [], connections: [], episodes, home: HOME });
    expect(cards.map((c) => c.kind)).toEqual(['EPISODE_HOLD', 'GATE_1_EPISODE']);
    expect(attention).toEqual({ count: 2, productions: 0, running: 0, serverNow: CTX.now });
  });
});
