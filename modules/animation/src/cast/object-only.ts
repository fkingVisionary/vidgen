/**
 * The object alone (KI-848). A prop is drawn alone, and the stage puts it where it is: a description that also says
 * where it lies ("a GPS unit on the seat", "a calendar sheet on the table") was drawn with that place, story 1's GPS
 * on a park bench and its calendar on a table, then shown in a close-up's circle and beside the helicopter with the
 * bench under it. So a prop is asked for without the place its description puts it in: in or on a place (the ground,
 * a floor, a table or a bench, a seat or a cabin, a road, the water or the sky), or in or on a vehicle. What holds or
 * carries it as part of it ("a cake on a plate", "a ship in a bottle", "cash in a sack", "a lamp on a stand") stays.
 */

/** A word before a noun. */
const DET = "(?:the|a|an|its|their|his|her|our|your|this|that|some|one)";

/** Places a thing is put in or on, never a part of it. */
const PLACES = [
  // A vehicle and its parts (a vehicle drawn as a prop is a model or a toy only in its own words: "a toy car" keeps it).
  'seats?', 'cabin', 'cockpit', 'dashboard', 'glove\\s*box', 'glove\\s+compartment', 'footwell', 'cargo\\s+(?:hold|bay|area)', 'luggage\\s+(?:rack|compartment)',
  'helicopter', '(?:aero|air)?plane', 'aircraft', 'jet', 'car', 'van', 'truck', 'lorry', 'bus', 'taxi', 'cab', 'boat', 'ship', 'train', 'motorbike', 'motorcycle',
  // Furniture and the surfaces of a room.
  'table', 'desk', '(?:work)?bench', 'shelf', 'shelves', 'counter(?:top)?', 'worktop', 'bed', 'chair', 'stool', 'sofa', 'couch', 'armchair', 'floor', 'floorboards', 'carpet', 'rug', 'wall', 'ceiling', 'ledge', '(?:window\\s*)?sill', 'mantel(?:piece)?', 'doorstep', 'porch',
  // The ground, the road and the open air.
  'ground', 'grass', 'lawn', 'field', 'road', 'roadside', 'street', 'pavement', 'sidewalk', 'tarmac', 'runway', 'helipad', 'driveway', 'roof', 'deck', 'dock', 'pier', 'jetty', 'quay', 'sand', 'beach', 'snow', 'mud', 'dirt', 'gravel', 'concrete', 'water', 'sea', 'river', 'lake', 'ocean', 'sky', 'air',
].join('|');

/** How a thing is said to be in a place ("lying", "left"), before the place. */
const HOW = '(?:lying|lies|lay|laid|resting|rests|sitting|sits|sat|left|placed|set|standing|stands|propped|leaning|leans|stowed|tucked|hidden|stashed|dropped|tossed|thrown|scattered|abandoned|parked|kept|stored|found|waiting)';

/** In, on, under or by. */
const AT = '(?:on\\s+top\\s+of|next\\s+to|in\\s+front\\s+of|on|onto|upon|in|inside|into|under|underneath|beneath|below|behind|beside|by|against|across|atop|at|near)';

/** A part of a place ("the back of the van", "the edge of the table"). */
const PART_OF = `(?:(?:back|front|rear|bottom|corner|middle|side|edge|top|floor|end)\\s+of\\s+(?:${DET}\\s+)?)`;

/** What may follow the place: the place's own place ("of the helicopter"), then the end of the phrase. */
const OF = `(?:\\s+of\\s+(?:${DET}\\s+)?(?:[\\w'’-]+\\s+){0,2}?[\\w'’-]+)?`;
const END = "(?=\\s*(?:$|[,.;:!?)])|\\s+(?:and|with|facing|ready|while|that|which|where|for|as|no|showing|beside|next|by|near)\\b)";

/** One place phrase: "lying on the back seat of the helicopter", "on the table", "in the air". */
const PLACED = new RegExp(`(?:\\s+${HOW})?\\s*\\b${AT}\\s+(?:${DET}\\s+)?${PART_OF}?(?:[\\w'’-]+\\s+){0,2}?(?:${PLACES})${OF}${END}`, 'gi');

/** A description without the places it puts the thing in (see the file's comment); the description itself when none. */
export function objectOnly(description: string): string {
  const t = ` ${description}`.replace(PLACED, '');
  const out = t
    .replace(/\s+([,.;:!?)])/g, '$1')
    .replace(/([,;:])(?:\s*[,;:])+/g, '$1')
    .replace(/,\s*\./g, '.')
    .replace(/^[\s,;:.]+/, '')
    .replace(/[\s,;:]+$/, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return out.length >= 3 ? out : description.trim();
}

/** Whether a description puts the thing in a place (its object alone is not the whole of it). */
export const placesIt = (description: string): boolean => objectOnly(description) !== description.trim();
