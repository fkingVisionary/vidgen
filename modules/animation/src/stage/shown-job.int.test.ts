import { existsSync } from 'node:fs';
import { AnimationRenderReport, SCOPE_END } from '@docengine/core';
import { JobRunner, PostgresJobQueue, ProjectService, createMockStageHandlers } from '@docengine/pipeline';
import { ALL_MOCK, createProviders, type ObjectGenerationRequest, type ObjectGenerationResult, type ProviderSet } from '@docengine/providers';
import { createScriptStage } from '@docengine/script';
import { createStoryArchitectureStage, createStoryMiningStage } from '@docengine/story';
import { seedFakeDossier } from '@docengine/story/testing';
import { FakeStoryboardAI, acmeCatalog, cutPointsIn, fakeBeats } from '@docengine/storyboard/testing';
import { StoryboardService, createStoryboardStage, storyboardGate } from '@docengine/storyboard';
import { VoiceService, createVoiceStage, voiceGate } from '@docengine/voice';
import { describe, expect, it, vi } from 'vitest';
import { tulipInput, useTestDatabase } from '../../../../test/helpers.ts';
import { seedSayWhat } from '../channel/say-what-seed.ts';
import { setProjectChannel } from '../channel/service.ts';
import { INFORMATION_CHECKS } from '../sfx/checks.ts';
import { createAnimationRenderStage } from './job.ts';
import type { ChoreographyOutput } from './schemas.ts';
import { AnimationService } from './service.ts';
import { storyTag } from './story-keys.ts';
import { plainChunk } from './testing-plain-chunk.ts';

/**
 * Said and shown through the ANIMATION_RENDER job (SHOWN-1, KI-901), against a real database with MOCK images, storage
 * and voice, a scripted AI, real Remotion and ffmpeg. Every shot's brief asks for a brass telescope the cast plan has a
 * drawing for and the choreographer never stages. The render's stored report carries the 'shown' check and a note on
 * each such scene, and passes or fails exactly as it does without the check; a render with the check made to throw (in
 * this test only) succeeds and is the same render, scene for scene and staging request for staging request; a story
 * under its own tagged keys (KEYGUARD-1) is flagged word for word as the story under plain keys; and with the fix
 * switched on, which nothing in the product does yet, the shots go back with the reason and come back with it staged.
 */

/** The job's check, made to throw while `throws` is set; how often a render read it, and how long that took. */
const shown = vi.hoisted(() => ({ throws: false, calls: 0, ms: 0 }));
vi.mock('./shown.ts', async (original) => {
  const real = await original<typeof import('./shown.ts')>();
  return {
    ...real,
    shownFlags: (input: Parameters<typeof real.shownFlags>[0]) => {
      shown.calls++;
      if (shown.throws) throw new Error('the shown check broke (test)');
      const from = performance.now();
      try {
        return real.shownFlags(input);
      } finally {
        shown.ms += performance.now() - from;
      }
    },
  };
});

const db = useTestDatabase();

const HEADLESS_SHELL = '/opt/pw-browsers/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const browserExecutable = process.env.REMOTION_BROWSER_EXECUTABLE ?? (existsSync(HEADLESS_SHELL) ? HEADLESS_SHELL : undefined);

const MUST_SHOW = 'A brass telescope on the quay';
const TELESCOPE = 'brass-telescope';

/** The storyboard's planning calls, and the animation calls scripted: every picture passes, every scene looks fine. */
class FakeRenderAI extends FakeStoryboardAI {
  /** Every staging request a render made, as the choreographer was sent it. */
  readonly staging: { system: string; user: string }[] = [];
  /** The animation calls made, by task. */
  readonly byTask: Record<string, number> = {};

