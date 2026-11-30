/**
 * The Animation and Channel pages' browser QA fixture (scripts/ui/animation-ui.sh
 * runs it). Every provider MOCK (storage in memory) and a scripted model for
 * the script and the storyboard's planning: nothing is paid, no key is read,
 * no picture is generated and no render is started. It seeds a throwaway
 * database with:
 *
 * - the "History & Economics" channel (its seeded guide and two rules, one
 *   more rule written by hand), a cast library (a character with two pose
 *   sprites, a real person drawn as a labelled generic figure, a prop and a
 *   set: small PNGs in MOCK storage) and two library tracks (one the channel
 *   allows, one playful track it never uses: short WAVs);
 * - "animated": a preview storyboard v1 approved, v2 (an edit of it) in
 *   review, and a finished animated render of v1 — a real small MP4 in MOCK
 *   storage (so the player loads its metadata) with its report — and an
 *   open review note on it;
 * - "to render": a preview storyboard v1 approved and no render yet (the
 *   next step is to render it; the paid button waits for its confirmation).
 *
 * Then it serves the API and the built dashboard with the job worker running
 * and prints "READY <json>".
 *
 *   UI_DATABASE_URL=postgres://…/docengine_animation_ui PORT=3104 tsx scripts/ui/animation-fixture.ts
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HISTORY_ECONOMICS_CHANNEL, type AnimationRenderReport, type VisualTreatment } from '../../packages/core/src/index.ts';
import { addGuideRule, addReviewNote, getEffectiveGuide, importTrack, seedAnimationLibrary, setProjectChannel } from '../../modules/animation/src/index.ts';
import { buildApp } from '../../apps/api/src/app.ts';
import { createContainer } from '../../apps/api/src/container.ts';
import { parseEnv } from '../../apps/api/src/env.ts';
import { createLogger } from '../../apps/api/src/logger.ts';
import { seedFakeDossier } from '../../modules/story/src/testing.ts';
import { FakeStoryboardAI, cutPointsIn, fakeBeats, fakeShot } from '../../modules/storyboard/src/testing.ts';
import { ALL_MOCK, createProviders } from '../../packages/providers/src/index.ts';

const url = process.env.UI_DATABASE_URL;
if (!url || !/ui/.test(url)) throw new Error('UI_DATABASE_URL must name a throwaway database (its name contains "ui")');
const env = parseEnv({ DATABASE_URL: url, NODE_ENV: 'development', LOG_LEVEL: 'warn', HOST: '127.0.0.1', PORT: process.env.PORT ?? '3104', WORKER_ENABLED: 'true', WORKER_POLL_INTERVAL_MS: '200', WEB_DIST_DIR: process.env.WEB_DIST_DIR });
const ai = new FakeStoryboardAI();
const c = createContainer(env, createLogger(env, 'animation-ui'), { providers: { ...createProviders(ALL_MOCK), ai } });
const actor = 'ui-check';

// ── The scripted planning calls ──────────────────────────────────────────────

/** Treatments the scripted shots take in turn: all of them illustrative or drawn, none depicting an event. */
const TURNS: VisualTreatment[] = ['ENVIRONMENT', 'CINEMATIC_RECONSTRUCTION', 'MOTION_GRAPHIC', 'GENERATED_STILL', 'ABSTRACT_METAPHOR', 'TEXT_ON_SCREEN'];
/** The beats proposed last, by the key code gives them (VB01… in clock order), and the cut points of the beats brief in order. */
let proposed = new Map<string, { from: string; to: string }>();
let order: string[] = [];
/** The first beat with a cut point inside its words: planned as two shots (many shots on one block); every other beat is one shot, so one can be split. */
let splitBeat: string | null = null;

ai.beats = (prompt) => {
  const out = fakeBeats(prompt);
  order = cutPointsIn(prompt);
  proposed = new Map(out.beats.map((b, i) => [`VB${String(i + 1).padStart(2, '0')}`, { from: b.from, to: b.to }]));
  out.beats = out.beats.map((b, i) => ({ ...b, title: `Beat ${i + 1} (UI check)`, subjectKeys: ['CS01'], options: { ...b.options, A: { treatment: 'CINEMATIC_RECONSTRUCTION', concept: 'The scene, reconstructed (UI check).' } } }));
  out.subjects = [
    {
      key: 'CS01',
      kind: 'ENVIRONMENT',
      castId: null,
      anonymous: false,
      name: 'The harbour quay (UI check)',
      description: 'A stone quay with moored barges, the same place in every shot (UI check).',
      era: 'Seventeenth century',
      location: 'A harbour town',
      approximateAge: null,
      clothing: null,
      physicalDescription: null,
      visualIdentity: { palette: ['slate', 'umber'], silhouette: 'Low warehouses against the sky', props: ['moored barges'] },
      designDetails: [{ detail: 'Barrels stacked by the warehouse doors', basis: 'PERIOD_GENERIC', claimKeys: [] }],
      rules: ['The same quay wherever it appears'],
      claimKeys: [],
    },
  ];
  return out;
};

