import { randomBytes, randomUUID } from 'node:crypto';
import { EPISODE_FINAL_WORDS, EPISODE_STATUS_CHANGED, type EpisodeFinalView, type EpisodePageView, type EpisodesOutView, type EpisodeSummaryView } from '@docengine/core';
import { EPISODE_DIRECTOR_WAITING, GATE2_REJECTED, STALE_CUT, YouTubeClient, tokenKey } from '@docengine/judge';
import { ALL_MOCK, createProviders } from '@docengine/providers';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { seedEpisodeFrame, seedSayWhatChannel } from '../../../../test/fixtures/episode-frame.ts';
import { connectChannel, gate2Episode, publishedEpisode, scriptedPlatform, type Gate2Options } from '../../../../test/fixtures/episode-gate2.ts';
import { useTestDatabase } from '../../../../test/helpers.ts';
import { buildApp } from '../app.ts';
import { createContainer, type AppContainer } from '../container.ts';
import { parseEnv } from '../env.ts';
import { PRIVACY_REQUIRED } from './episode-final.ts';

/**
 * Watch and approve's routes (V5, Gate 2) on the production wiring, behind EPISODES_ENABLED: the composite view of a
 * finished episode (its cut, the Judge, the final check, the package, the privacy the approval really uses, the
 * account), the owner's approval (the pilot private at once whatever is sent, SW-028; from episode 2 public on the date
 * sent) and "Not this one" (decideFinal's REJECT, its refusals passed through), what went out, and the Director's wait
 * sentence on the episode reads. A scripted upload platform, MOCK providers otherwise, a real database: nothing is paid.
 */

const db = useTestDatabase();
let open: { app: FastifyInstance; c: AppContainer }[] = [];

afterEach(async () => {
  for (const { app, c } of open) {
    await c.director?.settled();
    await c.publisher.settled();
    await app.close();
    await c.close();
  }
  open = [];
});

const PILOT_TITLES = ['The Hanoi rat bounty', "Diocletian's price edict", 'The Kipper- und Wipperzeit'];
const PACKAGE_TITLES = ['Hanoi paid a bounty for every rat tail', 'The emperor who fixed every price', 'When Germany clipped its own coins'];

async function start(extra: Record<string, string> = {}, o: { noPublishingClient?: boolean } = {}) {
  const env = parseEnv({
    DATABASE_URL: process.env.TEST_DATABASE_URL!,
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    WEB_DIST_DIR: '/nonexistent',
    EPISODES_ENABLED: 'true',
    QA_MODEL: 'checker-model',
    TOKEN_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
    ...extra,
  });
  const platform = scriptedPlatform();
  const providers = createProviders(ALL_MOCK);
  const c = createContainer(env, pino({ level: 'silent' }), { db, providers, ...(o.noPublishingClient ? {} : { youtube: new YouTubeClient({ clientId: 'test-client', clientSecret: 'test-secret', fetch: platform.fetch }) }) });
  const app = await buildApp(c);
  open.push({ app, c });
  const get = (url: string) => app.inject({ method: 'GET', url });
  const post = (url: string, payload: object = {}) => app.inject({ method: 'POST', url, payload });
  const ok = async <T>(res: Awaited<ReturnType<typeof get>>, code = 200): Promise<T> => {
    expect(res.statusCode, res.body.slice(0, 600)).toBe(code);
    return res.json<T>();
  };
  const key = tokenKey(env);
  /** An episode at Gate 2 (connected unless `connected: false`). */
  const atGate2 = (o: Gate2Options & { connected?: boolean } = {}) =>
    gate2Episode(db, providers.storage, { titles: PILOT_TITLES, theme: 'Fixes that backfired', packageTitles: PACKAGE_TITLES, ...(o.connected === false ? {} : { connectWith: key }), ...o });
  /** The Director's looks until the episode is at `status` (or three looks have passed). */
  const lookUntil = async (episodeId: string, status: string) => {
    for (let i = 0; i < 4; i++) {
      await c.director!.settled();
      if ((await db.episode.findUniqueOrThrow({ where: { id: episodeId } })).status === status) return;
      await c.director!.advance(episodeId, 'test');
    }
  };
  return { c, app, env, key, providers, platform, get, post, ok, atGate2, lookUntil };
}

