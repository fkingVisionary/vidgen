import { selectionProblem, type JudgeGate, type StoryboardView, type VoiceQaFinding } from '@docengine/core';
import type { Database } from '@docengine/database';
import { approvedScript } from '@docengine/voice';
import type { GateFacts } from './verdict.ts';

/**
 * The artifact a gate decides, as the Judge reads it: the exact version
 * under review (its id and number, so a judgement names what it scored), a
 * compact digest for the prompt, and the facts the pre-checks read. Null
 * when nothing is under review at that gate.
 */

export interface GateArtifact {
  gate: JudgeGate;
  kind: 'research_dossier' | 'story_pack' | 'story_architecture' | 'script' | 'voice_assembly' | 'storyboard';
  id: string;
  version: number | null;
  /** "script v3", "the narration (voice run 2, assembly v1)". */
  label: string;
  /** What the Judge is shown (bounded). */
  digest: string;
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

/** Upper bound of a digest, in characters (the prompt stays well inside one call's budget). */
export const DIGEST_MAX_CHARS = 24_000;

/** A value as compact JSON, cut at `max` characters with a marker. */
export function excerpt(value: unknown, max: number): string {
  const s = typeof value === 'string' ? value : JSON.stringify(value ?? null);
  return s.length <= max ? s : `${s.slice(0, max)}… [cut: ${s.length - max} more characters]`;
}

interface Check {
  status: string;
  label: string;
  detail: string;
}
const checksOf = (report: unknown): Check[] => ((report as { checks?: Check[] } | null)?.checks ?? []).filter((c) => typeof c?.label === 'string');
const failed = (report: unknown) => checksOf(report).filter((c) => c.status === 'FAIL').map((c) => ({ label: c.label, detail: c.detail }));
const reportLines = (report: unknown) =>
  checksOf(report)
    .map((c) => `- [${c.status}] ${c.label}: ${c.detail}`)
    .join('\n') || '- (no checks recorded)';

function section(title: string, body: string): string {
  return `## ${title}\n${body.trim()}\n`;
}

function bounded(parts: string[]): string {
  const out = parts.join('\n');
  return out.length <= DIGEST_MAX_CHARS ? out : `${out.slice(0, DIGEST_MAX_CHARS)}\n… [digest cut]`;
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
    digest: bounded([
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
    digest: bounded([
      section('Proposed documentary', `Premise: ${content?.selection?.workingPremise ?? '(none)'}\nCentral question: ${content?.selection?.centralQuestion ?? '(none)'}\nRationale: ${content?.selection?.rationale ?? '(none)'}`),
      section(
        `Selected units (${units.length})`,
        units
          .map((u) => `- ${u.candidateKey} "${u.title}" · ${u.storyType} · ${u.historicalStatus} (confidence ${u.historicalConfidence}) · story ${u.storyValue}/history ${u.historicalValue}\n  ${excerpt(`${u.hook} Stakes: ${u.stakes}. Turning point: ${u.turningPoint}.`, 400)}${u.notes ? `\n  caveats: ${excerpt(u.notes, 300)}` : ''}${u.aiSelectionReason ? `\n  why: ${excerpt(u.aiSelectionReason, 300)}` : ''}`)
          .join('\n'),
      ),
      section(`Mining quality report (${pack.qualityPassed ? 'passed' : 'not passed'})`, reportLines(pack.qualityReport)),
    ]),
    facts: { gate: 'STORY_SELECTION', qualityPassed: pack.qualityPassed, failedChecks: failed(pack.qualityReport), selectionProblem: selectionProblem(units.length) },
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
    digest: bounded([
      section('Runtime', `planned ${a.estimatedDurationSec ?? '?'} s for a target of ${a.targetDurationSec ?? '?'} s`),
      section(`Quality report (${a.qualityPassed ? 'passed' : 'not passed'})`, reportLines(a.qualityReport)),
      section('Architecture', excerpt(a.content, 16_000)),
      ...(a.notes ? [section('Brief of this version', a.notes)] : []),
    ]),
    facts: { gate: 'STORY', qualityPassed: a.qualityPassed, failedChecks: failed(a.qualityReport) },
  };
}

async function script(db: Database, projectId: string): Promise<GateArtifact | null> {
  const s = await db.script.findFirst({ where: { projectId, status: 'IN_REVIEW' }, orderBy: { version: 'desc' }, include: { scenes: { orderBy: { sortOrder: 'asc' }, select: { sequenceNumber: true, title: true, reviewStatus: true } } } });
  if (!s) return null;
  const blocks = await db.scriptBlock.findMany({ where: { scriptId: s.id }, orderBy: [{ blockKey: 'asc' }], select: { blockKey: true, text: true, infoClass: true, speakerId: true } });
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
  return {
    gate: 'SCRIPT',
    kind: 'script',
    id: s.id,
    version: s.version,
    label: `the script v${s.version}`,
    digest: bounded([
      section('Facts', `${s.wordCount ?? '?'} words, about ${s.estimatedDurationSec ?? '?'} s for a target of ${s.targetDurationSec ?? '?'} s; editor's scores: ${excerpt(s.scores, 600)}`),
      section(`Quality gate (${s.qualityPassed ? 'passed' : 'not passed'})`, reportLines(s.qualityReport)),
      section("Script editor's review", excerpt(content?.editor ?? null, 3000)),
      section('Fact check', excerpt(content?.factCheck ?? null, 3000)),
      section('Writing diagnostics', excerpt(content?.narration?.diagnostics ?? null, 2000)),
      section('Narration', excerpt(text, 14_000)),
    ]),
    facts: { gate: 'SCRIPT', qualityPassed: s.qualityPassed, failedChecks: failed(s.qualityReport), rejectedSections: rejected },
  };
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
    digest: bounded([
      section('Facts', `Whole script v${approved.version}: ${run.chunks.length} chunks, ${Math.round(assembly.totalDurationMs / 1000)} s assembled, ${assembly.complete ? 'complete' : 'INCOMPLETE'}; current takes ${tally}`),
      section('Voice QA (live)', findings.map((f) => `- [${f.severity}] ${f.kind}${f.ref ? ` ${f.ref}` : ''}: ${f.detail}`).join('\n') || '- no findings'),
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
  return {
    gate: 'STORYBOARD',
    kind: 'storyboard',
    id: v.id,
    version: v.version,
    label: `the storyboard v${v.version}`,
    digest: bounded([
      section('Facts', `${v.beatCount} beats, ${v.shotCount} shots over ${Math.round((v.runtimeMs ?? 0) / 1000)} s; approach ${v.approach}; forecast ${v.estimatedCostUsd === null ? 'unpriced' : `$${v.estimatedCostUsd.toFixed(2)}`} (${v.unpricedShotCount} unpriced shots); narration ${v.inputs.narration.approval}`),
      section('Live QA', v.qa.live.map((f) => `- [${f.severity}] ${f.kind}${f.ref ? ` ${f.ref}` : ''}: ${f.detail}`).join('\n') || '- no findings'),
      section('Rhythm', excerpt(v.rhythm, 1500)),
      section('Evidence coverage', `${v.evidenceCoverage.traced}/${v.evidenceCoverage.factualShots} factual shots traced${v.evidenceCoverage.untraced.length ? `; untraced: ${v.evidenceCoverage.untraced.join(', ')}` : ''}`),
      section('Beats', v.beats.map((b) => `- ${b.key} ${b.treatment} ${b.infoClass} ${Math.round(b.durationMs / 100) / 10} s: ${excerpt((b.content as { title?: string; concept?: string }).title ?? '', 120)}`).join('\n')),
      section('Shots', v.shots.map((s) => `- ${s.key} (${s.beatKey}) ${Math.round(s.durationMs / 100) / 10} s: ${excerpt(s.spec.description, 240)}`).join('\n')),
    ]),
    facts: { gate: 'STORYBOARD', storyboardFindings: v.qa.live, narrationApproval: v.inputs.narration.approval, beatOfShot: Object.fromEntries(v.shots.map((s) => [s.key, s.beatKey])), rejectedShots },
    beatKeys: v.beats.map((b) => b.key),
  };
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
  }
}
