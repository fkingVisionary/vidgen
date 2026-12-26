import { QualityReport, ScriptContent } from '@docengine/core';
import { JobRunner, PostgresJobQueue, ProjectService, createMockStageHandlers } from '@docengine/pipeline';
import type { Prisma } from '@docengine/database';
import { ALL_MOCK, MockAIProvider, ProviderError, createProviders, type ObjectGenerationRequest, type ObjectGenerationResult, type ProviderSet } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { DIOCLETIAN, FRAME_TASKS, HANOI, KIPPER, PILOT_STORIES, cleanFrameFactCheck, frameMockFixtures, frameWriterOutput, framingBlock, queueFrameScriptJob, seedEpisodeFrame, storyBlock, type EpisodeFrameFixture, type FrameWriterOutput } from '../../../test/fixtures/episode-frame.ts';
import { useTestDatabase } from '../../../test/helpers.ts';
import { recheckForApproval } from './editing.ts';
import { FRAME_STYLE_OVERRIDE, TITLE_FLASH_STYLE_OVERRIDE } from './episode-prompts.ts';
import { EPISODE_SCRIPT_TASKS, framePrechecks, loadFrameVersion, renderFrameDraft } from './episode.ts';
import { createScriptStage } from './stage.ts';

const db = useTestDatabase();

/** The mock AI provider (scripted outputs per task), recording what each call was sent. Its fixtures may change between runs. */
class RecordingAI extends MockAIProvider {
  readonly requests: ObjectGenerationRequest<unknown>[] = [];
  constructor(readonly scripted: Record<string, unknown>) {
    super(scripted);
  }
  override async generateObject<T>(req: ObjectGenerationRequest<T>): Promise<ObjectGenerationResult<T>> {
    this.requests.push(req as ObjectGenerationRequest<unknown>);
    return super.generateObject(req);
  }
  prompts(task: string): string[] {
    return this.requests.filter((r) => r.task === task).map((r) => String(r.messages.at(-1)?.content ?? ''));
  }
}

function setup(fixtures: Record<string, unknown>) {
  const ai = new RecordingAI(fixtures);
  const providers: ProviderSet = { ...createProviders(ALL_MOCK), ai };
  const runner = new JobRunner({ db, queue: new PostgresJobQueue(db), projects: new ProjectService({ db }), providers, handlers: { ...createMockStageHandlers(), SCRIPT: createScriptStage() }, retryBaseDelayMs: 0 });
  return { ai, runner };
}

async function runJob(s: ReturnType<typeof setup>, frame: Parameters<typeof queueFrameScriptJob>[1], o: Parameters<typeof queueFrameScriptJob>[2] = {}) {
  const queued = await queueFrameScriptJob(db, frame, o);
  await s.runner.drain();
  return db.job.findUniqueOrThrow({ where: { id: queued.id } });
}

const statusOf = async (projectId: string) => (await db.project.findUniqueOrThrow({ where: { id: projectId } })).status;
const sectionsOf = (v: NonNullable<Awaited<ReturnType<typeof loadFrameVersion>>>) => v.draft.sections.map((s) => ({ seq: s.sequence, key: s.key, blocks: s.blocks }));

/** Every block's claims as the writer cited them, by the block key its part gives it ("3.2 S2:C001"). */
function citedByWriter(out: FrameWriterOutput, sections: Record<string, number>): string[] {
  return out.parts.flatMap((p) => p.blocks.flatMap((b, i) => b.claimKeys.map((k) => `${sections[p.key]}.${i + 1} ${k}`))).sort();
}

/** A version's scenes, narrations, blocks and claim links without row ids and timestamps: what "copied byte-identical" compares. */
async function snapshot(projectId: string, version: number) {
  const scenes = await db.scene.findMany({
    where: { script: { projectId, version } },
    orderBy: { sortOrder: 'asc' },
    include: { narrations: { include: { blocks: { orderBy: { sortOrder: 'asc' }, include: { claims: { select: { claimId: true } } } } } } },
  });
  const strip = (row: object, ...keys: string[]): Record<string, unknown> => Object.fromEntries(Object.entries(row).filter(([k]) => !['id', 'createdAt', 'updatedAt', ...keys].includes(k)));
  return scenes.map((scene) => ({
    scene: strip(scene, 'scriptId', 'narrations'),
    narrations: scene.narrations.map((n) => ({
      narration: strip(n, 'sceneId', 'blocks'),
      blocks: n.blocks.map((b): Record<string, unknown> => ({ ...strip(b, 'scriptId', 'narrationId', 'claims'), claims: b.claims.map((c) => c.claimId).sort() })),
    })),
  }));
}

const CUT_OFF = new ProviderError('fake-ai', 'episode-script: output truncated at max_tokens=32000 (test)', false);
const LIMIT = "The writer's answer was cut off at its length limit";
const ASKED_ONCE_MORE = `${LIMIT}: asked once more, with less thinking`;
const ASKED_STRAIGHT_AWAY = `${LIMIT} in an earlier attempt: asked with less thinking straight away`;

/** A mock writer (or repair) whose first answers are these failures, with the effort each ask of it was made at. */
function writerFailing(
  frame: EpisodeFrameFixture,
  failures: ProviderError[],
  task: string = FRAME_TASKS.write,
  more: Record<string, unknown> = {},
) {
  const s = setup({ ...frameMockFixtures(frame.stories), ...more });
  const answer = s.ai.generateObject.bind(s.ai);
  const efforts: unknown[] = [];
  s.ai.generateObject = async (req) => {
    if (req.task !== task) return answer(req);
    efforts.push(req.effort);
    const failure = failures[efforts.length - 1];
    if (failure) throw failure;
    return answer(req);
  };
  return { s, efforts };
}

/** What the activity log says of the writer's cut-off answers, in order. */
const cutOffLines = async (frame: EpisodeFrameFixture) => {
  const where = { projectId: frame.frameProjectId, message: { startsWith: LIMIT } };
  return (await db.projectEvent.findMany({ where, orderBy: { createdAt: 'asc' } })).map((e) => e.message);
};

