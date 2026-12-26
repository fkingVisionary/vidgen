import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AnimationRenderReport, SCOPE_END } from '@docengine/core';
import { JobRunner, PostgresJobQueue, ProjectService, createMockStageHandlers } from '@docengine/pipeline';
import { ALL_MOCK, MockVoiceProvider, ProviderError, createProviders, encodeWav, type NarrationRequest, type NarrationResult, type ObjectGenerationRequest, type ObjectGenerationResult, type ProviderSet, type SoundEffectRequest, type SoundEffectResult } from '@docengine/providers';
import { createScriptStage } from '@docengine/script';
import { createStoryArchitectureStage, createStoryMiningStage } from '@docengine/story';
import { seedFakeDossier } from '@docengine/story/testing';
import { FakeStoryboardAI, acmeCatalog, cutPointsIn, fakeBeats } from '@docengine/storyboard/testing';
import { StoryboardService, createStoryboardStage, storyboardGate } from '@docengine/storyboard';
import { VoiceService, createVoiceStage, voiceGate } from '@docengine/voice';
import { describe, expect, it } from 'vitest';
import { tulipInput, useTestDatabase } from '../../../../test/helpers.ts';
import { seedSayWhat } from '../channel/say-what-seed.ts';
import { reviseGuide, setProjectChannel } from '../channel/service.ts';
import { importTrack } from '../music/library.ts';
import { createAnimationRenderStage } from '../stage/job.ts';
import { AnimationService } from '../stage/service.ts';
import { plainChunk } from '../stage/testing-plain-chunk.ts';
import { INFORMATION_CHECKS, type SfxReport } from './checks.ts';
import { findSound } from './library.ts';
import { overClear } from './plan.ts';
import type { ChoreographyWithSoundOutput } from './prompt.ts';

/**
 * A story's sound effects through the ANIMATION_RENDER job (SW-030), against
 * a real database with MOCK images, storage and voice (its sound effects
 * priced here, as a real provider's are), a scripted AI, a music bed, real
 * Remotion and ffmpeg: Say What? as the seed makes it (sound effects on). The
 * choreographer is asked for each scene's sound; the plan places an ambience
 * bed and spot effects; the mixer measures them within the channel's rule
 * under the voice and never above the music; 'sfx-levels' passes; the sounds'
 * generation is counted in the render's spend. SFX_REUSE_ACROSS_VIDEOS off
 * (the default): they are kept for that render only, and the next render
 * generates them again; on: they go into the shared library and the next
 * render reuses them. With the channel's setting off (a guide version
 * without it) the render is what it was: no sound paragraph, no sound
 * effects, no voice calls, no sfx checks.
 *
 * SFX_EVIDENCE_DIR set: the levels report and the rendered video are written
 * there (to measure the audio's loudness outside the test).
 */

const db = useTestDatabase();

const HEADLESS_SHELL = '/opt/pw-browsers/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const browserExecutable = process.env.REMOTION_BROWSER_EXECUTABLE ?? (existsSync(HEADLESS_SHELL) ? HEADLESS_SHELL : undefined);

/** What a second of sound effects costs here (the price list's $0.12 a minute). */
const USD_PER_SECOND = 0.002;
const AMBIENCE = 'a quiet canal quay at dusk, water lapping, distant gulls';
const KNOCK = 'a firm knock on a wooden door';

/** A cue nothing in the story says or shows: its effect is left out (SOUND-3). */
const CANNON_CUE = 'the cannon fires across the harbour';
/** Up to four words around the i-th heard word, as the choreographer quotes them for a cue. */
const quote = (heard: readonly { text: string }[], i: number) =>
  heard
    .slice(Math.max(0, i - 2), i + 2)
    .map((h) => h.text)
    .join(' ') || 'the door';

/**
 * The MOCK voice with its sound effects priced: as far as the render can tell, a provider that charges for them. Its
 * narration sounds where its words are (a 220 Hz tone, pulsed like syllables): the music plays under the whole story
 * (MUSIC-2) and is set against the voice under his words, which the MOCK's beep and silence would not give it.
 */
