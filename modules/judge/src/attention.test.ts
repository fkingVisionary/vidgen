import { ATTENTION_WORDS, boardCounts, deriveProgress, ownerHold, type EpisodeNeedView, type FilmSnapshot, type OpenEpisode, type OpenEpisodes } from '@docengine/core';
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
  const FRAME = '0190a5a4-0000-7000-8000-0000000000f1';
  const episode = (o: Partial<AttentionEpisode> = {}): AttentionEpisode => ({
    id: ID,
    title: 'Fixes that backfired',
    status: 'PITCHED',
    frameProjectId: FRAME,
    holdReason: null,
    heldAt: null,
    escalation: null,
    titles: { K5: 'The Great Hanoi Rat Hunt', K7: 'The Cobra Effect' },
    named: [],
    findingMore: false,
    statusAt: ago(30),
    channel: { id: 'c1', slug: 'say-what', name: 'Say What?' },
    channelStatus: 'ACTIVE',
    mock: false,
    ...o,
  });
  const LINE = "Diocletian's price edict, 301 AD";
  const NAMED_MESSAGE = `We could not confirm "${LINE}": a search for it found nothing, so it cannot be researched. Gate 1 waits until it is answered.`;
  const namedHold = (): Partial<AttentionEpisode> => ({
    holdReason: `pitch: ${NAMED_MESSAGE}`,
    heldAt: ago(5),
    escalation: {
      kind: 'pitch',
      code: 'named-missing',
      message: NAMED_MESSAGE,
      choices: [
        { action: 'KEEP_LOOKING', named: 1, label: `Keep looking for "${LINE}" (one more pitch call)` },
        { action: 'DROP', named: 1, label: `Drop "${LINE}": its place goes to the next story` },
        { action: 'SWAP', named: 1, candidateKey: 'K7', label: `Swap in K7 "The Cobra Effect" for "${LINE}"` },
      ],
    },
    named: [{ named: 1, line: LINE, status: 'MISSING' }],
  });

  it('a pitched episode: one card, its stories ready to pick, opening its page', () => {
    expect(episodeCard(episode())).toEqual({
      id: `GATE_1_EPISODE:${ID}`,
      kind: 'GATE_1_EPISODE',
      group: 'DECISION',
      subject: { type: 'PRODUCTION', id: ID, title: 'Fixes that backfired', href: `/episodes/${ID}` },
      production: { kind: 'EPISODE', id: ID, slug: `episode-${ID}`, title: 'Fixes that backfired', href: `/episodes/${ID}` },
      episode: { id: ID, title: 'Fixes that backfired', href: `/episodes/${ID}` },
      channel: { id: 'c1', slug: 'say-what', name: 'Say What?' },
      label: 'A new episode: pick its stories',
      sentence: 'Your stories are ready to pick',
      detail: null,
      since: ago(30),
      code: null,
      actions: [link('CHOOSE_STORIES', 'Pick the stories', `/episodes/${ID}`)],
      mock: false,
    });
  });

  it('a hold with choices: one card in the owner words, naming the story (not a Gate 1 card as well), since it was held', () => {
    const c = episodeCard(episode(namedHold()))!;
    expect(c).toMatchObject({
      id: `EPISODE_HOLD:${ID}`,
      kind: 'EPISODE_HOLD',
      group: 'ESCALATED',
      label: 'An episode on hold',
      sentence: `We could not confirm “${LINE}”. Choose what to do with it, then pick the stories.`,
      since: ago(5),
      actions: [link('OPEN', 'Open the episode', `/episodes/${ID}`)],
    });
    // A hold later in the episode's life: the story by its title, never its key, nor the provider's error.
    const failed = episodeCard(
      episode({
        status: 'COMMISSIONING',
        holdReason: 'job-failed: The research of K5 "The Great Hanoi Rat Hunt" failed after its retries: ProviderError: 529 overloaded_error',
        heldAt: ago(5),
        escalation: {
          kind: 'job-failed',
          code: 'job-failed',
          message: 'The research of K5 "The Great Hanoi Rat Hunt" failed after its retries: ProviderError: 529 overloaded_error',
          choices: [{ action: 'CONTINUE', label: 'Retry its research' }, { action: 'REPLACE', label: 'Replace K5', candidateKey: 'K5' }],
        },
      }),
    )!;
    expect(failed).toMatchObject({ kind: 'EPISODE_HOLD', sentence: 'The research of “The Great Hanoi Rat Hunt” stopped with an error, even after trying again.' });
    expect(failed.sentence).not.toMatch(/K5|ProviderError|Director|Gate 1/);
  });

  it("a weak pitch's hold (no choices) is decided at Gate 1: the Gate 1 card, saying why in its detail", () => {
    expect(episodeCard(episode({ holdReason: 'pitch: not enough distinct candidates', heldAt: ago(5) }))).toMatchObject({
      kind: 'GATE_1_EPISODE',
      sentence: 'Your stories are ready to pick',
      detail: 'A note on these stories: they are less varied than usual. You can still pick them, or turn them down and pitch again.',
    });
  });

  it('nothing while a named story is looked for again, or more stories are found, or the channel is paused; the hold returns when the look ends', () => {
    // Keep looking: the hold is cleared and the story is LOOKING.
    expect(episodeCard(episode({ named: [{ named: 1, line: LINE, status: 'LOOKING' }] }))).toBeNull();
    expect(episodeCard(episode({ findingMore: true }))).toBeNull();
    expect(episodeCard(episode({ channelStatus: 'PAUSED' }))).toBeNull();
    // The look ended without an answer: the Director holds it again, asking about it.
    const ended = namedHold();
    ended.named = [{ named: 1, line: LINE, status: 'LOOKING' }];
    ended.escalation!.choices = ended.escalation!.choices.filter((c) => c.action !== 'KEEP_LOOKING');
    expect(episodeCard(episode(ended))).toMatchObject({ kind: 'EPISODE_HOLD' });
    // A paused channel's hold still asks the owner.
    expect(episodeCard(episode({ ...namedHold(), channelStatus: 'PAUSED' }))).toMatchObject({ kind: 'EPISODE_HOLD' });
  });

  it('nothing for an episode that waits on nothing of the owner', () => {
    expect(episodeCard(episode({ status: 'COMMISSIONING' }))).toBeNull();
    expect(episodeCard(episode({ status: 'PITCHING' }))).toBeNull();
  });

  it("KI-937: a budget hold's card says the figures its own page says (the whole-episode estimate), where they were read", () => {
    const message =
      'The episode\'s budget does not cover K7 "The Cobra Effect": committing 16 USD would take the episode over its cap (79.2 of 88 USD committed). A budget of 96 USD covers it, and 128 USD covers the 3 stories still to start';
    const choices = [{ action: 'CONTINUE' as const, label: 'Go on: the episode cap is raised' }];
    const held: Partial<AttentionEpisode> = { status: 'COMMISSIONING', holdReason: `budget: ${message}`, heldAt: ago(5), escalation: { kind: 'budget', code: 'budget', message, choices } };
    const money = { researchUsd: 4.5, pitchUsd: 1, lookUsd: 0.5, expectedTotalUsd: 150 };
    const page = ownerHold({ kind: 'budget', code: 'budget', message, choices, titles: episode().titles, named: {} }, money).sentence;
    expect(page).toMatch(/\$150/);
    expect(episodeCard(episode({ ...held, money }))!.sentence).toBe(page);
    // Not read (the queue was given no reading of them): the Director's own two figures, as before.
    const bare = episodeCard(episode(held))!.sentence;
    expect(bare).toBe('There is not enough left in this episode’s budget to start “The Cobra Effect”. It needs to be at least $96 to start it, or $128 to start all 3 stories still to come.');
    expect(bare).not.toBe(page);
  });

  it("an L0 frame hold (L0-FRAME): one card for the presenter's step, opening the frame's own page where it is done", () => {
    const frameHold = (code: string, message: string): Partial<AttentionEpisode> => ({ status: 'PRODUCING', holdReason: `frame: ${message}`, heldAt: ago(4), escalation: { kind: 'frame', code, message, choices: [] } });
    const script = episodeCard(
      episode(frameHold('frame-script', `The frame's script v1 for running order v1 is written and waits for the owner's approval (at L0 nothing judges or approves it on its own): read the presenter's lines on /projects/${FRAME}/script and approve them; the episode goes on by itself once they are approved`)),
    );
    expect(script).toEqual({
      id: `EPISODE_HOLD:${ID}`,
      kind: 'EPISODE_HOLD',
      group: 'ESCALATED',
      subject: { type: 'PRODUCTION', id: ID, title: 'Fixes that backfired', href: `/episodes/${ID}` },
      production: { kind: 'EPISODE', id: ID, slug: `episode-${ID}`, title: 'Fixes that backfired', href: `/episodes/${ID}` },
      episode: { id: ID, title: 'Fixes that backfired', href: `/episodes/${ID}` },
      channel: { id: 'c1', slug: 'say-what', name: 'Say What?' },
      label: 'Waiting for you: approve the presenter’s lines',
      sentence: 'The presenter’s lines are written and wait for your approval. Read them on the presenter’s script page and approve them: the episode goes on by itself once you have.',
      detail: null,
      since: ago(4),
      code: null,
      actions: [link('OPEN', 'Read the lines', `/projects/${FRAME}/script`)],
      mock: false,
    });
    const voice = episodeCard(episode(frameHold('frame-voice', "The frame's script v1 for running order v1 is approved and waits to be voiced (at L0 nothing voices it on its own): have the presenter's lines voiced on /x (only part of them is voiced so far), then approve their narration")))!;
    expect(voice).toMatchObject({ label: 'Waiting for you: have the presenter’s lines voiced', sentence: expect.stringMatching(/^Only part of the presenter’s lines is voiced\./), actions: [link('OPEN', 'Have the lines voiced', `/projects/${FRAME}/voice?tab=generate&scope=full`)] });
    const review = episodeCard(episode(frameHold('frame-voice-review', "The frame's narration of its script v1 for running order v1 is recorded and waits for the owner's approval")))!;
    expect(review).toMatchObject({ label: 'Waiting for you: approve the presenter’s narration', actions: [link('OPEN', 'Listen and approve', `/projects/${FRAME}/voice#narration-gate`)] });
    // Plain words: no codes, status names, versions or levels.
    for (const c of [script!, voice, review]) expect(`${c.label} ${c.sentence}`).not.toMatch(/L0|v\d|SCRIPT|VOICE|frame-|Judge|running order/);
  });

  it('the badge counts them like any other card', () => {
    const scriptHold = { kind: 'job-failed' as const, code: 'stuck', message: "The Director's SCRIPTING step ended the same way 5 times in a row", choices: [{ action: 'CONTINUE' as const, label: 'Go on: try the step again' }] };
    const episodes = [
      episode(),
      episode({ id: 'e2', status: 'SCRIPTING', holdReason: 'job-failed: The script failed', heldAt: ago(50), escalation: scriptHold }),
      episode({ id: 'e3', status: 'SCRIPTING' }),
      episode({ id: 'e4', named: [{ named: 1, line: LINE, status: 'LOOKING' }] }),
    ];
    const { cards, attention } = deriveAttention({ serverNow: CTX.now, films: [], ideas: [], connections: [], episodes, home: HOME });
    expect(cards.map((c) => c.kind)).toEqual(['EPISODE_HOLD', 'GATE_1_EPISODE']);
    expect(cards[0]!.sentence).toBe('Writing the stories keeps stopping with the same error, so it is not tried again on its own.');
    expect(attention).toEqual({ count: 2, productions: 0, running: 0, serverNow: CTX.now });
  });
  it('a finished episode at Gate 2 (V5): one card, ready to watch, opening its page; the badge counts it; a hold with choices comes first', () => {
    const ready = episodeCard(episode({ status: 'AWAITING_APPROVAL', statusAt: ago(12) }));
    expect(ready).toEqual({
      id: `GATE_2_EPISODE:${ID}`,
      kind: 'GATE_2_EPISODE',
      group: 'DECISION',
      subject: { type: 'PRODUCTION', id: ID, title: 'Fixes that backfired', href: `/episodes/${ID}` },
      production: { kind: 'EPISODE', id: ID, slug: `episode-${ID}`, title: 'Fixes that backfired', href: `/episodes/${ID}` },
      episode: { id: ID, title: 'Fixes that backfired', href: `/episodes/${ID}` },
      channel: { id: 'c1', slug: 'say-what', name: 'Say What?' },
      label: 'A finished episode: watch it',
      sentence: 'Your episode is ready to watch',
      detail: null,
      since: ago(12),
      code: null,
      actions: [link('WATCH_VIDEO', 'Watch and approve', `/episodes/${ID}`)],
      mock: false,
    });
    // Plain words: no status names, codes or gate numbers.
    expect(`${ready!.label} ${ready!.sentence}`).not.toMatch(/AWAITING|APPROVAL|Gate|GATE/);
    // Approved (uploading) or published: nothing waits on the owner.
    expect(episodeCard(episode({ status: 'APPROVED' }))).toBeNull();
    expect(episodeCard(episode({ status: 'PUBLISHED' }))).toBeNull();
    // A hold with choices on it is answered first; one without choices does not hide the card.
    expect(episodeCard(episode({ ...namedHold(), status: 'AWAITING_APPROVAL' }))).toMatchObject({ kind: 'EPISODE_HOLD' });
    expect(episodeCard(episode({ status: 'AWAITING_APPROVAL', holdReason: 'job-failed: stopped', heldAt: ago(3) }))).toMatchObject({ kind: 'GATE_2_EPISODE' });
    const { cards, attention } = deriveAttention({ serverNow: CTX.now, films: [], ideas: [], connections: [], episodes: [episode({ status: 'AWAITING_APPROVAL' }), episode({ id: 'e2', status: 'APPROVED' })], home: HOME });
    expect(cards.map((c) => c.kind)).toEqual(['GATE_2_EPISODE']);
    expect(attention.count).toBe(1);
  });
});

