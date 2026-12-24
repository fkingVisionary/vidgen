import { EpisodeChapter, EpisodeCutManifest, type JudgeGate } from '@docengine/core';
import type { Database, Tx } from '@docengine/database';
import { loadFrameVersion, renderFrameDraft } from '@docengine/script';
import { z } from 'zod';
import { DIGEST_MAX_CHARS, type GateArtifact } from '../artifacts.ts';
import { episodePackageOptions, spokenTitleOf } from '../packaging.ts';

/**
 * The FINAL artifact (docs/design/ANTHOLOGY_EPISODES.md §9.4, design #12): what the Judge reads of a cut and its package
 * at EPISODE_FINAL, built by code. The connective script whole, by part, with its claim keys; per story its title and
 * logline, three key claims with their verdicts, its payoff, its measured length and its COMMISSION, SCRIPT and
 * ANIMATION scores; the running order with the chapters; the QA summary, its warnings and the vision findings; each
 * cold-open tease with where it pays off; the package (titles, thumbnail texts and layouts, their claim keys, and what
 * the pays-off check dropped). No story transcript: each story's words and pictures were judged at its own gates.
 *
 * A digest over DIGEST_MAX_CHARS is never cut (KI-112): the Director records a FINAL judgement ESCALATE of its own
 * (`tooLargeSummary`) and holds the episode for its owner, who watches it at Gate 2.
 */

type Db = Database | Tx;

/** The judgement identity of a cut at FINAL: the frame project, EPISODE_FINAL, the cut's id and version (§9.4). */
export const FINAL_GATE: JudgeGate = 'EPISODE_FINAL';
export const FINAL_ARTIFACT_KIND = 'episode_final' as const;

/** What a too-large digest's judgement says (the Director's own, `precheck`): the hold and Gate 2 read it. */
export const TOO_LARGE_PREFIX = 'The episode is too large to judge';
export const tooLargeSummary = (chars: number) => `${TOO_LARGE_PREFIX}: what the Judge reads of it for the final review runs ${chars} characters, over the Judge's ${DIGEST_MAX_CHARS}. Watch it yourself at Gate 2.`;

/** How the Judge names a fix's target in this digest: the segment key, or PACKAGE (the Director routes by it). */
export const FINAL_TARGET_RULE =
  "Name each fix's target with the key of the segment it concerns, exactly as the running order below writes it (COLD_OPEN, INTRO, S1…, T1…, CONCLUSION), or PACKAGE for a title or a thumbnail, or ASSEMBLY for the sound or picture of the whole master. Say in the instruction whether the words or the picture are at fault.";

const line = (s: string) => s.replace(/\s+/g, ' ').trim();

/**
 * KI-910: the most QA warnings the digest lists, and each one's length. A long episode's QA can carry hundreds of
 * warnings (one per scene of every story), and they alone took the digest past what the Judge reads: the episode was
 * then "too large to judge" and held for its owner, for notes that block nothing. Every blocking finding is still
 * listed whole; of the warnings the first ones, with the count of the rest said, so the Judge knows the list is cut.
 */