class PricedSoundVoice extends MockVoiceProvider {
  asked: SoundEffectRequest[] = [];
  /** The sounds asked for while the service gave no answer (`silentFor`: how many asks more it gives none). */
  unanswered: SoundEffectRequest[] = [];
  silentFor = 0;
  /** Told before each sound that is made. */
  onAsk: (() => Promise<void>) | null = null;
  override async generateNarration(req: NarrationRequest): Promise<NarrationResult> {
    const r = await super.generateNarration(req);
    if (!r.alignment?.length) return r;
    const rate = 22_050;
    const s = new Int16Array(Math.round((r.durationMs / 1000) * rate));
    for (const w of r.alignment) {
      const end = Math.min(s.length, Math.ceil((w.endMs / 1000) * rate));
      for (let i = Math.floor((w.startMs / 1000) * rate); i < end; i++) {
        const t = i / rate;
        s[i] = Math.round(Math.sin(2 * Math.PI * 220 * t) * (Math.sin(2 * Math.PI * 3 * t) > 0 ? 1 : 0.3) * 9_000);
      }
    }
    return { ...r, audio: encodeWav(s, rate) };
  }
  override soundEffectUsd(seconds: number): number {
    return +(seconds * USD_PER_SECOND).toFixed(6);
  }
  override async soundEffect(req: SoundEffectRequest): Promise<SoundEffectResult> {
    if (this.unanswered.length < this.silentFor) {
      this.unanswered.push(req);
      throw new ProviderError('mock', '/v1/sound-generation: request timed out (test)', true, { attempts: 1 });
    }
    await this.onAsk?.();
    this.asked.push(req);
    const r = await super.soundEffect(req);
    return { ...r, meta: { ...r.meta, actualCostUsd: this.soundEffectUsd(req.seconds) } };
  }
}

/** The storyboard's planning calls, and the animation calls scripted: every picture passes; the choreographer gives each scene its sound when asked for it. */
class FakeRenderAI extends FakeStoryboardAI {
  choreographerSystems: string[] = [];

