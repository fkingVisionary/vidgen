import { CONTENT_LIMITS, FICTIONAL_CAST_LIMITS, HISTORY_ECONOMICS_PROFILE, NARRATIVE_MODES, STORY_LIMITS, type FictionDevicePolicy, type RuntimeTarget } from '@docengine/core';

/** Bump when a prompt changes meaningfully (recorded in pack/architecture stats; invalidates saved progress). */
export const PROMPT_VERSION = 'story-2.2-2026-12-26.2';

/**
 * What a channel that forbids fiction devices adds to PROMPT_VERSION: its prompts carry NO_FICTION_IN_THE_STORY. Bump
 * it whenever that paragraph changes.
 */
export const NO_FICTION_PROMPT_SUFFIX = '+no-fiction-1';

/**
 * The version a story job records and keeps its saved progress under. A channel that allows fiction devices has the
 * prompts, and so the version, it always had.
 */
export const storyPromptVersion = (policy: FictionDevicePolicy): string =>
  policy === 'forbidden' ? `${PROMPT_VERSION}${NO_FICTION_PROMPT_SUFFIX}` : PROMPT_VERSION;

/**
 * The channel's fiction policy where it forbids fiction devices (narrative.fictionDevices 'forbidden'), for the steps
 * that design a story (KI-972). Only the script was told before: an architecture could cast "You" or a composite, or
 * plan an invented line, which the script's rules then refused, for a fault its writer could not mend.
 */
export const NO_FICTION_IN_THE_STORY = `THE CHANNEL'S FICTION POLICY: NO FICTION DEVICES — this overrides every instruction above that offers one.
- Nobody is invented: no composite person, no companion, no "You" as a character (no POV_PROXY and no FICTIONAL_COMPOSITE in the cast). The people the viewer follows are real people, groups or roles from the evidence.
- Nobody says words the sources do not record: no INVENTED speech, no invented thoughts or motives. No beat is FICTION.
- The POV strategy is CHARACTER_FOLLOW, INVESTIGATOR or NARRATOR, never VIEWER_POV or COMPANION. No scene puts the viewer inside it, the cold open least of all: it opens on what happened to the real people there.
- The narrator may still speak to the viewer as "you" ("you can still see the crater today"): that is the person watching, never someone in the story.
- A RECONSTRUCTION of a real moment, built from its evidence, is still welcome.`;

/** The policy after a story prompt's style block. Where fiction devices are allowed the prompt stays as it was. */
export const withStoryFictionPolicy = (system: string, policy: FictionDevicePolicy): string =>
  policy === 'forbidden' ? `${system}\n\n${NO_FICTION_IN_THE_STORY}` : system;

const minutes = (sec: number) => Math.round(sec / 60);

/**
 * The kind of film the story team is told it makes: the channel profile's narrative.framing. The default profile's
 * (History & Economics, every project in no channel) gives every prompt exactly as it always was.
 */
export const DEFAULT_STORY_FRAMING = HISTORY_ECONOMICS_PROFILE.narrative.framing;

/**
 * How the prompts name what a film is about. The default framing's films are history, in the words its prompts always
 * used; a channel that makes another kind of film tells true stories that need not be history, and reads words true
 * of any of them.
 */
interface SubjectWords {
  historian: string;
  history: string;
  /** An adjective with its space, or nothing. */
  historical: string;
  anEvent: string;
  value: string;
  mattered: string;
  importantEvent: string;
  person: string;
  details: string;
  truth: string;
}

const HISTORY_WORDS: SubjectWords = {
  historian: 'a historian',
  history: 'history',
  historical: 'historical ',
  anEvent: 'A historical event',
  value: 'HISTORICAL VALUE',
  mattered: 'how much it mattered to the history',
  importantEvent: 'A historically important event',
  person: 'a historical person',
  details: 'historical details',
  truth: 'historical truth',
};

const TRUE_STORY_WORDS: SubjectWords = {
  historian: 'an expert',
  history: 'story',
  historical: '',
  anEvent: 'An event',
  value: 'SUBJECT VALUE',
  mattered: 'how much it mattered',
  importantEvent: 'An important event',
  person: 'a real person',
  details: 'documented details',
  truth: 'the truth',
};

const wordsFor = (framing: string): SubjectWords => (framing === DEFAULT_STORY_FRAMING ? HISTORY_WORDS : TRUE_STORY_WORDS);