/** Each block of a brief, by block key: its information class and the claims it lists. */
function blocksOf(prompt: string): Map<string, { cls: string; claims: string[] }> {
  const out = new Map<string, { cls: string; claims: string[] }>();
  for (const part of prompt.split('### Block ').slice(1)) {
    const head = /^(\S+) · (\S+)/.exec(part);
    if (head) out.set(head[1]!, { cls: head[2]!, claims: [...part.matchAll(/^- (\S+) \(/gm)].map((m) => m[1]!) });
  }
  return out;
}

ai.shots = (prompt) => {
  const blocks = blocksOf(prompt);
  const keys = [...new Set([...prompt.matchAll(/\bVB\d{2,4}\b/g)].map((m) => m[0]))].filter((k) => proposed.has(k));
  let turn = 0;
  const shots = keys.flatMap((k) => {
    const beat = proposed.get(k)!;
    const inner = order.slice(order.indexOf(beat.from) + 1, order.indexOf(beat.to));
    if (inner.length) splitBeat ??= k;
    const ranges = inner.length && splitBeat === k ? [{ from: beat.from, to: inner[Math.floor(inner.length / 2)]! }, { from: inner[Math.floor(inner.length / 2)]!, to: beat.to }] : [beat];
    return ranges.map((r) => {
      // The blocks whose words the shot covers: the one it ends in, and the one it starts in unless it starts at that block's end.
      const keyOf = (id: string) => /^(.*):/.exec(id)?.[1] ?? '';
      const covered = [...new Set([...(r.from.endsWith(':end') ? [] : [keyOf(r.from)]), keyOf(r.to)])].filter((k) => blocks.has(k));
      const block = covered[0] ?? '';
      // Uncertain words get a drawn graphic that depicts nothing, so the version has no blocking finding and can be approved.
      const treatment = covered.some((k) => blocks.get(k)!.cls === 'UNCERTAIN') ? 'MOTION_GRAPHIC' : TURNS[turn++ % TURNS.length]!;
      const claim = covered.map((k) => blocks.get(k)!.claims[0]).find(Boolean);
      return fakeShot(k, r, {
        treatment,
        cutIn: 'CONCEPT_CHANGE',
        cutOut: 'CONCEPT_CHANGE',
        purpose: `Carries ${block || 'the opening'} (UI check).`,
        description: treatment === 'TEXT_ON_SCREEN' ? 'A line of the narration set in type (UI check).' : 'The quay at dusk, barges moored, no one in frame (UI check).',
        environment: { subjectKey: treatment === 'ENVIRONMENT' ? 'CS01' : null, description: 'The harbour quay (UI check).' },
        claims: claim ? [{ claimKey: claim, role: 'CONTEXT' }] : [],
      });
    });
  });
  return { shots, beats: [] };
};

// ── Projects with an approved preview storyboard ─────────────────────────────

const SIX = ['The Semper Augustus price', 'The ruin that never happened', 'Proefman in court', 'The tavern colleges', 'Striped tulips', 'The courts step back'];

async function scripted(title: string) {
  const p = await c.projects.createProject({ title, topic: 'SYNTHETIC TEST DATA', targetMinutesMin: 2, targetMinutesMax: 4 }, actor);
  await c.db.project.update({ where: { id: p.id }, data: { status: 'RESEARCH_COMPLETE', phaseSeq: 2 } });
  await seedFakeDossier(c.db, p.id);
  await c.projects.enqueueJob(p.id, { type: 'STORY_MINING' }, actor);
  await c.runner.drain();
  const pack = await c.db.storyPack.findFirstOrThrow({ where: { projectId: p.id }, orderBy: { version: 'desc' } });
  await c.db.storyCandidate.updateMany({ where: { packId: pack.id }, data: { selected: false } });
  await c.db.storyCandidate.updateMany({ where: { packId: pack.id, title: { in: SIX } }, data: { selected: true } });
  ai.architectOptions = { secondsPerSequence: 30, composite: { name: 'Pieter Graanhout' } };
  await c.projects.enqueueJob(p.id, { type: 'STORY_ARCHITECTURE' }, actor);
  await c.runner.drain();
  await c.projects.recordApproval(p.id, { gate: 'STORY', decision: 'APPROVED' }, actor);
  await c.projects.generateScript(p.id, {}, actor);
  await c.runner.drain();
  await c.projects.recordApproval(p.id, { gate: 'SCRIPT', decision: 'APPROVED' }, actor);
  return p;
}

/** A run's takes as a real provider would have made them (provider timings, audio not mock): the stand-in for paid audio. */
async function asIfPaid(runId: string) {
  for (const g of await c.db.voiceGeneration.findMany({ where: { runId } })) {
    if (g.alignment) await c.db.voiceGeneration.update({ where: { id: g.id }, data: { alignment: { ...(g.alignment as object), source: 'PROVIDER' } } });
    if (g.audioAssetId) await c.db.mediaAsset.update({ where: { id: g.audioAssetId }, data: { isMock: false } });
  }
}

/** A project whose opening is narrated (every take approved) and planned as a preview storyboard v1, approved. */
async function approvedPreview(title: string) {
  const p = await scripted(title);
  const { run: number } = await c.voice.createRun(p.id, { scope: { kind: 'AUDITION', seconds: 60 } }, actor);
  await c.runner.drain();
  const run = await c.db.voiceRun.findUniqueOrThrow({ where: { projectId_number: { projectId: p.id, number } } });
  await asIfPaid(run.id);
  await c.voice.approveAll(run.id, actor);
  await c.storyboards.generate(p.id, { narration: { runId: run.id }, selectionRevision: 0, confirm: true }, actor);
  await c.runner.drain();
  const v1 = await c.db.storyboard.findFirstOrThrow({ where: { projectId: p.id }, orderBy: { version: 'desc' } });
  if (v1.version !== 1) throw new Error(`The preview was not planned as v1 (v${v1.version}, ${v1.status})`);
  try {
    await c.storyboards.decide(v1.id, { decision: 'APPROVED', expectedVersion: 1 }, actor);
  } catch (err) {
    // A finding the scripted plan could not avoid: the version approved as a person would after reading it.
    console.error(`approving v1 directly (${err instanceof Error ? err.message : String(err)})`);
    await c.db.storyboard.update({ where: { id: v1.id }, data: { status: 'APPROVED', decidedBy: actor, decidedAt: new Date() } });
  }
  return { project: p, v1 };
}

// ── Small real media files ───────────────────────────────────────────────────

const dir = mkdtempSync(join(tmpdir(), 'animation-ui-'));
const ffmpeg = (args: string[], out: string) => {
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args, join(dir, out)]);
  return new Uint8Array(readFileSync(join(dir, out)));
};
const mp4 = ffmpeg(['-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=15', '-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=48000', '-t', '4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', '-movflags', '+faststart'], 'render.mp4');
const png = (colour: string, name: string, size = '128x128') => ffmpeg(['-f', 'lavfi', '-i', `color=c=${colour}:s=${size}`, '-frames:v', '1'], `${name}.png`);
const wav = (hz: number, name: string) => ffmpeg(['-f', 'lavfi', '-i', `sine=frequency=${hz}:sample_rate=48000`, '-t', '2'], `${name}.wav`);

