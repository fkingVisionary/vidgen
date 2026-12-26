import { CAST_POSE_KEYS, STAGE_SIDES, type ChannelNarrator, type ChannelStyleGuideContent } from '@docengine/core';
import { captionsRule } from './captions.ts';
import { DANGER_WORDS } from './danger.ts';
import { clearOfCornerX } from './narrator.ts';
import { flyingKindOf, vehicleKindOf } from './places.ts';
import { largeThingOf } from './scale.ts';
import { PAIR, chartItemsOf, chartMarkOf, isSecondMember, placesOf, routeOf, stagedChart, stagedMap, unseenOf, wordsOver } from './plan.ts';
import { captionsBandOf } from './spec.ts';
import { ACTOR_HEIGHT, FLOOR_Y, LEGEND_POP, MAX_ACTORS, MAX_OVERLAP } from './rules.ts';
import type { CastIndex, CastPlan, CastPlanCharacter, ShotInput, StageWord, SubjectInput } from './types.ts';
import { anchorIsStyleOnly, cartoonWithoutGuide, cutOutExamples, flatLook, guideInEveryScene, onScreenTextOf, presenterDescribed, stagesCharts, stagesMaps, stagingRules, visualPolicy, withArticle, type StagingRules, type VisualPolicy } from '../visual-policy.ts';
import { soundSection } from '../sfx/prompt.ts';

/**
 * The choreographer's prompts (one call per storyboard section). The model
 * stages the section's shots as cut-out cartoon scenes on words already
 * spoken: it never times anything in seconds, never invents a likeness of a
 * real person, never asks for text inside a picture. Bump PROMPT_VERSION
 * whenever a prompt or the output schema changes: saved progress from
 * another version is not reused.
 */
export const CHOREOGRAPHY_PROMPT_VERSION = 'animation-choreography-2.11-2026-12-11';

/**
 * Added to the render's checkpoint version when the channel has staging rules (SW-031): its prompts, its answer
 * schema (no pops field when pops are off) and its checks before the render differ, so saved answers without them
 * are not reused. A channel without staging rules keeps CHOREOGRAPHY_PROMPT_VERSION's prompts byte for byte. 3
 * (PILOT-FIX-6, KI-649): the choreographer is told that an actor's character is a key of the cast list or a newCast
 * character of the same answer (any other key is dropped with its person), a re-staging is told the people the render
 * added and how many more it may add, and the checks before the render include the cast check. 4 (STAGE-1): never the
 * same character twice in a scene (ONE_DRAWING_RULE). 5 (KI-701): where people are drawn alone (the anchors are style
 * only), the base drawing is said to be empty-handed (EMPTY_HANDED_BASE). 6 (KI-781): the cut-out cartoon without a guide
 * names the floor of a set with several that each scene's people stand on (FLOOR_STAGING_RULE). 7 (KI-793): a character
 * is staged only in the shots of the subjects it plays (OWN_SHOTS_RULE), and the cast list says whom each also plays. 8
 * (SYS-1g, KI-714): a person sits in one seated pose all through their time in a place, or stands there throughout
 * (SEATS: each seated pose is drawn with its own chair, and code keeps the one shown longest, seated.ts). 9 (SRC-1,
 * KI-833): a shot with no person of its own the video shows takes anyone of the story only where it is a telling (an
 * absence, a legend, competing versions, a document, a source a shot naming no one presents); any other takes only
 * people who play no one (OWN_SHOTS_RULE). 10 (GROUP-1, KI-834): where a shot needs two of a group and the cast has one,
 * the choreographer stages that character twice and code draws a second member for the repeat (ONE_DRAWING_RULE); a
 * re-staging is told the second members the render drew, whom each is a second of and whom it plays. 11 (THREAT-1,
 * KI-835): a prop that is a danger to the people of the story is marked "danger", and no one not handling it stands
 * near it or calm beside it (DANGER_RULE); the cast list marks a prop its description calls a bomb or an explosive. 12
 * (STATE-1, KI-836): the cast list names a set that is a place as the story left it (its glass broken, its doors blown
 * open) as the same place as the set it was painted from, with the change (afterNote). 13 (POINT-1, KI-881): what the
 * narration points at is on stage as a thing on its word (POINTING_RULE).
 */
export const STAGING_PROMPT_VERSION = 'staging-13';

/**
 * KI-701, where people are drawn alone: a base drawing holds and carries nothing (CUT-2, and the re-check 1.3 of the ones
 * drawn before), so a shot that has someone hold, carry or use a thing asks for a pose drawn with it. Story 1's fourth
 * render showed its judge, its radio listener and its couriers in their base drawings, which then held the gavel, the
 * radio and the cases.
 */
export const EMPTY_HANDED_BASE = ', standing empty-handed (a person who holds, carries or uses something in a shot needs a pose drawn with it)';

/**
 * PILOT-FIX-6 (KI-649), a channel with staging rules: story 1's third render wrote its judges, its clerk and its
 * prosecutor under keys nobody had ("court-judge"), and code dropped them from all eight courtroom shots.
 */
export const KNOWN_CAST_RULE =
  "- AN ACTOR'S CHARACTER IS A KEY FROM THE CAST LIST, or a newCast character asked for in the same answer (the same key in both). Any other key is dropped by code and the shot loses that person: a judge, a clerk or a prosecutor written under a key nobody has is never drawn.";

/**
 * STAGE-1, a channel with staging rules: story 1's fourth render showed the same crew member twice, side by side, in 52
 * of its 107 scenes (two copies of one drawing read as clones). Code plays a repeat by another member of its group, or
 * leaves it out (stageFromChoreography). GROUP-1 (KI-834): the rule had asked for the second of a kind as a new person
 * in newCast, which the art director's plan refuses (only generic people for no subject may be added), so story 1's
 * masked man stood alone for the robbers in 15 shots. Now the choreographer stages the character twice and code draws a
 * second member of its group (secondMembersOf).
 */
export const ONE_DRAWING_RULE =
  '- NEVER THE SAME DRAWING TWICE IN A SCENE: two crew members are two characters of the cast (its "-1" and "-2"), never one character twice (two copies of one drawing read as clones). Where the shot needs two of a group and the cast has only one of them (two robbers, two depot staff), stage that character twice, each with its own place, poses and moves: code draws a second member of the group (another build, face and shade of the same clothes) and plays the second by it. Never ask newCast.characters for a person of the story (it is refused); where one of them is enough, stage one.';

/**
 * THREAT-1 (KI-835), a channel with staging rules: story 1 in full as the system staged it stood the two helicopter crews
 * idle, arms folded, a few steps from the fake bombs in the hangar, while the narration said the crews judged it too
 * dangerous to fetch the aircraft (three of four independent reviewers flagged it, two as a blocker in nine shots; the
 * owner had rejected the first scene for a robber over two calm hangar workers). Code keeps everyone not handling a
 * danger back from it, wary and facing it while it is on stage (danger.ts), the danger marked here or named so in its
 * description.
 */
export const DANGER_RULE =
  '- NO ONE IS CALM BESIDE A DANGER. A prop that is a danger to the people of the story (a bomb, one they took for a bomb, an explosive, a fire, a gas leak) has "danger": true; "danger": false where the people in that shot do not know of it (it sits unnoticed). In a shot with a danger on stage, everyone not handling it (the one who sets it down or carries it, a bomb technician, a firefighter) stands well back from it (a third of the frame or more) and looks at it warily: peering, pointing, stepping back, hands up (ask for such a pose in newCast.poses where the character lacks one); never idle, arms folded, waiting, chatting or with their back to it. Code moves anyone nearer and gives them a wary pose they have.';

/**
 * POINT-1 (KI-881), a channel with staging rules: story 1's seventh render said "And look at that billion" over robbers
 * craning up at a figure the storyboard wrote on a tag, which the channel draws no words for, so nothing on screen was
 * a billion of anything. The owner: "He says and look at that billion in the script but no cash in being shown on
 * screen at that point". What the words point at is shown as the thing itself, on its word.
 */
export const POINTING_RULE =
  '- WHAT THE WORDS POINT AT IS ON STAGE: where the narration points at something ("look at that billion", "this van", "here it is", "all that cash", "the door"), that thing is in the picture on that word, big enough to see, where the eye goes (the people look at it, the camera may punch in on it). An amount is shown as the thing counted: money as the money itself (stacked notes, sacks of cash, a full cage), never as a written figure; a crowd as people. Use a prop or a set of the cast list, or a pose of someone holding it; where the storyboard puts the thing in words (a tag, a sign, a caption), show the thing instead.';