  override async generateObject<T>(req: ObjectGenerationRequest<T>): Promise<ObjectGenerationResult<T>> {
    if (!req.task.startsWith('animation.')) return super.generateObject(req);
    const user = req.messages.map((m) => m.content).join('\n');
    const meta = { provider: 'fake-ai', model: 'fake-model', mock: false, usage: [{ unit: 'INPUT_TOKENS' as const, quantity: Math.round(user.length / 4) }, { unit: 'OUTPUT_TOKENS' as const, quantity: 2_000 }] };
    const answer = (object: unknown) => ({ object: req.schema.parse(object), meta });
    if (req.task === 'animation.art-direction') {
      const first = /^- (SH\d+):/m.exec(user)![1]!;
      return answer({
        period: 'Haarlem, 1637',
        characters: [{ key: 'bulb-trader', name: 'A bulb trader', subjectKey: null, alsoPlays: [], basis: 'GENERIC', reuse: false, description: 'a plump middle-aged man', costume: 'a brown coat, a white falling collar and a tall black hat', features: 'a forked beard', role: 'an anonymous trader', genericFigure: null }],
        props: [],
        sets: [{ key: 'quay-at-dusk', name: 'Quay', description: 'an empty canal quay with brick houses', reuse: false, shots: [first] }],
        unseen: [],
        notes: [],
      });
    }
    if (req.task === 'animation.cast-qa') return answer({ singleFigure: true, fullBody: true, plainWhiteBackground: true, matchesStyleAnchor: true, periodAppropriate: true, noText: true, keyoutClean: true, resemblesPresenter: false, rightPlace: true, matchesProportions: true, drawingDefects: [], parts: null, offBrief: [], otherThings: [], objectDefects: [], issues: [] });
    if (req.task === 'animation.cast-review') return answer({ consistent: true, distinguishable: true, periodAppropriate: true, flagged: [], notes: [] });
    if (req.task === 'animation.set-surfaces') return answer({ floorY: 0.95, surfaces: [] });
    if (req.task === 'animation.look-judge') {
      const ids = [...user.matchAll(/^- (SH\d+)/gm)].map((m) => m[1]!);
      return answer({ scenes: ids.map((id) => ({ id, styleMatch: 8, legibility: 8, composition: 8, onBrief: 8, physics: 8, issues: [] })) });
    }
    // The choreographer: the trader on the quay; with a sound paragraph, the quay's ambience and a knock two thirds in.
    this.choreographerSystems.push(req.system ?? '');
    const sound = (req.system ?? '').includes('THE SOUND\n');
    // Pops off (Say What?'s guide v6, SW-031): its answer schema has no pops field, so the scenes leave them out.
    const popsOff = (req.system ?? '').includes('NO WORDS ON THE PICTURE: the answer has no pops');
    const shots = [...user.matchAll(/^SHOT (SH\d+)[^\n]*\n([\s\S]*?)(?=^SHOT |(?![\s\S]))/gm)].map((m) => {
      const heard = /words heard \(id text\): ([^\n]*)/.exec(m[2]!)?.[1] ?? '';
      const pairs = [...heard.matchAll(/\b(w\d+) (\S+)/g)].map((w) => ({ id: w[1]!, text: w[2]! }));
      return { key: m[1]!, words: [...m[2]!.matchAll(/\bw\d+\b/g)].map((w) => w[0]), heard: pairs };
    });
    // Without pops under the staging schema that has none, so the type is asserted.
    const out = {
      scenes: shots.map((shot) => {
        const w = (i: number) => shot.words[Math.max(0, Math.min(shot.words.length - 1, i))]!;
        return {
          shotKey: shot.key,
          set: 'quay-at-dusk',
          colour: '#f2d9a6',
          actors: [{ id: 'trader', character: 'bulb-trader', subjectKey: null, x: 0.6, height: 0.6, flip: false, enter: { at: w(0), from: 'none' }, exit: null, poses: [], talk: [{ from: w(1), to: w(5) }], hops: [w(6)], sizeGag: false }],
          props: [],
          ...(popsOff ? {} : { pops: [] }),
          shapes: [],
          camera: [{ at: w(7), zoom: 1.2, x: 0.05, y: 0.05, ease: 'snap' }],
          // SOUND-3: the knock quotes the words it sits on (its cue); a cannon nobody mentions is left out.
          ...(sound
            ? {
                sound: {
                  ambience: AMBIENCE,
                  effects: [
                    { cue: quote(shot.heard, Math.floor((shot.heard.length * 2) / 3)), what: KNOCK, at: shot.heard[Math.floor((shot.heard.length * 2) / 3)]?.id ?? w(0), length: 'short' as const },
                    { cue: CANNON_CUE, what: 'a distant ship cannon firing', at: w(1), length: 'short' as const },
                  ],
                },
              }
            : {}),
        };
      }),
      newCast: { characters: [], poses: [], props: [], sets: [] },
    } as ChoreographyWithSoundOutput;
    return answer(out);
  }
}

/** Two beats: up to the first block's end, then to the end of the scope (two shots, one per beat). */
function twoBeats(prompt: string) {
  const all = fakeBeats(prompt);
  const ids = cutPointsIn(prompt);
  const firstEnd = ids.find((id) => id.endsWith(':end') && id !== ids[ids.length - 1]) ?? ids[Math.floor(ids.length / 2)]!;
  const [a] = all.beats;
  return { beats: [{ ...a!, from: ids[0]!, to: firstEnd }, { ...a!, from: firstEnd, to: SCOPE_END, title: 'The rest (test)' }], subjects: [] };
}

/** A 30-second music bed (two sines), as the render tests import one. */
function wav(seconds: number): Uint8Array {
  const rate = 22_050;
  const s = new Int16Array(Math.round(seconds * rate));
  for (let i = 0; i < s.length; i++) s[i] = Math.round((Math.sin((2 * Math.PI * 196 * i) / rate) + 0.5 * Math.sin((2 * Math.PI * 294 * i) / rate)) * 8_000);
  return encodeWav(s, rate);
}

