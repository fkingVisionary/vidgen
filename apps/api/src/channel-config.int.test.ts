import { randomUUID } from 'node:crypto';
import { HISTORY_ECONOMICS_CHANNEL, NewChannelProfile, historyEconomicsGuide, scriptStyleProfile, type IdeaBatchView, type IdeaView, type ProjectChannelGuideView, type ProjectDetailView } from '@docengine/core';
import { createChannel, getEffectiveGuide, renderLookOf, seedAnimationLibrary } from '@docengine/animation';
import { CHANNEL_GUIDE_EVENTS, resolveChannelConfig, sizingMinutes } from '@docengine/channel';
import { BASE_RUBRICS, ideasPrompt, type GateArtifact } from '@docengine/judge';
import { FakeStudioAI } from '@docengine/judge/testing';
import { ALL_MOCK, createProviders, type ProviderSet } from '@docengine/providers';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { SAY_WHAT_PROFILE_V1 } from '../../../test/fixtures/say-what-profile.ts';
import { tulipInput, useTestDatabase } from '../../../test/helpers.ts';
import { buildApp } from './app.ts';
import { createContainer, type AppContainer } from './container.ts';
import { parseEnv } from './env.ts';

/**
 * Channel configuration on the production wiring: an approved idea's project
 * is pinned to its channel's newest guide version and keeps it through newer
 * versions until a person adopts the newest; a project whose work has started
 * cannot change channel; a channel's profile is set as a whole, its
 * references checked; the Ideas agent's prompt for History & Economics is the
 * one it always was; and the Judge never judges with a guide it cannot read,
 * or for a channel that has none.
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

async function start(over: Partial<ProviderSet> = {}) {
  const env = parseEnv({ DATABASE_URL: process.env.TEST_DATABASE_URL!, NODE_ENV: 'test', LOG_LEVEL: 'silent', WEB_DIST_DIR: '/nonexistent', AUTOPILOT_ENABLED: 'true' });
  const ai = new FakeStudioAI();
  const c = createContainer(env, pino({ level: 'silent' }), { db, providers: { ...createProviders(ALL_MOCK), ai, ...over } });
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

/** Say What? as a channel: its own profile, the History & Economics guide's other parts (style pack, music) as a stand-in. */
const sayWhat = () => createChannel(db, { slug: 'say-what', name: 'Say What?', niche: 'True stories too strange to be made up', guide: { ...historyEconomicsGuide(new Date().toISOString()), profile: SAY_WHAT_PROFILE_V1 } }, 'test');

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
    expect(await db.projectEvent.findMany({ where: { projectId, type: CHANNEL_GUIDE_EVENTS.PINNED }, select: { message: true } })).toEqual([{ message: "Made with History & Economics's guide v2 as a single film (pinned when the channel was set)" }]);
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

  it("starts an approved idea's project at its channel format's length, following it; a channel without a guide gives it the idea's own", async () => {
    const s = await start();
    await sayWhat();
    // Say What? tells one story of its anthology per production: 4–7 minutes, whatever length its ideas are pitched at.
    expect((await s.call('PUT', '/api/channels/say-what/length', { targetMinutesMin: 9, targetMinutesMax: 11 })).statusCode).toBe(200);
    const strong = { curiosity: 9, 'narrative-depth': 9, evidence: 9, 'visual-potential': 9, originality: 9, runtime: 9 };
    s.ai.ideaBatches.push([{ title: 'The Dancing Plague of 1518', scores: strong }]);
    expect((await s.call('POST', '/api/channels/say-what/ideas/generate', { count: 1 })).statusCode).toBe(202);
    await s.c.ideas.settled();
    const idea = ((await s.call('GET', '/api/ideas?channel=say-what&status=PITCHED')).json() as IdeaView[])[0]!;
    expect(idea).toMatchObject({ title: 'The Dancing Plague of 1518', targetMinutesMin: 9, targetMinutesMax: 11 });
    const approved = (await s.call('POST', `/api/ideas/${idea.id}/decision`, { decision: 'APPROVE' })).json() as IdeaView;
    const project = await db.project.findUniqueOrThrow({ where: { id: approved.projectId! } });
    expect(project).toMatchObject({ format: 'ANTHOLOGY', targetMinutesMin: 4, targetMinutesMax: 7, targetMinutesExplicit: false });
    // Researched, mined and written as one story of the anthology, not as a film of the pitch's length.
    const config = await resolveChannelConfig(db, project.id);
    expect(config.minutes).toEqual({ min: 4, max: 7 });
    expect(sizingMinutes(config.minutes, project)).toEqual({ min: 4, max: 7 });

    // A channel without a guide has no format: the project keeps the length the idea was pitched at as its own target.
    const bare = await db.channel.create({ data: { slug: 'no-guide', name: 'No Guide', targetMinutesMin: 6, targetMinutesMax: 9 } });
    const pitched = await db.channelIdea.create({ data: { channelId: bare.id, title: 'The Great Stink of London', hook: 'h', premise: 'The summer the Thames stank Parliament out (test).', angle: 'a', evidenceNotes: 'e', scores: { interest: 8, evidence: 7, fit: 8, novelty: 6 }, score: 7.4, targetMinutesMin: 6, targetMinutesMax: 9 } });
    const started = (await s.call('POST', `/api/ideas/${pitched.id}/decision`, { decision: 'APPROVE' })).json() as IdeaView;
    expect(await db.project.findUniqueOrThrow({ where: { id: started.projectId! } })).toMatchObject({ channelId: bare.id, channelGuideId: null, targetMinutesMin: 6, targetMinutesMax: 9, targetMinutesExplicit: true });
  });

  it('moves a project between channels until its work starts, and refuses a move after that with the way back', async () => {
    const s = await start();
    await seedAnimationLibrary(db);
    const he = HISTORY_ECONOMICS_CHANNEL.slug;
    await sayWhat();
    // A new guide version carries the profile forward.
    expect((await s.call('POST', '/api/channels/say-what/guide/rules', { area: 'other', text: 'Every story is true and sourced.' })).statusCode).toBe(201);
    const v2 = await db.channelStyleGuide.findFirstOrThrow({ where: { channel: { slug: 'say-what' }, version: 2 } });
    expect(v2.profile).toMatchObject({ identity: { tagline: 'That Actually Happened.' }, editorial: { defaultFormat: 'ANTHOLOGY' } });

    const p = (await s.call('POST', '/api/projects', tulipInput)).json() as ProjectDetailView;
    const put = (channel: string | null) => s.call('PUT', `/api/projects/${p.id}/channel`, { channel });
    const inHe = await put(he);
    expect(inHe.statusCode).toBe(200);
    expect(inHe.json()).toMatchObject({ projectId: p.id, channel: { slug: he }, guide: { version: 1 } });
    // At IDEA: free to move, pinned to the new channel's newest version with its format.
    expect((await put('say-what')).json()).toMatchObject({ channel: { slug: 'say-what' }, guide: { version: 2 } });
    expect(await resolveChannelConfig(db, p.id)).toMatchObject({ pinned: true, guide: { version: 2 }, profile: { identity: { tagline: 'That Actually Happened.' } }, format: { key: 'ANTHOLOGY' } });

    // Once its work has started (research on): moving to another channel or out of it is refused, and says how to go back.
    await db.project.update({ where: { id: p.id }, data: { status: 'RESEARCHING' } });
    const moved = await put(he);
    expect(moved.statusCode).toBe(409);
    expect(moved.json().message).toMatch(/is at RESEARCHING, made under Say What\?'s guide, so it cannot move to another channel: rewind it to IDEA first/);
    const left = await put(null);
    expect(left.statusCode).toBe(409);
    expect(left.json().message).toMatch(/cannot leave its channel: rewind it to IDEA first/);
    // The same channel again is fine and keeps the pin, even with a newer version out.
    expect((await s.call('POST', '/api/channels/say-what/guide/rules', { area: 'other', text: 'Name the source on screen.' })).statusCode).toBe(201);
    const same = await put('say-what');
    expect(same.statusCode).toBe(200);
    expect(same.json()).toMatchObject({ guide: { version: 2 } });
    expect((await db.project.findUniqueOrThrow({ where: { id: p.id } })).channelId).not.toBeNull();

    // A project that failed in script review or in research counts where it failed.
    await db.project.update({ where: { id: p.id }, data: { status: 'FAILED', failedFromStatus: 'SCRIPT_REVIEW' } });
    expect((await put(he)).statusCode).toBe(409);
    await db.project.update({ where: { id: p.id }, data: { status: 'FAILED', failedFromStatus: 'RESEARCHING' } });
    expect((await put(he)).json().message).toMatch(/is failed at RESEARCHING, made under Say What\?'s guide/);
    // Rewound to IDEA it moves, and takes the new channel's format (the anthology belonged to Say What?).
    await db.project.update({ where: { id: p.id }, data: { status: 'IDEA', failedFromStatus: null } });
    expect((await put(he)).json()).toMatchObject({ channel: { slug: he }, guide: { version: 1 } });
    expect(await resolveChannelConfig(db, p.id)).toMatchObject({ format: { key: 'SINGLE_FILM' }, minutes: { min: 8, max: 15 } });

    // A project in no channel may be put in one at any stage (it has no other channel's guide to keep).
    const loose = (await s.call('POST', '/api/projects', { ...tulipInput, title: 'Loose', workingTitle: 'Loose' })).json() as ProjectDetailView;
    await db.project.update({ where: { id: loose.id }, data: { status: 'SCRIPT_DRAFT' } });
    const bound = await s.call('PUT', `/api/projects/${loose.id}/channel`, { channel: 'say-what' });
    expect(bound.statusCode).toBe(200);
    expect(bound.json()).toMatchObject({ channel: { slug: 'say-what' }, guide: { version: 3 } });
  });

  it("sets a channel's profile as a whole new version, its creative fields stated and its references the channel's own", async () => {
    const s = await start();
    const { channelId: heId } = await seedAnimationLibrary(db);
    await sayWhat();
    const sw = await db.channel.findUniqueOrThrow({ where: { slug: 'say-what' } });
    const p = (await s.call('POST', '/api/projects', tulipInput)).json() as ProjectDetailView;
    expect((await s.call('PUT', `/api/projects/${p.id}/channel`, { channel: 'say-what' })).json()).toMatchObject({ guide: { version: 1 } });
    const setProfile = (profile: unknown) => s.call('PUT', '/api/channels/say-what/profile', { profile });

    // A profile that leaves its creative fields to the defaults is refused (it would be History & Economics').
    const partial = await setProfile({ identity: { tagline: 'That Actually Happened.' } });
    expect(partial.statusCode).toBe(400);
    expect(JSON.stringify(partial.json())).toMatch(/a new profile states this \(it has no default\)/);

    // A new version with the profile; the presenter not drawn yet is pending; the pinned project keeps v1.
    const tighter = { ...SAY_WHAT_PROFILE_V1, thumbnail: { ...SAY_WHAT_PROFILE_V1.thumbnail, maxWords: 3 } };
    const set = await setProfile(tighter);
    expect(set.statusCode).toBe(200);
    expect(set.json()).toMatchObject({ guide: { version: 2 }, changed: true, pending: [expect.stringMatching(/presenter .* is not in the say-what cast library yet/)] });
    expect((await db.channelStyleGuide.findFirstOrThrow({ where: { channelId: sw.id, version: 2 } })).profile).toMatchObject({ thumbnail: { maxWords: 3 } });
    expect((await resolveChannelConfig(db, p.id)).profile.thumbnail.maxWords).toBe(4);
    expect((await setProfile(tighter)).json()).toMatchObject({ guide: { version: 2 }, changed: false });

    // References must be the channel's own: an asset of another channel's library, an unknown or archived visual profile.
    const theirs = await db.mediaAsset.create({ data: { channelId: heId, kind: 'IMAGE', storageKey: `test/${randomUUID()}.png`, mimeType: 'image/png' } });
    const brand = NewChannelProfile.parse(tighter).brand;
    const withAsset = (assetId: string) => ({ ...tighter, brand: { ...brand, assets: brand.assets.map((a) => (a.key === 'mascot-master' ? { ...a, assetId } : a)) } });
    const foreign = await setProfile(withAsset(theirs.id));
    expect(foreign.statusCode).toBe(409);
    expect(foreign.json().message).toMatch(/asset .* is not in the say-what library/);
    const ours = await db.mediaAsset.create({ data: { channelId: sw.id, kind: 'MUSIC', storageKey: `test/${randomUUID()}.wav`, mimeType: 'audio/wav' } });
    const wrongType = await setProfile(withAsset(ours.id));
    expect(wrongType.statusCode).toBe(409);
    expect(wrongType.json().message).toMatch(/a mascot-master cannot be audio\/wav/);
    const master = await db.mediaAsset.create({ data: { channelId: sw.id, kind: 'IMAGE', storageKey: `test/${randomUUID()}.svg`, mimeType: 'image/svg+xml' } });
    expect((await setProfile(withAsset(master.id))).json()).toMatchObject({ guide: { version: 3 }, changed: true });
    expect((await setProfile({ ...tighter, visual: { ...tighter.visual, visualProfileFamilyId: randomUUID() } })).statusCode).toBe(404);
    const archived = await db.visualProfileFamily.create({ data: { name: 'Retired look', archivedAt: new Date() } });
    expect((await setProfile({ ...tighter, visual: { ...tighter.visual, visualProfileFamilyId: archived.id } })).json().message).toMatch(/"Retired look" is archived/);
  });

  it("judges the pictures of a production by its channel's stage: Say What?'s presenter in the framing only, History & Economics' characters in every scene", async () => {
    const s = await start();
    await seedAnimationLibrary(db);
    await sayWhat();
    const say = (await s.call('POST', '/api/projects', tulipInput)).json() as ProjectDetailView;
    expect((await s.call('PUT', `/api/projects/${say.id}/channel`, { channel: 'say-what' })).statusCode).toBe(200);
    const he = (await s.call('POST', '/api/projects', { ...tulipInput, title: 'Tulips again', workingTitle: 'Tulips again' })).json() as ProjectDetailView;
    expect((await s.call('PUT', `/api/projects/${he.id}/channel`, { channel: HISTORY_ECONOMICS_CHANNEL.slug })).statusCode).toBe(200);

    const render = await s.c.judge.rubric(say.id, 'ANIMATION');
    expect(render.version).toBe('animation-presenter.1+guide.1');
    expect(render.criteria[0]).toMatchObject({ id: 'on-screen', label: 'Who is on screen' });
    expect((await s.c.judge.rubric(say.id, 'STORYBOARD')).criteria.map((c) => c.id)).toContain('presenter-framing');
    // History & Economics keeps its base rubrics: characters on stage in every scene.
    const heRender = await s.c.judge.rubric(he.id, 'ANIMATION');
    expect(heRender.version).toMatch(/^animation\.1\+guide\.\d+$/);
    expect(heRender.criteria.slice(0, BASE_RUBRICS.ANIMATION.criteria.length)).toEqual(BASE_RUBRICS.ANIMATION.criteria);
  });

  it('refuses a new channel whose profile names a visual profile the library does not have, or an archived one', async () => {
    const guide = (visualProfileFamilyId: string | null) => ({ ...historyEconomicsGuide(new Date().toISOString()), profile: { ...SAY_WHAT_PROFILE_V1, visual: { ...SAY_WHAT_PROFILE_V1.visual, visualProfileFamilyId } } });
    const create = (visualProfileFamilyId: string | null) => createChannel(db, { slug: 'say-what', name: 'Say What?', niche: null, guide: guide(visualProfileFamilyId) }, 'test');
    const gone = randomUUID();
    await expect(create(gone)).rejects.toThrow(gone);
    const archived = await db.visualProfileFamily.create({ data: { name: 'Retired look', archivedAt: new Date() } });
    await expect(create(archived.id)).rejects.toThrow(/"Retired look" is archived/);
    expect(await db.channel.findUnique({ where: { slug: 'say-what' } })).toBeNull();
    const drawn = await db.visualProfileFamily.create({ data: { name: 'Drawn look' } });
    expect((await create(drawn.id)).content.profile.visual.visualProfileFamilyId).toBe(drawn.id);
  });

  it('refuses a profile whose image model the (real) image provider has no price for; MOCK pictures take any', async () => {
    const mock = createProviders(ALL_MOCK).image;
    const priced = {
      ...mock,
      info: { kind: 'IMAGE' as const, name: 'priced-image', mock: false, rates: [{ provider: 'priced-image', model: 'priced-model', unit: 'IMAGES' as const, usdPerUnit: 0.004 }] },
      defaults: { model: 'priced-model' },
      estimateCostUsd: (r: { width: number; height: number; model?: string }) => ((r.model ?? 'priced-model') === 'priced-model' ? { usd: 0.003, source: 'test price' } : { usd: null, source: 'no price (test)' }),
      check: async () => ({ ok: true, detail: 'test' }),
    };
    const s = await start({ image: priced });
    await sayWhat();
    const withModel = (imageModel: string | null) => ({ ...SAY_WHAT_PROFILE_V1, production: { ...SAY_WHAT_PROFILE_V1.production, imageModel } });
    const refused = await s.call('PUT', '/api/channels/say-what/profile', { profile: withModel('unpriced-model') });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().message).toBe('The image model "unpriced-model" has no price with the priced-image image provider (priced: priced-model): the channel\'s renders could not keep their ceiling. Name a priced model, or none (the provider\'s default)');
    expect((await s.call('PUT', '/api/channels/say-what/profile', { profile: withModel('priced-model') })).json()).toMatchObject({ changed: true });
    expect((await s.call('PUT', '/api/channels/say-what/profile', { profile: withModel(null) })).json()).toMatchObject({ changed: true });
    // MOCK pictures cost $0 whatever the model.
    const m = await start();
    expect((await m.call('PUT', '/api/channels/say-what/profile', { profile: withModel('unpriced-model') })).json()).toMatchObject({ changed: true });
  });

  it("switches the captions burned into the picture off through the channel's profile, for the renders of its new version", async () => {
    const s = await start();
    await sayWhat();
    const before = await getEffectiveGuide(db, 'say-what');
    expect(renderLookOf(before.content).captions).toBe('subtitle');
    const off = { ...SAY_WHAT_PROFILE_V1, visual: { ...SAY_WHAT_PROFILE_V1.visual, burnInCaptions: false } };
    const r = await s.call('PUT', '/api/channels/say-what/profile', { profile: off });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ changed: true });
    const after = await getEffectiveGuide(db, 'say-what');
    expect(after.version).toBe(before.version + 1);
    expect(after.content.profile.visual.burnInCaptions).toBe(false);
    // What the render of a project pinned to the new version draws: no captions, the same render style.
    expect(renderLookOf(after.content)).toEqual({ style: renderLookOf(before.content).style, captions: null });
    // Only a boolean.
    const bad = await s.call('PUT', '/api/channels/say-what/profile', { profile: { ...off, visual: { ...off.visual, burnInCaptions: 'off' } } });
    expect(bad.statusCode).toBe(400);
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

    // A channel with no guide version at all is a broken channel, not a choice: escalated too, never judged with the base rubric.
    await db.channel.create({ data: { slug: 'no-guide', name: 'No guide' } });
    const q = (await s.call('POST', '/api/projects', { ...tulipInput, title: 'Unguided', workingTitle: 'Unguided' })).json() as ProjectDetailView;
    expect((await s.call('PUT', `/api/projects/${q.id}/channel`, { channel: 'no-guide' })).json()).toMatchObject({ channel: { slug: 'no-guide' }, guide: null });
    const none = await s.c.judge.judge(q.id, 'SCRIPT', { level: 'L1', advisory: false, capUsd: 5, artifact: { ...artifact, id: randomUUID() } });
    expect(none!.judgement).toMatchObject({ verdict: 'ESCALATE', precheck: true, model: null });
    expect(none!.judgement.summary).toMatch(/cannot be judged: the channel's guide cannot be read \(Channel no-guide has no style guide\)/);
    expect(await db.providerCall.count()).toBe(0);
  });
});
