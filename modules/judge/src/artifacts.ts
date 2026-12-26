import { DURATION_MODEL, EPISODE_LOOPS, EpisodeSettings, LOOK_BROKEN_MAX, PitchProbe, SOURCE_TIER, ScriptIssue, packSelectionLimits, productionMinutes, selectionProblem, type CommissioningProfile, type JudgeGate, type MinuteRange, type StoryboardView, type VoiceQaFinding } from '@docengine/core';
import { INFORMATION_CHECKS } from '@docengine/animation';
import { ChannelConfigError, resolveChannelConfig } from '@docengine/channel';
import { WHOLE_BOARD, type Database } from '@docengine/database';
import { EVENT } from '@docengine/pipeline';
import { factIssueFindings, factIssuesOf, framePrechecks, loadFrameById, renderFrameDraft, type FrameCheckSection, type LoadedFrame } from '@docengine/script';
import { approvedScript } from '@docengine/voice';
import { z } from 'zod';
import { commissionRuntime, type CommissionFacts } from './commissioning.ts';
import { countOf, type DigestCut } from './digest-cut.ts';
import type { CommissioningSource } from './rubrics.ts';
import type { FileFault, FrameFinding, GateFacts, RenderFacts, StagingFact } from './verdict.ts';

/**
 * The artifact a gate decides, as the Judge reads it: the exact version
 * under review (its id and number, so a judgement names what it scored), a
 * compact digest for the prompt, and the facts the pre-checks read. Null
 * when nothing is under review at that gate.
 */

export interface GateArtifact {
  gate: JudgeGate;
  /** `episode` (a running order at the EPISODE gate) and `episode_final` (a cut and its package at EPISODE_FINAL): the Director's own gates. */
  kind: 'research_dossier' | 'story_pack' | 'story_architecture' | 'script' | 'voice_assembly' | 'storyboard' | 'animation_render' | 'episode' | 'episode_final';
  id: string;
  version: number | null;
  /** "script v3", "the narration (voice run 2, assembly v1)". */
  label: string;
  /** What the Judge is shown (bounded). */
  digest: string;
  /** What the bound left out of the digest (KI-899: never cut silently); absent: the Judge is shown all of it. */
  digestCut?: DigestCut;
  facts: GateFacts;
  /** VOICE: the run (its chunks are regenerated on a send-back). */
  runId?: string;
  /** STORYBOARD: the version's beats in order (a send-back re-plans some of them). */
  beatKeys?: string[];
}

export interface ArtifactDeps {
  db: Database;
  voice: { qaOf(runId: string): Promise<VoiceQaFinding[]> };
  storyboards: { view(projectRef: string, v?: number): Promise<StoryboardView> };
}

/**
 * Upper bound of a digest, in characters (the prompt stays well inside one call's budget); a storyboard's and a
 * render's is higher (LISTED_DIGEST_MAX_CHARS).
 */
export const DIGEST_MAX_CHARS = 24_000;

/**
 * KI-977: the bound of a storyboard's digest and of a render's, one line a shot, a beat and a scene: of a five-minute
 * story's 107 shots and 83 beats, 24,000 characters held none once its warnings were listed, and the Judge scored a
 * storyboard it had not seen. It is still one call, a few cents dearer when the digest is that long.
 */
export const LISTED_DIGEST_MAX_CHARS = 48_000;

/** The most the findings of a storyboard or a narration take of its digest, before their blocking ones (KI-977). */
export const FINDINGS_MAX_CHARS = 6_000;

/** A value as compact JSON, cut at `max` characters with a marker. */
export function excerpt(value: unknown, max: number): string {
  const s = typeof value === 'string' ? value : JSON.stringify(value ?? null);
  return s.length <= max ? s : `${s.slice(0, max)}… [cut: ${s.length - max} more characters]`;
}

interface Check {
  id?: unknown;
  status: string;
  label: string;
  detail: string;
}
const checksOf = (report: unknown): Check[] => ((report as { checks?: Check[] } | null)?.checks ?? []).filter((c) => typeof c?.label === 'string');
const failed = (report: unknown) => checksOf(report).filter((c) => c.status === 'FAIL').map((c) => ({ ...(typeof c.id === 'string' ? { id: c.id } : {}), label: c.label, detail: c.detail }));

/** The fact-check part of a stored script version's content (the rest is not read here). */
const StoredFactCheck = z.object({
  factCheck: z.object({ verdict: z.string(), issues: z.array(ScriptIssue) }).nullable().optional(),
  carriedFactIssues: z.array(ScriptIssue).optional(),
});
interface StoredFactCheck {
  factCheck: { verdict: string; issues: ScriptIssue[] } | null;
  carriedFactIssues?: ScriptIssue[];
}

/** A stored version's fact check and the open critical issues it carries (null: its record cannot be read). */
function storedFactCheck(content: unknown): StoredFactCheck | null {
  const r = StoredFactCheck.safeParse(content ?? {});
  return r.success ? { factCheck: r.data.factCheck ?? null, ...(r.data.carriedFactIssues ? { carriedFactIssues: r.data.carriedFactIssues } : {}) } : null;
}

/**
 * The fact check as the Judge reads it: the version's own, its issues every one the version answers for (factIssuesOf:
 * the open critical issues it carries from the versions before it too, each naming the version it was found in). A
 * version that carries none, or whose record cannot be read, reads as it is stored.
 */
function factCheckRead(raw: unknown, stored: StoredFactCheck | null): unknown {
  if (!stored?.carriedFactIssues?.length) return raw ?? null;
  return { ...((raw as object | null) ?? { verdict: 'No fact check of this version answered' }), issues: factIssuesOf(stored) };
}
const reportLines = (report: unknown) =>
  checksOf(report)
    .map((c) => `- [${c.status}] ${c.label}: ${c.detail}`)
    .join('\n') || '- (no checks recorded)';

function section(title: string, body: string): string {
  return `## ${title}\n${body.trim()}\n`;
}

interface Finding {
  kind: string;
  severity: string;
  ref: string | null;
  detail: string;
}
/** How the warnings of a kind are told, fullest first: how many examples, each cut at how many characters. */
const TOLD = [
  { examples: 3, chars: 300 },
  { examples: 3, chars: 140 },
  { examples: 1, chars: 140 },
  { examples: 0, chars: 0 },
] as const;

/**
 * KI-977: the findings of a version as the Judge reads them, in at most `max` characters: one line each while they
 * fit, as they always were. Else every blocking one whole, then one line for each kind of warning: how many, every key
 * it names, and up to three examples, told as fully as there is room for. Story 1's 169 warnings took 30,000
 * characters and left no room for one of its shots. Blocking findings are never shortened, even past `max`.
 */