export const QA_WARNINGS_LISTED = 30;
const QA_WARNING_CHARS = 200;
export function warningLines(lines: readonly string[]): string[] {
  const listed = lines.slice(0, QA_WARNINGS_LISTED).map((l) => (l.length > QA_WARNING_CHARS ? `${l.slice(0, QA_WARNING_CHARS - 1)}…` : l));
  const more = lines.length - listed.length;
  return more > 0 ? [...listed, `- (${more} more warning${more === 1 ? '' : 's'} not listed here: none of them blocks)`] : listed;
}
const mmss = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}`;
const Score = z.number().nullable();

export interface FinalDigest {
  digest: string;
  chars: number;
  tooLarge: boolean;
}

/** The cut's FINAL artifact for the Judge (GateArtifact kind episode_final, keyed by the cut's id and version). */
export function finalArtifact(cut: { id: string; version: number }, digest: string): GateArtifact {
  return { gate: FINAL_GATE, kind: FINAL_ARTIFACT_KIND, id: cut.id, version: cut.version, label: `the episode, cut v${cut.version}, with its package`, digest, facts: { gate: FINAL_GATE } };
}

/** The FINAL digest of a READY cut (with its package and QA report): never cut, `tooLarge` when over DIGEST_MAX_CHARS. */
export async function buildFinalDigest(db: Db, cutId: string): Promise<FinalDigest> {
  const cut = await db.episodeCut.findUniqueOrThrow({ where: { id: cutId }, include: { episode: true } });
  const e = cut.episode;
  const out: string[] = [];
  const section = (title: string, body: string) => out.push(`## ${title}\n${body.trim()}\n`);
  section('How to name a fix', FINAL_TARGET_RULE);
  section('The episode', [`Theme: ${line(e.theme)}`, e.logline ? `Logline: ${line(e.logline)}` : null, `Cut v${cut.version}, running order v${cut.orderVersion}${cut.durationMs !== null ? `, ${mmss(cut.durationMs)} long` : ''}`].filter(Boolean).join('\n'));

  // The running order, with each segment's measured length, and the chapters.
  const segments = await db.episodeSegment.findMany({ where: { episodeId: e.id, orderVersion: cut.orderVersion }, orderBy: { position: 'asc' }, select: { segmentKey: true, role: true, storyProjectId: true, candidateId: true } });
  const manifest = EpisodeCutManifest.safeParse(cut.manifest);
  const lengthOf = new Map((manifest.success ? manifest.data.segments : []).map((s) => [s.key, s.durationMs ?? null]));
  const chapters = z.array(EpisodeChapter).safeParse(cut.chapters).data ?? [];
  const candidates = await db.episodeCandidate.findMany({ where: { episodeId: e.id }, select: { id: true, candidateKey: true, title: true, premise: true, hook: true } });
  const candidateOf = new Map(candidates.map((c) => [c.id, c]));
  section(
    'Running order',
    segments.map((s) => `- ${s.segmentKey} (${s.role.toLowerCase()})${s.candidateId ? `: "${candidateOf.get(s.candidateId)?.title ?? '?'}"` : ''}${lengthOf.get(s.segmentKey) ? `, ${mmss(lengthOf.get(s.segmentKey)!)}` : ''}`).join('\n'),
  );
  section('Chapters', chapters.map((c) => `- ${mmss(c.startMs)} ${c.segmentKey}: ${line(c.title)}`).join('\n') || '- (none recorded)');

  // The connective script, whole, from the frame's newest approved script for this order.
  const scripts = await db.script.findMany({ where: { projectId: e.frameProjectId, status: 'APPROVED' }, orderBy: { version: 'desc' }, select: { version: true } });
  let frame: Awaited<ReturnType<typeof loadFrameVersion>> = null;
  for (const s of scripts) {
    const loaded = await loadFrameVersion(db, e.frameProjectId, s.version);
    if (loaded && loaded.meta.orderVersion === cut.orderVersion) {
      frame = loaded;
      break;
    }
  }
  section('The connective script (what the presenter says, by part, with the claims each line rests on)', frame ? `Frame script v${frame.row.version}\n${renderFrameDraft(frame.draft.sections)}` : '(no approved frame script for this running order)');

  // Each story: title, logline, three key claims, the payoff, its length, its scores.
  const storySegments = segments.filter((s) => s.role === 'STORY' && s.storyProjectId);
  for (const s of storySegments) {
    const projectId = s.storyProjectId!;
    const c = s.candidateId ? candidateOf.get(s.candidateId) : undefined;
    const dossier = await db.researchDossier.findFirst({ where: { projectId, status: 'APPROVED' }, orderBy: { version: 'desc' }, select: { id: true } });
    const claims = dossier ? await db.researchClaim.findMany({ where: { dossierId: dossier.id }, select: { claimKey: true, statement: true, verdict: true, importance: true, sortOrder: true } }) : [];
    const rank = { KEY: 0, SUPPORTING: 1, BACKGROUND: 2 } as Record<string, number>;
    const key = [...claims].sort((a, b) => (rank[a.importance] ?? 3) - (rank[b.importance] ?? 3) || a.sortOrder - b.sortOrder).slice(0, 3);
    const payoffKeys = frame?.meta.stories.find((x) => x.projectId === projectId)?.payoff ?? [];
    const payoff = claims.filter((x) => payoffKeys.includes(x.claimKey));
    const scores: string[] = [];
    for (const gate of ['COMMISSION', 'SCRIPT', 'ANIMATION'] as const) {
      const j = await db.judgement.findFirst({ where: { projectId, gate, advisory: false }, orderBy: { createdAt: 'desc' }, select: { verdict: true, score: true } });
      const score = Score.safeParse(j?.score ?? null).data ?? null;
      scores.push(`${gate} ${j ? `${j.verdict}${score !== null ? ` ${score.toFixed(1)}/10` : ''}` : 'not judged'}`);
    }
    section(
      `Story ${s.segmentKey}: "${c?.title ?? '?'}"`,
      [
        c?.premise ? `Logline: ${line(c.premise)}` : null,
        `Key claims:\n${key.map((x) => `- ${s.segmentKey}:${x.claimKey} [${x.verdict}] ${line(x.statement)}`).join('\n') || '- (none)'}`,
        `Payoff:\n${payoff.map((x) => `- ${s.segmentKey}:${x.claimKey} ${line(x.statement)}`).join('\n') || '- (none recorded)'}`,
        `Measured length: ${lengthOf.get(s.segmentKey) ? mmss(lengthOf.get(s.segmentKey)!) : 'not measured'}`,
        `Scores: ${scores.join('; ')}`,
      ]
        .filter(Boolean)
        .join('\n'),
    );
  }

  // The cold open's teases, each with where it pays off (the chapter of the story its claim is from).
  const coldOpen = frame?.draft.sections.find((x) => frame!.meta.parts.find((p) => p.seq === x.sequence)?.key === 'COLD_OPEN');
  const teased = [...new Set((coldOpen?.blocks ?? []).flatMap((b) => b.claimKeys ?? []))];
  const opening = frame?.meta.opening;
  // SW-033: an episode that opens on its title teases nothing: its title flash, then an intro that names no story.
  if (opening)
    section(
      'The opening',
      `A title flash: the episode opens on its title, read aloud ("${line(opening.title)}"), and is published under it. The intro gives the theme and the promise only: it names no story's people, places, dates or figures, and cites no claim.`,
    );
  else section(
    'Cold-open teases',
    teased.length
      ? teased
          .map((k) => {
            const story = k.split(':')[0]!;
            const chapter = chapters.find((c) => c.segmentKey === story);
            return `- ${k}: pays off in ${story}${chapter ? ` (chapter at ${mmss(chapter.startMs)})` : ''}`;
          })
          .join('\n')
      : '- (the cold open cites no claim)',
  );

  // QA: its summary, warnings and the vision findings.
  const report = cut.qaReportId ? await db.qaReport.findUnique({ where: { id: cut.qaReportId }, select: { overallScore: true, hasBlockingErrors: true, findings: true } }) : null;
  const findings = QaDoc.safeParse(report?.findings).data;
  section(
    'QA',
    report
      ? [
          `Score ${report.overallScore ?? '?'} (for display only); ${report.hasBlockingErrors ? `${findings?.blockingErrors.length ?? '?'} blocking finding(s)` : 'nothing blocks'}; review ${findings?.review?.status ?? 'unknown'}`,
          ...(findings?.blockingErrors ?? []).map((f) => `- BLOCKING ${f.ref ?? f.target ?? ''}: ${line(f.message)}`),
          ...warningLines((findings?.warnings ?? []).map((f) => `- ${f.source === 'vision' ? 'vision' : 'warning'} ${f.ref ?? f.target ?? ''}: ${line(f.message)}`)),
        ].join('\n')
      : '(no QA report)',
  );

  // The package: titles, thumbnails, their claim keys, and the pays-off check's drops.
  const pkg = await db.videoPackage.findFirst({ where: { episodeCutId: cut.id }, orderBy: { createdAt: 'desc' }, select: { payOffCheck: true } });
  const options = pkg ? episodePackageOptions(pkg.payOffCheck) : [];
  const spoken = pkg ? spokenTitleOf(pkg.payOffCheck) : null;
  section(
    'The package',
    pkg
      ? [
          ...options.filter((o) => o.paysOff).map((o) => (spoken && o.kind === 'title' && o.text === spoken ? `- title (spoken: the episode opens on it, the theme approved at Gate 1): "${line(o.text)}"` : `- ${o.kind}${o.layout ? ` (${o.layout}${o.story ? `, ${o.story}` : ''})` : ''}: "${line(o.text)}" rests on ${o.claimKeys.join(', ') || 'no claim'}`)),
          ...options.filter((o) => !o.paysOff).map((o) => `- DROPPED ${o.kind}: "${line(o.text)}": ${line(o.reason)}`),
        ].join('\n') || '- (no options recorded)'
      : '(not packaged)',
  );

  const digest = out.join('\n');
  return { digest, chars: digest.length, tooLarge: digest.length > DIGEST_MAX_CHARS };
}

const QaItem = z.looseObject({ message: z.string(), ref: z.string().optional(), target: z.string().optional(), source: z.string().optional() });
const QaDoc = z.looseObject({ blockingErrors: z.array(QaItem), warnings: z.array(QaItem), review: z.looseObject({ status: z.string() }).optional() });
