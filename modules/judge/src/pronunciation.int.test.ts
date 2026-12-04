import { ProjectService } from '@docengine/pipeline';
import { ALL_MOCK, createProviders, type ProviderSet } from '@docengine/providers';
import { VoiceService } from '@docengine/voice';
import { describe, expect, it } from 'vitest';
import { seedEpisodeFrame } from '../../../test/fixtures/episode-frame.ts';
import { tulipInput, useTestDatabase } from '../../../test/helpers.ts';
import {
  EPISODE_PRONUNCIATION_PASS_FAILED,
  EPISODE_PRONUNCIATIONS_NEEDED,
  EpisodePronunciationPassFailedData,
  EpisodePronunciationsNeededData,
  PRONUNCIATION_BATCH,
  PRONUNCIATION_PASS_EVENT,
  PRONUNCIATION_RETRY_MS,
  PRONUNCIATION_TASK,
  PronunciationPass,
  PronunciationPassData,
  pendingPronunciations,
  recordPronunciationCard,
} from './pronunciation.ts';
import { FakeStudioAI, namesAsked } from './testing.ts';

/**
 * The pronunciation pass on the database (docs/design/ANTHOLOGY_EPISODES.md §6.6): one model call for a member
 * project's batch of names (counted here), the names it is sure of approved through the voice service as the Judge,
 * the rest on one owner card per episode and set of names. A scripted model; nothing is paid.
 */

const db = useTestDatabase();

function setup() {
  const ai = new FakeStudioAI();
  const providers: ProviderSet = { ...createProviders(ALL_MOCK), ai };
  const projects = new ProjectService({ db });
  const voice = new VoiceService({ db, projects, providers, config: { confirmCharacters: 3000, maxCharacters: 40_000 } });
  return { ai, voice, projects, pass: new PronunciationPass({ db, providers, voice }) };
}

/** Detected names waiting on a project, as the narration plan's sync leaves them. */
const detect = (projectId: string, terms: readonly (readonly [term: string, kind: string])[], status: 'PENDING' | 'FLAGGED' = 'PENDING') =>
  db.voicePronunciation.createMany({ data: terms.map(([term, kind]) => ({ projectId, language: 'en', term, kind, source: 'DETECTED', status })) });