const final = (id: string) => `/api/episodes/${id}/final`;
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;
/** No status names, codes or enum values in what the owner reads first. */
const PLAIN = /AWAITING|APPROVAL|PUBLISHED|PRODUCING|SW-028|Gate 2|\bv\d+\b|_[A-Z]/;

describe('Watch and approve (V5)', () => {
  it('answers a plain 404 on every route while episodes are switched off', async () => {
    const s = await start({ EPISODES_ENABLED: 'false' });
    const id = randomUUID();
    for (const res of [await s.get(final(id)), await s.post(final(id), { decision: 'APPROVE', cutId: randomUUID() }), await s.get('/api/episodes/out')]) {
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: 'NOT_FOUND', message: 'Episodes are switched off' });
    }
  });

  it('the pilot: the cut, the Judge, the final check, the package, private with no date and the plain note, the account, the cost', async () => {
    const s = await start();
    const g = await s.atGate2();
    const v = await s.ok<EpisodeFinalView>(await s.get(final(g.episodeId)));
    expect(v).toMatchObject({
      episodeId: g.episodeId,
      status: 'AWAITING_APPROVAL',
      title: 'Fixes that backfired',
      channel: { id: g.frame.channel.channelId, name: 'Say What?', status: 'ACTIVE' },
      pilot: true,
      cut: { id: g.cut.id, version: 1, videoUrl: `/api/media/${g.cut.assetId}`, stale: false },
      judge: { verdict: 'PASS', ready: true, line: 'The Judge: ready. Clear and well paced; the three stories hold together.' },
      qa: { passed: true, line: 'The final check found nothing to fix.' },
      package: { titles: PACKAGE_TITLES, proposedTitle: PACKAGE_TITLES[0], proposedThumbnail: 'subject-dominant', description: expect.stringContaining('fixes that backfired') },
      privacy: { privacy: 'private', publishAt: null, fixed: true, sentence: 'Private: only you see it' },
      account: { configured: true, connected: true, name: 'Say What?', longUploads: true, connectHref: expect.stringMatching(/^\/api\/channels\/[^/]+\/youtube\/connect$/) },
      canApprove: true,
      cannotApprove: null,
      canSendBack: true,
      publication: null,
      cost: { capUsd: 46, capSource: 'episode' },
    });
    expect(v.privacy.note).toMatch(/^The first episode of a channel goes up private, at once/);
    expect(v.package!.thumbnails.map((t) => t.layout)).toEqual(['subject-dominant', 'mascot-reaction', 'character-side']);
    expect(v.package!.thumbnails.every((t) => /^\/api\/media\//.test(t.url))).toBe(true);
    expect(v.proposedPublishAt).toMatch(ISO);
    // The chapters: the opening, each story under its title (a transition folds into the story after it), the ending.
    expect(v.cut!.chapters.map((c) => [c.title, c.segmentKey])).toEqual([
      ['Cold open', 'COLD_OPEN'],
      ['Introduction', 'INTRO'],
      [PILOT_TITLES[0], 'S1'],
      [PILOT_TITLES[1], 'S2'],
      [PILOT_TITLES[2], 'S3'],
      ['Conclusion', 'CONCLUSION'],
    ]);
    expect(v.cut!.chapters.map((c) => c.startMs)).toEqual([0, 20_000, 40_000, 340_000, 660_000, 980_000]);
    // "Not this one": decideFinal's places, a story by its title.
    expect(v.sendBack.places.map((p) => [p.label, p.target])).toEqual([
      ['The title or thumbnail', ['PACKAGE']],
      ['The opening', ['COLD_OPEN', 'INTRO']],
      [PILOT_TITLES[0], ['S1']],
      [PILOT_TITLES[1], ['S2']],
      [PILOT_TITLES[2], ['S3']],
      ['The links between stories', ['T1', 'T2']],
      ['The ending', ['CONCLUSION']],
      ['The whole episode: stop it', ['EPISODE']],
    ]);
    const words = [v.judge!.line, v.qa!.line, v.privacy.sentence, v.privacy.note, ...v.sendBack.places.map((p) => p.label)].join(' ');
    expect(words).not.toMatch(PLAIN);
    // A 404 for an episode that does not exist.
    expect((await s.get(final(randomUUID()))).statusCode).toBe(404);
    expect((await s.get(final('not-an-id'))).statusCode).toBe(404);
  });

  it('4K (KI-751): plays the 2160p master\'s lighter copy when the cut has one and says so, on this page and the episode\'s; the master otherwise', async () => {
    const s = await start();
    const g = await s.atGate2();
    // Without a copy: the master, nothing said.
    const before = await s.ok<EpisodeFinalView>(await s.get(final(g.episodeId)));
    expect(before.cut).toMatchObject({ videoUrl: `/api/media/${g.cut.assetId}`, watchCopy: false });
    const copy = await db.mediaAsset.create({ data: { projectId: g.frame.frameProjectId, kind: 'RENDER', storageKey: `test/episode/${randomUUID()}.mp4`, mimeType: 'video/mp4', sizeBytes: BigInt(1024), checksumSha256: randomBytes(32).toString('hex'), width: 1920, height: 1080, isMock: true } });
    const cut = await db.episodeCut.findUniqueOrThrow({ where: { id: g.cut.id } });
    await db.episodeCut.update({
      where: { id: g.cut.id },
      data: { manifest: { ...(cut.manifest as Record<string, unknown>), master: { resolution: '2160p', width: 3840, height: 2160, scale: 2, crf: 20, maxrateKbps: 40_000 }, watch: { assetId: copy.id, width: 1920, height: 1080, crf: 23, maxrateKbps: 8_000 } } },
    });
    const v = await s.ok<EpisodeFinalView>(await s.get(final(g.episodeId)));
    expect(v.cut).toMatchObject({ id: g.cut.id, videoUrl: `/api/media/${copy.id}`, watchCopy: true, stale: false });
    expect(EPISODE_FINAL_WORDS.watchCopy).not.toMatch(PLAIN);
    // Approving still sends the master: the page's checks read the master's file, not the copy's.
    expect(v).toMatchObject({ canApprove: true, cannotApprove: null });
    const page = await s.ok<EpisodePageView>(await s.get(`/api/episodes/${g.episodeId}`));
    expect(page.cuts.find((c) => c.id === g.cut.id)?.videoUrl).toBe(`/api/media/${copy.id}`);
  });

  it('a second episode, with one published before it: public on the proposed date', async () => {
    const s = await start();
    const first = await s.atGate2();
    await publishedEpisode(db, first, { uploadedAt: new Date(Date.now() - 86_400_000) });
    const g = await s.atGate2({ channel: first.frame.channel, connected: false });
    const v = await s.ok<EpisodeFinalView>(await s.get(final(g.episodeId)));
    expect(v).toMatchObject({ pilot: false, privacy: { privacy: 'public', fixed: false, note: null, sentence: 'Public' }, canApprove: true });
    expect(v.privacy.publishAt).toBe(v.proposedPublishAt);
    // The proposal: 17:00 UTC, at least 48 h ahead and 72 h after the channel's last publication.
    const at = new Date(v.privacy.publishAt!);
    expect(at.getUTCHours()).toBe(17);
    expect(at.getTime()).toBeGreaterThan(Date.now() + 48 * 3_600_000);
    // The pilot is still the pilot once it is out.
    expect(await s.ok<EpisodeFinalView>(await s.get(final(first.episodeId)))).toMatchObject({ pilot: true, status: 'PUBLISHED', canApprove: false, cannotApprove: 'It is out already' });
  });

  it("approving the pilot sends what the card shows (public, a date): it uploads private at once with no date; then uploading, then out", async () => {
    const s = await start();
    const g = await s.atGate2();
    const asked = new Date(Date.now() + 3 * 86_400_000).toISOString();
    const res = await s.ok<{ decision: { decision: string; publication: { privacy: string; publishAt: string | null } }; final: EpisodeFinalView }>(
      await s.post(final(g.episodeId), { decision: 'APPROVE', cutId: g.cut.id, title: PACKAGE_TITLES[1], thumbnail: 'mascot-reaction', privacy: 'public', publishAt: asked }),
    );
    expect(res.decision).toMatchObject({ decision: 'APPROVE', publication: { privacy: 'private', publishAt: null } });
    // While it uploads: approved, nothing more to approve.
    expect(res.final).toMatchObject({ status: 'APPROVED', canApprove: false, canSendBack: false, publication: { privacy: 'private', publishAt: null, title: PACKAGE_TITLES[1] } });
    expect(['SCHEDULED', 'UPLOADING', 'PUBLISHED']).toContain(res.final.publication!.status);
    // Said of the upload as it stands: the view may be read before or after the last byte.
    const said = EPISODE_FINAL_WORDS.cannot;
    expect(res.final.publication!.status === 'PUBLISHED' ? [said.published] : [said.approved, said.approvedVideoOut]).toContain(res.final.cannotApprove);
    await s.c.publisher.settled();
    expect(s.platform.sessions).toEqual([{ title: PACKAGE_TITLES[1], privacyStatus: 'private', publishAt: null }]);
    expect(s.platform.sent).toEqual([g.master.byteLength]);
    const approval = await db.approval.findFirstOrThrow({ where: { episodeCutId: g.cut.id, gate: 'FINAL_VIDEO' } });
    expect(approval).toMatchObject({ decision: 'APPROVED', decidedBy: 'dashboard' });
    expect(approval.notes).toContain('mascot-reaction thumbnail');
    // GET while APPROVED: the upload is done, the Director has not recorded it yet.
    const approved = await s.ok<EpisodeFinalView>(await s.get(final(g.episodeId)));
    expect(approved).toMatchObject({ status: 'APPROVED', canApprove: false, publication: { status: 'PUBLISHED', privacy: 'private', url: expect.stringContaining('video-e2e-1') } });
    // After PUBLISHED: the link, the privacy it went out with, the final cost.
    await s.lookUntil(g.episodeId, 'PUBLISHED');
    const out = await s.ok<EpisodeFinalView>(await s.get(final(g.episodeId)));
    expect(out).toMatchObject({ status: 'PUBLISHED', pilot: true, canApprove: false, cannotApprove: 'It is out already', publication: { status: 'PUBLISHED', sentence: 'Out on YouTube, private', privacy: 'private', publishAt: null }, cost: { capUsd: 46 } });
    const list = await s.ok<EpisodesOutView>(await s.get('/api/episodes/out'));
    expect(list.next).toEqual([]);
    expect(list.out).toEqual([
      expect.objectContaining({ episodeId: g.episodeId, href: `/episodes/${g.episodeId}`, pilot: true, title: PACKAGE_TITLES[1], status: 'PUBLISHED', privacy: 'private', url: expect.stringContaining('video-e2e-1'), line: '17 min · private on YouTube', thumbnailUrl: expect.stringMatching(/^\/api\/media\//) }),
    ]);
  });

  it("a failed upload's Details say the failure in plain words; the platform's text stays in the publication's record (KI-383)", async () => {
    const s = await start();
    const g = await s.atGate2();
    await s.ok(await s.post(final(g.episodeId), { decision: 'APPROVE', cutId: g.cut.id, title: PACKAGE_TITLES[0], thumbnail: 'mascot-reaction', privacy: 'private' }));
    await s.c.publisher.settled();
    // The platform refused it, as the Publisher records a refusal.
    const raw = 'the platform refused it: 403 {"error":{"code":403,"errors":[{"reason":"forbidden","message":"The request cannot be completed"}]}}';
    const pub = await db.publication.findFirstOrThrow({ where: { episodeCutId: g.cut.id } });
    await db.publication.update({ where: { id: pub.id }, data: { status: 'FAILED', externalVideoId: null, url: null, uploadedAt: null, error: raw } });
    const v = await s.ok<EpisodeFinalView>(await s.get(final(g.episodeId)));
    expect(v.publication).toMatchObject({ status: 'FAILED', sentence: 'The upload did not go through', error: 'The platform refused the video. What the platform said is kept with the episode’s record, for whoever looks into it.' });
    expect(v.publication!.error).not.toMatch(/403|forbidden|[{}]/);
    expect((await db.publication.findUniqueOrThrow({ where: { id: pub.id } })).error).toBe(raw);
  });

  it('approving a second episode sends public and the date explicitly; without a privacy it is refused', async () => {
    const s = await start();
    const first = await s.atGate2();
    await publishedEpisode(db, first);
    const g = await s.atGate2({ channel: first.frame.channel, connected: false });
    const v = await s.ok<EpisodeFinalView>(await s.get(final(g.episodeId)));
    const refused = await s.post(final(g.episodeId), { decision: 'APPROVE', cutId: g.cut.id, title: v.package!.proposedTitle });
    expect(refused.statusCode).toBe(400);
    expect(refused.json()).toEqual({ error: 'VALIDATION_ERROR', message: PRIVACY_REQUIRED });
    const res = await s.ok<{ final: EpisodeFinalView }>(await s.post(final(g.episodeId), { decision: 'APPROVE', cutId: g.cut.id, title: v.package!.proposedTitle, thumbnail: v.package!.proposedThumbnail, privacy: 'public', publishAt: v.privacy.publishAt }));
    expect(res.final).toMatchObject({ status: 'APPROVED', pilot: false, publication: { privacy: 'public', publishAt: v.privacy.publishAt } });
    await s.c.publisher.settled();
    // Uploaded private with its public time: the platform makes it public then.
    expect(s.platform.sessions).toEqual([{ title: PACKAGE_TITLES[0], privacyStatus: 'private', publishAt: v.privacy.publishAt }]);
    const list = await s.ok<EpisodesOutView>(await s.get('/api/episodes/out'));
    expect(list.next.map((i) => [i.episodeId, i.pilot, i.privacy, i.publishAt])).toEqual([[g.episodeId, false, 'public', v.privacy.publishAt]]);
    expect(list.out.map((i) => [i.episodeId, i.pilot])).toEqual([[first.episodeId, true]]);
  });

  it('not connected: Approve cannot be tapped, says why in plain words, and is refused in the Publisher\'s words; watching and "Not this one" still work', async () => {
    const s = await start();
    const g = await s.atGate2({ connected: false });
    const v = await s.ok<EpisodeFinalView>(await s.get(final(g.episodeId)));
    expect(v).toMatchObject({ canApprove: false, cannotApprove: 'Connect YouTube first', canSendBack: true, account: { configured: true, connected: false, name: null }, cut: { videoUrl: `/api/media/${g.cut.assetId}` } });
    const refused = await s.post(final(g.episodeId), { decision: 'APPROVE', cutId: g.cut.id, privacy: 'private' });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().message).toBe('The channel is not connected to its publishing account: connect it on the channel page first');
    expect(await db.episode.findUniqueOrThrow({ where: { id: g.episodeId } })).toMatchObject({ status: 'AWAITING_APPROVAL' });
    // Connected, but long uploads not allowed yet: why, plainly.
    await connectChannel(db, g.frame.channel.channelId, s.key, { longUploads: null });
    expect(await s.ok<EpisodeFinalView>(await s.get(final(g.episodeId)))).toMatchObject({ canApprove: false, cannotApprove: expect.stringMatching(/^Your YouTube account cannot take videos over 15 minutes yet/) });
  });

  it('a server with no publishing client: Approve is refused in the words the page shows, nothing is recorded or queued (PILOT-DRY)', async () => {
    const s = await start({}, { noPublishingClient: true });
    const g = await s.atGate2();
    const v = await s.ok<EpisodeFinalView>(await s.get(final(g.episodeId)));
    const words = EPISODE_FINAL_WORDS.cannot.notConfigured;
    expect(v).toMatchObject({ canApprove: false, cannotApprove: words, canSendBack: true, account: { configured: false, connected: true } });
    for (const body of [{ decision: 'APPROVE', cutId: g.cut.id, privacy: 'private' }, { decision: 'APPROVE', cutId: g.cut.id }]) {
      const refused = await s.post(final(g.episodeId), body);
      expect(refused.statusCode).toBe(409);
      expect(refused.json()).toEqual({ error: 'CONFLICT', message: words });
    }
    expect(await db.episode.findUniqueOrThrow({ where: { id: g.episodeId } })).toMatchObject({ status: 'AWAITING_APPROVAL' });
    expect(await db.publication.count({ where: { episodeCutId: g.cut.id } })).toBe(0);
    expect(s.platform.sessions).toEqual([]);
    // "Not this one" still works without a publishing client.
    const back = await s.post(final(g.episodeId), { decision: 'REJECT', cutId: g.cut.id, reason: 'The opening says too little about the rats.', target: ['COLD_OPEN'], kind: 'words' });
    expect(back.statusCode, back.body.slice(0, 400)).toBe(200);
  });

  it('"Not this one": refused without a cut (400) or for a cut no longer waiting (409); a good one sends the episode back to production', async () => {
    const s = await start();
    const g = await s.atGate2();
    const noCut = await s.post(final(g.episodeId), { decision: 'REJECT', reason: 'The opening says too little about the rats.', target: ['COLD_OPEN'], kind: 'words' });
    expect(noCut.statusCode).toBe(400);
    expect(noCut.json()).toMatchObject({ error: 'VALIDATION_ERROR' });
    expect((await s.post(final(g.episodeId), { decision: 'REJECT', cutId: g.cut.id, reason: 'short', target: ['COLD_OPEN'] })).statusCode).toBe(400);

    // A newer cut was made meanwhile: the owner's cut is stale.
    const v2 = await db.episodeCut.create({ data: { episodeId: g.episodeId, version: 2, orderVersion: 1, status: 'ASSEMBLING', manifest: {}, manifestHash: 'test-v2' } });
    const stale = await s.post(final(g.episodeId), { decision: 'REJECT', cutId: g.cut.id, reason: 'The opening says too little about the rats.', target: ['COLD_OPEN'], kind: 'words' });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().message).toBe(STALE_CUT);
    // The page still shows the newest cut with a video, as stale, and says so.
    expect(await s.ok<EpisodeFinalView>(await s.get(final(g.episodeId)))).toMatchObject({ cut: { id: g.cut.id, stale: true }, canApprove: false, cannotApprove: 'That cut is no longer the one waiting for you: a newer one is being made', canSendBack: false });
    await db.episodeCut.delete({ where: { id: v2.id } });

    // A good one: what is wrong and where, in decideFinal's shape. The Director sends the episode back to production.
    const res = await s.ok<{ decision: { decision: string; target: string[] }; final: EpisodeFinalView }>(await s.post(final(g.episodeId), { decision: 'REJECT', cutId: g.cut.id, reason: `${PILOT_TITLES[0]}: what's said. It says too little about the rats.`, target: ['S1'], kind: 'words' }));
    expect(res.decision).toMatchObject({ decision: 'REJECT', target: ['S1'] });
    // Until the Director moves it, the page says it was sent back (not that a newer cut is being made).
    expect(res.final).toMatchObject({ cut: { stale: true }, canApprove: false, canSendBack: false, cannotApprove: 'You sent it back to be fixed: the next cut comes here when it is ready' });
    expect(await db.episodeCut.findUniqueOrThrow({ where: { id: g.cut.id } })).toMatchObject({ status: 'REJECTED', rejectedBy: 'dashboard', rejectionTarget: ['S1'] });
    expect(await db.projectEvent.count({ where: { projectId: g.frame.frameProjectId, type: GATE2_REJECTED } })).toBe(1);
    await s.lookUntil(g.episodeId, 'PRODUCING');
    expect(await db.episode.findUniqueOrThrow({ where: { id: g.episodeId } })).toMatchObject({ status: 'PRODUCING', holdReason: null });
    const moved = await db.projectEvent.findFirstOrThrow({ where: { projectId: g.frame.frameProjectId, type: EPISODE_STATUS_CHANGED }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] });
    expect(moved.data).toMatchObject({ from: 'AWAITING_APPROVAL', to: 'PRODUCING' });
    // Nothing more to decide on the rejected cut.
    expect(await s.ok<EpisodeFinalView>(await s.get(final(g.episodeId)))).toMatchObject({ status: 'PRODUCING', canApprove: false, canSendBack: false, cut: { stale: true } });
  });
});

