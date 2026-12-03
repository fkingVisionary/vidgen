import { randomUUID } from 'node:crypto';
import { HISTORY_ECONOMICS_CHANNEL, historyEconomicsGuide, scriptStyleProfile, type ChannelFormat, type IdeaBatchView, type IdeaView, type ProjectChannelGuideView, type ProjectDetailView } from '@docengine/core';
import { createChannel, seedAnimationLibrary } from '@docengine/animation';
import { CHANNEL_GUIDE_EVENTS, resolveChannelConfig } from '@docengine/channel';
import { BASE_RUBRICS, ideasPrompt, type GateArtifact } from '@docengine/judge';
import { FakeStudioAI } from '@docengine/judge/testing';
import { ALL_MOCK, createProviders } from '@docengine/providers';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { tulipInput, useTestDatabase } from '../../../test/helpers.ts';
import { buildApp } from './app.ts';
import { createContainer, type AppContainer } from './container.ts';
import { parseEnv } from './env.ts';

/**
 * Channel configuration on the production wiring: an approved idea's project
 * is pinned to its channel's newest guide version and keeps it through newer
 * versions until a person adopts the newest; a project with a script cannot
 * change channel; the Ideas agent's prompt for History & Economics is the one
 * it always was; and the Judge never judges with a guide it cannot read.
 */

const db = useTestDatabase();
let open: { app: FastifyInstance; c: AppContainer }[] = [];

afterEach(async () => {
  for (const { app, c } of open) {
    await app.close();
    await c.close();
  }
  open = [];
});

async function start() {
  const env = parseEnv({ DATABASE_URL: process.env.TEST_DATABASE_URL!, NODE_ENV: 'test', LOG_LEVEL: 'silent', WEB_DIST_DIR: '/nonexistent', AUTOPILOT_ENABLED: 'true' });
  const ai = new FakeStudioAI();
  const c = createContainer(env, pino({ level: 'silent' }), { db, providers: { ...createProviders(ALL_MOCK), ai } });
  const app = await buildApp(c);
  open.push({ app, c });
  const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) => app.inject({ method, url, ...(payload === undefined ? {} : { payload: payload as object }) });
  return { c, ai, call };
}

/** The Ideas agent's prompt computed the way it was before channel profiles: the newest guide row, read field by field. */
async function ideasPromptBeforeProfiles(channelSlug: string, count: number): Promise<string> {
  const channel = await db.channel.findUniqueOrThrow({ where: { slug: channelSlug } });
  const guide = await db.channelStyleGuide.findFirst({ where: { channelId: channel.id }, orderBy: { version: 'desc' }, select: { scriptStyle: true, rules: true } });
  const style = scriptStyleProfile(guide?.scriptStyle ?? null);
  const rules = z
    .array(z.object({ area: z.string(), text: z.string() }))
    .catch([])
    .parse(guide?.rules ?? [])
    .filter((r) => r.area === 'writing' || r.area === 'other')
    .map((r) => r.text);
  const history = await db.channelIdea.findMany({ where: { channelId: channel.id }, orderBy: { createdAt: 'desc' }, take: 200, select: { title: true, status: true, reason: true } });
  const made = (await db.project.findMany({ where: { channelId: channel.id }, orderBy: { createdAt: 'desc' }, take: 200, select: { title: true } })).map((p) => p.title);
  return ideasPrompt({ channel: { name: channel.name, niche: channel.niche }, style: { label: style.label, summary: style.summary }, minutes: { min: channel.targetMinutesMin, max: channel.targetMinutesMax }, rules, count, history, made });
}

const ANTHOLOGY: ChannelFormat = { key: 'ANTHOLOGY', label: 'Five-story anthology', totalMinutes: { min: 25, max: 36 }, stories: { min: 5, max: 6, minutesEach: { min: 4, max: 7 } }, parts: ['COLD_OPEN', 'INTRO', 'STORY', 'TRANSITION', 'CONCLUSION'] };