async function asset(kind: 'IMAGE' | 'VIDEO_CLIP', bytes: Uint8Array, mimeType: string, owner: { projectId?: string; channelId?: string }, ext: string) {
  const row = await c.db.mediaAsset.create({ data: { kind, storageKey: `ui-check/${kind.toLowerCase()}/${crypto.randomUUID()}.${ext}`, mimeType, sizeBytes: BigInt(bytes.byteLength), isMock: true, ...owner } });
  await c.providers.storage.put(row.storageKey, bytes, { contentType: mimeType });
  return row.id;
}

// ── The channel and its libraries ────────────────────────────────────────────

const { channelId } = await seedAnimationLibrary(c.db);
const slug = HISTORY_ECONOMICS_CHANNEL.slug;
await addGuideRule(c.db, slug, { area: 'pacing', text: 'A pop or a prop move at least every three seconds (UI check).' }, actor);
const guide = await getEffectiveGuide(c.db, slug);
const sprite = (colour: string, name: string) => asset('IMAGE', png(colour, name), 'image/png', { channelId }, 'png');
const bbox = { x: 0, y: 0, width: 128, height: 128 };
const pieter = await c.db.castCharacter.create({
  data: { channelId, key: 'pieter', name: 'Pieter Graanhout (UI check)', description: 'A tulip trader in a tall hat.', role: 'The trader we follow', basis: 'FICTION', likenessRule: 'An invented composite.', styleGuideId: guide.guideId, prompt: 'ui check', seed: 1, baseAssetId: await sprite('orange', 'pieter'), baseOriginalAssetId: await sprite('orange', 'pieter-original'), bbox, costUsd: 0.002, status: 'APPROVED' },
});
for (const [poseKey, colour] of [['talk', 'yellow'], ['shocked', 'red']] as const) {
  await c.db.castPose.create({ data: { characterId: pieter.id, poseKey, description: `${poseKey} (UI check)`, prompt: 'ui check', seed: 2, spriteAssetId: await sprite(colour, `pieter-${poseKey}`), originalAssetId: await sprite(colour, `pieter-${poseKey}-original`), bbox, costUsd: 0.002 } });
}
await c.db.castCharacter.create({
  data: { channelId, key: 'the-notary', name: 'The notary (UI check)', description: 'A notary at his desk.', role: 'Records the contracts', basis: 'REAL_LABELLED', likenessRule: 'Never a likeness of the real person: a clearly generic cartoon figure, always labelled by name on screen.', nameLabel: true, genericFigure: 'A 17th-century clerk in a black coat', styleGuideId: guide.guideId, prompt: 'ui check', seed: 3, baseAssetId: await sprite('gray', 'notary'), baseOriginalAssetId: await sprite('gray', 'notary-original'), bbox },
});
await c.db.castProp.create({ data: { channelId, key: 'tulip-bulb', name: 'A tulip bulb (UI check)', description: 'A brown bulb.', styleGuideId: guide.guideId, prompt: 'ui check', seed: 4, spriteAssetId: await sprite('brown', 'bulb'), originalAssetId: await sprite('brown', 'bulb-original'), bbox, costUsd: 0.002, status: 'APPROVED' } });
await c.db.castSet.create({ data: { channelId, key: 'tavern', name: 'The tavern (UI check)', description: 'A smoky tavern.', styleGuideId: guide.guideId, prompt: 'ui check', seed: 5, imageAssetId: await asset('IMAGE', png('darkred', 'tavern', '320x180'), 'image/png', { channelId }, 'png'), originalAssetId: await asset('IMAGE', png('darkred', 'tavern-original', '320x180'), 'image/png', { channelId }, 'png') } });
const music = { db: c.db, storage: c.providers.storage };
const serious = await importTrack(music, { bytes: wav(220, 'serious') }, { source: 'OTHER', title: 'A serious cello (UI check)', artist: 'UI Check Ensemble', licence: 'Test licence (UI check).', attribution: 'Music: A serious cello (UI check) by UI Check Ensemble', originUrl: null, tags: { tones: ['serious', 'melancholy'], energy: 1, instrumentation: ['cello'] } }, actor);
await importTrack(music, { bytes: wav(660, 'playful') }, { source: 'OTHER', title: 'A playful marimba (UI check)', artist: null, licence: 'Test licence (UI check).', attribution: null, originUrl: null, tags: { tones: ['playful', 'novelty'], energy: 3, instrumentation: ['marimba'] } }, actor);