export function findingsDigest(findings: readonly Finding[], max: number = FINDINGS_MAX_CHARS): string {
  const line = (f: Finding) => `- [${f.severity}] ${f.kind}${f.ref ? ` ${f.ref}` : ''}: ${f.detail}`;
  const whole = findings.map(line).join('\n');
  if (whole.length <= max) return whole || '- no findings';
  const blocking = findings.filter((f) => f.severity === 'BLOCKING');
  const kinds = new Map<string, Finding[]>();
  for (const f of findings) if (f.severity !== 'BLOCKING') kinds.set(f.kind, [...(kinds.get(f.kind) ?? []), f]);
  if (!kinds.size) return whole;
  const counted = (fs: readonly Finding[], told: (typeof TOLD)[number], most: number) => {
    const keys = [...new Set(fs.flatMap((f) => f.ref ?? []))];
    const named = keys.length > most ? [...keys.slice(0, most), `and ${keys.length - most} more`] : keys;
    const examples = fs.slice(0, told.examples).map((f) => excerpt(f.detail, told.chars));
    return `- [${fs[0]!.severity}] ${fs[0]!.kind}, ${fs.length} in all${named.length ? ` (${named.join(', ')})` : ''}${examples.length ? `${fs.length > examples.length ? '; for example' : ''}: ${examples.join(' | ')}` : ''}`;
  };
  const summary = (told: (typeof TOLD)[number], most = Infinity) =>
    [...blocking.map(line), `(${countOf(findings.length - blocking.length, 'warning')}, counted by kind to leave room for the rest:)`, ...[...kinds.values()].map((fs) => counted(fs, told, most))].join('\n');
  for (const told of TOLD) {
    const text = summary(told);
    if (text.length <= max) return text;
  }
  // Too many keys for the room left: as many of each kind as fit, the rest counted.
  for (let most = 64; most >= 1; most = Math.floor(most / 2)) {
    const text = summary(TOLD.at(-1)!, most);
    if (text.length <= max) return text;
  }
  return summary(TOLD.at(-1)!, 0);
}

/**
 * A digest section of one line per shot, scene or beat (KI-899). `rank` says what a line carries: 0 nothing (it
 * passed), 1 a flag (a warning, a note), 2 a fault (a failed check, a rejection).
 */
interface Listing {
  title: string;
  /** What a line is, as the section's left-out line names it ("shot"). */
  unit: string;
  /** What a fault or a flag is here, completing "with …": every reason a line is ranked for ("a QA finding, …"). */
  fault: string;
  /** The lines in the artifact's own order. */
  lines: { text: string; rank: number }[];
  /** The body when there are no lines. */
  none?: string;
}

/** A digest and, when its bound left something out, what (spread into the gate's artifact). */
type Bounded = Pick<GateArtifact, 'digest' | 'digestCut'>;

/** The one line a listing that lost lines opens with: how it is ordered, and how many lines were left out. */
const leftOutLine = (l: Listing, max: number, c: { faults: number; faultsLeftOut: number; clean: number; cleanLeftOut: number }) =>
  `(Listed in part, to fit the ${max} characters the Judge reads. With ${l.fault}: ${countOf(c.faults - c.faultsLeftOut, l.unit)}, listed first${c.faultsLeftOut ? ` (${c.faultsLeftOut} more left out)` : ''}. With none: ${c.clean - c.cleanLeftOut}, in order; ${c.cleanLeftOut} left out.)`;

/**
 * A digest within its gate's bound (`max`), and what the bound left out of it (KI-899: a digest is never cut silently,
 * and the last shots of a long story are no longer the first thing lost). One that fits is written whole, every listing
 * in the artifact's own order, as it always was. One that does not fit leaves out whole lines of its listings instead
 * of its end: the lines that carry a fault or a flag are kept first (faults before flags), then the clean ones in
 * order, line by line across the listings (two lists of the same scenes stop at the same scene). A listing that lost
 * lines is written with its faults first and opens with one line saying how many lines were left out; one that lost
 * none keeps its order. Only when the rest of the digest is over the bound by itself is its end cut, with a marker that
 * counts it; the marker is inside the bound too, so no digest is ever longer than its bound.
 */
function bounded(parts: (string | Listing)[], max: number = DIGEST_MAX_CHARS): Bounded {
  const whole = (p: string | Listing) => (typeof p === 'string' ? p : section(p.title, p.lines.map((x) => x.text).join('\n') || (p.none ?? '')));
  const full = parts.map(whole).join('\n');
  if (full.length <= max) return { digest: full };
  const listings = parts.filter((p): p is Listing => typeof p !== 'string' && p.lines.length > 0);
  // The room for lines is the bound less everything else, each listing counted with its left-out line at its longest
  // (every number as long as the listing's line count, the plural, and faults left out too).
  const longest = (l: Listing) => {
    const n = Math.max(2, l.lines.length);
    return leftOutLine(l, max, { faults: 2 * n, faultsLeftOut: n, clean: 2 * n, cleanLeftOut: n });
  };
  let room = max - parts.map((p) => (typeof p !== 'string' && p.lines.length ? section(p.title, longest(p)) : whole(p))).join('\n').length;
  const kept = new Map(listings.map((l) => [l, new Set<number>()]));
  const byNeed = listings.flatMap((l, at) => l.lines.map((x, i) => ({ l, at, i, rank: x.rank, chars: x.text.length + 1 }))).sort((a, b) => b.rank - a.rank || a.i - b.i || a.at - b.at);
  for (const x of byNeed) {
    if (x.chars > room) continue;
    kept.get(x.l)!.add(x.i);
    room -= x.chars;
  }
  const cuts: DigestCut['listings'] = [];
  let lineChars = 0;
  const out = parts
    .map((p) => {
      const keep = typeof p === 'string' ? undefined : kept.get(p);
      if (typeof p === 'string' || !keep || keep.size === p.lines.length) return whole(p);
      const lines = p.lines.map((x, i) => ({ ...x, i }));
      const left = lines.filter((x) => !keep.has(x.i));
      const faults = lines.filter((x) => x.rank > 0).length;
      const c = { faults, faultsLeftOut: left.filter((x) => x.rank > 0).length, clean: lines.length - faults, cleanLeftOut: left.filter((x) => x.rank <= 0).length };
      cuts.push({ section: p.title, unit: p.unit, lines: lines.length, faults, faultsLeftOut: c.faultsLeftOut, cleanLeftOut: c.cleanLeftOut });
      lineChars += left.reduce((n, x) => n + x.text.length + 1, 0);
      const shown = lines.filter((x) => keep.has(x.i)).sort((a, b) => b.rank - a.rank || a.i - b.i);
      return section(p.title, [leftOutLine(p, max, c), ...shown.map((x) => x.text)].join('\n'));
    })
    .join('\n');
  // KI-899: the marker that counts a cut end is written inside the bound (room is kept for its count at its longest).
  // Written after it, the counted marker made a cut digest longer than the bound and the short marker it had before,
  // which the gates' callers and tests hold a digest to.
  const cutMark = (chars: number) => `\n… [digest cut: ${chars} more characters]`;
  const tailChars = out.length > max ? out.length - (max - cutMark(out.length).length) : 0;
  const digest = tailChars ? `${out.slice(0, out.length - tailChars)}${cutMark(tailChars)}` : out;
  return { digest, digestCut: { fullChars: full.length, maxChars: max, cutChars: lineChars + tailChars, tailChars, listings: cuts } };
}

