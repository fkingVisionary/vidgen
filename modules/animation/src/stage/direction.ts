import { CAST_BASES, CastKey, DEFAULT_RECENT_YEARS, anchorsFor, castHead, groupWords, namesAnAge, storyIsModern, storyYear, type AnimationEstimateView, type ChannelStyleGuideContent, type StoryLookChoice } from '@docengine/core';
import sharp from 'sharp';
import { z } from 'zod';
import { DEFAULT_VISUAL_POLICY, PRESENTER_NEVER_PAINTED, cartoonWithoutGuide, cutOutExamples, dramaticLight, flatLook, isPresenter, lookWords, presenterDescribed, stagesCharts, stagesMaps, stagingRules, visualPolicy, withArticle, type VisualPolicy } from '../visual-policy.ts';
import { LETTERING_WORDS, MAP_SET_DESCRIPTION, castKeyOf, characterProblem, chartMarkOf, choreographed, coherentGroups, isChartSet, isMapPicture, isMapSet, placesOf, PLAIN_NOTE, planCharactersOf, plainCharacter, plainNote, plainPerson, plainThing, playersOf, presenterSubject, setNeedOf, stagedChart, stagedMap, subjectsPlayed, unseenOf, wordsOver } from './plan.ts';
import { isFictional } from '@docengine/storyboard';
import { NOT_THE_THING, singular, tokensOf } from './closeups.ts';
import { drawingThing, kindDrawingsFor, oneOf, storyThings, type Particular } from './kinds.ts';
import { PAIRED, harnessOf, harnessSizeOf, isPartOf, namesBothOf, namesPartOf, sameHarness } from './harness.ts';
import type { Harness } from './harness.ts';
import { kindMentions, largeKindsNamed } from './place-words.ts';
import { VEHICLE_KINDS, isRoom, vehicleKindOf } from './places.ts';
import { plainWords } from './plain-words.ts';
import { drawnAs, splitGroup } from './rules.ts';
import { HEAD_END, anyThing, beforeEnd, drawnAsOf, endsIn, inTheHand, largeKindOf, largeThingOf } from './scale.ts';
import { CAR_MAKES, SMALL_HEAD, likelySizeOf, onlyDescribes, realSizeOf, thingHead } from './scale.ts';
import { bareKey, isNewStory, numberedKey, ownKey, ownNeed, ownPerson } from './story-keys.ts';
import type { CastIndex, CastPlan, CastPlanCharacter, ShotInput, StageWord, SubjectInput, UnseenPerson } from './types.ts';

/**
 * The art director (Revision 2): before any cast is generated, one AI call
 * reads the storyboard's continuity specs, the shots, the period and the
 * channel guide with its anchors, and designs the cast of this video:
 * every character ONE person in a period costume with colours and
 * distinguishing features (so recurring characters are clearly different),
 * which APPROVED library items are reused, which new props and sets are
 * needed (with the shots each set serves). Code checks the plan (one person
 * per character — a group is split —, costume and features present, real
 * people only as labelled generic figures, fiction as fiction, no text in a
 * picture, reuse only of APPROVED items) and the choreographer stages with
 * this cast only. When the call cannot be made, code derives the plan from
 * the continuity specs.
 *
 * After the cast is generated and has passed the per-asset QA, a contact
 * sheet of everything the video shows is judged as a whole (one vision
 * call): style consistency across items, characters distinguishable, period,
 * nothing off-brief. Flagged items are regenerated once with its notes.
 */

export const ART_DIRECTION_TASK = 'animation.art-direction';
export const CAST_REVIEW_TASK = 'animation.cast-review';
export const ART_DIRECTION_PROMPT_VERSION = 'animation-art-direction-1.9-2026-12-21';

/**
 * Where a shot happens (CUT-2, SW-052). "Few sets, reused" made story 1's render 4 cut back to one office with two
 * officials 21 times while the narration told of a hangar, a roof, a depot and a forest; and "a record is a reader
 * holding it" stood a newspaper reader in place after place as the source. The hand-directed cut staged every shot
 * where its own action happens, with the story's people, and left who said it to the narrator.
 */
export const PLACE_FOLLOWS_ACTION_RULE =
  'PLACE FOLLOWS THE ACTION: one set for each place where the story\'s action happens, and each shot staged where ITS narrated action happens, with the people it happens to. Who said, reported, reviewed or found it ("according to", "the review found", "a newspaper reported") is the narrator\'s to say: the picture shows what happened, never a reader, reporter or official standing in for the source unless the shot is about them doing something. Never a generic office, newsroom or meeting room as a cutaway for narration about events elsewhere; a place the story comes back to is the same set every time.';

/** What a figure wears and holds on a channel whose groups stay coherent (Say What?, PILOT-FIX-4). */
export const BLANK_THINGS_RULE =
  "- NOTHING ON A PERSON CARRIES WORDS: no name card, badge, press card, sign, placard, newspaper, report cover, screen, clock face or watch face with letters or numbers, no logo, no printed word. Who someone is shows in their clothes, their pose and the props they hold, all plain; a REAL person's name label is drawn by the renderer, never on the figure. Never write a label's or card's words in a costume or a feature.";

/**
 * The art director's rule for vehicles and other large objects on the cut-out cartoon without a guide (PILOT-FIX-5a):
 * story 1's third render drew its getaway car and its helicopter as toys at the people's feet. Code sizes a prop by
 * what its name calls it (largeKindOf), so the name must say plainly what it is. A render under such a guide records
 * SCALE_PROMPT_SUFFIX; every other channel's prompt is as it was.
 */
export const LARGE_OBJECTS_RULE =
  '- VEHICLES AND LARGE OBJECTS AT THEIR REAL SIZE: a vehicle or a big piece of furniture a shot shows beside its people (a car, a van, a bus, a lorry, a helicopter, a bicycle, a cart, a wardrobe) is a prop too, the one kind nobody holds or puts on a table, sized against an adult: a car 0.8 (chest to shoulder high), a van 1.1, a bus or a lorry 1.6, a helicopter 1.5, an aeroplane or a ship 1.6, a bicycle or a motorbike 0.6, a cart, a pram or a boat 0.6, a table 0.45, a chair or a sofa 0.5, a wardrobe or a fridge 1.1. Never a toy size. It always rests on the floor or the ground, behind or beside the people: never held, carried, thrown or flying. Its name says plainly what it is ("white police helicopter", "dark blue estate car"), never a make or a type number alone: code sizes it by that name.';

/**
 * The art director's rule for what flies on the cut-out cartoon without a guide (KI-802, SW-066): an aircraft is one
 * prop on the ground and in the air, cast for the shots that show it flying too (told only that a large object never
 * flies, the plan left the stolen helicopter out of every shot of it in the sky); and a vehicle the story moves is
 * never part of a set's picture (story 1's roof was painted with the helicopter on it, which then could neither lift
 * off nor be gone). A render under such a guide records SCALE_PROMPT_SUFFIX.
 */
export const FLIGHT_OBJECTS_RULE =
  "- THE ONE THING THAT FLIES IS AN AIRCRAFT (the one exception to \"never flying\" above): a helicopter, an aeroplane, an airship or a hot-air balloon the story shows in the air is the same one prop it is on the ground, cast for every shot that shows it, flying or standing (the choreographer flies it across the open sky of an outdoor set). A vehicle the story moves (it arrives, leaves, drives off, lands or takes off) is always a prop and never part of a set's picture: describe the set it stands in without it.";

/**
 * Four rules a new story's art director is told (KI-981, SW-203); story 1's request keeps its words. A painting was
 * among the things that are never drawn, and stories 2 to 4 are thefts of things; a prop was said to be something a
 * character can hold, so a horse, a statue or a safe was left to the set or drawn knee-high (SURFACE-3, SURFACE-5); a
 * place was described as a whole, and its people then stood small in one corner of it (RHYTHM-1); and one person at two
 * ages was drawn as two strangers (COSTUME-5). What is said of a table is the same for all who are told of it (KI-983):
 * TABLES_RULE of the choreographer, ON_THEIR_TABLE of the painter of poses, and the builder, which lays a small thing
 * on the top of a prop as on a painted table. The people in the rule for places are told to this text model only: a
 * description that named them would paint them into the empty place.
 */
export const PAINTING_RULE =
  'A painting the story steals or handles is a prop: a framed picture, never a portrait with a face.';
export const BIG_THINGS_RULE =
  '- OTHER BIG THINGS TOO: an animal, a statue, a display case, a safe, a bed or a tree the story does something with is a prop on the floor behind the people as well, named plainly for what it is, with its real sizeVsPerson (a safe 0.5, a horse 1, a statue 1.1). A small thing that lies on a table, a desk, a counter, a safe, a bed or in a display case is a prop of its own, and is laid on top of that one. Have each such piece of furniture once: in the description of the PLACE where it belongs to the room, or as a prop where the story does something with it or the room has none, never both. Whoever sits or works at a table is drawn together with it in their pose: cast no table for them.';
export const PLACE_PART_RULE =
  'Describe the part of the place where the action happens, as seen from where its people stand. The description itself names the place and its things only, never those people: it is painted empty.';
/** What the cast review is told of a painting: its name may promise a portrait. */
export const PAINTING_REVIEW_RULE =
  'A painting is always drawn as a framed landscape with nobody in it, whatever its name says: never a fault.';
export const SAME_PERSON_RULE =
  'the SAME PERSON: keep their face, skin and features, and change only their age, hair and clothes.';
export const SAME_PERSON_REVIEW_RULE =
  'the SAME PERSON at different times: they are meant to look alike, but for their age, hair and clothes. Never ask to ' +
  'tell them apart by the face.';

/**
 * The art director's rule for map shots where the channel stages its maps (stagesMaps, PILOT-FIX-5a): story 1's third
 * render drew them with the schematic map template (a white grid, a heading, named pins and a note) on a channel that
 * draws no words and shows people in every shot. A render under such a guide records STAGED_MAPS_SUFFIX. Its
 * description is the land seen from high above, never "a map": a picture asked for a map letters it (checkCastPlan
 * paints a new map set whose description invites lettering from MAP_SET_DESCRIPTION instead).
 */
export const MAP_SET_RULE =
  "- A MAP SHOT (marked MAP) IS A SCENE LIKE ANY OTHER: give it a MAP SET listing that shot, named for the area it shows (\"Map of the river from the mill to the town\"). Its description paints that area seen from high above, looking straight down, as a flat-colour picture-book landscape, the lie of the land in plain words (fields, hills, a river or a coastline, winding roads, tiny houses and trees). The description never says \"map\" and never names a place or asks for a pin, an arrow, a route line or any writing: the picture would letter them. The shot's people stand in front of it and point out the places. Shots that show the same area share one map set. Never a schematic, a chart or a page.";

/**
 * The art director's rule for chart, infographic, diagram and timeline shots where the channel stages them
 * (stagesCharts, PILOT-FIX-6, KI-646): the chart and timeline templates drew a heading, labels, figures and dates on a
 * channel that draws no words, with nobody in the shot. Such a shot is a scene in a place of the story (checkCastPlan
 * moves it out of a set that is a chart). A render under such a guide records STAGED_CHARTS_SUFFIX.
 */
export const CHART_SET_RULE =
  '- A CHART OR TIMELINE SHOT (marked CHART or TIMELINE) IS A SCENE LIKE ANY OTHER: list it in the set of a place of the story (the place of the shots around it, unless the narration moves on), never in a set of its own that is a chart, a graph, a diagram, a board, a screen or a page. Cast the people who act out what it says and the props they act it out with (a tall pile of coins beside a short one, a stack of crates that grows): never bars, axes, figures, dates or any writing.';

/**
 * The group rule of a channel whose anchors are style only (LABEL-1, Say What?): the owner's second sample drew one
 * of "the listeners at the market" (a linen shirt, a brown woollen jerkin, grey woollen hose, a felt hat) in a white
 * bonnet, a mustard laced bodice and a grey skirt with a basket, and with a man's thick moustache. Its prompt, and a
 * render under such a guide, record MEMBERS_PROMPT_SUFFIX; every other channel's prompt and version are as they were.
 */
export const GROUP_MEMBERS_RULE = "- A GROUP'S MEMBERS STAY THE GROUP: each member wears the group's costume, the same garments (only their shade may vary), and differs in face, build, age and hair. Say in each member's description whether they are a man or a woman: as the group's words or clothes say, and where they leave it open, choose and say it. Keep the face and the clothes in agreement: facial hair only on a man, a skirt, bodice or bonnet only where the costume names one.";
export const MEMBERS_PROMPT_SUFFIX = 'members-1';

/**
 * Who a video never shows (KI-728, SW-058). Story 1's fourth render drew its convicted getaway pilot, whose face was
 * never published, in 22 scenes (masked even while he ordered coffee and stood in the dock, KI-706); the hand-made cut
 * never showed him: his shots showed the empty dock, the helicopter in the sky, the counter he ordered at, and no one
 * stood where viewers would take them for him. A face drawn for such a person would be taken for theirs. Every
 * channel's art director is told this (a historical person of more than a hundred years ago is not concerned).
 */
export const UNSEEN_RULE =
  '- NEVER SHOWN: a real PRIVATE person of the last hundred years whom the story picks out as one particular person, by name or as the one who did something ("the pilot", "the gang\'s leader", a suspect, someone accused or convicted, a victim, a witness), and whose face was never published, is never drawn: any face drawn for them would be taken for theirs. List each such subject in unseen (its subjectKey and why) and cast NO character for them, not masked, not from behind. A shot about them shows what they did and where (the empty dock, the helicopter in the sky, the car left behind) and the people around them: cast those people (onlookers, staff, police, officials), and never anyone viewers would take for the unseen person (no one in their seat, in the dock or at the controls). Never unseen: a public figure in their public role (an official, a politician, a famous person: as REAL PERSON above), a group, a role standing for many (police officers, staff, reporters), or someone the record cannot identify ("a masked man": a generic figure as the record shows them). unseen is empty when the story has no such person.';
export const ART_DIRECTION_MAX_TOKENS = 12_000;
/** The most the art director's call is budgeted, thinking included. */
export const ART_DIRECTION_MAX_TOKENS_CAP = 32_000;
/**
 * The art director's output budget for a render of this many shots: 12,000 for a sample of a minute or two, more for
 * a whole story (one call over story 1's 107 shots, 7:54, ran out at 12,000 and the cast plan was derived: KI-598).
 */
export const artDirectionMaxTokens = (shots: number): number => Math.min(ART_DIRECTION_MAX_TOKENS_CAP, Math.max(ART_DIRECTION_MAX_TOKENS, shots * 300));
export const MAX_PLAN_CHARACTERS = 12;

/**
 * KI-793: who plays whom, as data. Story 1's fourth render wrote in prose that its masked man also played the robbers and
 * its judge the appeal judges, and had a newspaper reader "carry" the radar room and the cashier: nothing in the
 * plan said which shots each person belongs in, so the reader stood among the robbers on the roof. A character is now
 * staged only in the shots of the subjects it plays (code drops it from any other), and the cast plan holds at most
 * MAX_PLAN_CHARACTERS people (a group's members each count).
 */
/**
 * Two people of the story one drawing never plays (PARTY-1, KI-839): story 1's plan had its district-court judge also
 * play the appeal judges and the Supreme Court justice, and all three courts read as one court and one judge. Two
 * subjects are two parties where the research cast each (a cast id), not as the same member, and both are groups or
 * both one person: the judges of a court and of the court above it, two papers' reporters, the pilot and a gang
 * member. One person and a group may be one of them (the masked man as the robbers); a stand-in the research never
 * cast (no cast id) is the art director's call, told the rule (ALSO_PLAYS_RULE).
 */
export function twoParties(a: Pick<SubjectInput['spec'], 'castId' | 'castKind'>, b: Pick<SubjectInput['spec'], 'castId' | 'castKind'>): boolean {
  if (!a.castId || !b.castId || a.castId === b.castId || !a.castKind || !b.castKind) return false;
  return (a.castKind === 'REAL_GROUP') === (b.castKind === 'REAL_GROUP');
}

export const ALSO_PLAYS_RULE = `WHO PLAYS WHOM: a character is staged ONLY in the shots of the subjects it plays: its subjectKey and its alsoPlays (the keys of other subjects this one person also plays, where the same drawing passes for them: the masked man as the robbers, a clerk as the couriers; never a person of another kind, place or station: a reader is never a robber, a radar operator or a bomb technician; and never two parties the story tells apart, even of one kind, since one face makes them one person: the judges of a court are never the judges of the court above it, nor one paper's reporters another's, nor one city's police another's). Every person a staged shot shows (not BACKGROUND) is played by some character, within ${MAX_PLAN_CHARACTERS} characters in all (each member of a group counts); a subject left to no one is staged with a generic person the shot needs, or without people.`;

const Ref = z.string().trim().min(1).max(64);
const Text = (max: number) => z.string().trim().min(1).max(max);

/**
 * KI-905: how long each list of the art director's answer may be. An answer over one does not match the schema: the
 * whole designed cast was thrown away for a plan derived by code. A set lists every shot staged in it, so a story told
 * mostly in one room needs room for all of its shots (the limit was 60; a story of eight minutes has over a hundred).
 */
export const CAST_PLAN_LIMITS = { characters: 16, alsoPlays: 12, props: 16, sets: 12, setShots: 400, unseen: 12, notes: 10 } as const;
/** The limits in words, as an art director asked again is told them (KI-905). */
export const CAST_PLAN_LIMITS_LINE = `THE LISTS OF THE CAST PLAN HAVE LIMITS: at most ${CAST_PLAN_LIMITS.characters} characters (each with at most ${CAST_PLAN_LIMITS.alsoPlays} alsoPlays), ${CAST_PLAN_LIMITS.props} props, ${CAST_PLAN_LIMITS.sets} sets (each listing at most ${CAST_PLAN_LIMITS.setShots} shot keys), ${CAST_PLAN_LIMITS.unseen} unseen and ${CAST_PLAN_LIMITS.notes} notes. An answer over any of them is rejected whole: design the same cast within them (one set for each place the story comes back to, one prop for a thing shown more than once).`;

export const ArtDirectionOutput = z
  .object({
    /** The video's period and place in a few words ("Haarlem and Amsterdam, 1634–1637"). */
    period: Text(200),
    characters: z
      .array(
        z
          .object({
            key: Ref,
            name: Text(120),
            /** The storyboard subject it plays (null: an extra the shots need). */
            subjectKey: Ref.nullable(),
            /** The other storyboard subjects this one person also plays (KI-793): it is staged only in shots of its subjects. */
            alsoPlays: z.array(Ref).max(CAST_PLAN_LIMITS.alsoPlays),
            basis: z.enum(CAST_BASES),
            /** An APPROVED library character used as it is (its key from the index). */
            reuse: z.boolean(),
            /** One person: build, face, age, hair (no clothes here). */
            description: Text(600),
            /** The period costume head to toe, with colours. */
            costume: Text(400),
            /** What sets them apart from every other character at a glance. */
            features: Text(300),
            role: Text(200),
            /** REAL_LABELLED only: the generic period figure drawn instead of a likeness (never naming them). */
            genericFigure: Text(400).nullable(),
          })
          .strict(),
      )
      .max(CAST_PLAN_LIMITS.characters),
    props: z.array(z.object({ key: Ref, name: Text(120), description: Text(600), reuse: z.boolean(), sizeVsPerson: z.number() }).strict()).max(CAST_PLAN_LIMITS.props),
    sets: z.array(z.object({ key: Ref, name: Text(120), description: Text(600), reuse: z.boolean(), shots: z.array(Ref).max(CAST_PLAN_LIMITS.setShots) }).strict()).max(CAST_PLAN_LIMITS.sets),
    /** The real people the video never shows (UNSEEN_RULE): no character is cast for them. */
    unseen: z.array(z.object({ subjectKey: Ref, why: Text(300) }).strict()).max(CAST_PLAN_LIMITS.unseen),
    notes: z.array(Text(300)).max(CAST_PLAN_LIMITS.notes),
  })
  .strict();
