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
      const decided = new Date('2025-11-01T00:00:00Z');
      const britannica = { url: 'https://www.britannica.com/event/Tunguska-event', title: 'Tunguska event | Britannica' };
      const nasa = { url: 'https://www.nasa.gov/tunguska-revisited', title: 'The Tunguska Impact Revisited' };
      const find: SearchHit[] = [
        { url: 'https://en.wikipedia.org/wiki/Tunguska_event', title: 'Tunguska event - Wikipedia' },
        britannica,
        { url: 'https://www.smithsonianmag.com/science-nature/what-blew-up-over-tunguska', title: 'What Blew Up Over Tunguska? | Smithsonian' },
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
      expect(pitched('The paper "NASA revisits the Tunguska impact"', sourced)).toMatchObject({ drop: { rule: 'NO_NEW_EVIDENCE' }, verify: [] });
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

  it('allows a theme whose episode is over, and any other theme', () => {
    for (const status of ['PUBLISHED', 'CANCELLED', 'REJECTED'] as const) expect(themeGuard(snapshot(theme({ status })), same, NOW)).toBeNull();
    expect(themeGuard(snapshot(theme({})), 'Ships That Vanished', NOW)).toBeNull();
    expect(themeGuard(snapshot(theme({ themeKey: '' })), '', NOW)).toBeNull();
    // An episode still being pitched has no theme yet: nothing repeats it.
    expect(themeGuard(snapshot(theme({ status: 'PITCHING', theme: '', themeKey: '' })), same, NOW)).toBeNull();
  });
});
