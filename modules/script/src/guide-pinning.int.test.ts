import { ScriptContent, historyEconomicsGuide } from '@docengine/core';
import { adoptLatestGuide, pinProjectGuide } from '@docengine/channel';
import type { Prisma } from '@docengine/database';
import { JobRunner, PostgresJobQueue, ProjectService, createMockStageHandlers } from '@docengine/pipeline';
import { ALL_MOCK, createProviders, type ProviderSet } from '@docengine/providers';
import { createStoryArchitectureStage, createStoryMiningStage } from '@docengine/story';
import { seedFakeDossier } from '@docengine/story/testing';
import { describe, expect, it } from 'vitest';
import { tulipInput, useTestDatabase } from '../../../test/helpers.ts';
import { ScriptEditing } from './editing.ts';
import { createScriptStage } from './stage.ts';
import { loadVersion } from './store.ts';
import { FakeScriptAI } from './testing.ts';

/**
 * A script is written with the guide version its project is pinned to, and
 * says so: a newer version of the channel's guide (another script style)
 * does not reach it until the project adopts it, the script's provenance
 * names the version each draft was written under, and a restored copy keeps
 * the version of the text it copies.
 */

const db = useTestDatabase();
const json = (v: unknown) => v as Prisma.InputJsonValue;
const content = historyEconomicsGuide('2026-12-01T00:00:00.000Z');
const EXPLAINER = "THE CHANNEL'S SCRIPT STYLE: ANIMATED EXPLAINER";
const SIX = ['The Semper Augustus price', 'The ruin that never happened', 'Proefman in court', 'The tavern colleges', 'Striped tulips', 'The courts step back'];

function setup() {
  const ai = new FakeScriptAI();
  const providers: ProviderSet = { ...createProviders(ALL_MOCK), ai };
  const projects = new ProjectService({ db });
  const runner = new JobRunner({
    db,
    queue: new PostgresJobQueue(db),
    projects,
    providers,
    handlers: { ...createMockStageHandlers(), STORY_MINING: createStoryMiningStage(), STORY_ARCHITECTURE: createStoryArchitectureStage(), SCRIPT: createScriptStage() },
    retryBaseDelayMs: 0,
  });
  return { ai, projects, runner, editing: new ScriptEditing(db) };
}

/** A stored guide version of the channel, as the channel service writes one. */
const guideVersion = (channelId: string, version: number, scriptStyle: string) =>
  db.channelStyleGuide.create({ data: { channelId, version, visualStyle: json(content.visualStyle), captionStyle: json(content.captionStyle), musicTone: json(content.musicTone), pacing: json(content.pacing), rules: json(content.rules), scriptStyle, profile: json(content.profile) } });

describe('a script and its pinned guide version', () => {
  it('is written with the pinned version, names it, keeps it when restored, and moves only by adopting', async () => {
    const s = setup();
    const channel = await db.channel.create({ data: { slug: 'history-economics', name: 'History & Economics' } });
    const v1 = await guideVersion(channel.id, 1, 'DOCUMENTARY');
    const p = await s.projects.createProject({ ...tulipInput, targetMinutesMin: 2, targetMinutesMax: 4 }, 'test');
    await db.project.update({ where: { id: p.id }, data: { channelId: channel.id } });
    expect(await pinProjectGuide(db, p.id)).toEqual({ id: v1.id, version: 1 });

    // The story stages, then the script, with a newer version (another script style) out since the project was pinned.
    await db.project.update({ where: { id: p.id }, data: { status: 'RESEARCH_COMPLETE', phaseSeq: 2 } });
    await seedFakeDossier(db, p.id);
    const v2 = await guideVersion(channel.id, 2, 'ANIMATED_EXPLAINER');
    await s.projects.enqueueJob(p.id, { type: 'STORY_MINING' }, 'editor');
    await s.runner.drain();
    const pack = await db.storyPack.findFirstOrThrow({ where: { projectId: p.id }, orderBy: { version: 'desc' } });
    await db.storyCandidate.updateMany({ where: { packId: pack.id }, data: { selected: false } });
    await db.storyCandidate.updateMany({ where: { packId: pack.id, title: { in: SIX } }, data: { selected: true } });
    s.ai.architectOptions = { secondsPerSequence: 30, composite: { name: 'Pieter Graanhout' } };
    await s.projects.enqueueJob(p.id, { type: 'STORY_ARCHITECTURE' }, 'editor');
    await s.runner.drain();
    await s.projects.recordApproval(p.id, { gate: 'STORY', decision: 'APPROVED' }, 'editor');
    await s.projects.generateScript(p.id, {}, 'editor');
    await s.runner.drain();

    // v1 is a documentary: no style block in any writing prompt, and the draft names v1.
    const first = (await loadVersion(db, p.id, 1))!;
    expect(ScriptContent.parse(first.row.content).provenance.guide).toEqual({ id: v1.id, version: 1 });
    expect(s.ai.systems['script.write']).toHaveLength(1);
    expect(s.ai.systems['script.write']![0]).not.toContain(EXPLAINER);
    expect(Object.values(s.ai.systems).flat().some((x) => x.includes(EXPLAINER))).toBe(false);

    // Adopting v2 moves what is written from now on: the revision is an animated explainer and names v2.
    expect(await adoptLatestGuide(db, p.id, 'editor')).toMatchObject({ guide: { id: v2.id, version: 2 }, changed: true });
    await s.projects.reviseScript(p.id, { baseVersion: 1, brief: 'Tighter, and funnier (test).' }, 'editor');
    await s.runner.drain();
    const second = (await loadVersion(db, p.id, 2))!;
    expect(ScriptContent.parse(second.row.content).provenance).toMatchObject({ origin: 'REVISION', guide: { id: v2.id, version: 2 } });
    expect(s.ai.systems['script.write']![1]).toContain(EXPLAINER);

    // A restored copy of v1 is v1's text: it keeps the version that text was written under.
    await s.editing.restore(p.id, { version: 1 }, 'editor');
    const restored = (await loadVersion(db, p.id, 3))!;
    expect(ScriptContent.parse(restored.row.content).provenance).toMatchObject({ origin: 'RESTORE', baseVersion: 1, guide: { id: v1.id, version: 1 } });
  });
});
