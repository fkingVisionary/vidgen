import { createHash } from 'node:crypto';
import { DIGEST_MAX_CHARS, type GateArtifact } from '../artifacts.ts';
import type { AdjacentPair } from './running-order.ts';

/**
 * The EPISODE gate's artifact (docs/design/ANTHOLOGY_EPISODES.md §5.3, design #12): the running order under review as
 * the Judge reads it. Its digest gives the theme and logline; each story in playback order with its title,
 * subject/era/region/tone, commission score, central question, the first two and last two blocks of its approved
 * script (hook and payoff), its runtime estimate and its top three claims with their verdicts; then the runtime and
 * the order's penalties, computed by code and stated as facts, and the order problems no order the rules allow can
 * avoid (Q1: stated, never sent back for).
 *
 * The digest stays within DIGEST_MAX_CHARS: each story gets an equal share of what the header leaves, and its texts
 * are cut to fit that share. A digest that cannot fit (a header that leaves too little for the stories) is not judged:
 * the Director holds the order for its owner.
 *
 * Its identity (Q11): a judgement names `EPISODE:v<orderVersion>:<digestHash>`. Judgement.artifactId is a uuid
 * column, so the identity is folded into a deterministic uuid (episodeArtifactId); the same order with the same
 * digest is the same artifact, and a replayed advance finds its judgement instead of asking again.
 *
 * KI-968: the digest also says which stories are already made and that those are not dropped. That note is left out of
 * the identity: a story can finish while the owner is asked about the order, and the order is the same one still, so
 * the judgement (and the owner's answer, keyed by it) stands and the Judge is not paid to look at it again.
 */

/** One story of the order as its digest shows it. */
export interface EpisodeDigestStory {
  /** Its segment key in the order under review ("S1"). */
  segmentKey: string;
  candidateKey: string;
  title: string;
  subject: string;
  era: string;
  region: string;
  tone: string;
  commissionScore: number | null;
  centralQuestion: string | null;
  /** The approved script's version (null: none, which the Director never judges). */
  scriptVersion: number | null;
  /** The script's first two blocks and its last two (empty: the script has no blocks). */
  opening: string[];
  closing: string[];
  estimatedSec: number | null;
  /** Its top claims (KEY first) with their verdicts. */
  claims: { statement: string; verdict: string }[];
  /** It is already made (steps/made.ts): it is never dropped by the Judge (KI-968). */
  made?: boolean;
}

export interface EpisodeDigestInput {
  episodeId: string;
  orderVersion: number;
  theme: string;
  logline: string;
  /** In playback order. */
  stories: EpisodeDigestStory[];
  /** The estimated runtime (seconds) against the episode's window, and what the ESTIMATE check decided. */
  runtime: { estimateSec: number; minSec: number; maxSec: number; action: string | null };
  penalty: number;
  /** Every adjacent pair of the order with its penalty. */
  pairs: readonly AdjacentPair[];
  /** Order problems no order the opener and closer rules allow can avoid: facts for the Judge, not a send-back (Q1). */
  unavoidable: readonly string[];
  /** Only the owner takes a story out (the channel at L0): the Judge gives an order of all of them (KI-968). */
  ownerDrops?: boolean;
}

/** A digest that fits, as the Judge's artifact; or why it does not. */
export type EpisodeArtifactResult = { ok: true; artifact: GateArtifact; digestHash: string } | { ok: false; chars: number; why: string };

/** The least a story's share of the digest may be (characters): below it the stories are not shown well enough to judge. */
export const STORY_DIGEST_MIN_CHARS = 400;
/** The longest one text (a block, a claim, a question) is shown before the share is cut further. */
const TEXT_MAX_CHARS = 600;
/** The shortest a text is cut to while a story's section does not fit its share. */
const TEXT_MIN_CHARS = 60;
/** The claims shown per story. */
const CLAIMS_SHOWN = 3;

