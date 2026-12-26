import { creditsLeftOutNote } from '@docengine/judge';
import { describe, expect, it } from 'vitest';
import { outLine, packageView, privacyView, sendBackPlaces } from './episode-final.ts';
import { firstSentences, judgeLine, ownerWaitSentence, qaLine, waitingData, waitingViewOf } from './episode-words.ts';

const TITLES = { P1: 'The Hanoi rat bounty', P2: "Diocletian's price edict", P3: 'The Kipper- und Wipperzeit', S1: 'The Hanoi rat bounty', S2: "Diocletian's price edict", S3: 'The Kipper- und Wipperzeit' };
/** No version numbers, keys, codes or status names. */
const PLAIN = /\bv\d+\b|\b[SPKT]\d\b|\b[A-Z]{3,}(?:_[A-Z]+)*\b|Gate \d|\bQA\b|frame/;

describe("the Director's wait sentence, in the owner's words", () => {
  it.each([
    ['cut v2 is being assembled', 'The video is being put together'],
    ['QA reviews cut v1', 'The final check is watching the video'],
    ["the frame's 5 parts are rendering (2 done)", "The presenter's 5 parts are being made (2 done)"],
    ["the frame's script for running order v1 is being written", "The presenter's script is being written"],
    ["the frame's script v2 for running order v1 is approved: its narration is under way", "The presenter's lines are being recorded"],
    ['2 of 3 stories are narrated (P3 is not yet)', '2 of 3 stories are narrated (The Kipper- und Wipperzeit not yet)'],
    ['1 of 3 stories are rendered (S2, S3 are not yet)', "1 of 3 stories have their pictures (Diocletian's price edict and The Kipper- und Wipperzeit not yet)"],
    ['the frame project is FAILED in SCRIPTING: retry its job on the frame project', "The presenter's part stopped: it needs to be tried again"],
    ['2 stories are still in research', '2 stories are still being researched'],
    // KI-910: the budget that would start the story now is said, and the one for all the stories still to come.
    [
      'the budget does not cover K3 "The Mouse Utopia" yet (a budget of 95 USD covers it, and 127 USD covers the 3 stories still to start): 1 story is still in research',
      'There is not enough left in the budget to start “The Mouse Utopia” yet: it needs to be at least $95, or $127 for all 3 stories still to come. It waits while 1 story is still being researched',
    ],
    ['the budget does not cover K3 "The Mouse Utopia" yet (a budget of 54 USD covers it): 2 stories are still in research', 'There is not enough left in the budget to start “The Mouse Utopia” yet: it needs to be at least $54. It waits while 2 stories are still being researched'],
    // A wait written before the figure was: said plainly all the same.
    ['the budget does not cover K3 "The Mouse Utopia" yet: 2 stories are still in research', 'There is not enough left in the budget to start “The Mouse Utopia” yet. It waits while 2 stories are still being researched'],
    ["P2's script is being tightened for the runtime", "Diocletian's price edict's script is being shortened to fit the running time"],
  ])('%s', (why, said) => {
    expect(ownerWaitSentence(why, TITLES)).toBe(said);
    expect(ownerWaitSentence(why, TITLES)).not.toMatch(PLAIN);
  });

  it("joins PRODUCING's two clauses, and cleans a sentence no rule knows", () => {
    expect(ownerWaitSentence("all 3 stories are rendered; the frame's script for running order v2 is being written", TITLES)).toBe("All 3 stories have their pictures; the presenter's script is being written");
    const unknown = ownerWaitSentence('cut v3 waits for the ASSEMBLY of S2 in running order v4 (KI-134)', TITLES);
    expect(unknown).toBe("The video waits for the assembly of Diocletian's price edict in the running order");
    expect(unknown).not.toMatch(PLAIN);
  });

  const at = new Date('2026-12-05T10:00:00Z');
  const now = new Date('2026-12-05T10:07:00Z');
  const fact = (o: Record<string, unknown> = {}) => waitingData({ episodeId: 'e', status: 'ASSEMBLING', why: 'cut v1 is being assembled', idle: false, looks: 0, since: at.toISOString(), ...o }, at);

  it('is shown while the episode is not held and still at the status it was written for; with how long nothing has moved when idle', () => {
    expect(waitingViewOf({ status: 'ASSEMBLING', holdReason: null }, fact(), TITLES, now)).toEqual({
      sentence: 'The video is being put together',
      why: 'cut v1 is being assembled',
      idle: false,
      idleMinutes: null,
      since: at.toISOString(),
      at: at.toISOString(),
    });
    expect(waitingViewOf({ status: 'ASSEMBLING', holdReason: null }, fact({ idle: true, looks: 3 }), TITLES, now)).toMatchObject({
      sentence: 'The video is being put together, and nothing has moved for 7 min',
      idle: true,
      idleMinutes: 7,
    });
    // Hidden: held, or the episode moved on to another status, or no sentence at all.
    expect(waitingViewOf({ status: 'ASSEMBLING', holdReason: 'job-failed: stalled' }, fact(), TITLES, now)).toBeNull();
    expect(waitingViewOf({ status: 'QA', holdReason: null }, fact(), TITLES, now)).toBeNull();
    expect(waitingViewOf({ status: 'ASSEMBLING', holdReason: null }, null, TITLES, now)).toBeNull();
    expect(waitingData({ status: 'ASSEMBLING' }, at)).toBeNull();
  });
});

