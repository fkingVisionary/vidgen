/**
 * Checks that never count in checksPassed: information (no music, sounds that could not be had, what is left of
 * continuity at the cuts within one place: KI-740, what was asked to fly where it cannot: KI-802, who is left standing
 * in a solid thing at their feet: KI-816, whose head is left on the set's painted lines: KI-829, what became of a
 * person staged twice in a scene: GROUP-1, KI-834, who is left near or calm beside a danger: THREAT-1, KI-835, the
 * shots after a lasting change to a place left in the place as it was: STATE-1, KI-836, the props that were another
 * thing of their kind: KIND-1, KI-838, whose drawings the render's are: KEYGUARD-1, KI-895, the finished file's black,
 * frozen and silent stretches, whose limits were set for an episode's master and are not yet measured on a story, and
 * whether the file's scan ran: FILECHECK-1, KI-897; its flash and blank frames are counted; what a shot's words name or
 * its brief asks for that is not in the picture: SHOWN-1, KI-901, a new check whose flags are not all faults; how even
 * the narration's level is over its speech: nothing levels one take against the next, and the mix only reads it).
 *
 * KI-911: kept in this package (the render module exports it again from sfx/checks.ts) because the dashboard reads
 * only this package, and a report must not show one of these as a failed check.
 */
export const INFORMATION_CHECKS: readonly string[] = ['music', 'sfx', 'continuity', 'flight', 'solids', 'heads', 'groups', 'danger', 'state', 'kinds', 'cast-keys', 'file-picture', 'file-sound', 'file-scan', 'shown', 'narration-level'];
