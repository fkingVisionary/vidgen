import { createHash } from 'node:crypto';
import type { ChannelProfile } from '@docengine/core';
import type { StageContext } from '@docengine/pipeline';
import { ProviderError, type ObjectGenerationRequest } from '@docengine/providers';
import type { ContactSheet, FrameSample } from '@docengine/render';
import { describe, expect, it } from 'vitest';
import {
  CAPTIONS_BRAND_RULE,
  DEFAULT_MAX_REVIEW_COST_USD,
  EPISODE_QA_NARRATOR_PROMPT_VERSION,
  EPISODE_QA_PROMPT_VERSION,
  EPISODE_QA_TASK,
  MAX_REVIEW_FRAMES,
  MAX_REVIEW_SHEETS,
  NARRATOR_BRAND_RULE,
  REVIEW_MAX_TOKENS,
  SHEETS_PER_CALL,
  VisionReviewOutput,
  brandRulesOf,
  capReviewFrames,
  episodeQaPromptVersion,
  fitReviewFrames,
  framesToReview,
  placeFinding,
  reviewCallTokens,
  reviewEstimateUsd,
  reviewFrames,
  reviewPrompt,
  reviewSystemPrompt,
  segmentMapOf,
  type KeptAnswers,
  type ReviewBudget,
  type ReviewFrame,
} from './vision-review.ts';

const profile = (presenter: { name: string; aliases: string[]; look: string | null } | null) => ({ identity: { presenter: presenter && { castKey: 'presenter', ...presenter } }, visual: { medium: 'flat 2D cartoon' } }) as unknown as Pick<ChannelProfile, 'identity' | 'visual'>;

const frame = (segmentKey: string, atMs: number, transcript = `words at ${atMs}`): ReviewFrame => {
  const sample: FrameSample = { segmentKey, kind: 'third', frame: Math.round((atMs * 30) / 1000), atMs, seekSec: atMs / 1000 };
  const s = Math.floor(atMs / 1000);
  return { sample, label: `${segmentKey} @ ${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`, transcript };
};
const frames = [frame('INTRO', 10_033), frame('S1', 20_300), frame('S1', 81_000), frame('T1', 27_933), frame('S2', 37_200)];
const sheet = (labels: string[]): ContactSheet => ({ image: new Uint8Array([0xff, 0xd8, labels.length]), width: 960, height: 600, labels });
const sheets = [sheet([frames[0]!.label, frames[1]!.label]), sheet([frames[2]!.label]), sheet([frames[3]!.label]), sheet([frames[4]!.label])];

/** A stage context whose AI answers with `answer` per call (1-based), through a ledger that records the requests. */
function contextOf(answer: (call: number, req: ObjectGenerationRequest<unknown>) => VisionReviewOutput, o: { aborted?: boolean } = {}) {
  const controller = new AbortController();
  if (o.aborted) controller.abort();
  const requests: ObjectGenerationRequest<unknown>[] = [];
  const ledger: unknown[] = [];
  const ctx = {
    signal: controller.signal,
    providers: {
      ai: {
        generateObject: async (req: ObjectGenerationRequest<unknown>) => {
          requests.push(req);
          return { object: VisionReviewOutput.parse(answer(requests.length, req)), meta: { provider: 'mock', mock: true, usage: [] } };
        },
      },
    },
    callProvider: async (slot: string, operation: string, fn: () => Promise<unknown>, opts?: { request?: unknown }) => {
      ledger.push({ slot, operation, request: opts?.request });
      return fn();
    },
  } as unknown as StageContext;
  return { ctx, requests, ledger };
}

/**
 * A ceiling the review's calls are held to: each call estimated at `perCall` (null: the model has no price). What the
 * job has spent is `spent` plus `perCall` for each call a test counts in `made` (the ledger, in the stage).
 */
