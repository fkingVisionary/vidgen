import {
  DEFAULT_PRESENTATION_INSTRUCTION,
  HEDGE_PATTERN,
  PRESENTATIONS,
  readClaimKeys,
  type ClaimPresentation,
  type Presentation,
} from '@docengine/core';
import type { EvidenceBase } from './evidence.ts';
import type { ArchitectOutput } from './schemas.ts';
import { matchRef } from './text.ts';

/**
 * What code mends in a plan before its rules judge it (KI-996). A plan costs up to US$3, and it used to fail for slips
 * that have one right answer: "C12" for C012, "r1" or a person's own name for R1, a claim's presentation left out or
 * of the wrong kind for its verdict. Each repair is noted, and none makes a claim look firmer than it is. What has no
 * single right answer stays as it was, and the rules refuse it.
 */

/**
 * A plan with its references written as they are declared: claim keys, story units, cast ids and question ids. A
 * reference that fits nothing, or more than one, is left alone.
 */
export function repairRefs(
  plan: ArchitectOutput,
  evidence: EvidenceBase,
  units: readonly { key: string; title: string }[],
): { plan: ArchitectOutput; notes: string[] } {
  const notes = new Set<string>();
  const reader = (what: string, known: readonly { ref: string; title?: string }[]) => (given: string) => {
    const ref = matchRef(given, known);
    if (ref === null || ref === given.trim()) return given;
    notes.add(`Read the ${what} "${given.trim()}" as ${ref}`);
    return ref;
  };
  // Claims are read by the one rule of the script and the presenter, which knows several keys in one string.
  const claims = (given: readonly string[]) =>
    given.flatMap((k) => {
      const keys = readClaimKeys([k], evidence.claims);
      if (keys.length && keys.join() !== k.trim()) notes.add(`Read the claim "${k.trim()}" as ${keys.join(', ')}`);
      return keys;
    });
  /** The claim of a field that holds one key: a list of them stays as written, and is refused. */
  const claim = (given: string) => (readClaimKeys([given], evidence.claims).length === 1 ? claims([given])[0]! : given);
  const unit = reader('story unit', units.map((u) => ({ ref: u.key, title: u.title })));
  const cast = reader('cast id', plan.cast.map((m) => ({ ref: m.id.trim(), title: m.name })));
  const opened = plan.sequences.flatMap((s) => s.continuity.opens.map((o) => o.id.trim()));
  const question = reader('question', ['Q0', ...opened].map((ref) => ({ ref })));
  return {
    plan: {
      ...plan,
      cast: plan.cast.map((m) => ({ ...m, claimKeys: claims(m.claimKeys) })),
      sequences: plan.sequences.map((s) => ({
        ...s,
        candidateKeys: s.candidateKeys.map(unit),
        beats: s.beats.map((b) => ({
          ...b,
          claimKeys: claims(b.claimKeys),
          castIds: b.castIds.map(cast),
          speech: b.speech.map((x) => ({ ...x, speakerId: cast(x.speakerId), claimKey: x.claimKey && claim(x.claimKey) })),
        })),
        visual: { ...s.visual, mustShow: s.visual.mustShow.map((m) => ({ ...m, claimKeys: claims(m.claimKeys) })) },
        continuity: { ...s.continuity, resolves: s.continuity.resolves.map(question) },
        claimKeys: claims(s.claimKeys),
        contextClaims: s.contextClaims.flatMap((c) => claims([c.claimKey]).map((claimKey) => ({ ...c, claimKey }))),
        presentation: s.presentation.flatMap((p) => claims([p.claimKey]).map((claimKey) => ({ ...p, claimKey }))),
      })),
      unusedCandidates: plan.unusedCandidates.map((u) => ({ ...u, candidateKey: unit(u.candidateKey) })),
    },
    notes: [...notes],
  };
}

/** Words that ask for a plain telling: beside a hedge the writer would read both, and could follow either. */
const PLAIN_TELLING =
  /\bstate (?:it|this|that|plainly|as)\b|\bplainly\b|\bas (?:an? )?(?:plain |established )?(?:fact|truth|true)\b/i;

/**
 * How a claim that is not ESTABLISHED must be told: the kind its verdict requires, in the planner's own words where
 * they do the job. Without words, or with a hedge that names no doubt, the standard instruction stands first; words
 * written for a less careful telling are dropped, with their label or by what they ask ("State it plainly"). `mended`
 * says what was done.
 */
export function presentationFor(
  claimKey: string,
  required: Presentation,
  given: ClaimPresentation | undefined,
): { presentation: ClaimPresentation; mended: string | null } {
  const standard = DEFAULT_PRESENTATION_INSTRUCTION[required];
  const told = (instruction: string, mended: string | null) => ({ presentation: { claimKey, presentation: required, instruction }, mended });
  if (!given?.instruction) return told(standard, `has no instruction: the standard one for ${required} is used`);
  const said = given.instruction;
  const before = said.startsWith(standard) ? said : PLAIN_TELLING.test(said) ? standard : `${standard} ${said}`;
  if (given.presentation !== required) {
    const careful = PRESENTATIONS.indexOf(given.presentation) > PRESENTATIONS.indexOf(required);
    return told(careful ? before : standard, `was labelled ${given.presentation}: its verdict requires ${required}`);
  }
  if (required === 'HEDGE' && !HEDGE_PATTERN.test(said)) {
    const how = before === standard ? 'takes its place' : 'is put first';
    return told(before, `did not word its hedge: the standard one ${how}`);
  }
  return told(said, null);
}
