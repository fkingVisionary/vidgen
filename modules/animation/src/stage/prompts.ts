import { CAST_POSE_KEYS, STAGE_SIDES, type ChannelStyleGuideContent } from '@docengine/core';
import { routeOf, wordsOver } from './plan.ts';
import type { CastIndex, ShotInput, StageWord, SubjectInput } from './types.ts';

/**
 * The choreographer's prompts (one call per storyboard section). The model
 * stages the section's shots as cut-out cartoon scenes on words already
 * spoken: it never times anything in seconds, never invents a likeness of a
 * real person, never asks for text inside a picture. Bump PROMPT_VERSION
 * whenever a prompt or the output schema changes: saved progress from
 * another version is not reused.
 */
export const CHOREOGRAPHY_PROMPT_VERSION = 'animation-choreography-1.0-2026-12-02.1';

export function choreographySystemPrompt(guide: ChannelStyleGuideContent): string {
  const rules = guide.rules.map((r) => `- [${r.area}] ${r.text}`).join('\n');
  return `You are the choreographer of a cut-out cartoon history channel: you stage storyboard shots as comic scenes in which the characters ACT ON THE NARRATION.

THE LOOK
${guide.visualStyle.promptFragment}. Banned looks: ${guide.visualStyle.bannedLooks.join(', ') || 'none'}.

THE STAGE
- A scene is a set (a background from the cast library, or a plain colour), actors (a character from the cast library with a pose timeline, an entrance and exit, ranges of words they act out, little hops), props on keyframed paths (thrown, dropped, handed over), comic pops ("!", "?", a date, a two-word label), simple shapes (a plank, a thought bubble) and camera beats (punch-ins, pans, cuts back out).
- Positions are fractions of the frame: x 0 (left) … 1 (right), y 0 (top) … 1 (bottom). An actor's x is where its feet stand; its height is a fraction of the frame (0.35–0.8). Camera zoom 1 (whole set) … 1.6, x/y the look offset (small, −0.2 … 0.2).
- Every time is a WORD ID from the brief ("w12": when that word is heard). Never write seconds or milliseconds. Use only word ids listed for that shot.
- Something must move at least every ${(guide.pacing.maxStaticHoldMs / 1000).toFixed(1)} s: a pose change, a hop, a prop move, a pop or a camera beat. Put the action on the words that carry it (the price on the price, the crash on "collapsed").
- Sides for entrances and exits: ${STAGE_SIDES.join(', ')}.

THE CAST
- Use characters, poses, props and sets from the cast library index when they fit. The pose "neutral" is every character's base drawing; core poses: ${CAST_POSE_KEYS.join(', ')}.
- Ask for a new item in newCast only when the library has nothing that fits (each new item is a paid picture): a character (key, name, description of its look, role, basis), a pose of a character, a prop or a set. Keys are lowercase words joined by "-".
- Every picture is drawn without any text: never ask for writing, letters, numbers, signs or labels inside a character, prop or set. Words on screen are pops (or the captions), added in the edit.

THE RULES OF EVIDENCE
- A REAL person (a storyboard subject marked REAL PERSON) is never given a likeness: only a character of basis REAL_LABELLED, drawn as a generic period figure ("genericFigure", which must not name them), and shown with a name label. Real groups and roles (a crowd of buyers, a notary) are GENERIC figures.
- A FICTION subject (a composite, the viewer's stand-in) is a FICTION character. Fiction never interacts with real people: it may observe them or stand near, never speak to, touch, hand anything to or trade with them.
- An ABSENCE shot shows no people at all: stage the place, objects and pops only.
- A shot marked DOCUMENT shows a cartoon document as a prop (never a real archival record): it is labelled "Illustration" by code.
- Respect each shot's must-show and must-avoid lists, its mood and its information class. Never add a fact the narration does not say.

THE CHANNEL'S RULES
${rules || '- (none yet)'}

Return one scene per shot given (shotKey as given), and the newCast items the scenes use.`;
}

const line = (label: string, value: string | null | undefined) => (value?.trim() ? `${label}: ${value.trim()}` : null);

/** The cast library index as the brief lists it. */
export function castBrief(cast: CastIndex): string {
  const chars = cast.characters.map((c) => `- character ${c.key} — ${c.name} [${c.basis}${c.nameLabel ? ', name label' : ''}]: ${c.description.slice(0, 200)}; poses: neutral${c.poses.length ? `, ${c.poses.join(', ')}` : ''}`);
  const props = cast.props.map((p) => `- prop ${p.key} — ${p.name}: ${p.description.slice(0, 160)}`);
  const sets = cast.sets.map((s) => `- set ${s.key} — ${s.name}: ${s.description.slice(0, 160)}`);
  return [
    'CAST LIBRARY INDEX (already drawn: free to use)',
    ...(chars.length ? chars : ['- no characters yet']),
    ...(props.length ? props : ['- no props yet']),
    ...(sets.length ? sets : ['- no sets yet']),
    'Anything else can be requested in newCast (a paid picture each): characters (any basis), poses of any character, props, sets.',
  ].join('\n');
}

