import { pinProjectGuide } from '@docengine/channel';
import { EPISODE_JOB_TYPES, historyEconomicsGuide, type JobView, type ProjectDetailView, type ScriptView, type StoryView } from '@docengine/core';
import type { Prisma } from '@docengine/database';
import { JobRunner, PostgresJobQueue, ProjectService, createMockStageHandlers } from '@docengine/pipeline';
import { ALL_MOCK, MockAIProvider, createProviders } from '@docengine/providers';
import { createScriptStage } from '@docengine/script';
import { FakeScriptAI } from '@docengine/script/testing';
import { FAKE_INVALID, FAKE_VALID, seedFakeDossier } from '@docengine/story/testing';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import { FRAME_TASKS, cleanFrameFactCheck, frameMockFixtures, frameWriterOutput, framingBlock, queueFrameScriptJob, seedEpisodeFrame } from '../../../../test/fixtures/episode-frame.ts';
import { SAY_WHAT_PROFILE_V1 } from '../../../../test/fixtures/say-what-profile.ts';
import { tulipInput, useTestDatabase } from '../../../../test/helpers.ts';
import { scriptFix } from '../../../web/src/script-fix.ts';
import { storyFix } from '../../../web/src/story-fix.ts';
import { buildApp } from '../app.ts';
import { createContainer } from '../container.ts';
import { parseEnv } from '../env.ts';

/** The generic job route and the stages that start through their own routes. */

const db = useTestDatabase();

async function start(real: boolean) {
  const env = parseEnv({ DATABASE_URL: process.env.TEST_DATABASE_URL!, NODE_ENV: 'test', LOG_LEVEL: 'silent', WEB_DIST_DIR: '/nonexistent' });
  const ai = new FakeScriptAI();
  const c = createContainer(env, pino({ level: 'silent' }), { db, ...(real ? { providers: { ...createProviders(ALL_MOCK), ai } } : {}) });
  return { c, ai, app: await buildApp(c) };
}

describe('POST /api/projects/:id/jobs', () => {
  it('refuses a bare VOICE job when narration is real, pointing to the voice routes', async () => {
    const { c, app } = await start(true);
    try {
      expect(c.realStages).toContain('VOICE');
      const p = (await app.inject({ method: 'POST', url: '/api/projects', payload: tulipInput })).json<ProjectDetailView>();
      const res = await app.inject({ method: 'POST', url: `/api/projects/${p.id}/jobs`, payload: { type: 'VOICE' } });
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({ error: 'CONFLICT', message: 'Use POST /api/projects/:id/voice/runs to generate narration' });
      expect(await db.job.count({ where: { projectId: p.id } })).toBe(0);
    } finally {
      await app.close();
      await c.close();
    }
  });

  it("refuses an episode's jobs on any project: its Director starts them", async () => {
    const { c, app } = await start(false);
    try {
      const p = (await app.inject({ method: 'POST', url: '/api/projects', payload: tulipInput })).json<ProjectDetailView>();
      for (const type of EPISODE_JOB_TYPES) {
        const res = await app.inject({ method: 'POST', url: `/api/projects/${p.id}/jobs`, payload: { type } });
        expect(res.statusCode, type).toBe(409);
        expect(res.json()).toMatchObject({ error: 'CONFLICT', message: "An episode's jobs are started by its Director" });
      }
      expect(await db.job.count({ where: { projectId: p.id } })).toBe(0);
      expect((await db.project.findUniqueOrThrow({ where: { id: p.id }, select: { status: true } })).status).toBe('IDEA');
    } finally {
      await app.close();
      await c.close();
    }
  });

  it('leaves the placeholder VOICE stage to the pipeline when narration is MOCK', async () => {
    const { c, app } = await start(false);
    try {
      expect(c.realStages).not.toContain('VOICE');
      const p = (await app.inject({ method: 'POST', url: '/api/projects', payload: tulipInput })).json<ProjectDetailView>();
      const res = await app.inject({ method: 'POST', url: `/api/projects/${p.id}/jobs`, payload: { type: 'VOICE' } });
      expect(res.statusCode).toBe(409);
      expect(res.json().message).not.toMatch(/voice\/runs/);
    } finally {
      await app.close();
      await c.close();
    }
  });
});