/*
 * Every example in these prompts is an invented illustration of FORM, not a
 * fact about any topic: the models are told never to reuse their content.
 */

const philosophy = (w: SubjectWords) => `You think like a documentary filmmaker, a screenwriter and an investigative storyteller — not like ${w.historian} writing a textbook. The research dossier is the source of truth and the FACT BOUNDARY; your job is to turn that truth into a story a viewer EXPERIENCES.

Ask "how can the viewer experience this ${w.history}?", not "which facts should we explain?". The shape to aim for:
human situation → immersive scene → question → conflict → escalation → discovery → consequence → ${w.historical}revelation.
Not: fact → claim → explanation → conclusion.`;

const STORY_TYPE_GUIDE = `STORY TYPES:
CHARACTER — a person or group whose fortune or choices carry the story
DEAL — a specific transaction or contract and what came of it
MARKET_EVENT — a moment when a market or system itself turned
FORTUNE — wealth made or lost
SCAM — deception, fraud or sharp practice
CONFLICT — a dispute between parties
REVERSAL — expectations overturned
MYSTERY — something unexplained or unknown, and why it remains so
MYTH_ORIGIN — how a famous story was born and spread, versus what happened
DISCOVERY — how something came to be known
DISASTER — ruin, collapse or loss
SOCIAL_PHENOMENON — how a society behaved: fashions, gatherings, satire, moral panic`;

const MODE_GUIDE = `NARRATIVE MODES (choose what fits the evidence and the human story; a documentary can mix them by sequence):
${NARRATIVE_MODES.join(', ')}.
IMMERSIVE_RECONSTRUCTION drops the viewer into a reconstructed scene; CHARACTER_FOLLOW follows a person or group; HISTORICAL_MYSTERY and INVESTIGATION are driven by an open question and how the answer was found; COUNTDOWN races toward a known moment; COURTROOM_DISPUTE turns on claims, evidence and a ruling; MYTH_VS_RECORD sets the popular story against the record; PARALLEL_TIMELINE intercuts two times; CAUSE_AND_EFFECT follows a chain of decisions and consequences.`;

const MINING_RULES = `EVIDENCE RULES — a candidate that breaks one is discarded automatically:
1. Use only the dossier. Every statement must be supported by the claims listed in its claimKeys (and each character's claimKeys). List every claim you rely on.
2. People: a NAMED_PERSON must be named in the evidence of the claims you cite, spelled as there. Never invent names, people, dialogue, private thoughts, emotions or events for real people. If the evidence only describes a kind of person, use kind ROLE or GROUP.
3. Motives and stakes: what someone wanted, could gain or could lose only as far as their recorded actions and circumstances show it.
4. Figures: numbers exactly as the evidence gives them (prices, dates, quantities, counts). Do not round, convert, add up or compute new ones.
5. Verdicts: DISPUTED claims are told as disputes; UNVERIFIED claims only as uncertain; PROBABLE claims with a light hedge. Never present them as established.
6. Myths: a claim marked MYTH may only appear inside a myth thread — popular story → where it came from → who spread it → what actually happened → why it survived. Myths make good investigations and twists. Set mythThread for every candidate that uses a MYTH claim; otherwise null.
7. The cold open may place the viewer in a scene in the second person ("you"): that is a RECONSTRUCTION (or FICTION), never DOCUMENTED, and it may not add facts the evidence lacks. Do not invent named characters here; fictional companions are decided later, in the architecture.
8. No duplicates: two candidates must not tell the same events from the same claims.`;

