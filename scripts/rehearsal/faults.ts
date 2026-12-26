import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * What goes wrong in a rehearsal, and what its scripted services remember (KI-985). The driver (journey.ts) and the
 * server are two programs with one directory between them: the driver writes a file there just before the tap that is
 * to meet a fault, and the scripted service the tap reaches takes the file away when the fault has happened.
 */

/** What the driver can make go wrong, each at the step its name says. */
export const REHEARSAL_FAULTS = [
  /** The next story outline fails its own check. */
  'story-check',
  /** The fact checker leaves one critical note open on the next script. */
  'script-check',
  /** The same on the presenter's lines. */
  'presenter-check',
  /** The Judge sends the next running order back and asks to drop a story that is already made. */
  'judge-drop',
  /** The model is overloaded at the next storyboard call (the job is tried again by itself). */
  'model-busy',
  /** The first beat of a storyboard cannot be planned, however often it is asked for, until the driver says so. */
  'board-check',
  /** The drawing service is down until the driver takes the file away: the render waits for it. */
  'pictures-down',
  /** The drawing service's account is empty until the driver takes the file away: the render stops. */
  'no-credit',
  /** The voice service is down until the driver takes the file away (the recording fails, and waits for a Retry). */
  'voice-down',
] as const;
export type RehearsalFault = (typeof REHEARSAL_FAULTS)[number];

/**
 * How long a scripted answer takes (REHEARSAL_PACE_MS, 0: none). A step that is done within a second is never seen
 * under way, and no picture of it could be taken.
 */
export const pace = (times = 1): Promise<void> => {
  const ms = Number(process.env.REHEARSAL_PACE_MS ?? 0) * times;
  return ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve();
};

/** What the owner types after watching story 1: as long as a real note is (over 500 characters, of 1,000 at most). */
export const FIX_THIS =
  'I watched it twice on my phone. The opening is good, but in the second scene the presenter stands in front of ' +
  'the map, so the names of the towns cannot be read: please move him to the side or show the map alone for a ' +
  'moment. The coins are talked about for a while before one is seen; show one as soon as it is named. In the market ' +
  'scene the people stand very still for a long time, let them do something while the prices are read out. The music ' +
  'is a little loud under the quote near the end. And the last picture stays on the screen too long after the final ' +
  'sentence, so cut it shorter. Everything else is right, please leave it as it is.';
/** What the memory calls a staging whose prompt held the whole of FIX_THIS. */
export const FIX_READ = 'stagings that read the whole of "Fix this"';

/**
 * Whether a prompt holds all of FIX_THIS. Each sentence is looked for by itself: a long note reaches the choreographer
 * as several lines with a few words before each (fixLines, KI-968). One cut short, or without its beginning or its
 * middle, does not count (KI-985).
 */
export const holdsWholeFix = (prompt: string): boolean =>
  FIX_THIS.split(/(?<=\.) /).every((sentence) => prompt.includes(sentence));

export const faultFile = (dir: string, name: RehearsalFault): string => resolve(dir, `fault-${name}`);
const memoryFile = (dir: string): string => resolve(dir, 'scripted-state.json');

/** A fresh rehearsal: nothing is remembered, and nothing is waiting to go wrong. */
export function forgetRehearsal(dir: string): void {
  for (const file of [memoryFile(dir), ...REHEARSAL_FAULTS.map((f) => faultFile(dir, f))])
    rmSync(file, { force: true });
}

/**
 * What the scripted services count, kept in $REHEARSAL_DIR/scripted-state.json. A run is played in parts, and a count
 * in the server's memory began again with every part: a second story then drew its cast under the first story's keys,
 * and what is to happen once happened once a part.
 */
export class RehearsalMemory {
  private readonly file: string;
  private readonly counts: Record<string, number>;

  constructor(private readonly dir = process.env.REHEARSAL_DIR ?? '.') {
    this.file = memoryFile(dir);
    this.counts = existsSync(this.file) ? (JSON.parse(readFileSync(this.file, 'utf8')) as Record<string, number>) : {};
  }

  count(what: string): number {
    return this.counts[what] ?? 0;
  }

  /** One more of `what`; the new count. */
  next(what: string): number {
    const n = this.count(what) + 1;
    this.counts[what] = n;
    writeFileSync(this.file, JSON.stringify(this.counts, null, 2));
    return n;
  }

  /** Whether the driver asked for this fault. It happens once: the file is taken away. */
  fault(name: RehearsalFault): boolean {
    const asked = this.faultStands(name);
    if (asked) rmSync(faultFile(this.dir, name));
    return asked;
  }

  /** The same for a service that stays down until the driver takes the file away. */
  faultStands(name: RehearsalFault): boolean {
    return existsSync(faultFile(this.dir, name));
  }
}
