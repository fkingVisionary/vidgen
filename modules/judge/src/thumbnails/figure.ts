import { THUMBNAIL_COSTUMES, type PresenterHeadExpression, type PresenterPoseFile, type ThumbnailCostume } from '@docengine/core';
import sharp from 'sharp';

/**
 * The presenter as a thumbnail draws him (THUMB-1): one of his approved vector files, never painted, with an
 * expression's face put in place of the pose's own and a topic costume over his head. Everything is done on the SVG
 * text and rasterised by the same renderer as the rest of the thumbnail:
 *
 * - a face swap is the presenter rig's own move (one pose, one face: SW-006, SW-034): the pose's #face group is
 *   replaced by the head file's #face, which is drawn in the master's units; the head file's definitions travel with it;
 * - a costume is drawn at the end of the figure's #head group, so it follows the head's own transform (a pose's
 *   head-tilt, a head file's scale), and for a hat the figure's own #antennae are drawn again over it, so they come
 *   through the hat;
 * - nothing of the vector files is edited: the costume is a separate piece over them.
 */

/** The figure's parts, as SVG text (a pose or a head file, a head file whose face it takes, a costume). */
export interface FigureParts {
  /** The base drawing: a pose file, the master, or a head file. */
  base: string;
  /** A head file whose #face replaces the base's (null: the base's own face). */
  face?: string | null;
  /** A costume file (null: none). */
  costume?: string | null;
}

/** Where an element's markup starts and ends in an SVG text (null: not found). */
export function elementSpan(svg: string, id: string, tag = 'g'): { start: number; end: number } | null {
  const open = new RegExp(`<${tag}\\b[^>]*\\bid="${id.replace(/[-]/g, '\\-')}"[^>]*?(/?)>`, 'g');
  const m = open.exec(svg);
  if (!m) return null;
  const start = m.index;
  if (m[1] === '/') return { start, end: start + m[0].length };
  // Walk the nested tags of the same name to the matching close.
  const tags = new RegExp(`<(/?)${tag}\\b[^>]*?(/?)>`, 'g');
  tags.lastIndex = start + m[0].length;
  let depth = 1;
  for (let t = tags.exec(svg); t; t = tags.exec(svg)) {
    if (t[1] === '/') depth--;
    else if (t[2] !== '/') depth++;
    if (depth === 0) return { start, end: t.index + t[0].length };
  }
  return null;
}

/** An element's markup (null: not found). */
export const elementOf = (svg: string, id: string, tag = 'g'): string | null => {
  const s = elementSpan(svg, id, tag);
  return s ? svg.slice(s.start, s.end) : null;
};

/** The ids inside markup, renamed with a suffix where they define something (a copy drawn twice keeps its references). */
const withoutIds = (markup: string) => markup.replace(/\sid="[^"]*"/g, '');

/** The base drawing with another file's #face in place of its own, and that file's definitions added. */
export function swapFace(base: string, head: string): string {
  const face = elementOf(head, 'face');
  const at = elementSpan(base, 'face');
  if (!face || !at) throw new Error('the face cannot be swapped: a file has no #face');
  const defs = /<defs\b[^>]*>([\s\S]*?)<\/defs>/.exec(head);
  let out = base.slice(0, at.start) + face + base.slice(at.end);
  // The head file's definitions (its clip paths, its shapes) as a second block: the same ids define the same shapes.
  if (defs?.[1]) out = out.replace(/(<svg\b[^>]*>)/, `$1<defs>${defs[1]}</defs>`);
  return out;
}

/** Whether a costume file asks for the antennae to be drawn again over it. */
export const antennaeOver = (costume: string): boolean => !/data-antennae="under"/.test(costume);

/**
 * The base with a costume at the end of its #head: its #costume layer, the antennae again over it when it asks for them
 * (a hat they come through), then its #costume-front layer, if it has one, over the antennae (a bill or a visor in front
 * of their stalks).
 */
export function wearCostume(base: string, costume: string): string {
  const head = elementSpan(base, 'head');
  const piece = elementOf(costume, 'costume');
  if (!head || !piece) throw new Error('the costume cannot be worn: the figure has no #head or the costume no #costume');
  const antennae = antennaeOver(costume) ? elementOf(base.slice(head.start, head.end), 'antennae') : null;
  const front = elementOf(costume, 'costume-front');
  const close = base.lastIndexOf('</g>', head.end);
  const added = `${piece}${antennae ? withoutIds(antennae) : ''}${front ?? ''}`;
  return base.slice(0, close) + added + base.slice(close);
}

/** The figure's SVG text: the base, its face swapped, its costume worn. */
export function figureSvg(p: FigureParts): string {
  let svg = p.base;
  if (p.face) svg = swapFace(svg, p.face);
  if (p.costume) svg = wearCostume(svg, p.costume);
  return svg;
}

/** The viewBox's size of an SVG text. */
export function viewBoxOf(svg: string): { width: number; height: number } {
  const m = /viewBox="\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)\s*"/.exec(svg);
  if (!m) throw new Error('the vector file has no viewBox');
  return { width: Number(m[1]), height: Number(m[2]) };
}

/** The figure rasterised so that `units` of its viewBox make `px` pixels (its whole canvas, transparent around it). */
export async function rasterFigure(svg: string, pxPerUnit: number): Promise<{ png: Buffer; width: number; height: number }> {
  const box = viewBoxOf(svg);
  // sharp reads an SVG's own size as its viewBox at 72 dpi (no width or height attributes in the brand files).
  const { data, info } = await sharp(Buffer.from(svg), { density: 72 * pxPerUnit }).png().toBuffer({ resolveWithObject: true });
  if (Math.abs(info.width - box.width * pxPerUnit) > 2) throw new Error(`the vector file rasterised at ${info.width} px wide, not ${Math.round(box.width * pxPerUnit)}`);
  return { png: data, width: info.width, height: info.height };
}