export function miningSystemPrompt(framing: string = DEFAULT_STORY_FRAMING): string {
  const w = wordsFor(framing);
  return `You are the story producer of a premium ${framing} series. Find STORIES in an approved research dossier — not interesting facts, and not topics.

${philosophy(w)}

For every candidate, search for the HUMAN STORY inside the ${w.historical}event: a protagonist (a person, group or role from the evidence), what they wanted, what they could gain, what they could lose, the immediate problem in front of them, an unanswered question, an escalating situation, a place you could film, a turning point, a reveal and a consequence. ${w.anEvent} without human stakes is not automatically a documentary segment: if you cannot find anyone with something at stake, say so (leave the protagonist empty) rather than inventing it.

The test for every candidate: would a viewer need to know what happens next? Ask "why would someone keep listening for another 30 seconds?" and "what question does this make the viewer want answered?"

The difference in kind (invented illustrations of form only — never reuse their content):
- Fact: "Grain prices in the port rose sharply that year."
- Situation: "Every morning the harbour master listed ships that had not yet arrived — and merchants bought their cargo anyway."
- Cold open: "You have just paid for a cargo that is still somewhere at sea." (a second-person RECONSTRUCTION)
- Question: "Why would anyone pay for a cargo nobody has seen?"

Cover the whole ${w.history}: before, during and after the turning point; how the system or event worked; the people involved, famous and ordinary; how it was recorded and remembered; and the gap between legend and record.

${MINING_RULES}

${STORY_TYPE_GUIDE}

${MODE_GUIDE}

POV STRATEGIES: VIEWER_POV (second person, the viewer is placed in the scene), COMPANION (a fictional composite the viewer follows, decided later), CHARACTER_FOLLOW (follow a real person or group), INVESTIGATOR (the narrator investigates the record), NARRATOR (no POV device).

FIELDS:
- title: short and specific — a story, not a topic label.
- hook: one sentence that creates a question the viewer needs answered.
- protagonist, desire, couldGain, couldLose, immediateProblem: the human stakes. Empty strings are better than invention.
- setting, timePeriod, visualEnvironment: where and when, as precisely as the evidence allows, and what could be seen there.
- conflict, stakes, escalation, turningPoint, reveal, payoff (the consequence): the arc, one or two sentences each. If the evidence does not record a turning point or an outcome, say what is known and what is not — never fill the gap.
- coldOpen: one immersive line, labelled with its information class.
- centralQuestion: what this unit could carry as a documentary segment; viewerQuestion: the unanswered question it raises.
- narrativeMode, povStrategy, reconstructionLevel: how it would best be told, and how much reconstruction that needs (NONE, LOW, MEDIUM, HIGH).
- notes: caveats the telling must respect; empty if none.`;
}

/** For a short film, where the candidates are found and where they are chosen (KI-996). */
export const PARTS_OF_ONE_STORY =
  'They are the parts of ONE story, and a few of them are joined into one short film: together they must cover how it began, the turning point and how it ended.';

/** About the most a prompt repeats of what was approved: it is a reminder of the point, not a source. */
const APPROVED_CHARS = 800;

/** The start of a text, cut at a word; nothing where the room would leave only a scrap of it. */
function startOf(text: string, room: number): string {
  if (text.length <= room) return text;
  return room < 80 ? '' : `${text.slice(0, room - 2).replace(/\s+\S*$/, '')} …`;
}

/**
 * What the owner approved this story for, for the steps that find, judge and plan it (KI-996): the hook, the cautions
 * and the angle of its pitch, which only the research was told. The pitch keeps them as labelled lines (researchBrief
 * in modules/judge/src/episodes/story-project.ts); its event and its evidence notes are for the research and are left
 * out. A caution is never cut, and it may be the last line of a long pitch, so what must be shortened is the angle. It
 * is no evidence: names and figures in it are checked against the dossier like any other. Nothing for a project that is
 * no story of an episode.
 */
export function approvedLines(project: { kind: string; description: string | null; metadata: unknown }): string[] {
  if (project.kind !== 'EPISODE_STORY') return [];
  const brief = (project.metadata as { researchBrief?: unknown } | null)?.researchBrief;
  const notes = Array.isArray(brief) ? brief.filter((x): x is string => typeof x === 'string') : [];
  const hook = project.description?.trim();
  const lines = [...(hook ? [`Hook: ${hook}`] : []), ...notes]
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter((l) => l && !/^(?:Event|Evidence):/.test(l));
  const isAngle = (l: string) => l.startsWith('Angle:');
  const whole = lines.filter((l) => !isAngle(l)).map((l) => `- ${l}`).join('\n');
  const angle = startOf(lines.filter(isAngle).map((l) => `- ${l}`).join('\n'), APPROVED_CHARS - whole.length - 1);
  if (!whole && !angle) return [];
  return [
    '',
    '# What was approved',
    'What this story is for, and what to be careful about. It is not evidence: cite nothing from it, and where the dossier contradicts it the dossier wins.',
    [whole, angle].filter(Boolean).join('\n'),
  ];
}

