import {
  SubjectKey,
  TREATMENT_METHODS,
  beatKey as makeBeatKey,
  eraPoints,
  shotKey as makeShotKey,
  type ShotSubjectDetail,
  type StoryboardQaFinding,
  type StorySequenceV2,
  type VisualApproach,
} from '@docengine/core';
import type { DraftBlock } from '@docengine/script';
import { normalize as flatten } from '@docengine/story/shared';
import { CARRIED_SHARE, avoidWords, shownBetween, visibleText } from './anachronism.ts';
import { checkOptions, optionAllowed } from './approaches.ts';
import { isFictional, resolveDetail, resolveSubject, shotSubjectKeys } from './continuity.ts';
import { droppedNote, emptyContent, nextKey, type DraftBeat, type DraftShot, type DraftSubject, type ShotContent, type StoryboardDraft, type StoryboardFacts } from './draft.ts';
import { beatBases, blockFacts, claimAllowed, inheritedMustShow, narrativeClass } from './inherit.ts';
import { planStoryboard } from './plan.ts';
import { drawnInstead, excludedTreatment } from './route.ts';
import { JOINING_WORDS, writtenDevice } from './rules.ts';
import type { BeatsOutput, RepairOutput, ShotOutput, ShotsOutput, SubjectOutput } from './schemas.ts';
import { nearestPoint, type CutPoint, type Spine } from './spine.ts';
import { movesElsewhere, takesAway } from './taken-away.ts';
import { minDurationMs } from './timing.ts';

/**
 * What code does with a model's output before anything is judged (§2.11
 * S3, S5 and S6): every reference resolved — cut points, beats, blocks,
 * architecture beats, claims, cast and subject keys — and anything that
 * does not resolve dropped and noted; beats and shots repaired until the
 * narration is partitioned; a beat that cannot be made valid covered by one
 * placeholder shot with no content (SHOT_UNPLANNED). A model mistake can
 * produce a blocking finding, never a silently wrong timeline.
 */

/** A beat that needed more partition fixes than this goes to the repair call. */
export const REPAIR_FIX_LIMIT = 2;

const flat = (s: string) => flatten(s).replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();

// ── One person, one place: one subject (KI-926) ──────────────────────────────
// A section of a long film proposes its subjects knowing only the keys given before it. The same person or place under
// a second key is drawn as someone or somewhere else; a key used again for another subject shows the wrong one.

type SubjectIdentity = Pick<SubjectOutput, 'kind' | 'castId' | 'name' | 'location' | 'description' | 'era'> & Partial<Pick<SubjectOutput, 'clothing' | 'approximateAge'>>;

/** A subject's name as two sections may write it: case, articles and punctuation aside ("The Tavern." is "tavern"). */
const subjectName = (s: Pick<SubjectOutput, 'name'>) => flat(s.name).replace(/\b(?:the|an?)\b/g, ' ').replace(/\s+/g, ' ').trim();

/** Both say where they are, and neither place is within the other ("Haarlem" is within "Haarlem, Holland"). */
function placedApart(a: SubjectIdentity, b: SubjectIdentity): boolean {
  const [x, y] = [flat(a.location ?? ''), flat(b.location ?? '')];
  return x !== '' && y !== '' && !x.includes(y) && !y.includes(x);
}

/** The share of the words of a description that another one does not have: over half, it describes something else. */
function describedApart(held: string, later: string): boolean {
  const have = new Set(flat(held).split(' '));
  const words = flat(later).split(' ').filter((w) => w.length > 3);
  return words.length > 0 && words.filter((w) => !have.has(w)).length > words.length / 2;
}

/**
 * Two looks: each description says, in more than half of its words, what the other does not. An empty description, or
 * one the other holds (the same subject told shorter, or again in slightly other words), tells nothing apart.
 */
const looksApart = (a: SubjectIdentity, b: SubjectIdentity) => describedApart(a.description, b.description) && describedApart(b.description, a.description);

/** More years than this between two eras: another time, and another picture under the same name. */
const ERA_APART_YEARS = 50;
/** The year "present day" stands for, and the last an era is read to name: the pure core reads no clock. */
const PRESENT_YEAR = 2030;

/** The years an era names, first to last ("1637, Amsterdam", "the 1630s", "17th century", "44 BC", "present day"); null: it does not say when. */
function eraSpan(era: string | null): { from: number; to: number } | null {
  const points = eraPoints(era ?? '', PRESENT_YEAR);
  return points.length ? { from: Math.min(...points.map((p) => p.from)), to: Math.max(...points.map((p) => p.to)) } : null;
}

/** Both say when, and the times are more than half a century apart ("1637, Amsterdam" and "2008, Amsterdam"). */
function erasApart(a: SubjectIdentity, b: SubjectIdentity): boolean {
  const [x, y] = [eraSpan(a.era), eraSpan(b.era)];
  return x !== null && y !== null && Math.max(x.from - y.to, y.from - x.to) > ERA_APART_YEARS;
}

/**
 * The clothes of someone in custody. A bare "jumpsuit" is also a mechanic's or a robber's: it counts beside a word of
 * custody.
 */
const CUSTODY_CLOTHES =
  /\binmate\b(?!['’]s)|\b(?:prison|jail|convict)(?:er)?(?:['’]?s)?(?:[- ]issued?)?\s+(?:(?!guard|officer|warden|staff|service)[\w-]+\s+)?(?:uniform|clothes|clothing|garb|overalls|jumpsuit)\b/i;
const JUMPSUIT = /\bjumpsuit\b/i;
const CUSTODY_WORD = /\b(?:orange|prison(?:er)?|jail|cell(?! ?phone)|custody|convict(?:ed)?|sentenced?)\b/i;
const inCustodyClothes = (s: SubjectIdentity) => {
  const said = `${s.description} ${s.clothing ?? ''}`;
  return CUSTODY_CLOTHES.test(said) || (JUMPSUIT.test(said) && CUSTODY_WORD.test(said));
};
const CLOTHES = new RegExp(
  String.raw`\b(?:clothes|clothing|dressed|outfit|garb|uniforms?|suits?|coats?|overcoats?|jackets?|shirts?|vests?|waistcoats?|` +
    String.raw`sweaters?|jumpers?|hoodies?|trousers|jeans|overalls|jumpsuits?|tracksuits?|dress|gowns?|robes?|cloaks?|` +
    String.raw`aprons?|doublets?)\b`,
  'i',
);
/**
 * Whether it says what someone wears. A description with no word of it is the same person told shorter, and tells no
 * two looks apart.
 */
const saysClothes = (s: SubjectIdentity) => !!s.clothing?.trim() || CLOTHES.test(s.description);