describe('POST /api/projects', () => {
  const target = async (id: string) => {
    const p = await db.project.findUniqueOrThrow({ where: { id }, select: { targetMinutesMin: true, targetMinutesMax: true, targetMinutesExplicit: true } });
    return [p.targetMinutesMin, p.targetMinutesMax, p.targetMinutesExplicit] as const;
  };

  it('gives a project a target of its own only when the request names minutes: without, it follows its channel format', async () => {
    const { c, app } = await start(false);
    try {
      const create = async (payload: object) => {
        const res = await app.inject({ method: 'POST', url: '/api/projects', payload });
        expect(res.statusCode).toBe(201);
        return res.json<ProjectDetailView>();
      };
      const follows = await create(tulipInput);
      // The defaults, named in the request: a target of its own all the same.
      const own = await create({ ...tulipInput, targetMinutesMin: 10, targetMinutesMax: 15 });
      const half = await create({ ...tulipInput, targetMinutesMax: 12 });
      expect(await target(follows.id)).toEqual([10, 15, false]);
      expect(await target(own.id)).toEqual([10, 15, true]);
      expect(await target(half.id)).toEqual([10, 12, true]);

      // Bound to Say What?, whose stories run 4–7 minutes: only the project without minutes of its own follows its format.
      const guide = historyEconomicsGuide('2026-12-01T00:00:00.000Z');
      const json = (v: unknown) => v as Prisma.InputJsonValue;
      const channel = await db.channel.create({ data: { slug: 'say-what', name: 'Say What?' } });
      await db.channelStyleGuide.create({ data: { channelId: channel.id, version: 1, visualStyle: json(guide.visualStyle), captionStyle: json(guide.captionStyle), musicTone: json(guide.musicTone), pacing: json(guide.pacing), rules: json(guide.rules), scriptStyle: 'CURIOSITY_DOCUMENTARY', profile: json(SAY_WHAT_PROFILE_V1) } });
      for (const p of [follows, own, half]) {
        await db.project.update({ where: { id: p.id }, data: { channelId: channel.id } });
        await pinProjectGuide(db, p.id);
      }
      expect(await target(follows.id)).toEqual([4, 7, false]);
      expect(await target(own.id)).toEqual([10, 15, true]);
      expect(await target(half.id)).toEqual([10, 12, true]);

      // Minutes out of order are refused, as before.
      const bad = await app.inject({ method: 'POST', url: '/api/projects', payload: { ...tulipInput, targetMinutesMin: 20, targetMinutesMax: 5 } });
      expect(bad.statusCode).toBe(400);
    } finally {
      await app.close();
      await c.close();
    }
  });
});