async function research(db: Database, projectId: string): Promise<GateArtifact | null> {
  const d = await db.researchDossier.findFirst({ where: { projectId, status: 'IN_REVIEW' }, orderBy: { version: 'desc' } });
  if (!d) return null;
  const verdicts = await db.researchClaim.groupBy({ by: ['verdict'], where: { dossierId: d.id }, _count: { _all: true } });
  return {
    gate: 'RESEARCH',
    kind: 'research_dossier',
    id: d.id,
    version: d.version,
    label: `research dossier v${d.version}`,
    ...bounded([
      section('Summary', d.summary ?? '(none)'),
      section('Claims by verdict', verdicts.map((v) => `- ${v.verdict}: ${v._count._all}`).join('\n') || '- none'),
      section(`Quality report (${d.qualityPassed ? 'passed' : 'not passed'})`, reportLines(d.qualityReport)),
      section('Coherence issues', excerpt((d.qualityReport as { coherenceIssues?: unknown } | null)?.coherenceIssues ?? [], 3000)),
      section('Content (excerpt)', excerpt(d.content, 9000)),
    ]),
    facts: { gate: 'RESEARCH', qualityPassed: d.qualityPassed, failedChecks: failed(d.qualityReport) },
  };
}

async function selection(db: Database, projectId: string): Promise<GateArtifact | null> {
  // Every column, its stats included: the selection limits the pack was mined with are recorded there.
  const pack = await db.storyPack.findFirst({ where: { projectId, status: 'IN_REVIEW' }, orderBy: { version: 'desc' } });
  if (!pack) return null;
  const units = await db.storyCandidate.findMany({ where: { packId: pack.id, selected: true, status: { not: 'REJECTED' } }, orderBy: [{ selectionOrder: 'asc' }, { rank: 'asc' }] });
  const content = pack.content as { selection?: { workingPremise?: string; rationale?: string; centralQuestion?: string } } | null;
  return {
    gate: 'STORY_SELECTION',
    kind: 'story_pack',
    id: pack.id,
    version: pack.version,
    label: `the story selection (pack v${pack.version}, ${units.length} units)`,
    ...bounded([
      section('Proposed documentary', `Premise: ${content?.selection?.workingPremise ?? '(none)'}\nCentral question: ${content?.selection?.centralQuestion ?? '(none)'}\nRationale: ${content?.selection?.rationale ?? '(none)'}`),
      section(
        `Selected units (${units.length})`,
        units
          .map((u) => `- ${u.candidateKey} "${u.title}" · ${u.storyType} · ${u.historicalStatus} (confidence ${u.historicalConfidence}) · story ${u.storyValue}/history ${u.historicalValue}\n  ${excerpt(`${u.hook} Stakes: ${u.stakes}. Turning point: ${u.turningPoint}.`, 400)}${u.notes ? `\n  caveats: ${excerpt(u.notes, 300)}` : ''}${u.aiSelectionReason ? `\n  why: ${excerpt(u.aiSelectionReason, 300)}` : ''}`)
          .join('\n'),
      ),
      section(`Mining quality report (${pack.qualityPassed ? 'passed' : 'not passed'})`, reportLines(pack.qualityReport)),
    ]),
    // The pack's own limits (a short production's selection is smaller), as the architecture checks them.
    facts: { gate: 'STORY_SELECTION', qualityPassed: pack.qualityPassed, failedChecks: failed(pack.qualityReport), selectionProblem: selectionProblem(units.length, packSelectionLimits(pack.stats)) },
  };
}

async function architecture(db: Database, projectId: string): Promise<GateArtifact | null> {
  const a = await db.storyArchitecture.findFirst({ where: { projectId, status: 'IN_REVIEW' }, orderBy: { version: 'desc' } });
  if (!a) return null;
  return {
    gate: 'STORY',
    kind: 'story_architecture',
    id: a.id,
    version: a.version,
    label: `the story architecture v${a.version}`,
    ...bounded([
      section('Runtime', `planned ${a.estimatedDurationSec ?? '?'} s for a target of ${a.targetDurationSec ?? '?'} s`),
      section(`Quality report (${a.qualityPassed ? 'passed' : 'not passed'})`, reportLines(a.qualityReport)),
      section('Architecture', excerpt(a.content, 16_000)),
      ...(a.notes ? [section('Brief of this version', a.notes)] : []),
    ]),
    facts: { gate: 'STORY', qualityPassed: a.qualityPassed, failedChecks: failed(a.qualityReport) },
  };
}

async function script(db: Database, projectId: string): Promise<GateArtifact | null> {
  const s = await db.script.findFirst({ where: { projectId, status: 'IN_REVIEW' }, orderBy: { version: 'desc' }, include: { scenes: { orderBy: { sortOrder: 'asc' }, select: { sequenceNumber: true, title: true, reviewStatus: true } }, project: { select: { kind: true } } } });
  if (!s) return null;
  const blocks = await db.scriptBlock.findMany({ where: { scriptId: s.id }, orderBy: [{ blockKey: 'asc' }], select: { blockKey: true, text: true, infoClass: true, speakerId: true, editedAt: true } });
  const bySection = new Map<string, typeof blocks>();
  for (const b of blocks) {
    const k = b.blockKey.split('.')[0] ?? '?';
    bySection.set(k, [...(bySection.get(k) ?? []), b]);
  }
  const order = (k: string) => Number(k) || 0;
  const text = [...bySection.entries()]
    .sort((x, y) => order(x[0]) - order(y[0]) || order(x[1][0]!.blockKey.split('.')[1] ?? '0') - order(y[1][0]!.blockKey.split('.')[1] ?? '0'))
    .map(([k, bs]) => {
      const scene = s.scenes.find((x) => String(x.sequenceNumber) === k);
      const sorted = [...bs].sort((a, b) => order(a.blockKey.split('.')[1] ?? '0') - order(b.blockKey.split('.')[1] ?? '0'));
      return `### Section ${k}${scene?.title ? ` — ${scene.title}` : ''}\n${sorted.map((b) => `[${b.blockKey} ${b.infoClass}${b.speakerId ? ` ${b.speakerId}` : ''}] ${b.text}`).join('\n')}`;
    })
    .join('\n');
  const content = s.content as { editor?: unknown; factCheck?: unknown; narration?: { diagnostics?: unknown } } | null;
  const rejected = s.scenes.filter((x) => x.reviewStatus === 'REJECTED' && x.sequenceNumber !== null).map((x) => x.sequenceNumber!);
  // The fact checker's open critical issues on the narration as it is now (a person's edits since the report included).
  const stored = storedFactCheck(s.content);
  const factFindings = stored && factIssueFindings(blocks.map((b) => ({ key: b.blockKey, text: b.text, editedAt: b.editedAt?.toISOString() ?? null })), factIssuesOf(stored)).map((f) => f.kind);
  // An episode's frame (§7.4) is read as the episode script writer saved it, and checked on its own rules too; one
  // that cannot be read as a frame has no checks (it escalates).
  const isFrame = s.project?.kind === 'EPISODE_FRAME';
  const frame = isFrame ? await loadFrameById(db, s.id) : null;
  return {
    gate: 'SCRIPT',
    kind: 'script',
    id: s.id,
    version: s.version,
    label: `the ${isFrame ? 'frame script' : 'script'} v${s.version}`,
    ...(frame
      ? await frameDigest(db, s, frame, stored)
      : bounded([
          section('Facts', `${s.wordCount ?? '?'} words, about ${s.estimatedDurationSec ?? '?'} s for a target of ${s.targetDurationSec ?? '?'} s; editor's scores: ${excerpt(s.scores, 600)}`),
          section(`Quality gate (${s.qualityPassed ? 'passed' : 'not passed'})`, reportLines(s.qualityReport)),
          section("Script editor's review", excerpt(content?.editor ?? null, 3000)),
          section('Fact check', excerpt(factCheckRead(content?.factCheck, stored), 3000)),
          section('Writing diagnostics', excerpt(content?.narration?.diagnostics ?? null, 2000)),
          section('Narration', excerpt(text, 14_000)),
        ])),
    facts: {
      gate: 'SCRIPT',
      qualityPassed: s.qualityPassed,
      failedChecks: failed(s.qualityReport),
      rejectedSections: rejected,
      ...(factFindings ? { factFindings } : {}),
      ...(isFrame ? { frameFindings: frame ? framePrechecks(frame.meta, frameSections(frame)) : null } : {}),
      ...(frame?.meta.subscribeAsk ? { subscribeAsk: true } : {}),
    },
  };
}

