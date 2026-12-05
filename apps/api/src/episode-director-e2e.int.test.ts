import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createChannel } from '@docengine/animation';
import { SAY_WHAT_PROFILE, sayWhatGuide } from '@docengine/channel';
import { DEFAULT_DELIVERY, EPISODE_CANCELLED, EPISODE_ESCALATED, EPISODE_STATUS_CHANGED, EpisodeCancelledData, EpisodeEscalatedData, EpisodeStatusChangedData, spokenWordCount, type PitchCandidate, type StoryTone } from '@docengine/core';
import type { Prisma } from '@docengine/database';
import { EPISODE_FIX_ROUTED, EPISODE_PACKAGE_TASK, EPISODE_PITCH_TASK, PILOT_PRIVACY_NOTE, YouTubeClient, episodeCostReport, seal, tokenKey } from '@docengine/judge';
import { CountingSearch, FakePitchAI, pitchStory, themedPitch } from '@docengine/judge/episodes/testing';
import { FakeStudioAI } from '@docengine/judge/testing';
import { ALL_MOCK, buildAssetKey, createProviders, fileStorage, type AIProvider, type ObjectGenerationRequest, type ObjectGenerationResult, type ProviderInfo, type ProviderSet, type TextGenerationResult } from '@docengine/providers';
import { pino } from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { qaDone } from '../../../modules/judge/src/episodes/finish-fixtures.ts';
import { testVideoArgs } from '../../../modules/episode-media/src/testing.ts';
import { runFfmpeg, sha256 } from '../../../modules/episode-media/src/tools.ts';
import { researched, scriptApproved } from '../../../test/fixtures/episode-director.ts';
import { scriptedPlatform } from '../../../test/fixtures/episode-gate2.ts';
import { cancelQueued, frameNarrated, frameRenderSettled, narrated, renderPassed, storiesOf, voiceProfile, withinCap } from '../../../test/fixtures/episode-production.ts';
import { useTestDatabase } from '../../../test/helpers.ts';
import { createContainer, type AppContainer } from './container.ts';
import { loadEpisodePage } from './episode-views.ts';
import { parseEnv } from './env.ts';

/**
 * The EpisodeDirector end to end on the production wiring (docs/design/ANTHOLOGY_EPISODES.md §12.4; the A5b plan's
 * e2e): the owner's pilot, the three money stories they named (the Hanoi rat bounty of 1902, Diocletian's price edict
 * of 301 AD, the Kipper- und Wipperzeit of the 1620s), pitched, approved at Gate 1, commissioned and scripted; its
 * running order sent back by the Judge with no other order the rules allow, held for the owner (no-other-order) and
 * gone on with (PROCEED); narrated, produced (the stories' renders passed as their segments, the frame written,
 * narrated and rendered), assembled, QA'd, packaged and judged at FINAL once; at Gate 2 the owner's approval uploads it
 * private with no publish time, whatever was asked (SW-028: it is the pilot), through a scripted platform; then
 * PUBLISHED with its cost report frozen.
 *
 * Real: the container's Director, Autopilot, Judge, EpisodeService, Packager and Publisher, the job runner for the
 * pitch, a real database. Scripted: the models (the pitch writer, the Judge, the Packager) and search; the facts the
 * media jobs leave (a narration, a story's render passed by the Judge, the frame's script and its render, the cut's
 * master, the QA report) written by hand as their stages leave them (A5b2's production fixtures, the finish fixtures),
 * the master a real short MP4. MOCK providers otherwise: nothing is paid and nothing leaves the process. It passes twice
 * in a row.
 */

const db = useTestDatabase();
let open: AppContainer[] = [];
let dirs: string[] = [];

afterEach(async () => {
  for (const c of open) await c.close();
  open = [];
  for (const d of dirs) await rm(d, { recursive: true, force: true });
  dirs = [];
});

/** The stories the owner named for the pilot, in their order. */
const NAMED = ['Hanoi rat bounty, 1902', "Diocletian's price edict, 301 AD", 'Kipper- und Wipperzeit, 1620s'];

/** Each named story as the pitch writer gives it, and the claims its research finds (C001 and C002, cited by its script). */
const PILOT: { story: Parameters<typeof pitchStory>[0]; claims: [string, string] }[] = [
  {
    story: { title: 'The Great Hanoi Rat Hunt', subjectKey: 'Hanoi rat massacre, 1902', subject: 'economics', era: '1902', region: 'French Indochina, Hanoi', tone: 'ABSURD', score: 8.4 },
    claims: ['In 1902 the French administration in Hanoi paid a bounty for every rat tail brought in (test).', 'Hanoi rat catchers cut off the tails and let the rats go to breed more (test).'],
  },
  {
    story: { title: 'The Emperor Who Fixed Every Price', subjectKey: "Diocletian's Edict on Maximum Prices, 301", subject: 'economics', era: '301 AD', region: 'Roman Empire', tone: 'SCANDAL', score: 8.2 },
    claims: ['In 301 Diocletian fixed a maximum price for the goods of the empire (test).', 'Merchants hid their goods rather than sell them at the fixed prices (test).'],
  },
  {
    story: { title: 'The Clipping Years', subjectKey: 'Kipper- und Wipperzeit, 1619–1623', subject: 'economics', era: '1620s', region: 'Holy Roman Empire', tone: 'ABSURD', score: 8.0 },
    claims: ['In the 1620s German mints clipped and debased their own coins (test).', 'Towns across the empire refused the clipped coins (test).'],
  },
];