export type ArtDirectionOutput = z.infer<typeof ArtDirectionOutput>;

/**
 * The period a video is set in: its subjects' most named era, else the given fallback. The story's look (modern or
 * period) is read from this.
 *
 * KI-929: where the most named era names only a place ("Sweden"), the story's time is what its other subjects say, or
 * a modern story would be drawn as a period piece: the eras that say when are weighed by how many subjects name them,
 * modern against period, and the most named era of the heavier look is the period (the period look on a tie). An era
 * that says when is never outranked, readable or not: one subject of the present day (a museum, a historian) beside
 * eight of "Ancient Rome, 44 BC" leaves the story the period piece it is.
 */
export function periodOf(subjects: readonly SubjectInput[], fallback: string): string {
  const counts = new Map<string, number>();
  for (const s of subjects) {
    const era = s.spec.era?.trim();
    if (era) counts.set(era, (counts.get(era) ?? 0) + 1);
  }
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  const saysWhen = (era: string) => storyYear(era) !== null || storyIsModern(era);
  let best = ranked[0];
  if (best && !saysWhen(best[0]) && !namesAnAge(best[0])) {
    const said = ranked.filter(([era]) => saysWhen(era));
    const weight = (modern: boolean) => said.reduce((n, [era, count]) => (storyIsModern(era) === modern ? n + count : n), 0);
    const modern = weight(true) > weight(false);
    best = said.find(([era]) => storyIsModern(era) === modern) ?? best;
  }
  return (best?.[0] ?? fallback).slice(0, 200);
}

/**
 * NS-2: a story's time and place as its prompts read them where the owner chose its look. A place alone ("Tokyo") that
 * they say is of today is "Tokyo, present day", so that the costumes and things drawn are today's as well as the
 * figures; a label that names a year or an age keeps its own words, and so does every story whose look nobody chose.
 */
export function periodAs(period: string, chosen: StoryLookChoice | null | undefined): string {
  if (chosen !== 'MODERN' || storyYear(period) !== null || storyIsModern(period) || namesAnAge(period)) return period;
  return `${period.slice(0, 185)}, present day`;
}

/**
 * The look a render will pick for a story, with why the pick may be wrong (NS-2), for the page to say before the render
 * is paid for. The pick itself is the render's own (periodOf, then the channel's anchors for that period): this only
 * reads it, and says where it rests on weak ground:
 *  - none of the story's people and places names an era, so its time is read from its topic (where the latest year
 *    named wins: a topic about an old thing that names a recent year reads as a story of today);
 *  - the time and place name no year, no age and no "today" ("Tokyo"), which is taken for the past;
 *  - the people and places are partly of today and partly of the past, the lesser side a third of them or more;
 *  - the story is of today and the channel has no modern figure and place, so its usual ones are used.
 * A channel with one look has nothing to pick: only the last is ever said for it. Where the owner chose the look, that
 * is the pick and nothing is unsure.
 */
export function storyLook(
  subjects: readonly SubjectInput[],
  fallback: string,
  guide: Pick<ChannelStyleGuideContent, 'visualStyle' | 'profile'>,
  now: number = new Date().getUTCFullYear(),
  chosen: StoryLookChoice | null = null,
): { period: string; modern: boolean; unsure: string | null } {
  if (chosen && guide.visualStyle.modernAnchors.character) return { period: periodAs(periodOf(subjects, fallback), chosen), modern: chosen === 'MODERN', unsure: null };
  const period = periodOf(subjects, fallback);
  const recentYears = guide.profile.editorial.commissioning.era?.recentYears ?? DEFAULT_RECENT_YEARS;
  const { modern } = anchorsFor(guide.visualStyle, period, recentYears, now);
  const today = storyIsModern(period, recentYears, now);
  if (!guide.visualStyle.modernAnchors.character) {
    return { period, modern, unsure: today ? "This is a story of today, and the channel has no modern figure and place yet: it is drawn with the channel's usual ones." : null };
  }
  const eras = subjects.map((s) => s.spec.era?.trim() ?? '').filter(Boolean);
  const saysWhen = (era: string) => storyYear(era) !== null || storyIsModern(era, recentYears, now);
  if (!eras.length) return { period, modern, unsure: 'None of its people and places says when the story is set, so its time is read from its topic.' };
  const said = eras.filter(saysWhen);
  const recent = said.filter((era) => storyIsModern(era, recentYears, now)).length;
  if (Math.min(recent, said.length - recent) * 3 >= said.length && said.length > 0) {
    return { period, modern, unsure: `Its people and places are partly of today and partly of the past: ${recent} of ${said.length} name a recent time.` };
  }
  if (!saysWhen(period) && !namesAnAge(period)) return { period, modern, unsure: 'Its time and place name no year, so it is taken for a story of the past.' };
  return { period, modern, unsure: null };
}

/**
 * The art director's system prompt: the channel (identity.descriptor), its
 * look and its visual policy (light and shading, costume, who is on stage)
 * from the guide version's profile. `newStory` (KI-978): the story files its
 * drawings under its own tag; with staging rules it is told four rules more
 * (KI-981, PAINTING_RULE and its neighbours), and any other prompt is as it was.
 */