  override async generateObject<T>(req: ObjectGenerationRequest<T>): Promise<ObjectGenerationResult<T>> {
    if (!req.task.startsWith('animation.')) return super.generateObject(req);
    this.byTask[req.task] = (this.byTask[req.task] ?? 0) + 1;
    const user = req.messages.map((m) => m.content).join('\n');
    const meta = { provider: 'fake-ai', model: 'fake-model', mock: false, usage: [{ unit: 'INPUT_TOKENS' as const, quantity: Math.round(user.length / 4) }, { unit: 'OUTPUT_TOKENS' as const, quantity: 2_000 }] };
    const answer = (object: unknown) => ({ object: req.schema.parse(object), meta });
    if (req.task === 'animation.art-direction') {
      const first = /^- (SH\d+):/m.exec(user)![1]!;
      return answer({
        period: 'Haarlem, 1637',
        characters: [{ key: 'bulb-trader', name: 'A bulb trader', subjectKey: null, alsoPlays: [], basis: 'GENERIC', reuse: false, description: 'a plump middle-aged man', costume: 'a brown coat, a white falling collar, brown breeches and a tall black hat', features: 'a forked beard and red cheeks', role: 'an anonymous trader', genericFigure: null }],
        props: [
          { key: 'tulip-bulb', name: 'Tulip bulb', description: 'a single brown tulip bulb with a pale tip', reuse: false, sizeVsPerson: 0.12 },
          // In the cast plan, asked for by every shot's brief, and staged by nobody until a re-staging is told to.
          { key: TELESCOPE, name: 'Brass telescope', description: 'a small brass telescope on a wooden stand', reuse: false, sizeVsPerson: 0.25 },
        ],
        sets: [{ key: 'quay-at-dusk', name: 'Quay', description: 'an empty canal quay with brick houses', reuse: false, shots: [first] }],
        unseen: [],
        notes: [],
      });
    }
    if (req.task === 'animation.cast-qa') return answer({ singleFigure: true, fullBody: true, plainWhiteBackground: true, matchesStyleAnchor: true, periodAppropriate: true, noText: true, keyoutClean: true, resemblesPresenter: false, rightPlace: true, matchesProportions: true, drawingDefects: [], parts: null, offBrief: [], otherThings: [], objectDefects: [], issues: [] });
    if (req.task === 'animation.cast-recheck') {
      // A drawing already in the library, looked at again before it is reused: every one is clean.
      const labels = (req.messages[0]?.images ?? []).map((i) => (i.label ?? '').replace('DRAWING ', ''));
      return answer({ drawings: labels.map((drawing) => ({ drawing, otherThings: [], parts: { heads: 1, arms: 2, hands: 2, legs: 2, eyes: 2 }, drawingDefects: [], carries: [], seen: null })) });
    }
    if (req.task === 'animation.cast-review') return answer({ consistent: true, distinguishable: true, periodAppropriate: true, flagged: [], notes: [] });
    if (req.task === 'animation.set-surfaces') return answer({ floorY: 0.95, surfaces: [] });
    if (req.task === 'animation.look-judge') {
      const ids = [...user.matchAll(/^- (SH\d+)/gm)].map((m) => m[1]!);
      return answer({ scenes: ids.map((id) => ({ id, styleMatch: 8, legibility: 8, composition: 8, onBrief: 8, physics: 8, issues: [] })) });
    }
    if (req.task === 'animation.choreograph') this.staging.push({ system: req.system ?? '', user });
    // The choreographer: every shot staged with the trader, a bulb that falls, a pop and a punch-in. A shot sent back
    // with the 'shown' check's reason is staged with the prop the reason names, under the key it names it by.
    const shots = [...user.matchAll(/^SHOT (SH\d+)[^\n]*\n([\s\S]*?)(?=^SHOT |(?![\s\S]))/gm)].map((m) => ({ key: m[1]!, words: [...m[2]!.matchAll(/\bw\d+\b/g)].map((w) => w[0]) }));
    const out: ChoreographyOutput = {
      scenes: shots.map((shot) => {
        const w = (i: number) => shot.words[Math.min(shot.words.length - 1, i)]!;
        const asked = new RegExp(`^- ${shot.key}: .*SHOWN: [^\\n]*: put prop (\\S+) on stage `, 'm').exec(user)?.[1];
        return {
          shotKey: shot.key,
          set: 'quay-at-dusk',
          colour: '#f2d9a6',
          actors: [{ id: 'trader', character: 'bulb-trader', subjectKey: null, x: 0.16, height: 0.6, flip: false, enter: { at: w(0), from: 'none' }, exit: null, poses: [{ at: w(3), pose: 'point' }], talk: [{ from: w(1), to: w(5) }], hops: [w(6)], sizeGag: false }],
          props: [
            { id: 'bulb', prop: 'tulip-bulb', height: 0.12, keys: [{ at: w(2), x: 0.6, y: -0.2, rotation: 0 }, { at: w(4), x: 0.62, y: 0.62, rotation: 90 }], arc: 60, landing: 'bounce', placement: 'moves' },
            ...(asked ? [{ id: 'scope', prop: asked, height: 0.25, keys: [{ at: w(0), x: 0.42, y: 0.8, rotation: 0 }], arc: 0, landing: 'none' as const, placement: 'rests' as const }] : []),
          ],
          pops: [{ at: w(4), until: null, text: '!', x: 0.1, y: 0.8, size: 120, colour: null, rotation: -8 }],
          shapes: [],
          camera: [{ at: w(7), zoom: 1.3, x: 0.08, y: 0.05, ease: 'snap' }],
        };
      }),
      newCast: { characters: [], poses: [{ character: 'bulb-trader', pose: 'point', description: null }], props: [], sets: [] },
    };
    // Pops off (Say What?'s guide v6, SW-031): its answer schema has no pops field, so the scenes leave them out.
    if ((req.system ?? '').includes('NO WORDS ON THE PICTURE: the answer has no pops')) return answer({ ...out, scenes: out.scenes.map(({ pops: _pops, ...scene }) => scene) });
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

function setup() {
  const ai = new FakeRenderAI();
  ai.beats = twoBeats;
  // Every shot's brief must show the telescope.
  const planned = ai.shots;
  ai.shots = (prompt) => {
    const out = planned(prompt);
    return { ...out, shots: out.shots.map((sh) => ({ ...sh, mustShow: [{ detail: MUST_SHOW, claimKeys: [] }] })) };
  };
  const providers: ProviderSet = { ...createProviders(ALL_MOCK), ai };
  const catalog = acmeCatalog();
  const projects = new ProjectService({ db, gateHooks: { VOICE: voiceGate(), STORYBOARD: storyboardGate({ catalog }) } });
  const voice = new VoiceService({ db, projects, providers, config: { confirmCharacters: 3000, maxCharacters: 40_000 } });
  /** A runner whose render stage is set as given; all else of it is the same. */
  const runner = (render: { keyGuard?: 'on' | 'off'; shownRestage?: boolean }) =>
    new JobRunner({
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
        ANIMATION_RENDER: createAnimationRenderStage({ width: 640, height: 360, concurrency: 2, renderChunk: plainChunk, narrationAudio: (id) => voice.assemblyAudio(id), ...render, ...(browserExecutable ? { browserExecutable } : {}) }),
      },
      retryBaseDelayMs: 0,
      pollIntervalMs: 200,
    });
  const storyboards = new StoryboardService({ db, projects, catalog, realStage: true, planningCeilingUsd: 5, toJobView: (j) => j });
  const animation = new AnimationService({ db, projects, providers, ceilingUsd: 3, realStage: true, keyGuard: 'on' });
  // The render as it is by default (a story from before the tags, the fix off), a new story's (its own keys, the fix
  // off: what the product runs), and a new story's with the fix switched on.
  return { ai, providers, projects, plain: runner({}), guarded: runner({ keyGuard: 'on' }), fixing: runner({ keyGuard: 'on', shownRestage: true }), voice, storyboards, animation };
}
type Setup = ReturnType<typeof setup>;
type Story = { projectId: string; storyboardId: string; version: number };

const SIX = ['The Semper Augustus price', 'The ruin that never happened', 'Proefman in court', 'The tavern colleges', 'Striped tulips', 'The courts step back'];

/** An approved two-shot storyboard of a 20-second opening audition (MOCK voice), the project a story of the channel. */
async function approvedStory(s: Setup, channelId: string): Promise<Story> {
  const p = await s.projects.createProject({ ...tulipInput, targetMinutesMin: 2, targetMinutesMax: 4 }, 'test');
  await db.project.update({ where: { id: p.id }, data: { status: 'RESEARCH_COMPLETE', phaseSeq: 2 } });
  await seedFakeDossier(db, p.id);
  await s.projects.enqueueJob(p.id, { type: 'STORY_MINING' }, 'editor');
  await s.plain.drain();
  const pack = await db.storyPack.findFirstOrThrow({ where: { projectId: p.id }, orderBy: { version: 'desc' } });
  await db.storyCandidate.updateMany({ where: { packId: pack.id }, data: { selected: false } });
  await db.storyCandidate.updateMany({ where: { packId: pack.id, title: { in: SIX } }, data: { selected: true } });
  s.ai.architectOptions = { secondsPerSequence: 30, composite: { name: 'Pieter Graanhout' } };
  await s.projects.enqueueJob(p.id, { type: 'STORY_ARCHITECTURE' }, 'editor');
  await s.plain.drain();
  await s.projects.recordApproval(p.id, { gate: 'STORY', decision: 'APPROVED' }, 'editor');
  await s.projects.generateScript(p.id, {}, 'editor');
  await s.plain.drain();
  await s.projects.recordApproval(p.id, { gate: 'SCRIPT', decision: 'APPROVED' }, 'editor');
  const { run: number } = await s.voice.createRun(p.id, { scope: { kind: 'AUDITION', seconds: 20 } }, 'editor');
  await s.plain.drain();
  const run = await db.voiceRun.findUniqueOrThrow({ where: { projectId_number: { projectId: p.id, number } } });
  await s.storyboards.generate(p.id, { narration: { runId: run.id }, selectionRevision: 0, confirm: true }, 'editor');
  await s.plain.drain();
  const board = await db.storyboard.findFirstOrThrow({ where: { projectId: p.id }, orderBy: { version: 'desc' } });
  // The test's stand-in for a person's approval of the preview (its own rules are the storyboard engine's tests).
  await db.storyboard.update({ where: { id: board.id }, data: { status: 'APPROVED', decidedBy: 'editor', decidedAt: new Date() } });
  await setProjectChannel(db, p.id, channelId);
  return { projectId: p.id, storyboardId: board.id, version: board.version };
}

describe("the 'shown' check through the render job (scripted AI, MOCK images, storage and voice, real Remotion and ffmpeg)", () => {
  it("is in the stored report with its notes and never counts; a throw in it changes nothing of the render; tagged keys change nothing of its flags; the fix, switched on, sends the shots back with the story's own key", { timeout: 1_500_000 }, async () => {
    const s = setup();
    const seeded = await seedSayWhat(db, s.providers.storage, { voice: { model: 'test-voice-model', outputFormat: 'mp3_44100_128' } });
    if (seeded.skipped) throw new Error(`The say-what seed was skipped: ${seeded.reason}`);

    const finished = async (label: string, story: Story, runner: JobRunner) => {
      const from = Date.now();
      const before = { staging: s.ai.staging.length, calls: { ...s.ai.byTask }, read: shown.calls, ms: shown.ms };
      const { render, job } = await s.animation.render(story.projectId, { storyboardId: story.storyboardId, version: story.version, confirm: true, maxCostUsd: 2 }, 'editor');
      await runner.drain();
      const done = await db.job.findUniqueOrThrow({ where: { id: job.id } });
      expect(done.error, label).toBeNull();
      expect(done.status, label).toBe('SUCCEEDED');
      const view = await s.animation.get(render.id);
      expect(view, label).toMatchObject({ status: 'SUCCEEDED', videoUrl: `/api/media/${view.assetId}` });
      const row = await db.animationRender.findUniqueOrThrow({ where: { id: render.id } });
      const report = AnimationRenderReport.parse(row.report);
      const spec = row.spec as unknown as { scenes: { id: string; template: string; params: unknown }[] };
      const progress = (await db.projectEvent.findMany({ where: { jobId: job.id, type: 'JOB_PROGRESS' }, orderBy: { createdAt: 'asc' } })).map((e) => e.message);
      const calls = Object.fromEntries(Object.entries(s.ai.byTask).map(([task, n]) => [task, n - (before.calls[task] ?? 0)] as const).filter(([, n]) => n > 0));
      const x = {
        report,
        spec,
        progress,
        calls,
        staging: s.ai.staging.slice(before.staging),
        check: report.checks.find((c) => c.name === 'shown'),
        notes: report.scenes.list.map((sc) => ({ id: sc.id, shown: sc.notes.filter((n) => n.startsWith('shown: ')), others: sc.notes.filter((n) => !n.startsWith('shown: ')) })),
        said: progress.filter((l) => l.startsWith('Said and shown')),
        read: shown.calls - before.read,
        readMs: Math.round(shown.ms - before.ms),
      };
      // Shown here so a run of this test says what each render made of the check.
      console.log(`[shown-job] ${label}: ${JSON.stringify({ seconds: Math.round((Date.now() - from) / 1000), read: x.read, readMs: x.readMs, check: x.check ?? null, said: x.said, rules: progress.filter((l) => l.startsWith('Staging rules')), notes: x.notes.map((n) => n.shown), stagingCalls: x.staging.length, calls, checksPassed: report.checksPassed, failed: report.checks.filter((c) => !c.ok).map((c) => c.name) })}`);
      return x;
    };
    type Finished = Awaited<ReturnType<typeof finished>>;
    const counted = (r: AnimationRenderReport) => r.checks.filter((c) => !INFORMATION_CHECKS.includes(c.name));
    const others = (x: Finished) => x.report.checks.filter((c) => c.name !== 'shown').map((c) => [c.name, c.ok]);
    const sent = (x: Finished) => x.staging.map((q) => q.user).join('\n');

    // 1. A story from before the tags, as the render is by default (the fix off): the check is in the stored report.
    const one = await approvedStory(s, seeded.channelId);
    const first = await finished('1 plain keys, fix off', one, s.plain);
    expect(first.check).toMatchObject({ name: 'shown', ok: false });
    expect(first.check!.detail).toMatch(/^2 shot\(s\) do not show what their words name or their brief asks \(named but not in the scene: 2; 0 in shots left empty\): /);
    expect(first.check!.detail).toContain(`must show "${MUST_SHOW}" and ${TELESCOPE} is never in the picture`);
    // It stands right after 'continuity', as the other checks of the built scenes do.
    const names = first.report.checks.map((c) => c.name);
    expect(names[names.indexOf('continuity') + 1]).toBe('shown');
    expect(names.filter((n) => n === 'shown')).toHaveLength(1);
    // A note on each scene it flags: the two stage scenes of the two shots.
    const flagged = first.notes.filter((n) => n.shown.length);
    expect(flagged).toHaveLength(2);
    for (const n of flagged) expect(n.shown).toEqual([`shown: ${n.id}: must show "${MUST_SHOW}" and ${TELESCOPE} is never in the picture`]);
    // Information only: the render passes or fails by its counted checks, of which 'shown' is none.
    expect(INFORMATION_CHECKS).toContain('shown');
    expect(first.report.checksPassed).toBe(counted(first.report).every((c) => c.ok));
    expect(counted(first.report).map((c) => c.name)).not.toContain('shown');
    // Its one progress line, on the first staging; and nothing of it is sent to the choreographer.
    expect(first.said).toEqual(['Said and shown: 2 shot(s) as first staged do not show what their words name or their brief asks: 2 ABSENT (information)']);
    expect(sent(first)).not.toContain('SHOWN');
    expect(first.read).toBeGreaterThan(0);

    // 2. The check made to throw on every build: the render succeeds, with no 'shown' check and no note of it.
    shown.throws = true;
    const second = await finished('2 plain keys, the check throws', one, s.plain).finally(() => {
      shown.throws = false;
    });
    expect(second.read).toBeGreaterThan(0);
    expect(second.check).toBeUndefined();
    expect(second.notes.flatMap((n) => n.shown)).toEqual([]);
    expect(second.said).toEqual([]);

    // 3. The same render again with the check as it is. Held against the render without it (2: the same story, the
    // same drawings already in the library), it differs by the check, its notes and its progress line, and by nothing
    // else: the same scenes, the same requests to the choreographer, the same other checks and notes, the same pass.
    const third = await finished('3 plain keys, fix off, again', one, s.plain);
    expect(third.check).toEqual(first.check);
    expect(third.said).toEqual(first.said);
    expect.soft(JSON.stringify(third.spec.scenes), 'the scenes with and without the check').toBe(JSON.stringify(second.spec.scenes));
    expect.soft(third.staging, 'the staging requests with and without the check').toEqual(second.staging);
    expect.soft(third.calls, 'the AI calls with and without the check').toEqual(second.calls);
    expect.soft(others(third), 'the other checks with and without the check').toEqual(others(second));
    expect.soft(third.notes.map((n) => ({ id: n.id, others: n.others })), 'the other notes with and without the check').toEqual(second.notes.map((n) => ({ id: n.id, others: n.others })));
    expect.soft(third.progress.filter((l) => !l.startsWith('Said and shown')).length, 'the other progress lines with and without the check').toBe(second.progress.length);
    expect(third.report.checksPassed).toBe(second.report.checksPassed);
    expect(third.report.checksPassed).toBe(counted(third.report).every((c) => c.ok));
    expect(sent(third)).not.toContain('SHOWN');

    // 4. A new story of the channel, under its own tagged keys (KEYGUARD-1, KI-895), the fix off: what the product
    // runs for a new story. Its drawings carry its tag, and the check says of it, word for word, what it says of the
    // story under plain keys.
    const two = await approvedStory(s, seeded.channelId);
    const tag = storyTag(two.projectId);
    const fourth = await finished('4 tagged keys, fix off', two, s.guarded);
    expect(JSON.stringify(fourth.spec.scenes)).toContain(`cast/props/tulip-bulb-${tag}.png`);
    expect(JSON.stringify(first.spec.scenes)).toContain('cast/props/tulip-bulb.png');
    expect(fourth.check).toEqual(first.check);
    expect(fourth.notes.map((n) => n.shown)).toEqual(first.notes.map((n) => n.shown));
    expect(fourth.said).toEqual(first.said);
    expect(JSON.stringify([fourth.check, fourth.notes.map((n) => n.shown), fourth.said])).not.toContain(tag);
    expect(fourth.report.checksPassed).toBe(counted(fourth.report).every((c) => c.ok));
    expect(sent(fourth)).not.toContain('SHOWN');

    // 5. The same story with the fix switched on (nothing in the product does: the render stage's own setting, here
    // only). The two shots go back once with the reason, which names the telescope by the story's own key; the
    // choreographer stages it; and the render's check finds nothing left to say.
    const fifth = await finished('5 tagged keys, fix on', two, s.fixing);
    const reason = `SHOWN: the shot must show brass telescope and it is never in the picture: put prop ${TELESCOPE}-${tag} on stage where the camera shows it`;
    const back = fifth.staging.filter((q) => q.user.includes('SHOWN: '));
    expect(back.length).toBeGreaterThan(0);
    for (const q of back) expect([...q.user.matchAll(/SHOWN: [^\n;]*/g)].map((m) => m[0])).toEqual([reason, reason]);
    expect(fifth.said[0]).toBe(first.said[0]);
    expect(fifth.said[1]).toMatch(/^Said and shown: \d shot\(s\) go back to be staged again for what they do not show alone/);
    expect(fifth.said).toHaveLength(2);
    // The round's own line names them as going back for this check, not for a staging rule they do not break.
    expect(fifth.progress.filter((l) => l.startsWith('Staging rules'))).toEqual(['Staging rules: 2 shot(s) break one before the render (SH001 shown, SH002 shown): re-staged with the reasons']);
    expect.soft(JSON.stringify(fifth.spec.scenes), 'the telescope on stage after the round').toContain(`cast/props/${TELESCOPE}-${tag}.png`);
    expect.soft(fifth.check, "the 'shown' check after the round").toMatchObject({ name: 'shown', ok: true });
    expect(fifth.report.checksPassed).toBe(counted(fifth.report).every((c) => c.ok));
  });
});
