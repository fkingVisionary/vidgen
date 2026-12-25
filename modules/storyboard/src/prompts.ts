import {
  DENSITY_TARGETS,
  SCRIPT_BLOCK_CLASSES,
  TREATMENT_CLASS_RULES,
  TREATMENT_CONDITION_LABELS,
  UNCERTAINTY_DEVICE_HELP,
  UNCERTAINTY_DEVICES,
  VISUAL_APPROACH_HELP,
  VISUAL_APPROACHES,
  VISUAL_TREATMENTS,
  VISUAL_TREATMENT_HELP,
  withScriptStyle,
  type ScriptStyleProfile,
  type VisualStyleProfileConfig,
} from '@docengine/core';

/**
 * Storyboard prompts. The narration, the script and the evidence are the
 * authority: these prompts ask a model to choose what the viewer sees over
 * words already spoken — never to time anything, price anything, name a
 * vendor or write a generation prompt. Examples are generic on purpose: no
 * facts of any particular documentary appear here.
 *
 * Bump PROMPT_VERSION whenever a prompt or output schema changes: saved
 * progress from another version is not reused.
 */
export const PROMPT_VERSION = 'storyboard-1.0-2026-12-24.1';

const TAXONOMY = `THE TREATMENTS — what kind of picture a shot is (chosen by what the story needs, never by what a tool can make)
${VISUAL_TREATMENTS.map((t) => `- ${t}: ${VISUAL_TREATMENT_HELP[t]}`).join('\n')}`;

const NEUTRAL = `TREATMENT BEFORE PROVIDER
- Choose a treatment and describe the picture. Never name a vendor, a model, a product or a tool, and never write a generation prompt: the shot is structured data that later steps turn into prompts.
- The production method is derived from the treatment; give one only when the usual method would be wrong.`;

const CLASSES = `WHAT A PICTURE MAY ASSERT — every block of narration has an information class, and a picture never asserts more than its words
- DOCUMENTED words may be shown as the documented event, every specific detail grounded in a claim or generic for the period.
- RECONSTRUCTION words: a reconstruction within the evidence, labelled internally as one.
- UNCERTAIN words (probable, disputed, unverified, myth): the picture must not make them look certain. Use a visible device: the source shown, competing versions side by side, a labelled legend, a stylised look that never reads as footage, or the scene without anyone performing the disputed act. A narrator-led hedge alone is never enough when the picture shows the disputed act.
- FICTION words: a declared device (a composite, the viewer's point of view), labelled as fiction. A fictional figure carries no facts, never appears over documented events, and only observes or stands near real people — never speaks to, touches or trades with them.
- FRAMING words (the narrator's own question or signpost): mood or structure only, depicting no claim.

THE TREATMENT × CLASS MATRIX (✗ never; a condition must be met where one is given)
${VISUAL_TREATMENTS.map(
  (t) =>
    `- ${t}: ${SCRIPT_BLOCK_CLASSES.map((c) => {
      const r = TREATMENT_CLASS_RULES[t][c];
      return `${c} ${!r.allowed ? '✗' : r.condition ? `only if ${TREATMENT_CONDITION_LABELS[r.condition]}` : '✓'}`;
    }).join('; ')}`,
).join('\n')}`;

const RULES = `HARD RULES — checked by code on what you return; a broken rule blocks approval
- No generated records: archival images and film, news footage, documents and screen captures are sourced, never generated. A period look is a style, not a record.
- Every factual picture rests on claims: list each claim with its role — DEPICTS (the picture shows what the claim says happened), SHOWS_SOURCE (the record itself is shown), DATA (figures charted), CONTEXT or PERIOD_BASIS (background only). Use only claim keys from the brief, and DEPICTS only claims of the narration the shot covers.
- Every specific detail (clothing, uniform, architecture, document, technology, object, date, place, person) declares its basis: CLAIM (with its claim keys), PERIOD_GENERIC, or INVENTED. Invented details are never allowed in a documented shot.
- No date or location stamp unless the brief marks that setting as documented or a claim states it. A quotation on screen only where a verified recorded quote exists.
- Characters are the cast of the brief (by cast id) or anonymous background figures: never invent a named character. A real person is never given a generated face: a documented likeness that is sourced, a silhouette, or a period-generic unnamed figure.
- Where a block promises an on-screen label for a fictional device, the shot over it carries that label.`;