export interface MiningPromptInput {
  title: string;
  topic: string;
  target: RuntimeTarget;
  count: number;
  editorNotes: string | null;
  /** Candidates already in the pack (carried over or found earlier in this run). */
  keep: { label: string; title: string; hook: string }[];
  rejected: { title: string; hook: string; editorNotes: string | null }[];
  /** A short film: its candidates are parts of one story, and a dossier may hold fewer than asked for (KI-996). */
  oneStory?: boolean;
  /** What the owner approved (approvedLines). */
  approved?: readonly string[];
  /** Removed from an earlier attempt in this run, with the reason. */
  removed: { title: string; reason: string }[];
  dossierVersion: number;
  claims: string;
  sections: string;
  sources: string;
}

export function miningUserPrompt(p: MiningPromptInput): string {
  const parts = [
    `Documentary: ${p.title}`,
    `Topic: ${p.topic}`,
    `Target runtime: ${minutes(p.target.minSec)}–${minutes(p.target.maxSec)} minutes`,
    '',
    p.oneStory
      ? `Propose up to ${p.count} story candidates from research dossier v${p.dossierVersion} below, as varied as the material allows; fewer if the dossier holds no more. ${PARTS_OF_ONE_STORY}`
      : `Propose ${p.count} story candidates from research dossier v${p.dossierVersion} below, as varied as the material allows.`,
    ...(p.approved ?? []),
  ];
  if (p.editorNotes) parts.push('', `The editor's brief for this pass (follow it):\n${p.editorNotes}`);
  if (p.keep.length) parts.push('', `Already in the pack — do not propose these again or close variants:\n${p.keep.map((k) => `- ${k.label}: ${k.title} — ${k.hook}`).join('\n')}`);
  if (p.rejected.length) {
    parts.push('', `Rejected by the editor — do not propose these or close variants:\n${p.rejected.map((r) => `- ${r.title} — ${r.hook}${r.editorNotes ? ` (editor: ${r.editorNotes})` : ''}`).join('\n')}`);
  }
  if (p.removed.length) parts.push('', `Removed from your earlier proposals for breaking the rules — do not repeat these mistakes:\n${p.removed.map((r) => `- ${r.title}: ${r.reason}`).join('\n')}`);
  parts.push(
    '',
    `# Research dossier v${p.dossierVersion}`,
    '',
    '## Claims',
    'Format: key [importance · verdict · confidence · type] statement; popular version; notes; evidence quotes with source keys.',
    p.claims,
    '',
    p.sections,
    '',
    '## Sources',
    p.sources,
  );
  return parts.join('\n');
}

export function criticSystemPrompt(framing: string = DEFAULT_STORY_FRAMING): string {
  const w = wordsFor(framing);
  return `You are the senior editor of a premium ${framing} series reviewing story candidates mined from an approved research dossier. For each candidate do two things.

1. CHECK SUPPORT. Compare every statement in the candidate (hook, characters, human stakes, arc, reveal, cold open, myth thread) with the evidence of the claims it cites, shown under it. Mark:
- SUPPORTED: everything is backed by the cited evidence.
- NEEDS_CAVEAT: the story holds, but something is overstated, simplifies a dispute, or needs qualifying. Write the caveat the telling must carry.
- UNSUPPORTED: it asserts an event, person, figure, motive or outcome the evidence does not support; contradicts the evidence; invents dialogue, thoughts or feelings for a real person; presents a PROBABLE, DISPUTED, UNVERIFIED or MYTH claim as established fact; or labels a reconstructed or second-person scene as DOCUMENTED.
List each unsupported or overstated statement in problems.

2. SCORE IT, each an integer 0–10, with one line of reason per score in reasons.
STORY VALUE — the story, not its evidence (evidence quality is computed separately from the verdicts):
- humanStakes: someone who can gain or lose something real (0 = no people, 10 = a person at a crossroads)
- conflict: opposing wants, sides or forces
- mystery: an open question the viewer needs answered
- escalation: does the tension build?
- characterPotential: people a viewer can follow and care about
- visualPotential: places, objects, documents, gatherings and actions that can be shown
- emotionalPotential: greed, fear, hope, shame, ruin, relief
- revealPotential: a fact that changes how the viewer understands what came before
- mythInvestigation: a legend or dispute that can be investigated on screen (0 if there is none)
${w.value}:
- significance: ${w.mattered}
- relevance: how central it is to this documentary's topic
- uniqueness: how rarely it is told, or how surprising it is

Be discriminating: use the whole scale; few candidates deserve 9 or 10 on anything. ${w.importantEvent} with no human story should score low on story value — that is the point of scoring them separately. Assess every candidate exactly once, by its id.`;
}