export function artDirectionSystemPrompt(guide: ChannelStyleGuideContent, anchored: { character: boolean; set: boolean }, newStory = false): string {
  const rules = guide.rules.filter((r) => r.area === 'visual' || r.area === 'other').map((r) => `- ${r.text}`).join('\n');
  const v = visualPolicy(guide.profile);
  const examples = cutOutExamples(v);
  const anchorLook = flatLook(v) ? 'same proportions, line, flat colours' : `same proportions, line, ${lookWords(v)}`;
  const costume = !v.periodCostume
    ? 'Every character gets a COSTUME head to toe with colours (what they wear for their time, place and station: headwear, top, trousers or skirt, shoes)'
    : examples
      ? 'Every character gets a PERIOD COSTUME head to toe with colours (hat, collar, coat, breeches or skirt, shoes; correct for the period and their station)'
      : 'Every character gets a PERIOD COSTUME head to toe with colours (what their period, place and station wore: headwear, top, trousers or skirt, shoes)';
  const drawn = dramaticLight(v)
    ? `Describe only what is drawn: a character or prop gets no time of day and no background (sprites are drawn ${v.shading === 'cel' ? 'cel-shaded ' : ''}with a dramatic key light and a hard clean outline, isolated on plain white with no backdrop and no glow), while a SET's description names its own light, time of day, weather and atmosphere; no text, letters, numbers or labels on anything.`
    : `Describe only what is drawn: no lighting, no time of day, no background (sprites are drawn ${v.shading === 'cel' ? 'cel-shaded ' : ''}in flat even light on white; night is a tint added later), no text, letters, numbers or labels on anything.`;
  // People in every shot (SW-031): the cast holds the people an absence, a legend or a record is told through.
  const people = !!stagingRules(guide.profile)?.people && v.presence !== 'every-scene';
  // Who plays whom (KI-793), where code keeps each character to its own shots: a channel with staging rules.
  const staged = stagingRules(guide.profile) !== null;
  const fresh = staged && newStory;
  // Few sets made story 1 cut back to one office (CUT-2): with people on stage, the sets follow the action instead.
  const reuse = people
    ? 'One set for each place the action happens, and the same set each time the story comes back to it.'
    : 'Few sets, reused: a video\'s scenes mostly happen in two or three places.';
  const sets = dramaticLight(v)
    ? `Sets: empty places (no people, no text), each listing the shot keys staged in it; a set is drawn in its own light (time of day, weather, atmosphere), so the same place by day and by night is two sets. ${reuse}`
    : `Sets: empty places (no people, no text), each listing the shot keys staged in it; one set can serve day and night shots (light is a tint). ${reuse}`;
  // The presenter is named and described so it is never cast, nor anything that looks like it (History & Economics has none).
  const presenter = v.presenter ? ` The channel's presenter, ${presenterDescribed(v.presenter)}, is never cast here, nor any character that looks like it or is named after it: it is drawn from its own master in its own segments.` : '';
  const presence = people
    ? `PEOPLE IN EVERY SHOT: cast the people every shot needs, so each shot shows at least one person of the story doing what the narration says. A shot where the record shows nobody (ABSENCE), a legend or a later tale is told through people: cast the onlookers, the teller and a listener or two (an extra the shots need has subjectKey null and is GENERIC), never an invented stand-in for a real person and never anyone doing what the record does not show.${presenter}\n- ${PLACE_FOLLOWS_ACTION_RULE}`
    : v.presence === 'every-scene'
      ? `THE GUIDE: cast ONE invented FICTION character (the viewer's companion, a ${v.periodCostume ? 'period ' : ''}everyman) unless the storyboard already has one: the ${flatLook(v) ? 'cartoon' : 'video'} keeps a character on screen in every scene, and in shots where the record shows nobody, the guide stands in and reacts.${presenter}`
      : `NO STAND-IN: cast only the people the shots show; a shot where the record shows nobody shows the place and its objects, never an invented companion.${presenter}`;
  // A group's members stay inside its description (LABEL-1): where the anchors are style only, the members of a group
  // differ in face, build, age, hair and shade, never clothes, and each is a man or a woman with a face to match.
  const members = coherentGroups(v) ? `\n${GROUP_MEMBERS_RULE}` : '';
  // Nothing on a figure carries words (PILOT-FIX-4): story 1's second render lost 35 people to the cast QA for name
  // cards, newspapers, a radio marked SR and a clock's numerals that their costumes and features asked for.
  const blank = coherentGroups(v) ? `\n${BLANK_THINGS_RULE}` : '';
  // The cut-out cartoon without a guide stages its comparisons and lone objects with devices the cast must hold.
  const devices = cartoonWithoutGuide(v)
    ? `\n- THE CARTOON'S DEVICES NEED THEIR PROPS: a shot that weighs a price or compares two things gets BOTH things as props and a balance scale (a prop, sizeVsPerson 0.5) to stand between them; a shot about one object alone gets that object as a prop (${people ? "held up or stared at by the shot's people, or resting on the floor or a table in front of them" : 'it is shown large on an insert card, or resting on a table or the floor of its set'}), with its real sizeVsPerson.`
    : '';
  // A vehicle at its real size (PILOT-FIX-5a): story 1's third render drew its cars as toys at the people's feet.
  const large = cartoonWithoutGuide(v) ? `\n${LARGE_OBJECTS_RULE}\n${FLIGHT_OBJECTS_RULE}${fresh ? `\n${BIG_THINGS_RULE}` : ''}` : '';
  // A map shot is a scene in a painted map set where the channel stages its maps (PILOT-FIX-5a), and a chart or a
  // timeline a scene in a place of the story where it stages those (PILOT-FIX-6).
  const maps = `${stagesMaps(guide) ? `\n${MAP_SET_RULE}` : ''}${stagesCharts(guide) ? `\n${CHART_SET_RULE}` : ''}`;
  // A painting may be stolen (KI-981): only what is no thing at all is never one, by the same words as notAThing.
  const shine = 'reflection, light, window glow or anything abstract: the stage cannot draw those as an object.';
  const never = fresh
    ? `Never a scan, page, view, ${shine} ${PAINTING_RULE}`
    : `Never a scan, page, painting, portrait, record, view, ${shine}`;
  return `You are the art director of ${withArticle(v.descriptor)}. Before anything is drawn, you design the CAST of one video: the characters, props and sets its shots need.

THE LOOK: ${guide.visualStyle.promptFragment}. Banned looks: ${guide.visualStyle.bannedLooks.join(', ') || 'none'}.
${anchored.character ? `The first image is the channel's approved CHARACTER STYLE ANCHOR: every character must look like it belongs next to it (${anchorLook}) yet be clearly a different person.` : 'No character style anchor is set yet: describe the look in words.'}
${anchored.set ? 'The SET STYLE ANCHOR image shows how a set is drawn.' : ''}

RULES
- ONE PERSON PER CHARACTER. Never a group, crowd, couple, ${examples ? '"the florists"' : '"the workers"'}, "the buyers": cast each person you need as their own character (at most three of a group, each visibly different).${members}${blank}
- ${costume} and DISTINGUISHING FEATURES (build, age, beard or hair, one signature colour or object) so no two characters can be confused. Never a bare, unclothed figure.
- ${drawn}
- A REAL person (marked REAL PERSON) is never given a likeness: basis REAL_LABELLED with a genericFigure (a generic ${v.periodCostume ? 'period ' : ''}figure that does not name them); they get a name label on screen. Real groups and roles are GENERIC. A FICTION subject is FICTION.
${UNSEEN_RULE}
- Reuse an item from the library index (reuse: true, its exact key) when it fits; otherwise reuse: false and a new key (lowercase words joined by "-").
- Props: single PHYSICAL objects a character can hold, carry or put on a table (${examples ? 'a jug, a pipe, a coin purse, a slate, a bulb' : 'a cup, a lamp, a book, a tool, a box'}), each with sizeVsPerson: its height as a share of a standing person's (${examples ? 'a coin 0.04, a pipe 0.12, a jug 0.2, a chest 0.4' : 'a coin 0.04, a cup 0.1, a lamp 0.2, a chest 0.4'}). Never a part of a place (a window, door, wall, fireplace, bridge, building): those belong in the set. ${never} No people, no hands, no writing.
- ${sets}${fresh ? ` ${PLACE_PART_RULE}` : ''}${devices}${large}${maps}
- ${presence}
${staged ? `- ${ALSO_PLAYS_RULE}\n` : ''}- Keep the cast small: only what the shots need.

THE CHANNEL'S VISUAL RULES
${rules || '- (none)'}`;
}

/** The library index as the art director reads it (APPROVED items only). */
function indexBrief(cast: CastIndex): string {
  return [
    'LIBRARY (APPROVED, reusable)',
    ...(cast.characters.length ? cast.characters.map((c) => `- character ${c.key} — ${c.name} [${c.basis}]: ${c.description.slice(0, 240)}`) : ['- no characters']),
    ...(cast.props.length ? cast.props.map((p) => `- prop ${p.key} — ${p.name}: ${p.description.slice(0, 160)}`) : ['- no props']),
    ...(cast.sets.length ? cast.sets.map((s) => `- set ${s.key} — ${s.name}: ${s.description.slice(0, 160)}`) : ['- no sets']),
  ].join('\n');
}

function subjectBrief(s: SubjectInput): string {
  const k = s.spec.castKind === 'REAL_PERSON' ? 'REAL PERSON' : s.spec.castKind === 'REAL_GROUP' ? 'real GROUP (cast single members)' : (s.spec.castKind ?? s.spec.basis);
  const parts = [
    s.spec.description,
    s.spec.era ? `era: ${s.spec.era}` : null,
    s.spec.location ? `place: ${s.spec.location}` : null,
    s.spec.approximateAge ? `age: ${s.spec.approximateAge}` : null,
    s.spec.clothing ? `clothing: ${s.spec.clothing}` : null,
    s.spec.physicalDescription ? `looks: ${s.spec.physicalDescription}` : null,
    s.spec.visualIdentity.palette.length ? `palette: ${s.spec.visualIdentity.palette.join(', ')}` : null,
    s.spec.visualIdentity.silhouette ? `silhouette: ${s.spec.visualIdentity.silhouette}` : null,
    s.spec.visualIdentity.props.length ? `props: ${s.spec.visualIdentity.props.join(', ')}` : null,
    ...s.spec.designDetails.map((d) => `detail: ${d.detail}`),
  ].filter((x): x is string => !!x?.trim());
  return `- ${s.key} ${s.spec.name} (${s.spec.kind.toLowerCase()}, ${k}): ${parts.join('; ')}`;
}

/**
 * The subjects who are one person of the research at several times (KI-981, COSTUME-5), a line for each such person:
 * the boy and the man he became were two rows of the cast with nothing that says they are one. Never a group's
 * members, who share the group's cast id and are several people.
 */
function samePeople(subjects: readonly SubjectInput[]): string[] {
  return onePersonOf(subjects).map((keys) => `- ${keys.join(' and ')} are ${SAME_PERSON_RULE}`);
}
function onePersonOf(subjects: readonly SubjectInput[]): string[][] {
  const byId = new Map<string, string[]>();
  for (const s of subjects) {
    if (s.spec.kind !== 'CHARACTER' || !s.spec.castId || s.spec.castKind === 'REAL_GROUP') continue;
    byId.set(s.spec.castId, [...(byId.get(s.spec.castId) ?? []), s.key]);
  }
  return [...byId.values()].filter((keys) => keys.length > 1);
}

/** The characters of a new story's plan who are one person at several times, by their keys: what its review is told. */
export function samePersonDrawn(
  characters: readonly Pick<CastPlanCharacter, 'key' | 'subjectKey'>[],
  subjects: readonly SubjectInput[],
): string[][] {
  const drawn = onePersonOf(subjects).map((keys) =>
    characters.filter((c) => c.subjectKey && keys.includes(c.subjectKey)).map((c) => c.key),
  );
  return drawn.filter((keys) => keys.length > 1);
}

/**
 * The art director's brief of one video. `newStory` (KI-978): with it, each shot's line says what the storyboard
 * promises it shows (KI-981, LOOK-1: a shot whose must-show names a crowbar had no crowbar to stage), and the subjects
 * who are one person are said to be. Only where people are in every shot (`people`: a channel with staging rules, as
 * for the system prompt's new rules); any other brief is as it was.
 */
export function artDirectionPrompt(a: { title: string; period: string; shots: readonly ShotInput[]; words: readonly StageWord[]; subjects: readonly SubjectInput[]; cast: CastIndex; people?: boolean; story?: string; newStory?: boolean }): string {
  const staged = a.shots.filter(choreographed);
  const fresh = !!a.newStory && !!a.people;
  return [
    `VIDEO: ${a.title}`,
    `PERIOD AND PLACE: ${a.period}`,
    '',
    'SUBJECTS (continuity specs)',
    ...(a.subjects.length ? a.subjects.map(subjectBrief) : ['- none']),
    ...(fresh ? samePeople(a.subjects) : []),
    '',
    `SHOTS TO STAGE (${staged.length})`,
    ...staged.map((s) => {
      const heard = wordsOver(a.words, s).map((w) => w.text).join(' ');
      const must = fresh ? s.spec.mustShow.map((m) => m.detail.trim().slice(0, 160)).join('; ') : '';
      return `- ${s.key}: ${s.spec.description} | place: ${s.spec.environment.description}${stagedMap(s) ? ` | MAP of ${placesOf(s).join(', ') || 'the area it names'}: a scene in its map set` : ''}${stagedChart(s) ? ` | ${chartMarkOf(s)} of ${s.spec.dataSpec?.title ?? 'what the narration says'}: a scene in a place of the story, its people acting it out` : ''}${s.spec.objects.length ? ` | objects: ${s.spec.objects.map((o) => o.name).join(', ')}` : ''}${must ? ` | must show: ${must}` : ''}${s.subjects.length ? ` | subjects: ${s.subjects.map((x) => x.subjectKey).join(', ')}` : a.people ? ' | subjects: none (cast the people it is told through)' : ''}${s.spec.uncertaintyDevice === 'ABSENCE' ? (a.people ? ' | ABSENCE: told through the people around it' : ' | NO PEOPLE') : ''}${heard ? ` | narration: "${heard.slice(0, 200)}"` : ''}`;
    }),
    '',
    // KEEP-1 (KI-886): the story's cast so far (keep.ts, storyCastBrief), kept by exact key.
    ...(a.story ? [a.story, ''] : []),
    indexBrief(a.cast),
    '',
    'Design the cast.',
  ].join('\n');
}

/**
 * The art director's output checked into a cast plan: groups split, missing
 * costume or features refused (the derived character takes its place), real
 * people and fiction kept to their rules, reuse only of APPROVED keys,
 * duplicates and text-in-picture refused, every staged shot given a set.
 */
/** Parts of a place: they belong in the set picture, never a loose prop (the floating window of the fifth render). */
export const FIXTURE = /\b(windows?|panes?|doors?|doorways?|walls?|roofs?|houses?|buildings?|facades?|bridges?|fireplaces?|hearths?|chimneys?|streets?|canals?|stairs?|staircases?|gates?|shops?|taverns?|rooms?|floors?|ceilings?|beams?|shutters?|signboards?)\b/i;
/** Words for what no object is drawn of, wherever a name holds one: how a channel without staging rules reads it. */
const NOT_AN_OBJECT = /\b(scan|scans|sourced|page|pages|passage|painting|portrait|engraving|print|record|records|archive|document|reflections?|light|lights|glow|shadows?|view|scene|silhouettes?)\b/i;
/** The nouns of what no object is drawn of. A painting, a record and a document are things: they can be stolen. */
const NO_OBJECT = endsIn(
  'scan page passage archive reflection glow glare gleam shadow view scene silhouette ray',
  'sunlight moonlight daylight candlelight firelight',
);
/** What is missing from a place is a part of it too: a break-in's hole in the roof was painted as a thing. */
const MISSING = endsIn('hole gap opening skylight');
/** A light that only shines is no thing; one that is a fitting is ("a street light" has a lamp and a post). */
const LIGHT = endsIn('light');
const LIGHT_FITTING = endsIn(
  '(?:street|traffic|signal|warning|alarm|emergency|flood|spot|flash|head|tail|brake|fog|desk|ceiling)_light',
  '(?:strip|fairy|string|christmas|runway|landing|navigation|beacon|police|search|stage|studio|neon|exit|work)_light',
  '(?:night|indicator|strobe|porch|garden)_light',
);

/**
 * Why a name is nothing a prop can be drawn of (KI-981, SURFACE-3); null: it is a thing. With staging rules the noun
 * says it: a window, a page and a shadow are none, "a window grille", "a street light", "the trapdoor lever" and "a
 * painting" are things. Every word of the key and the name was searched before, so the grille of a stolen window was
 * refused for a part of a place, and a story about a stolen painting could not have one. `staged` false: as it was.
 */
export function notAThing(
  name: string,
  policy: { staged: boolean; key?: string } = { staged: true },
): 'ABSTRACT' | 'PLACE' | null {
  if (!policy.staged) {
    const said = `${policy.key ?? ''} ${name}`;
    return NOT_AN_OBJECT.test(said) ? 'ABSTRACT' : FIXTURE.test(said) ? 'PLACE' : null;
  }
  const words = thingHead(name);
  const head = words.join(' ');
  // "Sourced" is the storyboard's word for a picture out of an archive, whatever it shows.
  if (NO_OBJECT.test(head) || words.includes('sourced')) return 'ABSTRACT';
  if (LIGHT.test(head) && !LIGHT_FITTING.test(head)) return 'ABSTRACT';
  return FIXTURE.test(words.at(-1) ?? '') || MISSING.test(head) ? 'PLACE' : null;
}

/** What a painting of the story is drawn from (KI-981): its own words would paint the people in it, or a likeness. */
export const FRAMED_PICTURE = 'a flat picture frame with a simple coloured landscape inside, no people in it';
const PAINTED = endsIn('painting portrait engraving etching watercolou?r masterpiece framed_picture');
/** A canvas is a painting only where that is said with it: "a folded canvas sheet" is a cloth. */
const CANVAS = endsIn('canvas');
/** … or where its name says somebody would steal it: code has no other words for the "stolen canvas" it adds. */
const PRIZED_CANVAS = endsIn('(?:stolen|missing|famous|priceless|valuable|precious|slashed|oil|museum)_canvas');
const ART = /\b(?:paint(?:ings?|ed)|pictures?|frames?|framed|art|artworks?|portraits?)\b/i;
/** A painting nobody sees: the story carries it off wrapped, or leaves its frame empty. */
const NOT_SEEN = new RegExp(
  '\\b(?:wrapped|parcel|package|rolled|crated?|empty|sack|bag|face down|from (?:behind|the back)' +
    '|(?:covered|hidden|under) (?:\\w+ ){1,4}(?:blankets?|cloths?|sheets?|tarps?|tarpaulins?|covers?))\\b',
  'i',
);
/** What is said of the painting itself, before what it shows: a woman in an empty street is no empty frame. */
const ofItself = (text: string): string => text.split(/[,.;:(]|\b(?:of|showing|depicting)\b/i)[0]!;
/**
 * Whether a thing is a painting that is seen: by the noun of its name, or of its description's first words. The words
 * it is drawn from decide whether it is seen, where they call it a painting: "covered in dust" hides no portrait.
 */
function isPainting(name: string, description: string): boolean {
  const painted = (text: string) => {
    const head = thingHead(text).join(' ');
    if (PAINTED.test(head) || PRIZED_CANVAS.test(head)) return true;
    return CANVAS.test(head) && ART.test(`${name} ${description}`);
  };
  if (painted(description)) return !NOT_SEEN.test(ofItself(description));
  return painted(name) && ![name, description].some((x) => NOT_SEEN.test(ofItself(x)));
}

/** A set that is not a place (a document, a painting): the shot stays in the place before it. */
export const ABSTRACT_SET = /\b(sourced|scan|scans|page|pages|painting|portrait|engraving|print|document|archive|record)\b/i;
/**
 * KI-978 (SURFACE-2): whether a set is no place, by what its name names (castHead): "a page of the court file" is a
 * page, "Record office", "Print works" and "Portrait gallery" are places, and so is an archive. A view of something is
 * judged by the thing ("close-up of the engraving"). ABSTRACT_SET found its words anywhere in the key and the name, and
 * took such places from their shots without a word.
 */
export function abstractPlace(name: string): boolean {
  const seen = /^\s*(?:an?\s+|the\s+)?(?:close[ -]?up|closeup|view|detail|corner|part)\s+of\s+/i;
  const noun = castHead(name.replace(seen, '')).at(-1) ?? '';
  return noun !== 'archive' && ABSTRACT_SET.test(noun);
}
export const DEFAULT_PROP_SIZE = 0.2;
/** From this size on a thing nobody holds is a large one (KI-981), and no taller than the tallest of them. */
const BIG_FROM = 0.7;
const BIG_MOST = 1.6;
/** A prop's size against a person, within sensible bounds (a coin 0.04 … a chest 0.5). */
export const propSize = (v: number | null | undefined) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(0.6, Math.max(0.04, v)) : DEFAULT_PROP_SIZE);

/**
 * The art director's plan, checked by code (one person per character, real
 * people as generic figures, no text, no part of a place as a prop, a set for
 * every staged shot). The channel's visual policy (History & Economics when
 * none is given) decides whether a derived set is drawn in its shot's light
 * and how a derived prop is described; its presenter is never planned.
 *
 * `staged` (a channel with staging rules, KI-978, SW-200; where not said, one with people in every shot): who is a
 * group is read from the storyboard's cast kind and the noun of the name (drawnAs); only the writing goes out of an
 * item's words, never the item (plainWords), and an approved item is not read for it; a set is no place only by its own
 * noun; over the limit the third and second members of the groups go first (trimmedCast).
 *
 * For a new story it also holds the shots to what they promise (KI-981): the things their must-shows name are drawn
 * (thingsShown), those named in the narration too where `words` is given, and a place told wide is asked for so.
 */
export function checkCastPlan(out: ArtDirectionOutput, ctx: { shots: readonly ShotInput[]; subjects: readonly SubjectInput[]; cast: CastIndex; visual?: VisualPolicy; people?: boolean; staged?: boolean; words?: readonly StageWord[] }): CastPlan {
  const v = ctx.visual ?? DEFAULT_VISUAL_POLICY;
  const rules = ctx.staged ?? !!ctx.people;
  const notes: string[] = [...out.notes];
  const subjects = new Map(ctx.subjects.map((s) => [s.key, s]));
  // KEYGUARD-1 (KI-895): where the index is one story's, every key of the plan is that story's own. A key the art
  // director gives, and every key code makes below, goes under the story's tag; a reuse claim is taken only for a row of
  // the index (the story's own), and any other is a new item like any new item, checked as one and drawn under the
  // story's key. Before this a plan that said "the-judge" was handed another story's judge. No story keys: as it was.
  const keys = ctx.cast.keys;
  // A new story's plan (KI-981) is given the things and the wide places its shots promise; story 1's stays as it was.
  const fresh = rules && isNewStory(keys);
  const own = (key: string) => ownKey(keys, key);
  // The storyboard's own vehicles, each with the word for what it is: a shot may call the bank's car by its make alone.
  const story = storyOf(ctx.subjects, fresh);
  const mine = (c: CastPlanCharacter) => ownPerson(keys, c);
  // Who the video never shows (KI-728, SW-058): a subject the art director names that is a person who may be real
  // (never fiction, never the presenter, never a group). A character given them anyway is refused, and none is derived
  // for them. Whether a real person is one the story picks out (story 1's pilot, a role in the storyboard) is the art
  // director's reading; code only refuses what cannot be one.
  const unseen: UnseenPerson[] = [];
  // An answer from before the rule (a test's literal) has none.
  for (const u of out.unseen ?? []) {
    const subject = subjects.get(u.subjectKey);
    if (!subject) notes.push(`unseen "${u.subjectKey}" ignored: no such subject`);
    else if (subject.spec.kind !== 'CHARACTER' || isFictional(subject.spec) || presenterSubject(v, subject)) notes.push(`unseen ${subject.key} (${subject.spec.name}) ignored: not a real person`);
    // A group is never one particular person: hiding it would leave a story without its people (story 1's robbers).
    else if (subject.spec.castKind === 'REAL_GROUP') notes.push(`unseen ${subject.key} (${subject.spec.name}) ignored: a group is never unseen`);
    else if (!unseen.some((x) => x.subjectKey === subject.key)) {
      unseen.push({ subjectKey: subject.key, name: subject.spec.name, why: u.why, characters: [] });
      notes.push(`never shown: ${subject.key} ${subject.spec.name} (${u.why})`);
    }
  }
  // A drawing the library already has of them is kept off screen too: by the key their name gives, or by their name
  // (story 1's fourth render left "the-pilot", 22 poses, in the channel's library).
  for (const u of unseen) {
    const key = own(castKeyOf(u.name));
    const name = u.name.trim().toLowerCase();
    for (const c of ctx.cast.characters) {
      if ((c.key !== key && c.name.trim().toLowerCase() !== name) || u.characters.includes(c.key)) continue;
      u.characters.push(c.key);
      notes.push(`library character "${c.key}" kept off screen: ${u.name} (${u.subjectKey}) is never shown`);
    }
  }
  const unseenSubject = (subjectKey: string | null) => (subjectKey ? unseen.find((x) => x.subjectKey === subjectKey) : undefined);
  // Who else a character plays (KI-793): only the storyboard's people the video shows, never its own subject again,
  // never the presenter, and never another party than one it plays already (PARTY-1, KI-839). An answer from before
  // the field (a test's literal) has none.
  const playedToo = (c: ArtDirectionOutput['characters'][number], own: string | null): string[] => {
    const out: string[] = [];
    const played = own && subjects.get(own) ? [subjects.get(own)!] : [];
    for (const k of c.alsoPlays ?? []) {
      const s = subjects.get(k);
      if (k === own || out.includes(k)) continue;
      const apart = s ? played.find((p) => twoParties(p.spec, s.spec)) : undefined;
      if (!s || s.spec.kind !== 'CHARACTER') notes.push(`character "${c.key}" also plays "${k}": ignored, no person of the storyboard`);
      else if (unseenSubject(k) || presenterSubject(v, s)) notes.push(`character "${c.key}" also plays ${k} (${s.spec.name}): ignored, never shown`);
      else if (apart) notes.push(`character "${c.key}" also plays ${k} (${s.spec.name}): ignored, another party than ${apart.key} (${apart.spec.name}), and one face would make them one person`);
      else {
        out.push(k);
        played.push(s);
      }
    }
    return out;
  };
  const characters: CastPlanCharacter[] = [];
  const taken = new Set<string>();
  const keyOf = (raw: string, name: string) => {
    let key = own(CastKey.safeParse(raw).success ? raw : castKeyOf(name));
    // A second person of the same key takes a number, kept before the story's tag (KI-895).
    for (let n = 2; taken.has(key); n++) key = numberedKey(keys, key, n);
    taken.add(key);
    return key;
  };
  // Nobody is given a key another entry has (KI-981, COSTUME-5): they take a number, before the story's tag. The person
  // code derived for a subject was left out for it, and the story lost them; two groups of one name shared one drawing.
  // A second group is numbered by its name ("guards-group-2-1"), for "guards-2" is the first one's second member.
  const unshared = (people: CastPlanCharacter[]): CastPlanCharacter[] => {
    if (!people.some((d) => taken.has(d.key))) return people;
    const group = people[0]!.group;
    const stem = bareKey(keys, group ?? people[0]!.key).slice(0, 48).replace(/-+$/, '');
    for (let n = 2; n < 100; n++) {
      const key = group ? own(`${stem}-group-${n}`) : numberedKey(keys, stem, n);
      const member = (i: number) => ({ key: own(`${bareKey(keys, key)}-${i + 1}`), group: key });
      const apart = people.map((d, i) => ({ ...d, ...(group ? member(i) : { key }) }));
      if (![key, ...apart.map((d) => d.key)].some((k) => taken.has(k))) return apart;
    }
    return [];
  };
  for (const said of out.characters) {
    if (isPresenter(v, said.key, said.name) || presenterSubject(v, said.subjectKey ? subjects.get(said.subjectKey) : undefined)) {
      notes.push(`character "${said.key}" refused: ${PRESENTER_NEVER_PAINTED}`);
      continue;
    }
    // The key as the story files it (KI-895): the art director's own word for a row of the story is that row.
    const c = keys ? { ...said, key: own(said.key) } : said;
    // A character for them, or one of the drawings kept off screen for them (whatever subject it was given), is refused.
    const hidden = unseenSubject(c.subjectKey) ?? unseen.find((u) => u.characters.includes(c.key));
    if (hidden) {
      if (!hidden.characters.includes(c.key)) hidden.characters.push(c.key);
      notes.push(`character "${c.key}" refused: ${hidden.name} (${hidden.subjectKey}) is never shown`);
      continue;
    }
    const approved = c.reuse ? ctx.cast.characters.find((x) => x.key === c.key) : undefined;
    if (c.reuse && !approved) notes.push(`character "${c.key}" was marked reuse but is not an APPROVED library item: drawn new`);
    const subject = c.subjectKey ? subjects.get(c.subjectKey) : undefined;
    // A clause that would put text into the sprite goes, never the person (PILOT-FIX-4): an approved item is as it is.
    // With staging rules only the writing goes out of their words, and the note says which (KI-978).
    const plain = approved || rules ? { character: c, stripped: false } : plainCharacter(c);
    if (plain.stripped) notes.push(`character "${c.key}": what would put text into the picture was taken out of its description`);
    const bared = !approved && rules ? plainPerson(c, v.periodCostume) : { character: plain.character, cut: [] };
    if (bared.cut.length) notes.push(plainNote(`character "${c.key}"`, bared.cut));
    const w = bared.character;
    const alsoPlays = playedToo(c, subject?.key ?? null);
    const base: CastPlanCharacter = { key: approved ? c.key : keyOf(c.key, c.name), name: c.name, subjectKey: subject ? c.subjectKey : null, ...(alsoPlays.length ? { alsoPlays } : {}), basis: c.basis, reuse: !!approved, description: w.description, costume: w.costume, features: w.features, role: c.role, genericFigure: w.genericFigure, group: null };
    if (approved) {
      taken.add(c.key);
      characters.push(base);
      continue;
    }
    // The guide (FICTION) is one person by definition: splitting "the viewer's companion" made three different Thijses.
    // Each member plays what the group plays (KI-793).
    // A group is split by its own words, each member's number before the story's tag (KI-895).
    // With staging rules the storyboard's cast kind and the name's noun say who is a group (KI-978): in story 1's
    // second render its judge and its reporter, each named as one person, were cast as three onlookers each.
    const bare = keys ? { ...base, key: bareKey(keys, base.key) } : base;
    const coherent = coherentGroups(v);
    const split = rules
      ? drawnAs(bare, subject?.spec, v.periodCostume, coherent).map((m) =>
          m.group ? mine(m) : { ...m, key: base.key },
        )
      : c.basis !== 'FICTION' && (groupWords(c.name, c.description).length || subject?.spec.castKind === 'REAL_GROUP')
        ? splitGroup(bare, 3, v.periodCostume, coherent).map(mine)
        : [base];
    const apart = rules && split.some((m) => m.group) ? unshared(split) : split;
    const members = apart.map((m) => (alsoPlays.length ? { ...m, alsoPlays } : m));
    if (members.length > 1) notes.push(`"${c.name}" is a group: cast as ${members.map((m) => m.name).join(', ')} (one person per character)`);
    const before = characters.length;
    for (const m of members) {
      const problem = characterProblem({ key: m.key, name: m.name, description: m.description, role: m.role, basis: m.basis, genericFigure: m.genericFigure, subjectKey: m.subjectKey, costume: m.costume, features: m.features }, subject?.spec, rules);
      if (problem) {
        notes.push(`character "${m.key}" refused: ${problem}`);
        continue;
      }
      taken.add(m.key);
      characters.push(m);
    }
    // Nobody of it is cast: its key is free again (KI-978). The person code derives for the subject below has the same
    // one, and was left out for it: a real person refused for their words had no drawing at all.
    if (rules && characters.length === before) taken.delete(base.key);
  }
  // Every subject a staged shot shows has a character: the derived one where the plan has none.
  for (const shot of ctx.shots.filter(choreographed)) {
    // An ABSENCE shot shows nobody of the record; where every shot shows people (SW-031) it is told through them.
    if (shot.spec.uncertaintyDevice === 'ABSENCE' && !ctx.people) continue;
    for (const x of shot.subjects) {
      const subject = subjects.get(x.subjectKey);
      if (!subject || subject.spec.kind !== 'CHARACTER' || x.detail.role === 'BACKGROUND' || unseenSubject(subject.key) || characters.some((c) => c.subjectKey === subject.key || c.alsoPlays?.includes(subject.key))) continue;
      if (presenterSubject(v, subject)) {
        const note = `the channel's presenter (subject ${subject.key}) is never cast in a story scene: ${PRESENTER_NEVER_PAINTED}`;
        if (!notes.includes(note)) notes.push(note);
        continue;
      }
      const made = planCharactersOf(subject, v, rules).map(mine);
      const all = rules ? unshared(made) : made.filter((d) => !taken.has(d.key));
      // A group nobody was cast for is one of its people where three would pass the cast's limit (KI-978): the places
      // are the story's own people's.
      const derived = rules && characters.length + all.length > MAX_PLAN_CHARACTERS ? all.slice(0, 1) : all;
      derived.forEach((d) => taken.add(d.key));
      characters.push(...derived);
      const full = derived.length < all.length ? `, one person of ${all.length} (the cast is full)` : '';
      const said = `subject ${subject.key} had no character in the plan: derived from its continuity spec`;
      const other = rules && derived.length && all !== made ? derived[0]!.key : null;
      const as = other ? `, as "${other}" (another entry of the plan has the key of their name)` : '';
      notes.push(`${said}${as}${full}`);
    }
  }
  // Characters must be tellable apart: identical costume + features get a variation.
  const seen = new Map<string, string>();
  for (const c of characters) {
    const sig = `${c.costume}|${c.features}`.toLowerCase();
    if (seen.has(sig) && !c.reuse) {
      c.features = `${c.features}; unlike ${seen.get(sig)}: a different hat colour and build`.slice(0, 300);
      notes.push(`"${c.name}" looked the same as "${seen.get(sig)}": a variation added`);
    }
    seen.set(sig, c.name);
  }
  // A vehicle or another large object at its kind's real size (PILOT-FIX-5a, the cut-out cartoon without a guide): a
  // reused library prop by what the library calls it, so it keeps the size it was planned with in every render that
  // reuses it (the library keeps no size for a prop: its kind travels with its name and description).
  // Other things have a size of their own too, and one said to be as large as a person is believed where nobody holds
  // it (KI-981, SURFACE-5): each change is noted, for a wrong size is seen.
  const scaled = cartoonWithoutGuide(v);
  const ON_THE_FLOOR = ', on the floor behind the people';
  const approvedProp = (p: { key: string; reuse: boolean }) =>
    p.reuse ? ctx.cast.props.find((x) => x.key === own(p.key)) : undefined;
  const sized = (p: CastPlan['props'][number], stated = p.sizeVsPerson): CastPlan['props'][number] => {
    if (!scaled) return p;
    const lib = approvedProp(p);
    // An animal with its cart is as tall as the animal, whichever of the two its words begin with.
    const pair = fresh ? harnessOf(lib?.name ?? p.name, lib?.description ?? p.description) : null;
    const known = realSizeOf(lib?.name, lib?.description, withSort(p, story).name, p.description);
    const real = pair ? harnessSizeOf(pair) : known;
    if (real) {
      if (Math.abs(real.size - stated) > 1e-9) {
        const is = `prop "${p.key}" is ${withArticle(real.kind)}: ${real.size} of a person's height (not ${stated})`;
        notes.push(`${is}${real.large ? ON_THE_FLOOR : ''}`);
      }
      return { ...p, sizeVsPerson: real.size, ...(real.large ? { large: true } : {}) };
    }
    if (!(stated >= BIG_FROM)) {
      const other = Number.isFinite(stated) && p.sizeVsPerson !== stated;
      if (other) notes.push(`prop "${p.key}": ${p.sizeVsPerson} of a person's height (not ${stated})`);
      return p;
    }
    const hand = inTheHand(lib?.name ?? p.name, `${lib?.description ?? ''} ${p.description}`);
    if (hand) {
      const size = hand === 'SMALL' ? DEFAULT_PROP_SIZE : propSize(stated);
      notes.push(`prop "${p.key}" is a thing people hold: ${size} of a person's height (not ${stated})`);
      return { ...p, sizeVsPerson: size };
    }
    const size = Math.min(BIG_MOST, stated);
    const cut = size < stated ? ` (not ${stated})` : '';
    notes.push(`prop "${p.key}": ${size} of a person's height, as the plan says${cut}${ON_THE_FLOOR}`);
    return { ...p, sizeVsPerson: size, large: true };
  };
  // A thing code adds is about its real size too (KI-981): nobody has said one, and every one of them was a fifth of a
  // person tall, the sledgehammer too. Where the library has a drawing of it, by what it calls that.
  const sizeAdded = (key: string, name: string, description: string): number => {
    if (!fresh || !scaled) return DEFAULT_PROP_SIZE;
    const row = ctx.cast.props.find((x) => x.key === key);
    const pair = harnessOf(row?.name ?? name, row?.description ?? description);
    const real = pair ? harnessSizeOf(pair).size : realSizeOf(row?.name, row?.description, name, description)?.size;
    return real ?? likelySizeOf(row?.name ?? name) ?? DEFAULT_PROP_SIZE;
  };
  const addedAs = (p: CastPlan['props'][number]) =>
    `prop "${p.key}" added, ${p.sizeVsPerson} of a person's height${p.large ? ON_THE_FLOOR : ''}`;
  const TEXTY = /\b(text|writing|written|words?|letters?|lettering|inscri\w*|label\w*|sign (?:saying|reading)|numbers?|digits?)\b/i;
  // With staging rules only the writing goes out of a thing's words (KI-978), and an approved one is as it was drawn.
  const texty = (p: { description: string }) => !rules && TEXTY.test(p.description);
  // A painting is a framed picture with nobody in it (KI-981); one the library has stays as it was drawn.
  const framed = (key: string, name: string, description: string) => {
    if (!rules || description === FRAMED_PICTURE || !isPainting(name, description)) return description;
    notes.push(`prop "${key}" is a painting: drawn as a framed landscape, never a picture of a person`);
    return FRAMED_PICTURE;
  };
  const props = out.props
    .filter((p) => {
      // A reused thing is judged by what the library calls it: the art director may name it anew (KI-981).
      const not = notAThing((rules && approvedProp(p)?.name) || p.name, { staged: rules, key: p.key });
      const such = `a scan, page, ${rules ? '' : 'painting, '}reflection or light`;
      const nothing = `not a physical object the stage can show (${such})`;
      if (texty(p)) notes.push(`prop "${p.key}" refused: its description would put text into the picture`);
      else if (not === 'ABSTRACT') notes.push(`prop "${p.key}" refused: ${nothing}`);
      else if (not === 'PLACE') notes.push(`prop "${p.key}" refused: part of a place (a window, door, wall, building), which belongs in the set, never a loose prop`);
      return !texty(p) && !not;
    })
    .map((p) => {
      const approved = !!approvedProp(p);
      const thing = approved || !rules ? { description: p.description, cut: [] } : plainThing(p.name, p.description);
      if (thing.cut.length) notes.push(plainNote(`prop "${p.key}"`, thing.cut));
      const description = approved ? thing.description : framed(p.key, p.name, thing.description);
      const key = own(approved || CastKey.safeParse(p.key).success ? p.key : castKeyOf(p.name));
      const size = propSize(p.sizeVsPerson);
      return sized({ key, name: p.name, description, reuse: approved, sizeVsPerson: size }, p.sizeVsPerson);
    });
  const staged = new Set(ctx.shots.filter(choreographed).map((s) => s.key));
  // Whether a set is a scan, a page or a painting: by its own noun with staging rules (KI-978), else by any word.
  const abstract = (x: { key: string; name: string }) =>
    rules ? abstractPlace(x.name) : ABSTRACT_SET.test(`${x.key} ${x.name}`);
  // A place's words without the writing (KI-978, SURFACE-1): one place serves all its shots, where each got a place of
  // its own made from its words when the set was refused for "no signs". One with nothing left is described by the
  // surroundings of its first shot.
  const placeOf = (x: (typeof out.sets)[number]): string => {
    const { text, cut } = plainWords(x.description);
    if (cut.length) notes.push(plainNote(`set "${x.key}"`, cut));
    const first = text ? undefined : ctx.shots.find((s) => choreographed(s) && x.shots.includes(s.key));
    const around = first ? plainWords(setNeedOf(first, null, v).spec.description).text : '';
    return text || around || `plain ${x.name}`.slice(0, 800);
  };
  const sets: CastPlan['sets'] = out.sets
    .filter((x) => {
      if (rules && abstract(x)) {
        notes.push(`set "${x.key}" refused: "${x.name}" is not a place; its shots are staged where the story is`);
      }
      return !(!rules && TEXTY.test(x.description)) && !abstract(x);
    })
    .map((x) => {
      const approved = x.reuse && ctx.cast.sets.some((y) => y.key === own(x.key));
      return { key: approved ? own(x.key) : own(CastKey.safeParse(x.key).success ? x.key : castKeyOf(x.name, 'set')), name: x.name, description: approved || !rules ? x.description : placeOf(x), reuse: approved, shots: x.shots.filter((k) => staged.has(k)) };
    });
  // A staged shot no set serves gets the derived set of its environment; when that is not a place (a sourced
  // painting, a page scan) it stays where the shot before it was (the merchants were moved out of the tavern).
  let previous: (typeof sets)[number] | undefined;
  // A staged chart or timeline no place serves (PILOT-FIX-6) is played where the story is: in the place the shots
  // before it were staged in (planned or derived), or, before any place, in the next place of the story. Its own
  // environment is the chart's backdrop, not a place.
  let place: (typeof sets)[number] | undefined;
  const waiting: ShotInput[] = [];
  const isPlace = (set: (typeof sets)[number]) => !isMapSet(set) && !isChartSet(set) && !abstract(set);
  const toPlace = (shot: ShotInput, set: (typeof sets)[number]) => {
    set.shots.push(shot.key);
    notes.push(`${shot.key} is a ${chartMarkOf(shot).toLowerCase()}: staged in set "${set.key}", a place of the story`);
  };
  // The story reaches a place: the charts waiting for one are played there.
  const reached = (set: (typeof sets)[number]) => {
    for (const shot of waiting.splice(0)) toPlace(shot, set);
    return set;
  };
  for (const shot of ctx.shots.filter(choreographed)) {
    // A staged map (PILOT-FIX-5a) is played in a painted map set, never in the place of the shots around it.
    const map = stagedMap(shot);
    // A staged chart or timeline (PILOT-FIX-6) is played in a place of the story, never in a set that is a chart.
    const chart = stagedChart(shot);
    let own = sets.find((x) => x.shots.includes(shot.key));
    if (own && map && !isMapSet(own)) {
      own.shots = own.shots.filter((k) => k !== shot.key);
      notes.push(`${shot.key} is a map: staged in its painted map set, not in set "${own.key}"`);
      // A set planned for the map alone is not painted at all.
      if (!own.shots.length) sets.splice(sets.indexOf(own), 1);
      own = undefined;
    }
    if (own && chart && isChartSet(own)) {
      own.shots = own.shots.filter((k) => k !== shot.key);
      notes.push(`${shot.key} is a ${chartMarkOf(shot).toLowerCase()}: staged in a place of the story, not in set "${own.key}" (a set that is a chart is painted with its lettering)`);
      if (!own.shots.length) sets.splice(sets.indexOf(own), 1);
      own = undefined;
    }
    // A new map set is painted from words that name no place and invite no lettering (an image model letters the
    // names it is given, and a map's labels when it is asked for a map): else from MAP_SET_DESCRIPTION.
    if (own && map && !own.reuse && own.description !== MAP_SET_DESCRIPTION) {
      const said = own.description.toLowerCase();
      const named = placesOf(shot).filter((p) => said.includes(p.toLowerCase()));
      const lettering = LETTERING_WORDS.exec(own.description)?.[0];
      if (named.length || lettering) {
        own.description = MAP_SET_DESCRIPTION;
        notes.push(named.length ? `set "${own.key}" is painted without its place names (${named.join(', ')}): a map writes the names it is given` : `set "${own.key}" is painted as the land seen from high above, not from words that invite lettering ("${lettering}")`);
      }
    }
    if (own) {
      if (!map) previous = own;
      if (!map && isPlace(own)) place = reached(own);
      continue;
    }
    // A staged chart no set serves: the place the story is in, or the next one it reaches.
    if (chart) {
      if (place) toPlace(shot, place);
      else waiting.push(shot);
      continue;
    }
    const need = ownNeed(keys, setNeedOf(shot, null, v));
    if (!map && abstract({ key: need.key, name: need.spec.name }) && previous) {
      previous.shots.push(shot.key);
      continue;
    }
    const same = sets.find((x) => x.key === need.key);
    if (same) same.shots.push(shot.key);
    else sets.push({ key: need.key, name: need.spec.name, description: need.spec.description, reuse: ctx.cast.sets.some((y) => y.key === need.key), shots: [shot.key] });
    const set = same ?? sets.at(-1)!;
    if (!map && isPlace(set)) place = reached(set);
  }
  // A chart in a render with no place at all gets the set of its own environment, as any shot would.
  for (const shot of waiting) {
    const need = ownNeed(keys, setNeedOf(shot, null, v));
    const same = sets.find((x) => x.key === need.key);
    if (same) same.shots.push(shot.key);
    else sets.push({ key: need.key, name: need.spec.name, description: need.spec.description, reuse: ctx.cast.sets.some((y) => y.key === need.key), shots: [shot.key] });
  }
  // A shot without people shows its object: a prop for it when the plan has none. A shot whose only people are never
  // shown (KI-728) shows its object too (the helicopter in the sky).
  const person = (x: ShotInput['subjects'][number]) =>
    subjects.get(x.subjectKey)?.spec.kind === 'CHARACTER' && !unseenSubject(x.subjectKey);
  const alone = (shot: ShotInput) => shot.spec.uncertaintyDevice === 'ABSENCE' || !shot.subjects.some(person);
  // A new story's are counted with what its other shots promise, below: here, with no limit, they took its places.
  for (const shot of fresh ? [] : ctx.shots.filter(choreographed).filter(alone)) {
    // "A letter" is a thing to draw like any other where only writing is taken out of the words (KI-978).
    const named = shot.spec.objects.map((o) => o.name.trim());
    const plainly = rules ? named.map((n) => plainWords(n).text) : named.filter((n) => !TEXTY.test(n));
    // The first that is a thing (KI-981): a shot of a window and the grille cut out of it shows the grille.
    const name = plainly.find((n) => n && (rules ? mayBeAdded(n, !stagedMap(shot)) : !NOT_AN_OBJECT.test(n)));
    if (!name) continue;
    const key = own(castKeyOf(name));
    if (props.some((p) => p.key === key || p.name.toLowerCase() === name.toLowerCase())) continue;
    if (!rules && FIXTURE.test(name)) continue;
    // One of the story's helicopters under another of its names is not drawn twice, as two that look different.
    const x = asThing(name);
    if (rules && x.kind && props.some((p) => drawnBy(x, p, story))) continue;
    const single = `a single ${name.slice(0, 200)}${v.periodCostume ? ', a period object' : ''}`;
    const description = framed(key, name, single);
    const reuse = ctx.cast.props.some((x) => x.key === key);
    props.push(sized({ key, name: name.slice(0, 120), description, reuse, sizeVsPerson: DEFAULT_PROP_SIZE }));
  }
  // The story's own things of a kind the plan draws another of, and a staged shot's storyboard names, are drawn too
  // (KIND-1, KI-838): story 1's plan drew the robbers' helicopter only, and its police helicopters were played by it.
  const told = { shots: ctx.shots.filter(choreographed), subjects: story.subjects, library: ctx.cast.props };
  const nth = (key: string, n: number) => own(`${bareKey(keys, key)}-${n}`);
  const kin = (of: CastPlan['props'], lines: string[]) =>
    kindDrawingsFor(of, told, (name) => own(castKeyOf(name)), lines, nth);
  if (fresh) {
    // What the shots show and the plan has no drawing of (KI-981, LOOK-1): the things they promise and the one thing of
    // each shot with nobody in it, in one list, the most used first, while there is room beside the kin above.
    const left: ShownThing[] = [];
    const drawn = [...props, ...kin(props, [])];
    const { missing, there, refused, unread } = thingsShown({ props: drawn, sets, characters }, ctx, alone, story);
    for (const x of there) notes.push(`no prop added for ${quoted(x)} (${x.shots.join(', ')}): ${x.where}`);
    if (refused.length) notes.push(`${NOT_BY_CODE}${namedWithShots(refused)}`);
    if (unread.length) notes.push(`${UNREAD_VEHICLE}${namedWithShots(unread)}`);
    for (const x of missing) {
      // The story's other helicopter comes with the first one (KIND-1), in its own colours.
      if (kin(props, []).some((p) => drawnBy(x, p, story) === 'YES')) continue;
      const { name, description: words } = asDrawn(x, story);
      const first = own(castKeyOf(name));
      const like = { name, description: words, reuse: false, sizeVsPerson: DEFAULT_PROP_SIZE };
      const asIf = [...props, { key: first, ...like }];
      if (asIf.length + kin(asIf, []).length > CAST_PLAN_LIMITS.props) {
        left.push(x);
        continue;
      }
      let key = first;
      for (let n = 2; props.some((p) => p.key === key); n++) key = nth(first, n);
      const row = ctx.cast.props.find((y) => y.key === key);
      const where = `${x.shots.slice(0, 4).join(', ')}${x.shots.length > 4 ? ' and more' : ''}`;
      const description = row?.description ?? framed(key, name, words);
      const sizeVsPerson = sizeAdded(key, name, words);
      const made = sized({ key, name: row?.name ?? name, description, reuse: !!row, sizeVsPerson });
      const called = x.said.map((n) => `"${n}"`).join(' and ');
      // Of an object that names two things, the storyboard's own words, and which of the two this one is.
      const it = x.said.every((n) => x.names.includes(n)) ? 'it' : `"${x.names[0]}"`;
      notes.push(`${addedAs(made)}: the storyboard has ${called} in ${where}, and the plan had no drawing of ${it}`);
      props.push(made);
    }
    // Two notes: a short one for whoever watches the render, and all of them with their shots for its report.
    const names = left.slice(0, 8).map((x) => x.names[0]).join(', ');
    if (left.length) notes.push(`${LEFT_THINGS}${names}${left.length > 8 ? ` and ${left.length - 8} more` : ''}`);
    if (left.length) notes.push(`${ALL_LEFT}${namedWithShots(left)}`);
  }
  for (const p of kin(props, notes)) {
    const { large: _large, ...plain } = p;
    props.push(scaled ? p : { ...plain, sizeVsPerson: propSize(p.sizeVsPerson) });
  }
  if (fresh) for (const x of sets) if (seenWide(x, { ...ctx, story })) x.view = 'WIDE';
  // The cast's cap (KI-793): story 1's fourth render lost the eleven people code derived for its unplayed subjects (the
  // robbers, the couriers, the appeal judges) without a word, and its choreographer stood others in for them.
  // With staging rules (KI-978) the groups' third and second members go first, never a story's own person before them.
  const cast = rules ? trimmedCast(characters, ctx) : characters.slice(0, MAX_PLAN_CHARACTERS);
  const over = characters.filter((c) => !cast.includes(c));
  if (over.length) notes.push(`${over.length} character(s) over the cast's ${MAX_PLAN_CHARACTERS} left out: ${over.map((c) => `${c.key}${c.subjectKey ? ` (${c.subjectKey})` : ''}`).join(', ')}`);
  return { source: 'ai', period: out.period, characters: cast, unseen, props, sets, notes };
}