const STORY = `STORYTELLING, NOT ILLUSTRATION
- Ask what the viewer should feel, understand and look at. Choose the picture that carries the information; it can be stronger than the literal: a document, a map, a chart, a portrait, an environment, an object, an archival image, a metaphor, plain words on screen.
- Vary the treatments, the scale and the motion. Never a chain of generic cinematic shots just because they can be generated; generated video where it earns its cost.
- Mark reveals, turns and pauses with the cut; let a strong image hold.`;

const CUTS = `CUTS AND TIME
- Cut only at the cut points listed in the brief, by their id ("1.3:12" is the boundary before word 12 of block 1.3; "1.3:end" after its last word; ⟨start⟩ and ⟨end⟩ the edges). Never split a sentence to reach a length; a cut inside a sentence is only at a listed clause or pause point, and needs a reason (a new idea, new information or a reveal).
- Never output times, durations or prices: code computes every number from the cut points. For a picture that arrives before its words (a lead-in) or stays after them (a tail-out), name the cut point where it should start or end (visualFrom, visualTo). A shot over a pause alone (no words) names that pause's cut point (silenceAt).
- Every word belongs to exactly one shot, and every shot to the beat whose words it covers: shots tile their beat from its first cut point to its last.`;

const DEVICES = `UNCERTAINTY DEVICES
${UNCERTAINTY_DEVICES.map((d) => `- ${d}: ${UNCERTAINTY_DEVICE_HELP[d]}`).join('\n')}
A device must show in what you return: SOURCE_SHOWN needs a SHOWS_SOURCE claim; COMPETING_VERSIONS two accounts or a caption naming both; LABELLED_LEGEND a reconstruction label or caption; STYLISED_UNREAL a painterly, illustrated or graphic look; ABSENCE no subject performing the act.`;

/**
 * The channel's people rule (SW-031, Say What?: "mostly empty images without
 * characters or anything going on"), behind the channel gate: only a profile
 * whose visual.staging asks for people in every shot gets it, appended to the
 * beats, shots and repair prompts. Every other channel's prompts are as they were.
 */
export const STORYBOARD_PEOPLE_VERSION = 'people-2';

const PEOPLE = `PEOPLE IN EVERY SHOT (the channel's rule)
- Every shot over the story shows at least one person from the story doing what the narration says: list them as the shot's subjects, each by its continuity key (CS01, CS02…), never by a cast id. An anonymous figure (townsfolk, a crowd, a clerk) is proposed once, as a continuity subject with the beats; after that every shot lists it by its key. No empty streets, rooms or landscapes; a place is seen with its people in it.
- An absence, a legend or a record is told through people: onlookers at what is missing (townsfolk staring at the shoes left at a shrine), a teller and listeners (a pamphlet seller telling the tale to a crowd), a reader or a clerk (a clerk at a ledger).
- With ABSENCE the act stays unseen: the onlookers are subjects with no action of their own (the action field empty), and what they do with what is missing is their interactions.
- A thing is shown with the people it belongs to, resting on the floor or a table, or held; never alone on a wall, a window ledge or in the air.
- No words on the picture beyond the device a shot needs (a reconstruction label): no floating words, signs or question marks to tell what the people can show.`;

/**
 * KI-977: such a channel's stage draws no writing (SW-031, SW-048), and the planner was told so in one weak line while
 * the look's notes, the story, the script's must-shows and the channel's script style asked for labelled maps, name
 * cards, ledgers and plain words: a quarter of story 1's shots rested on writing that was then left out, with people
 * looking at nothing. So this says what to show instead, last (sentPrompt), and which instruction gives way. It bans no
 * overlay: some rules still ask for one.
 */