describe('KI-976: what waits inside an open episode', () => {
  const ID = '0190a5a4-0000-7000-8000-000000000001';
  const channel = { id: 'c1', slug: 'say-what', name: 'Say What?' };
  const href = `/episodes/${ID}`;
  const quiet = { running: false, queued: false };
  const step: EpisodeNeedView = { kind: 'STEP', title: '“The Edict”: approve its script', detail: null, story: 2, href: '/projects/p2/script', action: 'Open the script', since: ago(40), projectId: 'p2', card: 'STAGE_GATE' };
  const failed: EpisodeNeedView = { kind: 'STEP', title: '“Stone Money”: try its animation again', detail: 'Rendering “Stone Money” stopped with an error.', story: 3, href: '/projects/p3/animation#open-render', action: 'Open the animation', since: ago(5), projectId: 'p3', card: 'RENDER_FAILED' };
  const names: EpisodeNeedView = { kind: 'NAMES', title: 'Check how 1 name is said in “The Edict”', detail: 'Wipperzeit', story: 2, href: '/projects/p2/voice?tab=pronunciation', action: 'Check the names', since: null, projectId: 'p2', card: 'EPISODE_PRONUNCIATION' };
  const hold: EpisodeNeedView = { kind: 'HOLD', title: 'The episode is on hold', detail: 'Keep it or replace it.', story: null, href: null, action: 'Answer', since: ago(9) };

  type Said = Partial<Omit<OpenEpisode, 'progress'>> & { needsYou?: EpisodeNeedView[]; activity?: { running: boolean; queued: boolean }; tone?: 'NOW' | 'YOU' | 'WAITING'; sentence?: string; paused?: 'PAUSED' | 'ARCHIVED' };
  const open = ({ needsYou = [], activity = quiet, tone = 'WAITING', sentence = 'Waiting: the next step is not running yet', paused, ...o }: Said = {}): OpenEpisode => ({
    id: ID, channel, status: 'NARRATING', title: 'Fixes that backfired', hold: null, href, since: ago(600), mock: false, ...o,
    progress: { now: { tone, sentence, more: null }, needsYou, stories: [], storiesLine: null, activity, channelNote: paused ? { kind: paused, sentence: '', href: '', link: '' } : null },
  });
  const queue = (episodes: OpenEpisode[], o: { own?: AttentionEpisode[]; unread?: OpenEpisodes['unread'] } = {}) =>
    deriveAttention({ serverNow: CTX.now, films: [], ideas: [], connections: [], home: HOME, episodes: o.own ?? [], open: { read: episodes, unread: o.unread ?? [] } });
  const held = (o: Partial<AttentionEpisode> = {}): AttentionEpisode => ({
    id: ID, title: 'Fixes that backfired', status: 'NARRATING', frameProjectId: 'f', holdReason: 'job-failed: Stopped.', heldAt: ago(9), titles: {}, named: [], findingMore: false, statusAt: ago(30), channel, channelStatus: 'ACTIVE', mock: false,
    escalation: { kind: 'job-failed', code: 'x', message: 'Stopped.', choices: [{ action: 'CONTINUE', label: 'Go on' }] }, ...o,
  });

  it('a story’s step is a card in its page’s own words, with its page’s link, since the step has waited; the badge counts it', () => {
    const { cards, attention } = queue([open({ needsYou: [step], tone: 'YOU' })]);
    expect(cards).toEqual([
      {
        id: 'STAGE_GATE:p2', kind: 'STAGE_GATE', group: 'DECISION', label: ATTENTION_WORDS.kinds.STAGE_GATE, sentence: step.title, detail: null, since: ago(40), code: null, mock: false, channel,
        subject: { type: 'PRODUCTION', id: ID, title: 'Fixes that backfired', href },
        production: { kind: 'EPISODE', id: ID, slug: `episode-${ID}`, title: 'Fixes that backfired', href },
        episode: { id: ID, title: 'Fixes that backfired', href },
        actions: [link('OPEN', 'Open the script', '/projects/p2/script')],
      },
    ]);
    expect(attention).toEqual({ count: 1, productions: 0, running: 0, serverNow: CTX.now });
  });

  it('a failed step leads under Failed; names to check are passed to the owner; a wait with no time of its own counts since the episode’s', () => {
    const { cards } = queue([open({ needsYou: [names, step, failed] })]);
    expect(cards.map((c) => [c.id, c.group, c.since])).toEqual([
      ['RENDER_FAILED:p3', 'FAILED', ago(5)],
      ['EPISODE_PRONUNCIATION:p2', 'ESCALATED', ago(600)],
      ['STAGE_GATE:p2', 'DECISION', ago(40)],
    ]);
    // Two stories at the same gate are two cards.
    expect(queue([open({ needsYou: [step, { ...step, story: 4, projectId: 'p4' }] })]).cards.map((c) => c.id)).toEqual(['STAGE_GATE:p2', 'STAGE_GATE:p4']);
  });

  it('a hold and a gate keep the one card they have, in the page’s sentence for the hold; the hold is not counted again', () => {
    const { cards } = queue([open({ needsYou: [hold, step], hold: { sentence: 'Going on may spend $1.20 of the $40 left.', at: ago(9) } })], { own: [held()] });
    expect(cards.map((c) => [c.id, c.sentence])).toEqual([
      [`EPISODE_HOLD:${ID}`, 'Going on may spend $1.20 of the $40 left.'],
      ['STAGE_GATE:p2', step.title],
    ]);
    const gate: EpisodeNeedView = { ...hold, kind: 'GATE_2', title: 'Watch it and approve it' };
    expect(queue([open({ status: 'AWAITING_APPROVAL', needsYou: [gate] })], { own: [held({ status: 'AWAITING_APPROVAL', holdReason: null, escalation: null })] }).cards.map((c) => c.kind)).toEqual(['GATE_2_EPISODE']);
  });

  it('a hold that made no card of its own (it offers no choice) is said as its page says it, never left out', () => {
    const { cards } = queue([open({ needsYou: [hold] })], { own: [held({ escalation: null })] });
    expect(cards.map((c) => [c.id, c.sentence, c.actions[0]!.href])).toEqual([[`EPISODE_HOLD:${ID}`, 'Keep it or replace it.', href]]);
  });

  it('the four empty and moving states: a step waits, something runs, both, neither', () => {
    const at = (o: Parameters<typeof open>[0]) => queue([open(o)]).attention;
    expect(at({ needsYou: [step] })).toMatchObject({ count: 1, running: 0 });
    expect(at({ tone: 'NOW', activity: { running: true, queued: false } })).toMatchObject({ count: 0, running: 1 });
    expect(at({ needsYou: [step], tone: 'YOU', activity: { running: true, queued: false } })).toMatchObject({ count: 1, running: 1 });
    expect(at({})).toEqual({ count: 0, productions: 0, running: 0, serverNow: CTX.now });
    // Waiting for a worker, or the Judge at work with no job: an open episode is one production, however many stories move.
    expect(at({ activity: { running: false, queued: true } }).running).toBe(1);
    expect(at({ tone: 'NOW' }).running).toBe(1);
    // In a paused channel no worker takes what waits, so nothing runs until it is resumed; what already runs finishes.
    const paused = 'PAUSED';
    expect(at({ activity: { running: false, queued: true }, paused })).toMatchObject({ count: 0, running: 0 });
    expect(at({ activity: { running: true, queued: true }, paused }).running).toBe(1);
  });

  it('what no card says (a paused channel’s stories) is named by its page’s sentence, so nothing says that nothing waits', () => {
    const sentence = 'Say What? is paused: this episode goes on when you resume it.';
    const paused = queue([open({ needsYou: [step], paused: 'PAUSED', sentence })]);
    expect(paused.cards).toEqual([]);
    expect(paused.attention.episodes).toEqual([{ id: ID, title: 'Fixes that backfired', href, sentence }]);
    // An archived channel's episodes are over for Home.
    expect(queue([open({ needsYou: [step], paused: 'ARCHIVED' })])).toEqual({ cards: [], attention: { count: 0, productions: 0, running: 0, serverNow: CTX.now } });
  });

  it('an episode that could not be read is a card that says so and links to it: the count is never nought', () => {
    const { cards, attention } = queue([], { unread: [{ id: ID, title: 'Fixes that backfired', href, channel }] });
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ kind: 'EPISODE_UNREAD', group: 'FAILED', label: 'Could not be read', sentence: ATTENTION_WORDS.sentences.EPISODE_UNREAD, since: CTX.now, actions: [link('OPEN', 'Open the episode', href)] });
    expect(attention.count).toBe(1);
  });

  it('PUBLISH-2: an approved episode’s failed upload is one card, in its page’s words; no other upload makes one', () => {
    const upload = { status: 'FAILED' as const, sentence: 'The upload did not go through', detail: 'Approve it again to try once more.', at: ago(3) };
    const { cards } = queue([open({ status: 'APPROVED', upload })]);
    expect(cards.map((c) => [c.id, c.group, c.sentence, c.detail, c.since, c.actions[0]!.href])).toEqual([[`UPLOAD_FAILED:${ID}`, 'FAILED', upload.sentence, upload.detail, ago(3), href]]);
    for (const status of ['SCHEDULED', 'UPLOADING', 'WAITING', 'PUBLISHED'] as const) expect(queue([open({ status: 'APPROVED', upload: { ...upload, status } })]).cards).toEqual([]);
  });
});