const minutes = (sec: number) => `${(sec / 60).toFixed(1).replace(/\.0$/, '')} min`;
const secs = (sec: number) => `${Number.isInteger(sec) ? sec : sec.toFixed(1)} s`;
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();
const clip = (s: string, max: number) => {
  const t = oneLine(s);
  return t.length <= max ? t : `${t.slice(0, Math.max(1, max - 1))}…`;
};

/** The deterministic uuid of the EPISODE artifact `EPISODE:v<orderVersion>:<digestHash>` of the episode. */
export function episodeArtifactId(episodeId: string, orderVersion: number, digestHash: string): string {
  const hex = createHash('sha256').update(`${episodeId}:EPISODE:v${orderVersion}:${digestHash}`).digest('hex').slice(0, 32).split('');
  hex[12] = '8'; // a name-based uuid (version 8)
  hex[16] = ((Number.parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16); // RFC 4122 variant
  const h = hex.join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

/**
 * How the Judge sends the order back: a new order, or a story to drop. KI-968: a story already made is never one to
 * drop, and at L0 none is, so the Judge is told before it answers and never spends its send-back on one.
 */
function sendBack(input: EpisodeDigestInput): string {
  const order = 'To send it back: a fix with target "order" gives the new order as positions of this one ("S3,S1,S2")';
  const made = input.stories.filter((s) => s.made).map((s) => `${s.segmentKey} (${s.candidateKey})`);
  const paid = made.length ? ` Already made and paid for: ${made.join(', ')}.` : '';
  const free = input.stories.filter((s) => !s.made);
  if (input.ownerDrops || !free.length) return `${order}. No story may be dropped from this episode${input.ownerDrops ? ': only its owner takes one out' : ''}.${paid}`;
  if (!made.length) return `${order}; a fix with target "story:S2" drops that story from this episode.`;
  return `${order}; a fix with target "story:${free[0]!.segmentKey}" drops that story from this episode, but never one already made.${paid}`;
}

/** The digest's head: the theme, the logline, the runtime and penalties as facts, the problems stated, how to send back. */
function header(input: EpisodeDigestInput): string {
  const r = input.runtime;
  const where = r.estimateSec < r.minSec ? 'below the window' : r.estimateSec > r.maxSec ? 'above the window' : 'inside the window';
  const pairs = input.pairs.map((p) => `${p.from} → ${p.to}: +${p.penalty}${p.reasons.length ? ` (${p.reasons.join(', ')})` : ''}`);
  return [
    `Episode running order v${input.orderVersion}: ${input.stories.length} stories.`,
    `Theme: ${clip(input.theme, 400)}`,
    `Logline: ${input.logline.trim() ? clip(input.logline, 600) : '(none written)'}`,
    `Runtime (computed by code; a fact): estimated ${secs(r.estimateSec)} (${minutes(r.estimateSec)}) against the window ${secs(r.minSec)}–${secs(r.maxSec)} (${minutes(r.minSec)}–${minutes(r.maxSec)}): ${where}${r.action ? `; the runtime check found ${r.action}` : ''}.`,
    `Order penalty (computed by code; lower is better): ${input.penalty}. Adjacent pairs: ${pairs.length ? pairs.join('; ') : 'none'}.`,
    input.unavoidable.length
      ? `Order problems no order the opener and closer rules allow can avoid (facts: weigh them, do not send the order back for them alone): ${input.unavoidable.map((p) => clip(p, 300)).join(' | ')}`
      : 'Order problems: none.',
    sendBack(input),
  ].join('\n');
}

/** One story's section, its texts cut at `max` characters each. */
function storySection(s: EpisodeDigestStory, max: number): string {
  const score = s.commissionScore === null ? 'none recorded' : s.commissionScore.toFixed(2);
  const lines = [
    `${s.segmentKey} · ${s.candidateKey} "${clip(s.title, 200)}": subject ${clip(s.subject, 80)}, era ${clip(s.era, 80)}, region ${clip(s.region, 120)}, tone ${s.tone}; commission score ${score}; estimate ${s.estimatedSec === null ? 'unknown' : secs(s.estimatedSec)}${s.scriptVersion !== null ? ` (script v${s.scriptVersion})` : ''}.`,
    ...(s.made ? ['  Already made: it stays in the episode; only its place in the order may change.'] : []),
    `  Central question: ${s.centralQuestion?.trim() ? clip(s.centralQuestion, max) : '(not recorded)'}`,
  ];
  if (!s.opening.length && !s.closing.length) lines.push('  Script blocks: none recorded with the approved script.');
  else {
    lines.push(`  Opens: ${s.opening.map((b) => `"${clip(b, max)}"`).join(' / ') || '(none)'}`);
    lines.push(`  Ends: ${s.closing.map((b) => `"${clip(b, max)}"`).join(' / ') || '(none)'}`);
  }
  const claims = s.claims.slice(0, CLAIMS_SHOWN);
  lines.push(`  Top claims: ${claims.length ? claims.map((c) => `[${c.verdict}] ${clip(c.statement, max)}`).join('; ') : 'none recorded'}`);
  return lines.join('\n');
}

/** The story's section within `share` characters: its texts cut shorter until it fits, then the section itself cut. */
function fitted(s: EpisodeDigestStory, share: number): string {
  for (let max = TEXT_MAX_CHARS; max >= TEXT_MIN_CHARS; max = Math.floor(max * 0.75)) {
    const text = storySection(s, max);
    if (text.length <= share) return text;
  }
  const text = storySection(s, TEXT_MIN_CHARS);
  return text.length <= share ? text : `${text.slice(0, share - 14)}… [cut short]`;
}

/** The digest as the Judge reads it, or why it does not fit within DIGEST_MAX_CHARS. */
function written(input: EpisodeDigestInput): { digest: string } | { chars: number; why: string } {
  const head = header(input);
  const room = DIGEST_MAX_CHARS - head.length - 2 * input.stories.length - 2;
  const share = Math.floor(room / input.stories.length);
  if (share < STORY_DIGEST_MIN_CHARS) {
    const chars = head.length + input.stories.reduce((n, s) => n + storySection(s, TEXT_MIN_CHARS).length + 2, 0);
    return { chars, why: `its head alone (theme, logline, runtime and penalties) is ${head.length} characters, which leaves ${Math.max(0, share)} for each story, under the ${STORY_DIGEST_MIN_CHARS} a story needs` };
  }
  const digest = [head, ...input.stories.map((s) => fitted(s, share))].join('\n\n');
  if (digest.length > DIGEST_MAX_CHARS) return { chars: digest.length, why: `it is ${digest.length} characters, over the ${DIGEST_MAX_CHARS} the Judge reads` };
  return { digest };
}

/** The order's digest and its artifact, or why it does not fit within DIGEST_MAX_CHARS. */
export function episodeArtifact(input: EpisodeDigestInput): EpisodeArtifactResult {
  if (!input.stories.length) return { ok: false, chars: 0, why: 'the order has no stories' };
  const read = written(input);
  if ('why' in read) return { ok: false, ...read };
  // The identity is of the order without the note on its made stories (KI-968), or, should that one not fit where the
  // digest itself does, of the digest.
  const plain = written({ ...input, ownerDrops: false, stories: input.stories.map((s) => ({ ...s, made: false })) });
  const digestHash = createHash('sha256').update('why' in plain ? read.digest : plain.digest).digest('hex');
  return {
    ok: true,
    digestHash,
    artifact: {
      gate: 'EPISODE',
      kind: 'episode',
      id: episodeArtifactId(input.episodeId, input.orderVersion, digestHash),
      version: input.orderVersion,
      label: `running order v${input.orderVersion}`,
      digest: read.digest,
      facts: { gate: 'EPISODE' },
    },
  };
}