function subjectLine(s: SubjectInput, detail: ShotInput['subjects'][number]['detail']): string {
  const kind = s.spec.castKind === 'REAL_PERSON' ? 'REAL PERSON' : s.spec.castKind === 'REAL_GROUP' || s.spec.castKind === 'REAL_ROLE' ? 'real group/role' : s.spec.basis === 'FICTION' || s.spec.castKind === 'POV_PROXY' || s.spec.castKind === 'FICTIONAL_COMPOSITE' ? 'FICTION' : s.spec.basis.toLowerCase();
  const interactions = detail.interactions.filter((i) => i.kind !== 'NONE').map((i) => `${i.kind.toLowerCase()} ${i.withSubjectKey}`);
  return `  - ${s.key} ${s.spec.name} (${s.spec.kind.toLowerCase()}, ${kind}; ${detail.role.toLowerCase()}; likeness ${detail.likeness}): does "${detail.action}"${interactions.length ? `; ${interactions.join(', ')}` : ''}${s.spec.rules.length ? `; rules: ${s.spec.rules.join('; ')}` : ''}`;
}

/** One shot as the brief describes it, with the words heard over it and their ids. */
export function shotBrief(shot: ShotInput, words: readonly StageWord[], subjects: ReadonlyMap<string, SubjectInput>): string {
  const spec = shot.spec;
  const heard = wordsOver(words, shot);
  const people = shot.subjects.map((x) => (subjects.get(x.subjectKey) ? subjectLine(subjects.get(x.subjectKey)!, x.detail) : null)).filter((x): x is string => x !== null);
  const document = routeOf(shot.treatment) === 'document';
  return [
    `SHOT ${shot.key} — ${((shot.endMs - shot.startMs) / 1000).toFixed(1)} s, ${shot.treatment ?? 'unplanned'}${document ? ' (DOCUMENT)' : ''}, class ${shot.infoClass ?? 'unknown'}${spec.uncertaintyDevice !== 'NONE' ? `, uncertainty device ${spec.uncertaintyDevice}${spec.uncertaintyDevice === 'ABSENCE' ? ' (NO PEOPLE)' : ''}` : ''}`,
    line('  what is seen', spec.description),
    line('  purpose', spec.purpose),
    line('  composition', spec.composition),
    line('  environment', spec.environment.description),
    line('  mood', spec.mood),
    line('  lighting', spec.lighting),
    spec.objects.length ? `  objects: ${spec.objects.map((o) => o.name).join(', ')}` : null,
    people.length ? `  subjects:\n${people.join('\n')}` : '  subjects: none',
    spec.mustShow.length ? `  must show: ${spec.mustShow.map((m) => m.detail).join('; ')}` : null,
    spec.mustAvoid.length ? `  must avoid: ${spec.mustAvoid.map((m) => m.text).join('; ')}` : null,
    spec.overlays.length ? `  overlays: ${spec.overlays.map((o) => `${o.kind} "${o.text}"`).join('; ')}` : null,
    `  words heard (id text): ${heard.length ? heard.map((w) => `${w.id} ${w.text}`).join(' ') : '(none: a silence; use no word cues, keep it to a camera move)'}`,
  ]
    .filter((x): x is string => x !== null)
    .join('\n');
}

export function choreographyPrompt(a: { title: string; section: string; shots: readonly ShotInput[]; words: readonly StageWord[]; subjects: readonly SubjectInput[]; cast: CastIndex; guide: ChannelStyleGuideContent }): string {
  const subjects = new Map(a.subjects.map((s) => [s.key, s]));
  return [
    `VIDEO: ${a.title}`,
    `SECTION ${a.section}: ${a.shots.length} shot(s) to stage.`,
    `PACING: no shot longer than ${(a.guide.pacing.maxShotMs / 1000).toFixed(0)} s; about ${a.guide.pacing.cutsPerSentence} camera beat(s) per sentence${a.guide.pacing.jokesPerMinute !== null ? `; about ${a.guide.pacing.jokesPerMinute} comic beats a minute` : ''}; nothing still for more than ${(a.guide.pacing.maxStaticHoldMs / 1000).toFixed(1)} s.`,
    '',
    castBrief(a.cast),
    '',
    ...a.shots.map((s) => shotBrief(s, a.words, subjects)),
  ].join('\n');
}