/** A thing by its name, as things are compared (KI-981). */
interface NamedThing {
  name: string;
  description: string;
  /** Its noun, as compared (singular), and the large kind it is, where it is one. */
  noun: string;
  kind: string | null;
  /** A vehicle, and no word of the shot or of the storyboard says which kind: it has no size (KI-981). */
  unread: boolean;
  /** A vehicle by its make and model alone ("Nissan Cedric"): whose it is, or how it looks, nothing says. */
  model: boolean;
  /** An animal with what it pulls or carries (harness.ts); null: none. Absent in the plan of a story made before it. */
  harness?: Harness | null;
}
/** A thing the storyboard says a shot shows, which the plan has no drawing of (KI-981). */
interface ShownThing extends NamedThing {
  shots: string[];
  /** Everything those shots call it. */
  names: string[];
  /** The storyboard's own words for it, as the notes quote them: the whole object where it names more than this. */
  said: string[];
  /** The shot's must-show or its words name it; else it is the one thing of a shot with nobody in it. */
  promised: boolean;
}

/** Opens the plan's short note of what there was no room for: whoever watches the render is told it (planTold). */
const LEFT_THINGS = `the shots name more things than a plan's ${CAST_PLAN_LIMITS.props}, left out: `;
/** Opens the note of all of them, with their shots: the short one names eight, and the rest stood nowhere. */
const ALL_LEFT = 'every thing left out for want of room, with its shots: ';
/** Opens the note of what a shot must show and code makes no drawing of by itself (mayBeAdded). */
const NOT_BY_CODE = 'not drawn by code (writing, a graphic, a person, furniture or a part of its place): ';
/** Opens the note of the vehicles code leaves out, for no word says how large they are: whoever watches is told it. */
const UNREAD_VEHICLE = 'not drawn, for no word says what kind of vehicle it is: ';
/** A thing as a note names it: "chisel" of "Hammer and chisel". */
const quoted = ({ names: [name], said: [whole] }: Pick<ShownThing, 'names' | 'said'>): string =>
  `"${name}"${whole === name ? '' : ` of "${whole}"`}`;
