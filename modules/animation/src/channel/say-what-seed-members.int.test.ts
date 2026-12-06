import { randomUUID } from 'node:crypto';
import { MockStorageProvider } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../../test/helpers.ts';
import { markedDefects } from '../cast/service.ts';
import { SAY_WHAT_MEMBER_REDRAW, seedSayWhat, type SayWhatSeeded } from './say-what-seed.ts';

/**
 * The seed's last step (KI-455, LABEL-1) against a real database with MOCK storage: an APPROVED group member of Say
 * What? drawn before LABEL-1 (its last check has no brief verdict) is marked once, with its APPROVED poses, so the next
 * render that shows it draws it again from its current brief. A member checked since, a character that is not a group
 * member, a draft, and a member marked before (even one whose redraw failed and lost its mark) are left alone. Nothing
 * is drawn or called.
 */

const db = useTestDatabase();
const VOICE = { model: 'test-voice-model', outputFormat: 'mp3_44100_128' };

async function seed(storage: MockStorageProvider): Promise<SayWhatSeeded> {
  const r = await seedSayWhat(db, storage, { voice: VOICE });
  if (r.skipped) throw new Error(`The seed was skipped: ${r.reason}`);
  return r;
}

/** A QA record as the cast library stores it: one attempt, its vision check before LABEL-1 (no offBrief) or after. */
const qaOf = (afterLabels: boolean) => ({
  status: 'APPROVED',
  attempts: [{ passed: true, reasons: [], vision: { matchesDescription: true, ...(afterLabels ? { offBrief: [] } : {}), drawingDefects: [] } }],
  checkedAt: '2026-12-04T10:00:00.000Z',
});

async function character(channelId: string, guideId: string, key: string, opts: { afterLabels?: boolean; status?: 'APPROVED' | 'DRAFT'; poses?: number } = {}) {
  const png = await db.mediaAsset.create({ data: { channelId, kind: 'IMAGE', storageKey: `test/${randomUUID()}.png`, mimeType: 'image/png' } });
  const row = await db.castCharacter.create({
    data: { channelId, key, name: key, description: 'a listener at the market', role: 'listener', basis: 'FICTION', likenessRule: 'Invented character', styleGuideId: guideId, prompt: 'a listener', seed: 7, baseAssetId: png.id, baseOriginalAssetId: png.id, bbox: { x: 0, y: 0, width: 10, height: 10 }, status: opts.status ?? 'APPROVED', qa: qaOf(opts.afterLabels ?? false) },
  });
  for (let i = 0; i < (opts.poses ?? 0); i++) {
    await db.castPose.create({ data: { characterId: row.id, poseKey: i === 0 ? 'neutral' : 'pointing', description: 'standing', prompt: 'standing', seed: 7, spriteAssetId: png.id, originalAssetId: png.id, bbox: { x: 0, y: 0, width: 10, height: 10 }, status: 'APPROVED', qa: qaOf(false) } });
  }
  return row;
}

const marksOf = async (id: string) => markedDefects((await db.castCharacter.findUniqueOrThrow({ where: { id } })).qa);
const poseMarksOf = async (characterId: string) => (await db.castPose.findMany({ where: { characterId }, orderBy: { poseKey: 'asc' } })).map((p) => markedDefects(p.qa));

describe('seedSayWhat and the group members drawn before LABEL-1 (KI-455)', () => {
  it('marks an approved member checked before LABEL-1, with its poses, once; leaves the rest alone', async () => {
    const storage = new MockStorageProvider();
    const { channelId } = await seed(storage);
    const guideId = (await db.channelStyleGuide.findFirstOrThrow({ where: { channelId }, orderBy: { version: 'desc' } })).id;
    const third = await character(channelId, guideId, 'the-listeners-at-the-market-3', { poses: 2 });
    const checkedSince = await character(channelId, guideId, 'the-listeners-at-the-market-2', { afterLabels: true });
    const notAMember = await character(channelId, guideId, 'the-notary');
    const draft = await character(channelId, guideId, 'the-listeners-at-the-market-1', { status: 'DRAFT' });

    const r = await seed(storage);
    expect(r.membersMarked).toBe(1);
    expect(r.notes).toContain('Marked 1 group member drawn before LABEL-1 (KI-455) to be drawn again from the current brief the next time a render shows it, with its poses');
    expect(await marksOf(third.id)).toEqual([SAY_WHAT_MEMBER_REDRAW]);
    expect(await poseMarksOf(third.id)).toEqual([[SAY_WHAT_MEMBER_REDRAW], [SAY_WHAT_MEMBER_REDRAW]]);
    for (const left of [checkedSince, notAMember, draft]) expect(await marksOf(left.id)).toEqual([]);

    // The next deploy finds none.
    const again = await seed(storage);
    expect(again.membersMarked).toBe(0);
    expect(again.notes.filter((n) => n.includes('KI-455'))).toEqual([]);
    expect(await marksOf(third.id)).toEqual([SAY_WHAT_MEMBER_REDRAW]);

    // A redraw that failed its check keeps the old picture and loses its mark (the library's rule): not marked again.
    const row = await db.castCharacter.findUniqueOrThrow({ where: { id: third.id } });
    const { lookDefects: _gone, ...unmarked } = row.qa as Record<string, unknown>;
    await db.castCharacter.update({ where: { id: third.id }, data: { qa: unmarked as object } });
    expect((await seed(storage)).membersMarked).toBe(0);
    expect(await marksOf(third.id)).toEqual([]);
  });

  it('keeps a mark the look judge left on the member, and adds its own once', async () => {
    const storage = new MockStorageProvider();
    const { channelId } = await seed(storage);
    const guideId = (await db.channelStyleGuide.findFirstOrThrow({ where: { channelId }, orderBy: { version: 'desc' } })).id;
    const member = await character(channelId, guideId, 'the-crowd-2');
    await db.castCharacter.update({ where: { id: member.id }, data: { qa: { ...qaOf(false), lookDefects: ['two pupils in one eye'] } } });
    expect((await seed(storage)).membersMarked).toBe(1);
    expect(await marksOf(member.id)).toEqual(['two pupils in one eye', SAY_WHAT_MEMBER_REDRAW]);
  });
});