/**
 * KI-793, a channel with staging rules: story 1's fourth render stood its newspaper reader among the robbers on the roof
 * and in the depot, among the depot staff and the bomb technicians (27 times outside the shots of the reporters it
 * plays), and two masked men in the phone analyst's office. Code drops a character of the cast from a shot whose
 * people it does not play (stageFromChoreography), and the cast check sends the shot back.
 */
export const OWN_SHOTS_RULE =
  "- EACH CHARACTER ONLY IN ITS OWN SHOTS: a character plays the subjects the cast list says (\"plays\"), and stands only in shots of those subjects; a shot's people are the characters of its subjects, and generic people it needs (a character that plays no subject, or one asked for in newCast). Never a character of another subject standing in (a reader among the robbers, a crew member as a bomb technician): code drops them and the shot loses that person. A shot with no person of its own the video shows may take anyone of the story who would be there only where it is a telling (an ABSENCE shot, a legend, competing versions, a document, or a source the shot presents where it names no one: a reader holding up what a paper reported); any other (an event or a place that names no one, a shot about someone never shown, even one whose source a reader holds up) takes only people who play no one (an extra, or one generic person asked for in newCast): a character who plays someone of the story would be taken for whoever the shot is about, and code drops them.";

/**
 * KI-728 (SW-058): how a shot about a person the video never shows is staged, as the plan brief and the shot briefs say
 * it. Story 1's fourth render showed its helicopter pilot, a private man whose face was never published, masked at the
 * controls, in the dock and in training in 22 scenes.
 */
export const NEVER_SHOWN_STAGING =
  'No character plays them, not masked, not from behind, and no one stands where viewers would take them for that person (in their seat, in the dock, at the controls): stage what they did and where (the empty dock, the helicopter in the sky, the car left behind) and the people around them.';

/**
 * KI-982: whether a call is worded for a new story: where the channel has staging rules (the words below are about
 * them), and the story files its drawings under its own tag. Story 1, a sample and every other channel are told what
 * they were told, byte for byte. NEW_STORY_SUFFIX (types.ts) stands for these words in what a render saves and keeps.
 */
export const toldAsNew = (guide: Pick<ChannelStyleGuideContent, 'profile'>, newStory: boolean | undefined): boolean =>
  !!newStory && stagingRules(guide.profile) !== null;

/**
 * KI-982, a new story: which poses need asking for. The core poses were listed as if every person had them, and story
 * 1's fourth render lost 35 staged poses. Code now adds a pose staged without being asked for (KI-978), but one that
 * is not a core pose has no words to be drawn from unless the answer gives them.
 */
export const POSE_REQUEST_RULE =
  '- POSES: a new person has only neutral. The core poses need no request. Any other pose you stage must be in the ' +
  'cast list for that person or asked for in newCast.poses with what the body and face do.';

/**
 * KI-982, a new story: nothing told the choreographer that what is in a hand stays there. By the names of the poses, in
 * up to 17 of the 79 times that someone stayed on stage across a cut in one place in story 1's fourth render, what they
 * held changed at it. The seats rule (SEATS) keeps someone seated through a place already; this one agrees with it.
 */
export const CARRY_ON_RULE =
  '- WHAT THEY HOLD STAYS WITH THEM: a person who carries on from one shot to the next in the same place keeps what ' +
  'they hold (the same pose, or another with the same thing in their hands) and stays seated if they sat, unless the ' +
  'shot says otherwise: it shows them take it, set it down or hand it over.';

/**
 * KI-982, a new story: what to do with what askedLine says of a shot. Never a new pose for a reveal: each is a paid
 * picture, and about two shots in five of story 1 were a reveal, a turn or a big beat.
 */
export const STRESS_RULE =
  '- WHAT THE SHOT ASKS OF THE CAMERA: a shot may say the camera move the storyboard asks for, the words the voice ' +
  'stresses and how it is said. Make the move with camera beats (zoom and look offset), and put a move, a pose or a ' +
  "look on a stressed word. Where the shot's purpose is a reveal or a turn, the closest framing of the shot lands on " +
  'the stressed word, and someone already on stage reacts with a pose they already have. Keep the camera calmer in ' +
  'the other shots.';

/**
 * KI-983, a new story: where a small thing lies, as the art director (BIG_THINGS_RULE), the painter of poses
 * (ON_THEIR_TABLE) and the builder (prop-tops.ts) have it. "Give only a sensible x" is not enough where the furniture
 * is a prop: by its y the builder tells a thing on the table from one on the floor before it. And a man writing at a
 * table is one drawing with it: a letter staged beside him lay on the floor, and a table beside him was a second one.
 */
export const TABLES_RULE =
  '- WHAT LIES ON A TABLE: a small thing rests on a table, a desk, a counter, a safe, a chest, a display case, a bed, ' +
  "a crate or a barrel, painted in the set or standing there as a prop. Give it that one's x and a y at the height of " +
  'its top, well above the floor line: code lays it on top. One whose y is at the floor line lies on the floor. A ' +
  'person who sits or works at a table is drawn together with that table: say in their pose what lies on it, and ' +
  'stage neither a table prop beside them nor a second copy of what is on it.';

/** Whom a character of the cast list plays (KI-793): its subject, then the others it also plays. */
function playsNote(c: Pick<CastPlanCharacter, 'subjectKey' | 'alsoPlays'>): string {
  const also = (c.alsoPlays ?? []).filter((k) => k !== c.subjectKey);
  if (c.subjectKey) return also.length ? ` (plays ${c.subjectKey}; also ${also.join(', ')})` : ` (plays ${c.subjectKey})`;
  return also.length ? ` (plays ${also.join(', ')})` : '';
}

/** The people a render added before a re-staging (PILOT-FIX-6), and how many more it may add. */
export interface BriefExtras {
  added: readonly CastPlanCharacter[];
  left: number;
  limit: number;
}

/**
 * How the stage translates film language, taught by examples: the cut-out
 * period cartoon's own (the guide acts it out), else neutral ones for a guide
 * in every scene, else the cut-out cartoon's own devices acted by the shot's
 * people (the flat look without a stand-in), else neutral ones with no
 * stand-in.
 */
function translation(v: VisualPolicy, s: StagingRules | null = null): string {
  if (s && cartoonWithoutGuide(v)) return stagedTranslation(s);
  if (cutOutExamples(v)) return `TRANSLATE each shot into characters acting it out in a set, the way a comedic history cartoon would. A page of a 1637 text → the guide holds up a small paper and squints, a pop names it; hands passing a board → two characters at the table, one hands a small board to the other; an empty canal at night → the guide stands on the quay, shivering, "?" pops; a legend → the guide shrugs under a "${LEGEND_POP}" pop.`;
  const way = `TRANSLATE each shot into characters acting it out in a set, the way ${withArticle(v.medium)} would.`;
  if (guideInEveryScene(v)) return `${way} A page of an old text → the guide holds up a small paper and reads it; hands passing an object → two characters, one hands it to the other; an empty street at night → the guide stands in it and looks around; a legend → the guide tells it with a doubtful shrug.`;
  if (cartoonWithoutGuide(v))
    return `TRANSLATE each shot into characters acting it out in a set, the way a comedic cut-out cartoon would. A crowd that cannot stop dancing → three dancers mid-step, arms flung up, dazed faces, hopping on the beat; a musician → drawn sawing at his fiddle, one foot tapping; a sale going wrong → the auctioneer raises his hammer, then the same man in tears; a page of an old text → a character of the shot holds up a small paper and squints at it, a pop names it; hands passing an object → two characters, one hands it to the other; a thought or a wish → a thought bubble holding the thing, over the head of the person who thinks it (code draws its tail to them; never a bubble in a scene with nobody: there a pop alone); someone asleep or waiting → "z z z" pops; a price or a comparison → the two things side by side (a balance scale between them when the cast has one), a big "!!" on the heavy one; a lone object → it rests on a table or the floor of the set at its real size, or alone on an INSERT CARD with a pop naming it; an empty street at night → the street itself, the camera moving across it, "?" pops; a legend → its figures act it out under a "${LEGEND_POP}" pop.`;
  return `${way} A page of an old text → a character of the shot holds up a small paper and reads it; hands passing an object → two characters, one hands it to the other; an empty street at night → the street itself, the camera moving slowly across it; a legend → its figures act it out while the narration carries the doubt.`;
}

/**
 * The cut-out cartoon without a guide under the channel's staging rules (SW-031): with people in every shot, an
 * absence, a legend, a record or a lone object is told through the story's people; with pops off, nothing is told
 * with words on the picture (a bubble holds a drawn thing, never words).
 */