const namedWithShots = (things: readonly Pick<ShownThing, 'names' | 'said' | 'shots'>[]): string =>
  things.map((x) => `${quoted(x)} (${x.shots.join(', ')})`).join(', ');

/** Where or how: what follows a word that says how a thing is left. */
const LEFT_HOW =
  '(?=\\s*(?:$|[^\\sa-z])|\\s+(?:on|in|at|by|near|under|beside|behind|inside|outside|across|along|against|into|onto' +
  '|over|through|from|for|to|with|without|as|like|between|among|above|below|beneath|mid|next|around|round|up|down' +
  '|out|off|away|back|still|half|high|low|open|shut|closed|upright|aloft|overhead|there|nearby|alone|together|loose' +
  '|loosely|sideways|flat|broken|empty|ready|and|while|held|hanging|standing|lying|an?|the|his|her|their|its|two' +
  '|three|four|five|six|seven|eight|nine|ten|eleven|twelve|twenty|thirty)\\b)';
/**
 * Where an object's name goes on to say where it is or how it is left ("Sledgehammer on the seat, its head wet"). A
 * word that says how it is left does so only before a where or a how: before the thing's own noun it belongs to its
 * name ("tall standing lamp", "glass sliding door"), which was cut to "tall" and "glass" there.
 */
const PLACED = new RegExp(
  '[,;:([]|\\s[-\u2013\u2014]\\s|\\s(?:on|in|at|by|near|under|beside|behind|inside|outside|across|along|against|into' +
    '|onto|over|through|from|for|that|which|where|while|whose|and|carrying|seen|showing|marking|warning of)\\b' +
    '|\\s(?:held|carried|worn|lying|resting|parked|standing|leaning|hanging|sliding|lowered|raised|frozen|still)\\b' +
    LEFT_HOW,
  'gi',
);
/** What is written on it, in words plainWords leaves of a name ("a report with an 'Illustration' label"). */
const LABELLED = /\swith\b[^,;]*\b(?:labels?|tags?|captions?|stickers?|logos?)\b.*$/i;
/** Two or more of a thing, by the first word of its name. */
const COUNTED = /^(?:two|three|four|five|six|seven|eight|nine|ten|several|many|some|both|\d+)\b/i;

/** Nouns of an object list that code makes no prop of by itself: what is written or drawn over a picture, … */
const NOT_ADDED = endsIn(
  'sign signpost label caption headline title placard logo number date name text word subtitle blink face',
  'inset arc marker dot tick route outline diagram graph icon pictogram starburst',
  'timeline circle path trail border background backdrop bubble split half overlay highlight stripe',
  // … what is a place or belongs in its picture, …
  'balcony road ground sky skyline yard courtyard hangar forest treeline wood field corridor hallway lobby atrium hall',
  'pad helipad spot hole gap entrance exit opening kerb pavement sidewalk platform stage landscape city town village',
  'station airport depot bank museum office warehouse garage tunnel sea water river lake shore island hill mountain',
  'sun moon snow rain smoke dust fire flame explosion fence railing pillar column escalator lift elevator',
  'interior exterior skylight',
  // … and who is in it: people are cast, never drawn as things.
  'man men woman women person people figure officer guard police pilot driver boy girl child children crowd group crew',
  'team staff hand head body arm finger eye victim thief robber judge reader clerk cashier owner worker soldier',
);
/**
 * Nouns of a graphic, and of a thing just as well. A shot with nobody in it that names one shows it, as it did: it has
 * nothing else to show. With people in the shot it is taken for a graphic, unless its words say more (A_THING).
 */
const OR_A_GRAPHIC = endsIn('sheet tag star arrow line pin panel chart map barrier');
const A_GRAPHIC = /\b(?:dotted|dashed|waypoint|route|time|border|location|map (?:pin|line|tag|arrow))\b/;
/**
 * Nouns of both lists after a word that makes them a thing somebody can steal, break or trip over (KI-981): an "alarm
 * panel" was left out, and nothing said so, because a "panel" is a part of a split picture.
 */
const A_THING = endsIn(
  '(?:alarm|control|fuse|instrument|switch|solar|security|electrical|button)_panel (?:flip|wall|eye)_chart',
  '(?:paper|folded|treasure|road|street|tourist|printed|torn|rolled|old|drawn|pocket|wall)_map',
  '(?:washing|clothes|fishing|zip|tow)_line (?:rolling|safety|drawing|bowling|hat|hair|tie|firing|grenade)_pin',
  '(?:bed|dust|metal|steel|plastic|glass|baking|music)_sheet (?:sheriff|tin|throwing|ninja)_star',
  '(?:price|luggage|baggage|ear|dog|ankle|security|electronic|toe)_tag (?:wooden|flaming|burning|poisoned)_arrow',
  '(?:metal|steel|crowd|crash|police|traffic|parking|road|security|ticket)_barrier',
  '(?:key|note|writing|ink|stamp|mouse|knee|helmet)_pad (?:piggy|power)_bank (?:scissor|chair)_lift',
  '(?:card|barcode|fingerprint|badge|chip)_reader (?:toy|tin|lead|terracotta|wooden|stone)_soldier',
  '(?:wax|stone|bronze|gold|golden|jade|wooden|marble|clay|action|porcelain)_figure',
  '(?:robot|robotic|mechanical)_(?:arm|hand) (?:glass|false)_eye screw_driver',
  '(?:mannequin|dummy|statue|stone|marble|bronze|shrunken|sculpted)_head (?:mannequin|wooden|false|stone)_hand',
);
/** Furniture that stands in the picture of its place: only the art director makes a prop of it. */
const FURNITURE = endsIn('table desk chair bench shelf shelve counter');
/** A card that only holds words ("a place card", "a date card"); a playing card and a key card are things. */
const WORD_CARD = endsIn('(?:place|name|date|time|title|caption|year|number|info|text|label|board)_card');

/** People by their work, beside those NOT_ADDED has: a "safe and manager" is a safe, and somebody to cast. */
const A_PERSON = endsIn(
  'rider jockey manager director courier detective inspector sergeant captain reporter journalist photographer lawyer',
  'nurse doctor farmer passenger customer witness suspect hostage prisoner accomplice technician mechanic engineer',
  '(?:police|gun|door|fire|post|watch|work|trades|milk|sales)(?:wo)?m[ae]n',
);

/** Two things made to be used as one, or one by their name, which are drawn as one: a bow lies there with its arrow. */
const MADE_AS_ONE = new RegExp(
  `\\b(?:${PAIRED}|bows? and arrows?|ball and chain|(?:pad)?lock and chain|chain and (?:pad)?lock|cups? and saucers?` +
    '|block and tackle|rod and (?:line|reel)|hook and line|mortar and pestle|pestle and mortar|skull and crossbones' +
    '|needle and thread|dustpan and brush|salt and pepper|hat and coat|bread and butter|fish and chips|gin and tonic' +
    '|stars and stripes|bed and breakfast)\\b',
  'gi',
);
/** Said after an "and", and no thing of its own: "and more", "and lands on the roof". */
const NO_THING_AFTER =
  /^(?:more|others?|so on|all|then|also|now|not|no|nothing|is|are|was|has)\b|^[a-z]+s\s+(?:an?|the|it|its|his|her)\b/i;
/** What ends as a doing word does and is a thing ("a gold ring"); "engine running" is none. */
const ING_THING = /(?:paint|(?:ear|key)?r|str|w|draw|engrav|etch|carv|cloth|bedd|sl|spr)ings?$/i;
/** Whether some words are a thing's name and no more: what says how the first thing is left, is none. */
function isBareThing(name: string): boolean {
  const last = name.split(/\s+/).at(-1) ?? '';
  if (!last || onlyDescribes(name) || onlyDescribes(last) || NO_THING_AFTER.test(name)) return false;
  return !/ing$/i.test(last) || ING_THING.test(last);
}

/** A picture is of everything said after its "of": "photograph of the manager and the vault". */
const PICTURE_OF = /\b(?:photo(?:graph)?|picture|painting|portrait|drawing|sketch|map|poster|model)(?:e?s)? of\b/i;

/** The things some words name, each without where or how it is left. */
function namesIn(said: string): string[] {
  // The "and" inside such a pair ends nothing: "a cup and saucer on the table", "the horse and cart sign".
  const asOne = said.replace(MADE_AS_ONE, (pair) => pair.replace(/ and /gi, '_and_'));
  const own = harnessOf(said)?.words ?? said.slice(0, beforeEnd(asOne, PLACED).length);
  // A sign that is still in it stands between words that describe the thing: "old, worn boots".
  const named = (words: string) => words.replace(/\s*[,()]+\s*/g, ' ').trim().slice(0, 120);
  const [name, tail] = [named(own), said.slice(own.length)];
  if (!name) return [];
  const bare = (words: string) => words.replace(/^(?:an?|the|another|his|her|their)\s+/i, '');
  // "X, Y and Z", where each of them is a thing and no word of how X is left ("getaway car, engine running and …").
  const listed = /^\s*,\s*((?!its\s).+\sand\s.+)$/i.exec(tail)?.[1];
  const items = listed ? namesIn(bare(listed)) : [];
  if (items.length > 1 && items.every(isBareThing)) return [name, ...items];
  // "X and Y", and "X on the bench and a Y".
  const joined = /^\s*,?\s*and\s+(.+)$/i.exec(tail)?.[1];
  const beside = /\sand\s+((?:an?|another|two|three|four|five|six)\s.+)$/i.exec(tail)?.[1];
  const after = joined ?? beside;
  // "Painting and its frame": a part of the first.
  if (!after || /^its\b/i.test(after)) return [name];
  const next = bare(after);
  const more = namesIn(next);
  if (!more[0] || !isBareThing(more[0])) return [name];
  // "Bag of cash and jewels", "safe with a dial and a handle" and "Smith and Wesson revolver" are one thing each.
  const same = next === after || /^(?:his|her|their)\b/i.test(after);
  const holds = PICTURE_OF.test(name) || (same && /\bof\b/i.test(name));
  const has = /\bwith\b/i.test(name) && !/^(?:the|another|his|her|their)\b/i.test(after);
  const known = !!likelySizeOf(name) || inTheHand(name);
  const maker = /^[A-Z][a-z]+$/.test(name) && /^[A-Z]\S+ [a-z]/.test(more[0]) && !known;
  if (joined && !harnessOf(said) && (holds || has || maker)) {
    const upTo = said.length - next.length + next.indexOf(more[0]) + more[0].length;
    return [named(said.slice(0, upTo)), ...more.slice(1)];
  }
  return [name, ...more];
}

/**
 * The things an object of the storyboard's list is, as things to draw: without its writing, and without where or how it
 * is left. Mostly one. "Hammer and chisel" is two, for each lies in a hand of its own, is asked for by the check as
 * "exactly one object", and may be in the plan already: it was read as far as its "and", and the chisel was lost
 * without a word. An animal and what it pulls are one (harness.ts), and so is what is made to be used as one.
 */
export function thingsNamed(object: string): string[] {
  const said = plainWords(object).text.replace(LABELLED, '').trim().replace(/^(?:an?|the)\s+/i, '');
  return [...new Set(namesIn(said.replace(/\s+/g, ' ')))];
}
/** The thing an object of the storyboard's list is; of two, the first. */
export const thingNamed = (object: string): string => thingsNamed(object)[0] ?? '';

/** One of a thing, though its word ends as several do. */
const ONE_IN_S = /^(?:canvas|atlas|lens)$/;
/** Whether a name is of one thing: not "two gold bars", "sacks of cash" or "zip ties". */
function isOne(name: string): boolean {
  const noun = thingHead(name).at(-1) ?? '';
  return !COUNTED.test(name) && (singular(noun) === noun || ONE_IN_S.test(noun));
}

/**
 * Whether code may make a prop of an object by its name (KI-981): a thing, and none of the above. `alone`: it is the
 * object of a shot with nobody in it.
 */
function mayBeAdded(name: string, alone = false): boolean {
  const words = thingHead(name);
  const noun = words.at(-1) ?? '';
  const head = words.join(' ');
  if (noun.length < 3 && noun !== 'tv') return false;
  // A bar, where nothing says that it is a car.
  if (/^saloons?$/.test(noun) && !largeKindOf(name)) return false;
  if (!A_THING.test(head)) {
    if (NOT_ADDED.test(head) || WORD_CARD.test(head) || groupWords(noun).length) return false;
    if (OR_A_GRAPHIC.test(head) && (!alone || A_GRAPHIC.test(head))) return false;
  }
  // "White with a blue band" names no thing at all.
  if (onlyDescribes(head)) return false;
  return !notAThing(name);
}

/** The large kinds a text names by the word for the thing itself ("police helicopters", never "a helicopter pad"). */
const kindsIn = (text: string): string[] => kindMentions(text).flatMap((m) => (m.head ? [m.kind] : []));

/**
 * One word for a thing whose last part is said for it as well ("he lifts the hammer" of a sledgehammer, "the phone" of
 * a telephone). Read as its two parts, so that it is that thing with a word of its own. A closed list: any long word
 * that ended in a short one was taken for it, and a microphone counted as drawn where the plan had a phone.
 */
const IN_FULL = new RegExp(
  '^(sledge|claw|tele|smart|cell|wrist|pocket|hand|suit|brief|chain|pick|news|paint|tool|strong|cash|tea|coffee)' +
    '(hammer|phone|watch|bag|case|saw|axe|paper|brush|box|cup|pot)$',
);
const tokensIn = (text: string): { said: string; word: string }[] =>
  // "TV" is written out: a word of two letters is not compared.
  tokensOf(text.replace(/\bTV(s?)\b/gi, 'television$1')).flatMap(({ said, word }) => {
    const [, first, last] = IN_FULL.exec(word) ?? [];
    if (!first || !last) return [{ said, word }];
    return [{ said: first, word: first }, { said: said.slice(first.length), word: last }];
  });
const wordsIn = (text: string): string[] => tokensIn(text).map((t) => t.word);
/** Nouns that say nothing after the thing's own: a "GPS unit" and a "GPS device" are a GPS. */
const NO_NOUN = /^(?:unit|set|device)$/;
/** The noun a name or a description is about, as compared: "Violin case" is a case, and no violin. */
const nounOf = (text: string): string => {
  const words = wordsIn(thingHead(text).join(' '));
  return words.findLast((w) => !NO_NOUN.test(w)) ?? words.at(-1) ?? '';
};
/**
 * A thing by its name, as code adds it. A vehicle the name gives by its make, its model or its own name alone is called
 * by its plain word as well ("Nissan Cedric car"): that is what it is sized, painted and staged by.
 */
function asThing(object: string, period = '', story: StoryOwn = NO_STORY): NamedThing {
  const model = drawnAsOf(object);
  const name = model ? calledA(object, model) : withSort({ name: object, description: '' }, story).name;
  return {
    name,
    description: `${isOne(object) ? 'a single ' : ''}${name}${period}`,
    noun: nounOf(object),
    kind: largeKindOf(name)?.kind ?? null,
    unread: !largeKindOf(name) && sortNamed(name, story) === null,
    model: !!model,
  };
}

/** The same, with the animal in harness it is: by its own words, or by the storyboard's for its thing of that name. */
function asShown(name: string, period = '', story = NO_STORY, subjects: readonly SubjectInput[] = []): NamedThing {
  const [thing, own] = [asThing(name, period, story), harnessOf(name)];
  if (own) return { ...thing, harness: own };
  const told = subjects
    .filter((s) => ['VEHICLE', 'OBJECT'].includes(s.spec.kind))
    .find((s) => thingNamed(s.spec.name).toLowerCase() === name.toLowerCase());
  const harness = told ? harnessOf(told.spec.name, told.spec.description) : null;
  if (!harness) return { ...thing, harness: null };
  // Its name alone does not say so, and it is drawn from no more than that: "drawn by four horses", as the story says.
  const animal = withArticle(harness.animal);
  const by = /\b(?:pulled|drawn|hauled|dragged|towed) by [^,.;]+$/i.exec(harness.words)?.[0];
  const both = by ?? (harness.thing ? `pulled by ${animal}` : `${animal} with its load`);
  return { ...thing, harness, description: `${thing.description}, ${both}` };
}

/** Whether some words name a thing: by its noun, or its large kind; an animal in harness by either of the two. */
function namesThing(x: Pick<NamedThing, 'noun' | 'kind' | 'harness'>, text: string): boolean {
  if (x.harness && namesPartOf(text, x.harness)) return true;
  return wordsIn(text).includes(x.noun) || (!!x.kind && kindsIn(text).includes(x.kind));
}