// ── What the brand set can draw on a thumbnail ───────────────────────────────

/** The pose a face is drawn in on a thumbnail, when the Packager names none: the pose whose own face is closest. */
export const POSE_FOR_EXPRESSION: Record<PresenterHeadExpression, PresenterPoseFile> = {
  shocked: 'shocked',
  excited: 'shrug_laugh',
  investigating: 'investigating',
  skeptical: 'reading_question',
  thinking: 'presenting',
  neutral: 'presenting',
};

/** The hand props the brand set's poses hold (a Packager's "prop" is one of these poses). */
export const POSE_PROPS: Partial<Record<PresenterPoseFile, string>> = { investigating: 'a magnifying glass', reading_question: 'an open book' };

/** The expressions with the strongest reaction, strongest first (the big-reaction layout's default is the first). */
export const REACTION_EXPRESSIONS: readonly PresenterHeadExpression[] = ['shocked', 'excited', 'skeptical', 'investigating', 'thinking'];

/** A costume's display name. */
export const COSTUME_NAMES: Record<ThumbnailCostume, string> = {
  'detective-fedora': 'a detective fedora',
  'explorer-hat': 'an explorer/safari hat',
  'miner-helmet': "a miner's helmet with a lamp",
  'laurel-wreath': 'a Roman laurel wreath',
  'top-hat': 'a top hat',
  'captain-cap': "a captain's cap",
  'hard-hat': 'a hard hat',
  'lab-goggles': 'lab goggles',
  'police-cap': 'a peaked police-style cap (no insignia)',
  'firefighter-helmet': "a firefighter's helmet",
  'astronaut-helmet': "an astronaut's helmet",
  'aviator-cap': "a 1920s aviator's leather cap with goggles",
  'chef-toque': "a chef's toque",
  'surgeon-cap': "a surgeon's cap, the mask hanging from one ear",
  'reporter-fedora': "a news reporter's fedora with a press card",
  'baseball-cap': 'a baseball cap',
  beanie: 'a knitted beanie with a pom-pom',
  headset: 'a headset with a microphone',
  'vr-headset': 'a VR headset pushed up on the forehead',
  sunglasses: 'sunglasses pushed up on the head',
  'graduation-cap': 'a graduation cap',
  'party-hat': 'a party hat',
  'hazmat-hood': 'a hazmat suit hood',
  'scuba-mask': 'a scuba mask and snorkel pushed up on the forehead',
  'welding-mask': 'a welding mask flipped up',
  'viking-helmet': 'a horned Viking-style helmet',
  'knight-helmet': "a knight's helmet, the visor up",
  crown: 'a crown',
  'pirate-hat': "a pirate's tricorn hat",
  'cowboy-hat': 'a cowboy hat',
  deerstalker: 'a deerstalker cap',
  'banker-visor': "a banker's green eyeshade visor",
};

/** What each costume says about a topic (the Packager's list). */
export const COSTUME_TOPICS: Record<ThumbnailCostume, string> = {
  'detective-fedora': 'mysteries, crimes, cold cases, swindles',
  'explorer-hat': 'expeditions, lost places, ancient sites, jungles',
  'miner-helmet': 'mines, caves, tunnels, underground places',
  'laurel-wreath': 'ancient Rome and Greece, emperors, antiquity',
  'top-hat': 'the 1800s, old money, bankers, high society, Victorian things',
  'captain-cap': 'ships, the sea, voyages, shipwrecks',
  'hard-hat': 'building, engineering, disasters of construction',
  'lab-goggles': 'science, inventions, experiments, medicine',
  'police-cap': 'crimes, heists, manhunts, the law, true crime',
  'firefighter-helmet': 'fires, rescues, disasters, explosions',
  'astronaut-helmet': 'space, rockets, the Moon, satellites, aliens',
  'aviator-cap': 'early flight, pilots, air races, lost flights, 1900s-1930s',
  'chef-toque': 'food, restaurants, recipes, food scandals',
  'surgeon-cap': 'medicine, hospitals, surgery, doctors, pandemics',
  'reporter-fedora': 'journalism, newspapers, hoaxes, scoops, propaganda',
  'baseball-cap': 'sport, everyday modern life, America, fans',
  beanie: 'winter, cold places, modern street life, polar trips',
  headset: 'call centres, gaming, radio, air traffic, tech support, scams by phone',
  'vr-headset': 'virtual reality, video games, the internet, tech fads',
  sunglasses: 'celebrities, Hollywood, influencers, summer, cool cons',
  'graduation-cap': 'schools, universities, exams, degrees, prodigies',
  'party-hat': 'celebrations, records, lottery wins, birthdays, weird festivals',
  'hazmat-hood': 'chemicals, radiation, outbreaks, toxic disasters',
  'scuba-mask': 'diving, the deep sea, sunken wrecks, treasure underwater',
  'welding-mask': 'factories, industry, metal, inventions built by hand',
  'viking-helmet': 'Vikings, Norse sagas, raids, the early Middle Ages',
  'knight-helmet': 'the Middle Ages, castles, knights, crusades, sieges',
  crown: 'kings and queens, royals, empires, successions',
  'pirate-hat': 'pirates, treasure, privateers, the high seas',
  'cowboy-hat': 'the Wild West, outlaws, ranches, gold rushes, oil',
  deerstalker: 'Victorian mysteries, puzzles, sleuthing, unsolved cases',
  'banker-visor': 'money, banks, accounting, frauds, markets, crashes',
};

export const isCostume = (v: unknown): v is ThumbnailCostume => typeof v === 'string' && (THUMBNAIL_COSTUMES as readonly string[]).includes(v);