describe('episode script writer (mock AI, real database)', () => {
  it("writes the frame on the frame project: parts as scenes 1..N in playback order, blocks linked to the stories' claims across projects, then review", async () => {
    const frame = await seedEpisodeFrame(db);
    const s = setup(frameMockFixtures(frame.stories));
    expect(FRAME_TASKS).toEqual(EPISODE_SCRIPT_TASKS);

    const job = await runJob(s, frame, { notes: 'Keep the intro short (test).' });
    expect(job.status, job.error ?? '').toBe('SUCCEEDED');
    expect(await statusOf(frame.frameProjectId)).toBe('SCRIPT_REVIEW');
    expect(s.ai.requests.map((r) => r.task)).toEqual([EPISODE_SCRIPT_TASKS.write, EPISODE_SCRIPT_TASKS.factCheck]);

    const v1 = (await loadFrameVersion(db, frame.frameProjectId, 1))!;
    expect(v1.row).toMatchObject({ status: 'IN_REVIEW', qualityPassed: true, storyId: null, jobId: job.id, notes: 'Keep the intro short (test).' });
    const report = QualityReport.parse(v1.row.qualityReport);
    expect(report.checks.filter((c) => c.status !== 'PASS')).toEqual([]);
    expect(report.checks.map((c) => c.id)).toEqual(['episode.parts', 'episode.words', 'episode.claim-keys', 'episode.spoilers', 'episode.framing-figures', 'episode.sourcing', 'episode.citations', 'episode.wording', 'episode.quotes', 'episode.interiority', 'episode.house-voice', 'episode.echo', 'episode.host-lines', 'episode.fact-check', 'episode.fact-checked', 'episode.narration']);

    // One scene per part, numbered 1..N in playback order and keyed by the part; one narration (the frame's master language); blocks "<seq>.<n>".
    const scenes = await db.scene.findMany({ where: { scriptId: v1.row.id }, orderBy: { sortOrder: 'asc' }, include: { narrations: { include: { blocks: { orderBy: { sortOrder: 'asc' } } } } } });
    expect(scenes.map((x) => [x.sequenceNumber, x.sceneKey, x.title])).toEqual([
      [1, 'COLD_OPEN', 'Cold open'],
      [2, 'INTRO', 'Introduction'],
      [3, 'T1', 'T1 (S1 → S2)'],
      [4, 'T2', 'T2 (S2 → S3)'],
      [5, 'CONCLUSION', 'Conclusion'],
    ]);
    expect(frame.sections).toEqual({ COLD_OPEN: 1, INTRO: 2, T1: 3, T2: 4, CONCLUSION: 5 });
    for (const scene of scenes) {
      expect(scene.narrations).toHaveLength(1);
      expect(scene.narrations[0]!.languageVersionId).toBe(frame.frameLanguageVersionId);
      const blocks = scene.narrations[0]!.blocks;
      expect(blocks.length).toBeGreaterThan(0);
      expect(blocks.map((b) => b.blockKey)).toEqual(blocks.map((_, i) => `${scene.sequenceNumber}.${i + 1}`));
    }
    // The presenter's direction is in the block's visual; the writer's visual intent is its note.
    const opener = scenes[0]!.narrations[0]!.blocks[0]!;
    expect(opener).toMatchObject({ infoClass: 'FRAMING', visual: { intent: 'NONE', presenter: { expression: 'thinking', pose: 'reading_question' } } });
    expect(scenes[1]!.narrations[0]!.blocks[0]!.visual).toMatchObject({ note: 'The channel title card', presenter: { expression: 'excited', pose: 'presenting' } });

    // Every claim link points at a story project's research claim, exactly as the writer cited it.
    const links = await db.scriptBlockClaim.findMany({ where: { block: { scriptId: v1.row.id } }, include: { block: { select: { blockKey: true } }, claim: { select: { claimKey: true, dossier: { select: { projectId: true } } } } } });
    const storyOf = new Map(frame.stories.map((x) => [x.projectId, x.key]));
    expect(links.map((l) => `${l.block.blockKey} ${storyOf.get(l.claim.dossier.projectId)}:${l.claim.claimKey}`).sort()).toEqual(citedByWriter(frameWriterOutput(frame.stories), frame.sections));
    expect(new Set(links.map((l) => l.claim.dossier.projectId))).toEqual(new Set(frame.stories.map((x) => x.projectId)));
    const s2 = frame.stories[1]!;
    const s2Tease = links.find((l) => l.block.blockKey.startsWith('1.') && l.claimId === s2.claimIds.C001);
    expect(s2Tease, "the cold open's S2 tease links to S2's own claim C001").toBeDefined();
    // The saved version reads back with the claims prefixed by story.
    expect(v1.draft.sections[0]!.blocks.flatMap((b) => b.claimKeys)).toEqual(['S1:C001', 'S1:C002', 'S2:C001', 'S3:C001', 'S3:C002']);

    // What the version was written for (§7.2), with the claim sets the gate's pre-checks read.
    const content = ScriptContent.parse(v1.row.content);
    expect(content.architecture).toBeNull();
    expect(content.episode).toEqual({
      episodeId: frame.episodeId,
      orderVersion: 1,
      parts: [
        { seq: 1, key: 'COLD_OPEN', words: { min: 75, max: 150, target: 113 }, aim: 113, ahead: ['S1', 'S2', 'S3'] },
        { seq: 2, key: 'INTRO', words: { min: 50, max: 100, target: 75 }, aim: 75, ahead: ['S1', 'S2', 'S3'] },
        { seq: 3, key: 'T1', words: { min: 12, max: 37, target: 25 }, aim: 25, ahead: ['S2', 'S3'] },
        { seq: 4, key: 'T2', words: { min: 12, max: 37, target: 25 }, aim: 25, ahead: ['S3'] },
        { seq: 5, key: 'CONCLUSION', words: { min: 112, max: 225, target: 169 }, aim: 169, ahead: [] },
      ],
      stories: frame.stories.map((x) => ({ key: x.key, projectId: x.projectId, scriptId: x.scriptId, scriptVersion: 1, voiceAssemblyId: x.voiceAssemblyId, cited: ['C001', 'C002', 'C003', 'C004', 'C005'], payoff: ['C005'], openers: ['C001', 'C002'] })),
      // The presenter's own words: the channel's and the presenter's names, the tagline, the theme, the logline, the titles.
      ownWords: [
        'Say What?',
        'That Actually Happened.',
        'The Say What? presenter',
        'the Say What? mascot',
        'retro television presenter',
        'Things that refused to behave',
        'three true stories of things that refused to behave, and of the people who lived with them.',
        ...frame.stories.map((x) => x.story.title),
      ],
      unchecked: [],
      // KI-999: kept, so the gate can look for it in the introduction and the sign-off again.
      tagline: 'That Actually Happened.',
    });
    expect(content.provenance).toMatchObject({ origin: 'DRAFT', baseVersion: null, sections: [1, 2, 3, 4, 5], brief: 'Keep the intro short (test).', requestedBy: 'editor', guide: { id: frame.channel.guideId, version: 1 } });
    expect(content.factCheck).toEqual({ verdict: cleanFrameFactCheck().verdict, issues: [] });
    expect(framePrechecks(v1.meta, sectionsOf(v1))).toEqual([]);
    expect(v1.row.stats).toMatchObject({ mode: 'DRAFT', problemsLeft: 0, repaired: false, frame: { episodeId: frame.episodeId, orderVersion: 1, tight: false } });

    // The writer saw each story's tease-able and payoff claims, and each part's budget.
    const prompt = s.ai.prompts(EPISODE_SCRIPT_TASKS.write)[0]!;
    expect(prompt).toContain('3. T1 — T1 (S1 → S2): 12–37 words, aim for about 25 (5–15 s)');
    expect(prompt).toContain('Payoff claims (cited in the last 20% of its narration): NEVER before S2 plays (COLD_OPEN, INTRO, T1); the conclusion may land them:\nS2:C005 [ESTABLISHED · HIGH]');
    expect(prompt).toMatch(/Tease-able claims[^\n]*\nS1:C001 \[ESTABLISHED · HIGH\][^\n]*\n(?:[^\n]*\n)*?S1:C003 \[PROBABLE · MEDIUM\]/);
    expect(prompt).toContain('Other claims its script cites');
    expect(prompt).toContain('Its own opening line (DOCUMENTED): "The keeper had gone, the island was empty, and the light kept turning."');
    expect(prompt).toContain("# The director's brief (answer it; it never overrides the evidence)\nKeep the intro short (test).");
    // KI-979: and each story's whole narration, once, to call back to.
    expect(prompt.split('Its whole narration, for callbacks only, never retell it').length - 1).toBe(3);
    // KI-999: the checker reads the same narrations, every block once with its class and claims, and each part's length.
    const checking = s.ai.prompts(EPISODE_SCRIPT_TASKS.factCheck)[0]!;
    expect(checking).toContain('- 3. T1: 12 to 37 words');
    expect(checking).toContain('a change that leaves a part outside it is refused: replace what you cut, do not only cut');
    expect(checking).toContain('only the frame may be changed');
    const told = checking.slice(checking.indexOf('# The stories in playback order'), checking.indexOf('# Evidence:'));
    expect([...told.matchAll(/^## (S\d) — /gm)].map((m) => m[1])).toEqual(['S1', 'S2', 'S3']);
    expect(told).toContain('(already heard in T2, CONCLUSION; still to come before that)');
    for (const story of frame.stories) {
      const own = told.split(/^## /m).find((x) => x.startsWith(`${story.key} — `))!;
      const saved = await db.scriptBlock.findMany({ where: { scriptId: story.scriptId } });
      expect(saved.length).toBeGreaterThan(3);
      for (const b of saved) expect([own.split(b.text).length - 1, own.includes(`[${b.blockKey} ${b.infoClass}`)], `${story.key} ${b.blockKey}`).toEqual([1, true]);
      expect(own).toContain(`${story.key}:C005`);
    }

    // The channel's style (a story's narration: no greeting, end on a turn) comes first; the parts' own jobs after it.
    const system = (task: string) => s.ai.requests.find((r) => r.task === task)!.system ?? '';
    const writer = system(EPISODE_SCRIPT_TASKS.write);
    expect(writer.indexOf("THE CHANNEL'S SCRIPT STYLE: CURIOSITY DOCUMENTARY")).toBeGreaterThan(0);
    expect(writer.endsWith(`\n\n${FRAME_STYLE_OVERRIDE}`)).toBe(true);
    expect(system(EPISODE_SCRIPT_TASKS.factCheck)).not.toContain(FRAME_STYLE_OVERRIDE);
  });

  it('the scripted frame passes every check for two to five stories (the fixture J builds its episodes with)', async () => {
    for (const stories of [2, 4, 5]) {
      const frame = await seedEpisodeFrame(db, { stories });
      const s = setup(frameMockFixtures(frame.stories));
      const job = await runJob(s, frame);
      expect(job.status, job.error ?? '').toBe('SUCCEEDED');
      const v1 = (await loadFrameVersion(db, frame.frameProjectId, 1))!;
      const report = QualityReport.parse(v1.row.qualityReport);
      expect(report.checks.filter((c) => c.status !== 'PASS').map((c) => `${c.id}: ${c.detail}`), `${stories} stories`).toEqual([]);
      expect(v1.row.stats, `${stories} stories`).toMatchObject({ repaired: false, problemsLeft: 0 });
      expect(s.ai.requests.map((r) => r.task)).toEqual([EPISODE_SCRIPT_TASKS.write, EPISODE_SCRIPT_TASKS.factCheck]);
    }
  });

  it('KI-999: slips of form cost no repair, and a spoiler the fact checker finds under its own name is kept and mended', async () => {
    const frame = await seedEpisodeFrame(db, { stories: 2 });
    const written = frameWriterOutput(frame.stories);
    const good = structuredClone(written);
    // The part's title for its key, claim keys in brackets, in small letters and two in one string.
    for (const p of written.parts) {
      if (p.key === 'INTRO') p.key = 'Intro';
      if (p.key === 'T1') p.key = 'T1 (S1 → S2)';
      for (const b of p.blocks) if (b.claimKeys.length) b.claimKeys = [`[${b.claimKeys.join(', ').toLowerCase()}]`];
    }
    // And a fact check that says SPOILER, as its prompt orders, and points at "block 2.2".
    const line = good.parts[1]!.blocks[1]!.text;
    const softer = line.replace('things that refused to behave', 'things that would not behave');
    expect(softer).not.toBe(line);
    const fact = {
      ...cleanFrameFactCheck('One line of the introduction gives too much away (test).'),
      issues: [{ ref: 'block 2.2', severity: 'CRITICAL', kind: 'SPOILER', note: 'It says what the stories share too plainly (test).' }],
      edits: [{ ref: 'block 2.2', reason: 'Say it another way (test).', text: softer, infoClass: null, claimKeys: null, beatIds: null }],
    };
    const s = setup({ [FRAME_TASKS.write]: written, [FRAME_TASKS.factCheck]: fact });
    const job = await runJob(s, frame);
    expect(job.status, job.error ?? '').toBe('SUCCEEDED');
    expect(s.ai.requests.map((r) => r.task)).toEqual([EPISODE_SCRIPT_TASKS.write, EPISODE_SCRIPT_TASKS.factCheck]);
    const v1 = (await loadFrameVersion(db, frame.frameProjectId, 1))!;
    expect(v1.row).toMatchObject({ qualityPassed: true, stats: { repaired: false, problemsLeft: 0 } });
    expect(v1.draft.sections.map((x) => x.blocks.map((b) => [...b.claimKeys].sort()))).toEqual(good.parts.map((p) => p.blocks.map((b) => [...b.claimKeys].sort())));
    expect(v1.draft.sections[1]!.blocks[1]!.text).toBe(softer);
    expect(ScriptContent.parse(v1.row.content).factCheck!.issues).toEqual([{ ref: '2.2', severity: 'CRITICAL', kind: 'SPOILER', note: 'It says what the stories share too plainly (test).', resolution: 'fixed by its own change (F1)' }]);
    // What code read is told with the report.
    const mends = QualityReport.parse(v1.row.qualityReport).normalizations;
    expect(mends.slice(0, 1)).toEqual([expect.stringMatching(/^Block 1\.\d: "\[s1:c\d+.*\]" is read as S1:C\d+/)]);
    expect(mends).toContain('The part "Intro" is read as INTRO');
    expect(mends).toContain('The part "T1 (S1 → S2)" is read as T1');
  });

  it('never lets a part spoil the payoff of a story still to come: a draft that does gets one repair, told the problem by section', async () => {
    const frame = await seedEpisodeFrame(db, { stories: 2 });
    const good = frameWriterOutput(frame.stories);
    const spoiled = structuredClone(good);
    spoiled.parts[0]!.blocks.splice(2, 0, storyBlock('S1', frame.stories[0]!.story.frame.landing));
    // The transition into S2 gives S2's ending away too; the one landing S1's ending (its own story played) does not.
    spoiled.parts[2]!.blocks.splice(1, 0, storyBlock('S2', { infoClass: 'DOCUMENTED', claimKeys: ['C005'], text: 'Maren Holt had stayed behind.' }));
    spoiled.parts[2]!.blocks.splice(0, 0, storyBlock('S1', { infoClass: 'DOCUMENTED', claimKeys: ['C005'], text: 'Anselm Brask confessed it.' }));
    const s = setup({ [FRAME_TASKS.write]: spoiled, [FRAME_TASKS.repair]: good, [FRAME_TASKS.factCheck]: cleanFrameFactCheck() });

    const job = await runJob(s, frame);
    expect(job.status, job.error ?? '').toBe('SUCCEEDED');
    const [repairPrompt, ...more] = s.ai.prompts(EPISODE_SCRIPT_TASKS.repair);
    expect(more).toEqual([]);
    expect(repairPrompt).toContain("- Section 1 (COLD_OPEN), block 1.3: cites S1:C005, S1's payoff (told in the last 20% of its narration), before the story plays: tease without giving it away [SPOILER]");
    expect(repairPrompt).toContain("- Section 3 (T1), block 3.3: cites S2:C005, S2's payoff (told in the last 20% of its narration), before the story plays: tease without giving it away [SPOILER]");
    expect(repairPrompt).not.toMatch(/block 3\.1: [^\n]*\[SPOILER\]/);
    expect(repairPrompt).toContain('# Your draft\n## 1. COLD_OPEN — Cold open');

    const v1 = (await loadFrameVersion(db, frame.frameProjectId, 1))!;
    expect(v1.row).toMatchObject({ qualityPassed: true, stats: { repaired: true, problemsLeft: 0 } });
    expect(v1.draft.sections[0]!.blocks.flatMap((b) => b.claimKeys)).not.toContain('S1:C005');
    expect(framePrechecks(v1.meta, sectionsOf(v1))).toEqual([]);
  });

  it('opens a title-flash episode (SW-033) on its title, written by code; an intro that names a story is sent back once with the reason', async () => {
    const frame = await seedEpisodeFrame(db, { titleFlash: true });
    const title = 'Things that refused to behave';
    const good = frameWriterOutput(frame.stories);
    // The writer is not asked for the cold open; one that writes it anyway is ignored. Its intro names S1's town and year.
    const spoiled = structuredClone(good);
    spoiled.parts[1]!.blocks.splice(2, 0, framingBlock('First stop: Veldmoor, where the town hall clock had other ideas.'));
    const repaired = { parts: good.parts.filter((p) => p.key !== 'COLD_OPEN') };
    const s = setup({ [FRAME_TASKS.write]: spoiled, [FRAME_TASKS.repair]: repaired, [FRAME_TASKS.factCheck]: cleanFrameFactCheck() });

    const job = await runJob(s, frame);
    expect(job.status, job.error ?? '').toBe('SUCCEEDED');
    expect(s.ai.requests.map((r) => r.task)).toEqual([EPISODE_SCRIPT_TASKS.write, EPISODE_SCRIPT_TASKS.repair, EPISODE_SCRIPT_TASKS.factCheck]);
    const system = (task: string) => s.ai.requests.find((r) => r.task === task)!.system ?? '';
    expect(system(EPISODE_SCRIPT_TASKS.write).endsWith(`\n\n${TITLE_FLASH_STYLE_OVERRIDE}`)).toBe(true);
    expect(system(EPISODE_SCRIPT_TASKS.write)).toContain('never the COLD_OPEN');
    expect(system(EPISODE_SCRIPT_TASKS.factCheck)).toContain('THIS EPISODE OPENS ON ITS TITLE.');
    const prompt = s.ai.prompts(EPISODE_SCRIPT_TASKS.write)[0]!;
    expect(prompt).toContain(`Title (the episode opens on it, read aloud): "${title}"`);
    expect(prompt).toContain(`1. COLD_OPEN — Title flash: "${title}", the title read aloud (3–5 s); written for you: do not write it`);
    expect(prompt).toContain("# What the INTRO never says (each story's names, figures and dates, from its script): the theme and the promise only\nS1: Anselm, Brask, Veldmoor, 41, 1892, march 1892\n");
    const [repairPrompt, ...more] = s.ai.prompts(EPISODE_SCRIPT_TASKS.repair);
    expect(more).toEqual([]);
    expect(repairPrompt).toContain('- Section 2 (INTRO), block 2.3: the intro says "Veldmoor" (S1): it gives the theme and the promise only, never a story\'s people, places, dates or figures (say what the stories share, not what is in them) [INTRO_SPOILER]');
    expect(repairPrompt).not.toContain('## 1. COLD_OPEN');

    const v1 = (await loadFrameVersion(db, frame.frameProjectId, 1))!;
    expect(v1.row).toMatchObject({ qualityPassed: true, stats: { repaired: true, problemsLeft: 0 } });
    const [cold, intro] = v1.draft.sections;
    expect(cold!.blocks.map((b) => [b.text, b.infoClass, b.claimKeys])).toEqual([[title, 'FRAMING', []]]);
    expect(intro!.blocks.map((b) => b.text).join(' ')).not.toContain('Veldmoor');
    expect(v1.meta.parts.slice(0, 2)).toEqual([
      { seq: 1, key: 'COLD_OPEN', words: { min: 7, max: 12, target: 10 }, aim: 10, ahead: ['S1', 'S2', 'S3'] },
      { seq: 2, key: 'INTRO', words: { min: 37, max: 62, target: 50 }, aim: 50, ahead: ['S1', 'S2', 'S3'] },
    ]);
    expect(v1.meta.opening).toMatchObject({ style: 'TITLE_FLASH', title });
    expect(QualityReport.parse(v1.row.qualityReport).checks.find((c) => c.id === 'episode.opening')).toMatchObject({ status: 'PASS' });
    expect(v1.meta.opening!.specifics.map((x) => x.story)).toEqual(['S1', 'S2', 'S3']);
    expect(v1.meta.opening!.specifics[0]).toEqual({ story: 'S1', names: ['anselm', 'brask', 'veldmoor'], figures: [41, 1892], dates: ['march 1892'] });
    expect(framePrechecks(v1.meta, sectionsOf(v1))).toEqual([]);
    // The gate's own check reads the opening from the version: a cold open edited away from the title is sent back.
    const edited = sectionsOf(v1).map((x) => (x.seq === 1 ? { ...x, blocks: [{ ...x.blocks[0]!, text: 'Welcome back!' }] } : x));
    expect(framePrechecks(v1.meta, edited).map((f) => [f.kind, f.section])).toEqual([['TITLE', 1]]);
  });

  it('KI-979: an intro that still gives a story away after its repair fails the report, under its own check and part', async () => {
    const frame = await seedEpisodeFrame(db, { titleFlash: true });
    const spoiled = frameWriterOutput(frame.stories);
    // An era said in words: no figure and no name, so the opening's own check is the only one that sees it.
    const line = spoiled.parts[1]!.blocks[1]!;
    line.text = line.text.replace('and the people who had to live with them', 'back in the nineteenth century');
    expect(line.text).toContain('nineteenth century');
    const s = setup({ [FRAME_TASKS.write]: spoiled, [FRAME_TASKS.repair]: spoiled, [FRAME_TASKS.factCheck]: cleanFrameFactCheck() });
    const job = await runJob(s, frame);
    expect(job.status, job.error ?? '').toBe('SUCCEEDED');
    expect(s.ai.prompts(EPISODE_SCRIPT_TASKS.repair)[0]).not.toContain('Its whole narration');
    const v1 = (await loadFrameVersion(db, frame.frameProjectId, 1))!;
    expect(v1.row.qualityPassed).toBe(false);
    const report = QualityReport.parse(v1.row.qualityReport);
    expect(report.passed).toBe(false);
    expect(report.checks.filter((c) => c.status === 'FAIL').map((c) => [c.id, c.sections])).toEqual([['episode.opening', [2]]]);
    // The gate's pre-check finds the same.
    expect(framePrechecks(v1.meta, sectionsOf(v1)).map((f) => [f.kind, f.section])).toEqual([['INTRO_SPOILER', 2]]);
  });

  it("KI-979: a writer's answer cut off at its limit is asked for once more with less thinking, and the script is saved", async () => {
    const frame = await seedEpisodeFrame(db, { stories: 2 });
    // Cut off both times: the job fails, as it did before, and a third answer is never bought.
    const twice = writerFailing(frame, [CUT_OFF, CUT_OFF]);
    const failed = await runJob(twice.s, frame);
    expect(failed).toMatchObject({ status: 'FAILED', attempts: 1, error: expect.stringContaining('output truncated') });
    expect(twice.efforts).toEqual(['high', 'medium']);
    expect(await loadFrameVersion(db, frame.frameProjectId, 1)).toBeNull();
    // "Try it again" goes on from what the job had saved: the full ask, cut off already, is not bought again.
    const again = await new ProjectService({ db }).retryJob(failed.id, 'editor');
    await twice.s.runner.drain();
    expect(await db.job.findUniqueOrThrow({ where: { id: again.id } })).toMatchObject({ status: 'SUCCEEDED', attempts: 1 });
    expect(twice.efforts).toEqual(['high', 'medium', 'medium']);
    expect((await loadFrameVersion(db, frame.frameProjectId, 1))!.row).toMatchObject({ qualityPassed: true });
    const once = writerFailing(frame, [CUT_OFF]);
    const job = await runJob(once.s, frame);
    expect(job.status, job.error ?? '').toBe('SUCCEEDED');
    expect(once.efforts).toEqual(['high', 'medium']);
    expect(await cutOffLines(frame)).toEqual([ASKED_ONCE_MORE, ASKED_STRAIGHT_AWAY, ASKED_ONCE_MORE]);
  });

  it('KI-979: a passing fault on the second ask does not buy the cut-off answer again', async () => {
    const frame = await seedEpisodeFrame(db, { stories: 2 });
    const busy = new ProviderError('fake-ai', 'overloaded (test)', true);
    const writer = writerFailing(frame, [CUT_OFF, busy, busy]);
    const job = await runJob(writer.s, frame);
    expect(job, job.error ?? '').toMatchObject({ status: 'SUCCEEDED', attempts: 3 });
    expect(writer.efforts).toEqual(['high', 'medium', 'medium', 'medium']);
    expect(await cutOffLines(frame)).toEqual([ASKED_ONCE_MORE, ASKED_STRAIGHT_AWAY, ASKED_STRAIGHT_AWAY]);
    // The repair keeps its own cut-off: the writer's answer stands, and the repair is asked in full first.
    const good = frameWriterOutput(frame.stories);
    const spoiled = structuredClone(good);
    spoiled.parts[0]!.blocks.find((b) => b.claimKeys.length)!.claimKeys.push('S2:C005');
    const answers = { [FRAME_TASKS.write]: spoiled, [FRAME_TASKS.repair]: good };
    const repair = writerFailing(frame, [CUT_OFF, busy], FRAME_TASKS.repair, answers);
    const mended = await runJob(repair.s, frame);
    expect(mended, mended.error ?? '').toMatchObject({ status: 'SUCCEEDED', attempts: 2 });
    expect(repair.efforts).toEqual(['high', 'medium', 'medium']);
    expect(repair.s.ai.prompts(FRAME_TASKS.write)).toHaveLength(1);
  });

  it("KI-979: the link straight into a story may cite a payoff claim the story opens on; the opening parts may not", async () => {
    const frame = await seedEpisodeFrame(db, { stories: 2 });
    const v0 = frameWriterOutput(frame.stories);
    const s = setup(frameMockFixtures(frame.stories));
    // S2 tells C001 in its last lines as well as its first, so it is a payoff claim the story opens on.
    const s2 = frame.stories[1]!;
    await db.scriptBlockClaim.create({ data: { blockId: s2.blockIds[s2.story.blocks.at(-1)!.key]!, claimId: s2.claimIds.C001! } });
    s.ai.scripted[FRAME_TASKS.write] = { parts: v0.parts.map((p) => (p.key === 'COLD_OPEN' ? { ...p, blocks: p.blocks.filter((b) => !b.claimKeys.includes('S2:C001')) } : p)) };
    const job = await runJob(s, frame);
    expect(job.status, job.error ?? '').toBe('SUCCEEDED');
    const v1 = (await loadFrameVersion(db, frame.frameProjectId, 1))!;
    expect(v1.meta.stories[1]).toMatchObject({ payoff: expect.arrayContaining(['C001', 'C005']), openers: expect.arrayContaining(['C001']) });
    expect(s.ai.prompts(EPISODE_SCRIPT_TASKS.write)[0]).toContain('S2 opens on S2:C001');
    // T1 cites S2:C001 and passes: no spoiler left, and none for the gate to send back.
    expect(v1.draft.sections[2]!.blocks.flatMap((b) => b.claimKeys)).toContain('S2:C001');
    expect(QualityReport.parse(v1.row.qualityReport).checks.find((c) => c.id === 'episode.spoilers')).toMatchObject({ status: 'PASS' });
    expect(framePrechecks(v1.meta, sectionsOf(v1)).filter((f) => f.kind === 'SPOILER')).toEqual([]);
    // The same claim in the introduction gives the story away: refused, as before.
    const early = sectionsOf(v1).map((x) => (x.seq === 2 ? { ...x, blocks: [{ ...x.blocks[0]!, claimKeys: ['S2:C001'] }] } : x));
    expect(framePrechecks(v1.meta, early).filter((f) => f.kind === 'SPOILER').map((f) => f.section)).toEqual([2]);
  });

  it("writes the pilot's frame under a money theme (SW-033): the title flash, an intro of about 20 seconds that names no story, the transitions and the conclusion", async () => {
    const frame = await seedEpisodeFrame(db, {
      titleFlash: true,
      storySet: PILOT_STORIES,
      theme: { theme: 'Money that stopped working', themeKey: 'money-that-stopped-working', logline: 'Three times someone in charge tried to fix money with a rule, and the rule fought back.' },
    });
    const intro = [
      "Hi, I'm your host, and this is Say What? That Actually Happened.",
      'Today is about money that stopped working: three times, someone in charge tried to fix a problem with a simple rule, and the rule fought back.',
      "Each one made perfect sense on paper. Here's the first.",
    ];
    const writer: FrameWriterOutput = {
      parts: [
        { key: 'INTRO', blocks: [framingBlock(intro[0]!, 'excited', 'presenting', 'The channel title card'), framingBlock(intro[1]!, 'thinking', 'presenting'), framingBlock(intro[2]!, 'excited', 'presenting')] },
        { key: 'T1', blocks: [framingBlock(HANOI.frame.afterglow.text, 'thinking', 'front'), storyBlock('S2', DIOCLETIAN.frame.hook, 'investigating', 'presenting')] },
        { key: 'T2', blocks: [framingBlock(DIOCLETIAN.frame.afterglow.text, 'thinking', 'front'), storyBlock('S3', KIPPER.frame.hook, 'investigating', 'presenting')] },
        {
          key: 'CONCLUSION',
          blocks: [
            framingBlock('So what do a rat bounty, a price list and a pocketful of shrinking coins have in common? Each time, the people in charge tried to fix money with a rule, and the people with the money found a way around it.', 'thinking', 'front'),
            storyBlock('S1', HANOI.frame.landing, 'shocked', 'shocked'),
            storyBlock('S2', DIOCLETIAN.frame.landing, 'shocked', 'shocked'),
            storyBlock('S3', KIPPER.frame.landing, 'shocked', 'shocked'),
            storyBlock('S1', { infoClass: 'UNCERTAIN', claimKeys: ['C004'], text: 'And one last thing. In Hanoi, the story goes that the rat catchers became rich men. No record shows it.' }, 'skeptical', 'shrug_laugh'),
            framingBlock('That is all from me for today. The next time someone promises a simple rule for money, remember these three. That Actually Happened.', 'excited', 'presenting', 'The channel end card'),
          ],
        },
      ],
    };
    const s = setup({ [FRAME_TASKS.write]: writer, [FRAME_TASKS.factCheck]: cleanFrameFactCheck() });
    const job = await runJob(s, frame);
    expect(job.status, job.error ?? '').toBe('SUCCEEDED');
    // No repair: every check passed the first draft.
    expect(s.ai.requests.map((r) => r.task)).toEqual([EPISODE_SCRIPT_TASKS.write, EPISODE_SCRIPT_TASKS.factCheck]);
    const v1 = (await loadFrameVersion(db, frame.frameProjectId, 1))!;
    const report = QualityReport.parse(v1.row.qualityReport);
    expect(report.checks.filter((c) => c.status !== 'PASS').map((c) => `${c.id}: ${c.detail}`)).toEqual([]);
    expect(v1.row).toMatchObject({ qualityPassed: true, stats: { repaired: false, problemsLeft: 0 } });
    expect(framePrechecks(v1.meta, sectionsOf(v1))).toEqual([]);

    const [cold, spoken] = v1.draft.sections;
    expect(cold!.blocks.map((b) => b.text)).toEqual(['Money that stopped working']);
    expect(spoken!.blocks.map((b) => b.text)).toEqual(intro);
    // About 20 seconds at 150 words a minute (the INTRO's budget is 37–62 words).
    const words = intro.join(' ').split(/\s+/).length;
    expect(words).toBeGreaterThanOrEqual(45);
    expect(words).toBeLessThanOrEqual(55);
    // What the intro never says, read from the stories' scripts.
    expect(v1.meta.opening!.specifics.map((x) => [x.story, x.names])).toEqual([
      ['S1', ['french', 'hanoi']],
      ['S2', ['diocletian', 'lactantius', 'roman']],
      ['S3', ['augsburg', 'empire', 'holy', 'kipper', 'reichstaler', 'roman', 'wipper']],
    ]);
    expect(renderFrameDraft(v1.draft.sections)).toContain('## 1. COLD_OPEN');
  });

  it('keeps the draft when the repair is worse, and the gate reports what is left', async () => {
    const frame = await seedEpisodeFrame(db, { stories: 2 });
    const good = frameWriterOutput(frame.stories);
    const spoiled = structuredClone(good);
    spoiled.parts[0]!.blocks.splice(2, 0, storyBlock('S1', frame.stories[0]!.story.frame.landing));
    const worse = structuredClone(spoiled);
    worse.parts[1]!.blocks.push(framingBlock('It all began in 1892, and I counted 41 days.'));
    worse.parts[2]!.blocks[1]!.claimKeys = ['S2:C099'];
    const s = setup({ [FRAME_TASKS.write]: spoiled, [FRAME_TASKS.repair]: worse, [FRAME_TASKS.factCheck]: cleanFrameFactCheck() });

    const job = await runJob(s, frame);
    expect(job.status, job.error ?? '').toBe('SUCCEEDED');
    expect(await statusOf(frame.frameProjectId)).toBe('SCRIPT_REVIEW');
    const v1 = (await loadFrameVersion(db, frame.frameProjectId, 1))!;
    expect(v1.row).toMatchObject({ qualityPassed: false, stats: { repaired: false, problemsLeft: 1 } });
    const report = QualityReport.parse(v1.row.qualityReport);
    expect(report.checks.filter((c) => c.status === 'FAIL').map((c) => c.id)).toEqual(['episode.spoilers']);
    expect(framePrechecks(v1.meta, sectionsOf(v1)).map((f) => [f.kind, f.section, f.ref])).toEqual([['SPOILER', 1, '1.3']]);
  });

  it('keeps the repair part by part: never a part it dropped, though it counts fewer problems in all', async () => {
    const frame = await seedEpisodeFrame(db, { stories: 2 });
    const good = frameWriterOutput(frame.stories);
    const drafted = structuredClone(good);
    drafted.parts[0]!.blocks.splice(2, 0, storyBlock('S1', frame.stories[0]!.story.frame.landing));
    // Two names no cited claim gives, in T1.
    drafted.parts[2]!.blocks = [
      framingBlock('Someone stayed when Pieter Graanhout had gone.', 'thinking', 'front'),
      storyBlock('S2', { infoClass: 'DOCUMENTED', claimKeys: ['C001', 'C002'], text: 'On Saltrock, Anna Visser and the fishermen logged the lighthouse beam turning on time, every night, after the keeper had left the island.' }),
    ];
    // The repair fixes the cold open and drops T1: two problems (a missing part, its budget) against the draft's three.
    const repair = { parts: good.parts.filter((p) => p.key !== 'T1') };
    const s = setup({ [FRAME_TASKS.write]: drafted, [FRAME_TASKS.repair]: repair, [FRAME_TASKS.factCheck]: cleanFrameFactCheck() });

    const job = await runJob(s, frame);
    expect(job.status, job.error ?? '').toBe('SUCCEEDED');
    const v1 = (await loadFrameVersion(db, frame.frameProjectId, 1))!;
    const texts = (seq: number) => v1.draft.sections.find((x) => x.sequence === seq)!.blocks.map((b) => b.text);
    expect(texts(1)).toEqual(good.parts[0]!.blocks.map((b) => b.text));
    expect(texts(3)).toEqual(drafted.parts[2]!.blocks.map((b) => b.text));
    expect(v1.row).toMatchObject({ qualityPassed: false, stats: { repaired: true, repairedParts: [1], problemsLeft: 2 } });
    expect(QualityReport.parse(v1.row.qualityReport).checks.filter((c) => c.status === 'FAIL').map((c) => c.id)).toEqual(['episode.sourcing']);
  });

  it('a repair that cannot run (a permanent provider error) keeps the paid draft, and the gate reports its problems', async () => {
    const frame = await seedEpisodeFrame(db, { stories: 2 });
    const spoiled = frameWriterOutput(frame.stories);
    spoiled.parts[0]!.blocks.splice(2, 0, storyBlock('S1', frame.stories[0]!.story.frame.landing));
    // No repair fixture: the mock provider refuses the call with a permanent error.
    const s = setup({ [FRAME_TASKS.write]: spoiled, [FRAME_TASKS.factCheck]: cleanFrameFactCheck() });

    const job = await runJob(s, frame);
    expect(job.status, job.error ?? '').toBe('SUCCEEDED');
    expect(s.ai.requests.map((r) => r.task)).toEqual([EPISODE_SCRIPT_TASKS.write, EPISODE_SCRIPT_TASKS.repair, EPISODE_SCRIPT_TASKS.factCheck]);
    const v1 = (await loadFrameVersion(db, frame.frameProjectId, 1))!;
    expect(v1.row).toMatchObject({ status: 'IN_REVIEW', qualityPassed: false, stats: { repaired: false, repairedParts: [], problemsLeft: 1 } });
    expect((v1.row.stats as { notes: string[] }).notes).toEqual([expect.stringMatching(/^Repair unavailable: .*No MOCK fixture registered.*\(the writer's draft is kept, with its 1 problem\(s\)\)$/)]);
    expect(v1.draft.sections[0]!.blocks.map((b) => b.text)).toEqual(spoiled.parts[0]!.blocks.map((b) => b.text));
    expect(QualityReport.parse(v1.row.qualityReport).checks.filter((c) => c.status === 'FAIL').map((c) => c.id)).toEqual(['episode.spoilers']);
  });

  it("fact-checks the frame against the union of the stories' evidence: a kept edit fixes its issue, an edit that would spoil a payoff is rejected", async () => {
    const frame = await seedEpisodeFrame(db, { stories: 2 });
    const fixtures = frameMockFixtures(frame.stories);
    const s1Tease = 'In March 1892, the town hall clock of Veldmoor started running backwards, and for forty-one days the whole town set its watches by it.';
    const s2Tease = 'In the winter of 1911, the Saltrock lighthouse kept shining for nineteen nights after its keeper had left the island.';
    const hedged = 'In March 1892, after a repair, the town hall clock of Veldmoor started running backwards, and for forty-one days the whole town set its watches by it.';
    fixtures[FRAME_TASKS.factCheck] = {
      verdict: 'Two issues (test).',
      issues: [
        { ref: '1.2', severity: 'MAJOR', kind: 'UNSUPPORTED_STATEMENT', note: 'The record says it began after a repair (test).' },
        { ref: '1.3', severity: 'CRITICAL', kind: 'UNSUPPORTED_STATEMENT', note: 'Who kept the lamp is the story (test).' },
      ],
      edits: [
        { ref: '1.2', reason: 'test', text: hedged, infoClass: null, claimKeys: null, beatIds: null },
        { ref: '1.3', reason: 'test', text: 'In the winter of 1911, the Saltrock lighthouse kept shining because Maren Holt had stayed behind.', infoClass: null, claimKeys: ['S2:C001', 'S2:C005'], beatIds: null },
      ],
      removals: [],
      insertions: [],
    };
    const s = setup(fixtures);
    const job = await runJob(s, frame);
    expect(job.status, job.error ?? '').toBe('SUCCEEDED');
    // The checks never stop a version reaching review: what they find stops its approval.
    expect(await statusOf(frame.frameProjectId)).toBe('SCRIPT_REVIEW');

    const v1 = (await loadFrameVersion(db, frame.frameProjectId, 1))!;
    expect(v1.draft.sections[0]!.blocks.map((b) => [b.key, b.text])).toEqual(expect.arrayContaining([['1.2', hedged], ['1.3', s2Tease]]));
    const content = ScriptContent.parse(v1.row.content);
    expect(content.reviewChanges?.map((c) => [c.id, c.ref, c.status])).toEqual([
      ['F1', '1.2', 'ACCEPTED'],
      ['F2', '1.3', 'REJECTED'],
    ]);
    expect(content.reviewChanges?.[1]?.rejectionReason).toContain('[SPOILER]');
    expect(content.factCheck?.issues).toEqual([
      { ref: '1.2', severity: 'MAJOR', kind: 'UNSUPPORTED_STATEMENT', note: 'The record says it began after a repair (test).', resolution: 'fixed by its own change (F1)' },
      { ref: '1.3', severity: 'CRITICAL', kind: 'UNSUPPORTED_STATEMENT', note: 'Who kept the lamp is the story (test).', resolution: expect.stringMatching(/^open: its change F2 was rejected — Adds a problem the checks find/), checkedText: s2Tease },
    ]);
    const report = QualityReport.parse(v1.row.qualityReport);
    expect(report.checks.filter((c) => c.status !== 'PASS').map((c) => [c.id, c.status])).toEqual([['episode.fact-check', 'FAIL']]);
    expect(v1.row.qualityPassed).toBe(false);
    expect(v1.row.stats).toMatchObject({ notes: ['Fact checker: 1 of 2 change(s) kept, 1 rejected, 0 skipped'] });
    // The edited block keeps its claim links to story S1's research claims.
    const edited = await db.scriptBlock.findFirstOrThrow({ where: { scriptId: v1.row.id, blockKey: '1.2' }, include: { claims: true } });
    expect(edited.claims.map((c) => c.claimId).sort()).toEqual([frame.stories[0]!.claimIds.C001, frame.stories[0]!.claimIds.C002].sort());
    expect(edited.generatedText).toBe(hedged);
    // The fact checker saw the claims the frame cites, with their verdicts and verified quotations.
    const prompt = s.ai.prompts(EPISODE_SCRIPT_TASKS.factCheck)[0]!;
    expect(prompt).toContain('# Evidence: the 7 claims the frame cites, with their verdicts');
    expect(prompt).toContain('S1:C001 [ESTABLISHED · HIGH] In March 1892 the town hall clock of Veldmoor began to run backwards after a repair.\n   evidence: "the hands of the town hall clock were seen to turn backwards"');
    expect(prompt).toContain(`[1.2 DOCUMENTED · S1:C001, S1:C002 · investigating/investigating] ${s1Tease}`);

    // A revision of T1 alone copies the cold open, and with it the open CRITICAL issue: carried to v2, which fails until
    // it is dealt with, though v2's own fact check (of T1) finds nothing.
    fixtures[FRAME_TASKS.write] = {
      parts: [{ key: 'T1', blocks: [framingBlock('A town that trusted its clock, whichever way it ran.', 'thinking', 'front'), storyBlock('S2', { infoClass: 'DOCUMENTED', claimKeys: ['C002'], text: 'On Saltrock, the fishermen logged the beam turning on schedule, every night.' })] }],
    };
    fixtures[FRAME_TASKS.factCheck] = cleanFrameFactCheck();
    const revised = await runJob(s, frame, { notes: 'A warmer bridge (test).', revise: { baseVersion: 1, sections: [3] } });
    expect(revised.status, revised.error ?? '').toBe('SUCCEEDED');
    const v2 = (await loadFrameVersion(db, frame.frameProjectId, 2))!;
    const c2 = ScriptContent.parse(v2.row.content);
    expect(c2.factCheck?.issues).toEqual([]);
    expect(c2.carriedFactIssues).toEqual([expect.objectContaining({ ref: '1.3', severity: 'CRITICAL', kind: 'UNSUPPORTED_STATEMENT', note: 'Who kept the lamp is the story (test).' })]);
    expect(c2.carriedFactIssues?.[0]?.resolution).toMatch(/^open/);
    expect(v2.draft.sections[0]!.blocks.map((b) => b.text)).toEqual(v1.draft.sections[0]!.blocks.map((b) => b.text));
    expect(v2.row.qualityPassed).toBe(false);
    expect(QualityReport.parse(v2.row.qualityReport).checks.filter((c) => c.status !== 'PASS').map((c) => [c.id, c.status])).toEqual([['episode.fact-check', 'FAIL']]);
  });

  it('revising section 4 rewrites that transition alone: the other parts are copied byte-identical, claim links included', async () => {
    const frame = await seedEpisodeFrame(db);
    const fixtures = frameMockFixtures(frame.stories);
    const s = setup(fixtures);
    expect((await runJob(s, frame)).status).toBe('SUCCEEDED');

    const s3 = frame.stories[2]!;
    const newT2 = [framingBlock('Someone stayed when everybody else had gone, and kept faith with a lamp.', 'thinking', 'front'), storyBlock('S3', { infoClass: 'DOCUMENTED', claimKeys: ['C001'], text: 'Meanwhile, in 1934, the Orlen savings bank kept a very different keeper: a parrot called Admiral.' })];
    fixtures[FRAME_TASKS.write] = { parts: [{ key: 'T2', blocks: newT2 }] };
    const job = await runJob(s, frame, { notes: 'Make the second bridge warmer (test).', revise: { baseVersion: 1, sections: [4] } });
    expect(job.status, job.error ?? '').toBe('SUCCEEDED');
    expect(await statusOf(frame.frameProjectId)).toBe('SCRIPT_REVIEW');

    const [before, after] = [await snapshot(frame.frameProjectId, 1), await snapshot(frame.frameProjectId, 2)];
    expect(after.map((x) => x.scene.sequenceNumber)).toEqual([1, 2, 3, 4, 5]);
    for (const i of [0, 1, 2, 4]) expect(after[i], `section ${i + 1}`).toEqual(before[i]);
    expect(after[3]).not.toEqual(before[3]);
    const t2 = after[3]!.narrations[0]!.blocks;
    expect(t2.map((b) => [b['blockKey'], b['text'], b['infoClass'], b['claims']])).toEqual([
      ['4.1', 'Someone stayed when everybody else had gone, and kept faith with a lamp.', 'FRAMING', []],
      ['4.2', 'Meanwhile, in 1934, the Orlen savings bank kept a very different keeper: a parrot called Admiral.', 'DOCUMENTED', [s3.claimIds.C001]],
    ]);
    // A copied block keeps its claims across projects (claims of S1, S2 and S3 in the cold open).
    expect(after[0]!.narrations[0]!.blocks.flatMap((b) => b['claims'] as string[]).length).toBeGreaterThan(3);

    const [v1, v2] = [(await loadFrameVersion(db, frame.frameProjectId, 1))!, (await loadFrameVersion(db, frame.frameProjectId, 2))!];
    expect(v1.row.status).toBe('SUPERSEDED');
    expect(v2.row).toMatchObject({ status: 'IN_REVIEW', qualityPassed: true, revisionOfId: v1.row.id, notes: 'Make the second bridge warmer (test).' });
    const content = ScriptContent.parse(v2.row.content);
    expect(content.provenance).toMatchObject({ origin: 'SECTIONS', baseVersion: 1, baseId: v1.row.id, sections: [4], brief: 'Make the second bridge warmer (test).' });
    expect(content.episode).toEqual(ScriptContent.parse(v1.row.content).episode);
    expect(content.carriedFactIssues).toEqual([]);

    // The writer was asked for section 4 alone, with the frame as it stands; the fact check, for section 4 alone.
    const prompt = s.ai.prompts(EPISODE_SCRIPT_TASKS.write)[1]!;
    expect(prompt).toContain('WRITE 4. T2 — T2 (S2 → S3)');
    expect(prompt).toContain('keep  1. COLD_OPEN — Cold open');
    expect(prompt).toContain('# Rewrite section 4 (T2) and return only that part');
    expect(prompt).toContain('# The frame as it stands (v1): the parts you do not rewrite stay word for word as they are');
    expect(s.ai.prompts(EPISODE_SCRIPT_TASKS.factCheck)[1]).toContain('# The frame script — check only section 4; the others are shown for context');
  });

  it('fails closed when the fact check does not answer: every part it was to cover stays unchecked, and the SCRIPT gate refuses the approval', async () => {
    const frame = await seedEpisodeFrame(db);
    const fixtures = frameMockFixtures(frame.stories);
    delete fixtures[FRAME_TASKS.factCheck];
    const s = setup(fixtures);
    const job = await runJob(s, frame);
    expect(job.status, job.error ?? '').toBe('SUCCEEDED');
    expect(await statusOf(frame.frameProjectId)).toBe('SCRIPT_REVIEW');

    const v1 = (await loadFrameVersion(db, frame.frameProjectId, 1))!;
    expect(v1.row.qualityPassed).toBe(false);
    expect(v1.meta.unchecked).toEqual([1, 2, 3, 4, 5]);
    expect(v1.row.stats).toMatchObject({ factChecked: [], unchecked: [1, 2, 3, 4, 5], notes: [expect.stringMatching(/^Fact check unavailable: .*No MOCK fixture registered .* \(sections 1, 2, 3, 4, 5 unchecked\)$/)] });
    const report = QualityReport.parse(v1.row.qualityReport);
    // Its own check, which a fact check alone settles (A6 routes it there), not the open-issue fact check.
    expect(report.checks.filter((c) => c.status !== 'PASS').map((c) => [c.id, c.status])).toEqual([['episode.fact-checked', 'FAIL']]);
    expect(report.checks.find((c) => c.id === 'episode.fact-checked')!.detail).toMatch(/: sections 1, 2, 3, 4, 5 unchecked: approval waits until a fact check of this version answers/);
    expect(framePrechecks(v1.meta, sectionsOf(v1)).map((f) => [f.kind, f.section])).toEqual([1, 2, 3, 4, 5].map((n) => ['UNCHECKED', n]));

    const service = new ProjectService({ db, scriptRecheck: recheckForApproval });
    await expect(service.recordApproval(frame.frameProjectId, { gate: 'SCRIPT', decision: 'APPROVED' }, 'director')).rejects.toThrow(/^Script v1 has blocking quality findings \(Every part covered by a fact check that answered\)/);
    expect(await statusOf(frame.frameProjectId)).toBe('SCRIPT_REVIEW');
    expect((await loadFrameVersion(db, frame.frameProjectId, 1))!.row.status).toBe('IN_REVIEW');
  });

  it('an AI account out of credit at the fact check stops the job: no version is saved without it (KI-967)', async () => {
    const frame = await seedEpisodeFrame(db);
    const s = setup(frameMockFixtures(frame.stories));
    const answer = s.ai.generateObject.bind(s.ai);
    s.ai.generateObject = async (req) => {
      if (req.task === FRAME_TASKS.factCheck) throw new ProviderError('fake-ai', 'no credit left (test)', false, { status: 402 });
      return answer(req);
    };
    expect(await runJob(s, frame)).toMatchObject({ status: 'FAILED', attempts: 1, error: expect.stringContaining('no credit left (test)') });
    expect(await loadFrameVersion(db, frame.frameProjectId, 1)).toBeNull();
  });

  it("a revision's fact check covers the base's unchecked parts too: unavailable again, they stay unchecked; answering, it covers parts 1–5, corrects one, and the version passes", async () => {
    const frame = await seedEpisodeFrame(db);
    const fixtures = frameMockFixtures(frame.stories);
    const clean = fixtures[FRAME_TASKS.factCheck];
    delete fixtures[FRAME_TASKS.factCheck];
    const s = setup(fixtures);
    expect((await runJob(s, frame)).status).toBe('SUCCEEDED');
    expect((await loadFrameVersion(db, frame.frameProjectId, 1))!.meta.unchecked).toEqual([1, 2, 3, 4, 5]);

    // Section 4 rewritten, and the fact check unavailable again: what v1 left unchecked stays so, with section 4.
    const newT2 = [framingBlock('Someone stayed when everybody else had gone, and kept faith with a lamp.', 'thinking', 'front'), storyBlock('S3', { infoClass: 'DOCUMENTED', claimKeys: ['C001'], text: 'Meanwhile, in 1934, the Orlen savings bank kept a very different keeper: a parrot called Admiral.' })];
    fixtures[FRAME_TASKS.write] = { parts: [{ key: 'T2', blocks: newT2 }] };
    let job = await runJob(s, frame, { notes: 'Make the second bridge warmer (test).', revise: { baseVersion: 1, sections: [4] } });
    expect(job.status, job.error ?? '').toBe('SUCCEEDED');
    const v2 = (await loadFrameVersion(db, frame.frameProjectId, 2))!;
    expect(v2.row.qualityPassed).toBe(false);
    expect(v2.meta.unchecked).toEqual([1, 2, 3, 4, 5]);
    expect(v2.row.stats).toMatchObject({ mode: 'SECTIONS', factChecked: [], unchecked: [1, 2, 3, 4, 5] });
    expect(QualityReport.parse(v2.row.qualityReport).checks.find((c) => c.id === 'episode.fact-checked')).toMatchObject({ status: 'FAIL', metric: 5 });

    // Section 4 rewritten again, and the fact check answers: it covers every part v2 left unchecked, and its
    // correction in section 1 (a part this run did not write) is kept.
    const hedged = 'In March 1892, after a repair, the town hall clock of Veldmoor started running backwards, and for forty-one days the whole town set its watches by it.';
    fixtures[FRAME_TASKS.factCheck] = {
      ...(clean as object),
      issues: [{ ref: '1.2', severity: 'MAJOR', kind: 'UNSUPPORTED_STATEMENT', note: 'The record says it began after a repair (test).' }],
      edits: [{ ref: '1.2', reason: 'test', text: hedged, infoClass: null, claimKeys: null, beatIds: null }],
    };
    job = await runJob(s, frame, { notes: 'Warmer still (test).', revise: { baseVersion: 2, sections: [4] } });
    expect(job.status, job.error ?? '').toBe('SUCCEEDED');
    const v3 = (await loadFrameVersion(db, frame.frameProjectId, 3))!;
    expect(v3.row.stats).toMatchObject({ mode: 'SECTIONS', factChecked: [1, 2, 3, 4, 5], unchecked: [] });
    expect(v3.meta.unchecked).toEqual([]);
    expect(v3.row.qualityPassed).toBe(true);
    expect(QualityReport.parse(v3.row.qualityReport).checks.filter((c) => c.id.startsWith('episode.fact-check')).map((c) => [c.id, c.status, c.metric])).toEqual([
      ['episode.fact-check', 'PASS', 0],
      ['episode.fact-checked', 'PASS', 0],
    ]);
    const content = ScriptContent.parse(v3.row.content);
    expect(content.provenance).toMatchObject({ origin: 'SECTIONS', baseVersion: 2, sections: [4] });
    expect(content.reviewChanges?.map((c) => [c.ref, c.status])).toEqual([['1.2', 'ACCEPTED']]);
    expect(v3.draft.sections[0]!.blocks[1]!.text).toBe(hedged);
    // The checker was asked for the whole frame (no "check only"), and the writer for section 4 alone.
    const prompts = s.ai.prompts(EPISODE_SCRIPT_TASKS.factCheck);
    expect(prompts).toHaveLength(3);
    expect(prompts[2]).toContain('# The frame script\n## 1. COLD_OPEN');
    expect(prompts[2]).not.toContain('check only');
    expect(s.ai.prompts(EPISODE_SCRIPT_TASKS.write)[2]).toContain('# Rewrite section 4 (T2) and return only that part');

    await new ProjectService({ db, scriptRecheck: recheckForApproval }).recordApproval(frame.frameProjectId, { gate: 'SCRIPT', decision: 'APPROVED' }, 'director');
    expect(await statusOf(frame.frameProjectId)).toBe('SCRIPT_APPROVED');
  });

  it('fact-checks a version alone: every part, no writer, the words copied unless the checker corrects them', async () => {
    const frame = await seedEpisodeFrame(db);
    const fixtures = frameMockFixtures(frame.stories);
    const clean = fixtures[FRAME_TASKS.factCheck];
    delete fixtures[FRAME_TASKS.factCheck];
    const s = setup(fixtures);
    expect((await runJob(s, frame)).status).toBe('SUCCEEDED');
    fixtures[FRAME_TASKS.factCheck] = clean;
    const before = s.ai.requests.length;

    const job = await runJob(s, frame, { revise: { baseVersion: 1, factCheck: true }, actor: 'director' });
    expect(job.status, job.error ?? '').toBe('SUCCEEDED');
    expect(s.ai.requests.slice(before).map((r) => r.task)).toEqual([EPISODE_SCRIPT_TASKS.factCheck]);
    expect(s.ai.prompts(EPISODE_SCRIPT_TASKS.factCheck).at(-1)).not.toContain('check only');
    expect(await snapshot(frame.frameProjectId, 2)).toEqual(await snapshot(frame.frameProjectId, 1));

    const v2 = (await loadFrameVersion(db, frame.frameProjectId, 2))!;
    expect(v2.row).toMatchObject({ status: 'IN_REVIEW', qualityPassed: true, stats: { mode: 'FACT_CHECK', factChecked: [1, 2, 3, 4, 5], unchecked: [], repaired: false } });
    expect(ScriptContent.parse(v2.row.content).provenance).toMatchObject({ origin: 'FACT_CHECK', baseVersion: 1, sections: [], requestedBy: 'director' });
    expect(v2.meta.unchecked).toEqual([]);
    expect(framePrechecks(v2.meta, sectionsOf(v2))).toEqual([]);
    // What v1 failed (its own check, the one a fact check alone settles) v2 passes.
    const status = (v: NonNullable<typeof v2>) => QualityReport.parse(v.row.qualityReport).checks.filter((c) => c.id.startsWith('episode.fact-check')).map((c) => [c.id, c.status]);
    expect(status((await loadFrameVersion(db, frame.frameProjectId, 1))!)).toEqual([['episode.fact-check', 'PASS'], ['episode.fact-checked', 'FAIL']]);
    expect(status(v2)).toEqual([['episode.fact-check', 'PASS'], ['episode.fact-checked', 'PASS']]);
  });

  it("takes a story's payoff from its script's estimate when it has no narration, and aims low when the stories run long", async () => {
    const frame = await seedEpisodeFrame(db, { stories: 2, unnarrated: ['S2'], runtimeMinutes: { min: 9, max: 12 } });
    // An assembly without its total: the story's length comes from its timeline, as its payoff does.
    await db.voiceAssembly.updateMany({ where: { projectId: frame.stories[0]!.projectId }, data: { totalDurationMs: 0 } });
    const s = setup(frameMockFixtures(frame.stories));
    const job = await runJob(s, frame);
    expect(job.status, job.error ?? '').toBe('SUCCEEDED');

    const v1 = (await loadFrameVersion(db, frame.frameProjectId, 1))!;
    expect(v1.meta.stories.map((x) => [x.key, x.voiceAssemblyId === null, x.payoff])).toEqual([
      ['S1', false, ['C005']],
      ['S2', true, ['C005']],
    ]);
    const report = QualityReport.parse(v1.row.qualityReport);
    expect(report.passed).toBe(true);
    expect(report.checks.find((c) => c.id === 'episode.narration')).toMatchObject({ status: 'WARN', metric: 1 });
    // Each segment's length is its narration (S2: the script's estimate) plus the member variant's fades (2 × 400 ms).
    expect(v1.row.stats).toMatchObject({ frame: { tight: true, storiesSec: 601.6 } });
    const prompt = s.ai.prompts(EPISODE_SCRIPT_TASKS.write)[0]!;
    expect(prompt).toContain('S1 5:01, S2 5:01 estimated');
    expect(prompt).toContain('The stories ran long: aim for the low end of every budget.');
    expect(prompt).toContain('1. COLD_OPEN — Cold open: 75–150 words, aim for about 94 (30–60 s)');
    // KI-999: the length asked for is kept with the version, so the gate's own check asks for no other.
    expect(v1.meta.parts[0]).toMatchObject({ key: 'COLD_OPEN', words: { target: 113 }, aim: 94 });
  });

  it('refuses a frame job without its running order, a stale running order, and a film job that names one', async () => {
    const frame = await seedEpisodeFrame(db, { stories: 2 });
    const s = setup(frameMockFixtures(frame.stories));

    const noOrder = await runJob(s, frame, { input: { notes: 'Write it (test).' } });
    expect(noOrder).toMatchObject({ status: 'FAILED', attempts: 1 });
    expect(noOrder.error).toContain('this SCRIPT job names none (input.episodeFrame)');

    const stale = await runJob(s, { ...frame, orderVersion: 2 });
    expect(stale).toMatchObject({ status: 'FAILED', attempts: 1 });
    expect(stale.error).toContain("Running order v2 is not the episode's current order (v1)");

    const film = await db.project.create({ data: { slug: 'a-film-test', title: 'A film (test)', topic: 'A film (test)', status: 'SCRIPT_DRAFT', phaseSeq: 1 } });
    const filmLv = await db.languageVersion.create({ data: { projectId: film.id, language: 'en' } });
    const named = await runJob(s, { frameProjectId: film.id, frameLanguageVersionId: filmLv.id, episodeId: frame.episodeId, orderVersion: 1 });
    expect(named).toMatchObject({ status: 'FAILED', attempts: 1 });
    expect(named.error).toContain("the project is not an episode's frame project");

    expect(s.ai.requests).toEqual([]);
    expect(await db.script.count()).toBe(frame.stories.length);
  });

  it('refuses, before any call, a revision it cannot make: an unknown section, a fact check that names sections, a refinement or a narration pass, a base written for another order, an order of one story, invalid settings', async () => {
    const frame = await seedEpisodeFrame(db, { stories: 2 });
    const s = setup(frameMockFixtures(frame.stories));
    expect((await runJob(s, frame)).status).toBe('SUCCEEDED');
    const calls = s.ai.requests.length;
    const refused = async (f: Parameters<typeof queueFrameScriptJob>[1], o: Parameters<typeof queueFrameScriptJob>[2], error: string) => {
      const job = await runJob(s, f, o);
      expect(job, error).toMatchObject({ status: 'FAILED', attempts: 1 });
      expect(job.error).toContain(error);
    };
    const order = { episodeId: frame.episodeId, orderVersion: 1 };

    await refused(frame, { revise: { baseVersion: 1, sections: [9] } }, 'Section 9 is not part of the frame (sections 1–4)');
    await refused(frame, { input: { episodeFrame: order, revise: { baseVersion: 1, sections: [2], factCheck: true } } }, 'A fact check works on the whole script as it stands: it rewrites nothing');
    for (const flag of ['refine', 'narration']) await refused(frame, { input: { episodeFrame: order, revise: { baseVersion: 1, sections: [], [flag]: true } } }, 'a refinement or a narration pass is not made for it');

    // Running order v2 (the same parts): v1 was written for v1.
    const segments = await db.episodeSegment.findMany({ where: { episodeId: frame.episodeId, orderVersion: 1 }, orderBy: { position: 'asc' } });
    await db.episodeSegment.createMany({ data: segments.map(({ id: _id, createdAt: _c, updatedAt: _u, ...rest }) => ({ ...rest, orderVersion: 2, plannedSec: rest.plannedSec as Prisma.InputJsonValue })) });
    await db.episode.update({ where: { id: frame.episodeId }, data: { orderVersion: 2 } });
    await refused({ ...frame, orderVersion: 2 }, { revise: { baseVersion: 1, sections: [3] } }, 'Script v1 was written for running order v1: write a new frame for v2');

    // Running order v3 tells one story.
    const one = segments.filter((x) => !['S2', 'T1'].includes(x.segmentKey));
    await db.episodeSegment.createMany({ data: one.map(({ id: _id, createdAt: _c, updatedAt: _u, ...rest }, position) => ({ ...rest, position, orderVersion: 3, plannedSec: rest.plannedSec as Prisma.InputJsonValue })) });
    await db.episode.update({ where: { id: frame.episodeId }, data: { orderVersion: 3 } });
    await refused({ ...frame, orderVersion: 3 }, {}, 'Running order v3 has 1 story: an episode bridges at least two');

    // Settings that do not parse are refused, by field, not replaced by defaults.
    await db.episode.update({ where: { id: frame.episodeId }, data: { orderVersion: 2 } });
    const settings = (await db.episode.findUniqueOrThrow({ where: { id: frame.episodeId } })).settings as Record<string, unknown>;
    await db.episode.update({ where: { id: frame.episodeId }, data: { settings: { ...settings, runtimeMinutes: { min: 'ten', max: 12 } } } });
    await refused({ ...frame, orderVersion: 2 }, {}, `Episode ${frame.episodeId} has invalid settings (episode.settings.runtimeMinutes.min: `);

    expect(s.ai.requests).toHaveLength(calls);
    expect(await db.script.count({ where: { projectId: frame.frameProjectId } })).toBe(1);
  });
});