/** The writer's pitch: the three named stories first (named 1 to 3), then three of its own. */
function pilotPitch() {
  const others: { title: string; subjectKey: string; era: string; region: string; tone: StoryTone }[] = [
    { title: 'The Tulip Crash', subjectKey: 'Tulip mania, 1637', era: '17th century', region: 'Dutch Republic', tone: 'SCANDAL' },
    { title: 'The Mississippi Bubble', subjectKey: 'Mississippi Company collapse, 1720', era: '18th century', region: 'France', tone: 'TRAGEDY' },
    { title: 'The Island of Stone Money', subjectKey: 'Rai stones of Yap', era: '19th century', region: 'Micronesia', tone: 'WONDER' },
  ];
  const candidates: PitchCandidate[] = [...PILOT.map((p, i) => ({ ...pitchStory(p.story), named: i + 1 })), ...others.map((o) => ({ ...pitchStory({ ...o, subject: 'economics', score: 7.5 }), named: null }))];
  return themedPitch('Money that stopped working', candidates);
}

/** One model for the studio: the pitch writer answers the pitch, the scripted episode package its task, the studio's fake everything else (the Judge, the stages' planning). */
class RoutingAI implements AIProvider {
  readonly info: ProviderInfo;
  /** The Packager's answer for the episode's cut (set once the running order is known: its claims are keyed by segment). */
  episodePackage: unknown = null;
  packageCalls = 0;
  constructor(
    readonly studio: FakeStudioAI,
    readonly pitch: FakePitchAI,
  ) {
    this.info = studio.info;
  }
  generateText(): Promise<TextGenerationResult> {
    return this.studio.generateText();
  }
  async generateObject<T>(req: ObjectGenerationRequest<T>): Promise<ObjectGenerationResult<T>> {
    if (req.task === EPISODE_PITCH_TASK) return this.pitch.generateObject(req);
    if (req.task === EPISODE_PACKAGE_TASK) {
      if (!this.episodePackage) throw new Error('The episode package was asked for before the test set its answer');
      this.packageCalls++;
      return { object: req.schema.parse(this.episodePackage), meta: { provider: 'fake-ai', model: 'fake-packager', mock: false, usage: [{ unit: 'INPUT_TOKENS', quantity: 4000 }, { unit: 'OUTPUT_TOKENS', quantity: 600 }] } };
    }
    return this.studio.generateObject(req);
  }
}

async function start() {
  const dir = await mkdtemp(join(tmpdir(), 'episode-e2e-'));
  dirs.push(dir);
  const env = parseEnv({
    DATABASE_URL: process.env.TEST_DATABASE_URL!,
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    WEB_DIST_DIR: '/nonexistent',
    AUTOPILOT_ENABLED: 'true',
    EPISODES_ENABLED: 'true',
    QA_MODEL: 'qa-mock',
    TOKEN_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
  });
  const studio = new FakeStudioAI();
  const pitch = new FakePitchAI();
  const ai = new RoutingAI(studio, pitch);
  const platform = scriptedPlatform();
  const providers: ProviderSet = { ...createProviders(ALL_MOCK), ai, research: new CountingSearch() };
  const c = createContainer(env, pino({ level: 'silent' }), { db, providers, youtube: new YouTubeClient({ clientId: 'test-client', clientSecret: 'test-secret', fetch: platform.fetch }) });
  open.push(c);
  return { c, env, dir, providers, studio, pitch, ai, platform, director: c.director!, episodes: c.episodes! };
}
type Run = Awaited<ReturnType<typeof start>>;

/** Until the Director's and the Autopilot's nudges have all finished (each may start the other's). */
async function quiet(c: AppContainer): Promise<void> {
  for (let i = 0; i < 4; i++) {
    await c.director?.settled();
    await c.autopilot.settled();
  }
}

const episodeOf = (id: string) => db.episode.findUniqueOrThrow({ where: { id } });
const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;

/** The story's research says its own two claims (C001, C002), as `researched` leaves it with test text. */
async function claimsSaid(projectId: string, claims: readonly [string, string]) {
  for (const [i, statement] of claims.entries()) await db.researchClaim.updateMany({ where: { dossier: { projectId }, claimKey: `C00${i + 1}` }, data: { statement } });
}