function budgetOf(o: { perCall?: number | null; ceilingUsd?: number; spent?: number; booked?: number; project?: { capUsd: number; spent: number } } = {}) {
  const asked: { input: number; output: number }[] = [];
  const made = { n: 0 };
  const perCall = o.perCall === undefined ? 0.1 : o.perCall;
  // What a call made is booked at (default: its estimate).
  const booked = o.booked ?? perCall ?? 0;
  const budget: ReviewBudget = {
    ceilingUsd: o.ceilingUsd ?? DEFAULT_MAX_REVIEW_COST_USD,
    spentUsd: async () => (o.spent ?? 0) + made.n * booked,
    estimateUsd: (tokens) => {
      asked.push(tokens);
      return perCall;
    },
    ...(o.project ? { project: { capUsd: o.project.capUsd, spentUsd: async () => o.project!.spent + made.n * booked } } : {}),
  };
  return { budget, asked, made };
}

const review = (ctx: StageContext, retry = false, b = budgetOf(), over: { sheets?: ContactSheet[]; frames?: ReviewFrame[]; narrator?: boolean; kept?: KeptAnswers } = {}) =>
  reviewFrames(ctx, {
    ...(over.narrator !== undefined ? { narrator: over.narrator } : {}),
    qaModel: 'test-qa-model',
    sheets: over.sheets ?? sheets,
    frames: over.frames ?? frames,
    segmentMap: ['INTRO (intro) 00:07–00:14'],
    claims: ['S1 C001: a claim'],
    brandRules: ['Illustrated only.'],
    segmentKeys: new Set(['INTRO', 'S1', 'T1', 'S2']),
    retry,
    ...(over.kept ? { kept: over.kept } : {}),
    budget: b.budget,
  });