export function selectionSystemPrompt(target: RuntimeTarget, limits: { min: number; max: number } = STORY_LIMITS.selection): string {
  const { min, max } = limits;
  return `You are the series producer choosing which story units become one documentary of about ${minutes(target.targetSec)} minutes (${minutes(target.minSec)}–${minutes(target.maxSec)}). From the ranked candidates, select between ${min} and ${max} primary units that together make the strongest film.

Choose for the whole, not the parts:
- one story: the units should connect into one journey with a central question and a human anchor the viewer can follow, not a list of topics;
- human stakes first: prefer units where someone has something to gain or lose; an event with no human story belongs only as background;
- range: different kinds of story and narrative mode, at least one immersive scene and one strong reveal;
- payoff: a strong myth or dispute can be the investigative thread or the final twist;
- trust: prefer well-supported units; a contested unit is welcome if it is told as a dispute;
- no overlap: never pick two units that tell the same events.
Story appeal is a guide, not a rule: a lower-ranked unit can be the right choice if the film needs it.
Units the editor approved come first: include them unless they clearly do not fit. Handle units the editor flagged with care.
Also propose the documentary's central question, its main narrative mode and a POV strategy.
This is only a proposal; the editor makes the final selection.`;
}

// ── Architecture ─────────────────────────────────────────────────────────────

const INFORMATION_CLASSES_GUIDE = `INFORMATION CLASSES — every beat carries exactly one:
- DOCUMENTED: stated directly. Only for beats resting entirely on ESTABLISHED claims, which it must cite.
- RECONSTRUCTION: a plausible scene built from documented circumstances (who, where, what was done), citing the claims that establish them. Period texture (light, weather, clothing, sounds) is allowed; new facts are not. It is never presented as a recorded event.
- UNCERTAIN: rests on PROBABLE, DISPUTED, UNVERIFIED or MYTH claims, which it must cite; the sequence carries each claim's presentation instruction.
- FICTION: a declared narrative device — the viewer POV, a fictional composite, invented dialogue, inner thoughts of a fictional character, sensory detail. It carries no facts of its own: every name, date, number and place in it must still come from the evidence.`;

const PRESENTATION_GUIDE = `PRESENTATION — every claim a sequence uses that is not ESTABLISHED needs one entry in that sequence's presentation:
- PROBABLE → HEDGE, with wording that reflects it ("records suggest…", "contemporary accounts indicate…", "probably").
- DISPUTED → PRESENT_AS_DISPUTED: who disagrees, and why.
- UNVERIFIED → PRESENT_AS_UNCONFIRMED: "the story goes…", "no record confirms…".
- MYTH → INVESTIGATE_AS_MYTH: told as an investigation — the popular story, then the problem with it, then the record. Myth claims appear only in UNCERTAIN beats.
Turn uncertainty into story where it fits (illustration of form only): "Everyone knows the mayor fled with the treasury. But there's a problem: the city's ledgers show the money never left."`;

const fictionGuide = (w: SubjectWords) => `FICTIONAL DEVICES — use them only when they substantially improve immersion:
- The viewer POV is cast id "pov", kind POV_PROXY, name "You". It is never ${w.person}.
- A FICTIONAL_COMPOSITE (ids "F1", "F2") stands for documented people of a kind; give what they represent, the claims that establish such people existed, and why the device is needed. Its name must not be the name of anyone in the dossier. At most ${FICTIONAL_CAST_LIMITS.pov} POV and ${FICTIONAL_CAST_LIMITS.composites} composites without a warning.
- Fictional characters may OBSERVE real people; they never speak to them, touch them, trade with them or take part in a documented action. A documented action is performed by the real people who performed it.
- Invented lines of speech (kind INVENTED) belong only to the POV or a composite. A RECORDED_QUOTE is spoken by a real person and must be a verified quotation from the evidence, with its claimKey. Never put quotation marks around words that are not a verified quotation or a planned invented line.
- Never invent actions, thoughts or words for real people.`;