function stagedTranslation(s: StagingRules): string {
  const parts = [
    'A crowd that cannot stop dancing → three dancers mid-step, arms flung up, dazed faces, hopping on the beat',
    'a musician → drawn sawing at his fiddle, one foot tapping',
    'a sale going wrong → the auctioneer raises his hammer, then the same man in tears',
    `a page of an old text → a character of the shot (a clerk, a reader) holds up a small paper and squints at it${s.pops ? ', a pop names it' : ''}`,
    'hands passing an object → two characters, one hands it to the other',
    s.pops
      ? 'a thought or a wish → a thought bubble holding the thing, over the head of the person who thinks it (code draws its tail to them)'
      : 'a thought or a wish → a thought bubble holding the thing itself (a drawn prop, never words), over the head of the person who thinks it (code draws its tail to them)',
    s.pops ? 'someone asleep or waiting → "z z z" pops' : 'someone asleep or waiting → eyes shut, head drooping, a slow nod',
    `a price or a comparison → the two things side by side (a balance scale between them when the cast has one), ${s.pops ? 'a big "!!" on the heavy one' : 'the people weighing them, the heavy one sinking'}`,
    s.people
      ? 'a lone object → held up, handed over or stared at by the people of the shot, or resting on the floor or a table in front of them at its real size'
      : `a lone object → it rests on a table or the floor of the set at its real size, or alone on an INSERT CARD${s.pops ? ' with a pop naming it' : ''}`,
    s.people
      ? 'something missing, an empty place or nobody recorded (ABSENCE) → the people around the gap: townsfolk staring at the shoes left at a shrine, a clerk turning the pages of a ledger and finding nothing'
      : `an empty street at night → the street itself, the camera moving across it${s.pops ? ', "?" pops' : ''}`,
    s.people
      ? `a legend or a later tale → a teller (a pamphlet seller, a storyteller) telling it to a few wide-eyed listeners${s.pops ? ` under a "${LEGEND_POP}" pop` : ''}`
      : `a legend → its figures act it out${s.pops ? ` under a "${LEGEND_POP}" pop` : ' while the narration carries the doubt'}`,
    ...(s.people ? ['a record, a report or a finding → the event it tells of, acted by the story\'s own people where it happened (the narrator says who reported it; a reader or a clerk only when the shot is about the reading itself)'] : []),
  ];
  return `TRANSLATE each shot into characters acting it out in a set, the way a comedic cut-out cartoon would. ${parts.join('; ')}.`;
}

/**
 * The flat look without a stand-in: every person is drawn doing what the shot
 * says (a pose and a face per action, painted by the pose painter), and a lone
 * object may be shown on an insert card. Empty for every other policy.
 */
function liveliness(v: VisualPolicy, s: StagingRules | null = null): string {
  if (!cartoonWithoutGuide(v)) return '';
  if (s?.people)
    return `
- EVERY PERSON ACTS: nobody stands facing the viewer in the base drawing while the narration says they dance, play, shout, sleep or weep. Give each actor a pose for what they do in this shot, with the face that goes with it (newCast.poses, e.g. pose "dancing": "mid-dance, one knee up, both arms flung in the air, a dazed open-mouthed face"; pose "telling": "one arm flung wide, mouth open mid-tale, eyebrows raised"), and change the pose when the action changes. A pose is one person: a held instrument, tool or paper is drawn into it.
- NO INSERT CARDS: every shot has its people; a lone object is shown in their hands or in front of them, never alone on a card.`;
  return `
- EVERY PERSON ACTS: nobody stands facing the viewer in the base drawing while the narration says they dance, play, shout, sleep or weep. Give each actor a pose for what they do in this shot, with the face that goes with it (newCast.poses, e.g. pose "dancing": "mid-dance, one knee up, both arms flung in the air, a dazed open-mouthed face"; pose "weeping": "shoulders slumped, both hands over the face, big tears flying"), and change the pose when the action changes. A pose is one person: a held instrument, tool or paper is drawn into it.
- THE INSERT CARD: a shot about ONE object and nobody (a bulb, a shoe, a coin) may be an insert card: set null, no actors, that one prop at x 0.5 with placement "rests", and a pop naming it; code draws the sunburst behind it and shows the object large. Never an empty card, never two objects on one, and never for a shot that has people.`;
}

/**
 * What the hand-directed cut of story 1 kept that render 4 did not (CUT-2, SW-052). Code holds the same lines where it
 * can (places.ts: vehicles, spots; the drawing QA: seats), so a shot that misses one is corrected, not re-staged.
 */
export const DIRECTOR_RULES = [
  '- ONLY WHO IS THERE: a person is on stage only when they are there at that moment of the story: a crime done in secret has no onlookers (the staff, the guards and the police come after it), and a moment told again shows the same people as the first time.',
  '- THE STORY\'S OWN PEOPLE: the people a shot is about are the ones on stage, the story\'s protagonists in the shots about them; a passer-by, a reader or an official never stands in for them.',
  '- SAME PLACE, SAME SPOTS: whoever was in a place keeps their spot (their x) every time the story is there, and each role is always played by the same person (the same member of a group).',
  '- SEATS: a person sits only on a seat: a pose that sits names the chair, stool or bench it sits on (it is drawn with them), or stands. Each seated pose is drawn with its own chair, so a person sits in ONE seated pose for their whole time in a place, or stands there throughout: never stand them up, sit them down or change their seated pose while the story is in that place (code keeps the pose shown longest).',
  '- VEHICLES WHERE THEY CAN BE: a vehicle stands only outdoors or where one is kept (a hangar, a garage, a yard, a road, a roof), never inside a room; a set that has a vehicle painted in it needs no prop of it; and a vehicle prop is the one vehicle its name says (the robbers\' helicopter is never the police\'s).',
].join('\n');

/** Who stands on the stage: a character in every scene (the guide stands in), or only the people the shot shows. */
function onStage(v: VisualPolicy, narrator: ChannelNarrator | null, s: StagingRules | null = null): string {
  if (s?.people && !guideInEveryScene(v))
    return `- PEOPLE IN EVERY SHOT: every shot shows at least one person of the story on stage for most of the shot, doing what the narration says: never an empty set. An ABSENCE shot (the record shows nobody, or something is missing) is told through the people around it: onlookers who stare at what is left or what is missing, never anyone doing what the record does not show. A legend or a later tale is told by a teller to listeners (a pamphlet seller to a small crowd); a record, a report or a finding is told through the event it tells of, by the story's own people where it happened, never a reader or an official standing in for the source. Use the shot's subjects; a shot with none takes the story's people from the cast (a townsperson, a clerk, a teller and listeners). Never add a stand-in for a real person who cannot be shown.
${DIRECTOR_RULES}${presenterLine(v, narrator)}`;
  if (guideInEveryScene(v)) return `- A CHARACTER IN EVERY SCENE: at least one character on stage, acting on the words. When the shot's record shows nobody (ABSENCE) or only real people who cannot be shown, the GUIDE (the FICTION character of the cast) stands in and reacts; real people of the record are never added to an ABSENCE shot.${presenterLine(v, narrator)}`;
  return `- WHO IS ON STAGE: the people the shot shows, acting on the words. When the shot's record shows nobody (ABSENCE) or only real people who cannot be shown, stage the place and its objects (a prop, a camera move across the set): never add a stand-in character, and an ABSENCE shot has no actors at all.${presenterLine(v, narrator)}`;
}

/**
 * The channel's presenter, named and described: never in these scenes, nor anything that looks like it (History &
 * Economics has none). With a narrator on screen (the profile's visual.narrator) the renderer draws it small in the
 * bottom-left corner, so the left fifth of the frame is kept free below the shoulders (narrator.ts clears it anyway).
 */
const presenterLine = (v: VisualPolicy, narrator: ChannelNarrator | null): string => {
  if (!v.presenter) return '';
  if (!narrator) return ` The channel's presenter, ${presenterDescribed(v.presenter)}, never appears in these scenes, nor any character, pose or prop that looks like it: it has its own segments.`;
  return ` The channel's presenter, ${presenterDescribed(v.presenter)}, never appears in these scenes as a character, nor any character, pose or prop that looks like it: the renderer draws it small in the bottom-left corner as the narrator, so keep the left fifth of the frame below the shoulders free: people, props and text stand right of x ${clearOfCornerX(narrator).toFixed(2)} (code moves them if not).`;
};