/** The story's approved script tells its two claims: one scene, two blocks, each citing its claim (what the package rests on). */
/** The frame script's sections, one a part (a frame script's part `seq` is its section's sequence number), as the writer leaves them. */
async function frameSections(frameProjectId: string) {
  const script = await db.script.findFirstOrThrow({ where: { projectId: frameProjectId, status: 'APPROVED' }, orderBy: { version: 'desc' } });
  const parts = (script.content as { episode: { parts: { seq: number; key: string }[] } }).episode.parts;
  for (const [i, p] of parts.entries()) await db.scene.create({ data: { scriptId: script.id, sceneKey: `seq-${p.seq}`, sortOrder: i, sequenceNumber: p.seq, title: `${p.key} (test)`, targetDurationSec: 30, reviewStatus: 'APPROVED' } });
}

async function scriptCites(projectId: string) {
  const script = await db.script.findFirstOrThrow({ where: { projectId, status: 'APPROVED' }, orderBy: { version: 'desc' } });
  const claims = await db.researchClaim.findMany({ where: { dossier: { projectId }, claimKey: { in: ['C001', 'C002'] } }, orderBy: { claimKey: 'asc' } });
  const lv = (await db.languageVersion.findFirst({ where: { projectId } })) ?? (await db.languageVersion.create({ data: { projectId, language: 'en' } }));
  const scene = await db.scene.create({ data: { scriptId: script.id, sceneKey: 'seq-1', sortOrder: 0, sequenceNumber: 1, title: 'The story (test)', targetDurationSec: 300, reviewStatus: 'APPROVED' } });
  const narration = await db.sceneNarration.create({ data: { sceneId: scene.id, languageVersionId: lv.id, text: claims.map((c) => c.statement).join('\n\n'), wordCount: claims.reduce((n, c) => n + spokenWordCount(c.statement), 0), estimatedDurationSec: 300 } });
  for (const [i, c] of claims.entries()) {
    const block = await db.scriptBlock.create({
      data: {
        scriptId: script.id,
        narrationId: narration.id,
        blockKey: `1.${i + 1}`,
        sortOrder: i,
        text: c.statement,
        generatedText: c.statement,
        infoClass: 'DOCUMENTED',
        delivery: json(DEFAULT_DELIVERY),
        visual: json({ intent: 'NONE', mustShow: [], mustAvoid: [], priority: 'NORMAL', fictional: false, note: '' }),
        wordCount: spokenWordCount(c.statement),
        estimatedDurationSec: 150,
      },
    });
    await db.scriptBlockClaim.create({ data: { blockId: block.id, claimId: c.id } });
  }
}

/**
 * What the Packager answers for the cut: five titles and three thumbnails, each citing a claim its story's script says,
 * keyed by the story's segment in the running order (S1…), in sentence case and with no figure the claim lacks.
 */
function episodePackage(segmentOf: (named: number) => string) {
  const [hanoi, diocletian, kipper] = [segmentOf(1), segmentOf(2), segmentOf(3)];
  return {
    titles: [
      { text: 'Hanoi paid a bounty for every rat tail', claimKeys: [`${hanoi}:C001`] },
      { text: 'Diocletian fixed a maximum price for the goods of the empire', claimKeys: [`${diocletian}:C001`] },
      { text: 'German mints clipped and debased their own coins', claimKeys: [`${kipper}:C001`] },
      { text: 'Rat catchers let the rats go to breed more', claimKeys: [`${hanoi}:C002`] },
      { text: 'Merchants hid their goods rather than sell them', claimKeys: [`${diocletian}:C002`] },
    ],
    lead: 'Three times a price stopped meaning anything, and the people who found the loophole (test).',
    summary: 'A bounty that bred rats, an edict that emptied the markets, and coins clipped by the mints that struck them (test).',
    thumbnails: [
      { layout: 'subject-dominant', text: 'RAT TAIL BOUNTY', claimKeys: [`${hanoi}:C001`], story: hanoi, mascotPose: null },
      { layout: 'character-side', text: 'PRICES FIXED', claimKeys: [`${diocletian}:C001`], story: diocletian, mascotPose: 'presenting' },
      { layout: 'mascot-reaction', text: 'CLIPPED COINS', claimKeys: [`${kipper}:C001`], story: kipper, mascotPose: 'shocked' },
    ],
    tags: ['money', 'strange history', 'say what'],
    notes: ['The rat bounty is the strongest image (test).'],
  };
}

