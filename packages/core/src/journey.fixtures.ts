import type { EpisodeCandidateStatus, EpisodeSegmentStatus, EpisodeStatus } from './enums.ts';
import type { CandidateView, EpisodeSegmentView } from './contracts/episode.ts';
import type { EpisodeJourneyInput, EpisodeJourneyStory } from './journey.ts';

/**
 * Episodes as the journey reads them (the merged episode contracts and each story's row), for its tests: the pilot of
 * "Say What?", "Fixes that backfired", three stories at different steps.
 */

const id = (n: number, kind: string) => `0193b3c0-0000-7000-8000-${kind}${String(n).padStart(12 - kind.length, '0')}`;

export function candidate(n: number, title: string, era: string, status: EpisodeCandidateStatus, over: Partial<CandidateView> = {}): CandidateView {
  return {
    id: id(n, 'c'),
    candidateKey: `K${n}`,
    storyKey: `story-${n}`,
    status,
    title,
    subjectKey: `subject-${n}`,
    hook: `${title}: the hook`,
    premise: 'A fix that made things worse.',
    angle: 'The cure was the cause.',
    evidenceNotes: '',
    subject: title,
    era,
    region: '',
    tone: 'ABSURD',
    newEvidence: null,
    risks: [],
    pitchScores: {},
    pitchScore: 7,
    probe: null,
    rank: n,
    projectId: status === 'PITCHED' || status === 'UNUSED' || status === 'DROPPED' ? null : id(n, 'a'),
    commissionScore: null,
    band: null,
    decisions: [],
    ...over,
  };
}

export function segment(position: number, story: number | null, status: EpisodeSegmentStatus): EpisodeSegmentView {
  return {
    id: id(position, 'd'),
    orderVersion: 1,
    position,
    role: story === null ? 'TRANSITION' : 'STORY',
    segmentKey: story === null ? `T${position}` : `S${story}`,
    storyProjectId: story === null ? null : id(story, 'a'),
    candidateId: story === null ? null : id(story, 'c'),
    plannedSec: { min: 300, max: 420 },
    durationMs: status === 'RENDERED' ? 360_000 : null,
    status,
    error: status === 'FAILED' ? 'The render failed' : null,
  };
}

/** Story n's own row. */
export const story = (n: number, status: EpisodeJourneyStory['status'], over: Partial<EpisodeJourneyStory> = {}): EpisodeJourneyStory => ({ projectId: id(n, 'a'), status, failedFromStatus: null, working: false, ...over });

const STORIES = [
  [1, "Hanoi's rats", '1902'],
  [2, "Rome's prices", '301 AD'],
  [3, 'Clipped coins', '1620s'],
] as const;

/** The pilot's three stories as candidates, all holding their slots (and two left out: one rejected, one unused). */
export const picks = (status: EpisodeCandidateStatus = 'ACCEPTED'): CandidateView[] => [
  ...STORIES.map(([n, title, era]) => candidate(n, title, era, status)),
  candidate(4, 'The silver brothers', '1980', 'REJECTED', { rank: 4 }),
  candidate(5, 'Bonds for nowhere', '1822', 'UNUSED', { rank: 5 }),
];

export function episode(status: EpisodeStatus, o: { stories?: EpisodeJourneyStory[]; segments?: EpisodeSegmentView[]; candidates?: CandidateView[]; hold?: EpisodeJourneyInput['episode']['hold']; left?: EpisodeJourneyInput['left']; storiesTarget?: number; pilot?: boolean } = {}): EpisodeJourneyInput {
  return {
    episode: { status, storiesTarget: o.storiesTarget ?? 3, pilot: o.pilot ?? true, hold: o.hold ?? null, candidates: o.candidates ?? picks(), segments: o.segments ?? [] },
    stories: o.stories ?? [],
    ...(o.left !== undefined ? { left: o.left } : {}),
  };
}

/** About 1 h 40 min of machine work left, as the progress model would estimate it. */
export const LEFT_100_MIN = { lowSec: 4000, midSec: 6000, highSec: 8000, basis: 'SEEDED' as const };

/** The running order: an opening, the three stories with a link between each, a goodbye. */
export const order = (s1: EpisodeSegmentStatus, s2: EpisodeSegmentStatus, s3: EpisodeSegmentStatus): EpisodeSegmentView[] => [segment(1, null, 'RENDERED'), segment(2, 1, s1), segment(3, null, 'RENDERED'), segment(4, 2, s2), segment(5, null, 'PLANNED'), segment(6, 3, s3)];

/** 03: animating story 2 of 3. Story 1 is rendered, story 2 renders now, story 3 waits its turn. */
export const ANIMATING_STORY_2 = episode('PRODUCING', {
  stories: [story(1, 'STORYBOARD_APPROVED'), story(2, 'STORYBOARD_APPROVED', { working: true }), story(3, 'STORYBOARD_APPROVED')],
  segments: order('RENDERED', 'PLANNED', 'PLANNED'),
  left: LEFT_100_MIN,
});

/** Writing: story 1 is written and waits for the order, stories 2 and 3 are being written. */
export const WRITING_2_AND_3 = episode('SCRIPTING', {
  stories: [story(1, 'SCRIPT_APPROVED'), story(2, 'SCRIPT_DRAFT', { working: true }), story(3, 'STORY_ARCHITECTING', { working: true })],
  left: { lowSec: 300, midSec: 600, highSec: 900, basis: 'MEASURED' },
});
