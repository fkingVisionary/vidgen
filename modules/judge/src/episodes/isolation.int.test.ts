import { addGuideRule, createChannel, setProjectChannel } from '@docengine/animation';
import { CHANNEL_GUIDE_EVENTS, SAY_WHAT_PROFILE, adoptLatestGuide, anthologyFilmRefusal, pinProjectGuide, sayWhatGuide } from '@docengine/channel';
import { historyEconomicsGuide } from '@docengine/core';
import { ProjectService } from '@docengine/pipeline';
import { describe, expect, it } from 'vitest';
import { tulipInput, useTestDatabase } from '../../../../test/helpers.ts';
import { ANTHOLOGY_IDEA_REFUSAL, IdeasService } from '../ideas.ts';
import { FakeStudioAI } from '../testing.ts';
import { EpisodeService } from './service.ts';

/**
 * Channel isolation (docs/design/ANTHOLOGY_EPISODES.md §3.1): with anthology episodes on, a channel whose guide makes
 * them makes nothing else. An idea of it is not approved into a film of its own (it can still be denied), and a
 * single film is not newly pinned to its guide nor moved onto a newer version of it; an episode's frame is, and a film
 * already pinned keeps its pin. With episodes off (the default), all are as before.
 */

const db = useTestDatabase();

async function channels() {
  const sayWhat = await createChannel(db, { slug: 'say-what', name: 'Say What?', guide: sayWhatGuide(SAY_WHAT_PROFILE) }, 'test');
  const films = await createChannel(db, { slug: 'history-economics', name: 'History & Economics', guide: historyEconomicsGuide(new Date().toISOString()) }, 'test');
  return { sayWhat, films };
}

const idea = (channelId: string, title: string) =>
  db.channelIdea.create({ data: { channelId, title, hook: 'h', premise: `${title}, told (test).`, angle: 'a', evidenceNotes: 'e', scores: { interest: 8, evidence: 7, fit: 8, novelty: 6 }, score: 7.4, targetMinutesMin: 6, targetMinutesMax: 9 } });

