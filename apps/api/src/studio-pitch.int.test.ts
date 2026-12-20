import { EpisodeSettings, studioFilm, studioPitch, type BoardEpisode } from '@docengine/core';
import { ProjectService } from '@docengine/pipeline';
import { createRehearsalChannel } from './studio-plan-sandbox.ts';
import { expect, it } from 'vitest';
import { useTestDatabase } from '../../../test/helpers.ts';

// No Director, worker, provider or production channel. Stop at the native
// pitch transaction, before the first generation job or owner decision.
const db = useTestDatabase();
const plan: BoardEpisode = {
  structure: 'anthology', minutes: 30,
  parts: ['West pier', 'Night train', 'First frost', 'Empty cabin', 'Final signal'].map(title => ({
    title, seconds: 360, narration: 'Private voice track', synopsis: 'Private source note',
  })),
};

it('creates one private film idea with its explicit runtime and no generation job', async () => {
  const film = studioFilm({ structure: 'single', minutes: 45, parts: [{ ...plan.parts[0]!, seconds: 2700 }] });
  const project = await new ProjectService({ db }).createProject(film, 'test-owner');
  expect(project).toMatchObject({
    title: 'West pier', topic: 'West pier', kind: 'FILM', status: 'IDEA', channelId: null, episodeId: null,
    targetMinutesMin: 45, targetMinutesMax: 45, targetMinutesExplicit: true,
  });
  const events = await db.projectEvent.findMany({ where: { projectId: project.id } });
  expect(JSON.stringify([project, events])).not.toContain('Private');
  expect(await db.episode.count()).toBe(0);
  expect(await db.job.count()).toBe(0);
});

it('pins a customer anthology to the native guide, with the supplied order and strict budget, before generation', async () => {
  const { channel, service } = await createRehearsalChannel(db);
  const pitch = studioPitch(plan, 725);
  const pending = await service.pitch(channel.channelId, 'test-owner', pitch);
  expect(pending).toMatchObject({
    status: 'PITCHING', guideVersion: 1, channelGuideId: channel.guideId, storiesTarget: 5,
    storyCapUsd: 1, episodeCapUsd: 7.25, named: plan.parts.map(part => part.title), runtimeMinutes: { min: 30, max: 30 },
  });
  const episode = await db.episode.findUniqueOrThrow({ where: { id: pending.id } });
  expect(EpisodeSettings.parse(episode.settings)).toMatchObject({ named: pitch.named, runtimeMinutes: pitch.runtimeMinutes });
  const frame = await db.project.findUniqueOrThrow({ where: { id: pending.frameProjectId } });
  expect(frame).toMatchObject({ kind: 'EPISODE_FRAME', status: 'IDEA', episodeId: pending.id, channelGuideId: channel.guideId });
  const events = await db.projectEvent.findMany({ where: { projectId: frame.id } });
  expect(JSON.stringify([events, episode.settings])).not.toContain('Private');
  await expect(service.pitch(channel.channelId, 'test-owner', pitch)).rejects.toThrow(/already has an episode/);
  expect(await db.episode.count()).toBe(1);
  expect(await db.job.count()).toBe(0);
});

it('keeps guide restrictions and the lower channel cap even when the requested ceiling is higher', async () => {
  const { channel, service } = await createRehearsalChannel(db);
  const long = { ...plan, minutes: 40, parts: plan.parts.map(p => ({ ...p, seconds: 480 })) };
  await expect(service.pitch(channel.channelId, 'test-owner', studioPitch(long, 2000))).rejects.toThrow(/outside/);
  expect(await db.episode.count()).toBe(0);
  const pending = await service.pitch(channel.channelId, 'test-owner', studioPitch(plan, 2000));
  expect(pending.episodeCapUsd).toBe(12);
  expect(await db.job.count()).toBe(0);
});
