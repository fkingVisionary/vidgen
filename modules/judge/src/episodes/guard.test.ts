import { describe, expect, it } from 'vitest';
import { confirmNewEvidence, newEvidenceIn, resurfacingGuard, storyKeyOf, themeGuard, themeKeyOf, type GuardCandidate, type GuardSnapshot, type LedgerEntry, type PriorStory, type ThemeEntry } from './guard.ts';

const DECIDED = new Date('2026-06-01T12:00:00Z');
/** The guard's clock in these tests: a year after the decision. */
const NOW = new Date('2027-06-01T00:00:00Z');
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
  ...o,
});
const prior = (o: Partial<PriorStory> & Pick<PriorStory, 'storyKey'>): PriorStory => ({ texts: [o.storyKey.replace(/-/g, ' ')], ledger: null, catalogue: null, openIn: null, ...o });
const candidate = (o: Partial<GuardCandidate> & Pick<GuardCandidate, 'subjectKey'>): GuardCandidate => ({ key: 'K1', title: o.subjectKey, storyKey: storyKeyOf(o.subjectKey), newEvidence: null, ...o });
const guard = (stories: PriorStory[], ...candidates: GuardCandidate[]) => resurfacingGuard({ stories }, candidates, NOW);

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

    it('drops what names nothing new: no evidence, its own sources (reworded or not), old or future dates, counts, unusable URLs', () => {
      for (const nothing of [
        null,
        '',
        '   ',
        'More sources exist now.',
        'See https://navy-records.org/logbook',
        'See http://www.navy-records.org/logbook/?utm_source=pitch',
        'The "Ship Logbook of 1943" again',
        'The "Ship Logbook 1943, US Navy" edition', // its own source, reworded
        'A 1943 report',
        'Eyewitness reports from 1943 and 1955.',
        'Reported in 2026', // the decision's own year
        'Released 2026-06-01 by the navy', // the decision's day
        'Over 2500 pages were released.', // a count, not a year
        'A 2027 survey found more.', // a number before a noun is not read as a year
        'A new expedition is planned in 2031.', // the future
        'Due out on 2027-09-01.', // a date after now
        'See https://archive.example.invalid/philadelphia-files-1943', // no public source has that address
      ]) {
        const v = verdict(nothing);
        expect(v.drop, String(nothing)).toMatchObject(noNewEvidence);
        expect(v.verify, String(nothing)).toEqual([]);
      }
    });

    it('admits on a date since the decision, not after now, read as a date', () => {
      for (const dated of ['Records released in 2027', 'Released 2026-09-30 by the navy', 'In March 2027 the navy opened its logs', 'Opened mid-2027', 'A survey (2027) found the logs']) {
        const v = verdict(dated);
        expect(v.drop, dated).toBeNull();
        expect(v.verify, dated).toEqual([]);
        expect(v.admittedOver).toEqual([{ storyKey: 'philadelphia-experiment-1943', over: 'NEW_EVIDENCE', priorDecisionId: 'ledger-r', source: null }]);
      }
      expect(newEvidenceIn('Released 2026-06-02 by the navy, again on 2027-05-31, and due on 2027-06-02', rejected, NOW).dates).toEqual(['2026-06-02', '2027-05-31']);
      expect(newEvidenceIn('In 2027, since 2026, until 2031, 2500 pages, March 2027, (1999)', rejected, NOW).dates).toEqual(['2027', '2027']);
    });

    it('admits on a cited source only once a search finds it; a source no search finds drops the story', () => {
      const cases: [string, { urls: string[]; titles: string[] }][] = [
        ['Newly digitised: https://navy-archive.org/records/1943-10.', { urls: ['https://navy-archive.org/records/1943-10'], titles: [] }],
        ['There are "new documents" now.', { urls: [], titles: ['new documents'] }],
        ['A new book, "The Invisible Destroyer Files", came out in 2024', { urls: [], titles: ['The Invisible Destroyer Files'] }],
      ];
      for (const [text, cited] of cases) {
        const v = verdict(text);
        expect(v.drop, text).toBeNull();
        expect(v.verify, text).toEqual([{ storyKey: 'philadelphia-experiment-1943', priorDecisionId: 'ledger-r', matchedBy: 'KEY', matched: 'philadelphia-experiment-1943', ...cited }]);
        // The search results do not show it: dropped, with why.
        const unseen = confirmNewEvidence(v, [{ url: 'https://navy-archive.org/records/1943-11', title: 'Unrelated documents of the Navy, 1943' }]);
        expect(unseen.drop, text).toMatchObject({ ...noNewEvidence, matchedStoryKey: 'philadelphia-experiment-1943', reason: 'resurfaced: the new evidence it names could not be found (ledger ledger-r)' });
        expect(unseen.admittedOver).toEqual([]);
      }
      // Found: the URL in another form, a title as words of a page's title, a long cited title holding the page's.
      const url = confirmNewEvidence(verdict(cases[0]![0]), [{ url: 'https://www.navy-archive.org/records/1943-10/?utm_campaign=x', title: 'Records' }]);
      expect(url).toMatchObject({ drop: null, verify: [], admittedOver: [{ storyKey: 'philadelphia-experiment-1943', over: 'NEW_EVIDENCE', priorDecisionId: 'ledger-r', source: 'https://navy-archive.org/records/1943-10' }] });
      const words = confirmNewEvidence(verdict(cases[1]![0]), [{ url: 'https://navy-archive.org/a', title: 'New Documents on the Philadelphia Experiment' }]);
      expect(words.admittedOver[0]!.source).toBe('new documents');
      expect(confirmNewEvidence(verdict(cases[1]![0]), [{ url: 'https://navy-archive.org/b', title: 'Renew documents online' }]).drop).not.toBeNull();
      const book = confirmNewEvidence(verdict(cases[2]![0]), [{ url: 'https://books.org/c', title: 'Invisible Destroyer Files' }]);
      expect(book.drop).toBeNull();
      expect(confirmNewEvidence(verdict(cases[2]![0]), [{ url: 'https://books.org/d', title: 'Files' }]).drop).not.toBeNull();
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
        // A real source, found: still dropped.
        expect(confirmNewEvidence(v, [{ url: 'https://navy-archive.org/records/1943-10', title: 'The Invisible Destroyer Files' }]).drop, String(anything)).toMatchObject(dropped);
      }
      // The same story under another title is matched to the strike all the same.
      const [titled] = guard([prior({ storyKey: 'philadelphia-experiment-1943', texts: ['The Invisible Ship', 'Philadelphia Experiment, 1943'], ledger: struck[0]!.ledger })], candidate({ subjectKey: 'The Philadelphia Experiment', title: 'The Invisible Ship of Philadelphia', newEvidence: 'See https://navy-archive.org/records/1943-10' }));
      expect(titled!.drop).toMatchObject({ rule: 'STRUCK', matchedBy: 'TITLE' });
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
    expect(angle!.admittedOver).toEqual([{ storyKey: 'great-molasses-flood-1919', over: 'NEW_ANGLE', priorDecisionId: 'ledger-ok', source: null }]);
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

  it('allows a theme whose episode is over, and any other theme', () => {
    for (const status of ['PUBLISHED', 'CANCELLED', 'REJECTED'] as const) expect(themeGuard(snapshot(theme({ status })), same, NOW)).toBeNull();
    expect(themeGuard(snapshot(theme({})), 'Ships That Vanished', NOW)).toBeNull();
    expect(themeGuard(snapshot(theme({ themeKey: '' })), '', NOW)).toBeNull();
    // An episode still being pitched has no theme yet: nothing repeats it.
    expect(themeGuard(snapshot(theme({ status: 'PITCHING', theme: '', themeKey: '' })), same, NOW)).toBeNull();
  });
});
