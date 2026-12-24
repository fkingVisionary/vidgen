/**
 * KI-935 (M8): what the owner is told about a story's video that was made without sound effects it was planned with.
 * A render never stops for a sound it cannot have (it is mixed without, and its report's `sfx` section says which
 * and why), but nothing on the episode said so: a voice account with no credit left made video after video with no
 * sound effects, and the page showed them like any other. Read from the render's own report; null where the render
 * had every sound it planned, or its channel asks for none.
 */

/** Why the sounds could not be had, in the owner's words, from the report's own reasons (sfx/library.ts). */
const REASONS: readonly (readonly [RegExp, string, string])[] = [
  [/does not allow its sounds in a public video/i, 'the voice account is on a plan whose sounds may not be used in a public video', 'once the account is on a paid plan'],
  [/quota|credit/i, 'the voice account had no credit left for them', 'once the account has credit'],
  [/would pass the render[’']s ceiling/i, 'the video’s budget had no room left for them', 'once there is room in the budget'],
  [/has no price/i, 'they could not be priced, so none were bought', 'once they can be priced'],
  [/makes no sound effects/i, 'the voice service in use makes none', 'once a voice service that makes them is in use'],
];
const OTHER: readonly [string, string] = ['the sound service could not make them', 'if the service can make them then'];

/** The sentence under a story's video, or null (every planned sound is in it, or none was planned). */
export function soundNoteOf(report: unknown): string | null {
  const sfx = report && typeof report === 'object' ? (report as { sfx?: unknown }).sfx : null;
  if (!sfx || typeof sfx !== 'object') return null;
  const s = sfx as { placed?: unknown; missing?: unknown; mixedWithout?: unknown };
  const placed = Array.isArray(s.placed) ? s.placed.length : 0;
  if (typeof s.mixedWithout === 'string' && s.mixedWithout) return 'This video has no sound effects: they could not be mixed in. Making the video again tries them again.';
  const whys = (Array.isArray(s.missing) ? s.missing : []).map((m) => (m && typeof m === 'object' && typeof (m as { why?: unknown }).why === 'string' ? (m as { why: string }).why : ''));
  if (!whys.length) return null;
  // The reason most of them share (the first of them on a tie): one sentence, not a list.
  const told = whys.map((w) => REASONS.find(([re]) => re.test(w)) ?? null);
  const count = new Map<readonly [RegExp, string, string] | null, number>();
  for (const t of told) count.set(t, (count.get(t) ?? 0) + 1);
  const top = [...count.entries()].sort((a, b) => b[1] - a[1])[0]![0];
  const [why, when] = top ? [top[1], top[2]] : OTHER;
  const head = placed === 0 ? 'This video has no sound effects' : `${whys.length} of this video’s sound effects ${whys.length === 1 ? 'is' : 'are'} missing`;
  return `${head}: ${why}. Making the video again adds them, ${when}.`;
}