describe('the Judge and the final check, in one line', () => {
  it("the Judge's verdict and the first of its summary", () => {
    expect(judgeLine({ verdict: 'PASS', summary: 'Clear and well paced; the three stories hold together.', score: 8.4 })).toEqual({ verdict: 'PASS', ready: true, line: 'The Judge: ready. Clear and well paced; the three stories hold together.', score: 8.4 });
    expect(judgeLine({ verdict: 'ESCALATE', summary: 'The episode is too large to judge (FINAL digest over budget)', score: null }).line).toBe('The Judge left it to you. The episode is too large to judge (final digest over budget)');
    const long = `${'A sentence of the summary that goes on. '.repeat(10)}`;
    expect(firstSentences(long).length).toBeLessThanOrEqual(221);
  });

  it('the final check: clean, notes, or problems', () => {
    expect(qaLine({ hasBlockingErrors: false, findings: { warnings: [], blockingErrors: [] } })).toEqual({ passed: true, line: 'The final check found nothing to fix.' });
    expect(qaLine({ hasBlockingErrors: false, findings: { warnings: [{}, {}], blockingErrors: [] } }).line).toBe('The final check passed, with 2 small notes.');
    expect(qaLine({ hasBlockingErrors: true, findings: { warnings: [], blockingErrors: [{}] } })).toEqual({ passed: false, line: 'The final check found 1 problem to fix.' });
  });

  it('KI-937: a final check that did not finish its look at the pictures says so, never "problems to fix" in the video', () => {
    const line = 'The final check did not finish its look at the pictures of the video. Watch all of it before you approve it.';
    for (const check of ['vision-review-budget', 'vision-review']) {
      expect(qaLine({ hasBlockingErrors: true, findings: { warnings: [{}], blockingErrors: [{ check, target: 'EPISODE', detail: 'over the ceiling' }] } })).toEqual({ passed: false, line });
    }
    expect(line).not.toMatch(PLAIN);
    // With a fault found in the video beside it, the problems are counted as before.
    expect(qaLine({ hasBlockingErrors: true, findings: { warnings: [], blockingErrors: [{ check: 'vision-review' }, { check: 'captions' }] } }).line).toBe('The final check found 2 problems to fix.');
  });
});

