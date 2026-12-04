import { describe, expect, it } from 'vitest';
import { namesNewEvidence, resurfacingGuard, storyKeyOf, themeGuard, themeKeyOf, type GuardCandidate, type GuardSnapshot, type LedgerEntry, type PriorStory, type ThemeEntry } from './guard.ts';

const DECIDED = new Date('2026-06-01T12:00:00Z');
const ledger = (o: Partial<LedgerEntry> = {}): LedgerEntry => ({
  id: 'ledger-1',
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
    const [v] = guard(stories, candidate({ subjectKey: 'Philadelphia Experiment, 1943', newEvidence: 'Declassified in 2027: "Project Rainbow Logbooks" at https://archive.example.org/rainbow' }));
    expect(v!.drop).toMatchObject({ rule: 'RETIRED', retired: true, reason: 'resurfaced: the story is retired (ledger ledger-1)' });
    expect(v!.admittedOver).toEqual([]);
  });

  it('admits a story rejected as resolvable only with new evidence the rejection did not rest on', () => {
    const rejected = ledger({ id: 'ledger-r', resolvable: true, evidence: { sourceIds: ['src-1'], sources: [{ url: 'https://www.archive.example.org/logbook/', title: 'The Ship Logbook of 1943' }] } });
    const stories = [prior({ storyKey: 'philadelphia-experiment-1943', ledger: rejected })];
    const verdict = (newEvidence: string | null) => guard(stories, candidate({ subjectKey: 'Philadelphia Experiment, 1943', newEvidence }))[0]!;
    // Nothing new: dropped, as resolvable as before.
    for (const nothing of [null, '', '   ', 'More sources exist now.', 'See https://archive.example.org/logbook', 'The "Ship Logbook of 1943" again', 'A 1943 report', 'Reported in 2026']) {
      expect(verdict(nothing).drop, String(nothing)).toMatchObject({ rule: 'NO_NEW_EVIDENCE', resolvable: true, retired: false, priorDecisionId: 'ledger-r', reason: 'resurfaced without new evidence (ledger ledger-r)' });
    }
    // A source URL or title not among its sources, or a date after the decision: admitted over the rejection.
    for (const something of ['Newly digitised: https://navy.example.mil/records/1943-10', 'A new book, "The Invisible Destroyer Files", 2024', 'Records released in 2027', 'Released 2026-09-30 by the navy']) {
      const v = verdict(something);
      expect(v.drop, something).toBeNull();
      expect(v.admittedOver).toEqual([{ storyKey: 'philadelphia-experiment-1943', over: 'NEW_EVIDENCE', priorDecisionId: 'ledger-r' }]);
    }
    expect(namesNewEvidence('Released 2026-06-01 by the navy', rejected)).toBe(false);
    expect(namesNewEvidence('Released 2026-06-02 by the navy', rejected)).toBe(true);
  });

  it('drops a story already made unless the pitch gives it a new angle', () => {
    const stories = [prior({ storyKey: 'great-molasses-flood-1919', texts: ['The Great Molasses Flood'], catalogue: 'The Great Molasses Flood', ledger: ledger({ id: 'ledger-ok', outcome: 'ACCEPTED', resolvable: true }) })];
    const [made] = guard(stories, candidate({ subjectKey: 'Great Molasses Flood, 1919' }));
    expect(made!.drop).toMatchObject({ rule: 'CATALOGUE', resolvable: true, retired: false, priorDecisionId: 'ledger-ok', reason: 'resurfaced: already made ("The Great Molasses Flood") and pitched without a new angle' });
    const [angle] = guard(stories, candidate({ subjectKey: 'Great Molasses Flood, 1919', newEvidence: 'The angle is new: the court case that followed and changed corporate liability.' }));
    expect(angle!.drop).toBeNull();
    expect(angle!.admittedOver).toEqual([{ storyKey: 'great-molasses-flood-1919', over: 'NEW_ANGLE', priorDecisionId: 'ledger-ok' }]);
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
  const key = themeKeyOf('experiments that went horribly wrong');

  it("refuses an open episode's theme", () => {
    expect(themeGuard(snapshot(theme({ status: 'PITCHED' })), key, NOW)).toMatchObject({ why: 'OPEN', episodeId: 'ep-1' });
    expect(themeGuard(snapshot(theme({ status: 'PRODUCING' })), key, NOW)).toMatchObject({ why: 'OPEN' });
  });

  it('refuses a theme the owner denied in the last 90 days, with the reason, and allows it after', () => {
    const denied = (daysAgo: number) => theme({ status: 'DENIED', reason: 'Too grim for a launch', decidedAt: new Date(NOW.getTime() - daysAgo * 86_400_000) });
    expect(themeGuard(snapshot(denied(10)), key, NOW)).toEqual({ why: 'DENIED', episodeId: 'ep-1', theme: 'Experiments That Went Horribly Wrong', reason: 'Too grim for a launch' });
    expect(themeGuard(snapshot(denied(89)), key, NOW)).not.toBeNull();
    expect(themeGuard(snapshot(denied(91)), key, NOW)).toBeNull();
  });

  it('allows a theme whose episode is over, and any other theme', () => {
    for (const status of ['PUBLISHED', 'CANCELLED', 'REJECTED'] as const) expect(themeGuard(snapshot(theme({ status })), key, NOW)).toBeNull();
    expect(themeGuard(snapshot(theme({})), themeKeyOf('Ships That Vanished'), NOW)).toBeNull();
    expect(themeGuard(snapshot(theme({ themeKey: '' })), '', NOW)).toBeNull();
  });
});
