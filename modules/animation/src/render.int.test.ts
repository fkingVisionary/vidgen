import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AnimationRenderReport, SCOPE_END, type JobType } from '@docengine/core';
import type { Prisma } from '@docengine/database';
import { BATCH_OPERATION, EVENT, JobRunner, PostgresJobQueue, ProjectService, createMockStageHandlers, type JobRunnerOptions, type StageHandler } from '@docengine/pipeline';
import { ALL_MOCK, ProviderError, createProviders, encodeWav, withSimulatedBatch, type ImageProvider, type ObjectGenerationRequest, type ObjectGenerationResult, type ProviderSet, type SimulatedBatchOptions } from '@docengine/providers';
import { createScriptStage } from '@docengine/script';
import { createStoryArchitectureStage, createStoryMiningStage } from '@docengine/story';
import { seedFakeDossier } from '@docengine/story/testing';
import { FakeStoryboardAI, acmeCatalog, cutPointsIn, fakeBeats } from '@docengine/storyboard/testing';
import { StoryboardService, createStoryboardStage, storyboardGate, type SubjectOutput } from '@docengine/storyboard';
import { VoiceService, createVoiceStage, voiceGate } from '@docengine/voice';
import { renderVideo, type RenderVideoOptions } from '@docengine/render';
import sharp from 'sharp';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { tulipInput, useTestDatabase } from '../../../test/helpers.ts';
import { askRedraw } from './cast/asked.ts';
import { SAME_PLACE_AGAIN } from './cast/prompts.ts';
import { CastLibrary } from './cast/service.ts';
import { seedSayWhat } from './channel/say-what-seed.ts';
import { seedAnimationLibrary } from './channel/seed.ts';
import { setProjectChannel } from './channel/service.ts';
import { importTrack } from './music/library.ts';
import { CHUNK_PREFIX } from './stage/chunk-store.ts';
import { INTERRUPTED_NOTE, createAnimationRenderStage, rowAfterTry, writeRowAfterTry } from './stage/job.ts';
import { SEX_CLAIMS } from './stage/sex.ts';
import type { ChoreographyOutput } from './stage/schemas.ts';
import { AnimationService } from './stage/service.ts';
import { FEW_ASKS, SERVICE_WAIT_MS, type ServiceClock } from './stage/service-wait.ts';
import { plainChunk } from './stage/testing-plain-chunk.ts';

/**
 * The ANIMATION_RENDER job end to end against a real database, with a
 * scripted AI (the storyboard's planning calls and the choreography), the
 * MOCK image provider, MOCK storage and the MOCK voice: a tiny two-shot
 * storyboard of an opening audition is approved, a render is estimated and
 * confirmed, and the job choreographs, generates the cast it lacks, renders
 * with Remotion at 640×360, mixes narration and a library track, muxes,
 * probes and stores the MP4. No paid call, no network.
 */

const db = useTestDatabase();

/** KI-969: whether the look judge is asked about each scene on its own (a two-shot story is one batch). */
const look = vi.hoisted(() => ({ oneByOne: false }));
vi.mock('./stage/look.ts', async (original) => {
  const real = await original<typeof import('./stage/look.ts')>();
  const batches: typeof real.batches = (items, size) => real.batches(items, look.oneByOne ? 1 : size);
  return { ...real, batches };
});

/** KI-836: whether the narrator says over the first shot that a door blew open (the script here never does). */
const narration = vi.hoisted(() => ({ doorBlown: false }));
vi.mock('./stage/state.ts', async (original) => {
  const real = await original<typeof import('./stage/state.ts')>();
  const said = ['The', 'door', 'blew', 'open.'];
  const placesAfter: typeof real.placesAfter = (plan, shots, words, ...rest) => {
    const spoken = words.map((w, i) => (said[i] ? { ...w, text: said[i].replace('.', ''), written: said[i] } : w));
    return real.placesAfter(plan, shots, narration.doorBlown ? spoken : words, ...rest);
  };
  return { ...real, placesAfter };
});

const HEADLESS_SHELL = '/opt/pw-browsers/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const browserExecutable = process.env.REMOTION_BROWSER_EXECUTABLE ?? (existsSync(HEADLESS_SHELL) ? HEADLESS_SHELL : undefined);

/** KI-803: a library set painted from words with a helicopter in them, and the place as a story's art director describes it. */
const ROOF_SET = 'depot-roof';
const ROOF_PAINTED = 'a flat grey depot roof with a glass pyramid in the middle, a helicopter to one side';
const ROOF_PLANNED = 'a flat grey depot roof with a glass pyramid in the middle';

/**
 * The storyboard's planning calls, plus the scripted animation calls: the art
 * director (a bulb trader, a bulb, a quay for the first shot), the
 * choreographer (the first shot of each section staged, the rest left to the
 * simple staging), the asset QA (every picture passes), the contact-sheet
 * review (flags the bulb once) and the look judge (the first shot under the
 * bar on the first look, fine after it is re-staged).
 */
/** KI-978: clothes with a word on them. */
const WORDY_CLOTHES =
  'a brown coat with "TULIPS" across the back, a white falling collar, brown breeches and a tall black hat';

/** KI-978: someone of no subject under the key of the story's lookout (KI-981: who is then drawn under another key). */
const NEIGHBOUR = {
  key: 'the-lookout',
  name: 'A neighbour',
  subjectKey: null,
  alsoPlays: [],
  basis: 'GENERIC',
  reuse: false,
  description: 'a thin old man',
  costume: 'a grey coat, grey breeches and a flat cap',
  features: 'a long nose',
  role: 'a neighbour',
  genericFigure: null,
};
/** KI-978: the storyboard's lookout, seen in the second shot. */
const LOOKOUT: SubjectOutput = {
  key: 'CS01',
  kind: 'CHARACTER',
  castId: null,
  anonymous: true,
  name: 'The lookout',
  description: 'A young man who keeps watch (test).',
  era: null,
  location: null,
  approximateAge: null,
  clothing: null,
  physicalDescription: null,
  visualIdentity: { palette: [], silhouette: null, props: [] },
  designDetails: [],
  rules: [],
  claimKeys: [],
};

/** The director's note on the scene it sends back (DIRECT-REVIEW). */
const DIRECTOR_NOTE = "on the bulb's word the trader changes to the pointing pose and the camera punches in on the bulb";

class FakeRenderAI extends FakeStoryboardAI {
  choreographies: string[] = [];
  animationCalls: Record<string, number> = {};
  /** Per animation task, each request's system prompt and whether it asked the provider to cache it (COST-1). */
  animationSystems: Record<string, { system: string; cached: boolean }[]> = {};
  lookCalls = 0;
  rejectQuay = false;
  /** The asset QA finds lettering in every painted map set (PILOT-FIX-5a). */
  rejectMap = false;
  /** The contact-sheet review flags the bulb (once per render); off, it flags nothing. */
  reviewFlags = true;
  /**
   * KI-803: the art director stages the first shot on the library's depot roof (a set painted with a helicopter in it)
   * and casts the story's own helicopter; the choreographer stands it on the roof, in the set the brief names.
   */
  roof = false;
  /** KI-803: the choreographer stages no helicopter on the roof, though the brief says it is its prop there. */
  roofBare = false;
  /** SEX-1 (KI-842): the art director reuses the library's trader, and words them so (null: drawn new, as a man). */
  reusedTrader: { description: string; features: string } | null = null;
  /** SEX-1: whether a claim that the drawing shows the wrong sex holds (every other claim does). */
  sexHolds = true;
  /** SEX-1: the asset QA fails every painting whose words have this (a redraw that never passes); null: none. */
  rejectDrawn: string | null = null;
  /** The re-check's user messages (each drawing's claims are in them). */
  rechecks: string[] = [];
  /** KI-870: the re-staging call answers with no scene (as if its run went unanswered): the shot keeps the staging it had. */
  restageBlank = false;
  /** KI-876: a re-staging call stages the first shot in the first set its cast list lists (else on the quay, as always). */
  restageListed = false;
  /** KI-969: the drawing defect the look judge sees in the trader's picture, the next time it is asked; null: none. */
  defectSeen: string | null = null;
  /** KI-836: every shot is on the quay, and the quay has a door the story can blow open. */
  quayDoor = false;
  /** DIRECT-REVIEW (SW-133): the director's user messages, and whether its call is refused. */
  directReads: string[] = [];
  directRefused = false;
  /**
   * KI-978: the plan's words deny and dictate writing, and a person of it has the key the lookout's own name gives; the
   * choreographer stages a pose it never asks for, and a scene staged again one with a word in it.
   */
  wordy = false;
  /** KI-969: what the service fails an animation call with, by its task and words, before anything is answered. */
  fault: ((task: string, user: string) => ProviderError | null) | null = null;