/** The cut's assembly job ends as the stage ends it: the cut READY with its master (a real short MP4, stored), its chapters. */
async function masterReady(s: Run, frameProjectId: string, cutId: string): Promise<{ assetId: string; sizeBytes: number }> {
  const job = await db.job.findFirstOrThrow({ where: { projectId: frameProjectId, type: 'EPISODE_ASSEMBLE', status: { in: ['QUEUED', 'RUNNING'] }, input: { path: ['cutId'], equals: cutId } } });
  const cut = await db.episodeCut.findUniqueOrThrow({ where: { id: cutId } });
  const segments = await db.episodeSegment.findMany({ where: { episodeId: cut.episodeId, orderVersion: cut.orderVersion }, orderBy: { position: 'asc' }, include: { storyProject: { select: { title: true } } } });
  let at = 0;
  const chapters = segments.map((x) => {
    const c = { startMs: at, title: x.storyProject?.title ?? x.segmentKey, segmentKey: x.segmentKey };
    at += x.durationMs ?? 0;
    return c;
  });
  const file = join(s.dir, `${cutId}.mp4`);
  await runFfmpeg(testVideoArgs(file, 2_000, { width: 320, height: 180, tone: 330 }));
  const bytes = new Uint8Array(await readFile(file));
  const assetId = randomUUID();
  const storageKey = buildAssetKey({ projectId: frameProjectId, kind: 'RENDER', assetId, ext: 'mp4' });
  await fileStorage(s.providers.storage).putFile(storageKey, file, { contentType: 'video/mp4' });
  await db.mediaAsset.create({ data: { id: assetId, projectId: frameProjectId, kind: 'RENDER', storageKey, mimeType: 'video/mp4', sizeBytes: BigInt(bytes.byteLength), checksumSha256: sha256(bytes), durationMs: at, provider: 'episode-assemble', isMock: true } });
  await db.episodeCut.update({ where: { id: cutId }, data: { status: 'READY', assetId, durationMs: at, assembleJobId: job.id, chapters: json(chapters) } });
  await db.job.update({ where: { id: job.id }, data: { status: 'SUCCEEDED', completedAt: new Date() } });
  return { assetId, sizeBytes: bytes.byteLength };
}

const statuses = async (frameProjectId: string) =>
  (await db.projectEvent.findMany({ where: { projectId: frameProjectId, type: EPISODE_STATUS_CHANGED }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] })).map((e) => {
    const d = EpisodeStatusChangedData.parse(e.data);
    return `${d.from ?? '-'}>${d.to} (${d.by})`;
  });