describe("Watch and approve's pure parts", () => {
  it('the pilot is private with no date and a plain note; from episode 2 public on the proposed date', () => {
    const pilot = privacyView(true, '2026-12-08T17:00:00.000Z');
    expect(pilot).toMatchObject({ privacy: 'private', publishAt: null, fixed: true, sentence: 'Private: only you see it' });
    expect(pilot.note).toMatch(/first episode/);
    expect(pilot.note).not.toMatch(/SW-028|pilot/);
    expect(privacyView(false, '2026-12-08T17:00:00.000Z')).toEqual({ privacy: 'public', publishAt: '2026-12-08T17:00:00.000Z', fixed: false, note: null, sentence: 'Public' });
  });

  it('offers the titles and thumbnails that passed, up to three, the proposed one first', () => {
    const base = { id: 'pk', projectId: 'f', renderId: 'c', status: 'READY', description: 'About it', chapters: [], tags: [], thumbnailText: null, notes: [], createdAt: '', skippedLayouts: [], payOffCheck: null, episodeCutId: 'c', scheduleProposal: null, shortfall: null };
    const v = packageView({
      ...base,
      titles: ['One', 'Two', 'Three', 'Four'],
      chosenTitle: null,
      defaultTitle: 'Two',
      thumbnailUrl: '/api/media/b',
      chosenThumbnail: null,
      thumbnails: [
        { layout: 'a', url: '/api/media/a', text: 'A', paysOff: true, reason: null },
        { layout: 'b', url: '/api/media/b', text: 'B', paysOff: true, reason: null },
        { layout: 'c', url: '/api/media/c', text: 'C', paysOff: false, reason: 'no' },
      ],
    });
    expect(v).toEqual({ id: 'pk', titles: ['Two', 'One', 'Three'], proposedTitle: 'Two', thumbnails: [{ layout: 'b', url: '/api/media/b', text: 'B' }, { layout: 'a', url: '/api/media/a', text: 'A' }], proposedThumbnail: 'b', description: 'About it', tags: [], creditsNote: null });
    // Of the package's notes the page shows the one that is the owner's to act on: music credits left out.
    const note = creditsLeftOutNote(2);
    expect(packageView({ ...base, titles: ['One'], chosenTitle: null, defaultTitle: null, thumbnailUrl: null, chosenThumbnail: null, thumbnails: [], notes: ['Thumbnail scene: a map', note] }).creditsNote).toBe(note);
  });

  it('"Not this one": the places decideFinal targets, a story by its title', () => {
    const segs = ['COLD_OPEN', 'INTRO', 'S1', 'T1', 'S2', 'CONCLUSION'].map((k, i) => ({ segmentKey: k, role: k === 'COLD_OPEN' || k === 'INTRO' || k === 'CONCLUSION' ? k : k[0] === 'S' ? 'STORY' : 'TRANSITION', position: i }));
    expect(sendBackPlaces(segs, (k) => (k === 'S1' ? 'The Hanoi rat bounty' : null))).toEqual([
      { key: 'PACKAGE', label: 'The title or thumbnail', target: ['PACKAGE'], segment: false },
      { key: 'OPENING', label: 'The opening', target: ['COLD_OPEN', 'INTRO'], segment: true },
      { key: 'S1', label: 'The Hanoi rat bounty', target: ['S1'], segment: true },
      { key: 'S2', label: 'Story 2', target: ['S2'], segment: true },
      { key: 'LINKS', label: 'The links between stories', target: ['T1'], segment: true },
      { key: 'ENDING', label: 'The ending', target: ['CONCLUSION'], segment: true },
      { key: 'EPISODE', label: 'The whole episode: stop it', target: ['EPISODE'], segment: false },
    ]);
  });

  it("an Out card's line", () => {
    expect(outLine(18 * 60_000, { status: 'PUBLISHED', privacy: 'private' })).toBe('18 min · private on YouTube');
    expect(outLine(null, { status: 'UPLOADING', privacy: 'public' })).toBe('Uploading to YouTube');
  });
});