/** The words of a thing's name that tell it apart from another of its noun. */
const marksOfThing = (name: string, noun: string): string[] =>
  wordsIn(name).filter((w) => w !== noun && !NOT_THE_THING.has(w) && !COUNTED.test(w));

/** Whether two things of one noun are told apart: each by words of its own, none of them said of the other. */
function toldApart(x: Pick<NamedThing, 'name' | 'noun'>, p: { name: string; description: string }): boolean {
  const [mine, its] = [marksOfThing(x.name, x.noun), marksOfThing(p.name, x.noun)];
  if (!mine.length || !its.length) return false;
  const [ofIt, ofMine] = [new Set(wordsIn(`${p.name} ${p.description}`)), new Set(wordsIn(x.name))];
  return !mine.some((w) => ofIt.has(w)) && !its.some((w) => ofMine.has(w));
}

const isVehicle = (kind: string | null | undefined): boolean => !!kind && VEHICLE_KINDS.has(kind);
/** What any vehicle of its kind is called, and how one is left: such a word tells none of them apart. */
const ANY_VEHICLE = new Set(
  [
    'vehicle car automobile van truck lorry bus train plane aeroplane airplane aircraft helicopter boat ship',
    'steamer steamship',
    'motorbike motorcycle parked waiting standing idling landed hovering flying moving moored',
  ].flatMap((w) => w.split(' ')),
);
/** Whose a vehicle is by its paint, each in its words: one that is not said to be the police's never plays theirs. */
const LIVERIES = [
  'police patrol squad swat',
  'ambulance paramedic',
  'fire',
  'taxi taxicab',
  'army military',
  'coastguard rescue',
  'security armoured armored cash bullion',
  'post postal mail',
  'prison',
  'press',
].map((w) => w.split(' '));
/** One owner by many words: the "getaway car" is the robber's, where the story has one car of a robber's or stolen. */
const THIEVES = /^(?:getaway|escape|robber|thief|thieves?|raider|burglar|bandit|gang|stolen)$/;
const COLOUR =
  /^(?:black|white|gr[ae]y|silver|red|green|blue|yellow|orange|brown|pink|purple|cream|beige|navy|gold|golden)$/;
