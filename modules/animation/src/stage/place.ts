/**
 * The place a stage scene shows (KI-781): its set's picture, and where the picture has several floors, the floor its
 * people stand on (core's StageSet.floor). Two floors of one picture are two places: story 1's depot is drawn cut open,
 * its cash cages upstairs and its vault in the basement, and who stood where, the camera carried on at a cut, the
 * objects left lying and the narrator's corner kept on are each a floor's, as they are a room's.
 *
 * The light stays the picture's (light.ts: one building, one time of day), and so does its sound.
 */

/** The longest name of a floor a set keeps (core's StageSet.floor holds a scene's floor by it). */
export const FLOOR_LABEL_MAX = 80;

/** What joins a picture and its floor in a place's key (a set picture's path never holds it). */
const FLOOR_MARK = '#floor:';

/** The place a stage scene's set shows: its picture, with its floor where it names one; null without a picture. */
export function placeOfSet(set: { background?: unknown; floor?: unknown; place?: unknown } | null | undefined): string | null {
  const shown = typeof set?.background === 'string' && set.background ? set.background : null;
  if (!shown) return null;
  // Another picture of the same place (KI-836: the place as the story left it) is that place.
  const background = typeof set?.place === 'string' && set.place ? set.place : shown;
  return typeof set?.floor === 'string' && set.floor ? `${background}${FLOOR_MARK}${set.floor}` : background;
}
