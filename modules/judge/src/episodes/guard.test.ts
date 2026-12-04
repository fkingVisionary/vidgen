import { describe, expect, it } from 'vitest';
import {
  LIVING_REFERENCE_HOSTS,
  citationIn as citationAt,
  confirmNewEvidence as confirmAt,
  knownSources,
  newEvidenceIn,
  publishedAt,
  resurfacingGuard,
  rewordsTheme,
  storyKeyOf,
  storyWordsOf,
  themeGuard,
  themeKeyOf,
  themeSubject,
  themeSubjects,
  type GuardCandidate,
  type GuardSnapshot,
  type GuardVerdict,
  type LedgerEntry,
  type PriorStory,
  type SearchHit,
  type ThemeEntry,
} from './guard.ts';

const DECIDED = new Date('2026-06-01T12:00:00Z');
/** The job's clock in these tests: half a year after the decisions. */
const NOW = new Date('2026-12-04T09:00:00Z');
const citationIn = (check: Parameters<typeof citationAt>[0], results: readonly SearchHit[]) => citationAt(check, results, NOW);
const confirmNewEvidence = (verdict: GuardVerdict, results: readonly SearchHit[]) => confirmAt(verdict, results, NOW);
const ledger = (o: Partial<LedgerEntry> = {}): LedgerEntry => ({
  id: 'ledger-1',
  decisionKey: 'commission:judgement-1',
  stage: 'RESEARCH',
  outcome: 'REJECTED',
  resolvable: false,
  retired: false,
  reason: 'The evidence is insufficient',
  createdAt: DECIDED,
  evidence: { sourceIds: [], sources: [] },
  dossierSources: [],
  ...o,
});
const prior = (o: Partial<PriorStory> & Pick<PriorStory, 'storyKey'>): PriorStory => ({ texts: [o.storyKey.replace(/-/g, ' ')], ledger: null, catalogue: null, openIn: null, ...o });
const candidate = (o: Partial<GuardCandidate> & Pick<GuardCandidate, 'subjectKey'>): GuardCandidate => ({ key: 'K1', title: o.subjectKey, storyKey: storyKeyOf(o.subjectKey), newEvidence: null, ...o });
const guard = (stories: PriorStory[], ...candidates: GuardCandidate[]) => resurfacingGuard({ stories }, candidates);

describe('story and theme keys', () => {
  it('normalise the canonical name: accents and punctuation gone, lower case, stop words dropped, digits kept, hyphenated', () => {
    expect(storyKeyOf('Dyatlov Pass incident, 1959')).toBe('dyatlov-pass-incident-1959');
    expect(storyKeyOf('The Philadelphia Experiment (1943)')).toBe('philadelphia-experiment-1943');
    expect(storyKeyOf('  The   PHILADELPHIA experiment — 1943!  ')).toBe('philadelphia-experiment-1943');
    expect(storyKeyOf('Marie Célèste, Zürich')).toBe('marie-celeste-zurich');
    expect(storyKeyOf("Napoleon's retreat from Moscow, 1812")).toBe('napoleons-retreat-moscow-1812');
    expect(storyKeyOf('Apollo 13')).toBe('apollo-13');
    expect(themeKeyOf('Experiments That Went Horribly Wrong')).toBe('experiments-went-horribly-wrong');
    expect(themeKeyOf('experiments that went horribly wrong!')).toBe(themeKeyOf('Experiments That Went Horribly Wrong'));
  });

  it('are at most 80 characters, cut at a word, and never empty', () => {
    const long = storyKeyOf('The extraordinary and entirely documented voyage of the steamship Great Eastern across the Atlantic Ocean in 1866 laying cable');
    expect(long.length).toBeLessThanOrEqual(80);
    expect(long).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    expect('extraordinary-entirely-documented-voyage-steamship-great-eastern-across-atlantic-ocean'.startsWith(long)).toBe(true);
    expect(storyKeyOf('x'.repeat(120))).toHaveLength(80);
    // Stop words only: kept, rather than an empty key.
    expect(storyKeyOf('The Of')).toBe('the-of');
    // Nothing to key on: a stable hash.
    expect(storyKeyOf('???')).toMatch(/^x-[0-9a-f]{12}$/);
    expect(storyKeyOf('???')).toBe(storyKeyOf('???'));
  });
});

