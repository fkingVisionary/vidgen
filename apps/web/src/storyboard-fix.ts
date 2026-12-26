import { STORYBOARD_LIMITS, beatsWords, type StoryboardQaFinding, type StoryboardVersionView } from '@docengine/core';

/** What the one-tap fix re-plans: the beats the blocking findings fall in, with the findings as the planner's instructions. */
export interface BlockingFix {
  /** The beats to re-plan, in film order: only beats whose every blocking finding is in the instructions. */
  beatKeys: string[];
  /** The blocking findings the instructions name: the ones this request fixes. */
  findings: StoryboardQaFinding[];
  /** Every blocking finding on a shot or a beat, those not sent this time included (they wait for the next request). */
  total: number;
  /** Blocking findings no beat can be named for (a subject, or the whole version): a re-plan of beats does not reach them. */
  unplaced: number;
  instructions: string;
}

const LEAD = "Fix each blocking finding below. Keep each beat's range and what its narration says; change only what the findings need.";
/** How a doubt is shown, said only when a finding sent is about one: it is the fixed text that costs the most room. */
const DOUBT =
  'Competing versions: show both accounts in the beat (a shot each, each tied to its own claim) or name both in a caption. ' +
  "Words that give one account only: do not declare competing versions; show where that account comes from instead (its claim as the shot's source, the device 'source shown'). " +
  "Never show a disputed or uncertain detail as plain fact: use the device the finding names, and let the narrator's words carry the doubt.";
const DOUBT_KINDS: readonly StoryboardQaFinding['kind'][] = ['DEVICE_UNREALIZED', 'UNCERTAIN_AS_FACT'];

/** What a finding says without the key it starts with ("SH004 declares …", "SH004: …"): the key is the line's own start. */
const bodyOf = (f: StoryboardQaFinding): string => (f.ref && f.detail.startsWith(f.ref) ? f.detail.slice(f.ref.length).replace(/^[\s:]+/, '') : f.detail);

/**
 * The planner's note for these findings: the fixed text, then one line per finding, findings that say the same thing
 * about several shots on one line ("- SH002, SH003: …"). `clip`: no line's text is longer than this.
 */
function noteOf(findings: readonly StoryboardQaFinding[], clip = Infinity): string {
  const lines = new Map<string, string[]>();
  for (const f of findings) {
    const body = bodyOf(f);
    const text = body.length > clip ? `${body.slice(0, Math.max(0, clip - 1))}…` : body;
    lines.set(text, [...(lines.get(text) ?? []), f.ref!]);
  }
  const fixed = findings.some((f) => DOUBT_KINDS.includes(f.kind)) ? `${LEAD} ${DOUBT}` : LEAD;
  return `${fixed}\nFindings:${[...lines].map(([text, refs]) => `\n- ${refs.join(', ')}: ${text}`).join('')}`;
}

/**
 * The one-tap fix for a version's blocking findings (KI-595, NS-7): the beats they fall in (a finding on a shot
 * counts for its beat) and a note that names each finding sent. What it says it fixes is what it sends: when the note
 * cannot hold every finding within the re-plan's limits, beats are taken in film order while all their findings fit,
 * and only those beats are re-planned; the rest wait for the next request. A beat is never re-planned with one of its
 * findings left out. Null when nothing blocks, or when no blocking finding falls in a beat.
 */