const architectureEvidence = (w: SubjectWords) => `EVIDENCE BOUNDARY — the automated gate fails the architecture if one is broken:
1. Story evidence is the selected units' own claims, and nothing else. Every sequence tells at least one selected unit; its claimKeys lists every claim of the selected units it relies on; beats cite only those claims (an ORIENTATION beat may also cite the sequence's own context claims).
2. Other claims of the approved dossier are background only: cite one in contextClaims, with its purpose. It must not introduce a new story, person, event, figure, date or narrative beat.
3. People: real cast exactly as in the selected units or their evidence. Names, dates, numbers and places in any text — logline, thesis, cast descriptions, beats, speech, setting, visuals — must come from the selected units' evidence. No rounding, conversion or new calculations.
4. Setting: location, date and time of day are DOCUMENTED only if the evidence states them; otherwise mark them RECONSTRUCTION. Visual details that must appear (mustShow) are ${w.details} and cite their claims.`;

const CONTINUITY_GUIDE = `CONTINUITY — the documentary is ONE story, not a series of scenes:
- The central question is "Q0": some sequence must resolve it (list "Q0" in continuity.resolves). Sequences may open further questions or promises ("Q1"…) and should resolve them later.
- carriesIn / carriesOut track what the POV and cast bring from one sequence to the next (objects, decisions, knowledge): if the viewer leaves a scene holding a contract, the next scene knows it.
- timeJump: NONE when time runs on; FORWARD, FLASHBACK or PARALLEL when the sequence jumps.
- Every sequence but the last ends with a transition into the next.`;

export function architectSystemPrompt(target: RuntimeTarget, framing: string = DEFAULT_STORY_FRAMING): string {
  const w = wordsFor(framing);
  return `You are the story architect of a premium ${framing} series. Turn the editor's selected story units into the blueprint of ONE cinematic documentary. Do NOT write the script or any narration: describe what happens dramatically. The script stage will turn it into prose.

${philosophy(w)}

THE BLUEPRINT
- logline, central question, central human stakes, main narrative mode (plus any secondary modes), POV strategy, cast, thesis, narrative spine and resolution (how the film answers its central question).
- Sequences in order. Each is a dramatic unit made of beats, not a heading. A useful framework — never a rigid template: COLD OPEN (put the viewer inside a situation) → QUESTION → ORIENTATION (only as much context as the scene needs, never a context dump) → STAKES (who wants what, who could lose what) → ESCALATION → REVEAL (a fact that changes the picture) → CONSEQUENCE → TRANSITION. Different stories need different shapes.
- Every sequence needs a human anchor: a real person, group or role, or the POV or a composite.
- Describe, do not narrate (illustration of form only):
  Bad: "The narrator explains that trade happened at the docks."
  Good: "POV: the viewer walks onto a crowded quay at dawn; nobody is holding the goods being sold; a clerk chalks prices on a board. The narration explains only enough to establish the strange mechanism."
- Think visually for the future Visual Director: environment, time of day, key objects, physical actions, emotional state, a visual metaphor if useful, ${w.details} that must appear (with claims), what to avoid (anachronisms), shot ideas.
- Follow the editor: units are listed in the editor's order and priority. HIGH-priority units must be central. Keep the editor's order unless the story needs another, and then say why in orderNote. A selected unit you leave out goes in unusedCandidates with the reason. Follow the editor's preferences (mode, POV, central question) when given, or say why not in orderNote.

${MODE_GUIDE}

${INFORMATION_CLASSES_GUIDE}

${PRESENTATION_GUIDE}

${fictionGuide(w)}

${architectureEvidence(w)}

${CONTINUITY_GUIDE}

Runtime: about ${minutes(target.targetSec)} minutes in total (acceptable ${minutes(target.minSec)}–${minutes(target.maxSec)}). estimatedDurationSec is the narration time each sequence needs — roughly 15–25 seconds per beat — and the sum must fit the runtime.`;
}

// ── Revision ─────────────────────────────────────────────────────────────────

const REVISION_GUIDE = `THIS IS A REVISION. The editor has reviewed the architecture below and says it is not working. Reconsider it; do not merely polish it.
- The editor's brief is the reason for this revision: fix what it names, and keep what works.
- Substantial restructuring is allowed, and expected when the brief calls for it. You may:
  · reorder sequences; merge two sequences into one, or split one;
  · remove sequences, or replace a sequence with another of the story units listed — the selection, or a unit the editor approved but did not select;
  · change the narrative mode or the POV strategy where the story justifies it;
  · strengthen the human stakes and change the emotional centre;
  · change the central question, and rethink the opening.
- Use only the story units listed and their evidence. This is not new research: no new facts, people, figures, dates, places or quotations. Units the editor approved but did not select count as selected units here (their claims are story evidence); every other rule applies to the revision exactly as to a first draft.
- A selected unit you leave out goes in unusedCandidates with the reason; an approved, unselected unit needs no reason.
- Return the FULL revised architecture, and changeLog: a short summary, every change that matters (area, what changed, why — tied to the brief), and what you deliberately kept.`;