describe('the frame-sample vision review', () => {
  it('states the brand rules from the profile', () => {
    const rules = brandRulesOf(profile({ name: 'Telly', aliases: ['the mascot'], look: 'a yellow television head' }));
    expect(rules[0]).toBe('Illustrated only: every picture is flat 2D cartoon. Nothing photographic: no photoreal backgrounds, people, objects or textures.');
    expect(rules).toContain('The presenter, Telly (also the mascot), is always on model: a yellow television head.');
    expect(rules).toContain('The presenter never stands on a photograph or a photoreal background.');
    // A channel without a presenter has no presenter rules.
    expect(brandRulesOf(profile(null)).some((r) => r.includes('presenter'))).toBe(false);
    expect(reviewSystemPrompt(rules)).toContain('- Illustrated only: every picture is flat 2D cartoon.');
  });

  it('holds burned-in captions to the words spoken for a channel with a caption look (SW-041), and only then', () => {
    const plain = profile(null) as unknown as { identity: unknown; visual: Record<string, unknown> };
    const captioned = { ...plain, visual: { ...plain.visual, captionLook: { font: 'Montserrat ExtraBold' } } } as unknown as Pick<ChannelProfile, 'identity' | 'visual'>;
    expect(brandRulesOf(captioned)).toEqual([...brandRulesOf(profile(null)), CAPTIONS_BRAND_RULE]);
    expect(brandRulesOf(profile(null))).not.toContain(CAPTIONS_BRAND_RULE);
    const off = { ...captioned, visual: { ...captioned.visual, burnInCaptions: false } } as unknown as Pick<ChannelProfile, 'identity' | 'visual'>;
    expect(brandRulesOf(off)).toEqual(brandRulesOf(profile(null)));
  });

  it("sends the sheets three to a call, each frame's label with the words spoken there, on the QA model", async () => {
    const { ctx, requests, ledger } = contextOf(() => ({ findings: [] }));
    const out = await review(ctx);
    expect(out).toEqual({ status: 'done', findings: [], calls: 2, sheets: 4, frames: 5, failures: [], estimatedUsd: 0.2, budget: false });
    expect(SHEETS_PER_CALL).toBe(3);
    expect(requests.map((r) => r.messages[0]!.images!.map((i) => [i.mimeType, i.label]))).toEqual([
      [
        ['image/jpeg', 'SHEET 1'],
        ['image/jpeg', 'SHEET 2'],
        ['image/jpeg', 'SHEET 3'],
      ],
      [['image/jpeg', 'SHEET 1']],
    ]);
    expect(requests.every((r) => r.task === EPISODE_QA_TASK && r.model === 'test-qa-model' && r.system?.includes('Illustrated only.'))).toBe(true);
    expect(requests[0]!.messages[0]!.content).toBe(
      reviewPrompt({ segmentMap: ['INTRO (intro) 00:07–00:14'], claims: ['S1 C001: a claim'], frames, sheetLabels: [sheets[0]!.labels, sheets[1]!.labels, sheets[2]!.labels] }),
    );
    expect(requests[0]!.messages[0]!.content).toContain(`Sheet 1 shows, left to right and top to bottom:\n- INTRO @ 00:10: "words at 10033"\n- S1 @ 00:20: "words at 20300"`);
    expect(requests[1]!.messages[0]!.content).toContain(`Sheet 1 shows, left to right and top to bottom:\n- S2 @ 00:37: "words at 37200"`);
    expect(ledger).toEqual([
      { slot: 'ai', operation: 'generateObject', request: { task: EPISODE_QA_TASK, promptVersion: 1, sheets: 3, frames: 4, model: 'test-qa-model', estimatedUsd: 0.1 } },
      { slot: 'ai', operation: 'generateObject', request: { task: EPISODE_QA_TASK, promptVersion: 1, sheets: 1, frames: 1, model: 'test-qa-model', estimatedUsd: 0.1 } },
    ]);
    expect(requests.every((r) => r.maxTokens === REVIEW_MAX_TOKENS)).toBe(true);
  });

  it('places each finding at its frame, leniently, and blocks only on a brand kind at severity blocking', async () => {
    const { ctx } = contextOf((call) =>
      call === 1
        ? {
            findings: [
              { frame: 'S1 @ 01:21', kind: 'off-model-mascot', severity: 'blocking', detail: 'blue casing' },
              { frame: 'T1 @ 00:27', kind: 'continuity', severity: 'blocking', detail: 'jump' },
              { frame: 'S1 @ 00:55', kind: 'photoreal', severity: 'warning', detail: 'a texture' },
              // A label with something after it, or written without its spaces, is still its frame.
              { frame: 'S1 @ 00:20 (top left)', kind: 'photoreal', severity: 'blocking', detail: 'a photograph' },
            ],
          }
        : {
            findings: [
              { frame: 'S2@00:37', kind: 'off-model-mascot', severity: 'blocking', detail: 'wrong face' },
              { frame: 'S9 @ 00:01', kind: 'text-artifact', severity: 'warning', detail: 'nowhere' },
            ],
          },
    );
    const out = await review(ctx);
    expect(out.status).toBe('done');
    expect(out.findings.map((f) => [f.frame, f.blocks, f.segmentKey ?? null, f.atMs ?? null])).toEqual([
      ['S1 @ 01:21', true, 'S1', 81_000],
      ['T1 @ 00:27', false, 'T1', 27_933],
      // A label the sheets do not show is placed by the segment and time it names.
      ['S1 @ 00:55', false, 'S1', 55_000],
      ['S1 @ 00:20 (top left)', true, 'S1', 20_300],
      ['S2@00:37', true, 'S2', 37_200],
      // A segment the episode does not have is not placed at all: a warning stays one.
      ['S9 @ 00:01', false, null, null],
    ]);
  });

  it('reads a frame label by its leading "<segment> @ mm:ss", whatever follows', () => {
    const keys = new Set(['INTRO', 'S1', 'S2']);
    expect(placeFinding(' INTRO @ 00:10 ', frames, keys)).toEqual({ segmentKey: 'INTRO', atMs: 10_033 });
    expect(placeFinding('S2 @ 00:37 (top left)', frames, keys)).toEqual({ segmentKey: 'S2', atMs: 37_200 });
    expect(placeFinding('S2@00:37', frames, keys)).toEqual({ segmentKey: 'S2', atMs: 37_200 });
    expect(placeFinding('S2 @ 0:37, the second frame', frames, keys)).toEqual({ segmentKey: 'S2', atMs: 37_200 });
    // No sampled frame has that label: the segment and the time it names.
    expect(placeFinding('S2 @ 03:20: the sign', frames, keys)).toEqual({ segmentKey: 'S2', atMs: 200_000 });
    // Not a label, a segment the episode does not have, a time that is not one: not placed.
    expect(placeFinding('the third frame', frames, keys)).toEqual({});
    expect(placeFinding('sheet 2, S2 @ 00:37', frames, keys)).toEqual({});
    expect(placeFinding('S9 @ 00:01', frames, keys)).toEqual({});
    expect(placeFinding('S2 @ 00:375', frames, keys)).toEqual({});
  });

  it('counts a blocking finding it cannot place as no answer: the review is failed, so it is made again and never lent', async () => {
    const { ctx, requests } = contextOf(() => ({
      findings: [
        { frame: 'the second frame of sheet 2', kind: 'photoreal', severity: 'blocking', detail: 'a photograph' },
        { frame: 'S1 @ 00:20', kind: 'text-artifact', severity: 'warning', detail: 'garbled' },
      ],
    }));
    const out = await review(ctx);
    // The review stops there: the next call is not made.
    expect(requests).toHaveLength(1);
    expect(out).toMatchObject({ status: 'failed', calls: 1, failures: ['call 1 (sheets 1–3): 1 blocking finding(s) name a frame the episode does not have ("the second frame of sheet 2")'] });
    expect(out.findings.map((f) => [f.frame, f.blocks, f.segmentKey ?? null])).toEqual([
      ['the second frame of sheet 2', true, null],
      ['S1 @ 00:20', false, 'S1'],
    ]);
  });

  it('fails closed and stops at the first call that does not answer: nothing more is paid for a review that will be made again', async () => {
    const { ctx, requests } = contextOf((call) => {
      if (call === 1) throw new ProviderError('mock', 'The answer did not fit the schema', false);
      return { findings: [] };
    });
    const out = await review(ctx);
    expect(requests).toHaveLength(1);
    expect(out).toEqual({ status: 'failed', findings: [], calls: 1, sheets: 4, frames: 5, failures: ['call 1 (sheets 1–3): [mock] The answer did not fit the schema'], estimatedUsd: 0.1, budget: false });

    // A later call that fails keeps what the earlier ones found.
    const second = contextOf((call) => {
      if (call === 2) throw new ProviderError('mock', 'refused', false);
      return { findings: [{ frame: 'S1 @ 00:20', kind: 'photoreal', severity: 'blocking', detail: 'a photograph' }] };
    });
    const late = await review(second.ctx);
    expect(late).toMatchObject({ status: 'failed', calls: 2, failures: ['call 2 (sheets 4–4): [mock] refused'] });
    expect(late.findings.map((f) => [f.frame, f.blocks])).toEqual([['S1 @ 00:20', true]]);
  });

  it("leaves a retryable failure to the job while it can retry, and fails closed on the job's last attempt", async () => {
    const overloaded = () => contextOf(() => {
      throw new ProviderError('mock', 'overloaded', true);
    });
    await expect(review(overloaded().ctx, true)).rejects.toThrow('overloaded');
    const last = overloaded();
    expect(await review(last.ctx, false)).toMatchObject({ status: 'failed', calls: 1, failures: ['call 1 (sheets 1–3): [mock] overloaded'] });
    expect(last.requests).toHaveLength(1);
  });

  it('keeps each answer for the next try of the job, which asks only for the rest, and pays for no sheet twice (KI-969)', async () => {
    const answers = new Map<string, VisionReviewOutput>();
    const kept: KeptAnswers = { of: (key) => answers.get(key), keep: async (key, answer) => void answers.set(key, answer) };
    const seen = { frame: frames[0]!.label, kind: 'other' as const, severity: 'warning' as const, detail: 'A stray line.' };
    const first = contextOf((call) => {
      if (call === 2) throw new ProviderError('test', 'HTTP 529: Overloaded', true, { status: 529 });
      return { findings: [seen] };
    });
    await expect(review(first.ctx, true, budgetOf(), { kept })).rejects.toThrow('Overloaded');
    expect(first.requests).toHaveLength(2);
    expect(answers.size).toBe(1);
    // The next try, with room for the one call left and no more: the review is whole, the first answer in it.
    const next = contextOf(() => ({ findings: [] }));
    const out = await review(next.ctx, true, budgetOf({ ceilingUsd: 0.35, spent: 0.25 }), { kept });
    expect(next.requests).toHaveLength(1);
    expect(next.requests[0]!.messages[0]!.content).toContain('S2 @');
    expect(out).toMatchObject({ status: 'done', calls: 2, sheets: 4, estimatedUsd: 0.2, failures: [] });
    expect(out.findings).toEqual([expect.objectContaining({ detail: 'A stray line.', segmentKey: 'INTRO', blocks: false })]);
    // Asked of another model, or of other frames, it is another question.
    const other = contextOf(() => ({ findings: [] }));
    await review(other.ctx, true, budgetOf(), { kept, narrator: true });
    expect(other.requests).toHaveLength(2);
  });

  it('never keeps an answer that names a frame the episode does not have: the next review looks again', async () => {
    const answers: string[] = [];
    const kept: KeptAnswers = { of: () => undefined, keep: async (key) => void answers.push(key) };
    const lost = { frame: 'sheet two', kind: 'photoreal' as const, severity: 'blocking' as const, detail: 'A photograph.' };
    expect(await review(contextOf(() => ({ findings: [lost] })).ctx, false, budgetOf(), { kept })).toMatchObject({ status: 'failed' });
    expect(answers).toEqual([]);
  });

  it('looks at the frames an earlier try chose while the rest of their review fits, else chooses anew (KI-969)', () => {
    const all = Array.from({ length: 400 }, (_, i) => i);
    const before = { frames: [1, 40, 398], forPrice: 5 };
    expect(framesToReview(all, 432, before, () => true)).toEqual({ kept: [1, 40, 398], leftOut: 397, forPrice: 5 });
    expect(framesToReview(all, 432, null, () => true)).toEqual({ kept: all, leftOut: 0, forPrice: 0 });
    // It no longer fits, or it is not of these frames.
    expect(framesToReview(all, 36, before, (kept) => kept.length > 3).kept).toHaveLength(36);
    expect(framesToReview(all.slice(0, 50), 432, before, () => true).kept).toHaveLength(50);
  });

  it('makes no call it cannot price: the review is failed, and says the reviewer could not be priced', async () => {
    const { ctx, requests, ledger } = contextOf(() => ({ findings: [] }));
    const out = await review(ctx, false, budgetOf({ perCall: null }));
    expect(requests).toHaveLength(0);
    expect(ledger).toHaveLength(0);
    expect(out).toEqual({
      status: 'failed',
      findings: [],
      calls: 0,
      sheets: 4,
      frames: 5,
      failures: ['the reviewer could not be priced: test-qa-model has no price with the AI provider, and a call that cannot be priced is never made (call 1 (sheets 1–3) was not made)'],
      estimatedUsd: 0,
      budget: true,
    });
  });

  it('estimates each call before it is made and makes none that would pass the ceiling', async () => {
    // Each call is estimated from its own sheets, its prompt and the answer's limit.
    const priced = budgetOf();
    const all = contextOf(() => ({ findings: [] }));
    await review(all.ctx, false, priced);
    const system = reviewSystemPrompt(['Illustrated only.']);
    expect(priced.asked).toEqual(all.requests.map((r, i) => reviewCallTokens(i === 0 ? sheets.slice(0, 3) : sheets.slice(3), system.length + r.messages[0]!.content.length)));
    expect(reviewCallTokens([{ width: 1920, height: 1600 }, { width: 1920, height: 1600 }], 3001)).toEqual({ input: 2 * 4096 + 1001, output: REVIEW_MAX_TOKENS });

    // A ceiling with room for one call of the two: the review is not started, so nothing is paid for a review that could not be finished.
    const tight = budgetOf({ ceilingUsd: 0.15 });
    const { ctx, requests, ledger } = contextOf(() => {
      tight.made.n++;
      return { findings: [] };
    });
    const out = await review(ctx, false, tight);
    expect(requests).toHaveLength(0);
    expect(ledger).toHaveLength(0);
    expect(out).toMatchObject({ status: 'failed', budget: true, calls: 0, estimatedUsd: 0, findings: [], failures: ['the review was not started: its 2 call(s) are estimated at $0.20 together, and this QA has spent $0.0000 of the $0.15 its review may cost'] });
    // Both calls were estimated before that.
    expect(tight.asked).toHaveLength(2);

    // What an earlier attempt of the job spent counts.
    const spent = contextOf(() => ({ findings: [] }));
    const none = await review(spent.ctx, false, budgetOf({ spent: 0.85 }));
    expect(spent.requests).toHaveLength(0);
    expect(none).toMatchObject({ status: 'failed', budget: true, calls: 0, estimatedUsd: 0, failures: ['the review was not started: its 2 call(s) are estimated at $0.20 together, and this QA has spent $0.85 of the $1.00 its review may cost'] });

    // The frame project's cap counts too: everything the project has spent, not this job alone.
    const capped = contextOf(() => ({ findings: [] }));
    const refused = await review(capped.ctx, false, budgetOf({ project: { capUsd: 6, spent: 5.9 } }));
    expect(capped.requests).toHaveLength(0);
    expect(refused).toMatchObject({ status: 'failed', budget: true, calls: 0, failures: ['the review was not started: its 2 call(s) are estimated at $0.20 together, and the frame project has spent $5.90 of its cap of $6.00'] });
    const room = contextOf(() => ({ findings: [] }));
    expect(await review(room.ctx, false, budgetOf({ project: { capUsd: 6, spent: 5.8 } }))).toMatchObject({ status: 'done', budget: false, calls: 2 });

    // Each call is checked again before it is made, against what the ledger holds by then: a first call booked above its estimate stops the second.
    const dear = budgetOf({ ceilingUsd: 0.25, booked: 0.2 });
    const late = contextOf(() => {
      dear.made.n++;
      return { findings: [{ frame: 'S1 @ 00:20', kind: 'continuity', severity: 'warning', detail: 'a jump' }] };
    });
    const stopped = await review(late.ctx, false, dear);
    expect(late.requests).toHaveLength(1);
    expect(stopped).toMatchObject({ status: 'failed', budget: true, calls: 1, estimatedUsd: 0.1, failures: ['call 2 (sheets 4–4) was not made: it is estimated at $0.10, and this QA has spent $0.20 of the $0.25 its review may cost'] });
    expect(stopped.findings).toHaveLength(1);
  });

  it('does not pass a master it could not look at', async () => {
    const { ctx, requests } = contextOf(() => ({ findings: [] }));
    for (const nothing of [{ sheets: [] }, { frames: [] }]) {
      expect(await review(ctx, false, budgetOf(), nothing)).toMatchObject({ status: 'failed', calls: 0, failures: ['no frame of the master could be sampled, so nothing was looked at'] });
    }
    expect(requests).toHaveLength(0);
  });

  it('caps the frames it looks at, sampled evenly across the cut, and counts what it leaves out', () => {
    expect([MAX_REVIEW_SHEETS, MAX_REVIEW_FRAMES]).toEqual([36, 432]);
    const all = Array.from({ length: 10 }, (_, i) => i);
    expect(capReviewFrames(all, 10)).toEqual({ kept: all, leftOut: 0 });
    expect(capReviewFrames(all, 4)).toEqual({ kept: [1, 3, 6, 8], leftOut: 6 });
    // In order, from the whole cut, none twice.
    const long = Array.from({ length: 1000 }, (_, i) => i);
    const { kept, leftOut } = capReviewFrames(long);
    expect([kept.length, leftOut, new Set(kept).size]).toEqual([432, 568, 432]);
    expect(kept.every((x, i) => i === 0 || x > kept[i - 1]!)).toBe(true);
    expect([kept[0], kept.at(-1)]).toEqual([1, 998]);
  });

  it('fits the frames to what the review may cost: a call fewer at a time, evenly across the cut, one call at the least', () => {
    const all = Array.from({ length: 400 }, (_, i) => i);
    // Everything fits: the cap alone decides.
    expect(fitReviewFrames(all, 432, () => true)).toEqual({ kept: all, leftOut: 0, forPrice: 0 });
    // Room for three calls (36 frames each) of the twelve the cut would take.
    const three = fitReviewFrames(all, 432, (kept) => kept.length <= 3 * 36);
    expect([three.kept.length, three.leftOut, three.forPrice]).toEqual([108, 292, 292]);
    expect(three.kept.every((x, i) => i === 0 || x > three.kept[i - 1]!)).toBe(true);
    expect([three.kept[0], three.kept.at(-1)]).toEqual([1, 398]);
    // Nothing fits: one call's frames are kept, and the review refuses itself with its reason.
    const none = fitReviewFrames(all, 432, () => false);
    expect([none.kept.length, none.leftOut, none.forPrice]).toEqual([36, 364, 364]);
    // A cut of one call or less is never cut for its price.
    expect(fitReviewFrames(all.slice(0, 30), 432, () => false)).toEqual({ kept: all.slice(0, 30), leftOut: 0, forPrice: 0 });
    // What the cap leaves out is counted apart from what the price does.
    const long = Array.from({ length: 1000 }, (_, i) => i);
    expect(fitReviewFrames(long, 432, (kept) => kept.length <= 72)).toMatchObject({ leftOut: 928, forPrice: 360 });
  });

  it('estimates a review before a sheet is drawn at what its calls will be estimated at', async () => {
    // 40 frames: three full sheets of 12 (one call) and a sheet of 4, two rows high (a second call).
    const many = Array.from({ length: 40 }, (_, i) => frame(i < 20 ? 'S1' : 'S2', 20_000 * (i + 1)));
    const drawn = [0, 12, 24, 36].map((first): ContactSheet => {
      const group = many.slice(first, first + 12);
      return { image: new Uint8Array([0xff, 0xd8]), width: 1920, height: Math.ceil(group.length / 3) * 400, labels: group.map((f) => f.label) };
    });
    // A price that moves with the tokens, so a sheet's size and a prompt's length both count.
    const perToken = (tokens: { input: number; output: number }) => (tokens.input + 5 * tokens.output) / 1e6;
    const asked: number[] = [];
    const budget: ReviewBudget = { ceilingUsd: 100, spentUsd: async () => 0, estimateUsd: (tokens) => (asked.push(perToken(tokens)), perToken(tokens)) };
    const { ctx, requests } = contextOf(() => ({ findings: [] }));
    const out = await reviewFrames(ctx, { qaModel: 'test-qa-model', sheets: drawn, frames: many, segmentMap: ['S1 (story) 00:00–07:00'], claims: ['S1 C001: a claim'], brandRules: ['Illustrated only.'], segmentKeys: new Set(['S1', 'S2']), retry: false, budget });
    expect(requests).toHaveLength(2);
    const before = reviewEstimateUsd({ frames: many, segmentMap: ['S1 (story) 00:00–07:00'], claims: ['S1 C001: a claim'], brandRules: ['Illustrated only.'], estimateUsd: perToken });
    expect(before).toBe(+asked.reduce((n, x) => n + x, 0).toFixed(6));
    expect(before).toBe(out.estimatedUsd);
    // No price: no estimate.
    expect(reviewEstimateUsd({ frames: many, segmentMap: [], claims: [], brandRules: [], estimateUsd: () => null })).toBeNull();
  });

  it("rethrows what is not the reviewer's silence: a defect, or a cancelled job", async () => {
    const defect = contextOf(() => {
      throw new TypeError('x is undefined');
    });
    await expect(review(defect.ctx)).rejects.toThrow(TypeError);
    const cancelled = contextOf(
      () => {
        throw new ProviderError('mock', 'aborted', false);
      },
      { aborted: true },
    );
    await expect(review(cancelled.ctx)).rejects.toThrow('aborted');
  });

  it('maps the segments with their roles, times and story titles', () => {
    expect(
      segmentMapOf(
        [
          { segmentKey: 'COLD_OPEN', role: 'COLD_OPEN', startMs: 0, durationMs: 7900 },
          { segmentKey: 'S1', role: 'STORY', startMs: 7900, durationMs: 300_000 },
        ],
        { S1: 'The Clock That Ran Backwards' },
      ),
    ).toEqual(['COLD_OPEN (cold open) 00:00–00:07', 'S1 (story: "The Clock That Ran Backwards") 00:07–05:07']);
  });
});