/** The clock of a render's waits, which end at once. */
function noWaiting() {
  let at = 0;
  return { now: () => at, sleep: async (ms: number) => void (at += ms) };
}

function setup(opts: { reuse?: boolean } = {}) {
  const ai = new FakeRenderAI();
  ai.beats = twoBeats;
  const voiceProvider = new PricedSoundVoice();
  const providers: ProviderSet = { ...createProviders(ALL_MOCK), ai, voice: voiceProvider };
  const catalog = acmeCatalog();
  const projects = new ProjectService({ db, gateHooks: { VOICE: voiceGate(), STORYBOARD: storyboardGate({ catalog }) } });
  const voice = new VoiceService({ db, projects, providers, config: { confirmCharacters: 3000, maxCharacters: 40_000 } });
  const runner = new JobRunner({
    db,
    queue: new PostgresJobQueue(db),
    projects,
    providers,
    handlers: {
      ...createMockStageHandlers(),
      STORY_MINING: createStoryMiningStage(),
      STORY_ARCHITECTURE: createStoryArchitectureStage(),
      SCRIPT: createScriptStage(),
      VOICE: createVoiceStage({ concurrency: 2 }),
      STORYBOARD_PREVIEW: createStoryboardStage('STORYBOARD_PREVIEW', { catalog }),
      ANIMATION_RENDER: createAnimationRenderStage({ serviceClock: noWaiting(), width: 640, height: 360, concurrency: 2, renderChunk: plainChunk, narrationAudio: (id) => voice.assemblyAudio(id), ...(browserExecutable ? { browserExecutable } : {}), ...(opts.reuse !== undefined ? { sfxReuseAcrossVideos: opts.reuse } : {}) }),
    },
    retryBaseDelayMs: 0,
  });
  const storyboards = new StoryboardService({ db, projects, catalog, realStage: true, planningCeilingUsd: 5, toJobView: (j) => j });
  const animation = new AnimationService({ db, projects, providers, ceilingUsd: 3, realStage: true });
  return { ai, voiceProvider, providers, projects, runner, voice, storyboards, animation };
}
type Setup = ReturnType<typeof setup>;

const SIX = ['The Semper Augustus price', 'The ruin that never happened', 'Proefman in court', 'The tavern colleges', 'Striped tulips', 'The courts step back'];

/** An approved two-shot storyboard of a 20-second opening audition (MOCK voice) on Say What? as the seed makes it. */
async function approvedSayWhatStoryboard(s: Setup): Promise<{ projectId: string; storyboardId: string; version: number; channelId: string }> {
  const p = await s.projects.createProject({ ...tulipInput, targetMinutesMin: 2, targetMinutesMax: 4 }, 'test');
  await db.project.update({ where: { id: p.id }, data: { status: 'RESEARCH_COMPLETE', phaseSeq: 2 } });
  await seedFakeDossier(db, p.id);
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
  await s.projects.recordApproval(p.id, { gate: 'SCRIPT', decision: 'APPROVED' }, 'editor');
  const { run: number } = await s.voice.createRun(p.id, { scope: { kind: 'AUDITION', seconds: 20 } }, 'editor');
  await s.runner.drain();
  const run = await db.voiceRun.findUniqueOrThrow({ where: { projectId_number: { projectId: p.id, number } } });
  await s.storyboards.generate(p.id, { narration: { runId: run.id }, selectionRevision: 0, confirm: true }, 'editor');
  await s.runner.drain();
  const board = await db.storyboard.findFirstOrThrow({ where: { projectId: p.id }, orderBy: { version: 'desc' } });
  await db.storyboard.update({ where: { id: board.id }, data: { status: 'APPROVED', decidedBy: 'editor', decidedAt: new Date() } });
  const seeded = await seedSayWhat(db, s.providers.storage, { voice: { model: 'test-voice-model', outputFormat: 'mp3_44100_128' } });
  if (seeded.skipped) throw new Error(`The say-what seed was skipped: ${seeded.reason}`);
  await setProjectChannel(db, p.id, seeded.channelId);
  await importTrack({ db, storage: s.providers.storage }, { bytes: wav(30) }, { source: 'OTHER', title: 'Test bed', artist: null, licence: 'Test licence.', attribution: 'Music: Test bed (test)', originUrl: null, tags: { tones: ['curious', 'serious'], energy: 2, instrumentation: ['sine'] } }, 'test');
  return { projectId: p.id, storyboardId: board.id, version: board.version, channelId: seeded.channelId };
}

