import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CastLibrary, projectGuide } from '@docengine/animation';
import { CastQaRecord } from '@docengine/core';
import { ProviderError } from '@docengine/providers';
import { afterEach, describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../test/helpers.ts';
import { PRESENTER_SETS, presenterSetSpec } from './presenter-spec.ts';
import { SCRIPTED_QA, ScriptedSetQa, pricedImageProvider, renderFrame, seedEpisodeMedia, type EpisodeMediaFixture, type SetQaAnswer } from './testing.ts';

/**
 * What EPISODE_FRAME_RENDER may spend on a presenter set, against a real
 * database and ffmpeg, on scripted providers that are NOT the mock: a priced
 * image provider (the placeholder painter behind a price list) and a priced
 * vision model that answers the asset QA from a script. Every call has an
 * estimate before it is made and a priced ledger row after; nothing leaves
 * the process.
 *
 * One picture is estimated at $0.003. Its asset QA is estimated at $0.0257
 * (5,700 tokens in at $1 a million, 4,000 out at $5 a million) and booked at
 * $0.006 (the scripted model reports 5,000 in and 200 out).
 */

const db = useTestDatabase();
const CONNECTIVE = ['COLD_OPEN', 'INTRO', 'T1', 'CONCLUSION'];
const STUDIO = PRESENTER_SETS.studio.key;

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

/** A two-story episode ready for its frame render, on a priced image provider and a scripted, priced QA model. */
async function setup(answers: SetQaAnswer[]) {
  const dir = await mkdtemp(join(tmpdir(), 'episode-frame-sets-'));
  dirs.push(dir);
  const seeded = await seedEpisodeMedia(db, { dir });
  const image = pricedImageProvider();
  const qa = new ScriptedSetQa(answers);
  const f: EpisodeMediaFixture = { ...seeded, providers: { ...seeded.providers, image: image.provider, ai: qa } };
  return { f, image, qa };
}

const QA_MODEL = { qaModel: SCRIPTED_QA.model };
const studio = (f: EpisodeMediaFixture) => db.castSet.findUnique({ where: { channelId_key: { channelId: f.frame.channel.channelId, key: STUDIO } } });
const paidCalls = (f: EpisodeMediaFixture) => db.providerCall.count({ where: { projectId: f.frame.frameProjectId, kind: { in: ['IMAGE', 'AI'] }, job: { type: 'EPISODE_FRAME_RENDER' } } });
const attemptsOf = (qa: unknown) => CastQaRecord.parse(qa).attempts.map((a) => a.passed);

describe('EPISODE_FRAME_RENDER: what a presenter set may cost (scripted providers that are not the mock)', () => {
  it('makes no paid call that does not fit its ceilings or has no price, and says what it would have cost', { timeout: 120_000 }, async () => {
    const { f, image, qa } = await setup(['pass']);

    // Over the job's ceiling: a picture is asked for together with its asset QA ($0.003 + $0.0257).
    const over = await renderFrame(db, f, {}, { ...QA_MODEL, maxSetCostUsd: 0.02 }, { maxAttempts: 2 });
    expect(over.status).toBe('FAILED');
    expect(over.attempts).toBe(1); // not retried
    expect(over.error).toContain(`The presenter set ${STUDIO} was not painted: a picture and its asset QA are estimated at $0.0287, and this frame render has spent $0.0000 of the $0.0200 it may spend on presenter sets`);

    // Over what is left of the frame project's cap.
    const capped = await renderFrame(db, f, {}, { ...QA_MODEL, frameCapUsd: () => 0.01 }, { maxAttempts: 2 });
    expect(capped.status).toBe('FAILED');
    expect(capped.attempts).toBe(1);
    expect(capped.error).toContain('a picture and its asset QA are estimated at $0.0287, and the frame project has spent $0.0000 of its cap of $0.0100');

    // A QA model with no price: the picture is not painted either.
    const unpriced = await renderFrame(db, f, {}, { qaModel: 'unlisted-qa-model' }, { maxAttempts: 2 });
    expect(unpriced.status).toBe('FAILED');
    expect(unpriced.attempts).toBe(1);
    expect(unpriced.error).toContain(`its asset QA on unlisted-qa-model has no price with ${SCRIPTED_QA.name}, and a spend that cannot be bounded is never made`);

    // Nothing was asked of either provider, nothing rendered, no set made.
    expect(image.painted()).toBe(0);
    expect(qa.calls).toEqual([]);
    expect(await paidCalls(f)).toBe(0);
    expect(f.renderer.specs).toHaveLength(0);
    expect(await studio(f)).toBeNull();

    // Under the default ceilings: one picture, one asset QA, both priced in the ledger; the set is approved.
    const made = await renderFrame(db, f, {}, QA_MODEL);
    expect(made.status, made.error ?? '').toBe('SUCCEEDED');
    expect(made.result).toMatchObject({ rendered: CONNECTIVE, uncheckedSets: [] });
    expect(image.painted()).toBe(1);
    expect(qa.calls).toEqual([{ task: 'animation.cast-qa', model: SCRIPTED_QA.model, answer: 'pass' }]);
    const ledger = await db.providerCall.findMany({ where: { jobId: made.id }, orderBy: { startedAt: 'asc' }, select: { kind: true, costBasis: true, estimatedCostUsd: true, isMock: true } });
    expect(ledger.map((c) => [c.kind, c.costBasis, Number(c.estimatedCostUsd), c.isMock])).toEqual([
      ['IMAGE', 'ESTIMATED', 0.003, false],
      ['AI', 'ESTIMATED', SCRIPTED_QA.callUsd, false],
    ]);
    expect(await studio(f)).toMatchObject({ status: 'APPROVED' });
  });

  it('does not repaint a DRAFT set: a run that renders nothing spends nothing, and its owed QA is made before anything is rendered with it', { timeout: 150_000 }, async () => {
    const { f, image, qa } = await setup(['down']);

    // The picture is painted, its asset QA does not answer: the set is a DRAFT, used as it stands and reported.
    const first = await renderFrame(db, f, {}, QA_MODEL);
    expect(first.status, first.error ?? '').toBe('SUCCEEDED');
    expect(first.result).toMatchObject({ rendered: CONNECTIVE, uncheckedSets: [STUDIO] });
    expect([image.painted(), qa.calls.length]).toEqual([1, 1]);
    const draft = await studio(f);
    expect(draft).toMatchObject({ status: 'DRAFT' });
    const intro = await db.episodeSegment.findFirstOrThrow({ where: { episodeId: f.frame.episodeId, segmentKey: 'INTRO' } });
    expect(((await db.mediaAsset.findUniqueOrThrow({ where: { id: intro.assetId! } })).metadata as { report: { backdropUnchecked: string | null } }).report.backdropUnchecked).toContain('did not answer');

    // Nothing changed: nothing is rendered, and no call is made at all.
    const calls = await paidCalls(f);
    const second = await renderFrame(db, f, {}, QA_MODEL);
    expect(second.status, second.error ?? '').toBe('SUCCEEDED');
    expect(second.result).toMatchObject({ rendered: [], skipped: CONNECTIVE, uncheckedSets: [STUDIO] });
    expect([image.painted(), qa.calls.length, await paidCalls(f)]).toEqual([1, 1, calls]);

    // A fix names the introduction (it stands in the studio) while the reviewer is still down: the QA is asked for again, nothing is painted, only the introduction is rendered.
    const third = await renderFrame(db, f, { fixes: { INTRO: ['expression: excited'] } }, QA_MODEL);
    expect(third.status, third.error ?? '').toBe('SUCCEEDED');
    expect(third.result).toMatchObject({ rendered: ['INTRO'], skipped: ['COLD_OPEN', 'T1', 'CONCLUSION'], uncheckedSets: [STUDIO] });
    expect([image.painted(), qa.calls.length]).toEqual([1, 2]);
    expect(await studio(f)).toMatchObject({ status: 'DRAFT', imageAssetId: draft!.imageAssetId });

    // The reviewer is back and passes the stored picture: the set is approved as it is, and only the fixed segment is rendered.
    qa.answers = ['pass'];
    const fourth = await renderFrame(db, f, { fixes: { INTRO: ['expression: thinking'] } }, QA_MODEL);
    expect(fourth.status, fourth.error ?? '').toBe('SUCCEEDED');
    expect(fourth.result).toMatchObject({ rendered: ['INTRO'], skipped: ['COLD_OPEN', 'T1', 'CONCLUSION'], uncheckedSets: [] });
    expect([image.painted(), qa.calls.length]).toEqual([1, 3]);
    const approved = await studio(f);
    expect(approved).toMatchObject({ status: 'APPROVED', imageAssetId: draft!.imageAssetId });
    expect(attemptsOf(approved!.qa)).toEqual([true]);
  });

  it('paints a set that fails its QA at most three times across runs, the count kept on its row, then refuses it at no cost', { timeout: 120_000 }, async () => {
    const { f, image, qa } = await setup(['down']);
    // The channel's library has the studio as a DRAFT already: painted once, its QA did not answer.
    const guide = (await projectGuide(db, f.frame.frameProjectId))!;
    const seeded = await (await CastLibrary.forChannel({ db, providers: f.providers, guide, qaModel: SCRIPTED_QA.model }, guide.channelId)).ensureSet(presenterSetSpec('studio', guide.content.profile));
    expect(seeded.item.status).toBe('DRAFT');
    expect([image.painted(), qa.calls.length]).toEqual([1, 1]);

    // The stored picture now fails its QA; the ceiling has room for that check ($0.0257) but not for a picture after it.
    qa.answers = ['fail'];
    const stopped = await renderFrame(db, f, {}, { ...QA_MODEL, maxSetCostUsd: 0.03 }, { maxAttempts: 2 });
    expect(stopped.status).toBe('FAILED');
    expect(stopped.attempts).toBe(1);
    expect(stopped.error).toContain(`The presenter set ${STUDIO} was not painted: a picture and its asset QA are estimated at $0.0287, and this frame render has spent $0.0060 of the $0.0300 it may spend on presenter sets`);
    expect([image.painted(), qa.calls.length]).toEqual([1, 2]);
    // The verdict is kept on the row: one attempt, failed.
    expect(await studio(f)).toMatchObject({ status: 'DRAFT' });
    expect(attemptsOf((await studio(f))!.qa)).toEqual([false]);

    // The next run does not pay for that check again: it paints the second and the third attempt, both fail, and the set is rejected.
    const rejected = await renderFrame(db, f, {}, QA_MODEL, { maxAttempts: 2 });
    expect(rejected.status).toBe('FAILED');
    expect(rejected.attempts).toBe(1);
    expect(rejected.error).toContain(`The presenter set ${STUDIO} failed its asset QA: has text in it; a sign with letters on the wall (test)`);
    expect([image.painted(), qa.calls.length]).toEqual([3, 4]);
    expect(await studio(f)).toMatchObject({ status: 'REJECTED' });
    expect(attemptsOf((await studio(f))!.qa)).toEqual([false, false, false]);

    // A rejected set is not painted again, whatever the run: no call is made.
    const calls = await paidCalls(f);
    const again = await renderFrame(db, f, {}, QA_MODEL, { maxAttempts: 2 });
    expect(again.status).toBe('FAILED');
    expect(again.error).toContain(`The presenter set ${STUDIO} could not be had`);
    expect([image.painted(), qa.calls.length, await paidCalls(f)]).toEqual([3, 4, calls]);
    expect(f.renderer.specs).toHaveLength(0);
  });

  it('never rejects a set for a picture nobody judged: an AI account out of credit gives the last attempt back (KI-967)', { timeout: 120_000 }, async () => {
    const { f, image, qa } = await setup(['fail']);
    // Two failed attempts on the row; the ceiling stopped the third.
    await renderFrame(db, f, {}, { ...QA_MODEL, maxSetCostUsd: 0.04 }, { maxAttempts: 1 });
    expect(attemptsOf((await studio(f))!.qa)).toEqual([false, false]);
    // The third is painted, and the account has no credit left for its check.
    qa.answers = ['credit'];
    const stopped = await renderFrame(db, f, {}, QA_MODEL, { maxAttempts: 1 });
    expect(stopped.status).toBe('FAILED');
    expect(await studio(f)).toMatchObject({ status: 'DRAFT' });
    expect(attemptsOf((await studio(f))!.qa)).toEqual([false, false]);
    expect(image.painted()).toBe(3);
    // The verdict that failed the second is kept with its reasons, so the third is told what to put right.
    expect(CastQaRecord.parse((await studio(f))!.qa).attempts[1]!.reasons.length).toBeGreaterThan(0);
    // With credit again the third attempt is made and judged, and the set can be used.
    qa.answers = ['pass'];
    await renderFrame(db, f, {}, QA_MODEL, { maxAttempts: 1 });
    expect(await studio(f)).toMatchObject({ status: 'APPROVED' });
  });

  it('keeps the verdict of an attempt that was judged when the drawing service is what has no credit left for the next (KI-967)', { timeout: 120_000 }, async () => {
    const { f, image, qa } = await setup(['fail']);
    // One failed attempt on the row; the ceiling stopped the second.
    await renderFrame(db, f, {}, { ...QA_MODEL, maxSetCostUsd: 0.035 }, { maxAttempts: 1 });
    expect(attemptsOf((await studio(f))!.qa)).toEqual([false]);
    // The second is painted and fails its check; the image account is empty when the third is asked for.
    const paint = f.providers.image;
    f.providers = {
      ...f.providers,
      image: new Proxy(paint, {
        get(target, key) {
          if (key === 'generate') {
            return async (...args: Parameters<typeof paint.generate>) => {
              if (image.painted() >= 2) throw new ProviderError('fake-images', 'no credit left (test)', false, { status: 402 });
              return paint.generate(...args);
            };
          }
          const value: unknown = Reflect.get(target, key, target);
          return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
        },
      }),
    };
    const stopped = await renderFrame(db, f, {}, QA_MODEL, { maxAttempts: 1 });
    expect(stopped.status).toBe('FAILED');
    expect([image.painted(), qa.calls.length]).toEqual([2, 2]);
    expect(await studio(f)).toMatchObject({ status: 'DRAFT' });
    expect(attemptsOf((await studio(f))!.qa)).toEqual([false, false]);
  });

  it('leaves a set whose next attempt did not fit the ceiling a DRAFT with its attempts, never REJECTED: a later run with room paints the next', { timeout: 120_000 }, async () => {
    const { f, image, qa } = await setup(['fail']);

    // No set yet. The ceiling has room for one picture and its QA ($0.0287), and none for a second after them ($0.009 booked).
    const stopped = await renderFrame(db, f, {}, { ...QA_MODEL, maxSetCostUsd: 0.035 }, { maxAttempts: 2 });
    expect(stopped.status).toBe('FAILED');
    expect(stopped.attempts).toBe(1);
    expect(stopped.error).toContain(`The presenter set ${STUDIO} failed its asset QA (has text in it; a sign with letters on the wall (test)), and attempt 2 was not painted: a picture and its asset QA are estimated at $0.0287, and this frame render has spent $0.0090 of the $0.0350 it may spend on presenter sets`);
    expect([image.painted(), qa.calls.length]).toEqual([1, 1]);
    // One attempt of three was made: the budget rejects nothing.
    const draft = await studio(f);
    expect(draft).toMatchObject({ status: 'DRAFT' });
    expect(CastQaRecord.parse(draft!.qa).status).toBe('UNCHECKED');
    expect(attemptsOf(draft!.qa)).toEqual([false]);
    expect(f.renderer.specs).toHaveLength(0);

    // The next run, at the default ceiling: the first verdict is not paid for again, the second attempt is painted and passes.
    qa.answers = ['pass'];
    const made = await renderFrame(db, f, {}, QA_MODEL, { maxAttempts: 2 });
    expect(made.status, made.error ?? '').toBe('SUCCEEDED');
    expect(made.result).toMatchObject({ rendered: CONNECTIVE, uncheckedSets: [] });
    expect([image.painted(), qa.calls.length]).toEqual([2, 2]);
    const approved = await studio(f);
    expect(approved).toMatchObject({ status: 'APPROVED' });
    expect(approved!.imageAssetId).not.toBe(draft!.imageAssetId);
    expect(attemptsOf(approved!.qa)).toEqual([false, true]);
  });

  it('counts a picture on the set\'s row as soon as it is painted: a run that fails before storing it does not paint that attempt again', { timeout: 120_000 }, async () => {
    const { f, image, qa } = await setup(['fail']);
    // The studio is a DRAFT with one failed attempt (the ceiling stopped the second).
    await renderFrame(db, f, {}, { ...QA_MODEL, maxSetCostUsd: 0.035 }, { maxAttempts: 1 });
    const draft = await studio(f);
    expect(attemptsOf(draft!.qa)).toEqual([false]);
    expect(image.painted()).toBe(1);

    // The second attempt is painted and passes its QA, and the library's storage fails before it is stored.
    qa.answers = ['pass'];
    const storage = f.providers.storage;
    let down = true;
    f.providers = {
      ...f.providers,
      storage: new Proxy(storage, {
        get(target, key) {
          const value: unknown = Reflect.get(target, key, target);
          if (key === 'put') {
            return async (...args: Parameters<typeof storage.put>) => {
              if (down && (args[2]?.metadata as { library?: string } | undefined)?.library) throw new Error('the library storage is down (test)');
              return storage.put(...args);
            };
          }
          return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
        },
      }),
    };
    const lost = await renderFrame(db, f, {}, QA_MODEL, { maxAttempts: 1 });
    expect(lost.status).toBe('FAILED');
    expect(lost.error).toContain('the library storage is down (test)');
    expect([image.painted(), qa.calls.length]).toEqual([2, 2]);
    // The lost picture is counted; the row still shows the picture before it.
    const counted = await studio(f);
    expect(counted).toMatchObject({ status: 'DRAFT', imageAssetId: draft!.imageAssetId });
    expect(attemptsOf(counted!.qa)).toEqual([false, false]);

    // The next run paints the third attempt, the last: not the second again.
    down = false;
    qa.answers = ['fail'];
    const rejected = await renderFrame(db, f, {}, QA_MODEL, { maxAttempts: 1 });
    expect(rejected.status).toBe('FAILED');
    expect(rejected.error).toContain(`The presenter set ${STUDIO} failed its asset QA`);
    expect([image.painted(), qa.calls.length]).toEqual([3, 3]);
    expect(await studio(f)).toMatchObject({ status: 'REJECTED' });
    expect(attemptsOf((await studio(f))!.qa)).toEqual([false, false, false]);
  });
});