/**
 * What a scene is made of: the cut-out cartoon's devices (little hops, comic
 * pops, a sunburst for a title beat), or an illustrated stage's, which acts
 * calmly (its renderer draws no hops, bounces or squash).
 */
function sceneParts(v: VisualPolicy, s: StagingRules | null = null): string {
  if (s && cartoonWithoutGuide(v))
    return `- A scene is a set (ALWAYS a background from the cast: never a bare plain colour${s.people ? '' : '; the only scene without one is the insert card for a lone object'}), actors (a character from the cast library with a pose timeline, an entrance and exit, ranges of words they act out, little hops), props on keyframed paths (thrown, dropped, handed over)${s.pops ? ', comic pops ("!", "?", "!!", "z z z", a date, a two-word label)' : ''}, simple shapes (a plank, a thought bubble${s.pops ? '' : ' holding a drawn thing'}) and camera beats (punch-ins, pans, cuts back out).`;
  if (cartoonWithoutGuide(v)) return `- A scene is a set (ALWAYS a background from the cast: never a bare plain colour; the only scene without one is the insert card for a lone object), actors (a character from the cast library with a pose timeline, an entrance and exit, ranges of words they act out, little hops), props on keyframed paths (thrown, dropped, handed over), comic pops ("!", "?", "!!", "z z z", a date, a two-word label), simple shapes (a plank, a thought bubble) and camera beats (punch-ins, pans, cuts back out).`;
  if (flatLook(v)) return `- A scene is a set (ALWAYS a background from the cast: never a bare plain colour; a sunburst pattern only for a title beat), actors (a character from the cast library with a pose timeline, an entrance and exit, ranges of words they act out, little hops), props on keyframed paths (thrown, dropped, handed over), comic pops ("!", "?", a date, a two-word label), simple shapes (a plank, a thought bubble) and camera beats (punch-ins, pans, cuts back out).`;
  return `- A scene is a set (ALWAYS a background from the cast: never a bare plain colour, never a pattern), actors (a character from the cast library with a pose timeline, an entrance and exit, ranges of words they act out), props on keyframed paths (carried, set down, handed over, dropped), pops ("!", "?", a date, a two-word label), simple shapes (a plank, a thought bubble) and camera beats (slow pushes in, pans, cuts back out). The stage acts calmly, never like a cartoon: leave hops empty and add no slapstick; a figure changes pose, an object moves, the camera moves.`;
}

/** The choreographer's system prompt: the channel (identity.descriptor), its look and its visual policy from the guide version's profile, the stage's rules and the channel's own, and (a channel with sound effects only) the sound of each scene. */
export function choreographySystemPrompt(guide: ChannelStyleGuideContent, newStory = false): string {
  const rules = guide.rules.map((r) => `- [${r.area}] ${r.text}`).join('\n');
  const v = visualPolicy(guide.profile);
  const s = stagingRules(guide.profile);
  // `newStory` (KI-982): with a new story's own rules, where the channel has staging rules (toldAsNew).
  if (s) return stagedSystemPrompt(guide, v, s, rules, newStory);
  return `You are the choreographer of ${withArticle(v.descriptor)}: you stage storyboard shots as ${flatLook(v) ? 'comic' : 'illustrated'} scenes in which the characters ACT ON THE NARRATION.

THE LOOK
${guide.visualStyle.promptFragment}. Banned looks: ${guide.visualStyle.bannedLooks.join(', ') || 'none'}.

THE STAGE
${sceneParts(v)}
- Positions are fractions of the frame: x 0 (left) … 1 (right), y 0 (top) … 1 (bottom). An actor's x is where its feet stand; all actors stand on one floor line (y ${FLOOR_Y}). Camera zoom 1 (whole set) … 1.6, x/y the look offset (small, −0.2 … 0.2).
- STAGING RULES (code enforces them): characters are ${ACTOR_HEIGHT.min}–${ACTOR_HEIGHT.max} of the frame tall and the same height (±${ACTOR_HEIGHT.spread * 100}%) unless sizeGag is true (a child${flatLook(v) ? ' or a deliberate size joke' : ''}); at most ${MAX_ACTORS} actors in a scene; space them so no two overlap by more than ${MAX_OVERLAP * 100}% (about 0.2 apart in x); sprites face right, so set flip true on an actor who must face left toward the action.
- THIS IS ${flatLook(v) ? 'A CARTOON' : 'AN ILLUSTRATED STAGE'}, NOT A FILM. The storyboard was written in film language (macro, close-up, over-the-shoulder, hands, a page of text, an empty street, a painting). Never try to film that: ${translation(v)}
${onStage(v, guide.profile.visual.narrator ?? null)}${liveliness(v)}
- NO WORDS ON THE PICTURE${guide.pacing.onScreenText === 'words' ? ' EXCEPT SHORT POPS: pops are two to four words, never a paragraph' : guide.pacing.onScreenText === 'marks' ? ' EXCEPT "!" OR "?" POPS' : ': leave pops empty (the captions carry the narration; floating labels look cheap)'}. NO CARDS: never use shapes as panels, pages, cards, screens, lines or backgrounds${guide.pacing.onScreenText === 'words' ? '; a thought bubble no bigger than a fifth of the frame may hold a pop or a prop' : '; leave shapes empty unless a thought bubble holds a prop'}. Tell the story with what the characters DO: poses, reactions, props, entrances, camera beats.
- PROPS OBEY GRAVITY. Every prop has a placement: "rests" (it stands on a table, counter, shelf or the floor: code puts it on the surface under its x, so give only a sensible x) or "moves" (thrown, dropped, slid, tossed: its path is yours, and where it stops inside the frame code lands it on a surface; it may also fly out of the frame). Nothing hangs in the air.
- A HELD OBJECT IS A POSE, NEVER A PROP: ${cutOutExamples(v) ? 'a character holding a pipe, a paper, a coin purse or a slate is a pose of that character drawn holding it (newCast.poses, e.g. pose "holding-pipe": "holding a long clay pipe in one hand")' : 'a character holding a cup, a letter, a lamp or a tool is a pose of that character drawn holding it (newCast.poses, e.g. pose "holding-letter": "holding a folded letter in one hand")'}. Never put a prop next to a hand to fake holding it.
- Props are the art director's objects at their planned size (code sets the size); never a window, door, wall or any part of a place (that is the set), never a full-frame picture.
- Every time is a WORD ID from the brief ("w12": when that word is heard). Never write seconds or milliseconds. Use only word ids listed for that shot.
- Something must move at least every ${(guide.pacing.maxStaticHoldMs / 1000).toFixed(1)} s: a pose change, ${flatLook(v) ? 'a hop, ' : ''}a prop move, a pop or a camera beat. Put the action on the words that carry it (the price on the price, the crash on "collapsed").
- Sides for entrances and exits: ${STAGE_SIDES.join(', ')}.

THE CAST
- The art director has cast this video: use ONLY the characters, props and sets of the CAST FOR THIS VIDEO list (by key). The pose "neutral" is every character's base drawing; core poses: ${CAST_POSE_KEYS.join(', ')}.
- In newCast ask only for POSES of those characters you need (each is a paid picture). Leave newCast.characters, props and sets empty unless the brief says there is no cast plan; then a character must be ONE person with a costume and features (never a group: cast each person).
- Every picture is drawn without any text: never ask for writing, letters, numbers, signs or labels inside a character, prop or set. Words on screen are pops (or the captions), added in the edit.

THE RULES OF EVIDENCE
- A REAL person (a storyboard subject marked REAL PERSON) is never given a likeness: only a character of basis REAL_LABELLED, drawn as a generic ${v.periodCostume ? 'period ' : ''}figure ("genericFigure", which must not name them), and shown with a name label. Real groups and roles (a crowd of buyers, a notary) are GENERIC figures.
- A FICTION subject (a composite${guideInEveryScene(v) ? ", the viewer's stand-in" : ''}) is a FICTION character. Fiction never interacts with real people: it may observe them or stand near, never speak to, touch, hand anything to or trade with them.
- An ABSENCE shot shows no people at all: stage the place, objects and pops only.
- A shot marked DOCUMENT is a character holding up or reading a paper: a POSE drawn holding it (e.g. pose "holding-paper": "holding a small sheet of paper up in both hands, reading it"), never a loose sheet in the air and never a real archival record; code labels it "Illustration".
- Respect each shot's must-show and must-avoid lists, its mood and its information class. Never add a fact the narration does not say.

THE CHANNEL'S RULES
${rules || '- (none yet)'}

${soundSection(guide)}Return one scene per shot given (shotKey as given), and the newCast items the scenes use.`;
}