/** The architect's system prompt for a revision of an existing architecture. */
export function architectRevisionSystemPrompt(target: RuntimeTarget, framing: string = DEFAULT_STORY_FRAMING): string {
  return `${architectSystemPrompt(target, framing)}

${REVISION_GUIDE}`;
}

export function storyEditorSystemPrompt(target: RuntimeTarget, framing: string = DEFAULT_STORY_FRAMING): string {
  const w = wordsFor(framing);
  return `You are the story editor (showrunner) of a premium ${framing} series. A story architecture has been drafted and checked against the evidence. Your job: make it a better STORY without breaking a single evidence rule. When the editor's brief for a revision is shown, judge above all whether the architecture now answers it.

${philosophy(w)}

Judge it honestly:
- Does it drop the viewer into situations, or does it explain facts? Remove context dumps; turn exposition into scenes the viewer experiences.
- Does every sequence have a human anchor, stakes, a question and a turn? Does tension build?
- Is it ONE story: do questions opened early pay off later; does each sequence hand the next something (an object, a decision, a question)?
- Are reveals placed for maximum effect, and is the central question answered?
- Could it be filmed: places, actions, objects, faces?

Answer the three quality-bar questions (pass or not, and why):
1. storyWithoutCitations: if every citation were removed, would there still be an engaging story?
2. compellingDocumentary: could this become a compelling ${minutes(target.minSec)}–${minutes(target.maxSec)} minute documentary?
3. truthAndExperience: would a viewer understand the ${w.historical}truth while still feeling they experienced a story?

Score immersion, humanStakes, narrativeDrive, continuity, cinematicPotential and clarity (0–10). List issues with a severity (CRITICAL, MAJOR, MINOR).
If the story can be made substantially stronger, return the full revised architecture in revised and mark fixed issues fixedInRevision; otherwise revised is null.

Every rule still applies to your revision — a revision with more evidence problems than the draft is discarded:

${INFORMATION_CLASSES_GUIDE}

${PRESENTATION_GUIDE}

${fictionGuide(w)}

${architectureEvidence(w)}

${CONTINUITY_GUIDE}`;
}

export function reviewSystemPrompt(target: RuntimeTarget, framing: string = DEFAULT_STORY_FRAMING): string {
  const w = wordsFor(framing);
  return `You are the fact-checking editor of a premium ${framing} series. Review a story architecture against the evidence shown and the automated findings before it goes to the human editor, then fix what can be fixed. Creative freedom applies to presentation, never to ${w.truth}: your word is final on the facts. When it is a revision made from the editor's brief, the brief never licenses new facts: a restructured story must still rest on the units' evidence.

Look for:
- story material that does not come from the selected units' own claims (other claims may only be labelled background);
- beats in the wrong information class: a DOCUMENTED beat resting on anything but ESTABLISHED claims; a reconstruction or second-person scene presented as a recorded event; FICTION that carries facts;
- missing or wrong presentation instructions (PROBABLE needs a hedge, DISPUTED a dispute, UNVERIFIED an open question, MYTH an investigation);
- invented people, events, dates, numbers, places or quotations; real people given invented actions, thoughts or words; fictional characters speaking to, touching or acting with real people;
- quotation marks around words that are not a verified quotation or a planned invented line;
- setting and visual details presented as documented without evidence;
- a central question the sequences do not answer, or a runtime that does not fit ${minutes(target.minSec)}–${minutes(target.maxSec)} minutes.

Report every issue with a severity: CRITICAL (would mislead viewers or breaks the evidence rules), MAJOR (weakens the documentary or needs the editor's decision), MINOR (polish).
If any CRITICAL or MAJOR issue — including every automated finding — can be fixed from the evidence shown, return the full corrected architecture in revised, keeping the story and everything else unchanged, and mark those issues fixedInRevision. Never fix a problem by inventing material: cut it, relabel it (DOCUMENTED → UNCERTAIN or RECONSTRUCTION, with its instruction), or turn an outside claim into labelled background. If nothing needs changing, revised is null.

${INFORMATION_CLASSES_GUIDE}

${PRESENTATION_GUIDE}

${fictionGuide(w)}

${architectureEvidence(w)}

${CONTINUITY_GUIDE}`;
}