async function renderOnce(s: Setup, b: { projectId: string; storyboardId: string; version: number }) {
  const { render, job } = await s.animation.render(b.projectId, { storyboardId: b.storyboardId, version: b.version, confirm: true, maxCostUsd: 2 }, 'editor');
  await s.runner.drain();
  const done = await db.job.findUniqueOrThrow({ where: { id: job.id } });
  expect(done.error).toBeNull();
  expect(done.status).toBe('SUCCEEDED');
  const view = await s.animation.get(render.id);
  // The report as stored (the view reads it through the contract, which does not name the sound effects).
  const raw = (await db.animationRender.findUniqueOrThrow({ where: { id: render.id } })).report as { sfx?: SfxReport };
  const calls = await db.providerCall.findMany({ where: { jobId: job.id }, orderBy: { startedAt: 'asc' } });
  return { report: AnimationRenderReport.parse(view.report), sfx: raw.sfx, assetId: view.assetId!, calls, render };
}

describe('sound effects through the render job (Say What? as the seed makes it)', () => {
  it('places an ambience bed and spot effects, mixes them within the rule under the voice and the music, passes sfx-levels and counts their cost; off, the render is what it was', { timeout: 1_200_000 }, async () => {
    const s = setup();
    const b = await approvedSayWhatStoryboard(s);

    // KI-969: the voice service gives no answer when the mix first asks for its sounds: two of them, four times each.
    // The try ends there, so that no mix is saved without them, and the next one has them all.
    s.voiceProvider.silentFor = 8;
    const kept: unknown[] = [];
    s.voiceProvider.onAsk = async () => {
      const job = await db.job.findFirstOrThrow({ where: { projectId: b.projectId, type: 'ANIMATION_RENDER', status: 'RUNNING' } });
      kept.push([job.attempts, (job.checkpoint as { left?: Record<string, number> }).left?.['spend.unsure']]);
    };

    // 1. On: the choreographer is asked for the sound, and gives it.
    const on = await renderOnce(s, b);
    s.voiceProvider.onAsk = null;
    expect(s.voiceProvider.unanswered).toHaveLength(8);
    // What those asks may have cost is counted by the next try too.
    const mayHaveCost = s.voiceProvider.unanswered.reduce((usd, r) => usd + s.voiceProvider.soundEffectUsd(r.seconds), 0);
    expect(kept[0]).toEqual([2, expect.closeTo(mayHaveCost, 6)]);
    expect(s.ai.choreographerSystems.length).toBeGreaterThan(0);
    for (const sys of s.ai.choreographerSystems) expect(sys).toContain('THE SOUND\n');
    const sfx = on.sfx!;
    // The evidence first (it shows what failed too).
    if (process.env.SFX_EVIDENCE_DIR) {
      const dir = process.env.SFX_EVIDENCE_DIR;
      mkdirSync(dir, { recursive: true });
      const asset = await db.mediaAsset.findUniqueOrThrow({ where: { id: on.assetId } });
      writeFileSync(join(dir, 'render.mp4'), await s.providers.storage.get(asset.storageKey));
      writeFileSync(join(dir, 'sfx-report.json'), JSON.stringify({ sfx, loudness: on.report.loudness, music: on.report.levels, checks: on.report.checks, costs: on.report.costs }, null, 2));
    }

    expect(sfx).toBeDefined();
    expect(sfx.rule).toMatchObject({ ambience: { underSpeechDbBelowVoice: 26, betweenSpeechDbBelowVoice: 18 }, spot: { dbBelowVoice: 16, maxPerMinute: 6 }, fadeMs: { min: 300, max: 800 } });
    // Effects placed (SOUND-3): the quay's bed and the knocks on the words they quote, under the words 20 dB under the
    // voice; no whoosh (one set: no cut to a new place, none out of the title card) and no pops. The cannon nobody
    // mentions is left out as not about its shot. Nothing missing, none over a section's first words.
    expect(sfx.beds).toBeGreaterThanOrEqual(1);
    expect(sfx.spots).toBeGreaterThanOrEqual(1);
    expect(sfx.placed.filter((p) => p.role === 'ambience').every((p) => p.description === AMBIENCE)).toBe(true);
    const spots = sfx.placed.filter((p) => p.role === 'spot');
    expect(spots.filter((p) => p.kind === 'action').map((p) => p.description)).toEqual(expect.arrayContaining([KNOCK]));
    expect(spots.every((p) => p.kind === 'action' || p.kind === 'impact')).toBe(true);
    for (const p of spots.filter((x) => x.kind === 'action')) expect(p, p.id).toMatchObject({ description: KNOCK, cue: expect.any(String), underSpeech: true, dbBelowVoice: 20 });
    const cannons = sfx.dropped.filter((d) => d.what.includes('cannon'));
    expect(cannons.length).toBeGreaterThanOrEqual(1);
    for (const c of cannons) expect(c).toMatchObject({ meaning: true, why: `its cue "${CANNON_CUE}" is not in its shot's words or what the shot shows` });
    expect(sfx.flair).toMatchObject({ kinds: { whoosh: 0 }, overSpeechDb: 20 });
    expect(sfx.flair!.kinds.action).toBe(spots.filter((p) => p.kind === 'action').length);
    expect(sfx.missing).toEqual([]);
    expect(sfx.mixedWithout).toBeNull();
    expect(overClear(sfx.placed, sfx.clear)).toEqual([]);
    expect(sfx.clear.length).toBeGreaterThanOrEqual(1);
    // One bed and each spot sound in the library, each generated once.
    const keys = new Set(sfx.placed.map((p) => p.key));
    expect(sfx.generated).toBe(keys.size);
    expect(s.voiceProvider.asked).toHaveLength(keys.size);
    expect(s.voiceProvider.asked[0]).toMatchObject({ seconds: 20, loop: true });

    // The mix measured within the rule, as heard (KI-420: the knocks play without the duck under the voice, the bed
    // keeps it and is measured after it): the bed 26 dB under the voice under speech and 18 between, a knock under the
    // words 20 under it, each within the 2 dB tolerance (never louder than its band); all of them under the music bus.
    const levels = sfx.levels!;
    expect(levels.ok).toBe(true);
    expect(levels.heard).toBe(true);
    expect(levels.effects.length).toBe(sfx.placed.length);
    for (const e of levels.effects) {
      expect(e.ok, e.id ?? '').toBe(true);
      if (e.role === 'ambience') {
        if (e.speechRatioDb !== null) expect(Math.abs(e.speechRatioDb - 26), `${e.id} under speech`).toBeLessThanOrEqual(2);
        if (e.gapRatioDb !== null) expect(Math.abs(e.gapRatioDb - 18), `${e.id} between speech`).toBeLessThanOrEqual(2);
        expect(e.speechRatioDb ?? e.gapRatioDb).not.toBeNull();
      } else {
        expect(e.targetDb, e.id ?? '').toBe(spots.find((p) => p.id === e.id)!.dbBelowVoice);
        expect(Math.abs(e.peakRatioDb! - e.targetDb!), e.id ?? '').toBeLessThanOrEqual(2);
      }
    }
    expect(levels.bus.ok).toBe(true);
    expect(levels.bus.speechRatioDb!).toBeGreaterThanOrEqual(16 - 2);
    // The music plays under the whole story, its levels as heard with no duck on it (MUSIC-2): the effects measured
    // against it as it is heard, never above it where they meet.
    expect(on.report.music.narrationOnly).toBe(false);
    expect(on.report.levels).toMatchObject({ ok: true, heard: true, rule: { speechDb: 18, gapDb: 8 } });
    if (levels.bus.belowMusicDb !== null) expect(levels.bus.belowMusicDb).toBeGreaterThanOrEqual(0);

    // The checks: 'sfx-levels' passes and counts; 'sfx' says what is in the mix; the music still keeps its rule.
    const check = (name: string) => on.report.checks.find((c) => c.name === name);
    expect(check('sfx-levels')).toMatchObject({ ok: true, detail: expect.stringMatching(/^\d+ effect\(s\) keep the rule: ambience /) });
    expect(check('sfx')).toMatchObject({ ok: true, detail: expect.stringContaining(`${sfx.beds} ambience bed(s) and ${sfx.spots} spot effect(s) in the mix (${keys.size} generated, 0 reused); ${sfx.flair!.perMinute.spots} spot effect(s) and ${sfx.flair!.perMinute.beds} bed(s) a minute (`) });
    expect(check('sfx')!.detail).toContain(`${sfx.dropped.filter((d) => d.meaning).length} left out as not about its shot's words or action`);
    expect(check('sfx-levels')!.detail).toContain('spot effects under the words');
    expect(check('sfx-levels')!.detail).toContain('measured as heard');
    expect(check('sfx-levels')!.detail).toMatch(/spot effects over the narrator's words \d+\.\d dB under the voice there \(aim 20\)/);
    expect(check('music-levels')).toMatchObject({ ok: true });
    expect(on.report.checksPassed).toBe(on.report.checks.filter((c) => !INFORMATION_CHECKS.includes(c.name)).every((c) => c.ok));
    // The whole mix within the loudness target (−14 LUFS integrated, true peak under −1 dBTP), as without effects.
    expect(Math.abs(on.report.loudness!.integratedLufs + 14)).toBeLessThanOrEqual(1);
    expect(on.report.loudness!.truePeakDb).toBeLessThanOrEqual(-0.9);

    // The cost counted: the two generations are the render's voice calls, in its spend under the ceiling.
    const voiceCalls = on.calls.filter((c) => c.kind === 'VOICE' && c.status === 'SUCCEEDED');
    expect(voiceCalls.map((c) => c.operation)).toEqual(Array(keys.size).fill('soundEffect'));
    const sfxUsd = +(s.voiceProvider.asked.reduce((n, r) => n + r.seconds, 0) * USD_PER_SECOND).toFixed(6);
    expect(voiceCalls.reduce((n, c) => n + Number(c.actualCostUsd ?? c.estimatedCostUsd ?? 0), 0)).toBeCloseTo(sfxUsd, 6);
    expect(sfx.costUsd).toBeCloseTo(sfxUsd, 6);
    expect(on.report.costs.spentUsd).toBeCloseTo(on.report.costs.aiUsd + on.report.costs.imagesUsd + sfxUsd, 4);
    // The estimate allowed for them (two beds and four long spot effects a minute: one minute here).
    expect(on.report.costs.estimateUsd).not.toBeNull();
    // SFX_REUSE_ACROSS_VIDEOS off (the default): kept with their licence as the project's assets, for this render only.
    for (const p of sfx.placed) {
      const row = await findSound(db, { key: p.key, role: p.role }, { allowMock: true, scope: { acrossVideos: false, projectId: b.projectId, renderId: on.render.id } });
      expect(row, p.key).toMatchObject({ id: p.assetId, projectId: b.projectId, channelId: null, kind: p.role === 'ambience' ? 'AMBIENCE' : 'SFX', metadata: { sfxKey: p.key, sfxRender: on.render.id, licence: expect.stringMatching(/^MOCK/), origin: 'generated' } });
      expect(await findSound(db, { key: p.key, role: p.role }, { allowMock: true, scope: { acrossVideos: true, projectId: b.projectId, renderId: on.render.id } }), p.key).toBeNull();
    }
    // A second render of the same story generates them again: nothing one render made is found by another.
    s.voiceProvider.asked = [];
    const again = await renderOnce(s, b);
    expect(again.sfx).toMatchObject({ generated: keys.size, reused: 0, missing: [] });
    expect(s.voiceProvider.asked).toHaveLength(keys.size);
    expect(again.sfx!.costUsd).toBeCloseTo(sfxUsd, 6);
    expect(again.sfx!.placed.every((p) => !sfx.placed.some((q) => q.assetId === p.assetId))).toBe(true);

    // 2. Off: a guide version without the setting (what every channel without it has): no sound paragraph, no sound
    // effects, no voice call, no sfx checks or report.
    const off = await reviseGuide(db, b.channelId, (content) => {
      const { sfx: _sfx, ...profile } = content.profile;
      return { content: { ...content, profile }, note: 'without sound effects (test)' };
    }, 'test');
    await db.project.update({ where: { id: b.projectId }, data: { channelGuideId: off!.guideId } });
    s.ai.choreographerSystems = [];
    s.voiceProvider.asked = [];
    const plain = await renderOnce(s, b);
    expect(s.ai.choreographerSystems.length).toBeGreaterThan(0);
    for (const sys of s.ai.choreographerSystems) expect(sys).not.toContain('THE SOUND');
    expect(plain.sfx).toBeUndefined();
    expect(plain.report.checks.map((c) => c.name)).not.toEqual(expect.arrayContaining(['sfx']));
    expect(plain.report.checks.map((c) => c.name).filter((n) => n.startsWith('sfx'))).toEqual([]);
    expect(plain.calls.filter((c) => c.kind === 'VOICE')).toEqual([]);
    expect(s.voiceProvider.asked).toEqual([]);
    expect(plain.report.checks.map((c) => c.name)).toEqual(on.report.checks.map((c) => c.name).filter((n) => !n.startsWith('sfx')));
    expect(plain.report.guide).toMatchObject({ id: off!.guideId });
  });

  it('SFX_REUSE_ACROSS_VIDEOS on: the sounds go into the shared library and the next video reuses them, paying nothing for them', { timeout: 1_200_000 }, async () => {
    const s = setup({ reuse: true });
    const b = await approvedSayWhatStoryboard(s);
    const first = await renderOnce(s, b);
    const made = new Set(first.sfx!.placed.map((p) => p.key)).size;
    expect(first.sfx).toMatchObject({ generated: made, reused: 0, missing: [] });
    for (const p of first.sfx!.placed) {
      const row = await findSound(db, { key: p.key, role: p.role }, { allowMock: true, scope: { acrossVideos: true, projectId: b.projectId, renderId: 'another' } });
      expect(row, p.key).toMatchObject({ id: p.assetId, projectId: null, channelId: null, metadata: { sfxKey: p.key, licence: expect.stringMatching(/^MOCK/), reuse: 'across-videos' } });
    }
    s.voiceProvider.asked = [];
    const second = await renderOnce(s, b);
    expect(second.sfx).toMatchObject({ generated: 0, reused: made, missing: [], costUsd: 0 });
    expect(second.sfx!.placed.map((p) => p.assetId).sort()).toEqual(first.sfx!.placed.map((p) => p.assetId).sort());
    expect(second.sfx!.placed.every((p) => p.reused)).toBe(true);
    expect(s.voiceProvider.asked).toEqual([]);
    expect(second.calls.filter((c) => c.kind === 'VOICE')).toEqual([]);
    expect(second.report.checks.find((c) => c.name === 'sfx-levels')).toMatchObject({ ok: true });
    expect(second.report.checks.find((c) => c.name === 'sfx')).toMatchObject({ ok: true, detail: expect.stringContaining(`(0 generated, ${made} reused)`) });
  });
});