/**
 * PILOT-FIX-5a, the cut-out cartoon without a guide: a vehicle or another large object (LARGE in the cast) at its real
 * size, on the floor behind or beside the people. A render under such a guide records SCALE_PROMPT_SUFFIX.
 */
export const LARGE_STAGING_RULE =
  '- A VEHICLE OR A LARGE OBJECT (marked LARGE in the cast) stands on the floor or the ground at its real size (a car comes up to an adult\'s chest or shoulder): give it placement "rests", or "moves" along the floor (never an arc), and an x behind or beside the people, never in front of a face. Nobody holds, carries or throws it; code sets it on the floor, behind the actors.';

/**
 * KI-802 (SW-066), the cut-out cartoon without a guide: the one thing that leaves the ground. Every prop obeys gravity
 * and nothing travels through the air, so no aircraft was ever staged in flight, and the shots whose direction is "the
 * helicopter in the sky" came out as a place with nobody in it. An aircraft (FLIES in the cast) in the air has its own
 * placement; code decides where it can fly (flight.ts: a set whose picture shows open sky), sizes it, turns it nose
 * first and keeps it in the picture. A render under such a guide records SCALE_PROMPT_SUFFIX.
 */
export const FLIGHT_STAGING_RULE =
  '- THE ONE THING THAT FLIES IS AN AIRCRAFT (marked FLIES in the cast: a helicopter, an aeroplane, an airship, a hot-air balloon). It is the one exception to the rules above that nothing hangs in the air or travels through it and that a LARGE object stays on the ground. When the shot shows it in the air, give it placement "flies" and its path as keys across the sky: each y between 0.05 (high) and 0.3 (low over the roofs), its x from beyond one edge of the frame (-0.2) to beyond the other (1.2), or to a stop in the sky where it hovers (a helicopter, an airship or a balloon may hover; an aeroplane always flies through). A first or a last key on the ground (y 0.85) is a take-off or a landing there. It flies only over a place under the open sky (a roof, a yard, a street, a field, the sea), never inside a room, and never where the set already has that aircraft painted in. One that stays on the ground for the whole shot has placement "rests", as any vehicle. Code sizes it, flies it nose first behind the people and shows the whole place while it is in the air. A shot of an aircraft in flight needs nobody on the ground: its people are aboard. No other prop ever has placement "flies".';

/**
 * KI-781, the cut-out cartoon without a guide: a set drawn with several floors (story 1's depot cut open, its cash cages
 * upstairs and its vault in the basement) has each scene's people on one of them, named by the staging; code stands
 * them on it (floors.ts). Named in every scene of such a set, so that no scene is left to a "main" floor the staging
 * and the set's reading might not agree on.
 */
export const FLOOR_STAGING_RULE =
  '- A SET WITH SEVERAL FLOORS (a building drawn cut open with an upper floor or a basement, a courtroom with a raised bench, a hall with a stage, as its description says): in each scene its people stand on ONE of them. Name it in the scene\'s "floor" in a few words, by where it is and what is there as the set\'s description says ("the upper floor with the cash cages", "the underground vault", "the counting centre", "the judge\'s raised bench"), in every scene in that set, and stage the people on the floor line as always: code stands them on that floor at its size, and a scene on another floor of the set is another place. Leave floor null in a set with one floor.';

/**
 * PILOT-FIX-5a, a channel that stages its maps (stagesMaps): a map shot is a scene in its painted map set with its
 * people, never a schematic. A render under such a guide records STAGED_MAPS_SUFFIX.
 */
export const MAP_STAGING_RULE =
  '- A MAP SHOT (marked MAP) IS A SCENE: stage it in its map set (a painted cartoon map of the area seen from above, with nothing written on it) with the shot\'s people in front of it, pointing out the places in the order the narration names them (a pointing pose, a look, a camera pan or punch-in from one place to the next). Never pins, arrows, route lines or labels: the narration names the places.';

/**
 * PILOT-FIX-6 (KI-646), a channel that stages its charts and timelines (stagesCharts): a chart, an infographic, a
 * diagram or a timeline shot is a scene in its set with its people acting out what it says, never the chart or
 * timeline template's heading, labels, figures and dates. A render under such a guide records STAGED_CHARTS_SUFFIX.
 */
export const CHART_STAGING_RULE =
  "- A CHART OR TIMELINE SHOT (marked CHART or TIMELINE) IS A SCENE: stage it in its set with the shot's people acting out what it shows, in the order the narration says it: more and less (a tall pile beside a short one, one person weighed down and another empty-handed), up and down (a proud stretch, then a slump), before and after (the same people as things change), a cause and its effect. Never bars, axes, a board, a screen, figures, dates or labels: the narration says the figures and the dates.";

/**
 * The system prompt of a channel with staging rules (SW-031): the same stage, with people in every shot, no words on
 * the picture where pops are off (the answer has no pops field) and props on the floor or a table where the channel
 * grounds them. A channel without staging rules never reaches here: its prompt is choreographySystemPrompt's own.
 */