describe("the Director's wait sentence on the episode reads (V5)", () => {
  it('is shown in plain words while the episode is not held and still at its status, with how long nothing has moved; hidden otherwise', async () => {
    const s = await start();
    const f = await seedEpisodeFrame(db, { channel: await seedSayWhatChannel(db), episodeStatus: 'ASSEMBLING' });
    const wait = (data: Record<string, unknown>, createdAt = new Date()) =>
      db.projectEvent.create({ data: { projectId: f.frameProjectId, type: EPISODE_DIRECTOR_WAITING, message: 'test', createdAt, data: { episodeId: f.episodeId, status: 'ASSEMBLING', orderVersion: 1, fingerprint: 'f', looks: 0, idle: false, since: createdAt.toISOString(), ...data } } });
    const page = async () => (await s.ok<EpisodePageView>(await s.get(`/api/episodes/${f.episodeId}`))).waiting;
    const summary = async () => (await s.ok<{ items: EpisodeSummaryView[] }>(await s.get('/api/episodes'))).items.find((e) => e.id === f.episodeId)!.waiting;

    expect(await page()).toBeNull();
    await wait({ why: 'QA reviews cut v1' }, new Date(Date.now() - 60_000));
    await wait({ why: 'cut v1 is being assembled' });
    expect(await page()).toMatchObject({ sentence: 'The video is being put together', why: 'cut v1 is being assembled', idle: false, idleMinutes: null });
    expect(await summary()).toMatchObject({ sentence: 'The video is being put together' });
    // Nothing in progress: how long nothing has moved.
    await wait({ why: "the frame's 5 parts are rendering (2 done)", idle: true, looks: 3, since: new Date(Date.now() - 6 * 60_000).toISOString() });
    expect(await page()).toMatchObject({ sentence: "The presenter's 5 parts are being made (2 done), and nothing has moved for 6 min", idle: true, idleMinutes: 6 });
    // Another episode's sentence on the same frame is never this one's.
    await wait({ episodeId: randomUUID(), why: 'cut v9 is being assembled' });
    expect(await page()).toMatchObject({ idleMinutes: 6 });
    // Held: the hold speaks, not the wait.
    await db.episode.update({ where: { id: f.episodeId }, data: { holdReason: 'job-failed: stalled', heldAt: new Date() } });
    expect(await page()).toBeNull();
    expect(await summary()).toBeNull();
    // The episode moved on: the sentence of the step before is not shown.
    await db.episode.update({ where: { id: f.episodeId }, data: { holdReason: null, heldAt: null, status: 'QA' } });
    expect(await page()).toBeNull();
    expect(await summary()).toBeNull();
  });
});