describe('the resurfacing guard', () => {
  it('matches a prior story by its exact key', () => {
    const [v] = guard([prior({ storyKey: 'philadelphia-experiment-1943', ledger: ledger({ resolvable: false }) })], candidate({ subjectKey: 'Philadelphia Experiment, 1943', title: 'The Ship That Was Made Invisible' }));
    expect(v!.drop).toMatchObject({ key: 'K1', rule: 'REJECTED', matchedBy: 'KEY', matchedStoryKey: 'philadelphia-experiment-1943', priorDecisionId: 'ledger-1', resolvable: false, retired: false, reason: 'resurfaced: rejected for good (ledger ledger-1)' });
  });

  it('matches a prior story repeats() finds in the title and subject, under another key', () => {
    const stories = [prior({ storyKey: 'mary-celeste-1872', texts: ['The Ghost Ship Mary Celeste', 'Mary Celeste, 1872'], ledger: ledger({ id: 'ledger-mc', retired: true, resolvable: true }) })];
    const [v] = guard(stories, candidate({ subjectKey: 'Mary Celeste ghost ship', title: 'The Ghost Ship Nobody Abandoned' }));
    expect(v!.drop).toMatchObject({ rule: 'RETIRED', matchedBy: 'TITLE', matched: 'The Ghost Ship Mary Celeste', priorDecisionId: 'ledger-mc', resolvable: true, retired: true });
    // One shared word is a theme, not a repeat: another ghost is another story.
    const [other] = guard(stories, candidate({ subjectKey: 'Ghost of the Octavius, 1775', title: 'The Frozen Crew of the Octavius' }));
    expect(other!.drop).toBeNull();
  });

  it('never lets a retired story back, whatever the pitch says is new', () => {
    const stories = [prior({ storyKey: 'philadelphia-experiment-1943', ledger: ledger({ outcome: 'REJECTED', resolvable: true, retired: true }) })];
    const [v] = guard(stories, candidate({ subjectKey: 'Philadelphia Experiment, 1943', newEvidence: 'Declassified in 2027: "Project Rainbow Logbooks" at https://navy-archive.org/rainbow' }));
    expect(v!.drop).toMatchObject({ rule: 'RETIRED', retired: true, reason: 'resurfaced: the story is retired (ledger ledger-1)' });
    expect(v!.admittedOver).toEqual([]);
  });

  describe('a story rejected as resolvable comes back only with new evidence the rejection did not have', () => {
    const rejected = ledger({ id: 'ledger-r', resolvable: true, evidence: { sourceIds: ['src-1'], sources: [{ url: 'https://www.navy-records.org/logbook/', title: 'The Ship Logbook of 1943' }] } });
    const stories = [prior({ storyKey: 'philadelphia-experiment-1943', ledger: rejected })];
    const verdict = (newEvidence: string | null, s: PriorStory[] = stories) => guard(s, candidate({ subjectKey: 'Philadelphia Experiment, 1943', newEvidence }))[0]!;
    const noNewEvidence = { rule: 'NO_NEW_EVIDENCE', resolvable: true, retired: false, priorDecisionId: 'ledger-r', reason: 'resurfaced without new evidence (ledger ledger-r)' };

    it('drops what names no new source: no evidence, its own sources (reworded or not), unusable URLs, and a date alone, however it is written', () => {
      for (const nothing of [
        null,
        '',
        '   ',
        'More sources exist now.',
        'See https://navy-records.org/logbook',
        'See http://www.navy-records.org/logbook/?utm_source=pitch',
        'The "Ship Logbook of 1943" again',
        'The "Ship Logbook 1943, US Navy" edition', // its own source, reworded
        'See https://archive.example.invalid/philadelphia-files-1943', // no public source has that address
        // A date since the decision admits nothing: no search can check that something happened.
        'Records released in 2027',
        'Released 2026-09-30 by the navy',
        'In March 2027 the navy opened its logs',
        'Opened mid-2027',
        'A survey (2027) found the logs',
        'On 3 March 2027 the navy opened its logs, and again since 2027.',
        // Nor does an old date, a count or the future.
        'Eyewitness reports from 1943 and 1955.',
        'Over 2500 pages were released.',
        'A new expedition is planned in 2031.',
      ]) {
        const v = verdict(nothing);
        expect(v.drop, String(nothing)).toMatchObject(noNewEvidence);
        expect(v.verify, String(nothing)).toEqual([]);
        expect(v.admittedOver, String(nothing)).toEqual([]);
      }
      // What new evidence names is its sources, nothing else.
      expect(newEvidenceIn('Released 2026-06-02 by the navy, again in March 2027: "The Invisible Destroyer Files" at https://navy-archive.org/records/1943-10.', rejected)).toEqual({ urls: ['https://navy-archive.org/records/1943-10'], titles: ['The Invisible Destroyer Files'], reference: [] });
    });

    /** What a search's excerpt of a page about the story says. */
    const snippet = 'On the Philadelphia Experiment of 1943.';
    /** A search result about the story, published after the decision (DECIDED), on the day given. */
    const since = (url: string, title: string, publishedDate = '2026-09-30'): SearchHit => ({ url, title, snippet, publishedDate });

    it('admits on a cited source only once a search shows it found and published after the decision; a source no search finds drops the story', () => {
      const cases: [string, { urls: string[]; titles: string[] }][] = [
        ['Newly digitised: https://navy-archive.org/records/1943-10.', { urls: ['https://navy-archive.org/records/1943-10'], titles: [] }],
        ['There are "new documents" now.', { urls: [], titles: ['new documents'] }],
        ['A new book, "The Invisible Destroyer Files", came out in 2024', { urls: [], titles: ['The Invisible Destroyer Files'] }],
      ];
      for (const [text, cited] of cases) {
        const v = verdict(text);
        expect(v.drop, text).toBeNull();
        // What is to be searched for, with the decision's date and what the channel already has on the story.
        expect(v.verify, text).toEqual([
          { storyKey: 'philadelphia-experiment-1943', priorDecisionId: 'ledger-r', matchedBy: 'KEY', matched: 'philadelphia-experiment-1943', decidedAt: DECIDED, ...cited, storyWords: ['philadelphia', 'experiment'], known: { urls: ['navy-records.org/logbook'], titles: ['the ship logbook of 1943', 'src 1'] } },
        ]);
        // The search results do not show it: dropped, with why.
        const unseen = confirmNewEvidence(v, [since('https://navy-archive.org/records/1943-11', 'Unrelated documents of the Navy, 1943')]);
        expect(unseen.drop, text).toMatchObject({ ...noNewEvidence, matchedStoryKey: 'philadelphia-experiment-1943', reason: 'resurfaced: the new evidence it names could not be found (ledger ledger-r)' });
        expect(unseen.admittedOver).toEqual([]);
      }
      // Found and new: the URL in another form, a title as words of a page's title, a long cited title holding the page's.
      const url = confirmNewEvidence(verdict(cases[0]![0]), [since('https://www.navy-archive.org/records/1943-10/?utm_campaign=x', 'Records')]);
      expect(url).toEqual({
        key: 'K1',
        drop: null,
        verify: [],
        // The source is recorded: what was cited, and the result that showed it published after the decision.
        admittedOver: [{ storyKey: 'philadelphia-experiment-1943', over: 'NEW_EVIDENCE', priorDecisionId: 'ledger-r', source: 'https://navy-archive.org/records/1943-10', found: { url: 'https://www.navy-archive.org/records/1943-10/?utm_campaign=x', publishedDate: '2026-09-30' } }],
      });
      const words = confirmNewEvidence(verdict(cases[1]![0]), [since('https://navy-archive.org/a', 'New Documents on the Philadelphia Experiment')]);
      expect(words.admittedOver[0]).toMatchObject({ source: 'new documents', found: { url: 'https://navy-archive.org/a', publishedDate: '2026-09-30' } });
      expect(confirmNewEvidence(verdict(cases[1]![0]), [since('https://navy-archive.org/b', 'Renew documents online')]).drop).not.toBeNull();
      const book = confirmNewEvidence(verdict(cases[2]![0]), [since('https://books.org/c', 'Invisible Destroyer Files')]);
      expect(book.drop).toBeNull();
      expect(confirmNewEvidence(verdict(cases[2]![0]), [since('https://books.org/d', 'Files')]).drop).not.toBeNull();
    });

    it('a found source lifts the rejection only when the result that shows it was published after the decision: undated or older, it is not new', () => {
      const cited = verdict('Newly digitised: https://navy-archive.org/records/1943-10');
      const page = { url: 'https://navy-archive.org/records/1943-10', title: 'Records of October 1943', snippet };
      // After the decision (2026-06-01T12:00Z), in each form a search gives a date: admitted.
      for (const publishedDate of ['2026-06-02', '2026-06-01T12:00:01Z', '2026-06-01T14:30:00+02:00', '2026-06-01 13:00:00', 'Tue, 02 Jun 2026 08:00:00 GMT', '2026-09-30T10:00:00.000000Z']) {
        expect(confirmNewEvidence(cited, [{ ...page, publishedDate }]), publishedDate).toMatchObject({ drop: null, admittedOver: [{ source: page.url, found: { url: page.url, publishedDate } }] });
      }
      // The same source with no date: found, but not shown to be new.
      const undated = 'resurfaced: the source it names is not shown to be new: the search gives no date it was published, and only a source published after the decision of 2026-06-01 brings the story back (ledger ledger-r)';
      for (const publishedDate of [undefined, '', '  ', 'last spring', 'c. 1943', '1943', 'June 2026', '2026-13-45']) {
        const v = confirmNewEvidence(cited, [{ ...page, publishedDate }]);
        expect(v.drop, String(publishedDate)).toMatchObject({ ...noNewEvidence, reason: undated });
        expect(v.admittedOver, String(publishedDate)).toEqual([]);
      }
      // The same source dated on or before the decision: old.
      const cases: [string, string][] = [
        ['2026-06-01', '2026-06-01'], // the decision's own day (a date without a time is its first moment)
        ['2026-06-01T12:00:00Z', '2026-06-01'], // the decision's own moment
        ['2026-06-01T13:59:00+02:00', '2026-06-01'],
        ['2019-03-04', '2019-03-04'],
        ['Mon, 04 Mar 2019 09:00:00 GMT', '2019-03-04'],
      ];
      for (const [publishedDate, day] of cases) {
        const v = confirmNewEvidence(cited, [{ ...page, publishedDate }]);
        expect(v.drop, publishedDate).toMatchObject({ ...noNewEvidence, reason: `resurfaced: the source it names is not new: it was published on ${day}, not after the decision of 2026-06-01 (ledger ledger-r)` });
      }
      // Among several results that show it, one published after the decision is enough; the others do not undo it.
      expect(confirmNewEvidence(cited, [page, { ...page, publishedDate: '2019-03-04' }, { ...page, publishedDate: '2026-07-01' }]).drop).toBeNull();
    });

    it("the story's best-known pages, which a search for it always returns, do not bring it back (the reviewer's four cases)", () => {
      // A story rejected in 2025 on two sources; what a search for it shows today, as a search gives it: no dates.
      const excerpt = 'The Tunguska event of 1908 flattened the forest for miles around.';
      const decided = new Date('2025-11-01T00:00:00Z');
      const britannica = { url: 'https://www.britannica.com/event/Tunguska-event', title: 'Tunguska event | Britannica' };
      const nasa = { url: 'https://www.nasa.gov/tunguska-revisited', title: 'The Tunguska Impact Revisited' };
      const find: SearchHit[] = [
        { url: 'https://en.wikipedia.org/wiki/Tunguska_event', title: 'Tunguska event - Wikipedia' },
        britannica,
        { url: 'https://www.smithsonianmag.com/science-nature/what-blew-up-over-tunguska', title: 'What Blew Up Over Tunguska? | Smithsonian', snippet: excerpt },
      ];
      const tunguska = (l: Partial<LedgerEntry>) => [prior({ storyKey: 'tunguska-event-1908', texts: ['The Sky That Burned', 'Tunguska event, 1908'], ledger: ledger({ id: 'ledger-t', resolvable: true, createdAt: decided, ...l }) })];
      const unsourced = tunguska({});
      const sourced = tunguska({ evidence: { sourceIds: [], sources: [britannica, nasa] } });
      const pitched = (newEvidence: string, stories: PriorStory[]) => guard(stories, candidate({ subjectKey: 'Tunguska event, 1908', title: 'The Sky That Burned', newEvidence }))[0]!;
      // An encyclopedia's page, among the stored sources or not, is never new evidence: nothing is searched for, and the
      // page as a search dates it (by its last edit, after the decision) changes nothing.
      const edited = find.map((r) => ({ ...r, publishedDate: '2026-11-20' }));
      for (const stories of [unsourced, sourced]) {
        const v = pitched('See https://en.wikipedia.org/wiki/Tunguska_event', stories);
        expect(v).toMatchObject({ drop: { rule: 'NO_NEW_EVIDENCE', priorDecisionId: 'ledger-t', reason: "resurfaced: all it names is an encyclopedia's page (en.wikipedia.org), which is rewritten all the time and is never new evidence (ledger ledger-t)" }, verify: [], admittedOver: [] });
        expect(confirmNewEvidence(v, edited)).toEqual(v);
      }
      const cases: [string, string, PriorStory[]][] = [
        ['a real, old article title', 'Smithsonian\'s "What Blew Up Over Tunguska?"', unsourced],
        ['a page of the story that is neither stored nor an encyclopedia\'s', 'See https://www.smithsonianmag.com/science-nature/what-blew-up-over-tunguska', sourced],
      ];
      for (const [label, newEvidence, stories] of cases) {
        const v = pitched(newEvidence, stories);
        // Each cites something the rejection did not have, and the probe's own search finds it.
        expect(v.verify, label).toHaveLength(1);
        expect(citationIn(v.verify[0]!, find).status, label).toBe('UNDATED');
        const confirmed = confirmNewEvidence(v, find);
        expect(confirmed.drop, label).toMatchObject({ rule: 'NO_NEW_EVIDENCE', priorDecisionId: 'ledger-t', reason: expect.stringContaining('is not shown to be new: the search gives no date it was published') });
        expect(confirmed.admittedOver, label).toEqual([]);
        // Dated as old as they are, the same.
        const old = find.map((r) => ({ ...r, publishedDate: '2008-06-30' }));
        expect(confirmNewEvidence(v, old).drop, label).toMatchObject({ rule: 'NO_NEW_EVIDENCE', reason: 'resurfaced: the source it names is not new: it was published on 2008-06-30, not after the decision of 2025-11-01 (ledger ledger-t)' });
      }
      // The story's own name in quotes cites no source: every page about the story carries it, the newest included, so
      // nothing is searched for and a page published since the decision that carries the name changes nothing.
      const anniversary = [{ url: 'https://news.example.org/tunguska-event-anniversary', title: 'Tunguska event: the anniversary', publishedDate: '2026-06-30' }];
      for (const named of ['The "Tunguska event" is documented.', 'New: "The Sky That Burned"', 'See "Tunguska event, 1908" and "the Tunguska event of 1908"']) {
        const v = pitched(named, unsourced);
        expect(v, named).toMatchObject({ drop: { rule: 'NO_NEW_EVIDENCE', reason: 'resurfaced without new evidence (ledger ledger-t)' }, verify: [] });
        expect(confirmNewEvidence(v, anniversary), named).toEqual(v);
      }
      // A title that says more than the story's name (two words of its own) is a citation, and a page that carries it,
      // published since the decision, lifts the rejection.
      const more = pitched('The new paper "Tunguska event: the seismic records"', unsourced);
      expect(more.verify).toMatchObject([{ titles: ['Tunguska event: the seismic records'], storyWords: ['sky', 'burned', 'tunguska', 'event'] }]);
      expect(confirmNewEvidence(more, anniversary).drop).toMatchObject({ reason: 'resurfaced: the new evidence it names could not be found (ledger ledger-t)' });
      expect(confirmNewEvidence(more, [{ url: 'https://news.example.org/seismic', title: 'Tunguska event: the seismic records', publishedDate: '2026-06-30' }])).toMatchObject({ drop: null, admittedOver: [{ priorDecisionId: 'ledger-t' }] });
      // The rejection's own page under another address, or reworded, is no citation at all.
      expect(pitched('See https://britannica.com/event/Tunguska-event/', sourced)).toMatchObject({ drop: { rule: 'NO_NEW_EVIDENCE', reason: 'resurfaced without new evidence (ledger ledger-t)' }, verify: [] });
      expect(pitched('The paper "The Tunguska impact, revisited by NASA"', sourced)).toMatchObject({ drop: { rule: 'NO_NEW_EVIDENCE' }, verify: [] });
      // Reworded past what the two titles share beyond the story's name (one word, "impact"), it is a citation: one
      // the rejection's own page, re-dated, does not show, and a search that finds nothing else leaves dropped.
      const reworded = pitched('The paper "NASA revisits the Tunguska impact"', sourced);
      expect(reworded.verify).toMatchObject([{ titles: ['NASA revisits the Tunguska impact'] }]);
      expect(confirmNewEvidence(reworded, [{ ...nasa, snippet: excerpt, publishedDate: '2026-06-30' }]).drop).toMatchObject({ rule: 'NO_NEW_EVIDENCE', reason: 'resurfaced: the new evidence it names could not be found (ledger ledger-t)' });
    });

    it("a source of the story's own research is not new: cited, it names nothing; shown by a search under another name, it is one the channel has", () => {
      const dossier = [
        { url: 'https://www.navy-archive.org/records/1943-10', title: 'Records of October 1943' },
        { url: null, title: 'The Invisible Destroyer Files' },
      ];
      const researched = [prior({ storyKey: 'philadelphia-experiment-1943', ledger: { ...rejected, dossierSources: dossier } })];
      // The rejection's source and the dossier's, as they are compared (an id that names no stored source: as it is).
      expect(knownSources(researched[0]!.ledger!)).toEqual({ urls: ['navy-records.org/logbook', 'navy-archive.org/records/1943-10'], titles: ['the ship logbook of 1943', 'records of october 1943', 'the invisible destroyer files', 'src 1'] });
      // By its URL (in any form) or its title (reworded or not): nothing new, and nothing is searched for.
      for (const known of ['Newly digitised: https://navy-archive.org/records/1943-10', 'See http://www.navy-archive.org/records/1943-10/?ref=pitch', 'A new book, "The Invisible Destroyer Files"', 'The "Invisible Destroyer Files, second edition"', 'See "Records of October 1943"']) {
        const v = verdict(known, researched);
        expect(v.drop, known).toMatchObject(noNewEvidence);
        expect(v.verify, known).toEqual([]);
      }
      // Without the dossier the same citations would be searched for: it is the dossier that makes them known.
      expect(verdict('Newly digitised: https://navy-archive.org/records/1943-10').verify).toHaveLength(1);
      // Cited under a name the dossier does not have, but the result that shows it is the dossier's own page, re-dated
      // since the decision: still one the channel has.
      const known = 'resurfaced: the source it names is one the channel already has on the story (ledger ledger-r)';
      const renamed = verdict('The new "Navy yard disclosures"', researched);
      expect(renamed.verify).toMatchObject([{ titles: ['Navy yard disclosures'] }]);
      const redated = since('https://navy-archive.org/records/1943-10', 'Navy Yard Disclosures, updated');
      expect(citationIn(renamed.verify[0]!, [redated])).toEqual({ status: 'KNOWN', source: 'Navy yard disclosures', url: 'https://navy-archive.org/records/1943-10' });
      expect(confirmNewEvidence(renamed, [redated]).drop).toMatchObject({ ...noNewEvidence, reason: known });
      // Cited at another address (a mobile copy), where the result carries the dossier source's exact title: the same.
      const mobile = verdict('See https://m.navy-archive.org/records/1943-10', researched);
      expect(mobile.verify).toMatchObject([{ urls: ['https://m.navy-archive.org/records/1943-10'] }]);
      expect(confirmNewEvidence(mobile, [since('https://m.navy-archive.org/records/1943-10', 'Records of October 1943')]).drop).toMatchObject({ ...noNewEvidence, reason: known });
      // Another page that shows the cited source, published since the decision, is new.
      expect(confirmNewEvidence(renamed, [redated, since('https://history.example.org/2026/navy-yard-disclosures', 'Inside the Navy Yard Disclosures')])).toMatchObject({
        drop: null,
        admittedOver: [{ source: 'Navy yard disclosures', found: { url: 'https://history.example.org/2026/navy-yard-disclosures', publishedDate: '2026-09-30' } }],
      });
    });

    it('reads when a search says a page was published, and nothing from what names no moment', () => {
      const iso = (raw: string) => publishedAt(raw)?.toISOString() ?? null;
      expect(iso('2026-06-02')).toBe('2026-06-02T00:00:00.000Z');
      expect(iso(' 2026-06-02T08:30:00Z ')).toBe('2026-06-02T08:30:00.000Z');
      expect(iso('2026-06-02T08:30:00')).toBe('2026-06-02T08:30:00.000Z');
      expect(iso('2026-06-02 08:30')).toBe('2026-06-02T08:30:00.000Z');
      expect(iso('2026-06-02T08:30:00+02:00')).toBe('2026-06-02T06:30:00.000Z');
      expect(iso('2026-06-02T08:30:00-0500')).toBe('2026-06-02T13:30:00.000Z');
      expect(iso('2026-06-02T08:30:00+02')).toBe('2026-06-02T06:30:00.000Z');
      expect(iso('2026-06-02T08:30:00.123456Z')).toBe('2026-06-02T08:30:00.123Z');
      expect(iso('Tue, 02 Jun 2026 08:30:00 GMT')).toBe('2026-06-02T08:30:00.000Z');
      expect(iso('Tue, 02 Jun 2026 08:30:00 +0200')).toBe('2026-06-02T06:30:00.000Z');
      for (const unreadable of ['', '   ', 'yesterday', 'June 2026', '2 June 2026', '1637', 'c. 1841', '2026-06', '2026-13-45', '2026-06-02T25:00:00Z', '06/02/2026']) expect(publishedAt(unreadable), unreadable).toBeNull();
      expect(publishedAt(null)).toBeNull();
      expect(publishedAt(undefined)).toBeNull();
    });

    describe('what a second review got past the guard', () => {
      // The story as the review pitched it: under its name and a title, rejected on 2026-06-01, with one source in its research.
      const dossier = [{ url: 'https://www.navy-archive.org/records/1943-10', title: 'Records of October 1943' }];
      const told = (l: Partial<LedgerEntry> = {}) => [prior({ storyKey: 'philadelphia-experiment-1943', texts: ['The Invisible Ship', 'Philadelphia Experiment, 1943'], ledger: { ...rejected, evidence: { sourceIds: [], sources: [] }, dossierSources: dossier, ...l } })];
      const pitched = (newEvidence: string, stories: PriorStory[] = told()) => guard(stories, candidate({ subjectKey: 'Philadelphia Experiment, 1943', title: 'The Invisible Ship', newEvidence }))[0]!;
      const after = '2026-09-30';

      it('a date in quotes, or the story with a date or one more word, cites no source: nothing is searched for (M1)', () => {
        // Each with the page that got the story admitted: published since the decision, its title carrying the quoted words.
        const cases: [string, SearchHit][] = [
          ['Records were released in "March 2026".', { url: 'https://example.org/digest-march', title: 'Shipping news digest, March 2026', publishedDate: after }],
          ['See the "2026 update".', { url: 'https://example.org/x', title: 'Our 2026 update on shipping rates', publishedDate: after }],
          ['See "Philadelphia Experiment 2026".', { url: 'https://example.org/y', title: 'Philadelphia Experiment: 2026 anniversary', publishedDate: after }],
          ['See the "Philadelphia Experiment update".', { url: 'https://example.org/z', title: 'Philadelphia Experiment update', publishedDate: after }],
          ['Opened on "Tuesday 3rd March 2026", then in "Sept 2026" and "the 1940s".', { url: 'https://example.org/w', title: 'Tuesday 3rd March 2026', publishedDate: after }],
        ];
        for (const [text, page] of cases) {
          const v = pitched(text);
          expect(v, text).toMatchObject({ drop: noNewEvidence, verify: [], admittedOver: [] });
          expect(confirmNewEvidence(v, [page]), text).toEqual(v);
        }
        // The words a page about the story carries: its name's and its titles', not the words of a date.
        expect(storyWordsOf(['The Invisible Ship', 'Philadelphia Experiment, 1943', 'philadelphia experiment 1943', 'The 3rd of March, 1943', 'The 1940s'])).toEqual(['invisible', 'ship', 'philadelphia', 'experiment']);
      });

      it('two common words in quotes cite a source only a page about the story can show (M1)', () => {
        const v = pitched('A "new study" came out.');
        expect(v.verify).toMatchObject([{ titles: ['new study'], storyWords: ['invisible', 'ship', 'philadelphia', 'experiment'] }]);
        // The page that got the story admitted: it carries the two words and nothing of the story.
        const coffee = { url: 'https://example.org/coffee', title: 'New study finds coffee is good for you', snippet: 'Three cups a day, researchers say.', publishedDate: after };
        expect(citationIn(v.verify[0]!, [coffee])).toEqual({ status: 'UNRELATED', source: 'new study', url: coffee.url });
        const unrelated = confirmNewEvidence(v, [coffee]);
        expect(unrelated.drop).toMatchObject({ ...noNewEvidence, reason: 'resurfaced: the page a search shows for the source it names says nothing of the story, so it is no evidence for it (ledger ledger-r)' });
        expect(unrelated.admittedOver).toEqual([]);
        // A cited address is held to the same: a page that says nothing of the story is no evidence for it.
        const url = pitched('See https://example.org/coffee');
        expect(confirmNewEvidence(url, [coffee]).drop).toMatchObject({ reason: expect.stringContaining('says nothing of the story') });
        // A page about the story, by its title, its excerpt or its address, shows the same citation as new.
        const about: SearchHit[] = [
          { url: 'https://example.org/a', title: 'New study of the Philadelphia Experiment', publishedDate: after },
          { url: 'https://example.org/b', title: 'New study released', snippet: 'Navy logs on the so-called invisible ship.', publishedDate: after },
          { url: 'https://example.org/philadelphia-experiment/new-study', title: 'New study', publishedDate: after },
        ];
        for (const page of about) expect(confirmNewEvidence(v, [coffee, page]), page.url).toMatchObject({ drop: null, admittedOver: [{ source: 'new study', found: { url: page.url, publishedDate: after } }] });
        // One of the story's words is not the story: "ship" or "experiment" alone is on a page about anything.
        for (const page of [
          { url: 'https://example.org/c', title: 'New study released', snippet: 'Navy logs on the so-called invisible destroyer.', publishedDate: after },
          { url: 'https://example.org/d', title: 'New study: a ship of the line', publishedDate: after },
          { url: 'https://example.org/experiment/new-study', title: 'New study', publishedDate: after },
        ]) {
          expect(citationIn(v.verify[0]!, [page]), page.url).toEqual({ status: 'UNRELATED', source: 'new study', url: page.url });
          expect(confirmNewEvidence(v, [page]).drop, page.url).toMatchObject({ reason: expect.stringContaining('says nothing of the story') });
        }
      });

      it("a source of the story's research is the same source at another address, its title with a site's name after it (M2)", () => {
        const known = { ...noNewEvidence, reason: 'resurfaced: the source it names is one the channel already has on the story (ledger ledger-r)' };
        const copies: [string, string][] = [
          ['https://m.navy-archive.org/records/1943-10', 'Records of October 1943 | Navy Archive'],
          ['https://www.navy-archive.org/records/1943-10?page=1', 'Records of October 1943 - Navy Archive'],
          ['https://www.navy-archive.org/records/1943-10/index.html', 'Records of October 1943 — Navy Archive'],
          ['https://web.archive.org/web/2026/https://www.navy-archive.org/records/1943-10', 'Records of October 1943 : Navy Archive : Free Download'],
          ['https://mirror.example.org/navy/1943-10', 'Navy Archive: the October 1943 records'], // reworded
        ];
        for (const [url, title] of copies) {
          const v = pitched(`See ${url}`);
          // The address is not one the channel has, so it is searched for; the page it shows is.
          expect(v.verify, url).toMatchObject([{ urls: [url] }]);
          const copy = { url, title, snippet, publishedDate: after };
          expect(citationIn(v.verify[0]!, [copy]), url).toEqual({ status: 'KNOWN', source: url, url });
          expect(confirmNewEvidence(v, [copy]), url).toMatchObject({ drop: known, admittedOver: [] });
        }
        // A stored source whose title holds one of the story's words ("ship"), and a stored encyclopedia page mirrored
        // on a host that is on no list: each the same page by what its title says beyond the story's name.
        const more = told({ evidence: { sourceIds: [], sources: [{ url: 'https://www.navy-records.org/logbook/', title: 'The Ship Logbook of 1943' }] }, dossierSources: [...dossier, { url: 'https://en.wikipedia.org/wiki/Philadelphia_Experiment', title: 'Philadelphia Experiment - Wikipedia' }] });
        for (const [url, title] of [
          ['https://records.example.org/navy/logbook-1943', 'The Ship Logbook of 1943 | Navy Records'],
          ['https://www.wikizero.org/wiki/en/Philadelphia_Experiment', 'Philadelphia Experiment - Wikipedia'],
        ] as const) {
          const v = pitched(`See ${url}`, more);
          expect(citationIn(v.verify[0]!, [{ url, title, publishedDate: '2026-11-20' }]), url).toEqual({ status: 'KNOWN', source: url, url });
          expect(confirmNewEvidence(v, [{ url, title, publishedDate: '2026-11-20' }]), url).toMatchObject({ drop: known, admittedOver: [] });
        }
        // A page with another title at a new address is not one of them, and a result with no title is known by none.
        for (const title of ['Deck log of the Eldridge released', '']) {
          const v = pitched('See https://www.history.example.org/philadelphia-experiment/deck-log-2026');
          expect(confirmNewEvidence(v, [{ url: 'https://www.history.example.org/philadelphia-experiment/deck-log-2026', title, publishedDate: after }]).drop, title).toBeNull();
        }
      });

      it("an encyclopedia's page is never new evidence, cited or shown, whatever date a search gives it (S5)", () => {
        expect(LIVING_REFERENCE_HOSTS).toEqual(['wikipedia.org', 'wikiwand.com', 'kiddle.co', 'britannica.com', 'encyclopedia.com', 'newworldencyclopedia.org', 'citizendium.org', 'infoplease.com']);
        // The story's encyclopedia page, not among the stored sources, as a search that dates a page by its last edit shows it.
        const edited = { url: 'https://en.wikipedia.org/wiki/Philadelphia_Experiment', title: 'Philadelphia Experiment - Wikipedia', publishedDate: '2026-11-20' };
        for (const url of [edited.url, 'https://en.m.wikipedia.org/wiki/Philadelphia_Experiment', 'https://www.britannica.com/topic/Philadelphia-Experiment', 'https://www.wikiwand.com/en/Philadelphia_Experiment', 'https://en.wikipedia.org/wiki/Philadelphia_Experiment_(film)']) {
          const v = pitched(`See ${url}.`);
          expect(v, url).toMatchObject({ drop: { rule: 'NO_NEW_EVIDENCE', reason: expect.stringMatching(/^resurfaced: all it names is an encyclopedia's page \([a-z.]+\), which is rewritten all the time and is never new evidence \(ledger ledger-r\)$/) }, verify: [], admittedOver: [] });
          expect(confirmNewEvidence(v, [{ ...edited, url }]), url).toEqual(v);
        }
        expect(newEvidenceIn(`See ${edited.url} and https://www.jstor.org/stable/1`, rejected)).toEqual({ urls: ['https://www.jstor.org/stable/1'], titles: [], reference: [edited.url] });
        // A cited title that only an encyclopedia's page shows: the same, with why; another page that shows it is new.
        const titled = pitched('The "Project Rainbow declassified files"');
        const article = { ...edited, title: 'Philadelphia Experiment: Project Rainbow declassified files - Wikipedia' };
        expect(citationIn(titled.verify[0]!, [article])).toEqual({ status: 'REFERENCE', source: 'Project Rainbow declassified files', url: edited.url });
        expect(confirmNewEvidence(titled, [article]).drop).toMatchObject({ ...noNewEvidence, reason: "resurfaced: the source it names is shown only by an encyclopedia's page (en.wikipedia.org), which is rewritten all the time and is never new evidence (ledger ledger-r)" });
        expect(confirmNewEvidence(titled, [article, { url: 'https://www.archives.example.org/rainbow', title: 'Project Rainbow declassified files', snippet, publishedDate: after }]).drop).toBeNull();
      });

      it('a date that has not come, or is not on the calendar, shows nothing new (S5)', () => {
        const v = pitched('See https://news.example.org/philadelphia-experiment-log');
        const page = { url: 'https://news.example.org/philadelphia-experiment-log', title: 'Navy releases log' };
        const dated = (publishedDate: string) => confirmNewEvidence(v, [{ ...page, publishedDate }]);
        // After the job's clock (NOW, 2026-12-04T09:00Z): refused, by a century or by a second.
        expect(dated('2099-01-01').drop).toMatchObject({ ...noNewEvidence, reason: 'resurfaced: the source it names is not shown to be new: the search dates it 2099-01-01, a day that has not come (ledger ledger-r)' });
        expect(dated('2026-12-04T09:00:01Z').drop).toMatchObject({ reason: expect.stringContaining('a day that has not come') });
        expect(dated('2026-12-05').drop).not.toBeNull();
        expect(citationIn(v.verify[0]!, [{ ...page, publishedDate: '2099-01-01' }])).toMatchObject({ status: 'FUTURE' });
        // Up to the clock's own moment: new.
        for (const ok of ['2026-12-04T09:00:00Z', '2026-12-04', '2026-06-02']) expect(dated(ok).drop, ok).toBeNull();
        // A day or a time that is not on the calendar names no moment: a parser would roll it over to a later day.
        for (const off of ['2026-02-30', '2026-06-31', '2026-06-02T24:00:00Z', '2026-06-02T12:60:00Z', '2027-02-29', '2026-13-01', '0000-00-00', 'Tue, 31 Jun 2026 08:30:00 GMT', 'Mon, 02 Foo 2026 08:30:00 GMT']) {
          expect(publishedAt(off), off).toBeNull();
          expect(dated(off).drop, off).toMatchObject({ reason: expect.stringContaining('the search gives no date it was published') });
        }
        expect(publishedAt('2028-02-29')?.toISOString()).toBe('2028-02-29T00:00:00.000Z');
        expect(publishedAt('2026-06-30T23:59:59Z')?.toISOString()).toBe('2026-06-30T23:59:59.000Z');
      });

      it('a cited address keeps the parentheses it opens and loses what the sentence put after it', () => {
        const cited = (text: string) => newEvidenceIn(text, rejected).urls;
        expect(cited('See https://archive.example.org/wiki/Mary_Celeste_(ship) now')).toEqual(['https://archive.example.org/wiki/Mary_Celeste_(ship)']);
        expect(cited('The log (https://archive.example.org/wiki/Mary_Celeste_(ship)).')).toEqual(['https://archive.example.org/wiki/Mary_Celeste_(ship)']);
        expect(cited('See (https://www.jstor.org/stable/1).')).toEqual(['https://www.jstor.org/stable/1']);
        expect(cited('See https://www.jstor.org/stable/1, and https://www.jstor.org/stable/2; then (https://www.jstor.org/stable/3)!')).toEqual(['https://www.jstor.org/stable/1', 'https://www.jstor.org/stable/2', 'https://www.jstor.org/stable/3']);
        // Found by the address it was cited at.
        const v = pitched('See https://archive.example.org/wiki/Philadelphia_Experiment_(log).');
        expect(confirmNewEvidence(v, [{ url: 'https://archive.example.org/wiki/Philadelphia_Experiment_(log)', title: 'The log', publishedDate: after }]).drop).toBeNull();
      });
    });

    describe('what the re-check of that review found', () => {
      const after = '2026-09-30';
      /** A story rejected on 2026-06-01 (ledger-r), pitched again under its name and a title, with what its research holds. */
      const story = (storyKey: string, title: string, subjectKey: string, dossierSources: { url: string; title: string }[] = []) => {
        const stories = [prior({ storyKey, texts: [title, subjectKey], ledger: { ...rejected, evidence: { sourceIds: [], sources: [] }, dossierSources } })];
        return (newEvidence: string) => guard(stories, candidate({ subjectKey, title, newEvidence }))[0]!;
      };
      // What research on a story holds, as it always does: pages titled with the story's name.
      const research = [
        { url: 'https://www.history.navy.mil/research/library/online-reading-room/title-list-alphabetically/p/philadelphia-experiment.html', title: 'Philadelphia Experiment' },
        { url: 'https://www.livescience.com/philadelphia-experiment', title: 'The Philadelphia Experiment: fact or fiction? | Live Science' },
        { url: 'https://archive.org/details/philadelphiaexperiment', title: 'The Philadelphia Experiment: Project Invisibility' },
      ];
      const ship = (dossier: { url: string; title: string }[]) => story('philadelphia-experiment-1943', 'The Invisible Ship', 'Philadelphia Experiment, 1943', dossier);
      const fresh = 'https://www.navytimes.com/news/2026/09/14/navy-releases-eldridge-deck-logs/';
      const known = 'resurfaced: the source it names is one the channel already has on the story (ledger ledger-r)';

      it("a new article that names the story is not the stored page that is titled with the story's name", () => {
        const article = { url: fresh, title: 'Navy releases Philadelphia Experiment deck logs', snippet: 'The Navy on Monday released the deck logs of USS Eldridge.', publishedDate: '2026-09-14' };
        const found = { url: fresh, publishedDate: '2026-09-14' };
        // Cited by its address, the research holding three pages that name the story (A1) or the one titled as it is named (A7).
        for (const [label, dossier, page] of [
          ['A1', research, article],
          ['A7', [research[0]!], { url: fresh, title: article.title, publishedDate: '2026-09-14' }],
        ] as const) {
          const v = ship([...dossier])(`See ${fresh}`);
          expect(v.verify, label).toMatchObject([{ urls: [fresh] }]);
          expect(citationIn(v.verify[0]!, [page]), label).toMatchObject({ status: 'NEW', url: fresh });
          expect(confirmNewEvidence(v, [page]), label).toMatchObject({ drop: null, admittedOver: [{ over: 'NEW_EVIDENCE', priorDecisionId: 'ledger-r', source: fresh, found }] });
        }
        // Its title does not name the story, its excerpt does (A2): admitted as before.
        const a2 = { url: fresh, title: 'Navy releases Eldridge deck logs', snippet: 'Long tied to the Philadelphia Experiment legend, the destroyer escort ...', publishedDate: '2026-09-14' };
        expect(confirmNewEvidence(ship(research)(`See ${fresh}`), [a2])).toMatchObject({ drop: null, admittedOver: [{ source: fresh, found }] });
        // Cited by its title (A4): a citation, searched for, and admitted on the page that carries it.
        const a4 = ship(research)('See "Navy releases Philadelphia Experiment deck logs" (Navy Times, September 2026).');
        expect(a4.verify).toMatchObject([{ urls: [], titles: ['Navy releases Philadelphia Experiment deck logs'] }]);
        expect(confirmNewEvidence(a4, [{ ...article, snippet: 'x' }])).toMatchObject({ drop: null, admittedOver: [{ source: 'Navy releases Philadelphia Experiment deck logs', found }] });
        // Another title that names the story and says something of its own, against the same research.
        const nyos = story('lake-nyos-disaster-1986', 'The Lake That Killed', 'Lake Nyos disaster, 1986', [
          { url: 'https://en.wikipedia.org/wiki/Lake_Nyos_disaster', title: 'Lake Nyos disaster - Wikipedia' },
          { url: 'https://www.britannica.com/event/Lake-Nyos-disaster', title: 'Lake Nyos disaster | Britannica' },
          { url: 'https://www.bbc.co.uk/news/lake-nyos-30', title: 'The Lake Nyos Disaster, 30 years on' },
        ]);
        const soil = { url: 'https://www.nature-news.example.org/2026/nyos-soil', title: 'New soil samples reopen the Lake Nyos disaster inquiry', publishedDate: after };
        expect(confirmNewEvidence(nyos(`See ${soil.url}`), [soil])).toMatchObject({ drop: null, admittedOver: [{ source: soil.url }] });
        expect(nyos('The paper "New soil samples reopen the Lake Nyos disaster inquiry"').verify).toHaveLength(1);
      });

      it("the research's own pages are still the channel's, at another address or cited by title, by what they say beyond the story's name", () => {
        // Shown at another address, re-dated since the decision, with a site's name after the title or without the story's.
        for (const [url, title] of [
          ['https://m.livescience.com/philadelphia-experiment', 'The Philadelphia Experiment: fact or fiction?'],
          ['https://www.livescience.com/amp/philadelphia-experiment', 'Fact or fiction? The Philadelphia Experiment | Live Science'],
          ['https://web.archive.org/web/2026/https://archive.org/details/philadelphiaexperiment', 'The Philadelphia Experiment: Project Invisibility : Free Download : Internet Archive'],
        ] as const) {
          const v = ship(research)(`See ${url}`);
          expect(citationIn(v.verify[0]!, [{ url, title, publishedDate: after }]), url).toEqual({ status: 'KNOWN', source: url, url });
          expect(confirmNewEvidence(v, [{ url, title, publishedDate: after }]).drop, url).toMatchObject({ rule: 'NO_NEW_EVIDENCE', reason: known });
        }
        // Cited by its title, as titled or reworded: no citation, and nothing is searched for.
        for (const text of ['The book "The Philadelphia Experiment: Project Invisibility"', 'See "Project Invisibility: the Philadelphia Experiment, revised edition"', 'Read "Fact or fiction: the Philadelphia Experiment"']) {
          expect(ship(research)(text), text).toMatchObject({ drop: { rule: 'NO_NEW_EVIDENCE', reason: 'resurfaced without new evidence (ledger ledger-r)' }, verify: [] });
        }
        // A stored title that is only the story's name identifies no page: one shared word beyond it is not the page either.
        const fiction = { url: 'https://www.newsite.example.org/2026/eldridge', title: 'Philadelphia Experiment sailor breaks his silence', publishedDate: after };
        expect(confirmNewEvidence(ship(research)(`See ${fiction.url}`), [fiction]).drop).toBeNull();
      });

      it("a page that shares one common word with the story's name is not about the story: two of its words, or its one", () => {
        const unrelated = (v: GuardVerdict, page: SearchHit) => {
          expect(citationIn(v.verify[0]!, [page]), page.url).toMatchObject({ status: 'UNRELATED', url: page.url });
          const confirmed = confirmNewEvidence(v, [page]);
          expect(confirmed.drop, page.url).toMatchObject({ rule: 'NO_NEW_EVIDENCE', reason: 'resurfaced: the page a search shows for the source it names says nothing of the story, so it is no evidence for it (ledger ledger-r)' });
          expect(confirmed.admittedOver, page.url).toEqual([]);
        };
        // "new study" for the Great Molasses Flood: a page that shares "great", and one whose address holds "wave" (a word of the pitch's own title).
        const flood = story('great-molasses-flood-1919', 'The Molasses Wave', 'Great Molasses Flood, 1919');
        const study = flood('A "new study" came out.');
        expect(study.verify).toMatchObject([{ titles: ['new study'], storyWords: ['molasse', 'wave', 'great', 'flood'] }]);
        unrelated(study, { url: 'https://example.org/coffee', title: 'A great new study finds coffee is good for you', publishedDate: after });
        unrelated(study, { url: 'https://example.org/heat-wave/coffee', title: 'New study finds coffee is good for you', publishedDate: after });
        // "official report" for the Lake Nyos disaster: the report on another disaster, and a cited page on another lake.
        const nyos = story('lake-nyos-disaster-1986', 'The Lake That Killed', 'Lake Nyos disaster, 1986');
        unrelated(nyos('See the "official report".'), { url: 'https://example.org/rail', title: 'Official report on the Santiago rail disaster', publishedDate: after });
        unrelated(nyos('See https://example.org/lake-tahoe-clarity-2026'), { url: 'https://example.org/lake-tahoe-clarity-2026', title: 'Clarity report 2026', publishedDate: after });
        // The honest pages still show the same citations: two of the story's words, in the title, the excerpt or the address.
        for (const page of [
          { url: 'https://example.org/a', title: 'New study of the Great Molasses Flood', publishedDate: after },
          { url: 'https://example.org/b', title: 'A new study, a century on', snippet: 'What the molasses flood of 1919 did to Boston.', publishedDate: after },
          { url: 'https://example.org/boston/molasses-flood/new-study', title: 'New study', publishedDate: after },
        ]) expect(confirmNewEvidence(study, [page]), page.url).toMatchObject({ drop: null, admittedOver: [{ source: 'new study', found: { url: page.url } }] });
        expect(confirmNewEvidence(nyos('See the "official report".'), [{ url: 'https://example.org/nyos', title: 'Lake Nyos: the official report, reissued', publishedDate: after }]).drop).toBeNull();
        // A story whose name is one word is shown by that word (or one of its title's): there is no second to ask for.
        const darvaza = story('darvaza', 'The Door to Hell', 'Darvaza');
        const survey = darvaza('See the "crater survey".');
        expect(survey.verify).toMatchObject([{ storyKey: 'darvaza', storyWords: ['door', 'hell', 'darvaza'] }]);
        expect(confirmNewEvidence(survey, [{ url: 'https://example.org/s', title: 'Darvaza: the crater survey', publishedDate: after }]).drop).toBeNull();
        unrelated(survey, { url: 'https://example.org/t', title: 'Crater survey of the Moon', publishedDate: after });
      });
    });

    it("never lets a story the owner struck at Gate 1 back, whatever the pitch names: the strike is the owner's to lift", () => {
      const struck = [prior({ storyKey: 'philadelphia-experiment-1943', ledger: ledger({ id: 'ledger-s', decisionKey: 'strike:episode-1:K2', stage: 'PITCH', resolvable: true, reason: 'Struck at Gate 1 by owner' }) })];
      const dropped = { rule: 'STRUCK', priorDecisionId: 'ledger-s', resolvable: true, retired: false, reason: 'resurfaced: the owner struck it at Gate 1, and only the owner lifts a strike (ledger ledger-s)' };
      for (const anything of [null, 'Records released in 2027', 'The "same old" story', 'A new book, "The Invisible Destroyer Files", came out in 2027', 'Newly digitised: https://navy-archive.org/records/1943-10']) {
        const v = verdict(anything, struck);
        expect(v.drop, String(anything)).toMatchObject(dropped);
        // Nothing is searched for: no source lifts a strike.
        expect(v.verify, String(anything)).toEqual([]);
        expect(v.admittedOver, String(anything)).toEqual([]);
        // A real source, found and published after the strike: still dropped.
        expect(confirmNewEvidence(v, [since('https://navy-archive.org/records/1943-10', 'The Invisible Destroyer Files')]).drop, String(anything)).toMatchObject(dropped);
      }
      // The same story under another title is matched to the strike all the same.
      const [titled] = guard([prior({ storyKey: 'philadelphia-experiment-1943', texts: ['The Invisible Ship', 'Philadelphia Experiment, 1943'], ledger: struck[0]!.ledger })], candidate({ subjectKey: 'The Philadelphia Experiment', title: 'The Invisible Ship of Philadelphia', newEvidence: 'See https://navy-archive.org/records/1943-10' }));
      expect(titled!.drop).toMatchObject({ rule: 'STRUCK', matchedBy: 'TITLE' });
      // The very source that lifts another rejection (found, new, published after the decision) lifts no strike.
      const sourced = 'Newly digitised: https://navy-archive.org/records/1943-10';
      const results = [since('https://navy-archive.org/records/1943-10', 'Records of October 1943')];
      expect(confirmNewEvidence(verdict(sourced), results).drop).toBeNull();
      expect(confirmNewEvidence(verdict(sourced, struck), results)).toMatchObject({ drop: dropped, admittedOver: [] });
      // A strike that retired the story is a retirement.
      const retired = [prior({ storyKey: 'philadelphia-experiment-1943', ledger: ledger({ id: 'ledger-s', decisionKey: 'strike:episode-1:K2', stage: 'PITCH', resolvable: false, retired: true }) })];
      expect(verdict(null, retired).drop).toMatchObject({ rule: 'RETIRED' });
    });
  });

  it('drops a story already made unless the pitch gives it a new angle', () => {
    const stories = [prior({ storyKey: 'great-molasses-flood-1919', texts: ['The Great Molasses Flood'], catalogue: 'The Great Molasses Flood', ledger: ledger({ id: 'ledger-ok', outcome: 'ACCEPTED', resolvable: true }) })];
    const [made] = guard(stories, candidate({ subjectKey: 'Great Molasses Flood, 1919' }));
    expect(made!.drop).toMatchObject({ rule: 'CATALOGUE', resolvable: true, retired: false, priorDecisionId: 'ledger-ok', reason: 'resurfaced: already made ("The Great Molasses Flood") and pitched without a new angle' });
    const [angle] = guard(stories, candidate({ subjectKey: 'Great Molasses Flood, 1919', newEvidence: 'The angle is new: the court case that followed and changed corporate liability.' }));
    expect(angle!.drop).toBeNull();
    expect(angle!.admittedOver).toEqual([{ storyKey: 'great-molasses-flood-1919', over: 'NEW_ANGLE', priorDecisionId: 'ledger-ok', source: null, found: null }]);
  });

  it('drops a story that is live in another open episode, and lets a decided or unused one through', () => {
    const open = prior({ storyKey: 'tunguska-event-1908', openIn: { episodeId: 'ep-2', candidateKey: 'K3', title: 'The Sky That Exploded' } });
    const [v] = guard([open], candidate({ subjectKey: 'Tunguska event, 1908' }));
    expect(v!.drop).toMatchObject({ rule: 'OPEN_EPISODE', resolvable: true, retired: false, priorDecisionId: null, reason: 'resurfaced: open in another episode (K3 of episode ep-2)' });
    // Accepted, held in reserve or simply pitched before (no ledger row), and in no open episode: pitchable.
    const free = [prior({ storyKey: 'tunguska-event-1908', ledger: ledger({ outcome: 'RESERVE', resolvable: true }) }), prior({ storyKey: 'carrington-event-1859' })];
    expect(guard(free, candidate({ subjectKey: 'Tunguska event, 1908' }), candidate({ key: 'K2', subjectKey: 'Carrington Event, 1859' })).map((x) => x.drop)).toEqual([null, null]);
  });

  it('weighs every match and drops by the strictest rule', () => {
    const stories = [
      prior({ storyKey: 'dyatlov-pass-incident-1959', openIn: { episodeId: 'ep-2', candidateKey: 'K1', title: 'Dyatlov Pass' } }),
      prior({ storyKey: 'dyatlov-pass-1959', texts: ['Dyatlov Pass incident'], ledger: ledger({ id: 'ledger-dp', retired: true }) }),
    ];
    const [v] = guard(stories, candidate({ subjectKey: 'Dyatlov Pass incident, 1959' }));
    expect(v!.drop).toMatchObject({ rule: 'RETIRED', matchedStoryKey: 'dyatlov-pass-1959', matchedBy: 'TITLE' });
  });
});

describe('the theme guard', () => {
  const NOW = new Date('2026-12-04T00:00:00Z');
  const theme = (o: Partial<ThemeEntry>): ThemeEntry => ({ episodeId: 'ep-1', theme: 'Experiments That Went Horribly Wrong', themeKey: 'experiments-went-horribly-wrong', status: 'COMMISSIONING', reason: null, decidedAt: null, createdAt: new Date('2026-11-01T00:00:00Z'), ...o });
  const snapshot = (...themes: ThemeEntry[]): Pick<GuardSnapshot, 'themes'> => ({ themes });
  const same = 'experiments that went horribly wrong';
  const denied = (daysAgo: number) => theme({ status: 'DENIED', reason: 'Too grim for a launch', decidedAt: new Date(NOW.getTime() - daysAgo * 86_400_000) });

  it("refuses an open episode's theme", () => {
    expect(themeKeyOf(same)).toBe('experiments-went-horribly-wrong');
    expect(themeGuard(snapshot(theme({ status: 'PITCHED' })), same, NOW)).toMatchObject({ why: 'OPEN', episodeId: 'ep-1', matchedBy: 'KEY' });
    expect(themeGuard(snapshot(theme({ status: 'PRODUCING' })), same, NOW)).toMatchObject({ why: 'OPEN' });
  });

  it('refuses a theme the owner denied in the last 90 days, with the reason, and allows it after', () => {
    expect(themeGuard(snapshot(denied(10)), same, NOW)).toEqual({ why: 'DENIED', episodeId: 'ep-1', theme: 'Experiments That Went Horribly Wrong', reason: 'Too grim for a launch', matchedBy: 'KEY' });
    expect(themeGuard(snapshot(denied(89)), same, NOW)).not.toBeNull();
    expect(themeGuard(snapshot(denied(91)), same, NOW)).toBeNull();
  });

  it('refuses an open or recently denied theme reworded by a word; a theme that only shares a word with it is another', () => {
    const reworded = 'Experiments That Went Terribly Wrong';
    expect(themeKeyOf(reworded)).not.toBe(themeKeyOf(same));
    expect(themeGuard(snapshot(theme({ status: 'COMMISSIONING' })), reworded, NOW)).toEqual({ why: 'OPEN', episodeId: 'ep-1', theme: 'Experiments That Went Horribly Wrong', reason: null, matchedBy: 'WORDS' });
    expect(themeGuard(snapshot(denied(10)), reworded, NOW)).toEqual({ why: 'DENIED', episodeId: 'ep-1', theme: 'Experiments That Went Horribly Wrong', reason: 'Too grim for a launch', matchedBy: 'WORDS' });
    expect(themeGuard(snapshot(denied(91)), reworded, NOW)).toBeNull();
    // Distinct themes pass: one shared word ("went"), or none.
    expect(themeGuard(snapshot(theme({ status: 'COMMISSIONING' }), denied(10)), 'Inventions That Went Nowhere', NOW)).toBeNull();
    expect(themeGuard(snapshot(theme({ status: 'COMMISSIONING' })), 'Ships That Vanished', NOW)).toBeNull();
    // The same key wins over a reworded one when both are there.
    const two = snapshot(theme({ episodeId: 'ep-2', theme: 'Experiments That Went Badly Wrong', themeKey: 'experiments-went-badly-wrong' }), theme({ status: 'PITCHED' }));
    expect(themeGuard(two, same, NOW)).toMatchObject({ episodeId: 'ep-1', matchedBy: 'KEY' });
  });

  it("a theme repeats another by its words only when it has the same subject, its first content word (the reviewer's eight pairs)", () => {
    const open = (t: string) => snapshot(theme({ status: 'COMMISSIONING', theme: t, themeKey: themeKeyOf(t) }));
    // Four pairs that share their frame and not their subject: different themes, whichever of the two is open.
    const different: [string, string][] = [
      ['Rescues that went horribly wrong', 'Experiments that went horribly wrong'],
      ['Maps that changed the world', 'Inventions that changed the world'],
      ['Animals that fooled the world', 'Hoaxes that fooled the world'],
      ['Discoveries nobody saw coming', 'Disasters nobody saw coming'],
    ];
    for (const [pitched, existing] of different) {
      expect(themeGuard(open(existing), pitched, NOW), `${pitched} / ${existing}`).toBeNull();
      expect(themeGuard(open(pitched), existing, NOW), `${existing} / ${pitched}`).toBeNull();
      expect(themeGuard(snapshot(theme({ status: 'DENIED', theme: existing, themeKey: themeKeyOf(existing), decidedAt: new Date(NOW.getTime() - 86_400_000) })), pitched, NOW), `${pitched} / denied ${existing}`).toBeNull();
      // Their words alone would have refused them: it is the subject that tells them apart.
      expect(rewordsTheme(pitched, existing), `${pitched} / ${existing}`).toBe(false);
      expect(themeSubject(pitched)).not.toBe(themeSubject(existing));
    }
    // Four that are the open theme again: reworded on the same subject (three ways), or with the same key.
    const existing = 'Experiments that went horribly wrong';
    const repeated: [string, 'WORDS' | 'KEY'][] = [
      ['Experiments gone horribly wrong', 'WORDS'],
      ['When experiments go horribly wrong', 'WORDS'],
      ['Experiments That Went Terribly Wrong', 'WORDS'],
      ['experiments that went horribly wrong!', 'KEY'],
    ];
    for (const [pitched, matchedBy] of repeated) {
      expect(themeGuard(open(existing), pitched, NOW), pitched).toEqual({ why: 'OPEN', episodeId: 'ep-1', theme: existing, reason: null, matchedBy });
      if (matchedBy === 'WORDS') expect(themeKeyOf(pitched), pitched).not.toBe(themeKeyOf(existing));
    }
    // The subject is the first content word, whatever its number: a leading question word or article is not it.
    expect(['Experiments that went horribly wrong', 'When an experiment goes wrong', 'The Experiment'].map(themeSubject)).toEqual(['experiment', 'experiment', 'experiment']);
    expect([themeSubject('Maps that changed the world'), themeSubject('The map that changed the world')]).toEqual(['map', 'map']);
    expect(themeSubject('Hoaxes that fooled the world')).toBe(themeSubject('The hoax that fooled the world'));
    expect(themeSubject('Discoveries nobody saw coming')).toBe(themeSubject('The discovery nobody saw coming'));
    expect(themeGuard(open('Maps that changed the world'), 'The map that changed the world', NOW)).toMatchObject({ matchedBy: 'WORDS' });
    expect(themeGuard(open('Hoaxes that fooled the world'), 'The hoax that fooled the whole world', NOW)).toMatchObject({ matchedBy: 'WORDS' });
    // Two words that differ by more than their number are two subjects.
    expect(themeGuard(open('Plans that went horribly wrong'), 'Planes that went horribly wrong', NOW)).toBeNull();
    expect(['Rescues', 'A rescue', 'Witches', 'The witch', 'Heroes', 'A hero', 'Wars', 'War'].map(themeSubject)).toEqual(['rescue', 'rescue', 'witch', 'witch', 'hero', 'hero', 'war', 'war']);
    // The same subject is not enough either: most of the words must be shared too.
    expect(themeGuard(open(existing), 'Experiments on the Moon', NOW)).toBeNull();
    expect(themeSubject('!!!')).toBeNull();
    expect(rewordsTheme('', existing)).toBe(false);
  });

  it("a denied theme does not come back with a word put in front, and a shared first word does not make two themes one (the review's table)", () => {
    const denied = (t: string) => snapshot(theme({ status: 'DENIED', theme: t, themeKey: themeKeyOf(t), decidedAt: new Date(NOW.getTime() - 3 * 86_400_000) }));
    const experiments = 'Experiments that went horribly wrong';
    // [pitched, denied three days ago, what a person says of the two, what the guard says when it says otherwise]
    const table: [string, string, 'same' | 'different', ('same' | 'different')?][] = [
      // The six pairs of the first decision: as decided.
      ['Rescues that went horribly wrong', experiments, 'different'],
      ['Maps that changed the world', 'Inventions that changed the world', 'different'],
      ['Animals that fooled the world', 'Hoaxes that fooled the world', 'different'],
      ['Discoveries nobody saw coming', 'Disasters nobody saw coming', 'different'],
      ['Experiments gone horribly wrong', experiments, 'same'],
      ['When experiments go horribly wrong', experiments, 'same'],
      // The denied theme with a word in front: a word that describes it, a count, a modifier.
      ['Science experiments that went horribly wrong', experiments, 'same'],
      ['Deadly experiments that went horribly wrong', experiments, 'same'],
      ['Five experiments that went horribly wrong', experiments, 'same'],
      ['100 experiments that went horribly wrong', experiments, 'same'],
      ['More experiments that went horribly wrong', experiments, 'same'],
      ["History's experiments that went horribly wrong", experiments, 'same'],
      ['These experiments went horribly wrong', experiments, 'same'],
      ['Great hoaxes that fooled the world', 'Hoaxes that fooled the world', 'same'],
      // Different subjects behind the same count or modifier.
      ['Five rescues that went horribly wrong', 'Five experiments that went horribly wrong', 'different'],
      ['Great escapes of the Cold War', 'Great blunders of the Cold War', 'different'],
      ['Famous heists that went wrong', 'Famous rescues that went wrong', 'different'],
      ["History's maps that changed the world", "History's inventions that changed the world", 'different'],
      ['Plans that went horribly wrong', 'Planes that went horribly wrong', 'different'],
      ['Ghost ships', 'Ghost towns', 'different'],
      // Still wrong (a known issue). Different subjects behind the same describing word, which is no listed
      // modifier: refused, at the cost of one more call for another theme.
      ["The world's strangest wars", "The world's strangest maps", 'different', 'same'],
      ['Lost cities of gold', 'Lost ships of gold', 'different', 'same'],
      ['Secret wars nobody won', 'Secret deals nobody won', 'different', 'same'],
      // And the denied theme turned round, its subject no longer among the first words: allowed.
      ['Horribly wrong: experiments that failed', experiments, 'same', 'different'],
    ];
    expect(table).toHaveLength(24);
    for (const [pitched, existing, person, guardSays = person] of table) {
      const label = `${pitched} / ${existing}`;
      expect(rewordsTheme(pitched, existing) ? 'same' : 'different', label).toBe(guardSays);
      // Whichever of the two was denied.
      expect(rewordsTheme(existing, pitched), label).toBe(guardSays === 'same');
      const problem = themeGuard(denied(existing), pitched, NOW);
      if (guardSays === 'same') expect(problem, label).toMatchObject({ why: 'DENIED', theme: existing, matchedBy: 'WORDS' });
      else expect(problem, label).toBeNull();
    }
    expect(table.filter(([, , person, guardSays = person]) => guardSays === person)).toHaveLength(20);
    // A theme's subjects: its first two content words, a leading count or modifier aside.
    expect(themeSubjects('Five science experiments that went wrong')).toEqual(['science', 'experiment']);
    expect(themeSubjects("The world's 100 most famous hoaxes")).toEqual(['hoax']);
    expect(themeSubjects('Great')).toEqual(['great']);
    expect(themeSubjects('The of')).toEqual([]);
  });

  it('a theme and its plural are one subject: every trailing s, and the es after a sibilant', () => {
    const one: [string, string][] = [
      ['Witnesses who lied in court', 'The witness who lied in court'],
      ['Geniuses who died poor', 'The genius who died poor'],
      ['Classes that changed the world', 'The class that changed the world'],
      ['Hoaxes that fooled the world', 'The hoax that fooled the world'],
      ['Experiments that went horribly wrong', 'Experiment that went horribly wrong'],
      ['Discoveries nobody saw coming', 'The discovery nobody saw coming'],
      ['Heroes nobody remembers', 'The hero nobody remembers'],
      ['Wars nobody won', 'The war nobody won'],
    ];
    for (const [plural, singular] of one) {
      expect(themeSubject(plural), plural).toBe(themeSubject(singular));
      expect(rewordsTheme(plural, singular), plural).toBe(true);
    }
    expect(themeSubject('Plans that went wrong')).not.toBe(themeSubject('Planes that went wrong'));
    // Still wrong (a known issue): a plural that changes the word is another subject to the guard.
    for (const [plural, singular] of [['Thieves who got away', 'The thief who got away'], ['Women who fooled the world', 'A woman who fooled the world']] as const) expect(rewordsTheme(plural, singular), plural).toBe(false);
  });

  it('allows a theme whose episode is over, and any other theme', () => {
    for (const status of ['PUBLISHED', 'CANCELLED', 'REJECTED'] as const) expect(themeGuard(snapshot(theme({ status })), same, NOW)).toBeNull();
    expect(themeGuard(snapshot(theme({})), 'Ships That Vanished', NOW)).toBeNull();
    expect(themeGuard(snapshot(theme({ themeKey: '' })), '', NOW)).toBeNull();
    // An episode still being pitched has no theme yet: nothing repeats it.
    expect(themeGuard(snapshot(theme({ status: 'PITCHING', theme: '', themeKey: '' })), same, NOW)).toBeNull();
  });
});