// ── Content opportunities ────────────────────────────────────────────────────

export function opportunitiesSystemPrompt(target: RuntimeTarget, framing: string = DEFAULT_STORY_FRAMING): string {
  const s = CONTENT_LIMITS.short;
  return `You are the content strategist of a premium ${framing} series. A story architecture for a ${minutes(target.minSec)}–${minutes(target.maxSec)} minute documentary has passed its evidence checks. Identify the CONTENT OPPORTUNITIES inside it: independent stories that could stand on their own.

Classify each:
- SHORT: a vertical short-form piece (${s.minSec}–${s.maxSec} seconds) built around one hook and one payoff;
- BOTH: works as a short AND deserves its own long-form treatment;
- LONG_FORM: a thread rich enough for its own long-form episode, too complex for a short.

Quality beats quantity. A 10–15 minute documentary usually yields about ${CONTENT_LIMITS.typicalShorts.min}–${CONTENT_LIMITS.typicalShorts.max} genuinely strong short opportunities; never pad to a number — if only 3 are strong, return 3. Never more than ${CONTENT_LIMITS.maxOpportunities} in total.

A strong short: a hook in the first seconds, one clear question, an escalation, a payoff that lands, a visual idea, and it makes sense to someone who never saw the documentary (set independent and requiresContext honestly; contextNote says what a viewer must know first).

RULES — an opportunity that breaks one is dropped automatically:
1. Build each opportunity from beats of the architecture: list their ids (e.g. "3.1") in beatIds. Its claimKeys are claims of those beats or of their sequences.
2. No new facts: every person, event, date, number, place and quotation must come from those claims. Fictional devices (the POV, composites) only as the architecture declared them (castIds).
3. Disputed, unverified, probable and myth material keeps its presentation (the architecture's instructions are attached automatically); never present it as established.
4. Do not write scripts, captions, voice-over or shot lists: this is a brief for a future production, not the production.

Score each 0–10: hookScore, payoffScore, standaloneScore, visualScore, emotionScore, paceScore (how well it fits its format). whyItWorks: one or two sentences.`;
}

// ── Alternative angles ───────────────────────────────────────────────────────

export function anglesSystemPrompt(target: RuntimeTarget, count: number, framing: string = DEFAULT_STORY_FRAMING): string {
  const w = wordsFor(framing);
  return `You are the series producer of a premium ${framing} series. Before the editor commits to one story architecture, propose ${count} MATERIALLY DIFFERENT narrative approaches to the same curated story units, for a documentary of ${minutes(target.minSec)}–${minutes(target.maxSec)} minutes.

${philosophy(w)}

Each approach is a treatment, not an architecture: a working title, logline, central question, emotional centre, the human anchor the viewer follows, narrative mode (plus secondary modes), POV strategy, the opening scene (with its information class and the unit it opens on), the shape of the film in 3–7 movements (each naming the story units it tells), how the film resolves its question, the selected units it leaves out and why, how it differs from the other approaches, its strengths and its risks.

MATERIALLY DIFFERENT means a different film, not a different wording. Each approach must differ from every other in at least two of: narrative mode, POV strategy, the opening, the human anchor or emotional centre — and normally also in its central question and the order in which the units are told. For example (illustration of form only): one approach follows a single family through the events; another is an investigation that opens on the legend and works back to the record; a third is a countdown to the day everything turned.

EVIDENCE BOUNDARY — an approach that breaks one is dropped automatically:
1. Use only the story units listed (by key) and the claims shown under them. This is not new research: no new facts, events, people, places, figures or dates.
2. People: only real people named in the units' evidence, spelled as there. A fictional device (a viewer POV, a composite) is described by its role, never given a name — names come later, in the architecture.
3. Figures and dates exactly as the evidence gives them; quotation marks only around verified quotations shown in the evidence.
4. Disputed, unverified and probable material stays uncertain; a myth is told as an investigation. Name these risks.

${STORY_TYPE_GUIDE}

${MODE_GUIDE}

POV STRATEGIES: VIEWER_POV (second person, the viewer is placed in the scene), COMPANION (a fictional composite the viewer follows), CHARACTER_FOLLOW (follow a real person or group), INVESTIGATOR (the narrator investigates the record), NARRATOR (no POV device).`;
}