function stagedSystemPrompt(guide: ChannelStyleGuideContent, v: VisualPolicy, s: StagingRules, rules: string, newStory: boolean): string {
  const mode = onScreenTextOf(guide);
  // Where the channel's look burns captions over the picture, where they are (KI-739; the render records CAPTIONS_STAGING_SUFFIX).
  const band = captionsBandOf(guide);
  const words = !s.pops
    ? '- NO WORDS ON THE PICTURE: the answer has no pops, and nothing you stage may carry words: no label, date, banner, sign, "?" or "!", and no words in a thought or speech bubble (the captions carry the narration; floating words look cheap). NO CARDS: never use shapes as panels, pages, cards, screens, lines or backgrounds; a thought bubble may hold a drawn prop, never words.'
    : `- NO WORDS ON THE PICTURE${mode === 'words' ? ' EXCEPT SHORT POPS: pops are two to four words, never a paragraph' : mode === 'marks' ? ' EXCEPT "!" OR "?" POPS' : ': leave pops empty (the captions carry the narration; floating labels look cheap)'}. NO CARDS: never use shapes as panels, pages, cards, screens, lines or backgrounds${mode === 'words' ? '; a thought bubble no bigger than a fifth of the frame may hold a pop or a prop' : '; leave shapes empty unless a thought bubble holds a prop'}.`;
  const gravity = s.grounded
    ? '- PROPS OBEY GRAVITY. Every prop has a placement: "rests" (it stands on the floor, the ground or a table top: code puts it on the floor or the table under its x, so give only a sensible x; never on a wall, a window sill, a ledge or a high shelf) or "moves" (thrown, dropped, slid, tossed: its path is yours, and where it stops inside the frame code lands it on the floor or a table; it may also fly out of the frame). Nothing hangs in the air, and nothing sits on a window or a wall.'
    : '- PROPS OBEY GRAVITY. Every prop has a placement: "rests" (it stands on a table, counter, shelf or the floor: code puts it on the surface under its x, so give only a sensible x) or "moves" (thrown, dropped, slid, tossed: its path is yours, and where it stops inside the frame code lands it on a surface; it may also fly out of the frame). Nothing hangs in the air.';
  const absence = s.people
    ? '- An ABSENCE shot shows the people around the absence (onlookers, the townsfolk, a clerk), never anyone doing what the record does not show.'
    : `- An ABSENCE shot shows no people at all: stage the place, objects${s.pops ? ' and pops' : ''} only.`;
  return `You are the choreographer of ${withArticle(v.descriptor)}: you stage storyboard shots as ${flatLook(v) ? 'comic' : 'illustrated'} scenes in which the characters ACT ON THE NARRATION.

THE LOOK
${guide.visualStyle.promptFragment}. Banned looks: ${guide.visualStyle.bannedLooks.join(', ') || 'none'}.

THE STAGE
${sceneParts(v, s)}
- Positions are fractions of the frame: x 0 (left) … 1 (right), y 0 (top) … 1 (bottom). An actor's x is where its feet stand; all actors stand on one floor line (y ${FLOOR_Y}). Camera zoom 1 (whole set) … 1.6, x/y the look offset (small, −0.2 … 0.2).
- STAGING RULES (code enforces them): characters are ${ACTOR_HEIGHT.min}–${ACTOR_HEIGHT.max} of the frame tall and the same height (±${ACTOR_HEIGHT.spread * 100}%) unless sizeGag is true (a child${flatLook(v) ? ' or a deliberate size joke' : ''}); at most ${MAX_ACTORS} actors in a scene; space them so no two overlap by more than ${MAX_OVERLAP * 100}% (about 0.2 apart in x); sprites face right, so set flip true on an actor who must face left toward the action.
- THIS IS ${flatLook(v) ? 'A CARTOON' : 'AN ILLUSTRATED STAGE'}, NOT A FILM. The storyboard was written in film language (macro, close-up, over-the-shoulder, hands, a page of text, an empty street, a painting). Never try to film that: ${translation(v, s)}
${onStage(v, guide.profile.visual.narrator ?? null, s)}${liveliness(v, s)}
${words} Tell the story with what the characters DO: poses, reactions, props, entrances, camera beats.
${gravity}${s.grounded ? `
- NOTHING TRAVELS THROUGH THE AIR: a car, a cart, a box or a bag on the move goes along the floor or the ground (a straight path at floor level, its bottom on the floor line y ${FLOOR_Y}: code sets it on the floor), or is carried in a pose; only a thrown or tossed object arcs (give it an arc). Code leaves out a prop that would cross the frame in mid-air.` : ''}${band ? `
${captionsRule(band)}` : ''}
- A HELD OBJECT IS A POSE, NEVER A PROP: a character holding a cup, a letter, a lamp or a tool is a pose of that character drawn holding it (newCast.poses, e.g. pose "holding-letter": "holding a folded letter in one hand"). Never put a prop next to a hand to fake holding it.
- COUNT AS THE NARRATION DOES: show as many of an object as the words say (two boxes are two, never four), and an object a person holds in their pose is never also a prop in that shot.${s.grounded ? ' An object set down stays where it was put: in the next shots in the same set it rests at the same x until someone picks it up (code keeps a resting prop at its spot from shot to shot in one place).' : ''}${mode === 'none' ? `
- A TRANSITION SHOT IS A TURN IN THE STORY, NEVER A CARD: stage it in the set of the shot before it, with the people of that scene doing the turn (a freeze mid-step, a double take, walking backwards for a rewind, a glance at the clock), and let the camera carry it (a quick pan, a punch-in, a slow push).` : ''}
- Props are the art director's objects at their planned size (code sets the size); never a window, door, wall or any part of a place (that is the set), never a full-frame picture.${cartoonWithoutGuide(v) ? `
${LARGE_STAGING_RULE}
${FLIGHT_STAGING_RULE}
${FLOOR_STAGING_RULE}` : ''}${stagesMaps(guide) ? `
${MAP_STAGING_RULE}` : ''}${stagesCharts(guide) ? `
${CHART_STAGING_RULE}` : ''}
- Every time is a WORD ID from the brief ("w12": when that word is heard). Never write seconds or milliseconds. Use only word ids listed for that shot.
- Something must move at least every ${(guide.pacing.maxStaticHoldMs / 1000).toFixed(1)} s: a pose change, ${flatLook(v) ? 'a hop, ' : ''}a prop move${s.pops ? ', a pop' : ''} or a camera beat. Put the action on the words that carry it (the price on the price, the crash on "collapsed").${newStory ? `
${STRESS_RULE}
${CARRY_ON_RULE}
${TABLES_RULE}` : ''}
- Sides for entrances and exits: ${STAGE_SIDES.join(', ')}.

THE CAST
- The art director has cast this video: use ONLY the characters, props and sets of the CAST FOR THIS VIDEO list (by key). The pose "neutral" is every character's base drawing${anchorIsStyleOnly(v) ? EMPTY_HANDED_BASE : ''}; core poses: ${CAST_POSE_KEYS.join(', ')}.${newStory ? `
${POSE_REQUEST_RULE}` : ''}
${KNOWN_CAST_RULE}
${ONE_DRAWING_RULE}
${OWN_SHOTS_RULE}
${DANGER_RULE}
${POINTING_RULE}
- In newCast ask only for POSES of those characters you need (each is a paid picture). Leave newCast.characters, props and sets empty unless the brief says there is no cast plan${s.people ? '; the one exception: a shot that needs a person the cast lacks (a teller, an onlooker, a clerk) may ask for ONE such person in newCast.characters (subjectKey null, basis GENERIC, one person with a costume and features, never a real person\'s likeness)' : ''}; then a character must be ONE person with a costume and features (never a group: cast each person).
- Every picture is drawn without any text: never ask for writing, letters, numbers, signs or labels inside a character, prop or set. ${s.pops ? 'Words on screen are pops (or the captions), added in the edit.' : 'The only words on screen are the captions.'}

THE RULES OF EVIDENCE
- A REAL person (a storyboard subject marked REAL PERSON) is never given a likeness: only a character of basis REAL_LABELLED, drawn as a generic ${v.periodCostume ? 'period ' : ''}figure ("genericFigure", which must not name them), and shown with a name label. Real groups and roles (a crowd of buyers, a notary) are GENERIC figures.
- A FICTION subject (a composite${guideInEveryScene(v) ? ", the viewer's stand-in" : ''}) is a FICTION character. Fiction never interacts with real people: it may observe them or stand near, never speak to, touch, hand anything to or trade with them.
${absence}
- A shot marked DOCUMENT is a character holding up or reading a paper: a POSE drawn holding it (e.g. pose "holding-paper": "holding a small sheet of paper up in both hands, reading it"), never a loose sheet in the air and never a real archival record; code labels it "Illustration".
- Respect each shot's must-show and must-avoid lists, its mood and its information class. Never add a fact the narration does not say.

THE CHANNEL'S RULES
${rules || '- (none yet)'}

${soundSection(guide)}Return one scene per shot given (shotKey as given), and the newCast items the scenes use.`;
}

const line = (label: string, value: string | null | undefined) => (value?.trim() ? `${label}: ${value.trim()}` : null);

/**
 * How much of a set's description the brief gives (KI-781): enough to say its floors. Story 1's depot cut open lost its
 * underground vault to a cut at 160 characters, after its cages and its counting centre.
 */
export const SET_BRIEF_CHARS = 320;

/**
 * What the brief says of a set made without a vehicle the story casts (KI-803, set-vehicles.ts): the vehicle is not
 * in that picture, so the choreographer stages the prop in every shot of the set that has it there. Nothing of a set
 * that is as its picture shows it.
 */
export function ownVehiclesNote(plan: Pick<CastPlan, 'props'>, set: CastPlan['sets'][number]): string {
  const props = plan.props.filter((p) => set.own?.includes(p.key));
  if (!props.length) return '';
  const things = [...new Set(props.map((p) => largeThingOf(p.name, p.description) ?? vehicleKindOf(p.name, p.description) ?? 'vehicle'))];
  const many = props.length > 1;
  return ` — NOT IN THIS PICTURE: the story's ${things.join(' and ')} (prop${many ? 's' : ''} ${props.map((p) => p.key).join(', ')}). Stage ${many ? 'each of them' : 'the prop'} in every shot of this set that has it there: standing, arriving or leaving`;
}

/**
 * A set that is a place as the story left it (KI-836, state.ts): its words are cut in the brief, and what changed is
 * at their end, so the brief says it again with the place it is a later picture of.
 */
export function afterNote(set: CastPlan['sets'][number]): string {
  if (!set.after) return '';
  return ` — THE SAME PLACE AS set ${set.after.of}, AS THE STORY LEFT IT: ${set.after.change}. Its people stand where they stood there; stage it as it is now`;
}

/**
 * The art director's cast as the brief lists it (the choreographer stages with it only). A re-staging where the
 * choreographer may add people (`extras`, PILOT-FIX-6) also lists the people the render added before it, by key, and
 * how many more it may add: without them a re-staging could only ask again for a clerk it already had, under a new
 * key, counted again. A person the video never shows (KI-728, SW-058) is listed as such, with what a shot about them
 * shows instead.
 */