describe('channel guide versions on a production', () => {
  it("pins an approved idea's project to the channel's newest guide version, which it keeps until a person adopts a newer one", async () => {
    const s = await start();
    await seedAnimationLibrary(db);
    const ref = HISTORY_ECONOMICS_CHANNEL.slug;
    const rule = await s.call('POST', `/api/channels/${ref}/guide/rules`, { area: 'writing', text: 'Name the money: every story says what it cost in the coin of the day.' });
    expect(rule.statusCode).toBe(201);

    // The Ideas agent pitches with the channel's guide as it always did: the same prompt, byte for byte.
    const expected = await ideasPromptBeforeProfiles(ref, 3);
    expect(expected).toMatch(/Name the money/);
    const started = (await s.call('POST', `/api/channels/${ref}/ideas/generate`, { count: 3 })).json() as IdeaBatchView;
    await s.c.ideas.settled();
    expect((await s.call('GET', `/api/idea-batches/${started.id}`)).json()).toMatchObject({ status: 'SUCCEEDED', pitched: 3 });
    expect(s.ai.ideasPrompts[0]).toBe(expected);

    // Approving an idea starts a project pinned to the newest version (v2), recorded on its activity log.
    const idea = ((await s.call('GET', `/api/ideas?channel=${ref}&status=PITCHED`)).json() as IdeaView[]).find((i) => i.title === 'The Mississippi Bubble')!;
    const approved = (await s.call('POST', `/api/ideas/${idea.id}/decision`, { decision: 'APPROVE' })).json() as IdeaView;
    const projectId = approved.projectId!;
    const project = await db.project.findUniqueOrThrow({ where: { id: projectId }, include: { channelGuide: true } });
    expect(project.channelGuide).toMatchObject({ version: 2 });
    expect(await db.projectEvent.findMany({ where: { projectId, type: CHANNEL_GUIDE_EVENTS.PINNED }, select: { message: true } })).toEqual([{ message: "Made with History & Economics's guide v2 (pinned when the channel was set)" }]);
    expect((await s.call('GET', `/api/projects/${projectId}/channel-guide`)).json()).toMatchObject({ channel: { slug: ref }, pinned: { version: 2 }, effective: { version: 2 }, latest: { version: 2 }, adoptable: false });

    // A newer version does not reach the project…
    expect((await s.call('POST', `/api/channels/${ref}/guide/rules`, { area: 'writing', text: 'Open on a person, never on a date.' })).statusCode).toBe(201);
    const status = (await s.call('GET', `/api/projects/${projectId}/channel-guide`)).json() as ProjectChannelGuideView;
    expect(status).toMatchObject({ pinned: { version: 2 }, effective: { version: 2 }, latest: { version: 3 }, adoptable: true });
    const pinned = await resolveChannelConfig(db, projectId);
    expect(pinned.guide!.version).toBe(2);
    expect(pinned.guide!.content.rules.map((r) => r.text)).not.toContain('Open on a person, never on a date.');

    // …until a person adopts it, which is recorded with who did it.
    const adopted = await s.call('POST', `/api/projects/${projectId}/channel-guide/adopt`);
    expect(adopted.statusCode).toBe(200);
    expect(adopted.json()).toMatchObject({ pinned: { version: 3 }, effective: { version: 3 }, latest: { version: 3 }, adoptable: false });
    expect((await resolveChannelConfig(db, projectId)).guide!.content.rules.map((r) => r.text)).toContain('Open on a person, never on a date.');
    expect(await db.projectEvent.findFirst({ where: { projectId, type: CHANNEL_GUIDE_EVENTS.ADOPTED } })).toMatchObject({ message: "Moved from History & Economics's guide v2 to v3", data: { actor: 'dashboard', from: { version: 2 }, to: { version: 3 } } });
    // Adopting again changes nothing.
    expect((await s.call('POST', `/api/projects/${projectId}/channel-guide/adopt`)).json()).toMatchObject({ pinned: { version: 3 }, adoptable: false });
    expect(await db.projectEvent.count({ where: { projectId, type: CHANNEL_GUIDE_EVENTS.ADOPTED } })).toBe(1);
    expect((await s.call('POST', `/api/projects/${randomUUID()}/channel-guide/adopt`)).statusCode).toBe(404);
  });

  it('moves a project between channels until it has a script, and refuses a move after that with the way back', async () => {
    const s = await start();
    await seedAnimationLibrary(db);
    const he = HISTORY_ECONOMICS_CHANNEL.slug;
    await createChannel(db, { slug: 'say-what', name: 'Say What?', niche: 'True stories too strange to be made up', guide: { ...historyEconomicsGuide(new Date().toISOString()), profile: { identity: { tagline: 'That Actually Happened.' }, editorial: { formats: [ANTHOLOGY], defaultFormat: 'ANTHOLOGY' } } } }, 'test');
    // A new guide version carries the profile forward.
    expect((await s.call('POST', '/api/channels/say-what/guide/rules', { area: 'other', text: 'Every story is true and sourced.' })).statusCode).toBe(201);
    const v2 = await db.channelStyleGuide.findFirstOrThrow({ where: { channel: { slug: 'say-what' }, version: 2 } });
    expect(v2.profile).toMatchObject({ identity: { tagline: 'That Actually Happened.' }, editorial: { defaultFormat: 'ANTHOLOGY' } });

    const p = (await s.call('POST', '/api/projects', tulipInput)).json() as ProjectDetailView;
    const put = (channel: string | null) => s.call('PUT', `/api/projects/${p.id}/channel`, { channel });
    const inHe = await put(he);
    expect(inHe.statusCode).toBe(200);
    expect(inHe.json()).toMatchObject({ projectId: p.id, channel: { slug: he }, guide: { version: 1 } });
    // Before the script: free to move, pinned to the new channel's newest version.
    expect((await put('say-what')).json()).toMatchObject({ channel: { slug: 'say-what' }, guide: { version: 2 } });
    expect(await resolveChannelConfig(db, p.id)).toMatchObject({ pinned: true, guide: { version: 2 }, profile: { identity: { tagline: 'That Actually Happened.' } }, format: { key: 'ANTHOLOGY' } });

    // With a script: moving to another channel or out of it is refused, and says how to go back.
    await db.project.update({ where: { id: p.id }, data: { status: 'SCRIPT_DRAFT' } });
    const moved = await put(he);
    expect(moved.statusCode).toBe(409);
    expect(moved.json().message).toMatch(/already has a script made under Say What\?'s guide, so it cannot move to another channel: rewind it to before the script first/);
    const left = await put(null);
    expect(left.statusCode).toBe(409);
    expect(left.json().message).toMatch(/cannot leave its channel: rewind it/);
    // The same channel again is fine and keeps the pin, even with a newer version out.
    expect((await s.call('POST', '/api/channels/say-what/guide/rules', { area: 'other', text: 'Name the source on screen.' })).statusCode).toBe(201);
    const same = await put('say-what');
    expect(same.statusCode).toBe(200);
    expect(same.json()).toMatchObject({ guide: { version: 2 } });
    expect((await db.project.findUniqueOrThrow({ where: { id: p.id } })).channelId).not.toBeNull();

    // A project that failed in script review counts as scripted; one that failed in research does not.
    await db.project.update({ where: { id: p.id }, data: { status: 'FAILED', failedFromStatus: 'SCRIPT_REVIEW' } });
    expect((await put(he)).statusCode).toBe(409);
    await db.project.update({ where: { id: p.id }, data: { status: 'FAILED', failedFromStatus: 'RESEARCHING' } });
    expect((await put(he)).json()).toMatchObject({ channel: { slug: he }, guide: { version: 1 } });

    // A project in no channel may be put in one at any stage (it has no other channel's guide to keep).
    const loose = (await s.call('POST', '/api/projects', { ...tulipInput, title: 'Loose', workingTitle: 'Loose' })).json() as ProjectDetailView;
    await db.project.update({ where: { id: loose.id }, data: { status: 'SCRIPT_DRAFT' } });
    const bound = await s.call('PUT', `/api/projects/${loose.id}/channel`, { channel: 'say-what' });
    expect(bound.statusCode).toBe(200);
    expect(bound.json()).toMatchObject({ channel: { slug: 'say-what' }, guide: { version: 3 } });
  });

  it("records a guide that cannot be read as an escalation, and never judges as if the channel had no guide", async () => {
    const s = await start();
    await seedAnimationLibrary(db);
    const p = (await s.call('POST', '/api/projects', tulipInput)).json() as ProjectDetailView;
    expect((await s.call('PUT', `/api/projects/${p.id}/channel`, { channel: HISTORY_ECONOMICS_CHANNEL.slug })).statusCode).toBe(200);
    const pinned = await db.project.findUniqueOrThrow({ where: { id: p.id }, select: { channelGuideId: true } });
    // A version edited outside the services into something that is not a profile.
    await db.channelStyleGuide.update({ where: { id: pinned.channelGuideId! }, data: { profile: { identity: { descripter: 'misspelt' } } } });

    const artifact: GateArtifact = { gate: 'SCRIPT', kind: 'script', id: randomUUID(), version: 1, label: 'script v1', digest: 'The script, in short.', facts: { gate: 'SCRIPT', qualityPassed: true } };
    const r = await s.c.judge.judge(p.id, 'SCRIPT', { level: 'L1', advisory: false, capUsd: 5, artifact });
    expect(r!.judgement).toMatchObject({ verdict: 'ESCALATE', precheck: true, model: null, providerCallId: null, rubricVersion: BASE_RUBRICS.SCRIPT.version });
    expect(r!.judgement.summary).toMatch(/^script v1 cannot be judged: the channel's guide cannot be read \(Style guide v1: it cannot be read \(profile\.identity: Unrecognized key/);
    expect(s.ai.judgePrompts.SCRIPT ?? []).toHaveLength(0);
    expect(await db.providerCall.count()).toBe(0);
    // Where the project stands still reads (it names versions, not their content); the stages that read the content refuse it.
    expect((await s.call('GET', `/api/projects/${p.id}/channel-guide`)).json()).toMatchObject({ pinned: { version: 1 }, adoptable: false });
    await expect(resolveChannelConfig(db, p.id)).rejects.toThrow(/^Style guide v1: it cannot be read/);
  });
});