// ── "animated": v1 approved and rendered, v2 in review, a note on the render ─

const animated = await approvedPreview('UI check — animated');
await setProjectChannel(c.db, animated.project.id, slug);
const firstShot = await c.db.shot.findFirstOrThrow({ where: { storyboardId: animated.v1.id, shotKey: { not: null } }, orderBy: { sortOrder: 'asc' }, select: { shotKey: true } });
await c.storyboards.edit(animated.v1.id, { expectedVersion: 1, ops: [{ op: 'updateShot', shotKey: firstShot.shotKey!, patch: { description: 'The quay at dawn instead (UI check).' } }] }, actor);
const v2 = await c.db.storyboard.findFirstOrThrow({ where: { projectId: animated.project.id }, orderBy: { version: 'desc' } });
const { phaseSeq } = await c.db.project.findUniqueOrThrow({ where: { id: animated.project.id }, select: { phaseSeq: true } });
const renderJob = await c.db.job.create({ data: { projectId: animated.project.id, type: 'ANIMATION_RENDER', status: 'SUCCEEDED', phaseSeq, attempts: 1, isMock: true, startedAt: new Date(Date.now() - 300_000), completedAt: new Date() } });
const videoId = await asset('VIDEO_CLIP', mp4, 'video/mp4', { projectId: animated.project.id }, 'mp4');
const report: AnimationRenderReport = {
  width: 320,
  height: 180,
  durationMs: 4000,
  scenes: { total: 6, byTemplate: { stage: 3, map: 1, motion: 2 }, bySource: { choreography: 2, fallback: 1, mapped: 1, title: 2 }, list: [] },
  fallbacks: [{ shotKey: 'SH003', reasons: ['the choreography named a pose the library lacks (UI check)'] }],
  newCast: [{ kind: 'character', key: 'pieter', costUsd: 0.002 }, { kind: 'pose', key: 'pieter/talk', costUsd: 0.002 }],
  missingCast: [],
  music: {
    narrationOnly: false,
    coverage: 0.5,
    cues: [{ trackId: serious.track.id, title: serious.track.title, startMs: 0, endMs: 2000, role: 'feature', tone: 'serious', reason: 'The cold open (UI check)' }],
    attributions: [serious.track.attribution!],
    notes: [],
  },
  levels: { ok: true, rule: { speechDb: 20, gapDb: 8 }, cues: [{ speechRatioDb: 23.4, gapRatioDb: 9.2, ok: true }], bus: { speechRatioDb: 22.8, gapRatioDb: 9.0, ok: true } },
  loudness: { integratedLufs: -14.1, truePeakDb: -1.3 },
  stillCheck: { maxStaticHoldMs: 3000, ok: true, scenes: [{ id: 'S01', longestStillMs: 1200, ok: true, fixed: true }] },
  probe: null,
  checks: [
    { name: 'probe', ok: true, detail: '320×180, SAR 1:1, 4.00 s, h264/aac' },
    { name: 'music-levels', ok: true, detail: 'every cue and the bus keep the level rule' },
    { name: 'motion', ok: true, detail: 'no stage scene holds still longer than 3000 ms' },
    { name: 'music', ok: true, detail: '1 cue(s), 50% of the video' },
  ],
  checksPassed: true,
  render: { frames: 60, framesPerSecond: 7.4, renderMs: 8100, bundleMs: 2100 },
  costs: { estimateUsd: 0.05, ceilingUsd: 3, spentUsd: 0.034, aiUsd: 0.03, imagesUsd: 0.004 },
  stepsMs: { total: 41_000 },
};
const render = await c.db.animationRender.create({
  data: { projectId: animated.project.id, storyboardId: animated.v1.id, storyboardVersion: 1, voiceAssemblyId: animated.v1.voiceAssemblyId, status: 'SUCCEEDED', jobId: renderJob.id, report: JSON.parse(JSON.stringify(report)), assetId: videoId, estimatedCostUsd: 0.05, maxCostUsd: 3, costUsd: 0.034, checksPassed: true, createdBy: actor, startedAt: renderJob.startedAt, finishedAt: new Date() },
});
const note = await addReviewNote(c.db, slug, { target: { kind: 'render', ref: render.id }, text: 'The music is too loud under the narration (UI check).', projectId: animated.project.id }, actor);

// ── "to render": v1 approved, no render yet ──────────────────────────────────

const toRender = await approvedPreview('UI check — to render');
await setProjectChannel(c.db, toRender.project.id, slug);
const estimate = await c.animation.estimate(toRender.project.id, toRender.v1.id);

rmSync(dir, { recursive: true, force: true });
const app = await buildApp(c);
await app.listen({ port: env.PORT, host: env.HOST });
c.runner.start();
const stop = async () => {
  await app.close();
  await c.close();
  process.exit(0);
};
process.on('SIGTERM', () => void stop());
process.on('SIGINT', () => void stop());
console.log(
  `READY ${JSON.stringify({
    channel: slug,
    animated: { slug: animated.project.slug, render: render.id, note: note.id, v2: v2.version, v2Status: v2.status },
    toRender: { slug: toRender.project.slug, estimateUsd: estimate.totalUsd, blocked: estimate.blocked },
    realStages: c.realStages,
  })}`,
);