export function planBrief(plan: CastPlan, cast: CastIndex, extras: BriefExtras | null = null): string {
  const poses = (key: string) => cast.characters.find((c) => c.key === key)?.poses ?? [];
  return [
    `CAST FOR THIS VIDEO (the art director's plan; period: ${plan.period})`,
    ...plan.characters.map((c) => `- character ${c.key} — ${c.name}${playsNote(c)} [${c.basis}${c.basis === 'REAL_LABELLED' ? ', name label' : ''}]: ${c.costume}; ${c.features}; poses: neutral${poses(c.key).length ? `, ${poses(c.key).join(', ')}` : ''}${c.reuse ? '' : ' (new: ask for other poses in newCast.poses)'}`),
    ...(extras?.added ?? []).map((c) =>
      isSecondMember(c)
        ? `- character ${c.key} — ${c.name}${playsNote(c)} [${c.basis}]: ${c.costume}; ${c.features}; poses: neutral (a second member drawn in this video for ${c.group!.slice(PAIR.length)}: where a shot needs two of them, stage both keys, never one twice)`
        : `- character ${c.key} — ${c.name} [${c.basis}]: ${c.costume}; ${c.features}; poses: neutral (added in this video for a shot that needed a person: use this key, never ask for it again; ask for other poses in newCast.poses)`,
    ),
    ...(plan.unseen ?? []).map((u) => `- NEVER SHOWN: ${u.subjectKey} ${u.name} (${u.why}). ${NEVER_SHOWN_STAGING}`),
    ...(plan.props.length ? plan.props.map((p) => `- prop ${p.key} — ${p.name} (about ${Math.round(p.sizeVsPerson * 100)}% of a person's height${p.large ? `; LARGE: it stands on the floor behind or beside the people, never held${flyingKindOf(p.name, p.description) ? '; FLIES: in the air it has placement "flies"' : ''}` : ''}${DANGER_WORDS.test(`${p.name} ${p.description}`) ? '; DANGER: "danger": true wherever the people know of it' : ''}): ${p.description.slice(0, 160)}`) : ['- no props']),
    ...plan.sets.map((x) => `- set ${x.key} — ${x.name}: ${x.description.slice(0, SET_BRIEF_CHARS)} (shots ${x.shots.join(', ')})${ownVehiclesNote(plan, x)}${afterNote(x)}`),
    ...(extras ? [`EXTRA PEOPLE: ${extras.left} of this video's ${extras.limit} left. ${extras.left ? 'A shot that needs a person the cast lacks may ask newCast.characters for one (subjectKey null, basis GENERIC, one person), under the key its actor uses; one person several shots need is asked for once, under one key.' : 'None is left: stage every shot with the cast above.'}`] : []),
  ].join('\n');
}

/** The cast library index as the brief lists it. */
export function castBrief(cast: CastIndex): string {
  const chars = cast.characters.map((c) => `- character ${c.key} — ${c.name} [${c.basis}${c.nameLabel ? ', name label' : ''}]: ${c.description.slice(0, 200)}; poses: neutral${c.poses.length ? `, ${c.poses.join(', ')}` : ''}`);
  const props = cast.props.map((p) => `- prop ${p.key} — ${p.name}: ${p.description.slice(0, 160)}`);
  const sets = cast.sets.map((s) => `- set ${s.key} — ${s.name}: ${s.description.slice(0, SET_BRIEF_CHARS)}`);
  return [
    'CAST LIBRARY INDEX (already drawn: free to use)',
    ...(chars.length ? chars : ['- no characters yet']),
    ...(props.length ? props : ['- no props yet']),
    ...(sets.length ? sets : ['- no sets yet']),
    'Anything else can be requested in newCast (a paid picture each): characters (any basis), poses of any character, props, sets.',
  ].join('\n');
}

function subjectLine(s: SubjectInput, detail: ShotInput['subjects'][number]['detail'], unseen = false): string {
  const kind = s.spec.castKind === 'REAL_PERSON' ? 'REAL PERSON' : s.spec.castKind === 'REAL_GROUP' || s.spec.castKind === 'REAL_ROLE' ? 'real group/role' : s.spec.basis === 'FICTION' || s.spec.castKind === 'POV_PROXY' || s.spec.castKind === 'FICTIONAL_COMPOSITE' ? 'FICTION' : s.spec.basis.toLowerCase();
  const interactions = detail.interactions.filter((i) => i.kind !== 'NONE').map((i) => `${i.kind.toLowerCase()} ${i.withSubjectKey}`);
  return `  - ${s.key} ${s.spec.name} (${s.spec.kind.toLowerCase()}, ${kind}; ${detail.role.toLowerCase()}; likeness ${detail.likeness}): does "${detail.action}"${interactions.length ? `; ${interactions.join(', ')}` : ''}${s.spec.rules.length ? `; rules: ${s.spec.rules.join('; ')}` : ''}${unseen ? ` — NEVER SHOWN: ${NEVER_SHOWN_STAGING}` : ''}`;
}

/** A camera note that asks for what the stage cannot show: another picture cut in, or two side by side. */
const CUT_IN_NOTE =
  /\b(?:cut[- ]?aways?|cut(?:s|ting)? away|(?:inter|cross)-?cut\w*|split[- ]?screens?|picture[- ]in[- ]picture)\b/i;

/** A text as its bare words, for finding a stressed phrase among the words heard. */
const bareWords = (text: string): string[] =>
  text
    .toLowerCase()
    .split(/\s+/)
    .map((w) => w.replace(/[^\p{L}\p{N}]/gu, ''))
    .filter(Boolean);

/** The script's stressed words and phrases heard over the shot (its spine blocks may run on past it), once each. */
export function stressedOver(shot: Pick<ShotInput, 'emphasis'>, heard: readonly Pick<StageWord, 'text'>[]): string[] {
  const said = heard.flatMap((w) => bareWords(w.text));
  const isHeard = (text: string) => {
    const words = bareWords(text);
    return words.length > 0 && said.some((_, i) => words.every((w, k) => said[i + k] === w));
  };
  return [...new Set((shot.emphasis ?? []).map((e) => e.text.trim()).filter(isHeard))];
}

/**
 * KI-982, a new story: what the storyboard asks of the camera and how the voice says the shot, in one line. The
 * choreographer never saw either, so a reveal was framed like any other shot. An empty part is left out, and the line
 * with them all: a still camera and a neutral voice ask for nothing, and a note that asks for another picture (a
 * cutaway, a split screen) asks for what the stage cannot show.
 */
export function askedLine(
  shot: Pick<ShotInput, 'spec' | 'emphasis' | 'emotion'>,
  heard: readonly Pick<StageWord, 'text'>[],
): string | null {
  // Read as they may be missing: a storyboard of an older shape has a shot without them.
  const { motion = null, intensity = null, note = '' } = shot.spec.movement ?? {};
  const moves = motion && motion !== 'STATIC';
  const move = moves ? `${motion.toLowerCase().replace(/_/g, ' ')}${intensity === 'HIGH' ? ', high' : ''}` : '';
  const how = CUT_IN_NOTE.test(note) ? '' : note.trim().replace(/[.;]+$/, '').replace(/;/g, ',');
  const camera = [move, how].filter(Boolean).join(': ');
  const stressed = stressedOver(shot, heard).map((t) => `"${t}"`).join(', ');
  const said = shot.emotion && shot.emotion !== 'NEUTRAL' ? shot.emotion.toLowerCase() : '';
  const parts = [
    camera && `camera asked: ${camera}`,
    stressed && `stressed: ${stressed}`,
    said && `said: ${said}`,
  ].filter(Boolean);
  return parts.length ? `  ${parts.join('; ')}` : null;
}

/**
 * One shot as the brief describes it, with the words heard over it and their ids. A subject the video never shows
 * (KI-728, `unseen`) is marked as such. `newStory` (KI-982, as toldAsNew decides it): with askedLine.
 */