/** KI-974: a step whose answers failed the studio's check goes on from its page, by the button the page offers first. */
describe('a failed check has a way on (the AI is a scripted MOCK)', () => {
  const post = async (app: FastifyInstance, url: string, payload: object) => {
    const res = await app.inject({ method: 'POST', url, payload });
    expect(res.statusCode, `${url}: ${res.body}`).toBe(202);
    return res.json<JobView>();
  };
  const projectOf = async (app: FastifyInstance, id: string) => (await app.inject({ method: 'GET', url: `/api/projects/${id}` })).json<ProjectDetailView>();
  /** What the story page offers first for the failed project, as it works it out. */
  const offered = async (app: FastifyInstance, id: string, type: 'STORY_MINING' | 'STORY_ARCHITECTURE') => {
    const p = await projectOf(app, id);
    const view = (await app.inject({ method: 'GET', url: `/api/projects/${id}/story` })).json<StoryView>();
    const job = p.jobs.find((j) => j.type === type && j.status === 'FAILED')!;
    return { p, job, fix: storyFix(p.failedFromStatus, job.error, view) };
  };
  const researched = async (app: FastifyInstance) => {
    const p = (await app.inject({ method: 'POST', url: '/api/projects', payload: tulipInput })).json<ProjectDetailView>();
    await db.project.update({ where: { id: p.id }, data: { status: 'RESEARCH_COMPLETE', phaseSeq: 2 } });
    await seedFakeDossier(db, p.id);
    return p.id;
  };

  it('stories that failed their check: Retry asks nothing new and fails again; the first button asks for new ones and goes on', async () => {
    const { c, ai, app } = await start(true);
    try {
      const id = await researched(app);
      ai.mineBatches = [FAKE_INVALID];
      const wish = 'Tell it from the night guard, not the thieves (test).';
      await post(app, `/api/projects/${id}/story/mine`, { notes: wish });
      await c.runner.drain();
      const first = await offered(app, id, 'STORY_MINING');
      expect(first.p).toMatchObject({ status: 'FAILED', failedFromStatus: 'STORY_MINING' });
      if (first.fix.main !== 'MINE_AGAIN') throw new Error(`offered ${first.fix.main}: ${first.job.error}`);

      // Today's Retry: the saved answers, checked again. No model is asked, and they fail again.
      const calls = JSON.stringify(ai.calls);
      await post(app, `/api/jobs/${first.job.id}/retry`, {});
      await c.runner.drain();
      expect(JSON.stringify(ai.calls)).toBe(calls);
      expect((await projectOf(app, id)).status).toBe('FAILED');

      // The page's first button: a new pass, told what the check found.
      const { fix } = await offered(app, id, 'STORY_MINING');
      if (fix.main !== 'MINE_AGAIN') throw new Error('unreachable');
      const asked = ai.calls['story.mine']!;
      ai.mineBatches = [[...FAKE_VALID, ...FAKE_INVALID]];
      const job = await post(app, `/api/projects/${id}/story/mine`, { notes: fix.brief.text });
      expect((await db.job.findUniqueOrThrow({ where: { id: job.id } })).input).toMatchObject({ notes: fix.brief.text });
      await c.runner.drain();
      expect(ai.calls['story.mine']).toBeGreaterThan(asked);
      expect(ai.prompts['story.mine']!.at(-1)).toContain(fix.findings[0]);
      // What the owner asked for in the search that failed is asked for again, once.
      expect(ai.prompts['story.mine']!.at(-1)!.split(wish)).toHaveLength(2);
      expect(await projectOf(app, id)).toMatchObject({ status: 'STORY_SELECTION', failedFromStatus: null });
    } finally {
      await app.close();
      await c.close();
    }
  });

  it('a structure that failed its check is corrected from its own draft', async () => {
    const { c, ai, app } = await start(true);
    try {
      const id = await researched(app);
      await post(app, `/api/projects/${id}/story/mine`, {});
      await c.runner.drain();
      const pack = await db.storyPack.findFirstOrThrow({ where: { projectId: id } });
      const titles = ['The Semper Augustus price', 'The ruin that never happened', 'Proefman in court', 'The tavern colleges', 'Striped tulips'];
      await db.storyCandidate.updateMany({ where: { packId: pack.id }, data: { selected: false } });
      await db.storyCandidate.updateMany({ where: { packId: pack.id, title: { in: titles } }, data: { selected: true } });
      ai.architectOptions = { allDocumented: true, secondsPerSequence: 150 };
      await post(app, `/api/projects/${id}/story/architecture`, {});
      await c.runner.drain();
      const { p, job, fix } = await offered(app, id, 'STORY_ARCHITECTURE');
      expect(p).toMatchObject({ status: 'FAILED', failedFromStatus: 'STORY_ARCHITECTING' });
      if (fix.main !== 'CORRECT') throw new Error(`offered ${fix.main}: ${job.error}`);
      expect(fix).toMatchObject({ baseVersion: 1, findings: [expect.stringMatching(/^Every beat is labelled and grounded: 1: /), expect.stringMatching(/^Uncertain history keeps its status: 1: /)] });

      await post(app, `/api/projects/${id}/story/architecture/revise`, { baseVersion: fix.baseVersion, brief: fix.brief.text, aspects: [] });
      await c.runner.drain();
      // The architect corrects that draft, told what failed: it does not build another from nothing.
      expect(ai.calls).toMatchObject({ 'story.architect': 1, 'story.revise': 1 });
      expect(ai.prompts['story.revise']![0]).toContain('Uncertain history keeps its status: 1: ');
      expect(await projectOf(app, id)).toMatchObject({ status: 'STORY_REVIEW', failedFromStatus: null });
      expect(await db.storyArchitecture.findMany({ where: { projectId: id }, orderBy: { version: 'asc' }, select: { version: true, status: true, qualityPassed: true } })).toEqual([
        { version: 1, status: expect.any(String), qualityPassed: false },
        { version: 2, status: 'IN_REVIEW', qualityPassed: true },
      ]);
    } finally {
      await app.close();
      await c.close();
    }
  });

  it('the presenter’s lines that failed a check are a new version after one press, then approved: what the page allows, the server takes', async () => {
    const { c, app } = await start(true);
    try {
      const frame = await seedEpisodeFrame(db, { stories: 2 });
      const id = frame.frameProjectId;
      // The episode's writer (scripted), on its own worker; the fact checker finds a critical fault in the bridge T1.
      const fixtures = frameMockFixtures(frame.stories);
      fixtures[FRAME_TASKS.factCheck] = {
        ...cleanFrameFactCheck(),
        issues: [{ ref: '3.1', severity: 'CRITICAL', kind: 'UNSUPPORTED_STATEMENT', note: 'No claim says so (test).' }],
      };
      const handlers = { ...createMockStageHandlers(), SCRIPT: createScriptStage() };
      const providers = { ...createProviders(ALL_MOCK), ai: new MockAIProvider(fixtures) };
      const runner = new JobRunner({ db, queue: new PostgresJobQueue(db), projects: new ProjectService({ db }), providers, handlers, retryBaseDelayMs: 0 });
      const view = async () => (await app.inject({ method: 'GET', url: `/api/projects/${id}/script` })).json<ScriptView>();
      await queueFrameScriptJob(db, frame);
      await runner.drain();
      // The sections a check names are an optional field of the saved report: written in here, as the checks will save it.
      const saved = await db.script.findFirstOrThrow({ where: { projectId: id, version: 1 } });
      const report = saved.qualityReport as { checks: { id: string; status: string }[] };
      const checks = report.checks.map((x) => (x.status === 'FAIL' ? { ...x, sections: [3] } : x));
      await db.script.update({ where: { id: saved.id }, data: { qualityReport: { ...report, checks } as Prisma.InputJsonValue } });

      const v1 = await view();
      expect(v1.script).toMatchObject({ version: 1, status: 'IN_REVIEW', qualityPassed: false });
      expect(v1.editorial.approve.allowed).toBe(false);
      const fix = scriptFix(v1.script!, v1.editorial);
      if (fix?.does !== 'REVISE') throw new Error(`offered ${fix?.does}`);
      expect(fix).toMatchObject({ sections: [3], factChecks: 0 });
      expect(fix.brief.text).toContain('No claim says so (test).');

      // One press: section 3 is written again, the others are copied.
      const t1 = frameWriterOutput(frame.stories).parts.find((x) => x.key === 'T1')!;
      fixtures[FRAME_TASKS.write] = { parts: [{ key: 'T1', blocks: [framingBlock('A town that trusted its clock, whichever way it ran.', 'thinking', 'front'), t1.blocks[1]!] }] };
      fixtures[FRAME_TASKS.factCheck] = cleanFrameFactCheck();
      await post(app, `/api/projects/${id}/script/revise`, { baseVersion: 1, sections: fix.sections, brief: fix.brief.text });
      await runner.drain();
      const v2 = await view();
      expect(v2.script).toMatchObject({ version: 2, status: 'IN_REVIEW', qualityPassed: true, origin: 'SECTIONS', revisionOfVersion: 1 });
      expect(scriptFix(v2.script!, v2.editorial)).toBeNull();
      const words = (v: ScriptView) => v.script!.sections.map((x) => x.blocks.map((b) => b.text));
      const [before, after] = [words(v1), words(v2)];
      expect(after[2]).not.toEqual(before[2]);
      expect(after.filter((_, i) => i !== 2)).toEqual(before.filter((_, i) => i !== 2));

      // What the page refuses, the server refuses; what it allows, the server takes.
      const allowed = Object.entries(v2.editorial).flatMap(([k, a]) => (a.allowed ? [k] : []));
      expect(allowed).toEqual(['revise', 'factCheck', 'approve']);
      const base = { baseVersion: 2 };
      const block = v2.script!.sections[0]!.blocks[0]!.id;
      expect((await app.inject({ method: 'PATCH', url: `/api/script-blocks/${block}`, payload: { text: 'Good evening.' } })).statusCode).toBe(409);
      for (const [path, payload] of [['script', {}], ['script/refine', base], ['script/narrate', base]] as const) {
        expect((await app.inject({ method: 'POST', url: `/api/projects/${id}/${path}`, payload })).statusCode, path).toBe(409);
      }
      // An episode that opens on its title: that line is code's, so a rewrite of it alone is refused, unpaid.
      const { content } = await db.script.findUniqueOrThrow({ where: { id: v2.script!.id } });
      const { episode, ...rest } = content as { episode: object };
      const opening = { style: 'TITLE_FLASH', title: 'Things that refused to behave', specifics: [] };
      const titled = { ...rest, episode: { ...episode, opening } } as Prisma.InputJsonValue;
      await db.script.update({ where: { id: v2.script!.id }, data: { content: titled } });
      const jobs = await db.job.count({ where: { projectId: id } });
      const alone = { ...base, sections: [1], brief: 'Say it louder (test).' };
      const refused = await app.inject({ method: 'POST', url: `/api/projects/${id}/script/revise`, payload: alone });
      expect(refused.statusCode).toBe(409);
      expect(refused.body).toContain('the episode’s title, read word for word');
      expect(await db.job.count({ where: { projectId: id } })).toBe(jobs);
      for (const [path, payload] of [['script/revise', { ...base, sections: [2], brief: 'A shorter hello (test).' }], ['script/fact-check', base]] as const) {
        const job = await post(app, `/api/projects/${id}/${path}`, payload);
        // Called off before it runs: the version goes back under review for the next one.
        await db.job.update({ where: { id: job.id }, data: { status: 'CANCELLED' } });
        await db.project.update({ where: { id }, data: { status: 'SCRIPT_REVIEW' } });
        await db.script.update({ where: { id: v2.script!.id }, data: { status: 'IN_REVIEW' } });
      }
      const approved = await app.inject({ method: 'POST', url: `/api/projects/${id}/approvals`, payload: { gate: 'SCRIPT', decision: 'APPROVED' } });
      expect(approved.statusCode, approved.body).toBe(201);
      expect(approved.json<ProjectDetailView>().status).toBe('SCRIPT_APPROVED');
    } finally {
      await app.close();
      await c.close();
    }
  });
});