const YOUNG = /\b(?:boy|girl|child|teenager|teenaged?|toddler|infant|young|youth|youthful)\b(?!['’]s)/i;
const OLD = /\b(?:elderly|pensioner|old (?:man|woman|lady|age)|in (?:his|her|their) (?:late |early )?(?:sixties|seventies|eighties|nineties|[6-9]0s))\b/i;
/** The stage of life a person's description or age names, young (to 25) or old (from 60); null: neither, or both. */
function lifeStage(s: SubjectIdentity): 'YOUNG' | 'OLD' | null {
  const said = `${s.description} ${s.approximateAge ?? ''}`;
  // An age has one or two figures; four are a year.
  const years = Number(/\b\d{1,2}(?!\d)/.exec(s.approximateAge ?? '')?.[0] ?? NaN);
  const [young, old] = [YOUNG.test(said) || years <= 25, OLD.test(said) || years >= 60];
  return young === old ? null : young ? 'YOUNG' : 'OLD';
}

/**
 * KI-977: one person in two looks a single drawing cannot give, each pose being painted in one set of clothes at one
 * age: in prison clothes and in other clothes, or young and old. Only these two, and only where both say it: a change
 * of coat is still one person, and a prisoner told again without his clothes, or a smaller gap between two eras, would
 * give one person two faces (KI-926).
 */
function livesApart(a: SubjectIdentity, b: SubjectIdentity): boolean {
  if (a.kind !== 'CHARACTER' || b.kind !== 'CHARACTER') return false;
  const [x, y] = [lifeStage(a), lifeStage(b)];
  const held = inCustodyClothes(a);
  return (held !== inCustodyClothes(b) && saysClothes(held ? b : a)) || (x !== null && y !== null && x !== y);
}

/**
 * Why two subjects are one, or null: the same cast member, or (neither a cast member) the same kind under the same
 * name. Two of a name that say they are in different places stay two: "the tavern" of one town is not the other's.
 * So do two that are described apart or dated apart, cast members too: two unnamed figures of one generic name, one
 * place in 1637 and in 2008, one cast member as a boy and as an old man are two pictures, and merging them loses the
 * second. The same subject proposed twice (in much the same words, or with no description) is still one.
 * `staged` (a channel with staging rules, whose people are drawn once each): one in prison clothes beside one in other
 * clothes, or at the other end of life, stays a second subject too (livesApart).
 */
export function sameSubject(a: SubjectIdentity, b: SubjectIdentity, staged = false): string | null {
  if (looksApart(a, b) || erasApart(a, b) || (staged && livesApart(a, b))) return null;
  if (a.castId || b.castId) return a.castId === b.castId ? `the cast member ${a.castId}` : null;
  const name = subjectName(a);
  return a.kind === b.kind && name !== '' && name === subjectName(b) && !placedApart(a, b) ? `the ${a.kind.toLowerCase()} of that name` : null;
}

/**
 * A section's subjects added to those the sections before it proposed. A key an earlier section holds keeps its
 * subject, and the record says when that loses something: the section used the key for another subject (its beats
 * naming the key show the first), or described the same subject anew (that description is not kept).
 */
export function addSectionSubjects(held: SubjectOutput[], proposed: readonly SubjectOutput[], section: number, notes: string[]): void {
  for (const s of proposed) {
    const first = held.find((x) => x.key === s.key);
    // Under one key a longer name is the same subject ("The tavern", "The tavern in Haarlem"), and so is a cast member.
    const [x, y] = [` ${subjectName(first ?? s)} `, ` ${subjectName(s)} `];
    const named = first?.castId ? true : x.includes(y) || y.includes(x);
    if (!first) held.push(s);
    else if (first.kind !== s.kind || (first.castId ?? null) !== (s.castId ?? null) || !named) {
      notes.push(droppedNote(s.key, `the subject "${s.name}" of section ${section}`, `the key is already the ${first.kind.toLowerCase()} "${first.name}", which the beats naming it show`));
    } else if (describedApart(first.description, s.description)) {
      notes.push(droppedNote(s.key, `the description section ${section} gives of "${s.name}"`, 'it differs from the one an earlier section gave, which stands'));
    }
  }
}

/** The script blocks of a narration range (or a silence's neighbours). */
function blocksOf(spine: Spine, from: number, to: number): DraftBlock[] {
  return [...new Set(spine.words.slice(from, to).map((w) => w.blockKey))].map((k) => spine.block(k)!.block);
}
const sequenceOf = (facts: StoryboardFacts, b: DraftBlock): StorySequenceV2 | null => facts.scope.sequences.get(facts.spine.block(b.key)!.sequence) ?? null;

/**
 * KI-977: the subject a reference that is no key must mean: the one subject of that cast id, or the one of exactly
 * that name (articles and case aside). The planner is told of people by cast id and by name as well as by key, and a
 * person named either way used to be dropped from the shot. Null when none is, or when more than one could be.
 */
function subjectMeant(ref: string, subjects: Iterable<DraftSubject>): DraftSubject | null {
  const all = [...subjects];
  const only = (xs: DraftSubject[]) => (xs.length === 1 ? xs[0]! : null);
  const cast = all.filter((s) => s.spec.castId === ref);
  if (cast.length) return only(cast);
  const name = subjectName({ name: ref });
  return name ? only(all.filter((s) => subjectName(s.spec) === name)) : null;
}

/**
 * The key a model's reference names, resolved (noted) on a channel with staging rules; anything else as it was given.
 */
function subjectKeyOf(
  given: string,
  ref: string,
  subjects: ReadonlyMap<string, DraftSubject>,
  facts: StoryboardFacts,
  notes: string[],
): string {
  if (!facts.people || subjects.has(given)) return given;
  const meant = subjectMeant(given, subjects.values());
  if (!meant) return given;
  notes.push(`${ref}: the subject "${given}" is ${meant.key} (${meant.spec.name})`);
  return meant.key;
}

/**
 * The listed cut point an unknown one is read as, inside these positions (KI-977, a channel with staging rules), noted;
 * undefined: none near enough.
 */
function snapped(
  facts: StoryboardFacts,
  id: string,
  within: { from: number; to: number },
  ref: string,
  notes: string[],
): CutPoint | undefined {
  const p = facts.people ? nearestPoint(facts.spine, id, within) : null;
  if (p) notes.push(`${ref}: the cut point ${id} is not in the narration; ${p.id}, the nearest one listed, is used`);
  return p ?? undefined;
}

// ── S3: beats ────────────────────────────────────────────────────────────────

/**
 * The beats call resolved: subjects checked against the cast, and one person
 * or place proposed twice made one subject; beats on
 * known cut points, sorted and repaired to partition the narration (a gap
 * goes to the beat before it, an overlap is trimmed), keyed VB01… in clock
 * order; their architecture beats, claims and subjects resolved, a
 * fictional subject taken out of a beat over documented narration, and
 * options outside the class matrix replaced by the seed treatment.
 */
export function resolveBeats(out: BeatsOutput, facts: StoryboardFacts, notes: string[]): { beats: DraftBeat[]; subjects: DraftSubject[] } {
  const spine = facts.spine;
  const scope = facts.scope;
  const subjects: DraftSubject[] = [];
  /** The key of a subject merged into an earlier one → that one's key. */
  const merged = new Map<string, string>();
  for (const s of out.subjects) {
    if (!SubjectKey.safeParse(s.key).success) {
      notes.push(droppedNote(s.key, `the subject "${s.name}"`, 'its key is not a subject key such as "CS01"'));
      continue;
    }
    if (subjects.some((x) => x.key === s.key) || merged.has(s.key)) {
      notes.push(droppedNote(s.key, `the second subject "${s.name}"`, 'the key is used twice'));
      continue;
    }
    const resolved = resolveSubject({ ...s, castId: s.castId }, scope, notes);
    if (!resolved) continue;
    // KI-926: the same cast member, or the same place or thing by name, under a second key is the first subject,
    // unless the two are described or dated apart.
    const first = subjects.map((x) => ({ key: x.key, why: sameSubject(x.spec, resolved.spec, facts.people) })).find((x) => x.why !== null);
    if (first) {
      merged.set(resolved.key, first.key);
      notes.push(droppedNote(first.key, `the second subject "${resolved.spec.name}" (${resolved.key})`, `it is ${first.why}; the beats naming ${resolved.key} show ${first.key}`));
      continue;
    }
    subjects.push(resolved);
  }
  const known = new Map(subjects.map((s) => [s.key, s]));

  const ranged: { from: CutPoint; to: CutPoint; out: BeatsOutput['beats'][number] }[] = [];
  out.beats.forEach((b, i) => {
    const ref = `beat ${i + 1}`;
    let from = spine.point(b.from);
    let to = spine.point(b.to);
    from ??= snapped(facts, b.from, { from: 0, to: (to?.position ?? spine.words.length) - 1 }, ref, notes);
    to ??= snapped(facts, b.to, { from: (from?.position ?? 0) + 1, to: spine.words.length }, ref, notes);
    if (!from || !to) notes.push(droppedNote(ref, `the beat "${b.title}"`, `the cut point ${!from ? b.from : b.to} is not in the narration`));
    else if (from.position >= to.position) notes.push(droppedNote(ref, `the beat "${b.title}"`, `it ends (${b.to}) before it starts (${b.from})`));
    else ranged.push({ from, to, out: b });
  });
  ranged.sort((a, b) => a.from.position - b.from.position);

  // Partition: from the start of the scope to its end, each beat starting where the one before ends.
  const points = spine.points;
  const first = points[0]!;
  const last = points.at(-1)!;
  const kept: typeof ranged = [];
  for (const r of ranged) {
    const prev = kept.at(-1);
    if (!prev) {
      if (r.from.position !== first.position) notes.push(`${r.out.title}: starts at the beginning of the narration (was ${r.from.id})`);
      kept.push({ ...r, from: first });
      continue;
    }
    if (r.from.position > prev.to.position) {
      notes.push(`${prev.out.title}: extended to ${r.from.id} over words no beat covered`);
      prev.to = r.from;
    } else if (r.from.position < prev.to.position) {
      if (r.to.position <= prev.to.position) {
        notes.push(`${r.out.title}: removed — it lies inside the beat before it`);
        continue;
      }
      notes.push(`${r.out.title}: trimmed to start at ${prev.to.id} where the beat before it ends`);
      r.from = prev.to;
    }
    kept.push(r);
  }
  const end = kept.at(-1);
  if (end && end.to.position !== last.position) {
    notes.push(`${end.out.title}: extended to the end of the narration`);
    end.to = last;
  }

  const beats = kept.map((r, i): DraftBeat => {
    const key = makeBeatKey(i + 1);
    const blocks = blocksOf(spine, r.from.position, r.to.position);
    const sequences = [...new Set(blocks.map((b) => sequenceOf(facts, b)))];
    const archBeatIds = r.out.archBeatIds.filter((id) => {
      if (scope.beats.has(id)) return true;
      notes.push(droppedNote(key, `the architecture beat ${id}`, 'it is not in the architecture'));
      return false;
    });
    const claimKeys = [...new Set(r.out.claimKeys)].filter((k) => {
      if (claimAllowed(scope, 'DEPICTS', k, blocks, sequences)) return true;
      notes.push(droppedNote(key, `claim ${k}`, scope.claimSet.has(k) ? 'it is not a claim of the narration the beat covers' : 'it is not in the approved evidence'));
      return false;
    });
    const documented = beatBases(scope, blocks).includes('DOCUMENTED');
    const subjectKeys = [...new Set(r.out.subjectKeys.map((k) => subjectKeyOf(merged.get(k) ?? k, key, known, facts, notes)))].filter((k) => {
      const s = known.get(k);
      if (!s) notes.push(droppedNote(key, `the subject ${k}`, 'no such continuity subject'));
      else if (documented && isFictional(s.spec)) notes.push(droppedNote(key, `the subject ${k} (${s.spec.name})`, 'a fictional character is never in a documented scene'));
      else return true;
      return false;
    });
    const cls = narrativeClass(blocks.map((b) => b.infoClass));
    const seed = blocks.map((b) => blockFacts(scope, b, sequenceOf(facts, b)).seed).find((t) => t !== null) ?? null;
    return {
      key,
      narration: { from: r.from.id, to: r.to.id },
      archBeatIds,
      claimKeys,
      content: {
        title: r.out.title,
        purpose: r.out.purpose,
        concept: r.out.concept,
        informationCommunicated: r.out.informationCommunicated,
        narrativePurpose: r.out.narrativePurpose,
        evidenceRelationship: r.out.evidenceRelationship,
        importance: r.out.importance,
        complexity: r.out.complexity,
        continuity: { subjectKeys, notes: r.out.continuityNotes },
        options: checkOptions(key, r.out.options, cls, seed, notes, facts.profile.effective),
      },
    };
  });
  return { beats, subjects };
}

// ── S4: shots ────────────────────────────────────────────────────────────────

interface Built {
  shot: Omit<DraftShot, 'key'>;
  from: number;
  to: number;
  silence: CutPoint | null;
}

/**
 * One shot of the model resolved against the narration, the beat, the
 * subjects and the evidence; null when it cannot be placed. On a look that
 * never uses archival material (archival NEVER) nothing archival is kept: an
 * archival-only treatment is drawn instead (drawnInstead), archival sourcing
 * asked for is left to the router, and a documented likeness (a sourced
 * picture) becomes a period-generic figure that does not identify anyone.
 */
function fromOutput(o: ShotOutput, ref: string, beat: DraftBeat, beatRange: { from: CutPoint; to: CutPoint }, facts: StoryboardFacts, subjects: ReadonlyMap<string, DraftSubject>, notes: string[]): Built | null {
  const spine = facts.spine;
  const scope = facts.scope;
  const never = facts.profile.effective.archival === 'NEVER';
  const drawn = excludedTreatment(o.treatment, facts.profile.effective);
  const treatment = drawn ? drawnInstead(o.treatment) : o.treatment;
  let from: CutPoint | undefined;
  let to: CutPoint | undefined;
  let silence: CutPoint | null = null;
  if (o.narration) {
    from = spine.point(o.narration.from);
    to = spine.point(o.narration.to);
    from ??= snapped(facts, o.narration.from, { from: beatRange.from.position, to: (to?.position ?? beatRange.to.position) - 1 }, ref, notes);
    to ??= snapped(facts, o.narration.to, { from: (from?.position ?? beatRange.from.position) + 1, to: beatRange.to.position }, ref, notes);
    if (!from || !to) {
      notes.push(droppedNote(ref, 'the shot', `the cut point ${!from ? o.narration.from : o.narration.to} is not in the narration`));
      return null;
    }
    if (from.position >= to.position) {
      notes.push(droppedNote(ref, 'the shot', `its narration ends (${o.narration.to}) before it starts (${o.narration.from})`));
      return null;
    }
    if (o.silenceAt) notes.push(droppedNote(ref, `the silence ${o.silenceAt}`, 'a shot with narration is not silence-only'));
  } else if (o.silenceAt) {
    const p = spine.point(o.silenceAt);
    if (!p) {
      notes.push(droppedNote(ref, 'the silence-only shot', `the cut point ${o.silenceAt} is not in the narration`));
      return null;
    }
    if (p.position < beatRange.from.position || p.position > beatRange.to.position) {
      notes.push(droppedNote(ref, 'the silence-only shot', `${p.id} is outside beat ${beat.key}`));
      return null;
    }
    const length = p.silence.endMs - p.silence.startMs;
    if (length < minDurationMs(treatment)) {
      notes.push(droppedNote(ref, 'the silence-only shot', `the silence at ${p.id} lasts ${length} ms, under the ${minDurationMs(treatment)} ms minimum`));
      return null;
    }
    silence = p;
  } else {
    notes.push(droppedNote(ref, 'the shot', 'it has neither narration nor a silence'));
    return null;
  }
  const lo = silence ? silence.position : from!.position;
  const hi = silence ? silence.position : to!.position;
  const blocks = silence ? [spine.words[lo - 1]?.blockKey, spine.words[lo]?.blockKey].filter((k): k is string => !!k).map((k) => spine.block(k)!.block) : blocksOf(spine, lo, hi);
  const sequences = [...new Set(blocks.map((b) => sequenceOf(facts, b)))];

  const point = (id: string | null, what: string) => {
    if (!id) return null;
    if (silence) {
      notes.push(droppedNote(ref, `the ${what} ${id}`, 'a silence-only shot has none'));
      return null;
    }
    const p = spine.point(id);
    if (!p) notes.push(droppedNote(ref, `the ${what} ${id}`, 'the cut point is not in the narration'));
    return p?.id ?? null;
  };
  const visualFrom = point(o.visualFrom, 'lead-in from');
  const visualTo = point(o.visualTo, 'tail-out to');

  let method = o.method;
  if (drawn) {
    notes.push(`${ref}: ${o.treatment} is archival material, which the visual profile never uses; drawn instead as ${treatment}`);
    if (method && !TREATMENT_METHODS[treatment].includes(method)) method = null;
  }
  if (method === 'ARCHIVAL_SOURCING' && never) {
    notes.push(`${ref}: archival sourcing is never used by the visual profile; the router chooses`);
    method = null;
  } else if (method && !TREATMENT_METHODS[treatment].includes(method)) {
    notes.push(`${ref}: ${method} cannot make ${treatment}; the router chooses`);
    method = null;
  }
  const knownClaim = (k: string, what: string) => {
    if (scope.claimSet.has(k)) return true;
    notes.push(droppedNote(ref, `claim ${k} of ${what}`, 'it is not in the approved evidence'));
    return false;
  };
  const grounded = <T extends { basis: 'CLAIM' | 'PERIOD_GENERIC' | 'INVENTED'; claimKeys: string[] }>(d: T, what: string): T => {
    const claimKeys = d.claimKeys.filter((k) => knownClaim(k, `"${what}"`));
    if (d.basis === 'CLAIM' && claimKeys.length === 0) {
      notes.push(`${ref}: "${what}" rests on no known claim; marked invented`);
      return { ...d, claimKeys, basis: 'INVENTED' };
    }
    return { ...d, claimKeys };
  };
  const place = o.environment.subjectKey ? subjectKeyOf(o.environment.subjectKey, ref, subjects, facts, notes) : null;
  const environmentKey = place && subjects.has(place) ? place : null;
  if (o.environment.subjectKey && !environmentKey) notes.push(droppedNote(ref, `the environment ${o.environment.subjectKey}`, 'no such continuity subject'));

  // Claims: known, and allowed for their role over these words.
  const claims: DraftShot['claims'] = [];
  for (const c of o.claims) {
    if (claims.some((x) => x.claimKey === c.claimKey && x.role === c.role)) continue;
    if (!scope.claimSet.has(c.claimKey)) notes.push(droppedNote(ref, `claim ${c.claimKey}`, 'it is not in the approved evidence'));
    else if (!claimAllowed(scope, c.role, c.claimKey, blocks, sequences)) notes.push(droppedNote(ref, `claim ${c.claimKey} (${c.role})`, 'it is not a claim of the narration the shot covers'));
    else claims.push({ claimKey: c.claimKey, role: c.role });
  }
  // The data requirement draws only on claims the shot rests on (a claim of the narration is linked as DATA).
  let dataSpec = o.dataSpec;
  if (dataSpec) {
    const items = dataSpec.items.filter((item) => {
      if (claims.some((c) => c.claimKey === item.claimKey)) return true;
      if (scope.claimSet.has(item.claimKey) && claimAllowed(scope, 'DATA', item.claimKey, blocks, sequences)) {
        claims.push({ claimKey: item.claimKey, role: 'DATA' });
        notes.push(`${ref}: the data cites ${item.claimKey}; linked as data`);
        return true;
      }
      notes.push(droppedNote(ref, `the data item "${item.label}"`, `${item.claimKey} is not a claim of the narration the shot covers`));
      return false;
    });
    dataSpec = items.length ? { ...dataSpec, items } : null;
    if (!items.length) notes.push(droppedNote(ref, 'the data requirement', 'none of its items rests on a claim of the narration'));
  }
  const subjectList: DraftShot['subjects'] = [];
  const keys = new Set(subjects.keys());
  for (const given of o.subjects) {
    const s = { ...given, subjectKey: subjectKeyOf(given.subjectKey, ref, subjects, facts, notes) };
    if (!subjects.has(s.subjectKey)) {
      notes.push(droppedNote(ref, `the subject ${s.subjectKey}`, 'no such continuity subject'));
      continue;
    }
    if (subjectList.some((x) => x.subjectKey === s.subjectKey)) continue;
    let speaks = s.speaks;
    if (speaks?.claimKey && !scope.claimSet.has(speaks.claimKey)) {
      notes.push(droppedNote(ref, `claim ${speaks.claimKey} of ${s.subjectKey}'s line`, 'it is not in the approved evidence'));
      speaks = { ...speaks, claimKey: null };
    }
    let likeness = s.likeness;
    if (likeness === 'DOCUMENTED_LIKENESS' && never) {
      notes.push(`${ref}: ${s.subjectKey} (${subjects.get(s.subjectKey)!.spec.name}) is drawn as a period-generic figure that does not identify them, never a documented likeness: the visual profile never uses archival material`);
      likeness = 'PERIOD_GENERIC';
    }
    const interactions = s.interactions.map((x) => ({ ...x, withSubjectKey: subjectKeyOf(x.withSubjectKey, ref, subjects, facts, notes) }));
    const detail: ShotSubjectDetail = { role: s.role, action: s.action, interactions, likeness, speaks };
    subjectList.push({ subjectKey: s.subjectKey, detail: resolveDetail(ref, detail, keys, notes) });
  }
  const inherited = blocks.flatMap((b) => inheritedMustShow(scope, b, sequenceOf(facts, b)));
  const spec: ShotContent = {
    purpose: o.purpose,
    description: o.description,
    composition: o.composition,
    shotType: o.shotType,
    camera: o.camera,
    movement: o.movement,
    environment: { subjectKey: environmentKey, description: o.environment.description },
    objects: o.objects.map((x) => grounded(x, x.name)),
    lighting: o.lighting,
    mood: o.mood,
    transitionIn: o.transitionIn,
    transitionOut: o.transitionOut,
    continuity: { subjectKeys: [], notes: o.continuityNotes },
    // An inherited must-show keeps the claims the script or the sequence gave it (its caution follows them).
    mustShow: o.mustShow.map((m) => {
      const match = inherited.find((x) => flat(x.detail) === flat(m.detail));
      const own = m.claimKeys.filter((k) => knownClaim(k, `"${m.detail}"`));
      const added = (match?.claimKeys ?? []).filter((k) => !own.includes(k));
      if (added.length) notes.push(`${ref}: the must-show "${m.detail}" rests on ${added.join(', ')}, as the ${match!.origin === 'SCRIPT' ? 'script' : 'sequence'} says`);
      return { detail: m.detail, claimKeys: [...own, ...added], origin: match?.origin ?? ('STORYBOARD' as const) };
    }),
    mustAvoid: o.mustAvoid.map((text) => ({ text, origin: 'STORYBOARD' as const })),
    specifics: o.specifics.map((x) => grounded(x, x.detail)),
    overlays: o.overlays.map((x) => ({ ...x, claimKeys: x.claimKeys.filter((k) => knownClaim(k, `the ${x.kind.toLowerCase()} overlay`)), auto: false })),
    uncertaintyDevice: o.uncertaintyDevice,
    dataSpec,
    styleOverrides: {
      ...(o.style.realism ? { realism: o.style.realism } : {}),
      ...(o.style.filmGrain ? { filmGrain: o.style.filmGrain } : {}),
      ...(o.style.motionIntensity ? { motionIntensity: o.style.motionIntensity } : {}),
      ...(o.style.lighting ? { lighting: o.style.lighting } : {}),
    },
    notes: o.notes,
  };
  return {
    shot: {
      beatKey: beat.key,
      narration: silence ? null : { from: from!.id, to: to!.id },
      silenceAt: silence?.id ?? null,
      visualFrom,
      visualTo,
      cutIn: o.cutIn,
      cutOut: o.cutOut,
      cutOffsetMs: 0,
      treatment,
      method,
      proposedClass: o.infoClass,
      spec,
      subjects: subjectList,
      claims,
      recommendation: null,
      unplanned: false,
    },
    from: lo,
    to: hi,
    silence,
  };
}

/**
 * A beat's shots repaired to partition its words (§2.11 S5): sorted, a gap
 * extends the shot before it, an overlap trims the later shot, a shot left
 * empty is removed, and the first and last meet the beat's edges. A
 * silence-only shot stays only between two of its shots or at an edge.
 * Each fix is one note. `lost`: the narrated shots removed whole.
 */
export function repairPartition(beat: DraftBeat, built: Built[], spine: Spine, notes: string[]): { kept: Built[]; fixes: number; lost: Built[] } {
  const from = spine.point(beat.narration.from)!;
  const to = spine.point(beat.narration.to)!;
  let fixes = 0;
  const fix = (n: string) => {
    fixes++;
    notes.push(n);
  };
  const narrated = built.filter((b) => !b.silence).sort((a, b) => a.from - b.from);
  const kept: Built[] = [];
  const lost: Built[] = [];
  for (const b of narrated) {
    const lo = Math.max(b.from, from.position);
    const hi = Math.min(b.to, to.position);
    if (lo !== b.from || hi !== b.to) {
      if (hi <= lo) {
        fix(`${beat.key}: a shot over ${b.shot.narration!.from}–${b.shot.narration!.to} lies outside the beat; removed`);
        lost.push(b);
        continue;
      }
      fix(`${beat.key}: a shot over ${b.shot.narration!.from}–${b.shot.narration!.to} was trimmed to the beat`);
      b.from = lo;
      b.to = hi;
    }
    const prev = kept.at(-1);
    if (prev && b.from > prev.to) {
      fix(`${beat.key}: a shot extended over words no shot covered (${spine.at(prev.to)?.id ?? prev.to}–${spine.at(b.from)?.id ?? b.from})`);
      prev.to = b.from;
    } else if (prev && b.from < prev.to) {
      if (b.to <= prev.to) {
        fix(`${beat.key}: a shot inside the shot before it was removed`);
        lost.push(b);
        continue;
      }
      fix(`${beat.key}: a shot trimmed to start where the shot before it ends`);
      b.from = prev.to;
    }
    kept.push(b);
  }
  if (kept.length) {
    if (kept[0]!.from !== from.position) {
      fix(`${beat.key}: its first shot extended back to the start of the beat`);
      kept[0]!.from = from.position;
    }
    if (kept.at(-1)!.to !== to.position) {
      fix(`${beat.key}: its last shot extended to the end of the beat`);
      kept.at(-1)!.to = to.position;
    }
  }
  // Positions back to cut point ids (every repaired edge is a point another shot or the beat already used).
  for (const b of kept) b.shot.narration = { from: spine.at(b.from)!.id, to: spine.at(b.to)!.id };
  const edges = new Set([from.position, to.position, ...kept.flatMap((b) => [b.from, b.to])]);
  const silences = built
    .filter((b) => b.silence)
    .filter((b, i, all) => {
      const p = b.silence!.position;
      const between = edges.has(p) && (p === from.position || p === to.position || kept.some((k) => k.to === p));
      const once = all.findIndex((x) => x.silence!.position === p) === i;
      if (!between || !once) fix(`${beat.key}: the silence-only shot at ${b.silence!.id} was removed (${!once ? 'another is there' : 'it is not between two of the beat\'s shots'})`);
      return between && once;
    });
  return { kept: [...kept, ...silences].sort((a, b) => a.from - b.from || (a.silence ? 0 : 1) - (b.silence ? 0 : 1)), fixes, lost };
}

export interface ResolvedShots {
  /** The shots, keyed in clock order after every key the draft already uses. */
  shots: DraftShot[];
  /**
   * Beats for the repair call: those whose plan could not be made valid (`untiled`), and on a channel with staging
   * rules those that lost a whole planned shot (`lost`, KI-977), however few fixes that took.
   */
  needRepair: string[];
  /** Beats whose plan could not be made valid: more than REPAIR_FIX_LIMIT fixes, or no shot left. */
  untiled: string[];
  /** The planned shots code could not keep, by beat; none on a channel without staging rules. */
  lost: LostShot[];
}

/** A shot the model planned over some words and code had to drop: the shot beside it was stretched over them. */
export interface LostShot {
  beatKey: string;
  /** The cut points it named, as given. */
  from: string;
  to: string;
  description: string;
}

/**
 * A shots call resolved for some beats: each shot placed and checked, each
 * beat's shots repaired to partition it; a beat named in no shot, or beyond
 * the repair limit, is listed for the repair call, and so is one that lost a
 * planned shot (LostShot).
 */
export function resolveShots(shots: readonly ShotOutput[], beats: readonly DraftBeat[], draft: Pick<StoryboardDraft, 'shots' | 'subjects'>, facts: StoryboardFacts, notes: string[], usedKeys: Iterable<string> = []): ResolvedShots {
  const spine = facts.spine;
  const subjects = new Map(draft.subjects.map((s) => [s.key, s]));
  const byBeat = new Map<string, Built[]>(beats.map((b) => [b.key, []]));
  const lost: LostShot[] = [];
  const loseShot = (beatKey: string, r: { from: string; to: string }, description: string) => {
    if (facts.people) lost.push({ beatKey, from: r.from, to: r.to, description });
  };
  shots.forEach((o, i) => {
    const ref = `shot ${i + 1} (${o.beatKey})`;
    const beat = beats.find((b) => b.key === o.beatKey);
    if (!beat) {
      notes.push(droppedNote(ref, 'the shot', `${o.beatKey} is not a beat of this request`));
      return;
    }
    const range = { from: spine.point(beat.narration.from)!, to: spine.point(beat.narration.to)! };
    const built = fromOutput(o, ref, beat, range, facts, subjects, notes);
    if (built) byBeat.get(beat.key)!.push(built);
    else if (o.narration) loseShot(beat.key, o.narration, o.description);
  });
  const keys = new Set([...draft.shots.map((s) => s.key), ...usedKeys]);
  const out: DraftShot[] = [];
  const needRepair: string[] = [];
  const untiled: string[] = [];
  // A silence holds one shot: two beats meeting at a pause cannot both put one there.
  const silences = new Set(draft.shots.flatMap((s) => (s.silenceAt && spine.point(s.silenceAt) ? [spine.point(s.silenceAt)!.position] : [])));
  for (const beat of beats) {
    const { kept, fixes, lost: removed } = repairPartition(beat, byBeat.get(beat.key)!, spine, notes);
    for (const b of removed) loseShot(beat.key, b.shot.narration!, b.shot.spec.description);
    if (fixes > REPAIR_FIX_LIMIT || !kept.some((b) => !b.silence)) {
      untiled.push(beat.key);
      if (!kept.some((b) => !b.silence)) notes.push(`${beat.key}: no shot could be placed over its words`);
    }
    if (untiled.includes(beat.key) || lost.some((x) => x.beatKey === beat.key)) needRepair.push(beat.key);
    for (const b of kept) {
      if (b.silence) {
        if (silences.has(b.silence.position)) {
          notes.push(`${beat.key}: the silence-only shot at ${b.silence.id} was removed (another shot already holds that silence)`);
          continue;
        }
        silences.add(b.silence.position);
      }
      const key = nextKey(keys, makeShotKey);
      keys.add(key);
      out.push({ ...b.shot, key });
    }
  }
  return { shots: out, needRepair, untiled, lost };
}

/** A beat's concept or treatment revised by a beat re-plan (a treatment outside the class matrix, or archival material on a look that never uses it, is refused, and noted). */
export function applyBeatRevisions(beats: DraftBeat[], revisions: ShotsOutput['beats'], approach: VisualApproach, facts: StoryboardFacts, notes: string[]): DraftBeat[] {
  return beats.map((b) => {
    const r = revisions.find((x) => x.beatKey === b.key);
    if (!r) return b;
    let content = b.content;
    if (r.concept) content = { ...content, concept: r.concept };
    if (r.treatment) {
      const range = { from: facts.spine.point(b.narration.from)!, to: facts.spine.point(b.narration.to)! };
      const cls = narrativeClass(blocksOf(facts.spine, range.from.position, range.to.position).map((x) => x.infoClass));
      if (!optionAllowed(r.treatment, cls)) notes.push(droppedNote(b.key, `the treatment ${r.treatment}`, `it is not allowed over ${cls} narration`));
      else if (excludedTreatment(r.treatment, facts.profile.effective)) notes.push(droppedNote(b.key, `the treatment ${r.treatment}`, 'it is archival material, which the visual profile never uses'));
      else content = { ...content, options: { ...content.options, [approach]: { ...content.options[approach], treatment: r.treatment } } };
    }
    return { ...b, content };
  });
}

// ── S6: repair, and the placeholder ──────────────────────────────────────────

/** The blocking kinds a repair call may fix. */
export const REPAIRABLE: readonly StoryboardQaFinding['kind'][] = [
  'CLAIM_INVALID',
  'UNCERTAIN_AS_FACT',
  // A declared device the shots do not show (two accounts named, one shown): the beat's shots are re-planned to show it (KI-595).
  'DEVICE_UNREALIZED',
  'GENERATED_RECORD',
  'FICTION_IN_DOCUMENTED',
  'FICTION_REAL_INTERACTION',
  'FICTION_WITH_FACTS',
  'INVENTED_CHARACTER',
  'INVENTED_DETAIL_DOCUMENTED',
  'REAL_LIKENESS',
  'OVERLAY_UNSUPPORTED',
  'EVIDENCE_MISSING',
];

/**
 * KI-977: what a repair may fix on a channel with staging rules besides: a chart planned without its data (its prompt
 * asks for people showing it) and a shot too short to be seen. Both blocked the plan with no repair asked, and only a
 * paid re-plan by the owner cleared them. Every other channel's list is as it was.
 */
export const PEOPLE_REPAIRABLE: readonly StoryboardQaFinding['kind'][] = [...REPAIRABLE, 'ASSET_REQUIREMENT_MISSING', 'DURATION_IMPOSSIBLE'];

/**
 * The repairable blocking findings (`kinds`) by the beat they fall in (a finding on a shot counts for its beat), beats
 * in the order of their first finding.
 */
export function repairFindings(draft: Pick<StoryboardDraft, 'shots'>, qa: readonly StoryboardQaFinding[], kinds: readonly StoryboardQaFinding['kind'][] = REPAIRABLE): Map<string, StoryboardQaFinding[]> {
  const beatOf = new Map(draft.shots.map((s) => [s.key, s.beatKey]));
  const out = new Map<string, StoryboardQaFinding[]>();
  for (const f of qa) {
    if (f.severity !== 'BLOCKING' || !kinds.includes(f.kind) || !f.ref) continue;
    const beat = beatOf.get(f.ref) ?? (/^VB\d+$/.test(f.ref) ? f.ref : null);
    if (beat) out.set(beat, [...(out.get(beat) ?? []), f]);
  }
  return out;
}

/** The beats with repairable blocking findings (a finding on a shot counts for its beat). */
export const beatsToRepair = (draft: Pick<StoryboardDraft, 'shots'>, qa: readonly StoryboardQaFinding[]): string[] => [...repairFindings(draft, qa).keys()];

/**
 * Why each beat goes to the repair: "VB09 (CLAIM_INVALID), VB17 (EVIDENCE_MISSING ×2; not tiled by the model's shots)".
 * `lost`: beats sent only because a planned shot of theirs could not be placed (KI-977).
 */
export function repairReasons(beats: readonly string[], findings: ReadonlyMap<string, readonly StoryboardQaFinding[]>, partition: readonly string[], lost: readonly string[] = []): string {
  return beats
    .map((k) => {
      const kinds = new Map<string, number>();
      for (const f of findings.get(k) ?? []) kinds.set(f.kind, (kinds.get(f.kind) ?? 0) + 1);
      const why = [...(kinds.size ? [[...kinds].map(([kind, n]) => (n > 1 ? `${kind} ×${n}` : kind)).join(', ')] : []), ...(partition.includes(k) ? ["not tiled by the model's shots"] : []), ...(lost.includes(k) ? ['a planned shot of it could not be placed'] : [])];
      return `${k} (${why.join('; ')})`;
    })
    .join(', ');
}

/** What the repair changed, beat by beat: the beats that take its replacement shots, and those that take none (a beat no shot tiled had no first plan to keep). */
export function repairOutcome(beats: readonly string[], kept: readonly string[]): string {
  const refused = beats.filter((k) => !kept.includes(k));
  const parts = [...(kept.length ? [`replacement shots kept for ${kept.join(', ')}`] : []), ...(refused.length ? [`no replacement kept for ${refused.join(', ')}`] : [])];
  return `Repair of ${beats.join(', ')}: ${parts.join('; ')} (a replacement is kept only when it removes blocking findings and adds none)`;
}

/** Blocking findings as counts by what they say, shot keys masked (a replacement shot has a new key but may say the same). */
function blockingOf(qa: readonly StoryboardQaFinding[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const f of qa) {
    if (f.severity !== 'BLOCKING') continue;
    const k = `${f.kind}\u0000${f.detail.replace(/\bSH\d{3,5}\b/g, 'SH')}`;
    out.set(k, (out.get(k) ?? 0) + 1);
  }
  return out;
}

/** Findings in `b` beyond those in `a`. */
const beyond = (a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>) => [...b].reduce((n, [k, c]) => n + Math.max(0, c - (a.get(k) ?? 0)), 0);

// ── What a replacement keeps, and what it loses (KI-977) ─────────────────────
// A repair, and a re-plan of beats with instructions, write a beat's shots again whole to change one thing in them. On
// a channel with staging rules, code gives back what the new shots leave empty, and says what they no longer show. Not
// what someone may have asked to be empty: to stop avoiding a thing, or to have no torchlight, is to empty a field.

/**
 * The shot of the beat, as it was, whose place in the narration a new one takes: the most words in common, or the same
 * silence.
 */
function replacedBy(shot: DraftShot, before: readonly DraftShot[], spine: Spine): DraftShot | null {
  if (!shot.narration) return before.find((b) => !b.narration && b.silenceAt === shot.silenceAt) ?? null;
  const at = (id: string | undefined) => spine.point(id ?? '')?.position ?? 0;
  const range = (s: DraftShot) => [at(s.narration?.from), at(s.narration?.to)] as const;
  const [from, to] = range(shot);
  const common = (b: DraftShot) => Math.min(to, range(b)[1]) - Math.max(from, range(b)[0]);
  const beside = before.filter((b) => b.narration && !b.unplanned && common(b) > 0);
  return beside.sort((a, b) => common(b) - common(a))[0] ?? null;
}

/** What was asked of one beat's new shots, as code reads it (keepFromBefore). */
interface Asked {
  /** Whether it names this, whole ("CS03", "the quay"). */
  named: (what: string) => boolean;
  /** The words themselves. */
  text: string;
  /** Its content words. */
  words: ReadonlySet<string>;
  /** Someone's own words, not a list of findings: a field the new shots leave empty may be the answer to them. */
  ownWords: boolean;
}

/**
 * The new shots with what they left empty given back from the shots they replace: the place's key (while the new
 * words describe much the same place, and what was asked does not name it), the look, the light, what to avoid. Never
 * the objects, the must-shows, the details, the people or the data: emptying those can be how a finding was fixed
 * (lostContent says what went). A thing to avoid that was asked about is not given back either.
 * Asked in someone's own words, a field may be empty because they wanted it so ("no torchlight any more"), and the
 * planner was shown each field and told to keep the rest: then only what no shot can do without is given back (its
 * purpose, its description, and its place with its description unless the words take them away), and the rest is noted
 * as left empty.
 */
function carriedOver(
  shots: readonly DraftShot[],
  before: readonly DraftShot[],
  subjects: readonly DraftSubject[],
  spine: Spine,
  { named, text: told, words, ownWords }: Asked,
  notes: { given: string[]; left: string[] },
): DraftShot[] {
  const contentWords = (text: string) => avoidWords(text).filter((w) => !JOINING_WORDS.has(w));
  // In someone's own words, one word of it is enough ("not on a quay any more" is about The old quay), where they take
  // it away: "three hostages in the lobby, not two" only says where they are, and the shot lost its place for it.
  const gone = (what: string) => ownWords && takesAway(told, what);
  const askedFor = (item: string[]) => item.length > 0 && item.every((w) => words.has(w));
  return shots.map((shot) => {
    const old = replacedBy(shot, before, spine);
    if (!old) return shot;
    const [now, was] = [shot.spec, old.spec];
    const back: string[] = [];
    const left: string[] = [];
    const kept = (what: string, value: string, earlier: string) => {
      if (value.trim() || !earlier.trim()) return value;
      back.push(what);
      return earlier;
    };
    /** Whether a field the new shot left empty takes the old one's value. */
    const refilled = (what: string, emptied: boolean) => {
      if (emptied) (ownWords ? left : back).push(what);
      return emptied && !ownWords;
    };
    const text = (what: string, value: string, earlier: string) =>
      refilled(what, !value.trim() && !!earlier.trim()) ? earlier : value;
    const place = now.environment.subjectKey ? undefined : subjects.find((s) => s.key === was.environment.subjectKey);
    const alike = (p: DraftSubject) =>
      !now.environment.description.trim() ||
      !describedApart(`${was.environment.description} ${p.spec.name} ${p.spec.description}`, now.environment.description);
    const asked = ({ key, spec: { name } }: DraftSubject) =>
      ownWords ? gone(key) || gone(name) || movesElsewhere(told, name) : named(key) || named(name);
    const samePlace = place !== undefined && !asked(place) && alike(place);
    if (samePlace) back.push(`the place ${place.key}`);
    else if (place && ownWords) left.push(`the place ${place.key}`);
    // The words for the place go with its key: never those of one place under another's.
    const unmoved = samePlace || now.environment.subjectKey === was.environment.subjectKey;
    // Its own only: what a shot's words inherit to avoid is added again by the words it now covers.
    const avoided = was.mustAvoid.filter((m) => m.origin === 'STORYBOARD' && !askedFor(contentWords(m.text)));
    const avoids = refilled('what it must avoid', !now.mustAvoid.length && avoided.length > 0);
    const typed = refilled('the shot type', !now.shotType && !!was.shotType);
    const lens = refilled('the lens', !now.camera.lens && !!was.camera.lens);
    const moves = refilled('the movement', !now.movement.motion && !!was.movement.motion);
    const has = (style: ShotContent['styleOverrides']) => Object.keys(style).length > 0;
    const styled = refilled('the style', !has(now.styleOverrides) && has(was.styleOverrides));
    const [placed, wasPlaced] = [now.environment.description, was.environment.description];
    const described = gone(wasPlaced) ? text : kept;
    const spec: ShotContent = {
      ...now,
      purpose: kept('the purpose', now.purpose, was.purpose),
      description: kept('the description', now.description, was.description),
      composition: text('the composition', now.composition, was.composition),
      shotType: typed ? was.shotType : now.shotType,
      camera: {
        angle: text('the camera', now.camera.angle, was.camera.angle),
        lens: lens ? was.camera.lens : now.camera.lens,
      },
      movement: moves ? was.movement : now.movement,
      environment: {
        subjectKey: samePlace ? place.key : now.environment.subjectKey,
        description: unmoved ? described("the place's description", placed, wasPlaced) : placed,
      },
      lighting: text('the light', now.lighting, was.lighting),
      mood: text('the mood', now.mood, was.mood),
      mustAvoid: avoids ? [...now.mustAvoid, ...avoided] : now.mustAvoid,
      styleOverrides: styled ? was.styleOverrides : now.styleOverrides,
    };
    const them = (list: string[]) => (list.length === 1 ? 'it' : 'them');
    if (back.length) {
      const why = `(the new plan left ${them(back)} empty)`;
      notes.given.push(`${shot.key}: ${back.join(', ')} kept from ${old.key}, which it replaces ${why}`);
    }
    if (left.length) {
      const why = `(${old.key}, which it replaces, had ${them(left)})`;
      const are = left.length === 1 ? 'is' : 'are';
      notes.left.push(`${shot.key}: ${left.join(', ')} ${are} empty in the plan made to the instructions, and left so ${why}`);
    }
    return { ...shot, spec };
  });
}

/**
 * What the replaced shots showed and the new ones do not: must-shows and objects no longer in their words, and
 * people and places no longer listed. What a finding named (`named`) went because it was asked to, and writing went
 * because the stage draws none: neither is a loss.
 */
function lostContent(
  before: readonly DraftShot[],
  after: readonly DraftShot[],
  subjects: readonly DraftSubject[],
  named: (what: string) => boolean,
): string[] {
  const names = new Map(subjects.map((s) => [s.key, s.spec.name]));
  const now = after.map((s) => {
    const actions = s.subjects.map((x) => x.detail.action);
    return [visibleText(s.spec, actions), ...shotSubjectKeys(s).map((k) => names.get(k) ?? '')].join('\n');
  });
  const showed = before.flatMap((s) => [...s.spec.mustShow.map((m) => m.detail), ...s.spec.objects.map((x) => x.name)]);
  const things = [...new Set(showed)].filter((x) => {
    const words = avoidWords(x);
    if (!words.length || named(x) || writtenDevice(x)) return false;
    return shownBetween(now, words).shown.length < words.length * CARRIED_SHARE;
  });
  const listed = new Set(after.flatMap(shotSubjectKeys));
  const gone = [...new Set(before.flatMap(shotSubjectKeys))].filter((k) => !listed.has(k) && names.has(k));
  const subjectsLost = gone.filter((k) => !named(k) && !named(names.get(k)!));
  return [...things.map((x) => `"${x}"`), ...subjectsLost.map((k) => `${k} (${names.get(k)})`)];
}

/**
 * What an editor's instructions say about one beat: the lines about it or a shot of it, and those that name no beat or
 * shot at all. A listed line is about the keys it starts with ("- SH002, SH003: …", as "Fix these" writes one for
 * each finding); any other about every key in it. What another beat was told is not asked of this one (KI-977).
 */
export function instructionsFor(beatKey: string, before: readonly DraftShot[], instructions: string): string {
  const own = new Set([beatKey, ...before.filter((s) => s.beatKey === beatKey).map((s) => s.key)]);
  const about = (line: string) => {
    const listed = /^\s*[-•*]\s*((?:(?:VB|SH)\d+[,\s]*)+):/.exec(line)?.[1];
    const keys = (listed ?? line).match(/\b(?:VB|SH)\d+\b/g) ?? [];
    return !keys.length || keys.some((k) => own.has(k));
  };
  return instructions.split('\n').filter(about).join('\n');
}

/**
 * Whether a re-plan's instructions are someone's own words (typed under "Re-plan beats", or the Judge's), and not the
 * note "Fix these" writes, which lists blocking findings under "Findings:" (the web app's storyboard-fix.ts).
 */
export const inOwnWords = (instructions: string): boolean => !/^Findings:\s*$/m.test(instructions);

/**
 * KI-977: the new shots of some beats beside the ones they replace, on a channel with staging rules: what they left
 * empty given back, and what they no longer show noted for a person to weigh. `rest`: the draft they go into, without
 * them. `asked`: the findings, or the instructions, a beat's shots were written for; `ownWords`: the instructions are
 * someone's own, so an empty field may be what they asked for (carriedOver). What is given back is a help: a beat it
 * would leave with a blocking finding its new shots do not have themselves gets nothing back.
 */
export function keepFromBefore(
  shots: readonly DraftShot[],
  before: readonly DraftShot[],
  rest: StoryboardDraft,
  facts: StoryboardFacts,
  asked: (beatKey: string) => string,
  notes: string[],
  ownWords = false,
): DraftShot[] {
  if (!facts.people) return [...shots];
  const { subjects } = rest;
  const blocking = (own: readonly DraftShot[]) =>
    blockingOf(planStoryboard({ ...rest, shots: sortShots([...rest.shots, ...own], facts.spine) }, facts).qa);
  const kept = [...new Set(shots.map((s) => s.beatKey))].flatMap((beatKey) => {
    const text = asked(beatKey);
    const said = ` ${flat(text)} `;
    const named = (what: string) => said.includes(` ${flat(what)} `);
    const was = before.filter((s) => s.beatKey === beatKey);
    const own = shots.filter((s) => s.beatKey === beatKey);
    const told = { given: [] as string[], left: [] as string[] };
    // A beat its instructions say nothing of was not asked to leave anything empty.
    const what: Asked = { named, text, words: new Set(avoidWords(text)), ownWords: ownWords && text.trim() !== '' };
    const given = carriedOver(own, was, subjects, facts.spine, what, told);
    const helps = told.given.length > 0 && beyond(blocking(own), blocking(given)) === 0;
    if (helps) notes.push(...told.given);
    notes.push(...told.left);
    const now = helps ? given : own;
    const lost = lostContent(was, now, subjects, named);
    const why = 'its new shots no longer show what the ones they replace did: check that nothing is missing';
    if (lost.length) notes.push(droppedNote(beatKey, lost.join(', '), why));
    return now;
  });
  return sortShots(kept, facts.spine);
}

/**
 * The repair call's replacements, judged beat by beat as reviewPatch judges a
 * change: a beat's new shots are kept only when they remove blocking
 * findings and add none — or, for a beat sent by the partition limit
 * (`partition`, resolveShots' untiled) or only for a planned shot it lost
 * (`lost`, KI-977), when they cover it within the limit and add none, since
 * code's own fixes left it without a finding to remove. What a kept
 * replacement leaves empty or no longer shows is given back or noted
 * (keepFromBefore), never a reason to refuse it. Then the whole set is
 * checked once more, and if together they add any blocking finding none is
 * kept. Every decision is noted.
 */
export function applyRepair(
  draft: StoryboardDraft,
  out: RepairOutput,
  facts: StoryboardFacts,
  notes: string[],
  o: { partition?: readonly string[]; lost?: readonly string[]; usedKeys?: readonly string[] } = {},
): { draft: StoryboardDraft; kept: string[] } {
  const first = planStoryboard(draft, facts).qa;
  const baseline = blockingOf(first);
  let current = draft;
  const kept: string[] = [];
  for (const r of out.beats) {
    const beat = draft.beats.find((b) => b.key === r.beatKey);
    if (!beat) {
      notes.push(droppedNote(`repair of ${r.beatKey}`, 'the replacement', 'no such beat'));
      continue;
    }
    const local: string[] = [];
    const others = current.shots.filter((s) => s.beatKey !== beat.key);
    const resolved = resolveShots(r.shots, [beat], { shots: others, subjects: current.subjects }, facts, local, [...current.shots.map((s) => s.key), ...(o.usedKeys ?? [])]);
    if (resolved.untiled.length) {
      notes.push(`${beat.key}: the repair was not kept — its shots still do not cover the beat (${local.length} fixes needed)`);
      continue;
    }
    const was = current.shots.filter((s) => s.beatKey === beat.key);
    const about = first.filter((f) => f.severity === 'BLOCKING' && f.ref && (f.ref === beat.key || was.some((s) => s.key === f.ref)));
    const before = blockingOf(planStoryboard(current, facts).qa);
    const asked = about.map((f) => f.detail).join('\n');
    const told = [...local];
    const shots = keepFromBefore(resolved.shots, was, { ...current, shots: others }, facts, () => asked, told);
    const candidate: StoryboardDraft = { ...current, shots: sortShots([...others, ...shots], facts.spine) };
    const now = blockingOf(planStoryboard(candidate, facts).qa);
    const [added, removed] = [beyond(before, now), beyond(now, before)];
    const forLost = o.lost?.includes(beat.key) ?? false;
    const partition = forLost || (o.partition?.includes(beat.key) ?? false);
    if (added || (removed === 0 && !partition)) {
      notes.push(`${beat.key}: the repair was not kept — ${added ? `it adds ${added} blocking finding(s)` : 'it removes no blocking finding'}`);
      continue;
    }
    // KI-977: a beat asked again only for a planned shot it lost is no better off when its replacement lost one too.
    // One its first shots did not tile is: its replacement is kept, and its notes say what could not be placed.
    if (removed === 0 && forLost && resolved.lost.length) {
      notes.push(`${beat.key}: the repair was not kept — a planned shot of it could not be placed either`);
      continue;
    }
    notes.push(...told);
    notes.push(`${beat.key}: re-planned by the repair (${removed ? `${removed} blocking finding(s) removed` : 'its shots now cover it within the repair limit'})`);
    current = candidate;
    kept.push(beat.key);
  }
  if (kept.length) {
    if (beyond(baseline, blockingOf(planStoryboard(current, facts).qa)) > 0) {
      notes.push(`The repairs of ${kept.join(', ')} were not kept: together they add blocking findings`);
      return { draft, kept: [] };
    }
  }
  return { draft: current, kept };
}

/**
 * KI-977: a shot of these beats still too short to be seen once the repair is done, folded into the shot beside it in
 * its beat (the one before it, or the one after where that one cannot take it), which keeps its own picture and takes
 * the words, the claims and the people of the short one, as a person merging two shots does. Done only when it removes
 * a blocking finding and adds none, and noted. Only on a channel with staging rules.
 */
export function foldShort(
  draft: StoryboardDraft,
  beatKeys: readonly string[],
  facts: StoryboardFacts,
  notes: string[],
): StoryboardDraft {
  if (!facts.people) return draft;
  let current = draft;
  let planned = planStoryboard(current, facts);
  const at = (id: string) => facts.spine.point(id)?.position;
  for (const { key } of draft.shots.filter((x) => x.narration && !x.unplanned && beatKeys.includes(x.beatKey))) {
    const s = current.shots.find((x) => x.key === key);
    const timed = planned.shots.find((x) => x.key === key);
    if (!s || !timed || timed.startMs === null || timed.endMs === null) continue;
    const ms = timed.endMs - timed.startMs;
    if (ms >= minDurationMs(s.treatment)) continue;
    const beside = current.shots.filter((x) => x.beatKey === s.beatKey && x.key !== key && x.narration && !x.unplanned);
    const sides = [
      { into: beside.find((x) => at(x.narration!.to) === at(s.narration!.from)), before: true },
      { into: beside.find((x) => at(x.narration!.from) === at(s.narration!.to)), before: false },
    ].flatMap(({ into, before }) => (into ? [{ into, before }] : []));
    if (!sides.length) continue;
    const was = blockingOf(planned.qa);
    let folded = false;
    for (const { into, before } of sides) {
      const [first, last] = before ? [into, s] : [s, into];
      const claimed = (c: DraftShot['claims'][number]) =>
        into.claims.some((x) => x.claimKey === c.claimKey && x.role === c.role);
      const listed = (x: DraftShot['subjects'][number]) => into.subjects.some((y) => y.subjectKey === x.subjectKey);
      const wide: DraftShot = {
        ...into,
        narration: { from: first.narration!.from, to: last.narration!.to },
        ...(before ? { visualTo: s.visualTo, cutOut: s.cutOut } : { visualFrom: s.visualFrom, cutIn: s.cutIn }),
        claims: [...into.claims, ...s.claims.filter((c) => !claimed(c))],
        subjects: [...into.subjects, ...s.subjects.filter((x) => !listed(x))],
      };
      const shots = current.shots.filter((x) => x.key !== key).map((x) => (x.key === into.key ? wide : x));
      const candidate: StoryboardDraft = { ...current, shots };
      const next = planStoryboard(candidate, facts);
      const now = blockingOf(next.qa);
      if (beyond(was, now) > 0 || beyond(now, was) === 0) continue;
      const seen = s.spec.description.length > 120 ? `${s.spec.description.slice(0, 119)}…` : s.spec.description;
      const what = `the ${ms} ms shot beside it${seen ? ` ("${seen}")` : ''}`;
      const why = 'it was too short to be seen; its words, claims and people are kept here';
      notes.push(droppedNote(into.key, what, why));
      [current, planned] = [candidate, next];
      folded = true;
      break;
    }
    if (!folded) {
      const tried = `could not be folded into ${sides.map((x) => x.into.key).join(' or ')} without a new blocking finding`;
      notes.push(`${key}: it lasts ${ms} ms, too short to be seen, and ${tried}`);
    }
  }
  return current;
}

/** One placeholder shot covering a beat whose plan could not be made valid: no content, so it blocks (SHOT_UNPLANNED). */
export function unplannedShot(beat: DraftBeat, key: string): DraftShot {
  return {
    key,
    beatKey: beat.key,
    narration: { ...beat.narration },
    silenceAt: null,
    visualFrom: null,
    visualTo: null,
    cutIn: 'BEAT_CHANGE',
    cutOut: 'BEAT_CHANGE',
    cutOffsetMs: 0,
    treatment: null,
    method: null,
    proposedClass: null,
    spec: emptyContent(),
    subjects: [],
    claims: [],
    recommendation: null,
    unplanned: true,
  };
}

/** The draft with these beats covered by placeholders instead of their shots (keyed after every key in the draft and `usedKeys`). */
export function markUnplanned(draft: StoryboardDraft, beatKeys: readonly string[], facts: StoryboardFacts, notes: string[], usedKeys: readonly string[] = []): StoryboardDraft {
  if (!beatKeys.length) return draft;
  const set = new Set(beatKeys);
  const keys = new Set([...draft.shots.map((s) => s.key), ...usedKeys]);
  const placeholders = draft.beats.filter((b) => set.has(b.key)).map((b) => {
    const key = nextKey(keys, makeShotKey);
    keys.add(key);
    notes.push(`${b.key}: no valid plan; one placeholder shot (${key}) covers it until it is edited or re-planned`);
    return unplannedShot(b, key);
  });
  return { ...draft, shots: sortShots([...draft.shots.filter((s) => !set.has(s.beatKey)), ...placeholders], facts.spine) };
}

/** Shots in clock order (a silence-only shot before the narrated shot starting at its point). */
export function sortShots(shots: readonly DraftShot[], spine: Spine): DraftShot[] {
  const at = (s: DraftShot) => {
    const p = spine.point(s.narration?.from ?? s.silenceAt ?? '');
    return p ? p.position * 2 + (s.narration ? 1 : 0) : Number.MAX_SAFE_INTEGER;
  };
  return shots.map((s, i) => ({ s, i })).sort((a, b) => at(a.s) - at(b.s) || a.i - b.i).map((x) => x.s);
}