/** Steps 1 to 6: the owner's pilot from its pitch to Gate 2 (cut v1 waiting for the owner). */
async function toGate2(n: number) {
  const s = await start();
  const slug = `say-what-e2e-${n}`;
  const channel = await createChannel(db, { slug, name: 'Say What?', niche: 'True stories too strange to be made up', guide: sayWhatGuide(SAY_WHAT_PROFILE) }, 'test');
  await db.channel.update({ where: { id: channel.channelId }, data: { autonomyLevel: 'L1' } });

  // 1. The owner's pilot: three stories, named. The pitch job runs on the scripted writer: the three pinned first.
  const ep = await s.episodes.pitch(slug, 'owner', { stories: 3, named: NAMED });
  /** The Director looks, within the episode's cap, and every nudge it and the Autopilot start has finished. */
  const look = async () => {
    const r = await s.director.advance(ep.id, 'test');
    await quiet(s.c);
    await withinCap(db, ep.id);
    return r;
  };
  s.pitch.queue(pilotPitch());
  await s.director.advance(ep.id, 'test');
  await s.c.runner.drain();
  await quiet(s.c);
  expect(await episodeOf(ep.id)).toMatchObject({ holdReason: null, status: 'PITCHED', storiesTarget: 3 });

  // 2. Gate 1: approved; the three named stories commissioned, researched (their own claims) and accepted: SCRIPTING.
  await s.episodes.decide(ep.id, { decision: 'APPROVE' }, 'owner');
  await quiet(s.c);
  const byKey = await storiesOf(db, ep.id);
  expect(Object.keys(byKey).sort()).toEqual(['K1', 'K2', 'K3']);
  const stories = ['K1', 'K2', 'K3'].map((k) => byKey[k]!);
  expect((await db.project.findMany({ where: { id: { in: stories } }, select: { title: true } })).map((p) => p.title).sort()).toEqual(PILOT.map((p) => p.story.title).sort());
  for (const [i, p] of stories.entries()) {
    await researched(db, p);
    await claimsSaid(p, PILOT[i]!.claims);
    await s.c.autopilot.advance(p, 'RESEARCH succeeded');
    await quiet(s.c);
  }
  expect(await episodeOf(ep.id)).toMatchObject({ status: 'SCRIPTING', holdReason: null });

  // 3. Scripted (each script telling its two claims). ORDERING: the Judge sends running order v1 back with its own
  // order, which puts two similar money stories side by side; code has no other order the rules allow: the owner is
  // asked at once (no-other-order), and goes on with v1 (PROCEED). One Judge call.
  await cancelQueued(db, ep.id);
  for (const p of stories) {
    await scriptApproved(db, p);
    await scriptCites(p);
  }
  s.studio.judgements.EPISODE = [{ verdict: 'SEND_BACK', score: 6, summary: 'Open on the edict (test).', fixes: [{ instruction: 'S2,S1,S3', target: 'order' }] }, { score: 9 }];
  expect(await look()).toMatchObject({ outcome: 'HELD', status: 'ORDERING' });
  const held = EpisodeEscalatedData.parse((await db.projectEvent.findMany({ where: { projectId: ep.frameProjectId, type: EPISODE_ESCALATED }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] })).at(-1)!.data);
  expect(held).toMatchObject({ kind: 'order', code: 'no-other-order' });
  expect(held.choices.map((c) => c.action)).toEqual(['PROCEED', 'REPLACE', 'REPLACE', 'REPLACE']);
  await s.episodes.resume(ep.id, { action: 'PROCEED' }, 'owner');
  expect(await look()).toMatchObject({ status: 'NARRATING' });
  expect(s.studio.judgePrompts.EPISODE).toHaveLength(1);
  const e = await episodeOf(ep.id);
  expect(e.orderVersion).toBe(1);

  // 4. Narrated (3 × 300 s, in the window): PRODUCING, and the frame's script is asked for running order v1.
  await cancelQueued(db, ep.id);
  const profile = await voiceProfile(db);
  for (const p of stories) await narrated(db, p, 300_000, profile);
  expect(await look()).toMatchObject({ status: 'PRODUCING' });
  expect(await db.job.count({ where: { projectId: ep.frameProjectId, type: 'SCRIPT' } })).toBe(1);

  // 5. Produced: each story's render passes the Judge as its segment, the frame is narrated; the frame render is asked
  // for once, and once it is in, every segment is RENDERED: ASSEMBLING, and cut v1's assembly is asked for.
  await cancelQueued(db, ep.id);
  for (const p of stories) await renderPassed(db, p);
  await frameNarrated(db, ep.id, 1, profile);
  expect(await look()).toMatchObject({ status: 'PRODUCING', waiting: expect.stringMatching(/^the frame's \d+ parts are rendering \(0 done\)$/) });
  await frameRenderSettled(db, ep.id, 1, 'SUCCEEDED');
  expect(await look()).toMatchObject({ status: 'ASSEMBLING', waiting: 'cut v1 is being assembled' });
  const segments = await db.episodeSegment.findMany({ where: { episodeId: ep.id, orderVersion: 1 }, orderBy: { position: 'asc' } });
  expect(segments.every((x) => x.status === 'RENDERED')).toBe(true);
  expect(segments.filter((x) => x.role !== 'STORY').map((x) => x.segmentKey)).toEqual(['COLD_OPEN', 'INTRO', 'T1', 'T2', 'CONCLUSION']);
  expect(await db.catalogueStory.count({ where: { originalEpisodeId: ep.id } })).toBe(3);
  const cut = await db.episodeCut.findFirstOrThrow({ where: { episodeId: ep.id }, orderBy: { version: 'desc' } });
  expect(cut).toMatchObject({ version: 1, status: 'ASSEMBLING', orderVersion: 1 });

  // 6. Assembled (the master stored): QA, its job asked for once. QA's report is clean: the cut is packaged (one call to
  // the Packager, every title and thumbnail resting on a claim the episode says) and judged at FINAL once: Gate 2.
  const keyOfProject = new Map(Object.entries(byKey).map(([k, p]) => [p, k]));
  const segmentOfNamed = (named: number) => segments.find((x) => x.role === 'STORY' && keyOfProject.get(x.storyProjectId!) === `K${named}`)!.segmentKey;
  s.ai.episodePackage = episodePackage(segmentOfNamed);
  const master = await masterReady(s, ep.frameProjectId, cut.id);
  expect(await look()).toMatchObject({ status: 'QA', waiting: 'QA reviews cut v1' });
  await qaDone(db, { frameProjectId: ep.frameProjectId }, cut.id);
  expect(await look()).toMatchObject({ status: 'AWAITING_APPROVAL', waiting: "cut v1 waits for the owner's decision at Gate 2" });
  expect(await db.job.count({ where: { projectId: ep.frameProjectId, type: 'EPISODE_ASSEMBLE' } })).toBe(1);
  expect(await db.job.count({ where: { projectId: ep.frameProjectId, type: 'EPISODE_QA' } })).toBe(1);
  expect(s.ai.packageCalls).toBe(1);
  const pkg = await db.videoPackage.findFirstOrThrow({ where: { episodeCutId: cut.id } });
  expect(pkg.titles).toEqual(['Hanoi paid a bounty for every rat tail', 'Diocletian fixed a maximum price for the goods of the empire', 'German mints clipped and debased their own coins', 'Rat catchers let the rats go to breed more', 'Merchants hid their goods rather than sell them']);
  expect((pkg.payOffCheck as { episode: { shortfall: string | null } }).episode.shortfall).toBeNull();
  expect(s.studio.judgePrompts.EPISODE_FINAL ?? []).toHaveLength(1);
  expect(await db.judgement.findMany({ where: { projectId: ep.frameProjectId, gate: 'EPISODE_FINAL' }, select: { verdict: true, artifactId: true } })).toEqual([{ verdict: 'PASS', artifactId: cut.id }]);

  // One Judgement per gate and artifact version, everywhere in the episode.
  const judged = await db.judgement.findMany({ where: { projectId: { in: [ep.frameProjectId, ...stories] } }, select: { gate: true, artifactId: true, artifactVersion: true } });
  const identities = judged.map((j) => `${j.gate}:${j.artifactId}:${j.artifactVersion}`);
  expect(new Set(identities).size).toBe(identities.length);

  return { n, s, ep, channel, stories, profile, look, cut, master };
}
type AtGate2 = Awaited<ReturnType<typeof toGate2>>;

/**
 * Steps 7 and 8: Gate 2 approves `cut` (the owner asks for it public at a set time); it is the channel's pilot
 * (SW-028): it uploads at once, private, with no publish time, through the scripted platform, the approval saying why.
 * The Director records the approval and the publication: PUBLISHED, its cost report frozen and adding up to the ledger.
 */
async function approved(g: AtGate2, cut: { id: string }, master: { sizeBytes: number }): Promise<void> {
  const { n, s, ep, channel, stories, look } = g;
  await db.channelConnection.create({ data: { channelId: channel.channelId, provider: 'youtube', externalChannelId: `UC-e2e-${n}`, externalTitle: 'Say What? (test)', refreshTokenEnc: seal(tokenKey(s.env), 'refresh-token (test)'), scopes: 'upload', longUploads: 'allowed' } });
  const asked = new Date(Date.now() + 2 * 86_400_000).toISOString();
  const decided = await s.episodes.decideFinal(ep.id, { decision: 'APPROVE', cutId: cut.id, privacy: 'public', publishAt: asked }, 'owner');
  expect(decided).toMatchObject({ decision: 'APPROVE', cutId: cut.id });
  await s.c.publisher.settled();
  const publication = await db.publication.findFirstOrThrow({ where: { episodeCutId: cut.id } });
  expect(publication).toMatchObject({ status: 'PUBLISHED', privacy: 'private', publishAt: null, title: 'Hanoi paid a bounty for every rat tail', externalVideoId: 'video-e2e-1', approvedBy: 'owner' });
  expect(s.platform.sessions).toEqual([{ title: 'Hanoi paid a bounty for every rat tail', privacyStatus: 'private', publishAt: null }]);
  expect(s.platform.sent).toEqual([master.sizeBytes]);
  expect(s.platform.thumbnails).toEqual(['video-e2e-1']);
  const approval = await db.approval.findFirstOrThrow({ where: { episodeCutId: cut.id, gate: 'FINAL_VIDEO' } });
  expect(approval.decision).toBe('APPROVED');
  expect(approval.notes).toContain(`private (${PILOT_PRIVACY_NOTE})`);
  expect(approval.notes).toContain('no publish time given: it uploads now');

  for (let i = 0; i < 3 && (await episodeOf(ep.id)).status !== 'PUBLISHED'; i++) await look();
  expect(await episodeOf(ep.id)).toMatchObject({ status: 'PUBLISHED', holdReason: null });
  expect((await statuses(ep.frameProjectId)).slice(-2)).toEqual(['AWAITING_APPROVAL>APPROVED (owner)', 'APPROVED>PUBLISHED (director)']);
  const ids = [ep.frameProjectId, ...stories];
  const [ledger] = await db.$queryRaw<{ calls: number }[]>`SELECT COUNT(*)::int AS calls FROM provider_calls WHERE project_id = ANY(${ids}::uuid[])`;
  const report = await episodeCostReport(db, ep.id);
  expect(report.totals.calls).toBe(ledger!.calls);
  expect(report.totals.calls).toBeGreaterThan(0);
}

async function pilot(n: number): Promise<void> {
  const g = await toGate2(n);
  await approved(g, g.cut, g.master);
  expect(await statuses(g.ep.frameProjectId)).toEqual([
    '->PITCHING (owner)',
    'PITCHING>PITCHED (pitch)',
    'PITCHED>COMMISSIONING (owner)',
    'COMMISSIONING>SCRIPTING (director)',
    'SCRIPTING>ORDERING (director)',
    'ORDERING>NARRATING (director)',
    'NARRATING>PRODUCING (director)',
    'PRODUCING>ASSEMBLING (director)',
    'ASSEMBLING>QA (director)',
    'QA>AWAITING_APPROVAL (director)',
    'AWAITING_APPROVAL>APPROVED (owner)',
    'APPROVED>PUBLISHED (director)',
  ]);
}

describe('the EpisodeDirector end to end (§12.4): the owner\'s pilot from its pitch to PUBLISHED, on mocks', () => {
  it('takes the three-story pilot from the pitch through Gate 1, the held running order, production, assembly, QA and FINAL to Gate 2, where approving it uploads it private', async () => {
    await pilot(1);
  });

  it('does it again, the same way (the run passes twice in a row)', async () => {
    await pilot(2);
  });

  it("sends cut v1 back for the cold open's words at Gate 2: production revises, narrates and renders the frame again, and cut v2 goes to Gate 2 and out private (KI-290)", async () => {
    const g = await toGate2(3);
    const { s, ep, profile, look } = g;
    const frame = ep.frameProjectId;
    await frameSections(frame);
    // The owner's "Not this one": the Director starts the fix (one FRAME_WORDS route, every connective part out of
    // RENDERED), asks for the frame's revision, and the episode goes back to production.
    const rejected = await s.episodes.decideFinal(ep.id, { decision: 'REJECT', cutId: g.cut.id, reason: 'The cold open says too little about the rats (test).', target: ['COLD_OPEN'], kind: 'words' }, 'owner');
    expect(rejected).toMatchObject({ decision: 'REJECT', cutId: g.cut.id, target: ['COLD_OPEN'] });
    await quiet(s.c);
    expect(await look()).toMatchObject({ status: 'PRODUCING', waiting: expect.stringMatching(/the frame's script is being revised$/) });
    const routed = await db.projectEvent.findMany({ where: { projectId: frame, type: EPISODE_FIX_ROUTED } });
    expect(routed.map((x) => (x.data as { source: string; routes: { kind: string }[] }).routes.map((r) => r.kind))).toEqual([['FRAME_WORDS']]);
    expect(await db.job.count({ where: { projectId: frame, type: 'SCRIPT', status: 'QUEUED' } })).toBe(1);
    expect((await db.episodeSegment.findMany({ where: { episodeId: ep.id, orderVersion: 1, role: { not: 'STORY' } } })).map((x) => x.status)).toEqual(['PLANNED', 'PLANNED', 'PLANNED', 'PLANNED', 'PLANNED']);

    // The revision is approved and narrated (as the frame's Autopilot leaves it): A5b2's PRODUCING renders the frame's
    // parts again for running order v1 (an earlier render of v1 does not count), then ASSEMBLING: cut v2.
    await frameNarrated(db, ep.id, 1, profile, 170_000);
    expect(await look()).toMatchObject({ status: 'PRODUCING', waiting: "the frame's parts whose narration changed are rendering again" });
    expect(await db.job.count({ where: { projectId: frame, type: 'EPISODE_FRAME_RENDER' } })).toBe(2);
    await frameRenderSettled(db, ep.id, 1, 'SUCCEEDED');
    expect(await look()).toMatchObject({ status: 'ASSEMBLING', waiting: 'cut v2 is being assembled' });
    const cut2 = await db.episodeCut.findFirstOrThrow({ where: { episodeId: ep.id }, orderBy: { version: 'desc' } });
    expect(cut2).toMatchObject({ version: 2, status: 'ASSEMBLING', orderVersion: 1 });
    expect(cut2.manifestHash).not.toBe(g.cut.manifestHash);

    // Cut v2 assembled, QA'd, its package the earlier cut's (no second call), judged at FINAL: Gate 2, then approved.
    const master = await masterReady(s, frame, cut2.id);
    expect(await look()).toMatchObject({ status: 'QA', waiting: 'QA reviews cut v2' });
    await qaDone(db, { frameProjectId: frame }, cut2.id);
    expect(await look()).toMatchObject({ status: 'AWAITING_APPROVAL', waiting: "cut v2 waits for the owner's decision at Gate 2" });
    expect(s.ai.packageCalls).toBe(1);
    expect(s.studio.judgePrompts.EPISODE_FINAL).toHaveLength(2);
    await approved(g, cut2, master);
    expect((await db.episodeCut.findMany({ where: { episodeId: ep.id }, orderBy: { version: 'asc' } })).map((c) => c.status)).toEqual(['REJECTED', 'APPROVED']);
  });

  it('stops the pilot mid-run (KI-367): its queued jobs cancelled, its hold closed, a running job left to finish, and nothing restarts after the Director, the sweep and the Autopilot look', async () => {
    const s = await start();
    const slug = 'say-what-e2e-stop';
    const channel = await createChannel(db, { slug, name: 'Say What?', niche: 'True stories too strange to be made up', guide: sayWhatGuide(SAY_WHAT_PROFILE) }, 'test');
    await db.channel.update({ where: { id: channel.channelId }, data: { autonomyLevel: 'L1' } });
    const ep = await s.episodes.pitch(slug, 'owner', { stories: 3, named: NAMED });
    s.pitch.queue(pilotPitch());
    await s.director.advance(ep.id, 'test');
    await s.c.runner.drain();
    await quiet(s.c);
    await s.episodes.decide(ep.id, { decision: 'APPROVE' }, 'owner');
    await quiet(s.c);
    // Mid-run: COMMISSIONING, the three stories' research queued; one of them already running, and a hold waiting.
    expect(await episodeOf(ep.id)).toMatchObject({ status: 'COMMISSIONING' });
    const stories = Object.values(await storiesOf(db, ep.id));
    expect(stories).toHaveLength(3);
    const projects = [ep.frameProjectId, ...stories];
    const queued = await db.job.findMany({ where: { projectId: { in: projects }, status: 'QUEUED' }, orderBy: { createdAt: 'asc' } });
    expect(queued.length).toBeGreaterThanOrEqual(3);
    const running = queued.find((j) => j.projectId === stories[0])!;
    await db.job.update({ where: { id: running.id }, data: { status: 'RUNNING', attempts: 1, lockedAt: new Date(), lockedBy: 'worker-test', startedAt: new Date() } });
    await db.episode.update({ where: { id: ep.id }, data: { holdReason: 'budget: the next story does not fit (test)', heldAt: new Date() } });

    const stopped = await s.episodes.cancel(ep.id, 'owner', 'Not the right stories after all (test)');
    expect(stopped).toMatchObject({ episodeId: ep.id, status: 'CANCELLED', from: 'COMMISSIONING', cancelledJobs: queued.length - 1, runningJobs: 1, holdClosed: true });
    expect(await episodeOf(ep.id)).toMatchObject({ status: 'CANCELLED', holdReason: null, heldAt: null });
    expect(await db.job.count({ where: { projectId: { in: projects }, status: 'QUEUED' } })).toBe(0);
    expect(await db.job.findUniqueOrThrow({ where: { id: running.id } })).toMatchObject({ status: 'RUNNING' });
    const fact = await db.projectEvent.findFirstOrThrow({ where: { projectId: ep.frameProjectId, type: EPISODE_CANCELLED } });
    expect(EpisodeCancelledData.parse(fact.data)).toMatchObject({ from: 'COMMISSIONING', reason: 'Stopped by owner: Not the right stories after all (test)', by: 'owner', cancelledJobs: queued.length - 1, runningJobs: 1, holdClosed: true });
    expect((await statuses(ep.frameProjectId)).at(-1)).toBe('COMMISSIONING>CANCELLED (owner)');
    expect(await db.projectEvent.count({ where: { type: 'JOB_CANCELLED', jobId: { in: queued.map((j) => j.id) } } })).toBe(queued.length - 1);

    // The Director's look, its minute sweep and each story's Autopilot: the members archived, nothing new started.
    const jobsBefore = await db.job.count({ where: { projectId: { in: projects } } });
    await quiet(s.c);
    await s.director.advance(ep.id, 'test');
    await s.director.sweep();
    for (const p of projects) await s.c.autopilot.advance(p, 'test');
    await quiet(s.c);
    expect((await db.project.findMany({ where: { id: { in: projects } }, select: { archivedAt: true } })).every((p) => p.archivedAt !== null)).toBe(true);
    // The running research finishes; the story it was for goes no further.
    await researched(db, stories[0]!);
    await s.c.autopilot.advance(stories[0]!, 'RESEARCH succeeded');
    await s.director.sweep();
    await quiet(s.c);
    expect(await db.job.count({ where: { projectId: { in: projects } } })).toBe(jobsBefore);
    expect(await db.job.count({ where: { projectId: { in: projects }, status: { in: ['QUEUED', 'RUNNING'] } } })).toBe(0);
    expect(await episodeOf(ep.id)).toMatchObject({ status: 'CANCELLED', holdReason: null });
    expect((await statuses(ep.frameProjectId)).at(-1)).toBe('COMMISSIONING>CANCELLED (owner)');

    // Stopped once: a second stop is refused in plain words.
    await expect(s.episodes.cancel(ep.id, 'owner', null)).rejects.toThrow('This episode was stopped already: there is nothing left to stop');

    // Its page: stopped, each story and the presenter's parts stopped with it, each story's spend under its own number.
    const page = await loadEpisodePage(db, ep.id);
    expect(page.progress.now).toMatchObject({ tone: 'ENDED', sentence: 'Stopped: the episode was cancelled' });
    expect(page.progress.stories.map((x) => [x.n, x.state, x.doing])).toEqual([1, 2, 3].map((n) => [n, 'TODO', 'Stopped with the episode']));
    expect(page.progress.frame).toMatchObject({ state: 'TODO', doing: 'Stopped with the episode' });
    expect(page.progress.needsYou).toEqual([]);
    expect(page.progress.budget.members.map((m) => m.label)).toEqual(["The presenter's parts", 'Story 1', 'Story 2', 'Story 3']);
  });
});
