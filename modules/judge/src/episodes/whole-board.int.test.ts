import { APPROVED_WHOLE_BOARD, WHOLE_BOARD, atTheirBoard, wholeBoardSql } from '@docengine/database';
import { describe, expect, it } from 'vitest';
import { seedGate1Approved } from '../../../../test/fixtures/episode-director.ts';
import { narrated, rendered, segmentPassed, voiceProfile } from '../../../../test/fixtures/episode-production.ts';
import { useTestDatabase } from '../../../../test/helpers.ts';
import { FakeStudioAI } from '../testing.ts';
import { loadSnapshot } from './director-ctx.ts';
import { notCut } from './steps/runtime-actions.ts';

/**
 * KI-992 on a real database: which storyboards are of a whole story (WHOLE_BOARD, and the same rule as SQL), and where
 * a story whose whole storyboard was approved as a preview stands (atTheirBoard), as the Director reads it.
 */

const db = useTestDatabase();

let n = 0;
/** A story or a film with its script approved, and narrated from end to end unless told otherwise. */
async function made(profile: string, o: { kind?: 'EPISODE_STORY' | 'FILM'; episodeId?: string } = {}) {
  n++;
  const p = await db.project.create({ data: { slug: `whole-${n}`, title: `Whole ${n} (test)`, topic: 'A test story', kind: o.kind ?? 'EPISODE_STORY', status: 'SCRIPT_APPROVED', episodeId: o.episodeId ?? null } });
  await db.script.create({ data: { projectId: p.id, version: 1, status: 'APPROVED', estimatedDurationSec: 330 } });
  await narrated(db, p.id, 330_000, profile);
  return p.id;
}
const standing = async (id: string) => (await atTheirBoard(db, [await db.project.findUniqueOrThrow({ where: { id }, select: { id: true, status: true } })]))[0]!.status;
/** The storyboards the rule counts, read both ways, which must agree. */
async function whole(projectId: string): Promise<string[]> {
  const rows = await db.storyboard.findMany({ where: { projectId, ...WHOLE_BOARD }, orderBy: { version: 'asc' }, select: { id: true } });
  const raw = await db.$queryRaw<{ id: string }[]>`SELECT b.id FROM storyboards b WHERE b.project_id = ${projectId}::uuid AND ${wholeBoardSql('b')} ORDER BY b.version`;
  expect(raw.map((r) => r.id)).toEqual(rows.map((r) => r.id));
  return rows.map((r) => r.id);
}

describe('KI-992: a story whose storyboard was approved as a preview of the whole recording', () => {
  it('has that storyboard count as whole, and stands at its approved storyboard', async () => {
    const profile = await voiceProfile(db);
    const story = await made(profile);
    expect(await standing(story)).toBe('VOICE_COMPLETE');
    const { storyboardId } = await rendered(db, story, { asPreview: true });
    expect(await whole(story)).toEqual([storyboardId]);
    expect(await standing(story)).toBe('STORYBOARD_APPROVED');
    // Only the reading changes.
    expect((await db.project.findUniqueOrThrow({ where: { id: story } })).status).toBe('VOICE_COMPLETE');

    // Turned down or replaced: its render is still of a whole story, but the project stands where its narration left it.
    await db.storyboard.update({ where: { id: storyboardId }, data: { status: 'SUPERSEDED' } });
    expect(await whole(story)).toEqual([storyboardId]);
    expect(await db.storyboard.count({ where: { projectId: story, ...APPROVED_WHOLE_BOARD } })).toBe(0);
    expect(await standing(story)).toBe('VOICE_COMPLETE');
  });

  it('does not once the story is recorded again, or its new script is: that storyboard is of the old recording', async () => {
    const profile = await voiceProfile(db);
    const story = await made(profile);
    await rendered(db, story, { asPreview: true });
    await narrated(db, story, 325_000, profile);
    expect(await standing(story)).toBe('VOICE_COMPLETE');
  });

  it('never counts a preview of some lines, of a recording with parts missing, or of a film', async () => {
    const profile = await voiceProfile(db);
    const [lines, gaps, film] = [await made(profile), await made(profile), await made(profile, { kind: 'FILM' })];
    for (const p of [lines, gaps, film]) await rendered(db, p, { asPreview: true });
    await db.voiceRun.updateMany({ where: { projectId: lines }, data: { kind: 'AUDITION' } });
    await db.voiceAssembly.updateMany({ where: { projectId: gaps }, data: { complete: false } });
    for (const p of [lines, gaps, film]) {
      expect(await whole(p)).toEqual([]);
      expect(await standing(p)).toBe('VOICE_COMPLETE');
    }
  });

  it('gives way to an approved storyboard of the planning step, whichever is newer', async () => {
    const profile = await voiceProfile(db);
    const story = await made(profile);
    const { storyboardId: preview } = await rendered(db, story, { asPreview: true });
    const script = await db.script.findFirstOrThrow({ where: { projectId: story } });
    const full = await db.storyboard.create({ data: { projectId: story, scriptId: script.id, version: 9, status: 'IN_REVIEW', scope: 'FULL' } });
    expect(await whole(story)).toEqual([preview, full.id]);
    await db.storyboard.update({ where: { id: full.id }, data: { status: 'APPROVED' } });
    expect(await whole(story)).toEqual([full.id]);
  });

  it('is never cut to fit its episode, as any story with its storyboard approved', async () => {
    const profile = await voiceProfile(db);
    const ep = await seedGate1Approved(db, { stories: 3 });
    const [first, second] = await db.episodeCandidate.findMany({ where: { episodeId: ep.episodeId }, orderBy: { rank: 'asc' }, take: 2 });
    const [story, other] = [await made(profile, { episodeId: ep.episodeId }), await made(profile, { episodeId: ep.episodeId })];
    await db.episodeCandidate.update({ where: { id: first!.id }, data: { projectId: story, status: 'ACCEPTED' } });
    await db.episodeCandidate.update({ where: { id: second!.id }, data: { projectId: other, status: 'ACCEPTED' } });
    await segmentPassed(db, story, (await rendered(db, story, { asPreview: true })).renderId);
    const snap = await loadSnapshot(db, ep.episodeId);
    const status = (id: string) => snap!.members.find((m) => m.projectId === id)?.status;
    expect([status(story), status(other)]).toEqual(['STORYBOARD_APPROVED', 'VOICE_COMPLETE']);
    const cut = (id: string) => notCut(snap!, { checks: [] }, snap!.candidates.find((c) => c.projectId === id)!);
    expect(cut(story)).not.toBeNull();
    expect(cut(other)).toBeNull();
  });
});
