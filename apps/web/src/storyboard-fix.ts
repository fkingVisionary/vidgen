import { STORYBOARD_LIMITS, type StoryboardQaFinding, type StoryboardVersionView } from '@docengine/core';

/** What the one-tap fix re-plans: the beats the blocking findings fall in, with the findings as the planner's instructions. */
export interface BlockingFix {
  /** The beats to re-plan, in film order. */
  beatKeys: string[];
  /** The blocking findings it addresses (those on a shot or a beat). */
  findings: StoryboardQaFinding[];
  /** Blocking findings no beat can be named for (a subject, or the whole version): a re-plan of beats does not reach them. */
  unplaced: number;
  instructions: string;
}

const GUIDE =
  "Fix every blocking QA finding listed below. Keep each beat's range and what its narration says, and change only what the findings need. " +
  'Where a shot uses competing versions, show both accounts in the beat (a shot for each, each tied to its own claim) or name both accounts in a caption. ' +
  "If the words over a beat give only one account, do not declare competing versions there: show where that account comes from instead (its claim as the shot's source, the device 'source shown'). " +
  "A disputed or uncertain detail is never shown as plain fact: use competing versions, the source shown or a labelled legend, as the finding says, and let the narrator's words carry the doubt.";

/**
 * The one-tap fix for a version's blocking findings (KI-595): the beats they
 * fall in (a finding on a shot counts for its beat) and instructions that
 * name each finding, within the re-plan's limits. Null when nothing blocks,
 * or when no blocking finding falls in a beat.
 */
export function blockingFix(v: Pick<StoryboardVersionView, 'qa' | 'shots' | 'beats'>): BlockingFix | null {
  const blocking = v.qa.live.filter((f) => f.severity === 'BLOCKING');
  if (!blocking.length) return null;
  const beatOfShot = new Map(v.shots.map((s) => [s.key, s.beatKey]));
  const beats = new Set(v.beats.map((b) => b.key));
  const keys = new Set<string>();
  const findings: StoryboardQaFinding[] = [];
  for (const f of blocking) {
    const beat = f.ref ? (beatOfShot.get(f.ref) ?? (beats.has(f.ref) ? f.ref : null)) : null;
    if (!beat) continue;
    keys.add(beat);
    findings.push(f);
  }
  if (!keys.size) return null;
  const beatKeys = v.beats
    .map((b) => b.key)
    .filter((k) => keys.has(k))
    .slice(0, STORYBOARD_LIMITS.beatsPerSection);
  let instructions = `${GUIDE}\nFindings:`;
  for (const f of findings) {
    const line = `\n- ${f.ref}: ${f.detail}`;
    if (instructions.length + line.length > STORYBOARD_LIMITS.instructions) break;
    instructions += line;
  }
  return { beatKeys, findings, unplaced: blocking.length - findings.length, instructions };
}