export const STAGE = `WHAT THE STAGE DRAWS (the channel's rule; it goes before the channel's script style, the look's notes, the story and the script's must-shows)
- The stage draws people, things and places, and no writing at all. Where a note, the story, a must-show or the channel's script style asks for written words (a name label, a labelled map, a card, a tag, a scoreboard, plain words on screen), show what the words say instead.
- The evidence the narration cites (a document, a ledger, a letter) is a person who keeps it or reads it out, the paper in hand, never a page to be read.
- An amount is the thing itself, counted or piled: a full cage beside a small heap. A list is one thing per item, arriving as it is said. A comparison is two piles, two crowds or two people.
- A map or chart is people pointing out or acting what it says. Give such a shot a people treatment, never MAP_ANIMATION, DATA_VISUALIZATION, INFOGRAPHIC, TIMELINE or DIAGRAM, unless it carries its data requirement.
- Two accounts are two people telling them, one shot each.
- Dates, names and figures are left to the narrator.
- Nothing in description, objects or mustShow may be writing; the overlays field stays as the rules require. A blank paper may be held.`;

/** The people rule for a channel that asks for it, else nothing (the prompt is unchanged). */
const people = (on: boolean) => (on ? `\n\n${PEOPLE}` : '');

/**
 * SW-039: a channel whose honesty labels are spoken (visual.honestyLabels 'spoken', Say What?) draws no
 * reconstruction, legend or fiction label on its stage scenes; the narration over the shot is the marking, and the
 * rules check it by code (spoken.ts). Behind the same kind of gate as the people rule: only such a channel's beats,
 * shots and repair prompts get this paragraph, under a version of its own. Every other channel's prompts are as they were.
 */
export const STORYBOARD_SPOKEN_VERSION = 'spoken-1';

export const SPOKEN = `HONESTY IN WORDS (the channel's rule; it overrides every instruction above that asks for a reconstruction or fiction label)
- No label is drawn on the picture: no reconstruction, legend or fiction tag. A LABELLED_LEGEND shot, a shot of uncertain material with no device of its own and a shot of a fictional device are marked by the narration over them, and code checks the words: they must say it is a later tale or a legend ("later tales said", "legend has it", "nobody can prove it"), that it is uncertain ("probably", "reportedly", "nobody knows"), or that it is imagined ("picture this", "imagine").
- A shot hears the whole sentences its words belong to: place a legend's shot over the sentence that carries the hedge, never over a hedge-free sentence after it.
- A drawn document still carries its "Illustration" label when no source shows it: never make a drawn page look like a real record.`;

/** The spoken-honesty rule for a channel that asks for it, else nothing (the prompt is unchanged). */
const spoken = (on: boolean) => (on ? `\n\n${SPOKEN}` : '');

/**
 * A prompt as it is sent: with the channel's script style after it, as ever, and on a channel with the people rule what
 * its stage draws after that. The stage's rule overrides what is above it, and a script style may ask for the very
 * document, map or chart it rules out (Say What?'s does), so it is added here and not by the builders below (KI-977).
 */
export const sentPrompt = (system: string, style: ScriptStyleProfile, withPeople: boolean): string =>
  `${withScriptStyle(system, style, 'storyboard')}${withPeople ? `\n\n${STAGE}` : ''}`;

/**
 * What the storyboard is told the film is: the channel profile's
 * visual.framing, "documentary" without one (History & Economics, and every
 * project in no channel).
 */
export const DEFAULT_STORYBOARD_FRAMING = 'documentary';

/** "a documentary's", "an illustrated true-story documentary's". */
const filmOf = (framing: string) => `${/^[aeiou]/i.test(framing) ? 'an' : 'a'} ${framing}'s`;

/** What the profile's look and density ask of the plan. */
function look(p: VisualStyleProfileConfig): string {
  const d = DENSITY_TARGETS[p.density];
  return `THE LOOK (the project's visual profile)
- Realism ${p.realism.toLowerCase()}; camera ${p.cameraLanguage.style.toLowerCase()}${p.cameraLanguage.note ? ` (${p.cameraLanguage.note})` : ''}; lenses ${p.lenses.join(', ') || 'any'}; colour ${p.colour.treatment || 'as the scene needs'}${p.colour.palette.length ? ` (${p.colour.palette.join(', ')})` : ''}; light ${p.lighting || 'as the scene needs'}; grain ${p.filmGrain.toLowerCase()}; frame ${p.aspectRatio}; motion ${p.motionIntensity.toLowerCase()}.
- Archival material: ${p.archival.toLowerCase().replace(/_/g, ' ')}; graphics: ${p.graphics.toLowerCase()}; generated video on at most about ${Math.round(p.generation.maxGeneratedVideoShare * 100)}% of the runtime${p.generation.preferStillMotion ? '; prefer an animated still to generated video' : ''}.
- Rhythm (${p.density.toLowerCase()}): an average shot of ${d.averageShotSec.min}–${d.averageShotSec.max} s, at most ${d.maxCutsPerMinute} cuts a minute.${p.notes ? `\n- Notes: ${p.notes}` : ''}`;
}