/** How a vehicle looks, or what became of it: a body, a make. Whose it is, such a word does not say. */
const BODY = new RegExp(
  '^(?:estate|saloon|sedan|hatchback|coupe|suv|jeep|limousine|transit|panel|sport|family|burnt|burning|smoking' +
    '|speeding|door)$',
);
const MAKE = new RegExp(
  `^(?:${CAR_MAKES}|ford|jaguar|bell|eurocopter|airbus|boeing|cessna|yamaha|suzuki|kawasaki|triumph)$`,
);
/** A make that is nothing else, by itself: "a shallow ford" is a river's. */
const ONLY_A_MAKE = new RegExp(`^(?:${CAR_MAKES})$`);
/** A name up to where it says what is with the thing, on it or in it, as written. */
const nameProper = (name: string): string => beforeEnd(name.split(/[,;:(]/)[0]!, HEAD_END).trimEnd();
/** A name with the plain word for the thing in it: "Nissan Cedric car with its doors open". */
const calledA = (name: string, sort: string): string =>
  `${nameProper(name)} ${sort}${name.slice(nameProper(name).length)}`;
/** The words of a vehicle's name that tell it from another: its model, its make, whose it is. */
const tellingWords = (name: string): string[] =>
  wordsIn(thingHead(name).join(' ')).filter(
    (w) =>
      !ANY_VEHICLE.has(w) && !NOT_THE_THING.has(w) && !COUNTED.test(w) && !onlyDescribes(w) && !COLOUR.test(w) &&
      !BODY.test(w),
  );
/**
 * Whether a name is a make and its model and nothing after them ("Stolen Toyota Corolla", "Volvo 240"): a vehicle, and
 * nothing says of what kind. "Toyota key" is a key, and "Bell" with no number a bell or its tower.
 */
function isMade(name: string): boolean {
  const words = nameProper(name).split(/[\s-]+/);
  const at = words.findIndex((w) => MAKE.test(w.toLowerCase()));
  const model = words.slice(at + 1);
  const make = words[at] ?? '';
  if (!make || (!model.length && make !== 'Ford' && !ONLY_A_MAKE.test(make.toLowerCase()))) return false;
  if (/^(?:bell|triumph)$/i.test(make) && !/\d/.test(model.join(''))) return false;
  return model.every((w) => /^[A-Z0-9]/.test(w)) && wordsIn(words.slice(at).join(' ')).includes(nounOf(name));
}

/** The parts of a description that say what a thing is: each clause up to where it says what is with it or near it. */
const partsOf = (description: string): string[] =>
  description.split(/[.;:,()]/).map((c) => thingHead(c).join(' ')).filter(Boolean);
/** Everything a drawing's words call it. */
const calledIn = (d: Named): string[] => wordsIn([thingHead(d.name).join(' '), ...partsOf(d.description)].join(' '));
/**
 * The proper names in some words, as compared: a capital inside a sentence that has other words without one. "A black
 * Nissan Cedric saloon" names a Nissan and a Cedric; "The Mail Train" writes every word so, and names none.
 */
const properIn = (text: string): string[] =>
  text.split(/[.!?]\s+/).flatMap((sentence) => {
    const words = (sentence.match(/[\p{L}\d]+(?:['\u2019]s)?/gu) ?? []).slice(1);
    const plainOnes = words.filter((w) => /^\p{Ll}{3}/u.test(w));
    return plainOnes.length ? words.filter((w) => /^\d*\p{Lu}/u.test(w)).flatMap(wordsIn) : [];
  });

/** What stands after the noun of a description's first words: "a wooden brig found adrift" is a brig. */
const DONE_TO_IT = /(?:ed|ing)$|^(?:found|left|lost|built|seen|adrift|ashore|aground)$/;

/** A thing or a drawing by its words. */
interface Named {
  name: string;
  description: string;
}
/** One of the storyboard's own vehicles, or of its other things of a large kind, and the words it is known by. */
interface OwnThing {
  key: string;
  /** The plain word for it ("car", "lorry", "piano"); null: a vehicle, and nothing says of what kind. */
  sort: string | null;
  words: ReadonlySet<string>;
  /** The words that name it by themselves: its name's noun, and its proper names. */
  names: ReadonlySet<string>;
  /** A thief's: its name says so, or only its description, which may be of what is done to it. */
  thiefs: 'NAME' | 'SAID' | null;
}
/** What the storyboard says of the story's own things, as the shots' things and the plan's drawings are read by. */
interface StoryOwn {
  things: readonly Particular[];
  own: readonly OwnThing[];
}
const NO_STORY: StoryOwn = { things: [], own: [] };

/**
 * A part of a vehicle's description up to the vehicle it names ("wooden sailing ship" of "a wooden sailing ship found
 * adrift"); empty: it names none. A saloon is a car there, not a bar.
 */
function vehicleIn(part: string): string {
  const words = part.replace(/\bsaloon\b(?! (?:car|bar)\b)/i, 'saloon car').split(' ');
  if (!kindsIn(words.join(' ')).some(isVehicle)) return '';
  return words.map((_, i) => words.slice(0, i + 1).join(' ')).findLast((upTo) => largeKindOf(upTo)) ?? '';
}
/**
 * What a subject of the storyboard is, in the plain word, by its name and its description. Of a VEHICLE the whole
 * description is read ("A dark blue Toyota Corolla, the car he had stolen"), where all that it names is of one kind.
 */
function sortSaid({ kind, name, description }: SubjectInput['spec']): string | null {
  const first = largeThingOf(name, description);
  if (first || kind !== 'VEHICLE') return first;
  const named = [name, ...partsOf(description)].map(vehicleIn).filter(Boolean);
  const sorts = new Set(named.map((part) => largeThingOf(part)));
  return sorts.size === 1 ? [...sorts][0]! : null;
}

/**
 * The storyboard's own things for a plan's reading of its shots (KI-981), and its subjects with each such thing called
 * by its plain word. A shot's "Nissan Cedric" was read from those two words alone, which say no kind: the plan with a
 * "black saloon car" was given a second one, a fifth of a person tall. `fresh` false: as the storyboard has them.
 */
function storyOf(subjects: readonly SubjectInput[], fresh: boolean): StoryOwn & { subjects: readonly SubjectInput[] } {
  if (!fresh) return { things: storyThings(subjects), own: [], subjects };
  const own: OwnThing[] = [];
  const plain = subjects.map((s) => {
    const { kind, name, description } = s.spec;
    if (kind !== 'VEHICLE' && kind !== 'OBJECT') return s;
    // An animal in harness is called what it is: "Horse and cart" was made a "Horse cart and cart".
    if (harnessOf(name, description)) return s;
    const sort = sortSaid(s.spec);
    const small = [name, description].some((text) => SMALL_HEAD.test(thingHead(text).join(' ')));
    if (!sort && (kind !== 'VEHICLE' || small)) return s;
    // Of its description, what names it, its colours, and the parts that say what it is; not what it does or carries.
    const parts = partsOf(description);
    const [first = ''] = parts;
    const all = new Set(parts.flatMap(wordsIn));
    const proper = properIn(`${name}. ${description}`).filter((w) => all.has(w) || wordsIn(name).includes(w));
    const words = [
      ...wordsIn(thingHead(name).join(' ')),
      ...proper,
      ...[...all].filter((w) => COLOUR.test(w)),
      ...wordsIn(first).filter((w) => w === 'stolen'),
      ...parts
        .map((part) => (largeKindOf(part) ? part : vehicleIn(part)))
        .filter((part) => part && largeKindOf(part)?.kind === largeKindOf(sort)?.kind)
        .flatMap(wordsIn),
    ].filter((w) => !NOT_THE_THING.has(w) && !COUNTED.test(w));
    // One that no word sizes is known by the word it has: "a wooden brig" is not drawn as a toy of a brig either.
    const itself = sort ? undefined : wordsIn(first).findLast((w) => !DONE_TO_IT.test(w));
    const nouns = [nounOf(name), ...(itself ? [itself] : [])];
    const known = { words: new Set([...words, ...nouns]), names: new Set([...nouns, ...proper]) };
    const his = words.some((w) => THIEVES.test(w));
    // What a thief does to somebody else's ("The bank's car", stopped by the robber) makes it none of his.
    const anothers = /['\u2019]s?\s/.test(name) || LIVERIES.some((l) => l.some((w) => words.includes(w)));
    const said = !anothers && wordsIn(description).some((w) => THIEVES.test(w));
    own.push({ key: s.key, sort, ...known, thiefs: his ? 'NAME' : said ? 'SAID' : null });
    if (!sort || (!largeKindOf(name) && kindMentions(first).some((m) => m.several))) return s;
    const called = largeKindOf(name) && !drawnAsOf(name) ? name : calledA(name, sort);
    // Told apart by what is its own: every car may be a "four-door saloon", and the one said to be was taken for it.
    const about = [...new Set(words)].filter((w) => !ANY_VEHICLE.has(w) && !BODY.test(w)).join(' ');
    const told = isVehicle(largeKindOf(sort)?.kind) || !largeKindOf(description) ? `a ${about} ${sort}` : description;
    return { ...s, spec: { ...s.spec, name: called, description: told } };
  });
  return { things: storyThings(plain), own, subjects: plain };
}

/** The words of a vehicle's name that are said of another one as well, a thief by any of the words for him. */
const sharedWith = (words: readonly string[], said: readonly string[]): string[] =>
  words.filter((w) => said.includes(w) || (THIEVES.test(w) && said.some((other) => THIEVES.test(other))));

/**
 * Whether a vehicle's telling words may be said of one of the story's own: one of them is its own, and more than its
 * make ("Toyota Crown" is no Toyota Corolla), or all are. Never the police's or a taxi where the story's is none.
 */
function mayBeOwn(words: readonly string[], t: OwnThing): boolean {
  const theirs = words.filter((w) => LIVERIES.some((l) => l.includes(w)));
  if (theirs.length && !LIVERIES.some((l) => l.some((w) => theirs.includes(w)) && l.some((w) => t.words.has(w)))) {
    return false;
  }
  const hits = sharedWith(words, [...t.words]);
  return hits.some((w) => !MAKE.test(w)) || hits.length === words.length;
}

/**
 * What a name that says no kind is, by the storyboard's own thing of that name: its plain word; null: a vehicle, and no
 * word says of what kind; undefined: none that is known. Its noun must be the thing's name: "cash" is no cash van.
 */
function sortNamed(name: string, { own }: StoryOwn): string | null | undefined {
  // "Yamaha Guitar" is a guitar: what has a size of its own is no vehicle.
  if (SMALL_HEAD.test(thingHead(name).join(' ')) || inTheHand(name) || likelySizeOf(name)) return undefined;
  if (harnessOf(name)) return undefined;
  const [words, noun, made] = [tellingWords(name), nounOf(name), isMade(name)];
  const sorts = new Set(own.filter((t) => (made || t.names.has(noun)) && mayBeOwn(words, t)).map((t) => t.sort));
  return sorts.size === 1 ? [...sorts][0]! : made || sorts.size ? null : undefined;
}

/** A thing called by its plain word as well, where only the storyboard says what it is; else as it is. */
function withSort<T extends Named>(d: T, story: StoryOwn): T {
  const sort = largeKindOf(d.name, d.description) ? null : sortNamed(d.name, story);
  return sort ? { ...d, name: calledA(d.name, sort) } : d;
}

/**
 * The story's own vehicles that a "getaway car" may be: those of its kind whose name says that they are a thief's or
 * stolen, else those whose description says something of the kind. Empty for a name that says nothing of a thief.
 */
function thievesOwn(d: Named, { things, own }: StoryOwn): Particular[] {
  if (!wordsIn(thingHead(d.name).join(' ')).some((w) => THIEVES.test(w))) return [];
  const kind = largeKindOf(d.name, d.description)?.kind;
  const of = (how: OwnThing['thiefs']) =>
    things.filter((t) => t.kind === kind && own.some((o) => o.key === t.key && o.thiefs === how));
  return of('NAME').length ? of('NAME') : of('SAID');
}

/**
 * The story's own vehicle some words name (KIND-1); undefined: none of them, or not which. `sure`: by more than a word
 * they have in common: a "Toyota Crown police car" is no thief's Toyota Corolla, a "white Cedric" not the bank's black
 * one.
 */
function storysOwn(d: Named, { things, own }: StoryOwn): { t: Particular; sure: boolean } | undefined {
  const is = drawingThing({ key: '', name: d.name, description: d.description }, things)?.key;
  const texts = [d.name, ...partsOf(d.description).slice(0, 1)];
  const telling = [...new Set(texts.flatMap(tellingWords))];
  // "Motorcycle" and no word more is the only one the storyboard has.
  const kind = largeKindOf(d.name, d.description)?.kind;
  const said = texts.flatMap(wordsIn).some((w) => COLOUR.test(w) || THIEVES.test(w));
  const bare = !said && !telling.length && isOne(d.name);
  const only = things.filter((x) => x.kind === kind && own.some((o) => o.key === x.key));
  const may = bare ? only : thievesOwn(d, { things, own });
  const t = things.find((x) => x.key === is) ?? (may.length === 1 ? may[0] : undefined);
  const known = own.find((x) => x.key === t?.key);
  if (!t || !known) return t && { t, sure: true };
  const apart = paintedApart(texts.flatMap(wordsIn), [...known.words]);
  return { t, sure: !apart && mayBeOwn(telling, known) };
}
/**
 * The words a thing is drawn from. A vehicle is drawn once and staged as often as a shot has it: "two police
 * helicopters" were two in one picture. One of the story's own is drawn in its own words and colours, as KIND-1 does.
 */
function asDrawn(x: ShownThing, story: StoryOwn): Named {
  if (!isVehicle(x.kind) || x.harness) return x;
  const t = x.names.map((n) => storysOwn(asThing(n, '', story), story)).find((own) => own?.sure)?.t;
  const name = oneOf(t ?? { name: x.name, several: !isOne(x.name) }).replace(/^the\s+/i, '').slice(0, 120);
  const said = [...(story.own.find((o) => o.key === t?.key)?.words ?? [])].filter((w) => COLOUR.test(w));
  const colours = (t?.palette?.length ? t.palette : said).slice(0, 3).join(' and ');
  // The make the shot calls it by, where the storyboard's name for it has none ("the getaway car").
  const alone = x.name !== x.names[0] && !tellingWords(x.name).every((w) => wordsIn(name).includes(w));
  const made = t && alone ? `, ${x.names[0]}` : '';
  const description = `a single ${name}${made}${colours ? `, ${colours}` : ''}`;
  // One known by its own name keeps "the": it says that "Titanic" is a name there, as "Cash" of a cash van is not.
  return { name: t && !x.model && x.name !== x.names[0] ? `the ${name}` : name, description };
}

/** Whether a drawing is of a thing: it is, it is taken for it, it may be and is not taken for it, or it is another. */
type Same = 'YES' | 'MAYBE' | 'DOUBT' | null;

/**
 * Whether two vehicles are one where a make or a proper name is all that says of one of them that it is a vehicle. YES:
 * every telling word of the shot's stands in what the plan's is called ("Volvo 240" of "an old beige Volvo 240 car").
 * MAYBE: some do, or the name is one only by its capital. That the plan has one car and no other says nothing.
 */
function sameByName(x: NamedThing, p: Named): Same {
  const [mine, said] = [tellingWords(x.name), calledIn(p)];
  const hits = mine.filter((w) => said.includes(w));
  const all = hits.length === mine.length;
  if (!isVehicle(x.kind) && !x.unread) {
    const [first] = partsOf(p.description);
    // Code's own "a single Cash van" has only the capital its name began with.
    const told = p.description.replace(`a single ${p.name}`, '');
    const proper = properIn(`${p.name}. ${told}`).filter((w) => wordsIn(`${p.name} ${first ?? ''}`).includes(w));
    return all && proper.includes(x.noun) ? 'MAYBE' : null;
  }
  if (all) return mine.length && !paintedApart(wordsIn(x.name), said) ? 'YES' : 'MAYBE';
  return hits.some((w) => !MAKE.test(w)) ? 'MAYBE' : null;
}
/** Whether two vehicles have each a colour said, and none in common. */
const paintedApart = (mine: readonly string[], its: readonly string[]): boolean => {
  const colours = mine.filter((w) => COLOUR.test(w));
  return colours.length > 0 && its.some((w) => COLOUR.test(w)) && !colours.some((w) => its.includes(w));
};

/**
 * Whether a vehicle of the plan is the one a shot names. Two of the story's own are told apart by the story (KIND-1).
 * Else by their words: a police car is no getaway car, an ambulance no van, and a white van no black one. MAYBE: no
 * word says it is another and none that it is the same. An art director told to name a car by its look calls the
 * "getaway car" a "dark blue estate car", and a second one would be another car in every shot of it; so the plan's is
 * taken for it, and a note says so. Never where the shot's is one of several of the story's own and the plan's is said
 * to be none of them: story 2 has the bank's car and the thief's, and one would play both. DOUBT: the shot's is a make
 * and a model the storyboard does not know, and the plan's says none. It may be that car or another, so it is neither
 * drawn a second time nor shown by that one.
 */
function sameVehicle(x: NamedThing, p: Named, story: StoryOwn): Same {
  const kind = largeKindOf(p.name, p.description)?.kind;
  if (!isVehicle(kind) && sortNamed(p.name, story) !== null) return null;
  if (!isVehicle(kind) || !isVehicle(x.kind)) return sameByName(x, p);
  const [sort, its] = [largeThingOf(x.name), largeThingOf(p.name, p.description)];
  const any = [sort, its].some((t) => !!t && anyThing(kind!, t));
  // "A getaway vehicle" may be a van too; any other is what its own word says.
  if (x.noun !== 'vehicle' && (kind !== x.kind || (sort !== its && !any))) return null;
  const [asked, drawn] = [storysOwn(x, story), storysOwn(p, story)];
  const subject = asked?.sure ? asked.t : undefined;
  if (subject && drawn?.sure) return subject === drawn.t ? 'YES' : null;
  const head = (text: string) => wordsIn(thingHead(text).join(' '));
  const marks = (name: string) =>
    head(name).filter((w) => !ANY_VEHICLE.has(w) && !NOT_THE_THING.has(w) && !COUNTED.test(w));
  const painted = (words: string[]) => LIVERIES.filter((l) => l.some((w) => words.includes(w)));
  // What the storyboard says of it counts for the plan's own drawing of it: "Black bank car" is the bank's Nissan.
  const wordsOf = (t?: Particular) => story.own.find((o) => o.key === t?.key)?.words ?? new Set<string>();
  const said = [...wordsIn(`${p.name} ${p.description}`), ...wordsOf(drawn?.sure ? drawn.t : undefined)];
  const livery = painted(marks(x.name));
  if (livery.length && !painted(said).some((l) => livery.includes(l))) return null;
  // "The van" may be the police's; "the stolen van" is not.
  const others = painted([...marks(p.name), ...head(p.description)]);
  if (!livery.length && others.length && marks(x.name).length) return null;
  // What is left to tell them apart: a patrol car is the police car, a Danish police car no Swedish one.
  const left = (name: string) => marks(name).filter((w) => !livery.some((l) => l.includes(w)));
  const [mine, theirs] = [left(x.name), left(p.name)];
  const shared = sharedWith(mine, said);
  // A model that neither the storyboard nor the plan's words know may be any car of its kind.
  if (x.model && !subject && !tellingWords(x.name).some((w) => said.includes(w))) {
    return paintedApart(mine, said) || said.some((w) => MAKE.test(w)) ? null : 'DOUBT';
  }
  const makes = [mine, said].map((words) => words.filter((w) => MAKE.test(w)));
  if (makes.every((of) => of.length) && !shared.some((w) => MAKE.test(w))) return null;
  // Two models of one maker are two cars.
  const model = tellingWords(x.name).filter((w) => !MAKE.test(w));
  if (shared.length && shared.every((w) => MAKE.test(w)) && model.length) return null;
  const several = !!subject && story.things.filter((t) => t.kind === kind).length > 1;
  if (shared.length) return paintedApart(mine, said) || (several && !drawn) ? 'MAYBE' : 'YES';
  if (several) return drawn?.t === subject ? 'MAYBE' : null;
  if (!mine.length || !theirs.length) return 'YES';
  // A word the storyboard has of its own one says of no other: "Old sailing ship" may be the Mary Celeste.
  const whose = (words: string[]) => words.some((w) => !BODY.test(w) && !MAKE.test(w) && !onlyDescribes(w));
  const unlike = theirs.filter((w) => !wordsOf(subject).has(w));
  const another = whose(mine) && !drawnAsOf(p.name, p.description) && whose(unlike);
  return another || paintedApart(mine, said) ? null : 'MAYBE';
}

/** What a thing is full of, by its name: "sacks of cash" show the cash, "the case of the violin" no violin. */
const FULL_OF = new RegExp(
  '\\b(?:bag|sack|box|crate|case|suitcase|barrel|bottle|jar|tray|cart|trolley|chest|basket|bucket|tin)(?:e?s)?' +
    '\\s+(?:full\\s+)?of\\s+(?!(?:an?|the)\\s)(.+)$',
  'i',
);

/**
 * Whether a drawing is of a thing the storyboard names: of a vehicle, the one it says (sameVehicle); of any other
 * thing, one of its noun that is not told apart ("a cash box" is no "decoy box"). Its noun, not any word of the
 * drawing's name: a violin counted as drawn where the plan had a "violin case", and a safe where it had the key.
 */
function drawnByWords(x: NamedThing, drawing: Named, story: StoryOwn): Same {
  const p = withSort(drawing, story);
  if ([p.name, drawing.name].some((name) => name.trim().toLowerCase() === x.name.toLowerCase())) return 'YES';
  if (!x.noun) return null;
  const kind = largeKindOf(p.name, p.description)?.kind;
  if (isVehicle(x.kind) || x.unread || isVehicle(kind)) return sameVehicle(x, p, story);
  if ([p.name, p.description].some((t) => nounOf(t) === x.noun) && !toldApart(x, p)) return 'YES';
  // "Street lamp" and "lamp post", "luggage cart" and "luggage trolley": one kind by two nouns, and a word in common.
  const words = new Set(wordsIn(x.name).filter((w) => !NOT_THE_THING.has(w) && !onlyDescribes(w)));
  if (kind && kind === x.kind && nounOf(p.name) !== x.noun && wordsIn(p.name).some((w) => words.has(w))) return 'YES';
  const inside = FULL_OF.exec(p.name)?.[1] ?? '';
  const holds = nounOf(inside) === x.noun && !toldApart(x, { name: inside, description: p.description });
  return holds ? 'YES' : null;
}

/** Words of an animal in harness that tell it from no other: how it is joined to what it pulls. */
const ANY_HARNESS = /^(?:drawn|harness|load|laden|(?:pull|draw|haul|drag|tow|carry|bear)(?:ing)?)$/;
/** The words of its own an animal in harness, or its horse or its cart alone, has: "the baker's horse and cart". */
const ownWords = (name: string, h: Harness): string[] =>
  wordsIn(name).filter(
    (w) =>
      !isPartOf(w, h) && !ANY_HARNESS.test(w) && !NOT_THE_THING.has(w) && !COUNTED.test(w) && !onlyDescribes(w) &&
      w !== 'and' && w !== 'with' && w !== 'by',
  );

/**
 * Whether a drawing is of a thing a shot names (drawnByWords), an animal in harness told by the pair (KI-981). A "Horse
 * and cart" is the plan's "Hay cart", drawn by a brown horse, whichever of the two the plan names it by, and was drawn
 * a second time beside it as a loose horse; it is no lone horse and no lone cart, for the other half would be missing
 * from the shot. Its cart or its horse alone may be the pair's: MAYBE, so that a note says it is taken for it.
 */
function drawnBy(x: NamedThing, drawing: Named, story: StoryOwn = NO_STORY): Same {
  let same = drawnByWords(x, drawing, story);
  // A story made before this is read as it was. Else a drawing of a "hammer and chisel" is one of the chisel too.
  if (x.harness !== undefined && !same) {
    const parts = thingsNamed(drawing.name).slice(1);
    same = parts.some((name) => drawnByWords(x, { name, description: '' }, story)) ? 'YES' : null;
  }
  if (x.harness === undefined || drawing.name.trim().toLowerCase() === x.name.toLowerCase()) return same;
  const its = harnessOf(drawing.name, drawing.description);
  if (!its) return x.harness ? null : same;
  const said = wordsIn(`${drawing.name} ${drawing.description}`);
  const painted = paintedApart(wordsIn(x.name), said);
  if (!x.harness) {
    const part = isPartOf(x.noun, its) && ownWords(x.name, its).every((w) => said.includes(w)) && !painted;
    return same ?? (part ? 'MAYBE' : null);
  }
  const like = sameHarness(x.harness, its);
  const [mine, theirs] = [ownWords(x.name, its), ownWords(drawing.name, its)];
  const apart = mine.length > 0 && theirs.length > 0 && !sharedWith(mine, said).length;
  if (!like || apart || painted) return null;
  return like === 'SAME' ? 'YES' : 'MAYBE';
}

/** The drawing of a thing among some: the one its words say, else one that may be it. */
const drawingOf = <P extends Named>(
  x: NamedThing,
  drawings: readonly P[],
  story: StoryOwn = NO_STORY,
): P | undefined =>
  drawings.find((p) => drawnBy(x, p, story) === 'YES') ?? drawings.find((p) => drawnBy(x, p, story) === 'MAYBE');

/**
 * The plan's drawing of a thing a new story's shot names, under whatever name the plan has it (KI-981). Where two may
 * be it and no word says which, none is: the bank's car would be shown for the thief's.
 */
export const plannedThing = (plan: Pick<CastPlan, 'props'>, object: string): CastPlan['props'][number] | undefined => {
  // Of an object that names two, the first the plan draws.
  for (const x of thingsNamed(object).map((name) => asShown(name))) {
    const maybe = plan.props.filter((p) => drawnBy(x, p) === 'MAYBE');
    const p = plan.props.find((y) => drawnBy(x, y) === 'YES') ?? (maybe.length === 1 ? maybe[0] : undefined);
    if (p) return p;
  }
  return undefined;
};

/**
 * Whether a place, or what somebody wears, has a thing in its words already: one of its noun that is not told apart
 * from it. Any "box" in the vault's words hid the cash box the story is about. "Safe deposit boxes" are no "metal cash
 * box", and several with no words of their own ("bags on a belt") are not the "black duffel bag"; one is ("a safe").
 */
function isThere(x: Pick<NamedThing, 'name' | 'noun' | 'kind' | 'harness'>, text: string): boolean {
  // A street with a horse in it has no horse and cart.
  if (x.harness) return namesBothOf(text, x.harness);
  const mine = marksOfThing(x.name, x.noun);
  const phrases = text.toLowerCase().split(/[^\w\s'\u2019-]/).flatMap((c) => c.split(HEAD_END));
  const named = phrases.flatMap((phrase) => {
    const words = tokensIn(phrase);
    const at = words.findIndex((w) => w.word === x.noun);
    // "A box office" has no box; "boxes stacked high" are boxes, and "a GPS unit" is a GPS.
    const next = words[at + 1]?.said;
    if (at < 0 || (next && !NO_NOUN.test(next) && !/(?:ing|ed)$/.test(next))) return [];
    const marks = marksOfThing(words.slice(0, at + 1).map((w) => w.said).join(' '), x.noun);
    return [{ marks, several: words[at]!.said !== words[at]!.word }];
  });
  if (!named.length) return !!x.kind && kindsIn(text).includes(x.kind);
  return named.some(({ marks, several }) => {
    if (!mine.length) return true;
    return marks.length ? marks.some((w) => mine.includes(w)) : !several;
  });
}

/** What somebody does to a thing that then moves; the thing is named after it ("carries the painting"). */
const TAKES = new RegExp(
  '\\b(?:steal|hold|carry|grab|lift|pick|take|swing|drag|throw|push|pull)(?:e?s|ing|ed)?\\b' +
    '|\\b(?:stole|held|carries|carried|taking|took|grabb(?:ed|ing)|dragg(?:ed|ing)|threw|swung)\\b',
  'i',
);
/** Said of the thing itself: that it is held, carried or stolen ("the stolen painting", "a bag over his shoulder"). */
const IN_HAND = new RegExp(
  '\\b(?:stolen|held|carried|taken|(?:under|in|over|on) (?:(?:the )?\\w+[\u2019\']s|his|her|their|one|both|an) ' +
    '(?:arms?|hands?|shoulders?|back|grip|lap))\\b',
  'i',
);
/** Where a must-show goes on to another thing: "he holds the phone beside the filing cabinet" holds no cabinet. */
const ELSEWHERE = new RegExp(
  '[.;]|,(?!\\s*(?:held|carried|stolen|tucked)\\b)|\\b(?:beside|behind|near|next to|in front of|above|below|while|as' +
    '|from|out of|into|onto|against|(?:in|on|at|over|under|with) (?:an?|the)\\b(?! \\w+[\u2019\']s\\b))\\b',
  'i',
);

/**
 * Whether some words have a thing in somebody's hands or stolen: then it is a thing of the story, whatever its place
 * has. Never for a word said of another thing ("a glass pyramid and the stolen helicopter").
 */
const isHandled = (x: Pick<NamedThing, 'noun' | 'kind' | 'harness'>, words: string): boolean =>
  words.split(ELSEWHERE).some((part) => {
    const takes = TAKES.exec(part);
    if (takes && namesThing(x, part.slice(takes.index))) return true;
    return part.split(/\band\b/i).some((of) => namesThing(x, of) && IN_HAND.test(of));
  });

/**
 * The things the staged shots show and the plan does not draw (KI-981, LOOK-1), the one in the most shots first and of
 * equals the promised one. A shot promises an object of the storyboard's own list which its must-show, its stressed
 * words or its narration (`words`) names: the choreographer stages only what is in the plan, so a shot that must show
 * the crowbar was staged without one, and the picture's check found it missing after the shot was paid for. A shot with
 * nobody in it (`alone`) shows its first thing, promised or not. The two were two lists, and the first, with no limit,
 * filled the plan with things of one shot each before the most used promised one had its turn. An object that names two
 * things ("Hammer and chisel") is shown or promised whole: by the words for either, both are.
 *
 * Not one that the shot's place has in its picture, or that its people wear, unless the shot has it held, carried or
 * stolen; nor one a vehicle of the plan is taken for: `there` names those, for the notes. `refused`: what code makes
 * no drawing of by itself (mayBeAdded). `unread`: a vehicle whose kind no word says, which would be drawn as a toy.
 */
function thingsShown(
  plan: Pick<CastPlan, 'props' | 'sets' | 'characters'>,
  ctx: {
    shots: readonly ShotInput[];
    subjects: readonly SubjectInput[];
    visual?: VisualPolicy;
    words?: readonly StageWord[];
  },
  alone: (shot: ShotInput) => boolean,
  story: StoryOwn,
): {
  missing: ShownThing[];
  there: (ShownThing & { where: string })[];
  refused: ShownThing[];
  unread: ShownThing[];
} {
  const period = (ctx.visual ?? DEFAULT_VISUAL_POLICY).periodCostume ? ', a period object' : '';
  // Who and where the story is about, by their nouns: "the courier" and "the vault" are no props of its shots.
  const cast = ctx.subjects.filter((s) => !['VEHICLE', 'OBJECT', 'PRODUCT', 'DOCUMENT'].includes(s.spec.kind));
  const others = new Set(cast.map((s) => singular(castHead(s.spec.name).at(-1) ?? '')));
  const out: ShownThing[] = [];
  const had: (ShownThing & { where: string })[] = [];
  const refused: ShownThing[] = [];
  const unread: ShownThing[] = [];
  /** One line for a thing of one name (and of one reason), with all its shots. */
  const put = <T extends ShownThing>(list: T[], x: T, as: (y: T) => boolean = () => true) => {
    const same = list.find((y) => y.name.toLowerCase() === x.name.toLowerCase() && as(y));
    if (!same) list.push(x);
    else if (!same.shots.includes(x.shots[0]!)) same.shots.push(x.shots[0]!);
  };
  for (const shot of ctx.shots.filter(choreographed)) {
    const heard = wordsOver(ctx.words ?? [], shot).map((w) => w.text).join(' ');
    const must = shot.spec.mustShow.map((m) => m.detail);
    const said = [...must, ...(shot.emphasis ?? []).map((e) => e.text), heard].join('. ');
    const place = plan.sets.find((s) => s.shots.includes(shot.key));
    const here = new Set(shot.subjects.map((s) => s.subjectKey));
    const people = plan.characters.filter((c) => subjectsPlayed(c).some((k) => here.has(k)));
    const worn = people.map((c) => c.costume).join('. ');
    const objects = shot.spec.objects.flatMap((of) => {
      const things = thingsNamed(of.name).map((name) => ({ name, thing: asShown(name, period, story, ctx.subjects) }));
      const promised = things.some(({ thing }) => namesThing(thing, said));
      // What is said after an "and" and is no thing of its own ("and its frame") is quoted too.
      const cut = things.length > 1 || (/\band\b/i.test(of.name) && !/\band\b/i.test(things[0]?.name ?? ''));
      return things.map((o) => ({ ...o, of, promised, said: of.name, quote: cut ? of.name.trim() : o.name }));
    });
    const empty = alone(shot);
    const mayBeShown = (name: string) => mayBeAdded(name, !stagedMap(shot)) && !A_PERSON.test(nounOf(name));
    const only = empty ? objects.find((o) => mayBeShown(o.name))?.of : undefined;
    for (const object of objects) {
      const { name, thing, promised } = object;
      // A shot with nobody and none it may show says so of all of them: its picture is its place alone.
      if (!promised && object.of !== only && (!empty || only)) continue;
      const shown = object.of === only && mayBeShown(name);
      const x: ShownThing = { ...thing, shots: [shot.key], names: [name], said: [object.quote], promised };
      if (!shown && others.has(x.noun)) continue;
      const same = plan.props.map((p) => ({ name: `"${p.name}"`, is: drawnBy(x, p, story) })).filter((p) => p.is);
      if (same.some((p) => p.is === 'YES')) continue;
      if (same.length) {
        const taken = same.length === 1 && same[0]!.is === 'MAYBE';
        const where = `the plan's ${same.map((p) => p.name).join(' or ')} ${taken ? 'is taken for it' : 'may be it'}`;
        put(had, { ...x, where }, (y) => y.where === where);
        continue;
      }
      const his = storysOwn(x, story)?.sure ? [] : thievesOwn(x, story);
      if (his.length) {
        const where = `the storyboard's ${his.map((t) => `"${t.name}"`).join(' or ')} may be it`;
        put(had, { ...x, where }, (y) => y.where === where);
        continue;
      }
      const handled = shown || [object.said, ...must].some((words) => isHandled(x, words));
      // One the storyboard gave its plain word is there by its own name, or by that word: not as any car of a street.
      const byName = x.name === name ? x : { ...x, name, kind: null };
      const has = (words: string) =>
        isThere(byName, words) || (x !== byName && isThere({ ...x, noun: nounOf(x.name), kind: null }, words));
      const inPlace = !!place && has(`${place.name}. ${place.description}`);
      const byCode = mayBeAdded(x.name) && !FURNITURE.test(nounOf(x.name)) && !A_PERSON.test(nounOf(x.name));
      if (!shown && !byCode) {
        if (!inPlace) put(refused, x);
        continue;
      }
      if (!handled && (inPlace || has(worn))) {
        const where = inPlace ? `its place "${place!.key}" has one in its words` : 'its people wear one';
        put(had, { ...x, where }, (y) => y.where === where);
        continue;
      }
      if (x.unread) {
        put(unread, x);
        continue;
      }
      const before = drawingOf(x, out, story);
      if (!before) {
        // The cart of an earlier shot is this horse's: the pair is drawn, and the cart alone is not.
        for (const y of x.harness ? out.filter((o) => !o.harness && drawnBy(o, x, story)) : []) {
          out.splice(out.indexOf(y), 1);
          x.shots = [...new Set([...y.shots, ...x.shots])];
          x.names.push(...y.names);
          x.said.push(...y.said);
          x.promised ||= y.promised;
        }
        out.push(x);
        continue;
      }
      if (!before.shots.includes(shot.key)) before.shots.push(shot.key);
      if (!before.names.some((n) => n.toLowerCase() === name.toLowerCase())) before.names.push(name);
      if (!before.said.some((n) => n.toLowerCase() === object.quote.toLowerCase())) before.said.push(object.quote);
      before.promised ||= promised;
    }
  }
  const most = (a: ShownThing, b: ShownThing) =>
    b.shots.length - a.shots.length || Number(b.promised) - Number(a.promised);
  return {
    missing: out.sort(most),
    there: had.filter((x) => !drawingOf(x, out, story)),
    refused,
    unread,
  };
}

/**
 * Whether a place is asked for as one wide view (KI-981, RHYTHM-1): a map, a place whose words say a vehicle stands in
 * it, and one where a shot shows a vehicle, on the ground or in the air. The others are the part where their people
 * stand (PLACE_PART_RULE), which leaves a helicopter no room; into a plain room none ever comes.
 */
function seenWide(
  set: CastPlan['sets'][number],
  ctx: { shots: readonly ShotInput[]; subjects: readonly SubjectInput[]; story: StoryOwn },
): boolean {
  const here = ctx.shots.filter((s) => choreographed(s) && set.shots.includes(s.key));
  if (isMapPicture(set) || here.some(stagedMap)) return true;
  const vehicle = (kind: string | null | undefined) => !!kind && VEHICLE_KINDS.has(kind);
  if ([...largeKindsNamed(set.name, set.description).keys()].some(vehicle)) return true;
  if (isRoom(`${set.name}. ${set.description}`)) return false;
  const things = new Map(ctx.subjects.flatMap((s) => (s.spec.kind === 'VEHICLE' ? [[s.key, s.spec]] : [])));
  return here.some((s) => {
    const shown = [...s.subjects.map((x) => things.get(x.subjectKey)), ...s.spec.objects];
    // What the shot must show counts where its picture's own words have it too: "a card shows the helicopter" has none.
    const seen = new Set(kindsIn(s.spec.description));
    const must = s.spec.mustShow.flatMap((m) => kindsIn(m.detail)).filter((kind) => seen.has(kind));
    const called = (name: string) => withSort({ name, description: '' }, ctx.story).name;
    // A horse and its cart are as wide as a car, whatever the cart is called.
    const pair = shown.some((x) => x && harnessOf(x.name, 'description' in x ? x.description : ''));
    return pair || shown.some((x) => x && vehicle(vehicleKindOf(called(x.name)))) || must.some(vehicle);
  });
}

/** In how many choreographed shots each subject is staged (a background subject is not). */
const stagedShots = (shots: readonly ShotInput[]): ((subjects: readonly string[]) => number) => {
  const people = shots
    .filter(choreographed)
    .map((s) => s.subjects.filter((x) => x.detail.role !== 'BACKGROUND').map((x) => x.subjectKey));
  return (subjects) => people.filter((p) => p.some((k) => subjects.includes(k))).length;
};

/**
 * The cast held to its limit where the channel has staging rules (KI-978, COSTUME-3): first the third members of the
 * groups go, then the second ones, then the person whose subjects have the fewest staged shots, always the last of
 * equals. A person the library already has is never dropped (their drawing costs nothing), even past the limit. The
 * plan was cut at its twelfth name before: story 1's second render kept nine police officers and lost its judge, its
 * reporter and its bomb technician.
 */
export function trimmedCast(
  characters: readonly CastPlanCharacter[],
  ctx: { shots: readonly ShotInput[]; cast: Pick<CastIndex, 'characters'> },
): CastPlanCharacter[] {
  const shotsOf = stagedShots(ctx.shots);
  const kept = [...characters];
  // The members of a group are those cast for one subject, whether code split it or the art director named each, or
  // those code split from one group that plays nobody ("three onlookers"). One who alone plays a subject counts as a
  // person of the story, not as a spare member.
  const nth = (c: CastPlanCharacter) => {
    const alone = subjectsPlayed(c).some((k) => !kept.some((x) => x !== c && subjectsPlayed(x).includes(k)));
    if (alone || !(c.subjectKey ?? c.group)) return 0;
    return kept.filter((x) => x.subjectKey === c.subjectKey && (c.subjectKey || x.group === c.group)).indexOf(c);
  };
  const rank = (c: CastPlanCharacter) => (nth(c) > 0 ? -Math.min(nth(c), 2) : shotsOf(subjectsPlayed(c)));
  while (kept.length > MAX_PLAN_CHARACTERS) {
    const free = kept.filter((c) => !c.reuse && !ctx.cast.characters.some((x) => x.key === c.key));
    if (!free.length) break;
    const ranks = new Map(free.map((c) => [c, rank(c)]));
    const least = Math.min(...ranks.values());
    kept.splice(kept.indexOf(free.findLast((c) => ranks.get(c) === least)!), 1);
  }
  return kept;
}

/**
 * The people of the story its staged shots show whom nobody of the plan plays (KI-978), by name and key: for the render
 * to say before its cast is drawn. Never the background's, the presenter or a person the video never shows.
 */
export function unplayedOf(
  plan: Pick<CastPlan, 'characters' | 'unseen'>,
  ctx: { shots: readonly ShotInput[]; subjects: readonly SubjectInput[]; visual?: VisualPolicy; people?: boolean },
): string[] {
  const v = ctx.visual ?? DEFAULT_VISUAL_POLICY;
  const shotsOf = stagedShots(ctx.shots.filter((s) => ctx.people || s.spec.uncertaintyDevice !== 'ABSENCE'));
  const hidden = unseenOf(plan).subjects;
  return ctx.subjects
    .filter((s) => s.spec.kind === 'CHARACTER' && !presenterSubject(v, s) && !hidden.has(s.key))
    .filter((s) => shotsOf([s.key]) > 0 && !playersOf(plan, s.key).length)
    .map((s) => `${s.spec.name.replace(/^The\b/, 'the')} (${s.key})`);
}

/**
 * What a checked plan's notes come to (KI-978), for a line of the render's progress and its report; none: nothing.
 * `staged`: what staging the scenes noted, for the report. What was cut from a pose, or from a person the choreographer
 * added, is noted there and not in the plan, once in every round that asked for them.
 */
export function planTold(notes: readonly string[], staged: readonly string[] = []): string[] {
  const plain = new Set([...notes, ...staged].filter((n) => n.includes(PLAIN_NOTE))).size;
  const refused = notes.filter((n) => / refused: /.test(n)).length;
  return [
    ...(plain ? [`writing taken out of the words of ${plain} drawing(s)`] : []),
    ...(refused ? [`${refused} item(s) of the plan refused (the report says why)`] : []),
    ...notes.filter((n) => n.startsWith(LEFT_THINGS) || n.startsWith(UNREAD_VEHICLE)),
  ];
}

/** The plan code derives from the continuity specs when the art director cannot be asked. */
export function derivedCastPlan(ctx: { shots: readonly ShotInput[]; subjects: readonly SubjectInput[]; cast: CastIndex; period: string; visual?: VisualPolicy; people?: boolean; staged?: boolean; words?: readonly StageWord[] }): CastPlan {
  const plan = checkCastPlan({ period: ctx.period, characters: [], props: [], sets: [], unseen: [], notes: [] }, ctx);
  for (const c of plan.characters) if (ctx.cast.characters.some((x) => x.key === c.key)) c.reuse = true;
  return { ...plan, source: 'derived', notes: ['derived from the storyboard continuity specs (no art director call)', ...plan.notes.filter((n) => !n.startsWith('subject '))] };
}

// ── The contact sheet ────────────────────────────────────────────────────────

export interface SheetItem {
  kind: 'character' | 'pose' | 'prop' | 'set';
  key: string;
  bytes: Uint8Array;
}

const TILE = 256;
const LABEL_H = 34;

const escapeXml = (s: string) => s.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]!);

/** The most drawings on one sheet of the cast review: more would make each too small to check. */
export const REVIEW_TILES = 30;

/**
 * The drawings the cast review sees, and those it has no room for (KI-963). Every place and person comes first, then the
 * poses of the people seen in the most scenes; the props are on a sheet of their own where `propsApart`, else last. The
 * drawings came in the order of their names before, so that of a large cast the poses seen were those of whoever came
 * first in the alphabet, and nothing said that the rest were not seen. Where not all fit, a drawing that `stands` (a
 * finished video of the story shows it, KI-965) gives its place to one that no video has shown.
 */
export function reviewTiles<T extends Pick<SheetItem, 'kind' | 'key'>>(drawn: readonly T[], o: { propsApart: boolean; scenesOf: (person: string) => number; stands?: (t: T) => boolean }): { items: T[]; props: T[]; leftOut: T[] } {
  const order: Record<SheetItem['kind'], number> = { set: 0, character: 1, pose: 2, prop: 3 };
  const scenes = (t: T) => (t.kind === 'pose' ? o.scenesOf(t.key.split('/')[0]!) : 0);
  const sorted = [...drawn].sort((a, b) => order[a.kind] - order[b.kind] || scenes(b) - scenes(a));
  const items = sorted.filter((t) => !(o.propsApart && t.kind === 'prop'));
  const props = sorted.filter((t) => o.propsApart && t.kind === 'prop');
  const stands = (t: T) => Number(o.stands?.(t) ?? false);
  const seen = new Set([items, props].flatMap((of) => [...of].sort((a, b) => stands(a) - stands(b)).slice(0, REVIEW_TILES)));
  return { items: items.filter((t) => seen.has(t)), props: props.filter((t) => seen.has(t)), leftOut: [...items, ...props].filter((t) => !seen.has(t)) };
}

/** What the review says of the drawings it had no room for; null: it saw them all. */
export function leftOutNote(leftOut: readonly Pick<SheetItem, 'key'>[]): string | null {
  if (!leftOut.length) return null;
  const n = leftOut.length;
  return `${n} drawing${n === 1 ? '' : 's'} had no room on the review's sheet and ${n === 1 ? 'was' : 'were'} looked at by ${n === 1 ? 'its' : 'their'} own check only: ${leftOut.slice(0, 8).map((t) => t.key).join(', ')}${n > 8 ? ', …' : ''}`;
}

/**
 * One labelled image of everything a video's cast shows ("1 character:pieter", …), sprites on a light grey, sets
 * cover-fitted. `first`: the number of its first tile (a second sheet goes on from the first's last number).
 */
export async function contactSheet(items: readonly SheetItem[], first = 1): Promise<Uint8Array> {
  const cols = Math.min(6, Math.max(1, Math.ceil(Math.sqrt(items.length))));
  const rows = Math.max(1, Math.ceil(items.length / cols));
  const width = cols * TILE;
  const height = rows * (TILE + LABEL_H);
  const tiles = await Promise.all(
    items.map(async (it, i) => {
      const img = await sharp(it.bytes)
        .resize({ width: TILE - 8, height: TILE - 8, fit: it.kind === 'set' ? 'cover' : 'contain', background: { r: 236, g: 236, b: 236, alpha: 1 } })
        .flatten({ background: '#ececec' })
        .png()
        .toBuffer();
      const label = Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" width="${TILE}" height="${LABEL_H}"><rect width="100%" height="100%" fill="#222"/><text x="6" y="23" font-family="sans-serif" font-size="17" fill="#fff">${escapeXml(`${first + i} ${it.kind}:${it.key}`.slice(0, 30))}</text></svg>`,
      );
      const x = (i % cols) * TILE;
      const y = Math.floor(i / cols) * (TILE + LABEL_H);
      return [
        { input: img, left: x + 4, top: y + 4 },
        { input: label, left: x, top: y + TILE },
      ];
    }),
  );
  const out = await sharp({ create: { width, height, channels: 3, background: '#ffffff' } })
    .composite(tiles.flat())
    .png()
    .toBuffer();
  return new Uint8Array(out);
}

export const CastReviewOutput = z
  .object({
    /** The items share one drawing style (and the anchor's). */
    consistent: z.boolean(),
    /** Every character can be told apart from every other. */
    distinguishable: z.boolean(),
    periodAppropriate: z.boolean(),
    /** Items to redraw: their number on the sheet and what to fix. */
    flagged: z.array(z.object({ item: z.number().int().min(1), issue: Text(300) }).strict()).max(12),
    notes: z.array(Text(300)).max(8),
    /** Which way each prop marked [FLIES] faces in its picture (KI-802): asked only where the cast has one. */
    fronts: z.array(z.object({ item: z.number().int().min(1), front: z.enum(['left', 'right', 'none']) }).strict()).max(12).optional(),
  })
  .strict();
export type CastReviewOutput = z.infer<typeof CastReviewOutput>;

/**
 * The review's line on the props that fly (KI-802, flight.ts): an aircraft is flown nose first, so the review, which
 * sees every drawing anyway, says which way each one's nose points. Only in the message of a cast that has an aircraft
 * with a front: every other cast's review is asked what it always was.
 */
export const FRONTS_REVIEW_LINE =
  'FRONTS: for each prop marked [FLIES], add to "fronts" its item number and which way its nose points in its picture: "left" or "right" (the left or the right edge of its picture), or "none" where it is drawn head on or from above and points at neither.';

/**
 * The contact-sheet review's rule on the cut-out cartoon without a guide (PILOT-FIX-5a): story 1's third render drew
 * its library "Bell 206 JetRanger" as a car, and nothing checked a prop's picture against its name (the one sheet of
 * at most 30 tiles was full of sets and characters before any prop). There every prop is shown on a PROPS SHEET of its
 * own and listed with its name; one that shows another thing is flagged so that its redraw is told what it must be.
 * The flag's issue is the redraw's note, painted by an image model that runs at guidance 1 (KI-51), where "not a car"
 * draws a car: so it says only what the thing must be, and what it showed goes in the review's notes. Every other
 * channel's review is asked what it always was.
 */
export const PROP_KIND_REVIEW_RULE =
  'PROPS ARE THE THINGS THEIR NAMES SAY: where there is a PROPS SHEET, check each prop on it against its name under PROPS. A prop drawn as another thing (a helicopter drawn as a car, a van drawn as a car, a bus drawn as a van, a bicycle drawn as a motorbike) must be redrawn: flag it with an issue that starts "draw it as" and says only what it must be, by its plain name and what that looks like ("draw it as a helicopter, a Bell 206 JetRanger: a rounded glass cabin, a long thin tail and a rotor on top"). Never name in that issue what it wrongly shows: its picture is drawn again from those words, and whatever they name is drawn. Say in the notes what it showed instead.';

/** The contact-sheet review's system prompt: the cast judged against the channel's look and visual policy (the guide version's profile). */
export function castReviewSystemPrompt(guide: ChannelStyleGuideContent): string {
  const v = visualPolicy(guide.profile);
  return `You are the art director reviewing the whole cast of one ${v.medium} video on a contact sheet before it is animated.
THE LOOK: ${guide.visualStyle.promptFragment}. Banned looks: ${guide.visualStyle.bannedLooks.join(', ') || 'none'}.
Judge the cast AS A WHOLE: one consistent drawing style (and the STYLE ANCHOR's, if shown)${flatLook(v) ? '' : `, ${lookWords(v)} included, which are the channel's look, never a fault`}; every character clearly a different person (costume, build, colours); ${v.periodCostume ? 'period-appropriate costumes and objects' : 'costumes and objects right for the time and place'}; one person per character sprite; sets empty of people and text; nothing off-brief. Flag only items that must be redrawn, by their number on the sheet, with a concrete fix ("give him a brown coat: he looks like item 2").${cartoonWithoutGuide(v) ? `\n${PROP_KIND_REVIEW_RULE}` : ''}`;
}

/** A prop on the review's PROPS SHEET: its name, its description, and the plain word it is drawn as where its name gives only a make or a model. */
export interface ReviewProp {
  key: string;
  name: string;
  description: string;
  drawnAs: string | null;
  /** An aircraft with a front (KI-802): the review says which way its drawing faces. */
  flies?: boolean;
}

/**
 * The review's message: the period, the images, and every item by its number. With `props` (the cut-out cartoon
 * without a guide, PILOT-FIX-5a) the props are on a PROPS SHEET after the CONTACT SHEET, numbered on from its last
 * item, and listed again under PROPS with their names; without them the message is what it always was.
 *
 * What the art director was told on purpose is told here too (KI-981), where the video has it: a painting is drawn as a
 * framed landscape whatever its name says, and `onePerson` (samePersonDrawn) are to look alike. The review asked for
 * the portrait its name promised, and for two clearly different people, and each such redraw is paid for.
 */
export function castReviewPrompt(a: {
  period: string;
  items: readonly SheetItem[];
  anchored: boolean;
  props?: readonly ReviewProp[];
  onePerson?: readonly (readonly string[])[];
}): string {
  const props = a.props ?? [];
  // A person is on the sheet standing ("vincenzo") or in poses only ("vincenzo/running").
  const onSheet = (key: string) => a.items.some((it) => it.key === key || it.key.startsWith(`${key}/`));
  const alike = (a.onePerson ?? [])
    .map((keys) => keys.filter(onSheet))
    .filter((keys) => keys.length > 1)
    .map((keys) => `${keys.join(' and ')} are ${SAME_PERSON_REVIEW_RULE}`);
  if (!props.length) {
    return [
      `PERIOD: ${a.period}`,
      a.anchored ? 'Images: STYLE ANCHOR, then CONTACT SHEET.' : 'Image: CONTACT SHEET (no style anchor set).',
      'ITEMS:',
      ...a.items.map((it, i) => `${i + 1}. ${it.kind} ${it.key}`),
      ...alike,
    ].join('\n');
  }
  const sheets = [...(a.items.length ? [`CONTACT SHEET (items 1 to ${a.items.length})`] : []), `PROPS SHEET (items ${a.items.length + 1} to ${a.items.length + props.length})`];
  const told = (p: ReviewProp) => {
    const more = p.description && !p.description.toLowerCase().includes(p.name.toLowerCase()) ? `: ${p.description.slice(0, 140)}` : '';
    return `- prop ${p.key}: ${p.name}${p.drawnAs ? ` (${withArticle(p.drawnAs)})` : ''}${more}${p.flies ? ' [FLIES]' : ''}`;
  };
  return [
    `PERIOD: ${a.period}`,
    `Images: ${[...(a.anchored ? ['STYLE ANCHOR'] : []), ...sheets].join(', then ')}${a.anchored ? '' : ' (no style anchor set)'}.`,
    'ITEMS:',
    ...a.items.map((it, i) => `${i + 1}. ${it.kind} ${it.key}`),
    ...props.map((p, i) => `${a.items.length + i + 1}. prop ${p.key}`),
    'PROPS (each must be the thing its name says):',
    ...props.map(told),
    ...(props.some((p) => p.description === FRAMED_PICTURE) ? [PAINTING_REVIEW_RULE] : []),
    ...(props.some((p) => p.flies) ? [FRONTS_REVIEW_LINE] : []),
    ...alike,
  ].join('\n');
}