  override async generateObject<T>(req: ObjectGenerationRequest<T>): Promise<ObjectGenerationResult<T>> {
    if (!req.task.startsWith('animation.')) return super.generateObject(req);
    this.animationCalls[req.task] = (this.animationCalls[req.task] ?? 0) + 1;
    const fault = this.fault?.(req.task, req.messages.map((m) => m.content).join('\n'));
    if (fault) throw fault;
    (this.animationSystems[req.task] ??= []).push({ system: req.system ?? '', cached: req.cacheSystemPrompt === true });
    const user = req.messages.map((m) => m.content).join('\n');
    const meta = { provider: 'fake-ai', model: 'fake-model', mock: false, usage: [{ unit: 'INPUT_TOKENS' as const, quantity: Math.round(user.length / 4) }, { unit: 'OUTPUT_TOKENS' as const, quantity: 2_000 }] };
    const answer = (object: unknown) => ({ object: req.schema.parse(object), meta });
    if (req.task === 'animation.art-direction') {
      const first = /^- (SH\d+):/m.exec(user)![1]!;
      return answer({
        period: 'Haarlem, 1637',
        characters: [
          this.reusedTrader
            ? { key: 'bulb-trader', name: 'A bulb trader', subjectKey: null, alsoPlays: [], basis: 'GENERIC', reuse: true, description: this.reusedTrader.description, costume: 'a brown coat with a plain round badge, a white falling collar and a brown skirt', features: this.reusedTrader.features, role: 'an anonymous trader', genericFigure: null }
            : { key: 'bulb-trader', name: 'A bulb trader', subjectKey: null, alsoPlays: [], basis: 'GENERIC', reuse: false, description: 'a plump middle-aged man', costume: this.wordy ? WORDY_CLOTHES : 'a brown coat, a white falling collar, brown breeches and a tall black hat', features: 'a forked beard and red cheeks', role: 'an anonymous trader', genericFigure: null },
          ...(this.wordy ? [NEIGHBOUR] : []),
        ],
        props: [
          { key: 'tulip-bulb', name: 'Tulip bulb', description: `a single brown tulip bulb with a pale tip${this.wordy ? ', no lettering or numbers on it' : ''}`, reuse: false, sizeVsPerson: 0.12 },
          ...(this.roof ? [{ key: 'getaway-helicopter', name: 'Getaway helicopter', description: 'a small white helicopter with a red stripe', reuse: user.includes('- prop getaway-helicopter'), sizeVsPerson: 1.5 }] : []),
        ],
        sets: [this.roof ? { key: ROOF_SET, name: 'Depot roof', description: ROOF_PLANNED, reuse: true, shots: [first] } : { key: 'quay-at-dusk', name: 'Quay', description: `an empty canal quay with brick houses${this.quayDoor ? ' and a wooden door' : ''}${this.wordy ? ', no signs, no words' : ''}`, reuse: false, shots: this.quayDoor ? [...user.matchAll(/^- (SH\d+):/gm)].map((m) => m[1]!) : [first] }],
        unseen: [],
        notes: [],
      });
    }
    // Every picture passes, but (when told to) the quay: the QA sees people in it, every time; and the map set: it sees
    // lettering in it, every time.
    if (req.task === 'animation.cast-qa') {
      const reject = (this.rejectQuay && user.includes('canal quay')) || (!!this.rejectDrawn && user.includes(this.rejectDrawn));
      const lettered = this.rejectMap && user.includes('seen from high above');
      return answer({ singleFigure: !reject, fullBody: true, plainWhiteBackground: true, matchesStyleAnchor: true, periodAppropriate: true, noText: !lettered, keyoutClean: true, resemblesPresenter: false, rightPlace: true, matchesProportions: true, drawingDefects: [], parts: null, offBrief: [], otherThings: [], objectDefects: [], issues: reject ? ['two porters stand on the quay'] : lettered ? ['the river is lettered "AMSTEL"'] : [] });
    }
    // The re-check of approved people (FIX-AT-SOURCE): every drawing clean, and a claim made of one plainly in it (one
    // that it shows the wrong sex, as told: sexHolds).
    if (req.task === 'animation.cast-recheck') {
      this.rechecks.push(user);
      const labels = (req.messages[0]?.images ?? []).map((i) => (i.label ?? '').replace('DRAWING ', ''));
      const claim = (drawing: string) => new RegExp(`^CLAIM for DRAWING ${drawing}: (.*)$`, 'm').exec(user)?.[1];
      const seen = (c: string | undefined) => (c === undefined ? null : c.includes('the person is a') ? this.sexHolds : true);
      return answer({ drawings: labels.map((drawing) => ({ drawing, otherThings: [], parts: { heads: 1, arms: 2, hands: 2, legs: 2, eyes: 2 }, drawingDefects: [], carries: [], seen: seen(claim(drawing)) })) });
    }
    if (req.task === 'animation.cast-review') {
      const bulb = this.reviewFlags ? Number(/^(\d+)\. prop tulip-bulb$/m.exec(user)?.[1] ?? 0) : 0;
      return answer({ consistent: true, distinguishable: true, periodAppropriate: true, flagged: bulb ? [{ item: bulb, issue: 'make the bulb rounder and browner' }] : [], notes: [] });
    }
    if (req.task === 'animation.set-surfaces') return answer({ floorY: 0.95, surfaces: [{ label: 'quay wall', y: 0.7, x0: 0.2, x1: 0.8 }] });
    if (req.task === 'animation.look-judge') {
      this.lookCalls++;
      const ids = [...user.matchAll(/^- (SH\d+)/gm)].map((m) => m[1]!);
      const item = /\b(?:pose|character) bulb-trader[^\s,;|]*/.exec(user)?.[0];
      if (this.defectSeen && item) {
        const castDefects = [{ item, defect: this.defectSeen }];
        this.defectSeen = null;
        const good = { styleMatch: 8, legibility: 8, composition: 8, onBrief: 8, physics: 8, issues: [] };
        return answer({ scenes: ids.map((id, i) => ({ id, ...good, castDefects: i === 0 ? castDefects : [] })) });
      }
      return answer({ scenes: ids.map((id, i) => (this.lookCalls === 1 && i === 0 ? { id, styleMatch: 8, legibility: 3, composition: 4, onBrief: 7, physics: 8, issues: ['the trader is too small and stands off the floor'] } : { id, styleMatch: 8, legibility: 8, composition: 8, onBrief: 8, physics: 8, issues: [] })) });
    }
    // DIRECT-REVIEW (SW-133): the director scores the first scene it reads 4 with a note, the rest 8.
    if (req.task === 'animation.direct-review') {
      this.directReads.push(user);
      if (this.directRefused) throw new ProviderError('fake-ai', 'animation.direct-review: the request was refused', false);
      const keys = [...user.matchAll(/^## (SH\d+) \(/gm)].map((m) => m[1]!);
      return answer({ scenes: keys.map((shotKey, i) => (i === 0 ? { shotKey, score: 4, issues: [DIRECTOR_NOTE] } : { shotKey, score: 8, issues: [] })) });
    }
    this.choreographies.push(user);
    if (this.restageBlank && user.includes('RE-STAGING')) return answer({ scenes: [], newCast: { characters: [], poses: [], props: [], sets: [] } } satisfies ChoreographyOutput);
    const shots = [...user.matchAll(/^SHOT (SH\d+)[^\n]*\n([\s\S]*?)(?=^SHOT |(?![\s\S]))/gm)].map((m) => ({ key: m[1]!, words: [...m[2]!.matchAll(/\bw\d+\b/g)].map((w) => w[0]) }));
    const first = shots[0]!;
    const w = (i: number) => first.words[Math.min(first.words.length - 1, i)]!;
    // The scene the look judge sent back is staged again with a pose whose words dictate one of their own.
    const card = this.wordy && this.lookCalls > 0 && user.includes('RE-STAGING');
    const SHOW_CARD = { character: 'bulb-trader', pose: 'show-card', description: 'holding up a card reading YES' };
    const out: ChoreographyOutput = {
      scenes: [
        {
          shotKey: first.key,
          // The roof under the key the brief lists it by.
          set: this.roof ? /^- set (\S+) — Depot roof:/m.exec(user)![1]! : this.restageListed && user.includes('RE-STAGING') ? /^- set (\S+) — /m.exec(user)![1]! : 'quay-at-dusk',
          colour: '#f2d9a6',
          actors: [
            {
              id: 'trader',
              character: 'bulb-trader',
              subjectKey: null,
              x: 0.35,
              height: 0.6,
              flip: false,
              enter: { at: w(0), from: 'left' },
              exit: null,
              poses: [
                ...(this.wordy ? [{ at: w(1), pose: 'think' }] : []),
                { at: w(3), pose: 'point' },
                ...(card ? [{ at: w(5), pose: 'show-card' }] : []),
              ],
              talk: [{ from: w(1), to: w(5) }],
              hops: [w(6)],
              sizeGag: false,
            },
          ],
          props: [
            { id: 'bulb', prop: 'tulip-bulb', height: 0.12, keys: [{ at: w(2), x: 0.6, y: -0.2, rotation: 0 }, { at: w(4), x: 0.62, y: 0.62, rotation: 90 }], arc: 60, landing: 'bounce', placement: 'moves' },
            ...(this.roof && !this.roofBare ? [{ id: 'heli', prop: 'getaway-helicopter', height: 0.8, keys: [{ at: w(0), x: 0.78, y: 0.5, rotation: 0 }], arc: 0, landing: 'none' as const, placement: 'rests' as const }] : []),
          ],
          pops: [{ at: w(4), until: null, text: '!', x: 0.7, y: 0.3, size: 120, colour: null, rotation: -8 }],
          shapes: [],
          camera: [{ at: w(7), zoom: 1.2, x: 0, y: 0, ease: 'snap' }],
        },
      ],
      newCast: {
        characters: [],
        poses: [
          { character: 'bulb-trader', pose: 'point', description: null },
          ...(card ? [SHOW_CARD] : []),
        ],
        props: [],
        sets: [],
      },
    };
    // Pops off (Say What?'s guide v6, SW-031): its answer schema has no pops field, so the scenes leave them out.
    if ((req.system ?? '').includes('NO WORDS ON THE PICTURE: the answer has no pops')) return answer({ ...out, scenes: out.scenes.map(({ pops: _pops, ...scene }) => scene) });
    return answer(out);
  }
}

/** Two beats: up to the first block's end, then to the end of the scope (so two shots, one per beat). */
function twoBeats(prompt: string) {
  const all = fakeBeats(prompt);
  const ids = cutPointsIn(prompt);
  const firstEnd = ids.find((id) => id.endsWith(':end') && id !== ids[ids.length - 1]) ?? ids[Math.floor(ids.length / 2)]!;
  const [a] = all.beats;
  return { beats: [{ ...a!, from: ids[0]!, to: firstEnd }, { ...a!, from: firstEnd, to: SCOPE_END, title: 'The rest (test)' }], subjects: [] };
}

/** A generated tone (no download): the library's one track, tagged with an allowed tone. */
function wav(seconds: number): Uint8Array {
  const rate = 22_050;
  const s = new Int16Array(Math.round(seconds * rate));
  for (let i = 0; i < s.length; i++) s[i] = Math.round((Math.sin((2 * Math.PI * 196 * i) / rate) + 0.5 * Math.sin((2 * Math.PI * 294 * i) / rate)) * 8_000);
  return encodeWav(s, rate);
}

/** The MOCK image provider with a price: as far as a render can tell, a real provider (its pictures are not MOCK placeholders). */
function pricedImages(usd: number): { image: ImageProvider; prompts: string[]; painted: string[]; fail: ImageFaults } {
  const inner = createProviders(ALL_MOCK).image;
  const prompts: string[] = [];
  // The prompts a picture was made, and paid, for.
  const painted: string[] = [];
  // Prompts the provider refuses (a failure a retry would not mend); `creditFor`: the pictures the account has credit
  // for, after which every request is refused as Runware refuses it then (`brokeAt`: the prompts asked for by then).
  const fail: ImageFaults = { on: null };
  const image: ImageProvider = {
    info: { kind: 'IMAGE', name: 'fake-images', mock: false, rates: [{ provider: 'fake-images', model: 'fake', unit: 'IMAGES', usdPerUnit: usd }] },
    defaults: { model: 'fake' },
    estimateCostUsd: () => ({ usd, source: 'the test price' }),
    check: () => inner.check(),
    generate: async (req) => {
      prompts.push(req.prompt);
      const down = fail.with?.(req.prompt);
      if (down) throw down;
      if (fail.on?.test(req.prompt)) throw new ProviderError('fake-images', 'the picture service refused the request', false);
      if (fail.creditFor !== undefined && fail.creditFor !== null) {
        if (fail.creditFor <= 0) {
          fail.brokeAt ??= prompts.length;
          // As the Runware provider maps render 8's answer (KI-893): status 402 whatever the HTTP status was.
          throw new ProviderError('fake-images', 'Runware account has insufficient credits — add credit at my.runware.ai/wallet (concurrentRequestLimitExceeded: Insufficient available balance.)', false, { status: 402 });
        }
        fail.creditFor--;
      }
      const r = await inner.generate(req);
      painted.push(req.prompt);
      // A place as the story left it (KI-836) is the same place in its new picture: its reference, painted again.
      const [place] = req.prompt.includes(SAME_PLACE_AGAIN) ? (req.referenceImages ?? []) : [];
      const same = place && (await sharp(place).resize(req.width, req.height, { fit: 'fill' }).png().toBuffer());
      return { ...r, ...(same ? { bytes: new Uint8Array(same) } : {}), costUsd: usd, meta: { provider: 'fake-images', model: 'fake', mock: false, usage: [{ unit: 'IMAGES', quantity: 1 }], actualCostUsd: usd } };
    },
  };
  return { image, prompts, painted, fail };
}

interface ImageFaults {
  on: RegExp | null;
  creditFor?: number | null;
  brokeAt?: number;
  /** KI-969: what the service fails a request with (null: it answers). */
  with?: ((prompt: string) => ProviderError | null) | null;
}

/** A clock on which a wait takes no time; `slept`: the waits asked of it (KI-969). */
function noWaiting(): { clock: ServiceClock; slept: number[] } {
  let at = 0;
  const slept: number[] = [];
  const sleep = async (ms: number) => {
    slept.push(ms);
    at += ms;
  };
  return { clock: { now: () => at, sleep }, slept };
}

/** `video`: 'real' for a test that looks at the video itself (plainChunk says why the others do not draw it). */
function setup(image?: ImageProvider, video: 'plain' | 'real' = 'plain') {
  const ai = new FakeRenderAI();
  ai.beats = twoBeats;
  const providers: ProviderSet = { ...createProviders(ALL_MOCK), ai, ...(image ? { image } : {}) };
  const catalog = acmeCatalog();
  const projects = new ProjectService({ db, gateHooks: { VOICE: voiceGate(), STORYBOARD: storyboardGate({ catalog }) } });
  const voice = new VoiceService({ db, projects, providers, config: { confirmCharacters: 3000, maxCharacters: 40_000 } });
  /** A runner of these providers; the render stage with `extra` settings (its chunks, a wrapped renderer). */
  const makeRunner = (
    extra: Partial<Parameters<typeof createAnimationRenderStage>[0]> = {},
    runs: Partial<JobRunnerOptions> = {},
  ) => {
    const render: StageHandler = createAnimationRenderStage({ width: 640, height: 360, concurrency: 2, lookRestage: true, narrationAudio: (id) => voice.assemblyAudio(id), ...(video === 'plain' ? { renderChunk: plainChunk } : {}), ...(browserExecutable ? { browserExecutable } : {}), ...extra });
    return new JobRunner({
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
        ANIMATION_RENDER: render,
      },
      retryBaseDelayMs: 0,
      pollIntervalMs: 200,
      ...runs,
    });
  };
  const runner = makeRunner();
  const storyboards = new StoryboardService({ db, projects, catalog, realStage: true, planningCeilingUsd: 5, toJobView: (j) => j });
  const animation = new AnimationService({ db, projects, providers, ceilingUsd: 3, realStage: true });
  return { ai, providers, projects, runner, makeRunner, voice, storyboards, animation };
}
type Setup = ReturnType<typeof setup>;

const SIX = ['The Semper Augustus price', 'The ruin that never happened', 'Proefman in court', 'The tavern colleges', 'Striped tulips', 'The courts step back'];

/** An approved two-shot storyboard of a 20-second opening audition (MOCK voice), the project in History & Economics (or, asked for, in Say What?). */
async function approvedStoryboard(s: Setup, channel: 'history-economics' | 'say-what' = 'history-economics'): Promise<{ projectId: string; storyboardId: string; version: number }> {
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
  // The test's stand-in for a person's approval of the preview (its own rules are the storyboard engine's tests).
  await db.storyboard.update({ where: { id: board.id }, data: { status: 'APPROVED', decidedBy: 'editor', decidedAt: new Date() } });
  const { channelId } = await seedAnimationLibrary(db, s.providers.storage);
  if (channel === 'say-what') {
    // The same storyboard on Say What?: its places are each story's own (its anchors are style only).
    const seeded = await seedSayWhat(db, s.providers.storage, { voice: { model: 'test-voice-model', outputFormat: 'mp3_44100_128' } });
    if (seeded.skipped) throw new Error(`The say-what seed was skipped: ${seeded.reason}`);
    await setProjectChannel(db, p.id, seeded.channelId);
  } else await setProjectChannel(db, p.id, channelId);
  return { projectId: p.id, storyboardId: board.id, version: board.version };
}

const jobOf = (projectId: string, type: JobType) => db.job.findFirstOrThrow({ where: { projectId, type }, orderBy: { createdAt: 'desc' } });

describe('the animated render (scripted AI, MOCK images, storage and voice, real database, real Remotion and ffmpeg)', () => {
  it('renders an approved two-shot storyboard into an MP4 that passes the probe check, with a complete report, the project left where it was', { timeout: 600_000 }, async () => {
    const s = setup(undefined, 'real');
    const { projectId, storyboardId, version } = await approvedStoryboard(s);
    expect(await db.shot.count({ where: { storyboardId } })).toBe(2);
    await importTrack({ db, storage: s.providers.storage }, { bytes: wav(30) }, { source: 'OTHER', title: 'Test bed', artist: null, licence: 'Test licence.', attribution: 'Music: Test bed (test)', originUrl: null, tags: { tones: ['serious', 'dramatic'], energy: 2, instrumentation: ['sine'] } }, 'test');
    const before = await db.project.findUniqueOrThrow({ where: { id: projectId } });

    // The estimate, then refusals: above the server ceiling, an unconfirmed request, an unapproved version.
    const estimate = await s.animation.estimate(projectId, storyboardId, version);
    // One choreography call, the art director, a QA call per expected picture, the review, two look rounds, one re-staging.
    expect(estimate).toMatchObject({ blocked: null, shots: 2, stageShots: 2, sections: 1, imagesUsd: 0, ceilingUsd: 3, eligibleTracks: 1 });
    expect(estimate.aiCalls).toBe(1 + 1 + estimate.newImages + 1 + 2 + 1);
    expect(estimate.newImages).toBeGreaterThan(0);
    await expect(s.animation.render(projectId, { storyboardId, version, confirm: true, maxCostUsd: 4 }, 'editor')).rejects.toThrow(/more than the most one render may cost/);
    await expect(s.animation.render(projectId, { storyboardId, version, confirm: false as true, maxCostUsd: 2 }, 'editor')).rejects.toThrow();
    await expect(s.animation.render(projectId, { storyboardId, version: version + 1, confirm: true, maxCostUsd: 2 }, 'editor')).rejects.toThrow(/not v/);

    const { render, job } = await s.animation.render(projectId, { storyboardId, version, confirm: true, maxCostUsd: 2 }, 'editor');
    expect(render).toMatchObject({ status: 'QUEUED', storyboardId, storyboardVersion: version, maxCostUsd: 2 });
    // One render at a time.
    await expect(s.animation.render(projectId, { storyboardId, version, confirm: true, maxCostUsd: 2 }, 'editor')).rejects.toThrow(/already queued/);
    await s.runner.drain();

    const done = await db.job.findUniqueOrThrow({ where: { id: job.id } });
    expect(done.error).toBeNull();
    expect(done.status).toBe('SUCCEEDED');
    const view = await s.animation.get(render.id);
    expect(view).toMatchObject({ status: 'SUCCEEDED', videoUrl: `/api/media/${view.assetId}` });
    const report = AnimationRenderReport.parse(view.report);
    expect(report).toMatchObject({ width: 640, height: 360 });
    expect(report.scenes.list.map((x) => [x.id === 'title' ? 'title' : 'shot', x.template, x.source])).toEqual([
      ['title', 'motion', 'title'],
      ['shot', 'stage', 'choreography'],
      ['shot', 'stage', 'fallback'],
    ]);
    expect(report.fallbacks).toHaveLength(1);
    expect(report.newCast.map((c) => `${c.kind}:${c.key}`)).toEqual(expect.arrayContaining(['set:quay-at-dusk', 'character:bulb-trader', 'pose:bulb-trader/point', 'prop:tulip-bulb']));
    expect(report.missingCast).toEqual([]);
    expect(report.music.narrationOnly).toBe(false);
    expect(report.music.cues.length).toBeGreaterThan(0);
    expect(report.music.attributions).toEqual(['Music: Test bed (test)']);
    expect(report.levels).toMatchObject({ speechSource: 'words' });
    expect(report.stillCheck.ok).toBe(true);
    expect(report.probe).toMatchObject({ width: 640, height: 360, sar: '1:1', hasAudio: true, check: { ok: true, problems: [] } });
    expect(report.checks.find((c) => c.name === 'probe')).toMatchObject({ ok: true });
    expect(report.render?.frames).toBe(Math.round((report.durationMs / 1000) * 30));
    expect(report.costs).toMatchObject({ ceilingUsd: 2, imagesUsd: 0 });
    expect(Object.keys(report.stepsMs)).toEqual(expect.arrayContaining(['direct', 'choreograph', 'cast', 'review', 'render', 'look', 'restage', 'mix', 'total']));
    // FIX-AT-SOURCE (SW-049): the video is rendered once, after the look and its fixes.
    expect(Object.keys(report.stepsMs)).not.toContain('render.2');

    // The MP4 is a stored VIDEO_CLIP media asset; the spec is kept with the render.
    const asset = await db.mediaAsset.findUniqueOrThrow({ where: { id: view.assetId! } });
    expect(asset).toMatchObject({ projectId, kind: 'VIDEO_CLIP', mimeType: 'video/mp4', width: 640, height: 360 });
    const bytes = await s.providers.storage.get(asset.storageKey);
    expect(bytes.byteLength).toBeGreaterThan(10_000);
    const row = await db.animationRender.findUniqueOrThrow({ where: { id: render.id } });
    expect((row.spec as { scenes: unknown[] }).scenes).toHaveLength(3);
    // Revision 2: the art director's plan, the anchors, the asset QA, the contact-sheet review and the look judge.
    expect(report.castPlan).toMatchObject({ source: 'ai', period: 'Haarlem, 1637', characters: [{ key: 'bulb-trader', costume: expect.stringContaining('brown coat') }] });
    expect(report.checks.find((c) => c.name === 'style-anchors')).toMatchObject({ ok: true });
    expect(report.castQa!.length).toBeGreaterThanOrEqual(report.newCast.length);
    expect(report.castQa!.every((q) => q.status === 'APPROVED')).toBe(true);
    expect(report.castReview).toMatchObject({ ran: true, flagged: [{ kind: 'prop', key: 'tulip-bulb', regenerated: true, fixed: true }] });
    expect(report.look).toMatchObject({ ran: true, rounds: 2, ok: true });
    const firstShot = report.scenes.list[1]!.id;
    expect(report.look!.scenes.find((x) => x.id === firstShot)).toMatchObject({ restaged: true, ok: true });
    expect(report.look!.scenes).toHaveLength(2);
    expect(report.checks.find((c) => c.name === 'look')).toMatchObject({ ok: true });
    expect(report.checks.find((c) => c.name === 'cast-qa')).toMatchObject({ ok: true });
    // The choreographer stages with the plan's cast; the re-staging call carries the look review's fixes.
    expect(s.ai.choreographies).toHaveLength(2);
    expect(s.ai.choreographies[0]).toMatch(/CAST FOR THIS VIDEO/);
    expect(s.ai.choreographies[1]).toMatch(/RE-STAGING[\s\S]*the trader is too small/);
    expect(s.ai.animationCalls).toMatchObject({ 'animation.art-direction': 1, 'animation.choreograph': 2, 'animation.cast-review': 1, 'animation.look-judge': 2 });
    // COST-1: the choreographer's system prompt is the same on the first staging and the re-staging, and both ask the
    // provider to cache it (the re-staging reads it from the cache); the instructions themselves are not changed.
    const staging = s.ai.animationSystems['animation.choreograph']!;
    expect(staging.map((c) => c.cached)).toEqual([true, true]);
    expect(staging[0]!.system.length).toBeGreaterThan(0);
    expect(staging[1]!.system).toBe(staging[0]!.system);
    // Every call through the ledger: one QA per picture (the review's redraw included).
    const calls = await db.providerCall.findMany({ where: { jobId: job.id } });
    const images = calls.filter((c) => c.operation === 'image.generate').length;
    expect(images).toBe(report.newCast.length + 1);
    expect(s.ai.animationCalls['animation.cast-qa']).toBe(images);
    // One surfaces call per set the render may show (and the set anchor), read once and kept on the set.
    const surfaces = s.ai.animationCalls['animation.set-surfaces'] ?? 0;
    expect(surfaces).toBeGreaterThanOrEqual(1);
    expect(calls.filter((c) => c.operation === 'generateObject')).toHaveLength(1 + 2 + images + 1 + 2 + surfaces);
    // The contact sheet is stored with the project.
    expect(await db.mediaAsset.findUnique({ where: { id: report.castReview!.sheetAssetId! } })).toMatchObject({ projectId, kind: 'IMAGE' });
    // A side job: the project did not move.
    const after = await db.project.findUniqueOrThrow({ where: { id: projectId } });
    expect([after.status, after.phaseSeq]).toEqual([before.status, before.phaseSeq]);
    expect((await jobOf(projectId, 'ANIMATION_RENDER')).id).toBe(job.id);
    const summary = await db.projectEvent.findFirst({ where: { jobId: job.id, message: { startsWith: 'animation render summary' } } });
    expect(summary).not.toBeNull();
    // The cast step says how far it is through its pictures (KI-684): its first and its last, at the least.
    const drawing = (await db.projectEvent.findMany({ where: { jobId: job.id, message: { startsWith: 'Drawing the cast: picture ' } }, orderBy: { createdAt: 'asc' } })).map((e) => e.message);
    expect(drawing[0]).toMatch(/^Drawing the cast: picture 1 of (\d+) \(/);
    const of = Number(/ of (\d+) /.exec(drawing[0]!)![1]);
    expect(drawing.some((m) => new RegExp(`^Drawing the cast: picture ${of} of ${of} \\(.*\\); \\d+ drawn new so far`).test(m))).toBe(true);
  });
  it("KI-870: a shot the re-staging gives no staging keeps the one it had, never the simple staging (nor the pictures that one would buy)", { timeout: 600_000 }, async () => {
    const s = setup();
    s.ai.restageBlank = true;
    const { projectId, storyboardId, version } = await approvedStoryboard(s);
    await importTrack({ db, storage: s.providers.storage }, { bytes: wav(30) }, { source: 'OTHER', title: 'Test bed', artist: null, licence: 'Test licence.', attribution: 'Music: Test bed (test)', originUrl: null, tags: { tones: ['serious', 'dramatic'], energy: 2, instrumentation: ['sine'] } }, 'test');
    const { render, job } = await s.animation.render(projectId, { storyboardId, version, confirm: true, maxCostUsd: 2 }, 'editor');
    await s.runner.drain();
    const done = await db.job.findUniqueOrThrow({ where: { id: job.id } });
    expect(done.error).toBeNull();
    expect(done.status).toBe('SUCCEEDED');
    const report = AnimationRenderReport.parse((await s.animation.get(render.id)).report);
    // The look judge put the first shot under the bar; its re-staging was asked for and came back with nothing for it.
    expect(s.ai.choreographies).toHaveLength(2);
    expect(s.ai.choreographies[1]).toMatch(/RE-STAGING[\s\S]*the trader is too small/);
    // It keeps the choreographer's first staging (story 1's fifth render swapped 67 such scenes for the simple staging).
    expect(report.scenes.list.map((x) => [x.id === 'title' ? 'title' : 'shot', x.template, x.source])).toEqual([
      ['title', 'motion', 'title'],
      ['shot', 'stage', 'choreography'],
      ['shot', 'stage', 'fallback'],
    ]);
    expect(report.fallbacks).toHaveLength(1);
    expect(report.missingCast).toEqual([]);
    // Nothing re-staged, nothing judged again; the review says the scene kept the staging it had.
    const firstShot = report.scenes.list[1]!.id;
    expect(report.look).toMatchObject({ ran: true, rounds: 1, ok: false });
    expect(report.look!.scenes.find((x) => x.id === firstShot)?.restaged).not.toBe(true);
    expect(report.look!.notes).toEqual(expect.arrayContaining([expect.stringMatching(/^1 scene\(s\) under \d+ kept the staging they had: the re-staging could not be made/)]));
    expect(s.ai.animationCalls['animation.look-judge']).toBe(1);
    expect(report.probe).toMatchObject({ check: { ok: true } });
  });
  it("Say What? (DIRECT-REVIEW, SW-133): the director reads the first staging before anything is drawn, and the scene it scores under 7 is staged again once with its notes; through the batch service where there is one; a read it cannot have leaves the first staging", { timeout: 900_000 }, async () => {
    const priced = pricedImages(0.001);
    const s = setup(priced.image);
    s.ai.reviewFlags = false;
    // The look judge passes every scene at its first look (the look's re-staging is the first tests').
    s.ai.lookCalls = 1;
    const { projectId, storyboardId, version } = await approvedStoryboard(s, 'say-what');
    const runner = s.makeRunner({ directReview: true });
    const render = async () => {
      const { render, job } = await s.animation.render(projectId, { storyboardId, version, confirm: true, maxCostUsd: 2 }, 'editor');
      await runner.drain();
      const done = await db.job.findUniqueOrThrow({ where: { id: job.id } });
      expect(done.error).toBeNull();
      expect(done.status).toBe('SUCCEEDED');
      const report = AnimationRenderReport.parse((await s.animation.get(render.id)).report);
      expect(report.missingCast).toEqual([]);
      expect(report.scenes.list.map((x) => [x.id === 'title' ? 'title' : 'shot', x.template, x.source])).toEqual([
        ['title', 'motion', 'title'],
        ['shot', 'stage', 'choreography'],
        ['shot', 'stage', 'fallback'],
      ]);
      const calls = await db.providerCall.findMany({ where: { jobId: job.id }, orderBy: { startedAt: 'asc' } });
      const of = (task: string) => calls.filter((c) => (c.request as { task?: string }).task === task);
      const notes = (await db.projectEvent.findMany({ where: { jobId: job.id, type: 'JOB_PROGRESS' }, orderBy: { createdAt: 'asc' } })).map((e) => e.message);
      return { report, reads: of('animation.direct-review'), staging: of('animation.choreograph'), notes };
    };

    // 1. The director reads the one staged scene, by the plan's names and the words said; it scores it 4 with a note,
    // and the choreographer stages it again with that note. The render is made with the new staging.
    const r1 = await render();
    expect(s.ai.animationCalls['animation.direct-review']).toBe(1);
    const read = s.ai.directReads[0]!;
    const key = /^## (SH\d+) \(\d+\.\d s\)/m.exec(read)![1]!;
    expect(read).toMatch(/^Words: "\S/m);
    expect(read).toMatch(/^- A bulb trader \(trader\) at x 0\.35, 0\.60 of the picture tall, facing right; enters from the left on '/m);
    expect(s.ai.animationSystems['animation.direct-review']![0]!.cached).toBe(true);
    expect(s.ai.choreographies).toHaveLength(2);
    expect(s.ai.choreographies[1]).toContain(`RE-STAGING: these shots were rendered and judged below the bar. Stage them again and FIX:\n- ${key}: ${DIRECTOR_NOTE}`);
    expect(r1.report.director).toEqual({ bar: 7, scores: [{ shotKey: key, score: 4, issues: [DIRECTOR_NOTE] }], sentBack: [key], restaged: [key], notes: [] });
    expect(r1.reads.map((c) => [c.operation, c.status, (c.request as { promptVersion?: string }).promptVersion, (c.request as { shots?: string[] }).shots])).toEqual([['generateObject', 'SUCCEEDED', 'direct-review-2', [key]]]);
    expect(r1.staging.map((c) => [(c.request as { section: string }).section === 'redirect', (c.request as { restage: boolean }).restage])).toEqual([
      [false, false],
      [true, true],
    ]);
    expect(r1.notes).toContain("Director's review: 1 of 1 scene(s) read, 1 under 7 of 10; 1 sent back to the choreographer with its notes");
    expect(r1.notes).toContain("Director's fixes: 1 of 1 scene(s) staged again with the director's notes");

    // 2. With a batch service the read and the re-staging go through it at its price, as the first staging does.
    const sim = withSimulatedBatch(s.ai, {});
    const r2 = await render();
    expect(sim.batch.submitted).toBe(3); // the first staging, the director's read, the re-staging
    expect(r2.reads.map((c) => [c.operation, c.status])).toEqual([[BATCH_OPERATION, 'SUCCEEDED']]);
    expect(r2.reads[0]!.costNote).toMatch(/at the batch price, 0\.5 × the list price/);
    expect(r2.staging.map((c) => [c.operation, (c.request as { restage: boolean }).restage])).toEqual([
      [BATCH_OPERATION, false],
      [BATCH_OPERATION, true],
    ]);
    expect(r2.report.director).toMatchObject({ sentBack: [key], restaged: [key] });

    // 3. A read the AI refuses (in the batch, then asked directly) is said, and the render goes on with the first
    // staging: nothing is sent back.
    s.ai.directRefused = true;
    const before = s.ai.choreographies.length;
    const r3 = await render();
    expect(s.ai.choreographies).toHaveLength(before + 1);
    expect(r3.reads.map((c) => [c.operation, c.status])).toEqual([
      [BATCH_OPERATION, 'FAILED'],
      ['generateObject', 'FAILED'],
    ]);
    expect(r3.report.director).toEqual({ bar: 7, scores: [], sentBack: [], restaged: [], notes: [`${key}: not read by the director ([fake-ai] animation.direct-review: the request was refused)`] });
    expect(r3.notes).toContain("Director's review: 0 of 1 scene(s) read, 0 under 7 of 10");
  });

  it(
    'Say What? (KI-978): only the writing goes out of the cast\'s words; a pose staged but not asked for is drawn',
    { timeout: 600_000 },
    async () => {
      const priced = pricedImages(0.001);
      const s = setup(priced.image);
      s.ai.reviewFlags = false;
      s.ai.wordy = true;
      // The second shot shows the storyboard's lookout. The look judge sends the first scene back at its first look.
      s.ai.beats = (prompt) => ({ ...twoBeats(prompt), subjects: [LOOKOUT] });
      const plain = s.ai.shots;
      s.ai.shots = (prompt) => {
        const out = plain(prompt);
        const seen = { subjectKey: 'CS01', action: 'keeps watch', interactions: [], speaks: null };
        out.shots.at(-1)!.subjects.push({ ...seen, role: 'PRIMARY', likeness: 'PERIOD_GENERIC' });
        return out;
      };
      const { projectId, storyboardId, version } = await approvedStoryboard(s, 'say-what');
      const { render, job } = await s.animation.render(
        projectId,
        { storyboardId, version, confirm: true, maxCostUsd: 2 },
        'editor',
      );
      await s.runner.drain();
      const done = await db.job.findUniqueOrThrow({ where: { id: job.id } });
      expect(done.error).toBeNull();
      const report = AnimationRenderReport.parse((await s.animation.get(render.id)).report);
      expect(report.missingCast).toEqual([]);

      // The bulb, the quay and the trader are all drawn, from words that say nothing of writing; "think" is drawn too.
      const drawn = report.newCast.map((c) => `${c.kind}:${c.key}`);
      expect(drawn).toEqual(
        expect.arrayContaining([
          'prop:tulip-bulb',
          'set:quay-at-dusk',
          'character:bulb-trader',
          'pose:bulb-trader/point',
          'pose:bulb-trader/think',
          'pose:bulb-trader/show-card',
        ]),
      );
      const plan = report.castPlan!;
      expect(plan.props.find((p) => p.key === 'tulip-bulb')!.description).toBe(
        'a single brown tulip bulb with a pale tip',
      );
      expect(plan.sets.find((x) => x.key === 'quay-at-dusk')!.description).toBe(
        'an empty canal quay with brick houses',
      );
      expect(plan.characters.find((c) => c.key === 'bulb-trader')!.costume).toBe(
        'a brown coat, a white falling collar, brown breeches and a tall black hat',
      );
      expect(priced.prompts.some((p) => p.includes('TULIPS') || p.includes('reading YES'))).toBe(false);
      expect(priced.prompts.some((p) => p.includes('holding up a card'))).toBe(true);
      // The report counts what was mended, the pose of the scene staged again too; while it runs the render says the
      // plan's part of it. A stranger of the plan has the key of the lookout's name: the lookout is a person of their own
      // all the same (KI-981), so nobody is left that nobody plays (own-shots.test.ts holds who is said to be).
      const mended = (n: number) => `writing taken out of the words of ${n} drawing(s)`;
      expect(plan.notes).toEqual(
        expect.arrayContaining([
          mended(4),
          'poses: 1 staged but not asked for were added, 0 refused, 0 dropped for want of a drawing',
        ]),
      );
      const said = (await db.projectEvent.findMany({ where: { jobId: job.id, type: 'JOB_PROGRESS' } })).map(
        (e) => e.message,
      );
      const lookout = await db.continuitySubject.findFirstOrThrow({ where: { storyboardId } });
      const drawnAs = plan.characters.find((c) => c.subjectKey === lookout.subjectKey);
      expect(drawnAs).toMatchObject({ key: 'the-lookout-2' });
      expect(drawn).toContain('character:the-lookout-2');
      expect(said).toContain(`Art direction: ${mended(3)}`);
    },
  );

  it('History & Economics: a set that fails its QA does not fail the render or get painted again; its scene stands in a nearby set, as it always did', { timeout: 300_000 }, async () => {
    const priced = pricedImages(0.001);
    const s = setup(priced.image);
    s.ai.rejectQuay = true;
    // The look judge passes every scene at its first look (the re-staging round is the first test's).
    s.ai.lookCalls = 1;
    const { projectId, storyboardId, version } = await approvedStoryboard(s);
    const { render, job } = await s.animation.render(projectId, { storyboardId, version, confirm: true, maxCostUsd: 2 }, 'editor');
    await s.runner.drain();

    const done = await db.job.findUniqueOrThrow({ where: { id: job.id } });
    expect(done.error).toBeNull();
    expect(done.status).toBe('SUCCEEDED');
    const view = await s.animation.get(render.id);
    const report = AnimationRenderReport.parse(view.report);
    // The quay got its one bounded round (three pictures) and is reported missing; the video was made all the same.
    expect(priced.prompts.filter((p) => p.includes('canal quay'))).toHaveLength(3);
    expect(report.missingCast).toEqual([{ kind: 'set', key: 'quay-at-dusk', reason: 'failed the asset QA after its regenerations' }]);
    expect(report.checks.find((c) => c.name === 'sets')).toMatchObject({ ok: true });
    expect(report.scenes.list.filter((x) => x.template === 'stage').flatMap((x) => x.notes).some((n) => /^borrowed set .* \(its own could not be had\)$/.test(n))).toBe(true);
    expect(await db.mediaAsset.count({ where: { projectId, kind: 'VIDEO_CLIP' } })).toBe(1);
    expect(await db.castSet.findFirstOrThrow({ where: { key: 'quay-at-dusk' } })).toMatchObject({ status: 'REJECTED' });

    // That a later render does not paint the quay again is the cast library's test (library.int.test.ts).
  });

  it('KI-893: an image service with no credit left stops the render, asked for nothing more, saying to add credit and retry it; Retry then carries on, the pictures already drawn kept', { timeout: 600_000 }, async () => {
    const priced = pricedImages(0.001);
    const s = setup(priced.image);
    s.ai.lookCalls = 1;
    const { projectId, storyboardId, version } = await approvedStoryboard(s);
    priced.fail.creditFor = 1;
    const { render, job } = await s.animation.render(projectId, { storyboardId, version, confirm: true, maxCostUsd: 2 }, 'editor');
    await s.runner.drain();

    const stopped = await db.job.findUniqueOrThrow({ where: { id: job.id } });
    expect(stopped.status).toBe('FAILED');
    const said = /The image provider has no credit left, so this render stopped\. Everything it has made so far is kept\. Add credit to the image provider's account, then retry it: it goes on from where it stopped\. The provider said: /;
    expect(stopped.error).toMatch(said);
    // The render's own row says the same: written by the render's code, while the job was still that try's.
    const row = await db.animationRender.findUniqueOrThrow({ where: { id: render.id } });
    expect(row).toMatchObject({ status: 'FAILED', jobId: job.id, finishedAt: expect.any(Date) });
    expect(row.error).toMatch(new RegExp(`^${said.source}`));
    // A try that no longer holds the job (the job has failed for good since) leaves the row as it is.
    const late = rowAfterTry(new Error('late'), { interrupted: true, attempts: stopped.attempts, maxAttempts: stopped.maxAttempts });
    expect(await writeRowAfterTry(db, { id: job.id, attempts: stopped.attempts, lockedBy: 'a-worker-that-lost-the-job' }, render.id, late)).toBe(false);
    expect(await db.animationRender.findUniqueOrThrow({ where: { id: render.id } })).toMatchObject({ status: 'FAILED', error: row.error });
    // Nothing asked for after the service said it had no credit (render 8 went on asking, and without 19 pictures).
    expect(priced.fail.brokeAt).toBeDefined();
    expect(priced.prompts).toHaveLength(priced.fail.brokeAt!);
    const first = priced.prompts[0]!;
    expect(await db.mediaAsset.count({ where: { projectId, kind: 'VIDEO_CLIP' } })).toBe(0);

    // Credit added: Retry carries on and makes the video; the picture drawn before the stop is not drawn again.
    priced.fail.creditFor = null;
    const asked = priced.prompts.length;
    await s.projects.retryJob(job.id, 'editor');
    await s.runner.drain();
    const again = await jobOf(projectId, 'ANIMATION_RENDER');
    expect(again.error).toBeNull();
    expect(again.status).toBe('SUCCEEDED');
    expect(priced.prompts.slice(asked)).not.toContain(first);
    const report = AnimationRenderReport.parse((await s.animation.get(render.id)).report);
    expect(report.missingCast).toEqual([]);
    expect(await db.mediaAsset.count({ where: { projectId, kind: 'VIDEO_CLIP' } })).toBe(1);
  });

  // Nobody is left out for a fault that passes, no picture is paid for twice, no step saves a stand-in for an answer.
  const outage = 'KI-969: a render waits for a service that is not answering, and stops at once on a refused key';
  it(outage, { timeout: 900_000 }, async () => {
    const priced = pricedImages(0.001);
    const s = setup(priced.image);
    s.ai.reviewFlags = false;
    // The look judge passes every scene at its first look.
    s.ai.lookCalls = 1;
    const { projectId, storyboardId, version } = await approvedStoryboard(s, 'say-what');
    const { clock, slept } = noWaiting();
    const runner = s.makeRunner({ directReview: true, serviceClock: clock });
    const MIN = 60_000;
    const busy = (provider: 'fake-ai' | 'fake-images') =>
      new ProviderError(provider, 'HTTP 503: overloaded (test)', true, { status: 503 });
    const mismatch = (task: string) =>
      new ProviderError('fake-ai', `${task}: output did not match its schema (test)`, true);
    /** The AI's failures by task, in turn; it answers once a task's are used up. */
    const faults = (left: Record<string, ProviderError[]>) => (task: string) => left[task]?.shift() ?? null;
    const channelId = (await db.project.findUniqueOrThrow({ where: { id: projectId } })).channelId!;
    const quay = () => db.castSet.findFirst({ where: { channelId, key: 'quay-at-dusk' } });
    const trader = () => db.castCharacter.findFirst({ where: { channelId, key: 'bulb-trader' } });
    const ofQuay = () => priced.painted.filter((p) => p.includes('canal quay'));
    /** Runs what is queued to its end: the job, what it said, how long it waited, what each AI call was asked. */
    const run = async () => {
      slept.length = 0;
      await runner.drain();
      const job = await jobOf(projectId, 'ANIMATION_RENDER');
      const progress = { jobId: job.id, type: 'JOB_PROGRESS' } as const;
      const events = await db.projectEvent.findMany({ where: progress, orderBy: { createdAt: 'asc' } });
      const calls = await db.providerCall.findMany({ where: { jobId: job.id }, orderBy: { startedAt: 'asc' } });
      const asked = (task: string) =>
        calls
          .map((c) => ({ status: c.status, ...(c.request as { task?: string; attempt?: number }) }))
          .filter((c) => c.task === task)
          .map((c) => [c.status, c.attempt ?? null]);
      return { job, said: events.map((e) => e.message), asked, waited: [...slept] };
    };
    const wanted = { storyboardId, version, confirm: true, maxCostUsd: 2 } as const;
    const { render } = await s.animation.render(projectId, wanted, 'editor');
    const row = () => db.animationRender.findUniqueOrThrow({ where: { id: render.id } });

    // 1. The AI is busy for a moment at each step of the plan: waited for, asked again, no step gets a stand-in for its
    // answer. Then the drawing service refuses the key: the render stops at its first drawing, and says so.
    s.ai.fault = faults({
      'animation.art-direction': [busy('fake-ai'), busy('fake-ai')],
      'animation.choreograph': [busy('fake-ai')],
      'animation.direct-review': [busy('fake-ai'), mismatch('animation.direct-review')],
    });
    priced.fail.with = () => new ProviderError('fake-images', 'the key is refused (test)', false, { status: 401 });
    const refused = await run();
    expect(refused.job).toMatchObject({ status: 'FAILED', attempts: 1 });
    expect(refused.job.error).toContain(
      "The drawing service refused this system's key (HTTP 401), so this render stopped. Everything it has made so " +
        'far is kept. Check the key and what its account may use, then retry it: it goes on from where it stopped.',
    );
    expect((await row()).error).toMatch(/^The drawing service refused this system's key/);
    expect(refused.waited).toEqual([30_000, MIN, 30_000, 30_000]);
    const line = 'The AI service is not answering; waiting, nothing is lost (it is asked again in 1 minute)';
    expect(refused.said).toContain(line);
    expect(refused.said).toContain('The AI service is answering again; going on');
    expect(refused.said.filter((m) => /simply staged|is derived|0 of 1 scene\(s\) read/.test(m))).toEqual([]);
    expect(refused.asked('animation.direct-review')).toEqual([['FAILED', null], ['FAILED', null], ['SUCCEEDED', 2]]);
    expect(priced.prompts).toHaveLength(1);
    expect(await quay()).toBeNull();
    const planned = { ...s.ai.animationCalls };

    // 2. Retry, the drawing checks not answering at all: each try waits its 45 minutes and ends. The quay is painted
    // once in the three tries and kept unchecked, never rejected; the plan is not asked for again.
    priced.fail.with = null;
    s.ai.fault = (task) => (task === 'animation.cast-qa' ? busy('fake-ai') : null);
    await s.projects.retryJob(refused.job.id, 'editor');
    const unchecked = await run();
    expect(unchecked.job).toMatchObject({ status: 'FAILED', attempts: 3, maxAttempts: 3 });
    expect(unchecked.job.error).toContain(
      'The AI service is not answering, so this render stopped. Everything it has made so far is kept. Retry it when ' +
        'the service works again: it goes on from where it stopped.',
    );
    expect(unchecked.waited.reduce((a, b) => a + b, 0)).toBe(3 * SERVICE_WAIT_MS);
    expect(unchecked.said.filter((m) => m.startsWith('Cast: '))).toEqual([]);
    expect(priced.painted).toHaveLength(1);
    expect(ofQuay()).toHaveLength(1);
    expect(await quay()).toMatchObject({ status: 'DRAFT' });
    expect({ ...s.ai.animationCalls, 'animation.cast-qa': 0 }).toEqual({ ...planned, 'animation.cast-qa': 0 });

    // 3. Retry, the checks back and the drawing service down: the quay is checked as it is, and the next drawing ends
    // each try. Nobody is noted as missing.
    s.ai.fault = null;
    priced.fail.with = () => busy('fake-images');
    await s.projects.retryJob(unchecked.job.id, 'editor');
    const down = await run();
    expect(down.job).toMatchObject({ status: 'FAILED', attempts: 3 });
    expect(down.job.error).toMatch(/The drawing service is not answering, so this render stopped\./);
    expect(down.waited.reduce((a, b) => a + b, 0)).toBe(3 * SERVICE_WAIT_MS);
    expect(priced.painted).toHaveLength(1);
    expect(await quay()).toMatchObject({ status: 'APPROVED' });
    expect(await trader()).toBeNull();
    expect(await db.mediaAsset.count({ where: { projectId, kind: 'VIDEO_CLIP' } })).toBe(0);

    // 4. Retry, the drawing service back after three more failures. The trader's check gives three answers that do not
    // match: made once more when the rest is drawn. The cast review and the look judge are asked again for one each.
    let failures = 3;
    priced.fail.with = () => (failures-- > 0 ? busy('fake-images') : null);
    const odd = (task: string, n: number) => Array.from({ length: n }, () => mismatch(task));
    s.ai.fault = faults({
      'animation.cast-qa': odd('animation.cast-qa', 3),
      'animation.cast-review': odd('animation.cast-review', 1),
      'animation.look-judge': odd('animation.look-judge', 1),
    });
    await s.projects.retryJob(down.job.id, 'editor');
    const made = await run();
    expect(made.job.error).toBeNull();
    expect(made.job).toMatchObject({ status: 'SUCCEEDED', attempts: 1 });
    expect(made.waited).toEqual([30_000, MIN, 2 * MIN]);
    expect(made.said).toContain('Drawing the cast: the check of 1 picture(s) gave no usable answer; made once more');
    expect(await trader()).toMatchObject({ status: 'APPROVED' });
    // Each picture painted once, over the whole story of the render: the quay's in the second try, never again.
    expect(new Set(priced.painted).size).toBe(priced.painted.length);
    expect(ofQuay()).toHaveLength(1);
    expect(made.asked('animation.cast-review')).toEqual([['FAILED', null], ['SUCCEEDED', 2]]);
    expect(made.asked('animation.look-judge')).toEqual([['FAILED', null], ['SUCCEEDED', 2]]);
    const report = AnimationRenderReport.parse((await s.animation.get(render.id)).report);
    expect(report.missingCast).toEqual([]);
    expect(report.castReview?.ran).toBe(true);
    expect(report.look?.notes.filter((n) => n.includes('not judged'))).toEqual([]);
    expect(await db.mediaAsset.count({ where: { projectId, kind: 'VIDEO_CLIP' } })).toBe(1);

    // 5. LOOK-M1: a person marked with a drawing defect is drawn again in the story's next render. The service fails
    // that drawing twice: waited for as any other, where one failure took the person out of every shot. (The scripted
    // re-check finds in the drawing every claim made of it: the defect, and the one of a reused person's sex.) Its
    // check then gives three answers that do not match: made once more after the rest, as a new drawing's is.
    const lib = await CastLibrary.forChannel({ db, providers: s.providers }, channelId);
    const before = (await trader())!;
    expect(await lib.markDefect({ kind: 'character', key: 'bulb-trader' }, ['two pupils in one eye'])).toBe(true);
    failures = 2;
    s.ai.fault = faults({ 'animation.cast-qa': odd('animation.cast-qa', 3) });
    const next = await s.animation.render(projectId, wanted, 'editor');
    const again = await run();
    expect(again.job.error).toBeNull();
    expect(again.job.status).toBe('SUCCEEDED');
    expect(again.waited).toEqual([30_000, MIN]);
    expect((await trader())!.baseAssetId).not.toBe(before.baseAssetId);
    expect(again.said).toContain('Drawing the cast: the check of 1 picture(s) gave no usable answer; made once more');
    expect((await trader())!.status).toBe('APPROVED');
    expect(AnimationRenderReport.parse((await s.animation.get(next.render.id)).report).missingCast).toEqual([]);

    // 6. The look judge sees a drawing defect in the trader, and the check of the drawing alone gets no answer: a claim
    // nobody could check is no defect. Each try that is not the last ends there, the scenes not judged again; the last
    // goes on with the drawings it has. (Marked for the claim, the trader was drawn again, with every pose.)
    const claim = 'a third arm on the left';
    s.ai.defectSeen = claim;
    // Nothing else is to be drawn: the scripted re-check no longer finds the trader drawn as the wrong sex.
    s.ai.sexHolds = false;
    const [drawings, judged] = [priced.prompts.length, s.ai.animationCalls['animation.look-judge']!];
    let rechecks = 0;
    s.ai.fault = (task, user) => {
      if (task !== 'animation.cast-recheck' || !user.includes(claim)) return null;
      rechecks += 1;
      return busy('fake-ai');
    };
    const trusted = (await trader())!;
    const third = await s.animation.render(projectId, wanted, 'editor');
    const claimed = await run();
    expect(claimed.job.error).toBeNull();
    expect(claimed.job).toMatchObject({ status: 'SUCCEEDED', attempts: 3 });
    expect(rechecks).toBeGreaterThanOrEqual(3);
    expect(claimed.waited.reduce((a, b) => a + b, 0)).toBe(3 * SERVICE_WAIT_MS);
    expect(priced.prompts).toHaveLength(drawings);
    expect(await trader()).toMatchObject({ status: 'APPROVED', baseAssetId: trusted.baseAssetId });
    expect(s.ai.animationCalls['animation.look-judge']).toBe(judged + 1);
    const notes = AnimationRenderReport.parse((await s.animation.get(third.render.id)).report).look?.notes ?? [];
    expect(notes.filter((n) => n.includes(claim))).toEqual([expect.stringContaining('could not be checked')]);
  });

  // A place drawn again and its picture after the change, painted from it, are drawn one after the other.
  const twoRooms = 'KI-969: a place drawn again is never shown beside the old room once the story has changed it';
  it(twoRooms, { timeout: 900_000 }, async () => {
    const priced = pricedImages(0.001);
    const s = setup(priced.image);
    s.ai.reviewFlags = false;
    s.ai.lookCalls = 1;
    s.ai.sexHolds = false;
    s.ai.quayDoor = true;
    narration.doorBlown = true;
    onTestFinished(() => void (narration.doorBlown = false));
    const { projectId, storyboardId, version } = await approvedStoryboard(s, 'say-what');
    const { clock, slept } = noWaiting();
    // Each wait takes a moment of real time, in which the runner sees what the try has done so far.
    const sleep: ServiceClock['sleep'] = async (ms, signal) => {
      await clock.sleep(ms, signal);
      await new Promise((resolve) => setTimeout(resolve, 50));
    };
    const quick = { heartbeatIntervalMs: 10, progressAfterMs: 0 };
    const runner = s.makeRunner({ serviceClock: { ...clock, sleep } }, quick);
    const channelId = (await db.project.findUniqueOrThrow({ where: { id: projectId } })).channelId!;
    const quays = async () => {
      const rows = await db.castSet.findMany({ where: { channelId, key: { startsWith: 'quay-at-dusk' } } });
      const [place, after] = rows.sort((a, b) => a.key.length - b.key.length);
      return { place: place!, after: after!, from: (after?.qa as { paintedFrom?: string }).paintedFrom };
    };
    const render = async () => {
      await s.animation.render(projectId, { storyboardId, version, confirm: true, maxCostUsd: 2 }, 'editor');
      await runner.drain();
      return jobOf(projectId, 'ANIMATION_RENDER');
    };
    const first = await render();
    expect(first.error).toBeNull();
    const made = await quays();
    expect(made.after).toMatchObject({ status: 'APPROVED', key: expect.stringMatching(/^quay-at-dusk-after/) });
    expect(made.from).toBe(made.place.imageAssetId);
    // As a library from before this: nothing says which picture it was painted from.
    const { paintedFrom: _none, ...qa } = made.after.qa as Record<string, unknown>;
    await db.castSet.update({ where: { id: made.after.id }, data: { qa: qa as Prisma.InputJsonValue } });

    // Its owner asks for another drawing of the quay. The service is down for the whole of the first try. In the second
    // it makes the quay and goes down: the video is not made with the new quay before the change and the old one after
    // it. The third try draws only the second.
    await askRedraw(db, channelId, { kind: 'set', id: made.place.id, note: 'fewer houses' }, 'editor');
    const again = (prompt: string) => prompt.includes(SAME_PLACE_AGAIN);
    let ended = 0;
    priced.fail.with = (prompt) => {
      if (ended === 2 || again(prompt) !== (ended === 1)) return null;
      // The last ask of a try is the one made once all its waiting is done.
      if (slept.reduce((a, b) => a + b, 0) >= (ended + 1) * SERVICE_WAIT_MS) ended += 1;
      return new ProviderError('fake-images', 'HTTP 503: overloaded (test)', true, { status: 503 });
    };
    priced.painted.length = 0;
    const redrawn = await render();
    expect(redrawn.error).toBeNull();
    // Each of the three tries is given back (KI-970), the second for the drawing it kept: it got nothing else done.
    expect(redrawn).toMatchObject({ status: 'SUCCEEDED', attempts: 3, maxAttempts: 6 });
    const now = await quays();
    expect(now.place.imageAssetId).not.toBe(made.place.imageAssetId);
    expect(now.after.imageAssetId).not.toBe(made.after.imageAssetId);
    expect(now.from).toBe(now.place.imageAssetId);
    expect(priced.painted.map(again)).toEqual([false, true]);
  });

  // An outage of the storage was taken for a file that cannot be read: a place without its light, a drawing with its
  // white left in, a sky nothing flies in, and nobody was told. Here the storage fails the first time each place in the
  // code asks it for a kind of file, or gives it one. Each failure must end its try, or be waited out where the cast is
  // drawn: one that did neither was swallowed.
  const noStorage = 'KI-970: a file storage that does not answer ends the try wherever a render reads or keeps a file';
  it(noStorage, { timeout: 900_000 }, async () => {
    const priced = pricedImages(0.001);
    const s = setup(priced.image);
    s.ai.roof = true;
    s.ai.reviewFlags = false;
    s.ai.lookCalls = 1;
    s.ai.sexHolds = false;
    const { projectId, storyboardId, version } = await approvedStoryboard(s, 'say-what');
    const inner = s.providers.storage;
    // What a render goes on without on purpose: the cast and the scenes kept for the story's next render, and the look
    // for a film it stored before (it stores the film again).
    const optional = /^put animation\/keep\/|^head projects\/.*\.mp4$/;
    const faults = new Set<string>();
    // The places that ask with nothing to cut the storage off by, which a stop of the job waits for.
    const uncut = new Set<string>();
    const once = (op: string, key: string, opts?: { signal?: AbortSignal }) => {
      const kind = key.replace(/[0-9a-f]{8}-[0-9a-f-]{27}|[0-9a-f]{16,}/g, '*').replace(/^(library\/brand)\/.*/, '$1');
      const place = new Error('here').stack!.split('\n').find((l) => /\.ts/.test(l) && !/storage\.ts|int\.test\.ts/.test(l));
      const fault = `${op} ${kind} ${place?.trim()}`;
      if (!opts?.signal) uncut.add(fault);
      if (optional.test(`${op} ${key}`) || faults.has(fault)) return;
      faults.add(fault);
      throw new ProviderError('test-store', `${op} ${key}: HTTP 503 (test)`, true, { status: 503 });
    };
    s.providers.storage = {
      info: { ...inner.info, name: 'test-store' },
      put: async (key, body, opts) => (once('put', key, opts), inner.put(key, body, opts)),
      get: async (key, opts) => (once('get', key, opts), inner.get(key, opts)),
      head: async (key, opts) => (once('head', key, opts), inner.head(key, opts)),
      getRange: (...args) => inner.getRange(...args),
      delete: (key) => inner.delete(key),
      list: (prefix) => inner.list(prefix),
      getSignedUrl: (...args) => inner.getSignedUrl(...args),
    };
    const { clock, slept } = noWaiting();
    const runner = s.makeRunner({ serviceClock: clock, keepStaging: 'on' });
    const wanted = { storyboardId, version, confirm: true, maxCostUsd: 2 } as const;
    const { render, job } = await s.animation.render(projectId, wanted, 'editor');
    await db.job.update({ where: { id: job.id }, data: { maxAttempts: 200 } });
    await runner.drain();
    const done = await jobOf(projectId, 'ANIMATION_RENDER');
    expect(done.error).toBeNull();
    expect(done.status).toBe('SUCCEEDED');
    const ended = await db.projectEvent.findMany({ where: { jobId: job.id, type: 'JOB_RETRY_SCHEDULED' } });
    expect(ended.length + slept.length).toBe(faults.size);
    // Each is known for a service that is down, which the job waits for.
    expect(ended.filter((e) => !(e.data as { serviceDown?: string }).serviceDown).map((e) => e.message)).toEqual([]);
    // The reads that made a plainer video, and that said nothing.
    for (const of of ['readSurfaces', 'readSkies', 'drawingGapsOf']) expect([...faults].some((f) => f.includes(of)), of).toBe(true);
    // A stop ends each of them; the narration, read by the voice's service, is not waited for then (orStopped).
    expect([...uncut].filter((f) => !f.includes('VoiceService'))).toEqual([]);
    // Nothing was paid for twice, and nobody is missing.
    expect(new Set(priced.painted).size).toBe(priced.painted.length);
    expect(AnimationRenderReport.parse((await s.animation.get(render.id)).report).missingCast).toEqual([]);
  });

  // One picture its service never makes ended every try of its render, and every Retry, though all the others came.
  const alone = 'KI-969: a render goes on without a picture its service never makes while it makes the others';
  it(alone, { timeout: 900_000 }, async () => {
    const priced = pricedImages(0.001);
    const s = setup(priced.image);
    s.ai.reviewFlags = false;
    // The look judge passes every scene at its first look, asked about each one on its own.
    s.ai.lookCalls = 1;
    look.oneByOne = true;
    onTestFinished(() => void (look.oneByOne = false));
    const { projectId, storyboardId, version } = await approvedStoryboard(s, 'say-what');
    const { clock, slept } = noWaiting();
    const runner = s.makeRunner({ serviceClock: clock });
    const waited = () => slept.reduce((a, b) => a + b, 0);
    const busy = (provider: 'fake-ai' | 'fake-images') =>
      new ProviderError(provider, 'HTTP 503: overloaded (test)', true, { status: 503 });
    // As the drawing service's provider words them: a reply cut off on its way, a picture made that cannot be fetched.
    const cut = new ProviderError('fake-images', 'imageInference: HTTP 200 response was not valid JSON', true, {
      status: 200,
    });
    const usage = [{ unit: 'IMAGES' as const, quantity: 1 }];
    const unusable = () =>
      new ProviderError('fake-images', 'Downloading the image failed: HTTP 404', true, {
        status: 200,
        meta: { provider: 'fake-images', model: 'fake', mock: false, usage, actualCostUsd: 0.001 },
      });
    const channelId = (await db.project.findUniqueOrThrow({ where: { id: projectId } })).channelId!;
    const trader = () => db.castCharacter.findFirst({ where: { channelId, key: 'bulb-trader' } });
    const [quay, man, bulb] = [/canal quay/, /plump middle-aged man/, /single brown tulip bulb/];
    const asksFor = (what: RegExp) => priced.prompts.filter((p) => what.test(p)).length;
    const render = async () => {
      const wanted = { storyboardId, version, confirm: true, maxCostUsd: 2 } as const;
      return (await s.animation.render(projectId, wanted, 'editor')).render.id;
    };
    const run = async () => {
      slept.length = 0;
      priced.prompts.length = 0;
      await runner.drain();
      const job = await jobOf(projectId, 'ANIMATION_RENDER');
      const calls = await db.providerCall.findMany({ where: { jobId: job.id }, orderBy: { startedAt: 'asc' } });
      const looks = calls
        .map((c) => ({ status: c.status, ...(c.request as { task?: string; scenes?: string[] }) }))
        .filter((c) => c.task === 'animation.look-judge' && c.status === 'SUCCEEDED');
      return { job, looks: looks.map((c) => c.scenes) };
    };
    const reportOf = async (id: string) => AnimationRenderReport.parse((await s.animation.get(id)).report);
    const missing = async (id: string) => (await reportOf(id)).missingCast.map((m) => `${m.kind} ${m.key}`);

    // 1. The quay's first reply is cut off: asked for again, never missing for it. The trader's request never gets an
    // answer, the bulb comes each time and cannot be used: each is asked for a few times, and the video is made.
    priced.fail.with = (prompt) => {
      if (quay.test(prompt)) return asksFor(quay) === 1 ? cut : null;
      return man.test(prompt) ? busy('fake-images') : bulb.test(prompt) ? unusable() : null;
    };
    const first = await render();
    const without = await run();
    expect(without.job.error).toBeNull();
    expect(without.job).toMatchObject({ status: 'SUCCEEDED', attempts: 1 });
    expect(asksFor(quay)).toBe(2);
    expect(asksFor(man)).toBe(2 * FEW_ASKS.unanswered);
    expect(asksFor(bulb)).toBe(2 * FEW_ASKS.unusable);
    expect(waited()).toBeLessThan(SERVICE_WAIT_MS / 2);
    expect(await missing(first)).toEqual(expect.arrayContaining(['character bulb-trader', 'prop tulip-bulb']));
    expect(await missing(first)).not.toContain('set quay-at-dusk');
    const reasons = (await reportOf(first)).missingCast.map((m) => m.reason).join('\n');
    expect(reasons).toContain('the drawing service did not make its picture, asked for it several times');

    // 2. The trader is drawn; the bulb, the last picture, now gets no answer: nothing else tells whose fault that is,
    // so each try waits. The owner's Retry goes on without it. The look judge goes down in that one with one scene judged:
    // its next try asks about the other scene, and the first is not paid for again.
    priced.fail.with = (prompt) => (bulb.test(prompt) ? busy('fake-images') : null);
    const second = await render();
    const stopped = await run();
    expect(stopped.job).toMatchObject({ status: 'FAILED', attempts: 3 });
    expect(waited()).toBe(3 * SERVICE_WAIT_MS);
    expect(await trader()).toMatchObject({ status: 'APPROVED' });
    let judged = 0;
    let more = 2;
    s.ai.fault = (task) => {
      if (task !== 'animation.look-judge' || judged++ === 0) return null;
      return waited() < SERVICE_WAIT_MS || more-- > 0 ? busy('fake-ai') : null;
    };
    await s.projects.retryJob(stopped.job.id, 'editor');
    const retried = await run();
    expect(retried.job.error).toBeNull();
    expect(retried.job).toMatchObject({ status: 'SUCCEEDED', attempts: 2 });
    expect(await missing(second)).toEqual(['prop tulip-bulb']);
    expect(retried.looks).toHaveLength(2);
    expect(new Set(retried.looks.flat()).size).toBe(2);
    expect((await reportOf(second)).look?.unjudged ?? []).toEqual([]);
    s.ai.fault = null;

    // 3. Its owner asks for another drawing of the trader, and the service does not answer for it: while the job has a
    // try left the video is not made with the old one.
    const before = (await trader())!;
    const note = 'a taller hat';
    await askRedraw(db, channelId, { kind: 'character', id: before.id, note }, 'editor');
    more = 1;
    priced.fail.with = (prompt) => {
      if (!prompt.includes(note)) return null;
      return waited() < SERVICE_WAIT_MS || more-- > 0 ? busy('fake-images') : null;
    };
    const third = await render();
    const redrawn = await run();
    expect(redrawn.job.error).toBeNull();
    expect(redrawn.job).toMatchObject({ status: 'SUCCEEDED', attempts: 2 });
    expect((await trader())!.baseAssetId).not.toBe(before.baseAssetId);
    expect(await missing(third)).toEqual([]);
  });

  it("Say What? (never blank, KI-876): a shot whose own set cannot be had, for whatever reason, never stops a render: it is staged again from the plan without it, else stands in a nearby scene's set, told why", { timeout: 600_000 }, async () => {
    const priced = pricedImages(0.001);
    const s = setup(priced.image);
    // The story keeps its cast from the first render (KEEP-1), so the trader is a reused person in every later one and
    // is asked whether the drawing shows the man the plan says (SEX-1): here it does.
    s.ai.sexHolds = false;
    const { projectId, storyboardId, version } = await approvedStoryboard(s, 'say-what');
    const [first, second] = (await db.shot.findMany({ where: { storyboardId }, orderBy: { sortOrder: 'asc' } })).map((x) => x.shotKey!) as [string, string];
    type StageScene = { id: string; template: string; params: { set: { background?: string } } };
    let clips = 0;
    const run = async () => {
      const briefs = s.ai.choreographies.length;
      const { render, job } = await s.animation.render(projectId, { storyboardId, version, confirm: true, maxCostUsd: 2 }, 'editor');
      await s.runner.drain();
      const done = await db.job.findUniqueOrThrow({ where: { id: job.id } });
      // The render goes on, at its one attempt, and its video is made.
      expect(done.error).toBeNull();
      expect([done.status, done.attempts]).toEqual(['SUCCEEDED', 1]);
      expect(await db.mediaAsset.count({ where: { projectId, kind: 'VIDEO_CLIP' } })).toBe(++clips);
      const report = AnimationRenderReport.parse((await s.animation.get(render.id)).report);
      const progress = (await db.projectEvent.findMany({ where: { jobId: job.id, type: 'JOB_PROGRESS' }, orderBy: { createdAt: 'asc' } })).map((e) => e.message);
      const row = await db.animationRender.findUniqueOrThrow({ where: { id: render.id } });
      const scenes = (row.spec as unknown as { scenes: StageScene[] }).scenes;
      const setOf = (id: string) => scenes.find((x) => x.id === id)?.params.set.background;
      // The shot was staged again once, told why, from the plan without the quay; it put the shot on the quay again, so it
      // keeps the staging it had and stands in the second shot's set. No later round is briefed on the quay.
      const own = s.ai.choreographies.slice(briefs).filter((b) => b.includes('SECTION ownset'));
      expect(own).toHaveLength(1);
      expect(own[0]).toContain(`- ${first}: its set quay-at-dusk `);
      expect(own[0]).toContain('never quay-at-dusk (Quay); ask for a new set only if no set of the list can show it, and then not as a cutaway or a block standing on a ground: a full scene to every edge');
      for (const b of s.ai.choreographies.slice(briefs + 1)) expect(b).not.toMatch(/^- set quay-at-dusk /m);
      const theirs = setOf(second);
      expect(theirs).toMatch(/^cast\/sets\/.+\.png$/);
      expect(setOf(first)).toBe(theirs);
      const why = progress.find((m) => m.startsWith(`Never blank: 1 shot(s) cannot be shown in their own place, so they are staged again in a place the render has (the render goes on): ${first}: its set quay-at-dusk `));
      expect(why).toBeDefined();
      expect(progress).toContain(`Never blank: 1 shot(s) shown in a nearby scene's place, as no place of their own could be had: ${first} in ${theirs}`);
      expect(progress.some((m) => m.includes('staged again in a place the render has: '))).toBe(false);
      const note = report.castPlan!.notes.find((n) => n.startsWith(`${first}: shown in ${theirs}, a nearby scene's place: it could not be shown in its own (its set quay-at-dusk `));
      expect(note).toMatch(/\), and a re-staging did not place it in one the render has$/);
      expect(report.scenes.list.find((x) => x.shotKey === first)!.notes).toContain(`borrowed set ${theirs} (its own could not be had)`);
      expect(report.missingCast.map((x) => `${x.kind}:${x.key}`)).toEqual(['set:quay-at-dusk']);
      return why!;
    };
    const quay = () => priced.prompts.filter((p) => p.includes('canal quay'));

    // 1. The provider refuses the quay: painted once, never again in the render (not by any re-staging round).
    priced.fail.on = /canal quay/;
    expect(await run()).toMatch(/: its set quay-at-dusk could not be had \(.*the picture service refused the request.*\)$/);
    expect(quay()).toHaveLength(1);

    // 2. The provider answers, the QA rejects every quay: three pictures, the second and third told why, then the reasons.
    priced.fail.on = null;
    s.ai.rejectQuay = true;
    expect(await run()).toMatch(/: its set quay-at-dusk failed the asset QA after 3 attempt\(s\), each told what the one before was rejected for \(has people in it; two porters stand on the quay\)$/);
    expect(quay()).toHaveLength(4);
    for (const p of quay().slice(2)) expect(p).toContain('. This time: draw the place empty: only its own architecture, furniture and things');
    expect(await db.castSet.findFirstOrThrow({ where: { key: 'quay-at-dusk' } })).toMatchObject({ status: 'REJECTED' });

    // 3. The next render gives the rejected quay one more bounded round, told the stored reasons.
    expect(await run()).toMatch(/its set quay-at-dusk failed the asset QA after 3 attempt\(s\)/);
    expect(quay()).toHaveLength(7);
    expect(quay()[4]).toContain('. Fix: draw the place empty: only its own architecture, furniture and things');

    // 4. An approved character and object that a look judge marked with a drawing defect are drawn again by the next
    // render that uses them, through the library: once, told the defect.
    const channel = await db.project.findUniqueOrThrow({ where: { id: projectId }, select: { channelId: true } });
    const lib = await CastLibrary.forChannel({ db, providers: s.providers }, channel.channelId!);
    const trader = () => db.castCharacter.findFirstOrThrow({ where: { channelId: channel.channelId!, key: 'bulb-trader' } });
    const bulb = () => db.castProp.findFirstOrThrow({ where: { channelId: channel.channelId!, key: 'tulip-bulb' } });
    const [traderBefore, bulbBefore] = [await trader(), await bulb()];
    expect([traderBefore.status, bulbBefore.status]).toEqual(['APPROVED', 'APPROVED']);
    expect(await lib.markDefect({ kind: 'character', key: 'bulb-trader' }, ['two pupils in one eye'])).toBe(true);
    expect(await lib.markDefect({ kind: 'prop', key: 'tulip-bulb' }, ['two bulbs melted into one'])).toBe(true);
    const told = (from: number) => priced.prompts.slice(from).filter((p) => p.includes('a drawing defect seen on screen'));
    let from = priced.prompts.length;
    await run();
    expect(told(from).map((p) => /\. Fix: a drawing defect seen on screen: ([a-z ]+)$/.exec(p)?.[1]).sort()).toEqual(['two bulbs melted into one', 'two pupils in one eye']);
    const [traderAfter, bulbAfter] = [await trader(), await bulb()];
    expect(traderAfter).toMatchObject({ id: traderBefore.id, status: 'APPROVED' });
    expect(bulbAfter).toMatchObject({ id: bulbBefore.id, status: 'APPROVED' });
    expect(traderAfter.baseAssetId).not.toBe(traderBefore.baseAssetId);
    expect(bulbAfter.spriteAssetId).not.toBe(bulbBefore.spriteAssetId);
    for (const row of [traderAfter, bulbAfter]) expect(row.qa).not.toHaveProperty('lookDefects');
    // 5. The render after that draws neither again.
    from = priced.prompts.length;
    await run();
    expect(told(from)).toEqual([]);
    expect((await trader()).baseAssetId).toBe(traderAfter.baseAssetId);
    // KEEP-1 (KI-886): the art director cast the story once; the four renders after it kept that cast.
    expect(s.ai.animationCalls['animation.art-direction']).toBe(1);
  });

  it('Say What? (never blank, KI-876): the round that stages such a shot again puts it in a set of the plan, and the render goes on with it there', { timeout: 300_000 }, async () => {
    const priced = pricedImages(0.001);
    const s = setup(priced.image);
    s.ai.restageListed = true;
    // The look judge passes every scene at its first look (the re-staging round is the first test's).
    s.ai.lookCalls = 1;
    priced.fail.on = /canal quay/;
    const { projectId, storyboardId, version } = await approvedStoryboard(s, 'say-what');
    const [first, second] = (await db.shot.findMany({ where: { storyboardId }, orderBy: { sortOrder: 'asc' } })).map((x) => x.shotKey!) as [string, string];
    const { render, job } = await s.animation.render(projectId, { storyboardId, version, confirm: true, maxCostUsd: 2 }, 'editor');
    await s.runner.drain();

    const done = await db.job.findUniqueOrThrow({ where: { id: job.id } });
    expect(done.error).toBeNull();
    expect(done.status).toBe('SUCCEEDED');
    expect(await db.mediaAsset.count({ where: { projectId, kind: 'VIDEO_CLIP' } })).toBe(1);
    const report = AnimationRenderReport.parse((await s.animation.get(render.id)).report);
    const progress = (await db.projectEvent.findMany({ where: { jobId: job.id, type: 'JOB_PROGRESS' }, orderBy: { createdAt: 'asc' } })).map((e) => e.message);
    const row = await db.animationRender.findUniqueOrThrow({ where: { id: render.id } });
    const scenes = (row.spec as unknown as { scenes: { id: string; params: { set: { background?: string } } }[] }).scenes;
    const setOf = (id: string) => scenes.find((x) => x.id === id)?.params.set.background;
    // Briefed without the quay, the round staged the shot in the set the cast list has: the second shot's place, the
    // shot's own staging there (no set borrowed for it), and nothing said to stand in.
    const own = s.ai.choreographies.filter((b) => b.includes('SECTION ownset'));
    expect(own).toHaveLength(1);
    expect(own[0]).not.toMatch(/^- set quay-at-dusk /m);
    expect(progress).toContain(`Never blank: 1 of 1 shot(s) staged again in a place the render has: ${first}`);
    expect(progress.some((m) => m.includes("a nearby scene's place"))).toBe(false);
    expect(setOf(first)).toBe(setOf(second));
    expect(report.scenes.list.find((x) => x.shotKey === first)!.notes.some((n) => n.startsWith('borrowed set'))).toBe(false);
    expect(report.castPlan!.notes.some((n) => n.includes("a nearby scene's place"))).toBe(false);
    // The quay was asked for once, by the first staging.
    expect(priced.prompts.filter((p) => p.includes('canal quay'))).toHaveLength(1);
  });

  it('Say What? (never blank, PILOT-FIX-5a): a map shot whose painted map set fails its asset QA is shown as the plain map, and the render goes on', { timeout: 600_000 }, async () => {
    const priced = pricedImages(0.001);
    const s = setup(priced.image);
    s.ai.rejectMap = true;
    // The look judge passes every scene at its first look (the re-staging round is the first test's).
    s.ai.lookCalls = 1;
    const { projectId, storyboardId, version } = await approvedStoryboard(s, 'say-what');
    // The second shot made a map of two places (the storyboard engine's own map shots are its tests): on Say What? it
    // is a scene in its painted map set, with people.
    const rows = await db.shot.findMany({ where: { storyboardId }, orderBy: { sortOrder: 'asc' } });
    const map = rows[1]!;
    const dataSpec = {
      chartType: 'MAP',
      title: 'From Haarlem to Amsterdam',
      items: [
        { label: 'Haarlem', figure: null, date: null, place: 'Haarlem', claimKey: 'I1' },
        { label: 'Amsterdam', figure: null, date: null, place: 'Amsterdam', claimKey: 'I2' },
      ],
      note: '',
    };
    await db.shot.update({ where: { id: map.id }, data: { treatment: 'MAP_ANIMATION', direction: { ...(map.direction as Record<string, unknown>), dataSpec } as Prisma.InputJsonValue } });
    const { render, job } = await s.animation.render(projectId, { storyboardId, version, confirm: true, maxCostUsd: 2 }, 'editor');
    await s.runner.drain();

    const done = await db.job.findUniqueOrThrow({ where: { id: job.id } });
    expect(done.error).toBeNull();
    expect(done.status).toBe('SUCCEEDED');
    const report = AnimationRenderReport.parse((await s.animation.get(render.id)).report);
    // The map set had its bounded round: three pictures of the land seen from high above (never "map"), each rejected
    // for its lettering.
    const painted = priced.prompts.filter((p) => p.includes('seen from high above'));
    expect(painted).toHaveLength(3);
    for (const p of painted) expect(p).not.toMatch(/\bmaps?\b/i);
    expect(report.missingCast).toContainEqual({ kind: 'set', key: 'set-map-haarlem-amsterdam', reason: 'failed the asset QA after its regenerations' });
    // The shot is the plain map, told why, in its scene and in the cast plan's notes; the progress says so.
    const why = 'its set set-map-haarlem-amsterdam failed the asset QA after 3 attempt(s), each told what the one before was rejected for (has text in it; the river is lettered "AMSTEL")';
    const scene = report.scenes.list.find((x) => x.shotKey === map.shotKey)!;
    expect(scene.template).toBe('map');
    expect(scene.notes).toContain(`shown as the plain map (the map template) instead of its scene in the painted map set, which could not be shown: ${why}`);
    expect(report.castPlan!.notes).toContain(`${map.shotKey}: shown as the plain map (the map template) instead of its scene in the painted map set, which could not be shown: ${why}`);
    const progress = (await db.projectEvent.findMany({ where: { jobId: job.id, type: 'JOB_PROGRESS' } })).map((e) => e.message);
    expect(progress.some((m) => m.startsWith(`Never blank: 1 map shot(s) shown as the plain map (the map template) instead of their scene in the painted map set, which could not be shown: ${map.shotKey}: its set set-map-haarlem-amsterdam failed the asset QA`))).toBe(true);
    // The props were reviewed against their names on a sheet of their own; the bulb flagged there was drawn again.
    expect(report.castReview).toMatchObject({ ran: true, flagged: [{ kind: 'prop', key: 'tulip-bulb', regenerated: true }] });
    expect(report.castReview!.notes.join(' | ')).toMatch(/the props were reviewed against their names on a sheet of their own \(media asset [0-9a-f-]+\)/);
    expect(await db.mediaAsset.count({ where: { projectId, kind: 'VIDEO_CLIP' } })).toBe(1);
  });

  it("Say What? (KI-803): a library set painted with a vehicle the story casts as its own is staged in a twin painted without it, once; the vehicle is the choreographer's prop there", { timeout: 900_000 }, async () => {
    const priced = pricedImages(0.001);
    const s = setup(priced.image);
    s.ai.roof = true;
    s.ai.reviewFlags = false;
    // The look judge passes every scene at its first look (the re-staging round is the first test's).
    s.ai.lookCalls = 1;
    const { projectId, storyboardId, version } = await approvedStoryboard(s, 'say-what');
    const { channelId } = await db.project.findUniqueOrThrow({ where: { id: projectId }, select: { channelId: true } });
    // An earlier story left the roof in the library, painted with its helicopter standing on it.
    const lib = await CastLibrary.forChannel({ db, providers: s.providers }, channelId!);
    expect((await lib.ensureSet({ key: ROOF_SET, name: 'Depot roof with a helicopter', description: ROOF_PAINTED })).item.status).toBe('APPROVED');
    // And read, as every set a render shows is read once and its reading kept with its picture: the reading names the
    // helicopter painted in it (as the real reading of story 1's roof did), and it is the reading that says a picture
    // has its vehicle, so the story's own is never drawn beside it.
    const roofRow = await db.castSet.findFirstOrThrow({ where: { channelId: channelId!, key: ROOF_SET }, select: { id: true, imageAssetId: true } });
    const roofPicture = await db.mediaAsset.findUniqueOrThrow({ where: { id: roofRow.imageAssetId! }, select: { storageKey: true } });
    const roofRead = { floorY: 0.95, surfaces: [], keepClear: [{ label: 'helicopter', x0: 0.62, x1: 0.88, box: { x0: 0.55, y0: 0.45, x1: 0.95, y1: 0.9 } }], stand: null, floors: [], solids: [], from: roofPicture.storageKey };
    await db.castSet.update({ where: { id: roofRow.id }, data: { surfaces: roofRead } });
    const TWIN = `${ROOF_SET}-no-helicopter`;
    const roofs = () => priced.prompts.filter((p) => p.includes(ROOF_PLANNED));
    expect(roofs()).toHaveLength(1);
    type StageScene = { id: string; template: string; params: { set: { background?: string }; props: { id: string; sprite: string }[] } };
    const run = async (how: 'painted' | 'as the library has it') => {
      const briefs = s.ai.choreographies.length;
      const { render, job } = await s.animation.render(projectId, { storyboardId, version, confirm: true, maxCostUsd: 2 }, 'editor');
      await s.runner.drain();
      const done = await db.job.findUniqueOrThrow({ where: { id: job.id } });
      expect(done.error).toBeNull();
      expect(done.status).toBe('SUCCEEDED');
      // Said in the render's progress and kept in its report.
      const note = `set ${ROOF_SET} has a helicopter painted in, and the story casts its own: its scenes are staged in ${TWIN}, the same place ${how} without it (KI-803)`;
      const progress = (await db.projectEvent.findMany({ where: { jobId: job.id, type: 'JOB_PROGRESS' } })).map((e) => e.message);
      expect(progress).toContain(`Sets: ${note}`);
      const report = AnimationRenderReport.parse((await s.animation.get(render.id)).report);
      expect(report.castPlan!.notes).toContain(note);
      expect(report.castPlan!.sets.map((x) => x.key)).toContain(TWIN);
      expect(report.castPlan!.sets.map((x) => x.key)).not.toContain(ROOF_SET);
      // The choreographer is briefed on the twin, and told the helicopter is its prop to stage there.
      const brief = s.ai.choreographies[briefs]!;
      expect(brief).toMatch(new RegExp(`^- set ${TWIN} — Depot roof: ${ROOF_PLANNED} \\(shots SH\\d+\\) — NOT IN THIS PICTURE: the story's helicopter \\(prop getaway-helicopter\\)\\. Stage the prop in every shot of this set that has it there: standing, arriving or leaving$`, 'm'));
      expect(brief).not.toContain(`- set ${ROOF_SET} —`);
      // Its scene is in the twin's picture, the story's helicopter standing in it.
      const row = await db.animationRender.findUniqueOrThrow({ where: { id: render.id } });
      const scenes = (row.spec as unknown as { scenes: StageScene[] }).scenes.filter((x) => x.template === 'stage');
      const onRoof = scenes.filter((x) => x.params.set.background === `cast/sets/${TWIN}.png`);
      expect(onRoof).toHaveLength(1);
      expect(onRoof[0]!.params.props.map((p) => p.sprite)).toContain('cast/props/getaway-helicopter.png');
      expect(scenes.some((x) => x.params.set.background === `cast/sets/${ROOF_SET}.png`)).toBe(false);
      expect(report.missingCast).toEqual([]);
    };

    // A render whose roof stays the library's picture, its helicopter painted in: nothing of the twin is used.
    const leftAsIs = async (because: string) => {
      const briefs = s.ai.choreographies.length;
      const { render, job } = await s.animation.render(projectId, { storyboardId, version, confirm: true, maxCostUsd: 2 }, 'editor');
      await s.runner.drain();
      const done = await db.job.findUniqueOrThrow({ where: { id: job.id } });
      expect(done.error).toBeNull();
      expect(done.status).toBe('SUCCEEDED');
      const asIs = `set ${ROOF_SET} has a helicopter painted in and the story casts its own, but ${because}: the set is left as it is (KI-803)`;
      const progress = (await db.projectEvent.findMany({ where: { jobId: job.id, type: 'JOB_PROGRESS' } })).map((e) => e.message);
      expect(progress).toContain(`Sets: ${asIs}`);
      const report = AnimationRenderReport.parse((await s.animation.get(render.id)).report);
      expect(report.castPlan!.notes).toContain(asIs);
      expect(report.castPlan!.sets.map((x) => x.key)).toContain(ROOF_SET);
      expect(report.castPlan!.sets.map((x) => x.key)).not.toContain(TWIN);
      // It was briefed on the twin, and staged its scene there: the scene is shown in the set.
      expect(s.ai.choreographies[briefs]!).toContain(`- set ${TWIN} — Depot roof:`);
      const row = await db.animationRender.findUniqueOrThrow({ where: { id: render.id } });
      const scenes = (row.spec as unknown as { scenes: StageScene[] }).scenes.filter((x) => x.template === 'stage');
      const onRoof = scenes.filter((x) => x.params.set.background === `cast/sets/${ROOF_SET}.png`);
      expect(onRoof).toHaveLength(1);
      expect(scenes.some((x) => x.params.set.background === `cast/sets/${TWIN}.png`)).toBe(false);
      // The roof has one helicopter, the one in its picture: the story's own is never drawn beside it.
      expect(onRoof[0]!.params.props.map((p) => p.sprite)).not.toContain('cast/props/getaway-helicopter.png');
      return { report, progress };
    };

    // 0. Told the helicopter is its prop on the roof, the choreographer stages none there: the roof is shown as the
    // library has it, its helicopter standing, and nothing is painted for it.
    s.ai.roofBare = true;
    expect((await leftAsIs('no shot stages it there')).report.missingCast).toEqual([]);
    expect(roofs()).toHaveLength(1);
    expect(await db.castSet.findFirst({ where: { channelId: channelId!, key: TWIN } })).toBeNull();
    s.ai.roofBare = false;

    // 0b. The story's own helicopter cannot be drawn (the picture service refuses it): it is drawn before any set, so
    // the roof keeps the one painted in, and nothing is painted for a roof without it.
    priced.fail.on = /a small white helicopter with a red stripe/;
    const undrawn = await leftAsIs("the story's own could not be drawn");
    priced.fail.on = null;
    expect(undrawn.report.missingCast.map((m) => `${m.kind}:${m.key}`)).toEqual(['prop:getaway-helicopter']);
    expect(roofs()).toHaveLength(1);
    expect(await db.castSet.findFirst({ where: { channelId: channelId!, key: TWIN } })).toBeNull();

    // 1. The roof cannot be painted without its helicopter (the picture service refuses it): the render is not lost
    // with its place. It is made in the roof the library has, and says so.
    priced.fail.on = new RegExp(`^(?![\\s\\S]*helicopter)[\\s\\S]*${ROOF_PLANNED}`);
    const refused = await leftAsIs('the place could not be painted without it');
    priced.fail.on = null;
    expect(roofs()).toHaveLength(2);
    expect(roofs()[1]).not.toContain('helicopter');
    expect(refused.report.missingCast.map((m) => `${m.kind}:${m.key}`)).toEqual([`set:${TWIN}`]);
    expect((await db.castSet.findMany({ where: { channelId: channelId!, key: TWIN } })).filter((x) => x.status === 'APPROVED')).toEqual([]);

    // 2. The next render that needs the roof without its helicopter paints it, from words without one.
    await run('painted');
    expect(roofs()).toHaveLength(3);
    expect(roofs()[0]).toContain('helicopter');
    expect(roofs()[2]).not.toContain('helicopter');
    const twin = await db.castSet.findFirstOrThrow({ where: { channelId: channelId!, key: TWIN } });
    expect(twin).toMatchObject({ status: 'APPROVED', name: 'Depot roof', description: ROOF_PLANNED });
    // The set it is the twin of is as it was, for the stories that want the roof with its helicopter.
    expect(await db.castSet.findFirstOrThrow({ where: { channelId: channelId!, key: ROOF_SET } })).toMatchObject({ status: 'APPROVED', description: ROOF_PAINTED });

    // 3. The render after that finds the twin in the library: nothing is painted for the roof again.
    await run('as the library has it');
    expect(roofs()).toHaveLength(3);
    expect((await db.castSet.findFirstOrThrow({ where: { channelId: channelId!, key: TWIN } })).imageAssetId).toBe(twin.imageAssetId);
  });

  it("Say What? (SEX-1, KI-842): a reused drawing that does not show the woman the plan makes the person is drawn again from the plan's words, once; one that does is kept, and neither is asked about again", { timeout: 900_000 }, async () => {
    const priced = pricedImages(0.001);
    const s = setup(priced.image);
    s.ai.reviewFlags = false;
    // The look judge passes every scene at its first look (the re-staging round is the first test's).
    s.ai.lookCalls = 1;
    const { projectId, storyboardId, version } = await approvedStoryboard(s, 'say-what');
    const { channelId } = await db.project.findUniqueOrThrow({ where: { id: projectId }, select: { channelId: true } });
    // An earlier story left the trader in the library, drawn from words that never said who they are (as story 1's
    // depot worker was), and approved as it came out.
    const OLD = 'a plump middle-aged bulb trader with red cheeks';
    const lib = await CastLibrary.forChannel({ db, providers: s.providers }, channelId!);
    const first = await lib.ensureCharacter({ key: 'bulb-trader', name: 'A bulb trader', description: OLD, role: 'an anonymous trader', basis: 'GENERIC', costume: 'a brown coat and a white falling collar', features: 'red cheeks' });
    expect(first.item.status).toBe('APPROVED');
    // This story reuses them, and its art director says she is a woman.
    const SHE = { description: `A woman, ${OLD}`, features: 'Woman in her fifties, red cheeks, grey hair in a bun' };
    s.ai.reusedTrader = SHE;
    const painted = priced.prompts.length;
    const trader = () => db.castCharacter.findFirstOrThrow({ where: { channelId: channelId!, key: 'bulb-trader' } });
    const render = async () => {
      const { render, job } = await s.animation.render(projectId, { storyboardId, version, confirm: true, maxCostUsd: 2 }, 'editor');
      await s.runner.drain();
      const done = await db.job.findUniqueOrThrow({ where: { id: job.id } });
      expect(done.error).toBeNull();
      expect(done.status).toBe('SUCCEEDED');
      const report = AnimationRenderReport.parse((await s.animation.get(render.id)).report);
      expect(report.missingCast).toEqual([]);
      return report;
    };
    const asked = (from: number) => s.ai.rechecks.slice(from).filter((u) => u.includes(SEX_CLAIMS.woman));

    // 1. Before any scene shows her, the re-check is asked whether her drawing shows a woman; it does not: she is drawn
    // again in this render, from the plan's words and told why, and the library keeps those words.
    const r1 = await render();
    // The director's review is off unless ANIMATION_DIRECTOR_REVIEW is on (DIRECT-REVIEW): never asked, never reported.
    expect(s.ai.animationCalls['animation.direct-review']).toBeUndefined();
    expect(r1.director).toBeUndefined();
    expect(asked(0)).toHaveLength(1);
    expect(r1.castRecheck?.sex).toEqual({ asked: 1, wrong: ['bulb-trader'] });
    expect(r1.castRecheck?.failed.map((f) => f.key)).toEqual(['bulb-trader']);
    const redrawn = priced.prompts.slice(painted).filter((p) => p.includes(SHE.features));
    expect(redrawn.length).toBeGreaterThan(0);
    expect(redrawn[0]).toContain(SHE.description);
    expect(redrawn[0]).toContain(SEX_CLAIMS.woman);
    // Her coat stays with its plain badge (KI-978): the whole clause went for the word.
    expect(redrawn[0]).toContain('a brown coat with a plain round badge');
    const after = await trader();
    expect(after).toMatchObject({ status: 'APPROVED', description: SHE.description, features: SHE.features });
    expect(after.baseAssetId).not.toBe(first.item.baseAssetId);
    expect(after.qa).toMatchObject({ sexChecked: { sex: 'woman', by: 'redrawn' } });
    expect(after.qa).not.toHaveProperty('lookDefects');

    // 2. Drawn again once, never render after render: the next render asks nothing of her sex and draws nothing of her.
    const before = { rechecks: s.ai.rechecks.length, prompts: priced.prompts.length };
    const r2 = await render();
    expect(asked(before.rechecks)).toEqual([]);
    expect(r2.castRecheck?.sex).toBeUndefined();
    expect(priced.prompts.slice(before.prompts).filter((p) => p.includes(OLD))).toEqual([]);
    expect((await trader()).baseAssetId).toBe(after.baseAssetId);

    // 3. A drawing the claim does not hold for (it shows a woman) is kept as it is, and kept as checked.
    const { sexChecked: _was, ...unchecked } = after.qa as Record<string, unknown>;
    await db.castCharacter.update({ where: { id: after.id }, data: { qa: unchecked as Prisma.InputJsonValue } });
    s.ai.sexHolds = false;
    const third = { rechecks: s.ai.rechecks.length, prompts: priced.prompts.length };
    const r3 = await render();
    expect(asked(third.rechecks)).toHaveLength(1);
    expect(r3.castRecheck?.sex).toEqual({ asked: 1, wrong: [] });
    expect(r3.castRecheck?.failed).toEqual([]);
    expect(priced.prompts.slice(third.prompts).filter((p) => p.includes(OLD))).toEqual([]);
    const kept = await trader();
    expect(kept.baseAssetId).toBe(after.baseAssetId);
    expect(kept.qa).toMatchObject({ sexChecked: { sex: 'woman', by: 'seen' } });

    // 4. Where no redraw passes its QA, the picture she had is kept (the person as they were is better than nobody):
    // still approved, in every shot (render checks missingCast), and kept as checked, so never drawn again for it.
    const { sexChecked: _seen, ...again } = kept.qa as Record<string, unknown>;
    await db.castCharacter.update({ where: { id: kept.id }, data: { qa: again as Prisma.InputJsonValue } });
    s.ai.sexHolds = true;
    s.ai.rejectDrawn = 'grey hair in a bun';
    const fourth = { rechecks: s.ai.rechecks.length, prompts: priced.prompts.length };
    const r4 = await render();
    expect(asked(fourth.rechecks)).toHaveLength(1);
    expect(r4.castRecheck?.sex).toEqual({ asked: 1, wrong: ['bulb-trader'] });
    expect(priced.prompts.slice(fourth.prompts).filter((p) => p.includes(SHE.features)).length).toBeGreaterThan(0);
    const held = await trader();
    expect(held).toMatchObject({ status: 'APPROVED', baseAssetId: after.baseAssetId });
    expect(held.qa).toMatchObject({ sexChecked: { sex: 'woman', by: 'kept' }, carryRedraw: { passed: false, marks: [SEX_CLAIMS.woman] } });
    expect(held.qa).not.toHaveProperty('lookDefects');
  });

  it("renders an anthology episode's story as a member segment: no title card, no burned-in captions, and a report that says where its narration starts", { timeout: 600_000 }, async () => {
    const s = setup(undefined, 'real');
    const { projectId, storyboardId, version } = await approvedStoryboard(s);
    await importTrack({ db, storage: s.providers.storage }, { bytes: wav(30) }, { source: 'OTHER', title: 'Test bed', artist: null, licence: 'Test licence.', attribution: 'Music: Test bed (test)', originUrl: null, tags: { tones: ['serious', 'dramatic'], energy: 2, instrumentation: ['sine'] } }, 'test');
    // The project's kind alone picks the variant: the same storyboard, the same job, the same channel. Of the whole
    // story, as an episode renders no other (KI-974).
    await db.project.update({ where: { id: projectId }, data: { kind: 'EPISODE_STORY' } });
    await db.storyboard.update({ where: { id: storyboardId }, data: { scope: 'FULL' } });

    const { render, job } = await s.animation.render(projectId, { storyboardId, version, confirm: true, maxCostUsd: 2 }, 'editor');
    await s.runner.drain();
    const done = await db.job.findUniqueOrThrow({ where: { id: job.id } });
    expect(done.error).toBeNull();
    expect(done.status).toBe('SUCCEEDED');
    const view = await s.animation.get(render.id);
    expect(view.status).toBe('SUCCEEDED');
    const report = AnimationRenderReport.parse(view.report);

    // The report names the variant and where the narration starts on the segment's clock (the assembler's captions read it).
    expect(report.variant).toBe('EPISODE_MEMBER');
    const shots = await db.shot.findMany({ where: { storyboardId }, orderBy: { sortOrder: 'asc' } });
    expect(report.narrationOffsetMs).toBe(0 - shots[0]!.startMs!);
    // No title entry: the two shots only, the first from the segment's first frame.
    expect(report.scenes.list.map((x) => [x.id === 'title' ? 'title' : 'shot', x.template])).toEqual([
      ['shot', 'stage'],
      ['shot', 'stage'],
    ]);
    expect(report.scenes.list[0]!.startMs).toBe(0);
    expect(report.look!.scenes).toHaveLength(2);

    // The stored spec: no title scene, the first shot fades in from black, and no burned-in captions.
    const row = await db.animationRender.findUniqueOrThrow({ where: { id: render.id } });
    const spec = row.spec as { durationMs: number; captions?: unknown; scenes: { id: string; startMs: number; transitionIn: string }[] };
    expect(spec.scenes).toHaveLength(2);
    expect(spec.scenes.some((x) => x.id === 'title')).toBe(false);
    expect(spec.scenes[0]).toMatchObject({ startMs: 0, transitionIn: 'fade' });
    expect(spec.captions).toBeUndefined();

    // The segment is a whole, sound MP4 of the spec's length.
    expect(report.durationMs).toBe(spec.durationMs);
    expect(report.stillCheck.ok).toBe(true);
    expect(report.probe).toMatchObject({ width: 640, height: 360, hasAudio: true, check: { ok: true, problems: [] } });
    expect(report.render?.frames).toBe(Math.round((report.durationMs / 1000) * 30));
    const asset = await db.mediaAsset.findUniqueOrThrow({ where: { id: view.assetId! } });
    expect(asset).toMatchObject({ projectId, kind: 'VIDEO_CLIP', mimeType: 'video/mp4' });
  });
  it('resumes a render interrupted by a restart from the chunks it stored, and the video matches a single pass frame for frame and sample for sample (KI-23)', { timeout: 900_000 }, async () => {
    const s = setup(undefined, 'real');
    // Both renders draw the same video: no review redraw, every scene passes its first look.
    s.ai.reviewFlags = false;
    s.ai.lookCalls = 1;
    const { projectId, storyboardId, version } = await approvedStoryboard(s);
    await importTrack({ db, storage: s.providers.storage }, { bytes: wav(30) }, { source: 'OTHER', title: 'Test bed', artist: null, licence: 'Test licence.', attribution: 'Music: Test bed (test)', originUrl: null, tags: { tones: ['serious', 'dramatic'], energy: 2, instrumentation: ['sine'] } }, 'test');

    // A: one pass (the default chunk is a minute: this video is one chunk, rendered as it always was).
    const a = await s.animation.render(projectId, { storyboardId, version, confirm: true, maxCostUsd: 2 }, 'editor');
    await s.runner.drain();
    expect((await db.job.findUniqueOrThrow({ where: { id: a.job.id } })).status).toBe('SUCCEEDED');

    // KI-22: the job of a render already recorded as finished runs again (its own success was lost: a lock lost, or a
    // stop between the two writes). It renders nothing and pays for nothing: it returns what the render recorded.
    const finished = await db.animationRender.findUniqueOrThrow({ where: { id: a.render.id } });
    const calls = JSON.stringify(s.ai.animationCalls);
    const clips = await db.mediaAsset.count({ where: { projectId, kind: 'VIDEO_CLIP' } });
    await db.job.update({ where: { id: a.job.id }, data: { status: 'QUEUED', lockedAt: null, lockedBy: null, completedAt: null } });
    expect(await s.runner.drain()).toBe(1);
    const again = await db.job.findUniqueOrThrow({ where: { id: a.job.id } });
    expect(again.status).toBe('SUCCEEDED');
    expect(again.result).toMatchObject({ renderId: a.render.id, assetId: finished.assetId, alreadyFinished: true, checksPassed: finished.checksPassed });
    expect(JSON.stringify(s.ai.animationCalls)).toBe(calls);
    expect(await db.mediaAsset.count({ where: { projectId, kind: 'VIDEO_CLIP' } })).toBe(clips);
    expect(await db.animationRender.findUniqueOrThrow({ where: { id: a.render.id } })).toEqual(finished);

    // B: the same video in 4-second chunks; a restart while the third is drawn.
    const b = await s.animation.render(projectId, { storyboardId, version, confirm: true, maxCostUsd: 2 }, 'editor');
    let stopping: Promise<void> | null = null;
    const first: (readonly [number, number] | undefined)[] = [];
    const runner1 = s.makeRunner({
      chunkMs: 4000,
      renderChunk: (spec, o: RenderVideoOptions) => {
        first.push(o.frameRange);
        if (first.length === 3) setTimeout(() => (stopping = runner1.stop()), 800);
        return renderVideo(spec, o);
      },
    });
    runner1.start();
    const until = async (ok: () => Promise<boolean>, what: string) => {
      for (let i = 0; i < 1500 && !(await ok()); i++) await new Promise((r) => setTimeout(r, 200));
      if (!(await ok())) throw new Error(`timed out waiting for ${what}`);
    };
    await until(async () => stopping !== null, 'the restart');
    await stopping;
    // Handed back: queued again with its attempt given back; the render waits, not failed; two chunks stored.
    const released = await db.job.findUniqueOrThrow({ where: { id: b.job.id } });
    expect([released.status, released.attempts]).toEqual(['QUEUED', 0]);
    expect(await db.animationRender.findUniqueOrThrow({ where: { id: b.render.id } })).toMatchObject({ status: 'QUEUED', error: INTERRUPTED_NOTE });
    expect(first).toHaveLength(3);
    const stored = await s.providers.storage.list(`${CHUNK_PREFIX}/${b.render.id}/`);
    expect(stored.filter((o) => o.key.endsWith('.json'))).toHaveLength(2);

    // The next worker resumes: the two stored chunks kept, the rest drawn.
    const second: (readonly [number, number] | undefined)[] = [];
    const runner2 = s.makeRunner({ chunkMs: 4000, renderChunk: (spec, o: RenderVideoOptions) => (second.push(o.frameRange), renderVideo(spec, o)) });
    runner2.start();
    await until(async () => ['SUCCEEDED', 'FAILED'].includes((await db.job.findUniqueOrThrow({ where: { id: b.job.id } })).status), 'the resumed render');
    await runner2.stop();
    const done = await db.job.findUniqueOrThrow({ where: { id: b.job.id } });
    expect(done.error).toBeNull();
    expect([done.status, done.attempts]).toEqual(['SUCCEEDED', 1]);
    expect(second[0]).toEqual(first[2]);
    expect(second.some((r) => r?.[0] === first[0]![0] || r?.[0] === first[1]![0])).toBe(false);
    // The progress says where it resumed, plainly; the episode's lane reads the event.
    const resumed = await db.projectEvent.findFirstOrThrow({ where: { projectId, type: EVENT.ANIMATION_RENDER_RESUMED } });
    expect(resumed.message).toMatch(/^Rendering: resumed at scene \d+ of \d+ after a restart \(2 of \d+ parts were already drawn\)$/);
    expect(resumed.data).toMatchObject({ renderId: b.render.id, kept: 2 });
    // The chunks are gone once the video is stored.
    expect(await s.providers.storage.list(`${CHUNK_PREFIX}/${b.render.id}/`)).toEqual([]);

    // The same spec, and the same video: every frame within the encoder's noise, the sound sample for sample.
    const [rowA, rowB] = [await db.animationRender.findUniqueOrThrow({ where: { id: a.render.id } }), await db.animationRender.findUniqueOrThrow({ where: { id: b.render.id } })];
    expect(rowB.spec).toEqual(rowA.spec);
    const dir = await mkdtemp(join(tmpdir(), 'resume-int-'));
    try {
      const file = async (assetId: string | null, name: string) => {
        const asset = await db.mediaAsset.findUniqueOrThrow({ where: { id: assetId! } });
        const path = join(dir, name);
        await writeFile(path, await s.providers.storage.get(asset.storageKey));
        return path;
      };
      const [va, vb] = [await file(rowA.assetId, 'a.mp4'), await file(rowB.assetId, 'b.mp4')];
      const ff = process.env.FFMPEG_PATH ?? 'ffmpeg';
      const stats = join(dir, 'psnr.txt');
      execFileSync(ff, ['-v', 'error', '-i', vb, '-i', va, '-lavfi', `[0:v][1:v]psnr=stats_file=${stats}`, '-f', 'null', '-']);
      const db_ = execFileSync('cat', [stats]).toString().trim().split('\n').map((l) => (/psnr_avg:inf/.test(l) ? Infinity : Number(/psnr_avg:(\S+)/.exec(l)?.[1])));
      const count = (f: string) => Number(execFileSync(process.env.FFPROBE_PATH ?? 'ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-count_packets', '-show_entries', 'stream=nb_read_packets', '-of', 'csv=p=0', f]).toString().trim());
      expect(count(vb)).toBe(count(va));
      expect(db_).toHaveLength(count(va));
      expect(Math.min(...db_)).toBeGreaterThan(40);
      const finite = db_.filter((x) => Number.isFinite(x));
      const mean = finite.reduce((n, x) => n + x, 0) / Math.max(1, finite.length);
      expect(mean).toBeGreaterThan(45);
      console.info(`${resumed.message}; ${first.length + second.length - 1} chunk renders; against the single pass: PSNR min ${Math.min(...db_).toFixed(2)} dB, mean ${mean.toFixed(2)} dB, ${db_.length - finite.length} of ${db_.length} frames identical`);
      const pcm = (f: string) => execFileSync(ff, ['-v', 'error', '-i', f, '-map', '0:a:0', '-f', 's16le', '-'], { maxBuffer: 64 * 1024 * 1024 });
      expect(pcm(vb).equals(pcm(va))).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  describe('the choreographer through the AI batch service (SW-044)', () => {
    /** A render of the approved two-shot storyboard, with the scripted AI given a simulated batch service. */
    async function batchedRender(opts: SimulatedBatchOptions) {
      const s = setup();
      const sim = withSimulatedBatch(s.ai, opts);
      const { projectId, storyboardId, version } = await approvedStoryboard(s);
      await importTrack({ db, storage: s.providers.storage }, { bytes: wav(30) }, { source: 'OTHER', title: 'Test bed', artist: null, licence: 'Test licence.', attribution: 'Music: Test bed (test)', originUrl: null, tags: { tones: ['serious', 'dramatic'], energy: 2, instrumentation: ['sine'] } }, 'test');
      const { render, job } = await s.animation.render(projectId, { storyboardId, version, confirm: true, maxCostUsd: 2 }, 'editor');
      await s.runner.drain();
      const done = await db.job.findUniqueOrThrow({ where: { id: job.id } });
      expect(done.error).toBeNull();
      expect(done.status).toBe('SUCCEEDED');
      const report = AnimationRenderReport.parse((await s.animation.get(render.id)).report);
      // What the render made of the answers: the same as the first test's render, which asks every call directly.
      expect(report.scenes.list.map((x) => [x.id === 'title' ? 'title' : 'shot', x.template, x.source])).toEqual([
        ['title', 'motion', 'title'],
        ['shot', 'stage', 'choreography'],
        ['shot', 'stage', 'fallback'],
      ]);
      expect(report.look).toMatchObject({ ran: true, rounds: 2, ok: true });
      expect(report.look!.scenes.find((x) => x.id === report.scenes.list[1]!.id)).toMatchObject({ restaged: true, ok: true });
      expect(report.probe).toMatchObject({ check: { ok: true } });
      expect(s.ai.choreographies).toHaveLength(2);
      expect(s.ai.choreographies[0]).toMatch(/CAST FOR THIS VIDEO/);
      expect(s.ai.choreographies[1]).toMatch(/RE-STAGING[\s\S]*the trader is too small/);
      const calls = await db.providerCall.findMany({ where: { jobId: job.id }, orderBy: { startedAt: 'asc' } });
      const staging = calls.filter((c) => (c.request as { task?: string }).task === 'animation.choreograph');
      const notes = (await db.projectEvent.findMany({ where: { jobId: job.id, type: 'JOB_PROGRESS' }, orderBy: { createdAt: 'asc' } })).map((e) => e.message);
      return { s, sim, calls, staging, notes };
    }

    /** The fake's list price of a call's usage: $1 per million tokens in, $5 out. */
    const listUsd = (usage: unknown) => (usage as { unit: string; quantity: number }[]).reduce((n, u) => n + u.quantity * (u.unit === 'INPUT_TOKENS' ? 1e-6 : 5e-6), 0);

    it('sends the first staging and the re-staging each as a batch, records both answers at half price, and renders as without it', { timeout: 600_000 }, async () => {
      const { sim, staging, notes } = await batchedRender({});
      expect(sim.batch.submitted).toBe(2); // the section, then the re-staging's run
      expect(staging.map((c) => [c.operation, c.status, (c.request as { restage: boolean }).restage])).toEqual([
        [BATCH_OPERATION, 'SUCCEEDED', false],
        [BATCH_OPERATION, 'SUCCEEDED', true],
      ]);
      for (const c of staging) {
        expect(c).toMatchObject({ provider: 'fake-ai', model: 'fake-model', costBasis: 'ESTIMATED', request: { promptVersion: expect.any(String), attempt: 1, batch: { id: c.providerJobId } } });
        expect(c.costNote).toMatch(/at the batch price, 0\.5 × the list price/);
        expect(Math.abs(c.estimatedCostUsd!.toNumber() - listUsd(c.usage) / 2)).toBeLessThanOrEqual(1e-6);
      }
      expect(notes.filter((m) => m === "Sent 1 request to the AI's batch service (half price), waiting at most 60 minutes")).toHaveLength(2);
      expect(notes.filter((m) => m === 'Batch answered 1 of 1')).toHaveLength(2);
      expect(notes.filter((m) => / section .*\(answered by the batch service\)$/.test(m))).toHaveLength(2);
    });

    it('asks a call the batch did not answer at the normal price, as without a batch service', { timeout: 600_000 }, async () => {
      // The batch answers the re-staging, not the first staging.
      const { sim, staging, notes } = await batchedRender({ unanswered: (_id, req) => !/RE-STAGING/.test(req.messages[0]!.content) });
      expect(sim.batch.submitted).toBe(2);
      expect(staging.map((c) => [c.operation, c.status, (c.request as { restage: boolean }).restage])).toEqual([
        [BATCH_OPERATION, 'FAILED', false],
        ['generateObject', 'SUCCEEDED', false],
        [BATCH_OPERATION, 'SUCCEEDED', true],
      ]);
      expect(staging[0]!.error).toMatch(/animation\.choreograph: errored in the batch/);
      expect(staging[0]!.estimatedCostUsd).toBeNull();
      // The direct call: the full price, as every call without a batch service.
      expect(staging[1]!.costNote).toBeNull();
      expect(Math.abs(staging[1]!.estimatedCostUsd!.toNumber() - listUsd(staging[1]!.usage))).toBeLessThanOrEqual(1e-6);
      expect(Math.abs(staging[2]!.estimatedCostUsd!.toNumber() - listUsd(staging[2]!.usage) / 2)).toBeLessThanOrEqual(1e-6);
      expect(notes).toContain('Batch answered 0 of 1; asking the other 1 at the normal price; not answered: 1 × errored in the batch before it was answered');
      expect(notes.filter((m) => /^Choreographing section .*\(a model call\)$/.test(m))).toHaveLength(1);
    });
  });
});