export function beatsSystemPrompt(profile: VisualStyleProfileConfig, framing: string = DEFAULT_STORYBOARD_FRAMING, withPeople = false, withSpoken = false): string {
  return `You plan the visual beats of ${filmOf(framing)} storyboard over narration that has already been recorded. A visual beat is one visual idea over a span of the narration: one block may need several beats, and one beat may span several blocks.

${NEUTRAL}

${CUTS}

For each beat, in order from the start of the narration to its end with no gap and no overlap:
- from and to: cut point ids from the brief;
- a title, its purpose, its concept, the information it communicates and its narrative purpose;
- its evidence relationship, importance (HERO for the moments the film turns on) and how complex it is to produce;
- the architecture beats and claims behind it (keys from the brief), and the continuity subjects it shows;
- three options, one per approach, each a treatment and a concept:
${VISUAL_APPROACHES.map((a) => `  ${a}: ${VISUAL_APPROACH_HELP[a]}`).join('\n')}
  Each option must be allowed by the class matrix for the words it covers.

Also propose the continuity subjects the film needs (key CS01, CS02…): the cast who appear (by cast id), anonymous figures, and recurring places, buildings, vehicles, objects, products, documents and maps — each with what must stay the same wherever it appears, and every design detail with its basis. A subject's era names when before where, as a year or a decade (for example "1998, Stockholm" or "1630s, Dutch Republic"): whether the film is drawn as of today or as of a past time is read from it.

${TAXONOMY}

${CLASSES}

${STORY}

${look(profile)}${people(withPeople)}${spoken(withSpoken)}`;
}

export function shotsSystemPrompt(profile: VisualStyleProfileConfig, framing: string = DEFAULT_STORYBOARD_FRAMING, withPeople = false, withSpoken = false): string {
  return `You plan the shots of some visual beats of ${filmOf(framing)} storyboard, over narration that has already been recorded. Each beat has one or more shots; together they tile the beat.

${NEUTRAL}

${CUTS}

For each shot give the beat key, its narration range (or silenceAt), any lead-in or tail-out by cut point, the cut reasons, its treatment (the beat's planned treatment unless the story needs another the matrix allows), and its content as structured fields: purpose, what is seen (provider-neutral, not a prompt), composition, shot type, camera, movement, environment, objects with their basis, lighting, mood, transitions, continuity notes, must show and must avoid, specific details with their basis, overlays, the uncertainty device, the claims with their roles, the subjects (role, action, interactions, likeness, speech), and for a chart, timeline, diagram or map its data requirement: items with the figure, date or place exactly as written in their own claim, never coordinates or computed numbers. You may propose a less assertive information class; code derives the class.

${CLASSES}

${RULES}

${DEVICES}

${STORY}

${look(profile)}${people(withPeople)}${spoken(withSpoken)}`;
}

export function repairSystemPrompt(profile: VisualStyleProfileConfig, framing: string = DEFAULT_STORYBOARD_FRAMING, withPeople = false, withSpoken = false): string {
  return `You repair the shots of some visual beats of ${filmOf(framing)} storyboard. Each beat comes with its shots as they are and what the checks found. Return replacement shots for each beat: the whole beat, tiling it from its first cut point to its last, with the findings fixed and nothing else made worse. A replacement is kept only when it removes blocking findings and adds none.

${NEUTRAL}

${CUTS}

${CLASSES}

${RULES}

${DEVICES}

${look(profile)}${people(withPeople)}${spoken(withSpoken)}`;
}