/** A frame's sections as its checks read them (each part's section number, segment key and blocks). */
const frameSections = (frame: LoadedFrame): FrameCheckSection[] => frame.draft.sections.map((x) => ({ seq: x.sequence, key: x.key, blocks: x.blocks }));

/**
 * The frame's parts as the Judge reads them: each with its word budget and what it must not give away. A link may name
 * what the story straight after it opens on, a payoff or not: its writer is told so and its check allows it (KI-979,
 * checkSpoilers), so the Judge is told too, and does not send back what was asked for.
 */
export function framePartLines(meta: Pick<LoadedFrame['meta'], 'parts' | 'stories' | 'subscribeAsk'>): string[] {
  return meta.parts.map((p) => {
    const next = p.ahead.length < meta.stories.length ? meta.stories.find((x) => x.key === p.ahead[0]) : undefined;
    const free = (next?.openers ?? []).filter((k) => next!.payoff.includes(k)).map((k) => `${next!.key}:${k}`);
    const but = free.length ? ` (but ${free.join(', ')}, which ${next!.key} opens on, may be cited here)` : '';
    const before = p.ahead.length ? `; before ${p.ahead.join(', ')}, whose payoffs it must not give away${but}` : '';
    const ask = p.key === meta.subscribeAsk?.key ? "; it opens with the episode's one short ask to subscribe, which the channel asks for" : '';
    return `- ${p.seq}. ${p.key}: ${p.words.min}–${p.words.max} words (about ${p.words.target})${before}${ask}`;
  });
}

/**
 * What the Judge reads of an episode's frame script (EPISODE_SCRIPT_RUBRIC's artifact): the cold open, the
 * introduction, each transition (between which stories) and the conclusion as numbered sections, each block with the
 * story claims it cites, those claims with their verdicts, the parts' word budgets, the quality gate and the fact check.
 */