const rowsOf = async (projectId: string) => Object.fromEntries((await db.voicePronunciation.findMany({ where: { projectId } })).map((r) => [r.term, r]));
const eventsOf = (projectId: string, type: string) => db.projectEvent.findMany({ where: { projectId, type }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
const passes = async (projectId: string) => (await eventsOf(projectId, PRONUNCIATION_PASS_EVENT)).map((e) => PronunciationPassData.parse(e.data));
const cards = async (frameProjectId: string) => (await eventsOf(frameProjectId, EPISODE_PRONUNCIATIONS_NEEDED)).map((e) => ({ message: e.message, data: EpisodePronunciationsNeededData.parse(e.data) }));
const calls = (ai: FakeStudioAI) => ai.calls[PRONUNCIATION_TASK] ?? 0;

/** A pass that copied nothing and whose call did not fail. */
const plain = { copied: [], failed: null };

const unsure = (term: string, confidence = 0.6) => ({ term, method: 'DEFAULT' as const, confidence, note: 'Inferred from the spelling (test).' });

describe('the pronunciation pass (scripted model, real database)', () => {
  it("asks once for the batch, approves what it is sure of as the Judge, and puts the rest on the episode's one card; a name is never asked about twice", async () => {
    const s = setup();
    const ep = await seedEpisodeFrame(db, { stories: 2 });
    const story = ep.stories[0]!;
    await detect(story.projectId, [['Veldmoor', 'PLACE'], ['Anselm Brask', 'NAME']]);
    s.ai.pronunciations.push({ terms: [{ term: 'Veldmoor', method: 'ALIAS', pronunciation: 'VELD-moor', confidence: 0.92, note: 'A Dutch-looking place name (test).' }, unsure('Anselm Brask')] });

    const r = await s.pass.resolve(story.projectId);
    expect(calls(s.ai)).toBe(1);
    expect(r).toEqual({ ...plain, approved: ['Veldmoor'], left: ['Anselm Brask'], called: true, card: { key: expect.stringMatching(/^[0-9a-f]{32}$/), names: 1, written: true } });

    // What the call was given: each name once, with the sentences of the approved script and the research that name it.
    const prompt = s.ai.pronouncePrompts[0]!;
    expect(namesAsked(prompt)).toEqual(['Anselm Brask', 'Veldmoor']);
    expect(prompt).toContain('said in: In March 1892, the town hall clock of Veldmoor began to run backwards.');
    expect(prompt).toContain('said in: The clockmaker, Anselm Brask, had fitted the escape wheel upside down.');
    expect(prompt).toContain('research: In March 1892 the town hall clock of Veldmoor began to run backwards after a repair.');
    // …recorded in the ledger on the member project.
    const ledger = await db.providerCall.findMany({ where: { projectId: story.projectId, operation: 'generateObject' } });
    expect(ledger.filter((c) => (c.request as { task?: string } | null)?.task === PRONUNCIATION_TASK)).toHaveLength(1);

    // Approved through the voice service's own route, as the Judge.
    const rows = await rowsOf(story.projectId);
    expect(rows.Veldmoor).toMatchObject({ status: 'APPROVED', method: 'ALIAS', pronunciation: 'VELD-moor', updatedBy: 'judge', source: 'DETECTED', notes: 'Judge (92% sure): A Dutch-looking place name (test).' });
    expect(rows['Anselm Brask']).toMatchObject({ status: 'PENDING', method: 'DEFAULT', pronunciation: null, updatedBy: null });
    const updated = await eventsOf(story.projectId, 'VOICE_PRONUNCIATION_UPDATED');
    expect(updated.map((e) => e.data)).toEqual([{ actor: 'judge', term: 'Veldmoor' }]);

    // One record of the pass on the member project.
    expect(await passes(story.projectId)).toEqual([
      expect.objectContaining({
        language: 'en',
        outcome: 'ASKED',
        asked: ['Anselm Brask', 'Veldmoor'],
        approved: [{ term: 'Veldmoor', method: 'ALIAS', pronunciation: 'VELD-moor', confidence: 0.92 }],
        left: [{ term: 'Anselm Brask', reason: 'the pass is 60% sure, under the 85% it needs', suggestion: { method: 'DEFAULT', pronunciation: null, confidence: 0.6, note: 'Inferred from the spelling (test).' } }],
        providerCallId: ledger[0]!.id,
      }),
    ]);

    // The owner card: one event on the episode's frame project, listing the member project and its name.
    const card = await cards(ep.frameProjectId);
    expect(card).toHaveLength(1);
    expect(card[0]!.message).toBe('1 name needs your pronunciation: "The Clock That Ran Backwards": Anselm Brask');
    expect(card[0]!.data).toMatchObject({ key: r.card!.key, episodeId: ep.episodeId, count: 1 });
    expect(card[0]!.data.names).toEqual([
      { projectId: story.projectId, projectTitle: 'The Clock That Ran Backwards', role: 'STORY', language: 'en', pronunciationId: rows['Anselm Brask']!.id, term: 'Anselm Brask', kind: 'NAME', hint: null, status: 'PENDING', reason: 'the pass is 60% sure, under the 85% it needs', suggestion: { method: 'DEFAULT', pronunciation: null, confidence: 0.6, note: 'Inferred from the spelling (test).' } },
    ]);
    expect(await eventsOf(story.projectId, EPISODE_PRONUNCIATIONS_NEEDED)).toEqual([]);

    // Every later look: no call, no new record, the same card.
    for (let i = 0; i < 3; i++) expect(await s.pass.resolve(story.projectId)).toEqual({ ...plain, approved: [], left: ['Anselm Brask'], called: false, card: { key: r.card!.key, names: 1, written: false } });
    expect(calls(s.ai)).toBe(1);
    expect(await passes(story.projectId)).toHaveLength(1);
    expect(await cards(ep.frameProjectId)).toHaveLength(1);
  });

  it('keeps one card per episode and set of names: a second member adds to it, the same set is never written twice, and a name the owner decides leaves the list', async () => {
    const s = setup();
    const ep = await seedEpisodeFrame(db, { stories: 2 });
    const [one, two] = ep.stories as [(typeof ep.stories)[number], (typeof ep.stories)[number]];
    await detect(one.projectId, [['Anselm Brask', 'NAME']]);
    await detect(two.projectId, [['Maren Holt', 'NAME'], ['Saltrock', 'PLACE']]);
    await detect(ep.frameProjectId, [['Veldmoor', 'PLACE'], ['Saltrock', 'PLACE']]);

    s.ai.pronunciations.push({ terms: [unsure('Anselm Brask')] }, (names) => ({ terms: names.map((term) => (term === 'Maren Holt' ? unsure(term, 0.84) : { term, method: 'DEFAULT' as const, confidence: 0.9, note: 'Known (test).' })) }), { terms: [unsure('Veldmoor', 0.3), { term: 'Saltrock', method: 'DEFAULT', confidence: 0.99, note: 'Known (test).' }] });
    const first = await s.pass.resolve(one.projectId);
    const second = await s.pass.resolve(two.projectId);
    const third = await s.pass.resolve(ep.frameProjectId);
    // One call per member project, never more.
    expect(calls(s.ai)).toBe(3);
    expect([first.card, second.card, third.card]).toEqual([
      { key: expect.any(String), names: 1, written: true },
      { key: expect.any(String), names: 2, written: true },
      { key: expect.any(String), names: 3, written: true },
    ]);
    expect(new Set([first.card!.key, second.card!.key, third.card!.key]).size).toBe(3);
    const card = await cards(ep.frameProjectId);
    // The newest lists every member project: the frame first (as its episode's oldest project), then the stories.
    expect(card.at(-1)!.message).toBe('3 names need your pronunciation: the episode\'s frame: Veldmoor; "The Clock That Ran Backwards": Anselm Brask; "The Lighthouse That Stayed Lit": Maren Holt');
    expect(card.at(-1)!.data.names.map((n) => [n.role, n.term])).toEqual([['FRAME', 'Veldmoor'], ['STORY', 'Anselm Brask'], ['STORY', 'Maren Holt']]);
    // The same name in two member projects is asked about once: the second story's pass approved Saltrock, and the
    // frame's entry (entries are per project) was written as the episode already says it, not asked about again.
    expect((await rowsOf(two.projectId)).Saltrock).toMatchObject({ status: 'APPROVED', updatedBy: 'judge', notes: 'Judge (90% sure): Known (test).' });
    expect((await rowsOf(ep.frameProjectId)).Saltrock).toMatchObject({ status: 'APPROVED', updatedBy: 'judge', method: 'DEFAULT', notes: 'As the episode already says it (decided by judge in another of its projects).' });
    expect(namesAsked(s.ai.pronouncePrompts[2]!)).toEqual(['Veldmoor']);
    expect(third).toMatchObject({ approved: ['Saltrock'], copied: ['Saltrock'], left: ['Veldmoor'] });

    // Asked for again, at once from two places: the set's card exists, nothing is written.
    const again = await Promise.all([recordPronunciationCard(db, ep.episodeId), recordPronunciationCard(db, ep.episodeId), s.pass.resolve(one.projectId), s.pass.resolve(two.projectId)]);
    expect(again[0]).toEqual({ key: third.card!.key, names: 3, written: false });
    expect(again[1]).toEqual(again[0]);
    expect(await cards(ep.frameProjectId)).toHaveLength(3);
    expect(calls(s.ai)).toBe(3);

    // The live list is what the inbox shows: the owner decides a name through the voice's own route and it leaves.
    const pending = await pendingPronunciations(db, ep.episodeId);
    expect(pending.map((n) => n.term)).toEqual(['Veldmoor', 'Anselm Brask', 'Maren Holt']);
    await s.voice.updatePronunciation(pending[1]!.pronunciationId, { method: 'ALIAS', pronunciation: 'AN-selm BRASK', status: 'APPROVED' }, 'owner');
    expect((await pendingPronunciations(db, ep.episodeId)).map((n) => n.term)).toEqual(['Veldmoor', 'Maren Holt']);
    // A smaller set is a new set: its card is written once, by whoever looks next.
    expect(await recordPronunciationCard(db, ep.episodeId)).toMatchObject({ names: 2, written: true });
    expect(await recordPronunciationCard(db, ep.episodeId)).toMatchObject({ names: 2, written: false });
    // A member project that is archived (a story dropped from the episode) is not on the card any more.
    await db.project.update({ where: { id: two.projectId }, data: { archivedAt: new Date() } });
    expect((await pendingPronunciations(db, ep.episodeId)).map((n) => n.term)).toEqual(['Veldmoor']);
  });

  it('two members asked at the same moment write the card for their joint set once', async () => {
    const s = setup();
    const ep = await seedEpisodeFrame(db, { stories: 2 });
    await detect(ep.stories[0]!.projectId, [['Anselm Brask', 'NAME']]);
    await detect(ep.stories[1]!.projectId, [['Maren Holt', 'NAME']]);
    s.ai.pronunciations.push((names) => ({ terms: names.map((n) => unsure(n)) }), (names) => ({ terms: names.map((n) => unsure(n)) }));
    await Promise.all(ep.stories.map((st) => s.pass.resolve(st.projectId)));
    expect(calls(s.ai)).toBe(2);
    const card = await cards(ep.frameProjectId);
    const keys = card.map((c) => c.data.key);
    expect(new Set(keys).size).toBe(keys.length);
    // Whichever pass came second saw both names; none wrote a set twice.
    expect(card.at(-1)!.data.count).toBe(2);
    expect(card.length).toBeLessThanOrEqual(2);
  });

  it("never asks about a name a person flagged: it goes to the card as theirs, with no call when nothing else is pending", async () => {
    const s = setup();
    const ep = await seedEpisodeFrame(db, { stories: 2 });
    const story = ep.stories[0]!;
    await detect(story.projectId, [['Veldmoor', 'PLACE']], 'FLAGGED');
    const r = await s.pass.resolve(story.projectId);
    expect(calls(s.ai)).toBe(0);
    expect(r).toMatchObject({ approved: [], left: ['Veldmoor'], called: false, card: { names: 1, written: true } });
    expect(await passes(story.projectId)).toEqual([expect.objectContaining({ outcome: 'LEFT', asked: [], approved: [], left: [{ term: 'Veldmoor', reason: 'a person flagged it', suggestion: null }] })]);

    // With a pending name beside it, the call asks about the pending one alone.
    await detect(story.projectId, [['Anselm Brask', 'NAME']]);
    const next = await s.pass.resolve(story.projectId);
    expect(calls(s.ai)).toBe(1);
    expect(namesAsked(s.ai.pronouncePrompts[0]!)).toEqual(['Anselm Brask']);
    expect(next).toMatchObject({ approved: ['Anselm Brask'], left: ['Veldmoor'], called: true, card: { names: 1, written: false } });
    expect((await rowsOf(story.projectId)).Veldmoor).toMatchObject({ status: 'FLAGGED' });
  });

  it('tries a call that fails at most twice, ten minutes apart; then its names are the owner\'s, and nothing was approved', async () => {
    const s = setup();
    const ep = await seedEpisodeFrame(db, { stories: 2 });
    const story = ep.stories[0]!;
    await detect(story.projectId, [['Veldmoor', 'PLACE'], ['Anselm Brask', 'NAME']]);

    s.ai.pronounceDown = true;
    const before = Date.now();
    const failed = await s.pass.resolve(story.projectId);
    expect(failed).toEqual({ approved: [], copied: [], left: [], called: true, card: null, failed: { attempt: 1, retryAt: expect.any(Date) } });
    expect(failed.failed!.retryAt!.getTime()).toBeGreaterThanOrEqual(before + PRONUNCIATION_RETRY_MS);
    // Within ten minutes: not tried again, whatever nudges come.
    for (let i = 0; i < 3; i++) expect(await s.pass.resolve(story.projectId)).toEqual({ ...plain, approved: [], left: [], called: false, card: null });
    expect(calls(s.ai)).toBe(1);
    expect(await passes(story.projectId)).toEqual([expect.objectContaining({ outcome: 'FAILED', asked: ['Anselm Brask', 'Veldmoor'], attempt: 1 })]);
    expect(await cards(ep.frameProjectId)).toEqual([]);
    // Not silent: one note on the episode's frame for the failed try, none for the looks that did not ask.
    const notes = async () => (await eventsOf(ep.frameProjectId, EPISODE_PRONUNCIATION_PASS_FAILED)).map((e) => ({ message: e.message, data: EpisodePronunciationPassFailedData.parse(e.data) }));
    expect(await notes()).toEqual([
      {
        message: 'The pronunciation pass could not be asked about 2 name(s) of "The Clock That Ran Backwards" (try 1 of 2): overloaded (test); its narration waits for the next try, ten minutes on at the earliest',
        data: expect.objectContaining({ episodeId: ep.episodeId, projectId: story.projectId, names: 2, attempt: 1, tries: 2, retryAt: failed.failed!.retryAt!.toISOString(), error: 'overloaded (test)' }),
      },
    ]);

    // Ten minutes on, it fails again: that was the last try.
    await db.projectEvent.updateMany({ where: { projectId: story.projectId, type: PRONUNCIATION_PASS_EVENT }, data: { createdAt: new Date(Date.now() - PRONUNCIATION_RETRY_MS - 1000) } });
    s.ai.pronounceDown = true;
    const last = await s.pass.resolve(story.projectId);
    expect(calls(s.ai)).toBe(2);
    expect(last).toMatchObject({ approved: [], left: ['Anselm Brask', 'Veldmoor'], called: true, card: { names: 2, written: true }, failed: { attempt: 2, retryAt: null } });
    expect((await notes()).map((n) => [n.data.attempt, n.data.retryAt, n.message.endsWith("its names are now the owner's to decide")])).toEqual([[1, expect.any(String), false], [2, null, true]]);
    expect((await notes())[0]!.data.key).toBe((await notes())[1]!.data.key);
    const recorded = await passes(story.projectId);
    expect(recorded.map((p) => p.outcome).sort()).toEqual(['FAILED', 'FAILED', 'LEFT']);
    expect(recorded.find((p) => p.outcome === 'LEFT')!.left).toEqual([
      { term: 'Anselm Brask', reason: 'the pass could not be asked', suggestion: null },
      { term: 'Veldmoor', reason: 'the pass could not be asked', suggestion: null },
    ]);
    // Never again, though the model would answer now.
    await db.projectEvent.updateMany({ where: { projectId: story.projectId, type: PRONUNCIATION_PASS_EVENT }, data: { createdAt: new Date(Date.now() - 3 * PRONUNCIATION_RETRY_MS) } });
    expect(await s.pass.resolve(story.projectId)).toMatchObject({ approved: [], left: ['Anselm Brask', 'Veldmoor'], called: false });
    expect(calls(s.ai)).toBe(2);
    expect(Object.values(await rowsOf(story.projectId)).map((r) => r.status)).toEqual(['PENDING', 'PENDING']);
    // Both failed calls are in the ledger as failed.
    expect((await db.providerCall.findMany({ where: { projectId: story.projectId } })).map((c) => c.status)).toEqual(['FAILED', 'FAILED']);
  });

  it('stops before anything is paid when the budget check before the call refuses', async () => {
    const s = setup();
    const ep = await seedEpisodeFrame(db, { stories: 2 });
    const story = ep.stories[0]!;
    await detect(story.projectId, [['Veldmoor', 'PLACE']]);
    let asked = 0;
    await expect(
      s.pass.resolve(story.projectId, {
        beforeCall: () => {
          asked++;
          throw new Error('over the cap (test)');
        },
      }),
    ).rejects.toThrow('over the cap (test)');
    expect(asked).toBe(1);
    expect(calls(s.ai)).toBe(0);
    expect(await passes(story.projectId)).toEqual([]);
    expect(await db.providerCall.count({ where: { projectId: story.projectId } })).toBe(0);
    expect(await cards(ep.frameProjectId)).toEqual([]);
    // The check is not made when there is nothing to ask.
    await db.voicePronunciation.updateMany({ where: { projectId: story.projectId }, data: { status: 'APPROVED' } });
    expect(await s.pass.resolve(story.projectId, { beforeCall: () => void asked++ })).toEqual({ ...plain, approved: [], left: [], called: false, card: null });
    expect(asked).toBe(1);
  });

  it(`asks about the names it is given, in the narration's language, at most ${PRONUNCIATION_BATCH} in one call`, async () => {
    const s = setup();
    const ep = await seedEpisodeFrame(db, { stories: 2 });
    const story = ep.stories[0]!;
    const many = Array.from({ length: PRONUNCIATION_BATCH + 5 }, (_, i) => [`Name${String(i).padStart(2, '0')}`, 'NAME'] as const);
    await detect(story.projectId, many);
    await db.voicePronunciation.create({ data: { projectId: story.projectId, language: 'nl', term: 'Scheveningen', kind: 'PLACE', source: 'DETECTED' } });

    // Only the names that block the narration now.
    const some = await s.pass.resolve(story.projectId, { language: 'en', terms: ['Name00', 'Name01', 'Not A Row'] });
    expect(namesAsked(s.ai.pronouncePrompts[0]!)).toEqual(['Name00', 'Name01']);
    expect(some).toEqual({ ...plain, approved: ['Name00', 'Name01'], left: [], called: true, card: null });

    // Every pending name of the language: one batch per call, the rest on the next look.
    const batch = await s.pass.resolve(story.projectId, { language: 'en' });
    expect(namesAsked(s.ai.pronouncePrompts[1]!)).toHaveLength(PRONUNCIATION_BATCH);
    expect(batch.approved).toHaveLength(PRONUNCIATION_BATCH);
    const rest = await s.pass.resolve(story.projectId, { language: 'en' });
    expect(namesAsked(s.ai.pronouncePrompts[2]!)).toEqual(['Name42', 'Name43', 'Name44']);
    expect(rest.approved).toHaveLength(3);
    expect(calls(s.ai)).toBe(3);
    // The other language's name was never asked about.
    expect(s.ai.pronouncePrompts.join('\n')).not.toContain('Scheveningen');
    expect((await rowsOf(story.projectId)).Scheveningen).toMatchObject({ status: 'PENDING' });
    expect(await s.pass.resolve(story.projectId, { language: 'en' })).toEqual({ ...plain, approved: [], left: [], called: false, card: null });
  });

  it('never overwrites what a person decided while the call was out: their entry stands, whatever the model answers', async () => {
    const s = setup();
    const ep = await seedEpisodeFrame(db, { stories: 2 });
    const story = ep.stories[0]!;
    await detect(story.projectId, [['Veldmoor', 'PLACE'], ['Anselm Brask', 'NAME'], ['Saltrock', 'PLACE'], ['Maren Holt', 'NAME']]);
    const ids = Object.fromEntries(Object.values(await rowsOf(story.projectId)).map((r) => [r.term, r.id]));
    // While the call is out the owner approves one name their way, flags a second and saves a third without approving it.
    s.ai.whilePronouncing = async () => {
      await s.voice.updatePronunciation(ids.Veldmoor!, { method: 'ALIAS', pronunciation: 'FELT-more', status: 'APPROVED' }, 'owner');
      await s.voice.updatePronunciation(ids['Anselm Brask']!, { method: 'DEFAULT', status: 'FLAGGED', notes: 'Ask the archive.' }, 'owner');
      await s.voice.updatePronunciation(ids.Saltrock!, { method: 'ALIAS', pronunciation: 'SALT-rock', status: 'PENDING' }, 'owner');
    };
    s.ai.pronunciations.push((names) => ({ terms: names.map((term) => ({ term, method: 'ALIAS' as const, pronunciation: `${term.toUpperCase()} (model)`, confidence: 0.9, note: 'Sure (test).' })) }));

    const r = await s.pass.resolve(story.projectId);
    expect(namesAsked(s.ai.pronouncePrompts[0]!)).toEqual(['Anselm Brask', 'Maren Holt', 'Saltrock', 'Veldmoor']);
    const rows = await rowsOf(story.projectId);
    expect(rows.Veldmoor).toMatchObject({ status: 'APPROVED', method: 'ALIAS', pronunciation: 'FELT-more', updatedBy: 'owner' });
    expect(rows['Anselm Brask']).toMatchObject({ status: 'FLAGGED', method: 'DEFAULT', pronunciation: null, updatedBy: 'owner', notes: 'Ask the archive.' });
    expect(rows.Saltrock).toMatchObject({ status: 'PENDING', method: 'ALIAS', pronunciation: 'SALT-rock', updatedBy: 'owner' });
    // The one nobody touched is the pass's.
    expect(rows['Maren Holt']).toMatchObject({ status: 'APPROVED', pronunciation: 'MAREN HOLT (model)', updatedBy: 'judge' });
    expect(r).toMatchObject({ approved: ['Maren Holt'], copied: [], left: ['Anselm Brask', 'Saltrock'], called: true, card: { names: 2, written: true } });
    expect((await eventsOf(story.projectId, 'VOICE_PRONUNCIATION_UPDATED')).map((e) => e.data)).toEqual([
      { actor: 'owner', term: 'Veldmoor' },
      { actor: 'owner', term: 'Anselm Brask' },
      { actor: 'owner', term: 'Saltrock' },
      { actor: 'judge', term: 'Maren Holt' },
    ]);
    const [pass] = await passes(story.projectId);
    expect(pass!.approved.map((a) => a.term)).toEqual(['Maren Holt']);
    // What the pass would have said is kept as a suggestion beside the names the person is still deciding.
    expect(pass!.left).toEqual([
      { term: 'Anselm Brask', reason: 'a person changed it while the pass was asking', suggestion: { method: 'ALIAS', pronunciation: 'ANSELM BRASK (model)', confidence: 0.9, note: 'Sure (test).' } },
      { term: 'Saltrock', reason: 'a person changed it while the pass was asking', suggestion: { method: 'ALIAS', pronunciation: 'SALTROCK (model)', confidence: 0.9, note: 'Sure (test).' } },
    ]);
    // Never asked about again.
    expect(await s.pass.resolve(story.projectId)).toMatchObject({ approved: [], left: ['Anselm Brask', 'Saltrock'], called: false });
    expect(calls(s.ai)).toBe(1);

    // A name a person saved before the pass looked (still pending) is theirs too: no call for it.
    const other = ep.stories[1]!;
    await detect(other.projectId, [['Hollin Reach', 'PLACE']]);
    const saved = (await rowsOf(other.projectId))['Hollin Reach']!;
    await s.voice.updatePronunciation(saved.id, { method: 'ALIAS', pronunciation: 'HOLL-in reach', status: 'PENDING' }, 'owner');
    expect(await s.pass.resolve(other.projectId)).toMatchObject({ approved: [], left: ['Hollin Reach'], called: false });
    expect((await passes(other.projectId))[0]).toMatchObject({ outcome: 'LEFT', left: [{ term: 'Hollin Reach', reason: 'a person is deciding it', suggestion: null }] });
    expect((await rowsOf(other.projectId))['Hollin Reach']).toMatchObject({ status: 'PENDING', pronunciation: 'HOLL-in reach', updatedBy: 'owner' });
    expect(calls(s.ai)).toBe(1);
  });

  it("says a name the way the episode already says it: copied from the member that decided it (a person's decision first), never asked about again", async () => {
    const s = setup();
    const ep = await seedEpisodeFrame(db, { stories: 2 });
    const [one, two] = ep.stories as [(typeof ep.stories)[number], (typeof ep.stories)[number]];
    // The frame's Veldmoor was approved by the pass, the first story's by the owner; Saltrock by the pass in the frame alone.
    await detect(ep.frameProjectId, [['Veldmoor', 'PLACE'], ['Saltrock', 'PLACE']]);
    s.ai.pronunciations.push((names) => ({ terms: names.map((term) => ({ term, method: 'ALIAS' as const, pronunciation: `${term}-as-the-pass-says`, confidence: 0.95, note: 'Sure (test).' })) }));
    expect(await s.pass.resolve(ep.frameProjectId)).toMatchObject({ approved: ['Saltrock', 'Veldmoor'], copied: [], called: true });
    await detect(one.projectId, [['Veldmoor', 'PLACE']]);
    await s.voice.updatePronunciation((await rowsOf(one.projectId)).Veldmoor!.id, { method: 'ALIAS', pronunciation: 'FELT-more', status: 'APPROVED' }, 'owner');
    // A film outside the episode, and another language, decide nothing for it.
    const film = await s.projects.createProject(tulipInput, 'test');
    await db.voicePronunciation.create({ data: { projectId: film.id, language: 'en', term: 'Anselm Brask', kind: 'NAME', source: 'DETECTED', status: 'APPROVED', method: 'ALIAS', pronunciation: 'not-this', updatedBy: 'owner' } });
    await db.voicePronunciation.create({ data: { projectId: one.projectId, language: 'nl', term: 'Anselm Brask', kind: 'NAME', source: 'DETECTED', status: 'APPROVED', method: 'ALIAS', pronunciation: 'ook-niet', updatedBy: 'owner' } });

    await detect(two.projectId, [['Veldmoor', 'PLACE'], ['Saltrock', 'PLACE'], ['Anselm Brask', 'NAME']]);
    let checks = 0;
    const r = await s.pass.resolve(two.projectId, { beforeCall: () => void checks++ });
    // One call, about the one name the episode has not decided.
    expect(calls(s.ai)).toBe(2);
    expect(namesAsked(s.ai.pronouncePrompts[1]!)).toEqual(['Anselm Brask']);
    expect(r).toEqual({ approved: ['Anselm Brask', 'Saltrock', 'Veldmoor'], copied: ['Saltrock', 'Veldmoor'], left: [], called: true, card: null, failed: null });
    const rows = await rowsOf(two.projectId);
    expect(rows.Veldmoor).toMatchObject({ status: 'APPROVED', method: 'ALIAS', pronunciation: 'FELT-more', updatedBy: 'judge', notes: 'As the episode already says it (decided by owner in another of its projects).' });
    expect(rows.Saltrock).toMatchObject({ status: 'APPROVED', method: 'ALIAS', pronunciation: 'Saltrock-as-the-pass-says', updatedBy: 'judge', notes: 'As the episode already says it (decided by judge in another of its projects).' });
    expect(rows['Anselm Brask']).toMatchObject({ status: 'APPROVED', updatedBy: 'judge', method: 'DEFAULT' });
    const [pass] = await passes(two.projectId);
    expect(pass).toMatchObject({
      outcome: 'ASKED',
      asked: ['Anselm Brask'],
      copied: [
        { term: 'Saltrock', method: 'ALIAS', pronunciation: 'Saltrock-as-the-pass-says', fromProjectId: ep.frameProjectId, decidedBy: 'judge' },
        { term: 'Veldmoor', method: 'ALIAS', pronunciation: 'FELT-more', fromProjectId: one.projectId, decidedBy: 'owner' },
      ],
    });
    expect((await eventsOf(two.projectId, PRONUNCIATION_PASS_EVENT))[0]!.message).toBe('Pronunciation pass: 1 of 1 name(s) approved (Anselm Brask); 2 name(s) said as the episode already says them (Saltrock, Veldmoor)');

    // Nothing but copies: no call, no budget check, one record.
    const three = await seedEpisodeFrame(db, { stories: 2 });
    await detect(three.frameProjectId, [['Veldmoor', 'PLACE']]);
    await s.voice.updatePronunciation((await rowsOf(three.frameProjectId)).Veldmoor!.id, { method: 'DEFAULT', status: 'APPROVED' }, 'owner');
    const member = three.stories[0]!;
    await detect(member.projectId, [['Veldmoor', 'PLACE'], ['Maren Holt', 'NAME']]);
    // A name the person already saved on this member is theirs, though the episode has a form for it.
    await detect(three.stories[1]!.projectId, [['Maren Holt', 'NAME']]);
    await s.voice.updatePronunciation((await rowsOf(three.stories[1]!.projectId))['Maren Holt']!.id, { method: 'ALIAS', pronunciation: 'MAH-ren', status: 'APPROVED' }, 'owner');
    await s.voice.updatePronunciation((await rowsOf(member.projectId))['Maren Holt']!.id, { method: 'ALIAS', pronunciation: 'MAY-ren', status: 'PENDING' }, 'owner');
    const only = await s.pass.resolve(member.projectId, { beforeCall: () => void checks++ });
    expect(only).toMatchObject({ approved: ['Veldmoor'], copied: ['Veldmoor'], left: ['Maren Holt'], called: false, failed: null });
    expect(calls(s.ai)).toBe(2);
    expect(checks).toBe(1);
    expect((await rowsOf(member.projectId)).Veldmoor).toMatchObject({ status: 'APPROVED', method: 'DEFAULT', pronunciation: null, updatedBy: 'judge' });
    expect((await rowsOf(member.projectId))['Maren Holt']).toMatchObject({ status: 'PENDING', pronunciation: 'MAY-ren', updatedBy: 'owner' });
    expect(await passes(member.projectId)).toEqual([expect.objectContaining({ outcome: 'LEFT', asked: [], approved: [], copied: [expect.objectContaining({ term: 'Veldmoor', decidedBy: 'owner' })], left: [{ term: 'Maren Holt', reason: 'a person is deciding it', suggestion: null }] })]);
    expect(await s.pass.resolve(member.projectId)).toMatchObject({ approved: [], copied: [], called: false });
    expect(await passes(member.projectId)).toHaveLength(1);
  });

  it('a project with no episode gets no card (the Autopilot never runs the pass on a single film)', async () => {
    const s = setup();
    const film = await s.projects.createProject(tulipInput, 'test');
    await detect(film.id, [['Semper Augustus', 'TERM']]);
    s.ai.pronunciations.push({ terms: [unsure('Semper Augustus')] });
    expect(await s.pass.resolve(film.id)).toEqual({ ...plain, approved: [], left: ['Semper Augustus'], called: true, card: null });
    expect(await db.projectEvent.count({ where: { type: EPISODE_PRONUNCIATIONS_NEEDED } })).toBe(0);
    // A failed try on a film leaves its record on the film alone (there is no frame to note it on).
    await detect(film.id, [['Viceroy', 'TERM']]);
    s.ai.pronounceDown = true;
    expect(await s.pass.resolve(film.id)).toMatchObject({ called: true, failed: { attempt: 1 } });
    expect(await db.projectEvent.count({ where: { type: EPISODE_PRONUNCIATION_PASS_FAILED } })).toBe(0);
    await expect(s.pass.resolve('00000000-0000-7000-8000-000000000000')).rejects.toThrow(/not found/i);
  });
});