export function shotBrief(shot: ShotInput, words: readonly StageWord[], subjects: ReadonlyMap<string, SubjectInput>, people = false, unseen: ReadonlySet<string> = new Set(), newStory = false): string {
  const spec = shot.spec;
  const heard = wordsOver(words, shot);
  const cast = shot.subjects.map((x) => (subjects.get(x.subjectKey) ? subjectLine(subjects.get(x.subjectKey)!, x.detail, unseen.has(x.subjectKey)) : null)).filter((x): x is string => x !== null);
  const document = routeOf(shot.treatment) === 'document';
  return [
    `SHOT ${shot.key} — ${((shot.endMs - shot.startMs) / 1000).toFixed(1)} s, ${shot.treatment ?? 'unplanned'}${document ? ' (DOCUMENT)' : ''}${shot.cards === false && shot.treatment === 'TRANSITION' ? ' (a turn in the story: staged in the current scene with its people, never a card)' : ''}${stagedMap(shot) ? ' (a MAP: a scene in its painted map set, its people pointing out the places)' : ''}${stagedChart(shot) ? ` (a ${chartMarkOf(shot)}: a scene in its set, its people acting out what it shows)` : ''}, class ${shot.infoClass ?? 'unknown'}${spec.uncertaintyDevice !== 'NONE' ? `, uncertainty device ${spec.uncertaintyDevice}${spec.uncertaintyDevice === 'ABSENCE' ? (people ? ' (told through the people around it)' : ' (NO PEOPLE)') : ''}` : ''}`,
    line('  what is seen', spec.description),
    line('  purpose', spec.purpose),
    line('  composition', spec.composition),
    line('  environment', spec.environment.description),
    stagedMap(shot) ? `  places (in the order named; the narration names them, nothing is written): ${placesOf(shot).join(', ') || 'as the narration names them'}` : null,
    stagedChart(shot) ? `  what it shows (the narration says it, nothing is written): ${[shot.spec.dataSpec?.title, ...chartItemsOf(shot)].filter(Boolean).join('; ') || 'as the narration says it'}` : null,
    line('  mood', spec.mood),
    line('  lighting', spec.lighting),
    spec.objects.length ? `  objects: ${spec.objects.map((o) => o.name).join(', ')}` : null,
    cast.length ? `  subjects:\n${cast.join('\n')}` : people ? "  subjects: none (stage the story's people from the cast: a teller and listeners, onlookers, a clerk)" : '  subjects: none',
    spec.mustShow.length ? `  must show: ${spec.mustShow.map((m) => m.detail).join('; ')}` : null,
    spec.mustAvoid.length ? `  must avoid: ${spec.mustAvoid.map((m) => m.text).join('; ')}` : null,
    spec.overlays.length ? `  overlays: ${spec.overlays.map((o) => `${o.kind} "${o.text}"`).join('; ')}` : null,
    newStory ? askedLine(shot, heard) : null,
    `  words heard (id text): ${heard.length ? heard.map((w) => `${w.id} ${w.text}`).join(' ') : '(none: a silence; use no word cues, keep it to a camera move)'}`,
  ]
    .filter((x): x is string => x !== null)
    .join('\n');
}

/** Why shots are staged again (KI-982): what the choreographer is told of it, as it is. */
export type RestageWhy = 'sent-back' | 'director' | 'rule' | 'rule-again' | 'not-drawn' | 'look';

const RESTAGE_WHY: Record<RestageWhy, string> = {
  'sent-back': 'these shots of the last video were sent back with the notes below.',
  director:
    'the director read these shots as staged, before anything was drawn, and sends them back with the notes below.',
  rule: 'as staged, and before anything is rendered, these shots break a rule of the stage, as the notes below say.',
  'rule-again': 'this staging broke the rule, do not repeat it. The notes below say which rule, and what to do.',
  'not-drawn': 'a place or a thing these shots were staged with could not be drawn, as the notes below say.',
  look: 'pictures of these shots were judged below the bar, for the reasons below.',
};

/** Why shots are staged again, the staging each has now, and those whose place may not be used now (KI-982). */
export interface StagedAgain {
  why: RestageWhy;
  now: ReadonlyMap<string, object>;
  placeless?: ReadonlySet<string>;
}

/**
 * KI-982, a new story: the rounds whose reasons are read on the scenes as code built them, so their figures are not
 * always the answer's own.
 */
const AS_BUILT: ReadonlySet<RestageWhy> = new Set(['rule', 'rule-again', 'look']);
const SPACING_NOTE =
  'Code moves people a little for spacing, so the figures in a note are of the scene as built and may differ from ' +
  'the staging shown.';

/**
 * A scene's answer as the next round is shown it: its own keys, word ids and figures, without the parts that say
 * nothing (null, an empty list, "no"). A danger of "no" is said: it means the people there do not know of it.
 */
export function stagingShown(scene: object): string {
  const empty = (key: string, v: unknown) =>
    v === null || v === undefined || (v === false && key !== 'danger') || (Array.isArray(v) && !v.length);
  return JSON.stringify(scene, (key, v: unknown) => (key === 'shotKey' || (key && empty(key, v)) ? undefined : v));
}

/** Said of a shot whose place the round may not use (staging.ts, placesGone): its staging is shown with none. */
const PLACE_GONE = 'its set is left out of that: it cannot be used now. Choose a set of the cast list for it';

/**
 * What a shot staged again adds to its call, in characters, for a render's estimate: its reasons with the earlier
 * notes, the staging it has and its share of the head. The five scenes of the look bench's story add about 1,200 each
 * with a reason and an earlier note.
 */
export const RESTAGED_CHARS_PER_SHOT = 1_300;

/**
 * KI-982 (LOOK-2), a new story: the head of a re-staging. Every round said "rendered and judged below the bar" and
 * showed only the notes, so the choreographer staged the whole shot anew from its brief: what was good about it was
 * lost with what was not, and a round could mend one rule and break two. It says truly why the shots come back, and
 * shows each the staging it has now (`now`; a shot with none is staged from its brief; one whose place is gone, in
 * `placeless`, is told to take another, but for the round whose notes say that themselves).
 */
function restagingHead(
  fixes: readonly (readonly [string, readonly string[]])[],
  { why, now, placeless }: StagedAgain,
): string[] {
  const again = why === 'rule-again';
  const how = again
    ? 'Stage the shot another way, and answer with the whole scene.'
    : 'Change only what the notes need and keep everything else as it is; answer with the whole scene all the same. ' +
      'A person or a pose it already uses needs no new request, unless a note says otherwise.';
  const shown = fixes.some(([k]) => now.has(k));
  return [
    `RE-STAGING: ${RESTAGE_WHY[why]}`,
    shown
      ? `Under a shot's notes is the staging it has now, without its empty parts. ${how}`
      : 'Stage them so that each note is met.',
    ...(shown && AS_BUILT.has(why) ? [SPACING_NOTE] : []),
    ...fixes.flatMap(([k, f]) => {
      const scene = now.get(k);
      return [
        `- ${k}: ${f.join('; ')}`,
        ...(scene ? [`  staged now: ${stagingShown(scene)}`] : []),
        ...(scene && placeless?.has(k) && why !== 'not-drawn' ? [`  ${PLACE_GONE}`] : []),
      ];
    }),
    '',
  ];
}

export function choreographyPrompt(a: {
  title: string;
  section: string;
  shots: readonly ShotInput[];
  words: readonly StageWord[];
  subjects: readonly SubjectInput[];
  cast: CastIndex;
  guide: ChannelStyleGuideContent;
  plan?: CastPlan | null;
  /** The look review's fixes per shot (a re-staging call). */
  fixes?: ReadonlyMap<string, readonly string[]>;
  /** A re-staging where the choreographer may add people: the people the render added before it (PILOT-FIX-6). */
  extras?: BriefExtras | null;
  /** A new story (KI-982): each shot with askedLine, and a re-staging with its own head (restagingHead). */
  newStory?: boolean;
  /** What a new story's shots with `fixes` are told besides them (KI-982). */
  again?: StagedAgain;
}): string {
  const told = toldAsNew(a.guide, a.newStory);
  const subjects = new Map(a.subjects.map((s) => [s.key, s]));
  // A round's fixes come whole with each of its calls. A new story's call is told its own shots' alone (KI-982): it
  // stages no other, and each now comes with a staging to read.
  const here = new Set(a.shots.map((s) => s.key));
  const given = [...(a.fixes ?? new Map<string, readonly string[]>()).entries()].filter(([, f]) => f.length);
  const fixes = told ? given.filter(([k]) => here.has(k)) : given;
  return [
    ...(fixes.length && told ? restagingHead(fixes, a.again ?? { why: 'sent-back', now: new Map() }) : []),
    ...(fixes.length && !told ? ['RE-STAGING: these shots were rendered and judged below the bar. Stage them again and FIX:', ...fixes.map(([k, f]) => `- ${k}: ${f.join('; ')}`), ''] : []),
    `VIDEO: ${a.title}`,
    `SECTION ${a.section}: ${a.shots.length} shot(s) to stage.`,
    `PACING: no shot longer than ${(a.guide.pacing.maxShotMs / 1000).toFixed(0)} s; about ${a.guide.pacing.cutsPerSentence} camera beat(s) per sentence${a.guide.pacing.jokesPerMinute !== null ? `; about ${a.guide.pacing.jokesPerMinute} comic beats a minute` : ''}; nothing still for more than ${(a.guide.pacing.maxStaticHoldMs / 1000).toFixed(1)} s.`,
    '',
    a.plan ? planBrief(a.plan, a.cast, a.extras ?? null) : `${castBrief(a.cast)}\n(no cast plan: new characters may be requested, one person each with a costume and features)`,
    '',
    ...a.shots.map((s) => shotBrief(s, a.words, subjects, stagingRules(a.guide.profile)?.people ?? false, unseenOf(a.plan).subjects, told)),
  ].join('\n');
}