async function frameDigest(
  db: Database,
  s: { wordCount: number | null; estimatedDurationSec: number | null; qualityPassed: boolean | null; qualityReport: unknown; content: unknown },
  frame: LoadedFrame,
  stored: StoredFactCheck | null,
): Promise<Bounded> {
  const storyOf = new Map(frame.meta.stories.map((x) => [x.projectId, x.key] as const));
  const cited = new Map<string, string>();
  for (const scene of frame.row.scenes) for (const n of scene.narrations) for (const b of n.blocks) for (const c of b.claims) cited.set(c.claim.id, `${storyOf.get(c.claim.dossier.projectId) ?? '?'}:${c.claim.claimKey}`);
  const claims = cited.size ? await db.researchClaim.findMany({ where: { id: { in: [...cited.keys()] } }, select: { id: true, verdict: true, confidence: true, statement: true } }) : [];
  const claimLines = claims
    .map((c) => ({ key: cited.get(c.id)!, line: `- ${cited.get(c.id)} [${c.verdict} · ${c.confidence}] ${excerpt(c.statement, 300)}` }))
    .sort((a, b) => a.key.localeCompare(b.key, 'en', { numeric: true }))
    .map((x) => x.line);
  const parts = framePartLines(frame.meta);
  const payoffs = frame.meta.stories.map((x) => `- ${x.key}: ${x.payoff.length ? x.payoff.map((k) => `${x.key}:${k}`).join(', ') : 'none'}`);
  const stories = frame.meta.stories.map((x) => x.key);
  return bounded([
    section('Facts', `${s.wordCount ?? '?'} words, about ${s.estimatedDurationSec ?? '?'} s, in ${frame.meta.parts.length} parts around ${stories.length} stories (${stories.join(', ')})`),
    section(`Quality gate (${s.qualityPassed ? 'passed' : 'not passed'})`, reportLines(s.qualityReport)),
    section('Fact check', excerpt(factCheckRead((s.content as { factCheck?: unknown } | null)?.factCheck, stored), 3000)),
    section('The parts in playback order, with their word budgets', parts.join('\n') || '- none'),
    section("Each story's payoff claims (told in the last 20% of its narration)", payoffs.join('\n') || '- none'),
    section('The frame (each block: its key, class, the story claims it cites, the presenter)', excerpt(renderFrameDraft(frame.draft.sections).replace(/^## /gm, '### '), 12_000)),
    section(`The story claims it cites (${claimLines.length}), with their verdicts`, excerpt(claimLines.join('\n'), 5000) || '- none'),
  ]);
}

/**
 * The frame script's own checks for its SCRIPT gate (§7.4): the episode script writer's framePrechecks over the saved
 * version. Null when it cannot be read as a frame version (the checks cannot run: the gate escalates).
 */
export async function frameFindings(db: Database, scriptId: string): Promise<FrameFinding[] | null> {
  const frame = await loadFrameById(db, scriptId);
  return frame ? framePrechecks(frame.meta, frameSections(frame)) : null;
}

async function narration(d: ArtifactDeps, projectId: string): Promise<GateArtifact | null> {
  const approved = await approvedScript(d.db, projectId);
  if (!approved) return null;
  const run = await d.db.voiceRun.findFirst({ where: { projectId, scriptId: approved.id, kind: 'FULL' }, orderBy: { number: 'desc' }, include: { chunks: { orderBy: { chunkIndex: 'asc' }, include: { current: true } } } });
  if (!run) return null;
  const assembly = await d.db.voiceAssembly.findFirst({ where: { runId: run.id }, orderBy: { version: 'desc' } });
  if (!assembly) return null;
  const findings = await d.voice.qaOf(run.id);
  const takes = run.chunks.map((c) => c.current?.status ?? 'NONE');
  const tally = [...new Set(takes)].map((s) => `${s}: ${takes.filter((t) => t === s).length}`).join(', ');
  const pronunciations = await d.db.voicePronunciation.findMany({ where: { projectId }, select: { term: true, status: true, method: true } });
  return {
    gate: 'VOICE',
    kind: 'voice_assembly',
    id: assembly.id,
    version: assembly.version,
    label: `the narration (voice run ${run.number}, assembly v${assembly.version})`,
    ...bounded([
      section('Facts', `Whole script v${approved.version}: ${run.chunks.length} chunks, ${Math.round(assembly.totalDurationMs / 1000)} s assembled, ${assembly.complete ? 'complete' : 'INCOMPLETE'}; current takes ${tally}`),
      section('Voice QA (live)', findingsDigest(findings)),
      section('Pronunciations', pronunciations.map((p) => `- ${p.term}: ${p.status} (${p.method})`).join('\n') || '- none'),
      section('Chunks', run.chunks.map((c) => `#${c.chunkIndex + 1} ${c.current ? `${Math.round((c.current.durationMs ?? 0) / 100) / 10} s ${c.current.status}` : 'no take'}: ${excerpt(c.sourceText, 220)}`).join('\n')),
    ]),
    facts: { gate: 'VOICE', voiceFindings: findings },
    runId: run.id,
  };
}

async function storyboard(d: ArtifactDeps, projectId: string): Promise<GateArtifact | null> {
  const head = await d.db.storyboard.findFirst({ where: { projectId, scope: 'FULL', status: { in: ['IN_REVIEW', 'CHANGES_REQUESTED'] } }, orderBy: { version: 'desc' }, select: { version: true } });
  if (!head) return null;
  const view = await d.storyboards.view(projectId, head.version);
  const v = view.storyboard;
  if (!v) return null;
  const latest = new Map<string, string>();
  for (const dec of [...v.decisions].reverse()) if (dec.shotKey) latest.set(dec.shotKey, dec.decision);
  const rejectedShots = [...latest.entries()].filter(([, x]) => x === 'REJECTED').map(([k]) => k);
  // KI-899: what each shot and beat carries, so a digest over its bound leaves out lines that passed and never these.
  // A fault: a blocking finding, a person's rejection, a shot with no plan. A flag: a warning, no traced evidence.
  const found = new Map<string, number>();
  for (const f of v.qa.live) if (f.ref) found.set(f.ref, Math.max(found.get(f.ref) ?? 0, f.severity === 'BLOCKING' ? 2 : 1));
  const untraced = new Set(v.evidenceCoverage.untraced);
  const shotRank = new Map(v.shots.map((s) => [s.key, Math.max(found.get(s.key) ?? 0, s.unplanned || rejectedShots.includes(s.key) ? 2 : 0, untraced.has(s.key) ? 1 : 0)]));
  const beatRank = (key: string) => Math.max(found.get(key) ?? 0, ...v.shots.filter((s) => s.beatKey === key).map((s) => shotRank.get(s.key) ?? 0));
  return {
    gate: 'STORYBOARD',
    kind: 'storyboard',
    id: v.id,
    version: v.version,
    label: `the storyboard v${v.version}`,
    ...bounded([
      section('Facts', `${v.beatCount} beats, ${v.shotCount} shots over ${Math.round((v.runtimeMs ?? 0) / 1000)} s; approach ${v.approach}; forecast ${v.estimatedCostUsd === null ? 'unpriced' : `$${v.estimatedCostUsd.toFixed(2)}`} (${v.unpricedShotCount} unpriced shots); narration ${v.inputs.narration.approval}`),
      section('Live QA', findingsDigest(v.qa.live)),
      section('Rhythm', excerpt(v.rhythm, 1500)),
      section('Evidence coverage', `${v.evidenceCoverage.traced}/${v.evidenceCoverage.factualShots} factual shots traced${v.evidenceCoverage.untraced.length ? `; untraced: ${v.evidenceCoverage.untraced.join(', ')}` : ''}`),
      {
        title: 'Beats',
        unit: 'beat',
        fault: 'a QA finding of its own or a shot that has one, is rejected, has no plan or is untraced',
        lines: v.beats.map((b) => ({ text: `- ${b.key} ${b.treatment} ${b.infoClass} ${Math.round(b.durationMs / 100) / 10} s: ${excerpt((b.content as { title?: string; concept?: string }).title ?? '', 120)}`, rank: beatRank(b.key) })),
      },
      {
        title: 'Shots',
        unit: 'shot',
        fault: 'a QA finding, a rejection, no plan or no traced evidence',
        lines: v.shots.map((s) => ({ text: `- ${s.key} (${s.beatKey}) ${Math.round(s.durationMs / 100) / 10} s: ${excerpt(s.spec.description, 240)}`, rank: shotRank.get(s.key) ?? 0 })),
      },
    ], LISTED_DIGEST_MAX_CHARS),
    facts: { gate: 'STORYBOARD', storyboardFindings: v.qa.live, narrationApproval: v.inputs.narration.approval, beatOfShot: Object.fromEntries(v.shots.map((s) => [s.key, s.beatKey])), rejectedShots },
    beatKeys: v.beats.map((b) => b.key),
  };
}

/** A stage scene this long or longer with nobody on stage is an empty scene. */
const EMPTY_SCENE_MIN_MS = 2_000;
const DEFAULT_LOOK_BAR = 6;

interface ReportShape {
  checks?: { name: string; ok: boolean; detail: string }[];
  missingCast?: { kind: string; key: string; reason: string }[];
  look?: { threshold?: number; scenes?: { id: string; shotKey: string | null; score: number; ok: boolean; issues: string[] }[]; unjudged?: { id: string; shotKey: string | null }[] };
  castPlan?: { characters?: { key: string; name: string; basis: string }[] };
  costs?: { spentUsd?: number; ceilingUsd?: number };
  scenes?: { list?: { id: string; shotKey: string | null; template: string; source: string; notes: string[] }[] };
  durationMs?: number;
  staging?: { problems?: { check: StagingFact['check']; shotKey: string; reason: string }[] };
  fileScan?: { findings?: { kind: string; shotKey?: string | null; frames?: number; detail: string }[] };
}
interface SpecShape {
  scenes?: { id: string; shotKey?: string | null; template: string; startMs: number; endMs: number; params?: { actors?: unknown[] } }[];
}

/**
 * The measured facts of a render's report and spec (pure: the ANIMATION pre-checks read them). The checks that only
 * inform (music, sfx: INFORMATION_CHECKS, never counted in checksPassed) are never failed checks (KI-320); the shots
 * still breaking a staging rule are read from the report's staging where it has some (KI-353). The flash and blank
 * frames of the finished file's scan (FILECHECK-1, KI-897) are read only where their counted check failed: a scan
 * whose findings were kept but not counted (a file not as long as its spec) names nothing here, and the file's black
 * and frozen stretches are information for now. The scenes the look judge never scored are read from the report's
 * look (KI-908).
 */
export function renderFactsOf(report: unknown, spec: unknown): RenderFacts {
  const r = (report ?? {}) as ReportShape;
  const s = (spec ?? {}) as SpecShape;
  const threshold = r.look?.threshold ?? DEFAULT_LOOK_BAR;
  const staging = (r.staging?.problems ?? []).map((p) => ({ check: p.check, shotKey: p.shotKey, reason: p.reason }));
  const failed = new Set((r.checks ?? []).filter((c) => !c.ok).map((c) => c.name));
  const fileFaults = (r.fileScan?.findings ?? [])
    .filter((f): f is typeof f & { kind: FileFault['kind'] } => (f.kind === 'flash' || f.kind === 'blank') && failed.has(f.kind))
    .map((f) => ({ kind: f.kind, shotKey: f.shotKey ?? null, frames: f.frames ?? 1, detail: f.detail }));
  // KI-908: the scenes asked of the look judge that it never scored (a report written before the field has none).
  const lookUnjudged = (Array.isArray(r.look?.unjudged) ? r.look.unjudged : []).filter((x) => typeof x?.id === 'string').map((x) => ({ id: x.id, shotKey: x.shotKey ?? null }));
  return {
    failedChecks: (r.checks ?? []).filter((c) => !c.ok && !INFORMATION_CHECKS.includes(c.name)).map((c) => ({ name: c.name, detail: c.detail })),
    missingCast: (r.missingCast ?? []).filter((m) => m.kind === 'character' || m.kind === 'pose').map((m) => `${m.kind} ${m.key}`),
    emptyScenes: (s.scenes ?? []).filter((x) => x.template === 'stage' && x.endMs - x.startMs >= EMPTY_SCENE_MIN_MS && !(x.params?.actors ?? []).length).map((x) => ({ id: x.id, shotKey: x.shotKey ?? null })),
    lookFailing: (r.look?.scenes ?? []).filter((x) => !x.ok).map((x) => ({ id: x.id, shotKey: x.shotKey, score: x.score, issues: x.issues })),
    lookThreshold: threshold,
    ...(lookUnjudged.length ? { lookUnjudged } : {}),
    ...(staging.length ? { staging } : {}),
    ...(fileFaults.length ? { fileFaults } : {}),
  };
}

/**
 * SHOWN-1 (KI-901): what the Judge is not shown of a render's report yet. The 'shown' check and its scene notes are
 * new, and not every flag of them is a fault: until they have been held against real renders they stay in the render's
 * own report and on the owner's pages, and a paid verdict reads the report as it did before them.
 */
export const JUDGE_UNREAD_CHECKS: readonly string[] = ['shown'];
const JUDGE_UNREAD_NOTE = /^shown: /;
/** A report's checks as the Judge's digest lists them. */
export const judgedChecks = <T extends { name: string }>(checks: readonly T[]): T[] => checks.filter((c) => !JUDGE_UNREAD_CHECKS.includes(c.name));
/** A scene's notes as the Judge's digest lists (and ranks) them. */
export const judgedNotes = (notes: readonly string[]): string[] => notes.filter((n) => !JUDGE_UNREAD_NOTE.test(n));

/** A check's line in the digest: an information check that is not ok (sound effects that could not be had) is no failure (KI-320). */
const checkLabel = (c: { name: string; ok: boolean }) => (c.ok ? 'PASS' : INFORMATION_CHECKS.includes(c.name) ? 'INFO' : 'FAIL');

async function finishedRender(db: Database, projectId: string, renderId?: string): Promise<GateArtifact | null> {
  // The render named, whatever its storyboard's scope (a preview is rendered and judged too, when asked by its id).
  // With none named, KI-927: the newest finished render of a whole-script storyboard, the one the gate is about; a
  // preview's only where the project has no other. Read as "the newest of any scope", a preview rendered after the film
  // (the story voiced and planned again) was judged, advised on and acted on as the finished video.
  const finished = { projectId, status: 'SUCCEEDED' as const };
  const newest = { orderBy: [{ createdAt: 'desc' as const }, { id: 'desc' as const }] };
  const row = renderId
    ? await db.animationRender.findFirst({ where: { ...finished, id: renderId } })
    : ((await db.animationRender.findFirst({ where: { ...finished, storyboard: WHOLE_BOARD }, ...newest })) ?? (await db.animationRender.findFirst({ where: finished, ...newest })));
  if (!row) return null;
  const board = { id: row.storyboardId, version: row.storyboardVersion };
  const n = await db.animationRender.count({ where: { storyboardId: board.id, createdAt: { lte: row.createdAt } } });
  const report = (row.report ?? {}) as ReportShape;
  const facts = renderFactsOf(row.report, row.spec);
  // KI-908: a render with no report at all (none stored, or an empty one) has nothing measured to judge. Its facts are
  // left out, and the pre-check gives it to a person as "no report" instead of asking the model about an empty digest.
  const reported = !!row.report && typeof row.report === 'object' && !Array.isArray(row.report) && Object.keys(row.report).length > 0;
  const look = report.look?.scenes ?? [];
  // SHOWN-1 (KI-901): the checks and the scenes' notes as the Judge reads them (judgedChecks, judgedNotes).
  const checks = judgedChecks(report.checks ?? []);
  const scenes = (report.scenes?.list ?? []).map((x) => ({ ...x, notes: judgedNotes(x.notes) }));
  // KI-899: what each scene's line carries, so a digest over its bound leaves out scenes that passed and never these.
  // A fault: nobody on stage, under the look bar, a staging rule still broken. A flag: an issue the look judge noted,
  // a change by code, the simple staging standing in.
  const faulty = new Set([...facts.emptyScenes, ...facts.lookFailing].map((x) => x.id));
  const broken = new Set((facts.staging ?? []).map((p) => p.shotKey));
  // KI-900: a scene the look judge calls broken (LOOK_BROKEN_MAX or lower) outranks one only short of its bar, in both
  // scene lists, so a digest over its bound leaves the broken scenes out last and keeps both of a broken scene's lines.
  const lookBroken = new Set(facts.lookFailing.filter((x) => x.score <= LOOK_BROKEN_MAX).map((x) => x.id));
  const sceneRank = (x: { id: string; shotKey: string | null; source: string; notes: string[] }) =>
    lookBroken.has(x.id) ? 3 : faulty.has(x.id) || (x.shotKey !== null && broken.has(x.shotKey)) ? 2 : x.source === 'fallback' || x.notes.length ? 1 : 0;
  return {
    gate: 'ANIMATION',
    kind: 'animation_render',
    id: row.id,
    version: n,
    label: `the animated render of storyboard v${board.version} (render ${n})`,
    ...bounded([
      section('Facts', `${Math.round((report.durationMs ?? 0) / 1000)} s; spent $${(report.costs?.spentUsd ?? 0).toFixed(2)} of $${report.costs?.ceilingUsd ?? '?'}; ${facts.emptyScenes.length} empty scene(s); ${facts.missingCast.length} missing cast item(s)${facts.lookUnjudged?.length ? `; ${facts.lookUnjudged.length} scene(s) the look judge never scored (${excerpt(facts.lookUnjudged.map((x) => x.shotKey ?? x.id).join(', '), 300)})` : ''}`),
      section('Automatic checks', checks.map((c) => `- [${checkLabel(c)}] ${c.name}: ${c.detail}`).join('\n') || '- none recorded'),
      {
        title: `Look judge (bar ${facts.lookThreshold}/10)`,
        unit: 'scene',
        fault: 'a score under the bar or an issue noted',
        // KI-900: a broken scene is said apart from one only short of the bar.
        lines: look.map((x) => ({
          text: `- ${x.id} ${x.score}/10${x.ok ? '' : lookBroken.has(x.id) ? ` BROKEN (${LOOK_BROKEN_MAX} or lower)` : ' UNDER THE BAR'}: ${excerpt(x.issues.join('; '), 300)}`,
          rank: lookBroken.has(x.id) ? 3 : !x.ok ? 2 : x.issues.length ? 1 : 0,
        })),
        none: '- not run',
      },
      section('Cast', (report.castPlan?.characters ?? []).map((c) => `- ${c.key} ${c.name} [${c.basis}]`).join('\n') || '- none'),
      section('Missing cast', (report.missingCast ?? []).map((m) => `- ${m.kind} ${m.key}: ${m.reason}`).join('\n') || '- none'),
      {
        title: 'Scenes (what code changed)',
        unit: 'scene',
        fault: 'a measured fault, a change by code or the simple staging standing in',
        lines: scenes.map((x) => ({ text: `- ${x.id} ${x.template}/${x.source}: ${excerpt(x.notes.join('; '), 240) || 'as staged'}`, rank: sceneRank(x) })),
      },
    ], LISTED_DIGEST_MAX_CHARS),
    facts: { gate: 'ANIMATION', ...(reported ? { render: facts } : {}) },
  };
}

/** A finished render of the project as the ANIMATION gate's artifact (null: no such render, or it has not finished). */
export function renderArtifact(d: Pick<ArtifactDeps, 'db'>, projectId: string, renderId: string): Promise<GateArtifact | null> {
  return finishedRender(d.db, projectId, renderId);
}

/** The artifact under review at a gate, or null. */
export async function loadGateArtifact(d: ArtifactDeps, projectId: string, gate: JudgeGate): Promise<GateArtifact | null> {
  switch (gate) {
    case 'RESEARCH':
      return research(d.db, projectId);
    case 'STORY_SELECTION':
      return selection(d.db, projectId);
    case 'STORY':
      return architecture(d.db, projectId);
    case 'SCRIPT':
      return script(d.db, projectId);
    case 'VOICE':
      return narration(d, projectId);
    case 'STORYBOARD':
      return storyboard(d, projectId);
    case 'ANIMATION':
      return finishedRender(d.db, projectId);
    case 'COMMISSION':
      return loadCommission(d.db, projectId);
    // The episode's own gates: nothing of theirs is loaded per project (the EpisodeDirector judges them).
    case 'EPISODE':
    case 'EPISODE_FINAL':
      return null;
  }
}

// ── COMMISSION (docs/design/ANTHOLOGY_EPISODES.md §3.2) ──────────────────────

/** A claim's verdicts as the Judge reads them, strongest first. */
const VERDICT_ORDER = ['ESTABLISHED', 'PROBABLE', 'DISPUTED', 'UNVERIFIED', 'MYTH'];

/** The catalogue titles a commission is shown, newest first (for originality). */
const CATALOGUE_SHOWN = 60;
/** The briefs a commission is shown (the newest), each whole up to a further round's brief's length. */
const BRIEFS_SHOWN = 4;
const BRIEF_MAX_CHARS = 2000;
/** The dossier summary as a commission is shown it. */
const SUMMARY_MAX_CHARS = 3000;

/**
 * The more-research rounds a story's commission has had since its research was last approved, judging dossier version
 * `version`: the more of the Autopilot's COMMISSION send-backs (as it counts them) and the earlier dossier versions a
 * COMMISSION judgement that acted sent back. The judgement is written before the send-back's side effects and the
 * Autopilot's event after them, so a crash in between still counts the round once its new dossier exists; a
 * send-back on this version has not run yet, and an advisory one never runs.
 */
async function moreResearchRounds(db: Database, projectId: string, version: number): Promise<number> {
  const last = await db.approval.findFirst({ where: { projectId, gate: 'RESEARCH', decision: 'APPROVED' }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } });
  const since = last ? { createdAt: { gt: last.createdAt } } : {};
  const [events, sentBack] = await Promise.all([
    db.projectEvent.count({
      where: { projectId, type: EVENT.AUTOPILOT_ACTION, ...since, AND: [{ data: { path: ['action'], equals: 'SENT_BACK' } }, { data: { path: ['gate'], equals: 'COMMISSION' } }] },
    }),
    db.judgement.findMany({ where: { projectId, gate: 'COMMISSION', verdict: 'SEND_BACK', advisory: false, artifactVersion: { lt: version }, ...since }, distinct: ['artifactId'], select: { artifactId: true } }),
  ]);
  return Math.max(events, sentBack.length);
}

/**
 * The commissioning that applies to a story: its episode's snapshot (settings.commissioning, taken from the episode's
 * guide version when it was pitched; later versions never change a running episode), else its channel's pinned guide.
 * A snapshot or a guide that cannot be read is a problem named, never the defaults.
 */
async function commissioningOf(
  db: Database,
  projectId: string,
  episode: { settings: unknown; channelGuide: { version: number } } | null,
): Promise<{ profile: CommissioningProfile; guideVersion: number | null; minutes: MinuteRange } | { problem: string }> {
  if (episode) {
    const settings = EpisodeSettings.safeParse(episode.settings);
    if (!settings.success) return { problem: `the episode's settings cannot be read (${settings.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).slice(0, 3).join('; ')})` };
    return { profile: settings.data.commissioning, guideVersion: episode.channelGuide.version, minutes: productionMinutes(settings.data.format) };
  }
  try {
    const config = await resolveChannelConfig(db, projectId);
    if (config.channel && !config.guide) return { problem: `channel ${config.channel.slug} has no style guide` };
    return { profile: config.profile.editorial.commissioning, guideVersion: config.guide?.version ?? null, minutes: config.minutes };
  } catch (err) {
    if (err instanceof ChannelConfigError) return { problem: err.message };
    throw err;
  }
}

/**
 * The commissioning a project's COMMISSION gate is decided on (commissioningOf: its episode's snapshot, else its
 * channel's pinned guide), as its rubric is built from it; or why it cannot be read.
 */
export async function commissioningSource(db: Database, projectId: string): Promise<CommissioningSource | { problem: string }> {
  const project = await db.project.findUnique({ where: { id: projectId }, select: { episode: { select: { settings: true, channelGuide: { select: { version: true } } } } } });
  const applies = await commissioningOf(db, projectId, project?.episode ?? null);
  return 'problem' in applies ? applies : { profile: applies.profile, guideVersion: applies.guideVersion };
}

/** How a COMMISSION artifact is loaded: the story's research under review (the default), or a re-run (§3.7). */
export interface CommissionLoad {
  /**
   * A re-run of a story's commission on an existing dossier (§3.7: an ACCEPTED reserve story whose COMMISSION
   * judgement is older than 30 days is judged again before it is re-activated): the named dossier version, under review
   * or approved. A re-run never sends the story back for more research (its rounds are held at their limit), so
   * anything but PASS leaves it in reserve.
   */
  rerun?: { dossierVersion: number };
}

/**
 * A researched story candidate under review (kind EPISODE_STORY, its newest dossier IN_REVIEW; a re-run: the named
 * version): the dossier summary, its key claims with their verdicts and source tiers, the quality report, the candidate
 * as pitched (its title, hook, premise and angle: never the pitch writer's self-scores or reasoning, §1.1), the probe
 * counts, the channel's catalogue titles for originality, and the runtime model by code. The facts carry what code
 * decides with. The Judge loads the default itself; a re-run is passed to it (JudgeOptions.artifact).
 */
export async function loadCommission(db: Database, projectId: string, load: CommissionLoad = {}): Promise<GateArtifact | null> {
  const project = await db.project.findUnique({
    where: { id: projectId },
    select: {
      kind: true,
      channelId: true,
      metadata: true,
      episode: { select: { settings: true, channelGuide: { select: { version: true } } } },
      // Never the pitch writer's self-scores or reasoning (its estimate, evidence notes, new-evidence case): the Judge sees the work and the evidence (§1.1).
      episodeCandidate: { select: { id: true, candidateKey: true, storyKey: true, title: true, subjectKey: true, hook: true, premise: true, angle: true, subject: true, era: true, region: true, tone: true, probe: true } },
    },
  });
  if (!project || project.kind !== 'EPISODE_STORY') return null;
  const d = load.rerun
    ? await db.researchDossier.findFirst({ where: { projectId, version: load.rerun.dossierVersion, status: { in: ['IN_REVIEW', 'APPROVED'] } } })
    : await db.researchDossier.findFirst({ where: { projectId, status: 'IN_REVIEW' }, orderBy: { version: 'desc' } });
  if (!d) return null;
  const claims = await db.researchClaim.findMany({
    where: { dossierId: d.id },
    orderBy: [{ sortOrder: 'asc' }, { claimKey: 'asc' }],
    select: { claimKey: true, importance: true, statement: true, claimType: true, verdict: true, confidence: true, citations: { select: { stance: true, quoteVerified: true, source: { select: { id: true, sourceType: true, title: true, url: true, domain: true, publishedDate: true } } } } },
  });
  const key = claims.filter((c) => c.importance === 'KEY');
  const rest = claims.filter((c) => c.importance !== 'KEY');
  // Sources are labelled S1, S2, … in the order the claims shown first cite them.
  const labels = new Map<string, string>();
  const sources: Record<string, string> = {};
  const sourceLines: string[] = [];
  for (const c of [...key, ...rest]) {
    for (const { source: x } of c.citations) {
      if (labels.has(x.id)) continue;
      const label = `S${labels.size + 1}`;
      labels.set(x.id, label);
      sources[label] = x.url ?? x.title;
      sourceLines.push(`- ${label} tier ${SOURCE_TIER[x.sourceType]} ${x.sourceType}: "${excerpt(x.title, 160)}"${x.domain ? ` (${x.domain}${x.publishedDate ? `, ${x.publishedDate}` : ''})` : x.publishedDate ? ` (${x.publishedDate})` : ''}`);
    }
  }
  const cites = (c: (typeof claims)[number]) =>
    c.citations.map((x) => `${labels.get(x.source.id)} tier ${SOURCE_TIER[x.source.sourceType]}${x.stance === 'SUPPORTS' ? '' : ` ${x.stance.toLowerCase()}`}${x.quoteVerified ? ' quote verified' : ''}`).join(', ') || 'no source';
  const claimLine = (c: (typeof claims)[number]) => `- ${c.claimKey} [${c.verdict} · ${c.confidence}] (${c.claimType}) ${excerpt(c.statement, 400)} · ${cites(c)}`;
  const tally = VERDICT_ORDER.map((v) => [v, claims.filter((c) => c.verdict === v).length] as const).filter(([, n]) => n > 0);

  const applies = await commissioningOf(db, projectId, project.episode);
  const runtime = commissionRuntime(key.length, 'problem' in applies ? null : applies.minutes);
  // The channel's catalogue for originality: the newest titles (a long catalogue must not crowd out the evidence).
  const made = project.channelId ? { channelId: project.channelId, qaStatus: { not: 'WITHDRAWN' } } : null;
  const [catalogue, catalogued] = made
    ? await Promise.all([db.catalogueStory.findMany({ where: made, orderBy: [{ approvedAt: 'desc' }, { id: 'desc' }], take: CATALOGUE_SHOWN, select: { title: true, storyKey: true } }), db.catalogueStory.count({ where: made })])
    : [[], 0];
  const c = project.episodeCandidate;
  const probe = c ? PitchProbe.safeParse(c.probe) : null;
  const brief = ((project.metadata as { editorialBrief?: unknown } | null)?.editorialBrief ?? []) as unknown;
  // The newest briefs, whole (a further round's brief is what its dossier is judged against).
  const briefs = (Array.isArray(brief) ? brief.filter((x): x is string => typeof x === 'string') : []).slice(-BRIEFS_SHOWN);
  const minutes = runtime.minutes ? `${runtime.minutes.min}–${runtime.minutes.max} minutes` : 'an unknown length';
  const facts: CommissionFacts = {
    profile: 'problem' in applies ? null : applies.profile,
    problem: 'problem' in applies ? applies.problem : null,
    guideVersion: 'problem' in applies ? null : applies.guideVersion,
    moreResearchUsed: load.rerun ? EPISODE_LOOPS.moreResearch : await moreResearchRounds(db, projectId, d.version),
    rerun: load.rerun !== undefined,
    sources,
    runtime,
    jobId: d.jobId,
    candidate: c ? { id: c.id, key: c.candidateKey, storyKey: c.storyKey } : null,
  };
  const title = c?.title ?? 'the story';
  return {
    gate: 'COMMISSION',
    kind: 'research_dossier',
    id: d.id,
    version: d.version,
    label: `the commission of "${excerpt(title, 120)}" (research dossier v${d.version}${load.rerun ? ', a re-run' : ''})`,
    // In order of what must survive the cut (bounded): the candidate and the briefs its research was given first.
    ...bounded([
      section(
        'The candidate as pitched',
        c
          ? [`${c.candidateKey} "${c.title}" (${c.subjectKey}) · ${c.subject} · ${c.era} · ${c.region} · ${c.tone}`, `Hook: ${excerpt(c.hook, 500)}`, `Premise: ${excerpt(c.premise, 800)}`, `Angle: ${excerpt(c.angle, 500)}`].join('\n')
          : '(no candidate row: judge the dossier alone)',
      ),
      ...(briefs.length ? [section('Briefs this research was given', briefs.map((b) => `- ${excerpt(b, BRIEF_MAX_CHARS)}`).join('\n'))] : []),
      section('Discovery probe', probe?.success ? `${probe.data.searches} searches, ${probe.data.results} results, ${probe.data.preferredHits} on the research's preferred domains, ${probe.data.coverageHits} existing videos on the story` : '(none recorded)'),
      section('Dossier summary', excerpt(d.summary ?? '(none)', SUMMARY_MAX_CHARS)),
      section(`Key claims (${key.length} of ${claims.length}; by verdict: ${tally.map(([v, n]) => `${v} ${n}`).join(', ') || 'none'})`, key.map(claimLine).join('\n') || '- none marked KEY'),
      section(`Sources (tier 1: primary, academic, book, archive; 2: reputable secondary; 3: general reference; 4: general web)`, sourceLines.join('\n') || '- none cited'),
      section(`Quality report (${d.qualityPassed ? 'passed' : 'not passed'})`, reportLines(d.qualityReport)),
      section('Coherence issues', excerpt((d.qualityReport as { coherenceIssues?: unknown } | null)?.coherenceIssues ?? [], 2000)),
      section(
        'Runtime model (by code: a fact)',
        `${runtime.keyClaims} key claims × ${DURATION_MODEL.perEventSec} s + a hook of ${DURATION_MODEL.hookSec} s, a reveal of ${DURATION_MODEL.revealSec} s and an ending of ${DURATION_MODEL.endingSec} s = ${runtime.estimatedSec} s (${Math.floor(runtime.estimatedSec / 60)} min ${runtime.estimatedSec % 60} s), against a story of ${minutes}${runtime.fit ? `: ${runtime.fit === 'WITHIN' ? 'within it' : runtime.fit === 'SHORT' ? 'short of it' : 'over it'}` : ''}`,
      ),
      section(
        `The channel's catalogue (${catalogued} ${catalogued === 1 ? 'story' : 'stories'} made${catalogued > catalogue.length ? `, the newest ${catalogue.length} shown` : ''}: for originality)`,
        catalogue.map((x) => `- ${excerpt(x.title, 160)} (${x.storyKey})`).join('\n') || '- none yet',
      ),
      section(`Other claims (${rest.length})`, excerpt(rest.map(claimLine).join('\n'), 5000) || '- none'),
      section('Content (excerpt)', excerpt(d.content, 4000)),
    ]),
    facts: { gate: 'COMMISSION', commission: facts },
  };
}