export function blockingFix(v: Pick<StoryboardVersionView, 'qa' | 'shots' | 'beats'>): BlockingFix | null {
  const blocking = v.qa.live.filter((f) => f.severity === 'BLOCKING');
  if (!blocking.length) return null;
  const beatOfShot = new Map(v.shots.map((s) => [s.key, s.beatKey]));
  const beats = new Set(v.beats.map((b) => b.key));
  const inBeat = new Map<string, StoryboardQaFinding[]>();
  const seen = new Set<string>();
  let placed = 0;
  for (const f of blocking) {
    const beat = f.ref ? (beatOfShot.get(f.ref) ?? (beats.has(f.ref) ? f.ref : null)) : null;
    if (!beat) continue;
    placed++;
    // The same finding listed twice is one thing to tell the planner, and one thing fixed.
    const same = `${f.ref}\u0000${f.detail}`;
    if (seen.has(same)) continue;
    seen.add(same);
    inBeat.set(beat, [...(inBeat.get(beat) ?? []), f]);
  }
  if (!inBeat.size) return null;
  const order = v.beats.map((b) => b.key).filter((k) => inBeat.has(k));
  const total = order.reduce((n, k) => n + inBeat.get(k)!.length, 0);
  const fits = (findings: readonly StoryboardQaFinding[]) => noteOf(findings).length <= STORYBOARD_LIMITS.instructions;

  let beatKeys: string[] = [];
  let findings: StoryboardQaFinding[] = [];
  for (const key of order) {
    if (beatKeys.length >= STORYBOARD_LIMITS.beatsPerSection) break;
    const next = [...findings, ...inBeat.get(key)!];
    if (!fits(next)) continue;
    beatKeys = [...beatKeys, key];
    findings = next;
  }
  let instructions = noteOf(findings);
  if (!beatKeys.length) {
    // Not even the first beat's findings fit whole: that beat alone, each finding cut to an equal share of the room.
    beatKeys = [order[0]!];
    findings = inBeat.get(order[0]!)!;
    const room = STORYBOARD_LIMITS.instructions - noteOf([]).length - (findings.some((f) => DOUBT_KINDS.includes(f.kind)) ? DOUBT.length + 1 : 0);
    const prefix = Math.max(...findings.map((f) => `\n- ${f.ref}: `.length));
    instructions = noteOf(findings, Math.max(1, Math.floor(room / findings.length) - prefix)).slice(0, STORYBOARD_LIMITS.instructions);
  }
  return { beatKeys, findings, total, unplaced: blocking.length - placed, instructions };
}

/**
 * The one-tap fix in the page's words. The number on the button is the number of findings the request names. A finding
 * that stops an approval is a "thing to put right first" here too, as in the list it stands over (KI-993).
 */
export interface FixWords {
  title: string;
  button: string;
  /** What is re-planned, in the sentence that confirms it is paid for too: "beat 1", "beats 1 and 3". */
  beats: string;
  /**
   * What the tick confirms the paid job is for, after the beats it names ("to fix 9 of the 20 things to put right now;
   * the rest after").
   */
  confirm: string;
  /** Said when some findings wait: how many, and how they are fixed. Null when every one is sent. */
  rest: string | null;
  /** Said when some of what stops the approval is in no beat: the re-plan does not reach it. Null when all of it is. */
  elsewhere: string | null;
}

export function fixWords(fix: Pick<BlockingFix, 'findings' | 'total' | 'beatKeys' | 'unplaced'>): FixWords {
  const n = fix.findings.length;
  const left = fix.total - n;
  const all = n === 1 ? 'the one thing to put right first' : `the ${n} things to put right first`;
  const beats = beatsWords(fix.beatKeys);
  const one = fix.unplaced === 1;
  const others = one ? '1 other thing to put right is' : `${fix.unplaced} other things to put right are`;
  const elsewhere = fix.unplaced > 0 ? `${others} not in a beat, so this does not reach ${one ? 'it' : 'them'}.` : null;
  if (left <= 0) {
    return {
      title: n === 1 ? `Fix ${all}` : `Fix ${all}, in one go`,
      button: `Fix ${n === 1 ? 'it' : `these ${n}`}`,
      beats,
      confirm: `to fix ${all}`,
      rest: null,
      elsewhere,
    };
  }
  return {
    title: `Fix ${n} of the ${fix.total} things to put right now`,
    button: `Fix ${n} of these ${fix.total} now; the rest after`,
    beats,
    confirm: `to fix ${n} of the ${fix.total} things to put right now; the rest after`,
    rest: `One request has room for ${n} of the ${fix.total}. The other ${left} ${left === 1 ? 'waits' : 'wait'}: fix ${left === 1 ? 'it' : 'them'} the same way once the new version is saved (a second paid job).`,
    elsewhere,
  };
}