describe('anthology channel isolation', () => {
  it("with episodes on, an anthology channel's idea is not approved into a film (it can be denied); off, as before", async () => {
    const ch = await channels();
    const projects = new ProjectService({ db });
    const ai = new FakeStudioAI();
    const on = new IdeasService({ db, providers: { ai }, projects, episodesEnabled: true });
    const off = new IdeasService({ db, providers: { ai }, projects });
    const plague = await idea(ch.sayWhat.channelId, 'The Dancing Plague of 1518');
    const stink = await idea(ch.sayWhat.channelId, 'The Great Stink');
    const bubble = await idea(ch.films.channelId, 'The Mississippi Bubble');

    await expect(on.decide(plague.id, { decision: 'APPROVE' }, 'owner')).rejects.toMatchObject({
      httpStatus: 409,
      message: `Say What?: ${ANTHOLOGY_IDEA_REFUSAL} (its guide v1), so "The Dancing Plague of 1518" is not made into a project of its own: deny it, or pitch its story in an episode`,
    });
    expect(await db.channelIdea.findUniqueOrThrow({ where: { id: plague.id } })).toMatchObject({ status: 'PITCHED', projectId: null, decidedAt: null });
    expect(await db.project.count()).toBe(0);
    expect(await on.decide(plague.id, { decision: 'DENY', reason: 'an episode story' }, 'owner')).toMatchObject({ status: 'DENIED', reason: 'an episode story' });
    // A single-film channel's idea, with episodes on: a film, as before.
    const film = await on.decide(bubble.id, { decision: 'APPROVE' }, 'owner');
    expect(film.status).toBe('STARTED');
    expect(await db.project.findUniqueOrThrow({ where: { id: film.projectId! } })).toMatchObject({ kind: 'FILM', format: 'SINGLE_FILM', channelId: ch.films.channelId });
    // Episodes off: an anthology channel's idea is approved as before (a film made in its format).
    const before = await off.decide(stink.id, { decision: 'APPROVE' }, 'owner');
    expect(before.status).toBe('STARTED');
    expect(await db.project.findUniqueOrThrow({ where: { id: before.projectId! } })).toMatchObject({ kind: 'FILM', format: 'ANTHOLOGY', channelId: ch.sayWhat.channelId, channelGuideId: ch.sayWhat.guideId });
  });

  it("with episodes on, an anthology channel's Ideas agent starts no paid batch; a single-film channel's does, and off, as before", async () => {
    const ch = await channels();
    const projects = new ProjectService({ db });
    const ai = new FakeStudioAI();
    const on = new IdeasService({ db, providers: { ai }, projects, episodesEnabled: true });
    const off = new IdeasService({ db, providers: { ai }, projects });

    await expect(on.generate('say-what', { count: 3 }, 'owner')).rejects.toMatchObject({
      httpStatus: 409,
      message: `Say What?: ${ANTHOLOGY_IDEA_REFUSAL} (its guide v1), so its Ideas agent makes no ideas for films of their own: its stories are pitched in episodes`,
    });
    expect(await db.ideaBatch.count()).toBe(0);
    expect(ai.ideasPrompts).toHaveLength(0);

    // A single-film channel, with episodes on: a batch, as before.
    await on.generate('history-economics', { count: 3 }, 'owner');
    await on.settled();
    expect(await db.ideaBatch.findFirstOrThrow({ where: { channelId: ch.films.channelId } })).toMatchObject({ status: 'SUCCEEDED' });
    // Episodes off: the anthology channel's batch runs as before.
    await off.generate('say-what', { count: 3 }, 'owner');
    await off.settled();
    expect(await db.ideaBatch.findFirstOrThrow({ where: { channelId: ch.sayWhat.channelId } })).toMatchObject({ status: 'SUCCEEDED' });
    expect(ai.ideasPrompts).toHaveLength(2);
  });

  it('refuses, when asked, to pin a single film to an anthology guide; a frame is pinned, and a pinned film keeps its pin', async () => {
    const ch = await channels();
    const projects = new ProjectService({ db });
    const refuse = { refuseAnthologyFilm: true };

    const loose = await projects.createProject(tulipInput, 'owner');
    await expect(setProjectChannel(db, loose.id, 'say-what', refuse)).rejects.toMatchObject({ httpStatus: 409, message: anthologyFilmRefusal('Say What?', loose.slug, 1) });
    // Nothing changed: the channel was set in the same transaction.
    expect(await db.project.findUniqueOrThrow({ where: { id: loose.id } })).toMatchObject({ channelId: null, channelGuideId: null, format: null });
    // A single-film channel pins it, refusing or not.
    expect(await setProjectChannel(db, loose.id, 'history-economics', refuse)).toEqual({ id: ch.films.guideId, version: 1 });

    // Not asked (episodes off): pinned as before; asked again once pinned, the pin stands (a film in flight is left alone).
    const before = await projects.createProject({ ...tulipInput, title: 'Tulip Mania Again' }, 'owner');
    expect(await setProjectChannel(db, before.id, 'say-what')).toEqual({ id: ch.sayWhat.guideId, version: 1 });
    expect(await db.project.findUniqueOrThrow({ where: { id: before.id } })).toMatchObject({ format: 'ANTHOLOGY' });
    expect(await pinProjectGuide(db, before.id, refuse)).toEqual({ id: ch.sayWhat.guideId, version: 1 });

    // An episode's frame is made with the anthology guide; pinned again (here: after losing its pin), it is not refused.
    const episode = await new EpisodeService({ db, projects, videoCeilingUsd: 15 }).pitch('say-what', 'owner');
    await db.project.update({ where: { id: episode.frameProjectId }, data: { channelGuideId: null } });
    expect(await pinProjectGuide(db, episode.frameProjectId, refuse)).toEqual({ id: ch.sayWhat.guideId, version: 1 });
  });

  it('refuses, when asked, to adopt an anthology guide into a single film; a frame adopts it, and a film already on the newest is left as it is', async () => {
    const ch = await channels();
    const projects = new ProjectService({ db });
    const refuse = { refuseAnthologyFilm: true };
    const adoptions = (projectId: string) => db.projectEvent.count({ where: { projectId, type: CHANNEL_GUIDE_EVENTS.ADOPTED } });

    // A film put in the channel before pinning (it reads the newest version): adopting would fix it as an anthology.
    const unpinned = await projects.createProject(tulipInput, 'owner');
    await db.project.update({ where: { id: unpinned.id }, data: { channelId: ch.sayWhat.channelId } });
    await expect(adoptLatestGuide(db, unpinned.id, 'owner', refuse)).rejects.toMatchObject({ httpStatus: 409, message: anthologyFilmRefusal('Say What?', unpinned.slug, 1) });
    expect(await db.project.findUniqueOrThrow({ where: { id: unpinned.id } })).toMatchObject({ channelGuideId: null, format: null });
    expect(await adoptions(unpinned.id)).toBe(0);

    // A film pinned to v1 before episodes were on: it stays on v1, but it is not moved on to v2 as an anthology.
    const pinned = await projects.createProject({ ...tulipInput, title: 'Tulip Mania Again' }, 'owner');
    expect(await setProjectChannel(db, pinned.id, 'say-what')).toEqual({ id: ch.sayWhat.guideId, version: 1 });
    expect(await adoptLatestGuide(db, pinned.id, 'owner', refuse)).toMatchObject({ changed: false });
    const v2 = (await addGuideRule(db, 'say-what', { area: 'visual', text: 'Every cold open starts on a close-up.' }, 'test')).guide;
    expect(v2.version).toBe(2);
    await expect(adoptLatestGuide(db, pinned.id, 'owner', refuse)).rejects.toMatchObject({ httpStatus: 409, message: anthologyFilmRefusal('Say What?', pinned.slug, 2) });
    expect(await db.project.findUniqueOrThrow({ where: { id: pinned.id } })).toMatchObject({ channelGuideId: ch.sayWhat.guideId, format: 'ANTHOLOGY' });
    expect(await adoptions(pinned.id)).toBe(0);

    // An episode's frame adopts it; so does a film in a single-film channel; not asked (episodes off), as before.
    const episode = await new EpisodeService({ db, projects, videoCeilingUsd: 15 }).pitch('say-what', 'owner');
    await db.project.update({ where: { id: episode.frameProjectId }, data: { channelGuideId: ch.sayWhat.guideId } });
    expect(await adoptLatestGuide(db, episode.frameProjectId, 'owner', refuse)).toMatchObject({ guide: { version: 2 }, changed: true });
    const film = await projects.createProject({ ...tulipInput, title: 'The Mississippi Bubble' }, 'owner');
    await setProjectChannel(db, film.id, 'history-economics', refuse);
    await addGuideRule(db, 'history-economics', { area: 'visual', text: 'Every crowd has a dog in it.' }, 'test');
    expect(await adoptLatestGuide(db, film.id, 'owner', refuse)).toMatchObject({ guide: { version: 2 }, changed: true });
    expect(await adoptLatestGuide(db, pinned.id, 'owner')).toMatchObject({ previous: { version: 1 }, guide: { version: 2 }, changed: true });
    expect(await adoptions(pinned.id)).toBe(1);
  });
});
