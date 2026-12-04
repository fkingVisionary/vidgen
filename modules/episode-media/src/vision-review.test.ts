import type { ChannelProfile } from '@docengine/core';
import type { StageContext } from '@docengine/pipeline';
import { ProviderError, type ObjectGenerationRequest } from '@docengine/providers';
import type { ContactSheet, FrameSample } from '@docengine/render';
import { describe, expect, it } from 'vitest';
import { EPISODE_QA_TASK, SHEETS_PER_CALL, VisionReviewOutput, brandRulesOf, placeFinding, reviewFrames, reviewPrompt, reviewSystemPrompt, segmentMapOf, type ReviewFrame } from './vision-review.ts';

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

const review = (ctx: StageContext, retry = false) =>
  reviewFrames(ctx, { qaModel: 'test-qa-model', sheets, frames, segmentMap: ['INTRO (intro) 00:07–00:14'], claims: ['S1 C001: a claim'], brandRules: ['Illustrated only.'], segmentKeys: new Set(['INTRO', 'S1', 'T1', 'S2']), retry });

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

  it("sends the sheets three to a call, each frame's label with the words spoken there, on the QA model", async () => {
    const { ctx, requests, ledger } = contextOf(() => ({ findings: [] }));
    const out = await review(ctx);
    expect(out).toEqual({ status: 'done', findings: [], calls: 2, sheets: 4, frames: 5, failures: [] });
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
      { slot: 'ai', operation: 'generateObject', request: { task: EPISODE_QA_TASK, promptVersion: 1, sheets: 3, frames: 4, model: 'test-qa-model' } },
      { slot: 'ai', operation: 'generateObject', request: { task: EPISODE_QA_TASK, promptVersion: 1, sheets: 1, frames: 1, model: 'test-qa-model' } },
    ]);
  });

  it('places each finding at its frame, and blocks only on a brand kind at severity blocking', async () => {
    const { ctx } = contextOf((call) =>
      call === 1
        ? {
            findings: [
              { frame: 'S1 @ 01:21', kind: 'off-model-mascot', severity: 'blocking', detail: 'blue casing' },
              { frame: 'T1 @ 00:27', kind: 'continuity', severity: 'blocking', detail: 'jump' },
              { frame: 'S1 @ 00:55', kind: 'photoreal', severity: 'warning', detail: 'a texture' },
            ],
          }
        : { findings: [{ frame: 'S9 @ 00:01', kind: 'photoreal', severity: 'blocking', detail: 'nowhere' }] },
    );
    const out = await review(ctx);
    expect(out.findings.map((f) => [f.frame, f.blocks, f.segmentKey ?? null, f.atMs ?? null])).toEqual([
      ['S1 @ 01:21', true, 'S1', 81_000],
      ['T1 @ 00:27', false, 'T1', 27_933],
      // A label the sheets do not show is placed by the segment and time it names.
      ['S1 @ 00:55', false, 'S1', 55_000],
      // A segment the episode does not have is not placed at all.
      ['S9 @ 00:01', true, null, null],
    ]);
  });

  it('fails closed: a call that does not answer fails the review, and the other calls still count', async () => {
    const { ctx, requests } = contextOf((call) => {
      if (call === 1) throw new ProviderError('mock', 'The answer did not fit the schema', false);
      return { findings: [{ frame: 'S2 @ 00:37', kind: 'photoreal', severity: 'blocking', detail: 'a photograph' }] };
    });
    const out = await review(ctx);
    expect(requests).toHaveLength(2);
    expect(out).toMatchObject({ status: 'failed', calls: 2, failures: ['call 1 (sheets 1–3): [mock] The answer did not fit the schema'] });
    expect(out.findings.map((f) => [f.frame, f.blocks])).toEqual([['S2 @ 00:37', true]]);
  });

  it("leaves a retryable failure to the job while it can retry, and fails closed on the job's last attempt", async () => {
    const overloaded = () => contextOf(() => {
      throw new ProviderError('mock', 'overloaded', true);
    });
    await expect(review(overloaded().ctx, true)).rejects.toThrow('overloaded');
    expect(await review(overloaded().ctx, false)).toMatchObject({ status: 'failed', calls: 2, failures: ['call 1 (sheets 1–3): [mock] overloaded', 'call 2 (sheets 4–4): [mock] overloaded'] });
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
    expect(placeFinding(' INTRO @ 00:10 ', frames, new Set(['INTRO']))).toEqual({ segmentKey: 'INTRO', atMs: 10_033 });
    expect(placeFinding('the third frame', frames, new Set(['INTRO']))).toEqual({});
  });
});