describe('the vision review with the narrator on screen (SW-024)', () => {
  const sha = (s: string) => createHash('sha256').update(s).digest('hex');
  const rex = { name: 'Rex', aliases: ['the TV'], look: 'a retro TV with a face' };
  const narrated = (presenter: typeof rex | null) => {
    const p = profile(presenter) as unknown as { identity: unknown; visual: Record<string, unknown> };
    return { ...p, visual: { ...p.visual, narrator: { targetCoverage: 0.75, minCoverage: 0.6, height: 0.42, maxAwayMs: 15_000 } } } as unknown as Pick<ChannelProfile, 'identity' | 'visual'>;
  };

  it('asks a channel without him the prompt it asked before, byte for byte, at version 1', () => {
    const rules = brandRulesOf(profile(rex));
    // Recorded from the code before the narrator (episode-media at be9e8d1): the rules and the whole system prompt.
    expect(sha(JSON.stringify(rules))).toBe('6549903f0249a2226c14e6882610cbbddb5c840c30b4163b57fe26d64737d47a');
    expect(sha(reviewSystemPrompt(rules))).toBe('4897858a6901b13fbd49e0f49506e7f9457b04e6a98c66b00e77ee89812d2fcf');
    expect(reviewSystemPrompt(rules, { narrator: false })).toBe(reviewSystemPrompt(rules));
    expect(rules).not.toContain(NARRATOR_BRAND_RULE);
    expect(episodeQaPromptVersion(false)).toBe(EPISODE_QA_PROMPT_VERSION);
    expect(EPISODE_QA_PROMPT_VERSION).toBe(1);
  });

  it('tells the reviewer he narrates from the corner, and words off-model-mascot for him, at version 2', () => {
    const rules = brandRulesOf(narrated(rex));
    expect(rules).toEqual([...brandRulesOf(profile(rex)).slice(0, 3), NARRATOR_BRAND_RULE, ...brandRulesOf(profile(rex)).slice(3)]);
    expect(NARRATOR_BRAND_RULE).toBe("In story segments and over the cold open's clips the presenter stands small in the bottom-left corner as the narrator; that is intended.");
    const system = reviewSystemPrompt(rules, { narrator: true });
    expect(system).toContain(`- ${NARRATOR_BRAND_RULE}`);
    expect(system).toContain("- off-model-mascot: the presenter is drawn wrongly (shape, colours, face, proportions), mirrored, or covers a story character's face or the words on the picture;");
    expect(system).not.toContain('or appears where it must not');
    // Only the off-model line and the rule differ from the prompt without him.
    const before = reviewSystemPrompt(brandRulesOf(profile(rex))).split('\n');
    const after = system.split('\n');
    expect(after.filter((l) => !before.includes(l))).toEqual([after.find((l) => l.startsWith('- off-model-mascot'))!, `- ${NARRATOR_BRAND_RULE}`]);
    expect(episodeQaPromptVersion(true)).toBe(EPISODE_QA_NARRATOR_PROMPT_VERSION);
    expect(EPISODE_QA_NARRATOR_PROMPT_VERSION).toBe(2);
    // A channel without a presenter has no presenter rules at all (the profile allows the narrator only with one).
    expect(brandRulesOf(narrated(null)).some((r) => r.includes('presenter'))).toBe(false);
  });

  it('sends the narrator prompt and books it at its version; without him, version 1 as before', async () => {
    const withHim = contextOf(() => ({ findings: [] }));
    await review(withHim.ctx, false, budgetOf(), { narrator: true });
    expect(withHim.requests.every((r) => r.system === reviewSystemPrompt(['Illustrated only.'], { narrator: true }))).toBe(true);
    expect(withHim.ledger.map((x) => (x as { request: { promptVersion: number } }).request.promptVersion)).toEqual([2, 2]);
    const without = contextOf(() => ({ findings: [] }));
    await review(without.ctx, false, budgetOf(), { narrator: false });
    expect(without.requests.every((r) => r.system === reviewSystemPrompt(['Illustrated only.']))).toBe(true);
    expect(without.ledger.map((x) => (x as { request: { promptVersion: number } }).request.promptVersion)).toEqual([1, 1]);
  });
});
