import { KIND_PATTERNS, SMALL_HEAD, anyThing, thingOf } from './scale.ts';

/**
 * What a place's words say stands in its picture, and those words without it (KI-803).
 *
 * A set is painted from its description, and whatever the description names is in the picture for good: the library's
 * depot roof was described "with the glass pyramid in the middle above the atrium, helicopter to one side", so the
 * robbers' helicopter stood on that roof in every shot of it, before it landed and after it left, and the one the
 * story flies there was left out as a second of its kind (places.ts). set-vehicles.ts stages such a place in a picture
 * of it without the vehicle. That stands on two readings of a description, both made here and both strict. A wrong
 * "yes" paints a place again for nothing, or takes out of it a thing the story never brings; a wrong "no" leaves the
 * place as it was before this (the painted vehicle stays and the story's own is left out of it). So what is not
 * plainly a vehicle standing in the place is not read as one.
 *
 * A description is read clause by clause (cut at its marks), each clause as its phrases: the words between the words
 * that link them ("with", "and", "beside", "on", "of", "for"…). A phrase names a vehicle standing in the picture where
 * it ends in the vehicle's word (after the words that only say it is there: "parked", "waiting", "stands") and the
 * link before it lists it as a thing of the place (the start of a clause, "with", "and", "or", "but") or puts another
 * thing beside it ("next to a parked van", "behind the helicopter"). Never:
 *
 * - a part of another thing's name ("a helicopter pad", "the boat shed", "a ferry landing", "car parking");
 * - what the place is inside, part of or seen from ("inside the van", "the deck of the ship", "seen from the
 *   helicopter"), and what it is for, like or without ("a spot for the helicopter", "the size of a bus", "no van");
 * - a name, a sign or a copy ("a pub called The Ship", a sign reading "TAXI", "a model aeroplane", "a mural of a
 *   ship", "a ship in a bottle");
 * - what the words say happens there ("where a tram once ran", "as the helicopter waits").
 *
 * The words without a vehicle (withoutLargeKinds) keep the place: where the vehicle stood takes its place in the
 * sentence ("a helicopter on a flat depot roof" is "a flat depot roof"; "a tram beside the fountain", "the fountain"),
 * what was said of the vehicle alone goes with it ("to one side", "with its doors open", "rotors still turning"), and
 * the result never names the kind again, in any form: where that cannot be had, there is no result, and the caller
 * leaves the place as it is.
 */

const set = (words: string): ReadonlySet<string> => new Set(words.split(' '));

/** A clause's ends, kept: the marks that end a sentence or an item of a list, brackets and quotes, a spaced dash, an en or em dash. */
const CLAUSE_CUT = /(\s[-–—]+\s|[–—]|[.;:,()[\]!?"“”])/;

/** The links between phrases. A list goes on. */
const LIST = set('and or but plus nor');
/** One thing is put beside another: both are in the picture. */
const NEAR = set('beside behind near by opposite around alongside past beyond against toward towards outside');
/** One thing is in, on, under or out of another, or the words only say where: what follows may be what the place is in, part of or seen from. */
const IN = set('in inside into from of on onto aboard through within under over above below beneath underneath across along at to upon atop among amid amidst between throughout off up down out away');
/** What follows is what a thing is for, like or without, or when it is there and when not ("after the helicopter left", "before the train comes", "minus the van"). */
const FOR = set('for like as than without after before once minus until till since except excluding');
/** What follows says what happens. */
const REL = set('that which where while whilst whose who when');
const VERBAL = set('holding carrying full filled loaded');
const PARTICLE = set('off up down out away over');
const isLink = (n: string): boolean => n === 'with' || LIST.has(n) || NEAR.has(n) || IN.has(n) || FOR.has(n) || REL.has(n) || VERBAL.has(n);

/**
 * Words after a vehicle's name that only say it is there, or how ("a van is parked", "the helicopter waits", "a boat
 * tied up", "a helicopter lifting off"). A closed list: "a ferry landing", "car parking" and "a taxi stand" are places.
 */
const THERE = set(
  'is are was were sits stands waits idles hovers lies looms rests parked standing waiting idling hovering sitting resting moored anchored docked berthed beached stationed abandoned stopped halted stalled landed grounded tethered chained pulled drawn tied roped lifting taking touching setting coming arriving leaving departing approaching reversing driving passing turning moving rolling flying circling descending climbing rising backing pulling heading speeding sailing drifting bobbing floating nearby alone overhead there here too ready visible seen shown viewed left right far close just not still now already also upside',
);
/** Said of what is not there. */
const NOT = set('no not never neither none zero nor');
/** After a vehicle's name, words that say it is not there: "the van gone", "the helicopter no longer there", "the car parked elsewhere", "the helicopter omitted". */
const GONE = set('gone departed absent missing elsewhere omitted excluded removed vanished disappeared longer');
/** After a vehicle's name: it is far off or high up ("a ship far out at sea", "a plane high in the sky"), where what follows says so (FAR_ON) or nothing does. */
const AFAR = set('far high distant');
/** After AFAR: "far out", "far off", "high above". Not "far from the gate", which says where it stands. */
const FAR_ON = set('off out away below above beyond over up in');
/** Where a thing far off is: "a ship on the horizon", "a plane in the distance". */
const AFAR_PLACE = set('distance horizon');
/** The words of a clause that only says where a thing far off is: "in the distance", "far below", "on the horizon". */
const AFAR_WORDS = set('far distant high distance horizon sea way');
/** After a vehicle's name, before "off", "out" or "away": one verb with it ("lifting off", "pulling out", "towed away"): it is there, doing that. */
const PHRASAL = set(
  'lifting taking touching setting pulling backing driving heading moving rolling speeding sailing flying coming tied roped chained moored casting pushing pushed towed towing lifts takes touches sets pulls backs drives heads moves rolls speeds sails flies comes casts pushes tows',
);
/** What a vehicle is out on, away from the place: "the helicopter out on a call", "the van off on a job". */
const ERRAND =
  /^(?:(?:a|an|the|its|their|another) )?(?:(?:night|late|early|emergency|rescue|delivery|school|supply|training|test) )?(?:jobs?|calls?|errands?|patrols?|duty|runs?|deliveries|delivery|missions?|assignments?|shifts?|trips?|tours?|rounds|operations?|flights?|sorties?|journeys?)$/;
/** Out of the picture: "a van out of shot", "the helicopter out of sight". */
const OUT_OF = /^(?:the )?(?:shot|sight|view|frame|picture|scene)$/;
/** A verb that puts the thing after it in the place: "next to the postbox stands a red car", "there is a van". */
const INVERT = set('is are was were stands stand stood sits sit sat waits wait waited lies lie lay rests rest rested looms loom loomed idles idle hovers hover');
/** Before a vehicle's word: a name ("a pub called The Ship"), or a copy ("a model aeroplane"). */
const NAMED = set('called named marked reading labelled labeled saying titled signed dubbed nicknamed christened known lettered');
const COPY = set('model models mock-up mock-ups mockup mockups dummy dummies');
/** Before "of": a picture, a trace or a measure of the thing, or the place is without it. */
const NOT_ITSELF =
  /^(?:models?|replicas?|miniatures?|toys?|pictures?|photos?|photographs?|drawings?|paintings?|posters?|maps?|diagrams?|sketch(?:es)?|murals?|statues?|sculptures?|images?|prints?|shadows?|silhouettes?|outlines?|sounds?|noise|signs?|traces?|tracks?|marks?|smell|wrecks?|wreckage|ruins?|shells?|empty|free|clear|cleared|rid|bare|devoid|instead|size|shape|height|length|colou?r|kind|sort|type)$/;
/** Before "of": several of the thing. */
const GROUP = /^(?:rows?|lines?|fleets?|pairs?|couple|dozens?|queues?|convoys?|groups?|clusters?|columns?|streams?|numbers?|lots?|ranks?|handful|scores?|hundreds?|thousands?)$/;
/** Before "of": beside the thing ("in front of the van", "left of the helicopter"). */
const BESIDE_OF = set('front left right ahead side sides');
/** Before "to": beside the thing, or fastened to it ("next to a van", "a rope tied to a boat", "a path leading up to the ship"). */
const TIED_TO = set('next close adjacent leading tied roped chained hitched attached moored lashed tethered');
/**
 * A vehicle's word in another sense, by the words around it in its clause: "the coach on the touchline" (a person), "a
 * camel train", "the bride's long train", "a plane on the workbench" (a tool). `before`: the word just before it.
 */
const OTHER_SENSE: Readonly<Record<string, { before?: RegExp; clause?: RegExp }>> = {
  coach: { clause: /\b(?:touchlines?|sidelines?|dugouts?|ringside|courtside|poolside|ropes|whistle|clipboard|players|squad|athletes|referee|trainees|pupils)\b/ },
  train: { before: /^(?:camels?|mules?|pack|donkeys?|llamas?|oxen|horses?|bridal|wedding|long|her|dress|gown)$/, clause: /\b(?:brides?|bridal|gowns?|dress|veil|wedding)\b/ },
  plane: { clause: /\b(?:workbench(?:es)?|benches|bench|shavings|chisels?|carpenters?|joiners?|woodwork|lathe)\b/ },
};
/** After "of", the words that keep a train or a raft the vehicle ("a train of six carriages", "a raft of logs"); any other makes it many of a thing ("a train of camels", "a raft of paperwork"). */
const OF_VEHICLE: Readonly<Record<string, RegExp>> = {
  train: /^(?:carriages?|coaches|wagons?|cars|trucks|freight|goods|cargo|tankers?|containers?|coal|ore|timber|logs)$/,
  raft: /^(?:logs?|timber|planks?|wood|reeds?|bamboo|barrels?|drums?|pallets?|tyres?|tires?|tubes?|rubber|branches|driftwood)$/,
};
/** A vehicle shown small or as a picture: "a ship in a bottle". */
const COPY_IN = /^(?:(?:a|an|the) )?(?:glass )?(?:bottle|frame|snow globe|display case|glass case|painting|photo|photograph|picture|poster|mural|drawing)$/;
/** One vehicle, by the word its phrase starts with ("aircraft" alone is any number of them). */
const ONE_OF = set('a an the one this that its his her their single lone');
/** The same vehicle named again ("the helicopter"), not another. */
const SAME = set('the its this that their his her');
const MORE = set('another second third other extra spare more further');
const COUNT = set('two three four five six seven eight nine ten eleven twelve dozen dozens several many both few multiple numerous some');
/** Another of the vehicle just named: "…and another", "…and one in the corner". */
const ANOTHER_ONE = /^(?:one|another|another one|a second|a second one|a third|two more|one more|others|the other|the others|more)$/;

/** Where in the picture, said without naming anything of the place: "to one side", "in the middle", "on it". */
const POSITION = set('side sides middle centre center left right edge edges corner foreground background distance front back rear top bottom end far near it them there here below above view sight shot frame picture scene spot position rest ground way one hand');
const DET = set('a an the this that its his her their each either both very own other same just');
const ARTICLE = set('a an the one two three');
/** The time and the light, which are no place. */
const TIME = set('night dawn dusk day daytime daylight evening morning noon midnight sunset sunrise twilight light dark darkness early late winter summer spring autumn rain snow fog mist haze sun moonlight sunlight colour color wash');
/** After a vehicle's word, the thing of a place it names: a helicopter pad has no helicopter on it. */
const FEATURE = set(
  'pad pads park parks parking stop stops station stations shelter shelters lane lanes rank ranks depot depots garage garages shed sheds ramp ramps bay bays hangar hangars track tracks terminal terminals port ports yard yards dock docks house houses landing crossing crossings bridge bridges tunnel tunnels road roads route routes wash showroom showrooms factory museum hire rental stand stands shop shops dealership workshop workshops works line lines rails platform platforms timetable timetables sign signs lift',
);
/**
 * Words after a kind's word that make the phrase name something of it, not it (KIND-1): a part ("a helicopter rotor"),
 * its people ("the helicopter crews"), a happening ("the helicopter robbery"), a picture of one ("a helicopter
 * pictogram"), a place ("the police helicopter base"). The words are read without knowing which are nouns, so "the
 * helicopter turns up" is the helicopter itself.
 */
const OF_IT = set(
  'rotor rotors blade blades skid skids tail tails cockpit cockpits cabin cabins door doors seat seats window windows engine engines wheel wheels wing wings propeller propellers nose hull deck roof bonnet boot bumper tyre tyres tire tires pilot pilots crew crews driver drivers passenger passengers owner owners firm firms company companies school service services robbery robberies heist heists theft thefts crash crashes chase chases ride rides trip trips journey journeys pictogram pictograms icon icons symbol symbols shape shapes silhouette silhouettes doodle doodles sketch sketches drawing drawings model models toy toys base bases',
);
/** Words left hanging when what they led to is gone: "a rope tied [to the boat]", "a kiosk next [to a van]". */
const HANGS = set('parked standing stacked piled tied moored roped chained hitched attached lashed tethered leading lined dominated flanked surrounded overlooked guarded blocked crowded framed dwarfed seen viewed shown next close adjacent right just directly immediately loaded filled full packed');
/** A clause that starts with one of these is about what the clause before it ended on. */
const BACK = set('its their his her');
const BACK_START = set('its their whose which it they seen viewed shown');
/** A clause about a vehicle's parts: "rotors still turning", "engine running", "doors open". */
const PARTS =
  /^(?:(?:the|both|all|its|their|two|four) )?(?:rotors?|rotor blades?|blades|engines?|headlights|headlamps|tail ?lights|wheels|tyres|tires|propellers?|sails|masts?|hull|bonnet|windscreen|exhaust|skids|cockpit)\b|^(?:(?:the|both|all|its|their) )?(?:(?:back|rear|front|side|cargo|sliding|passenger|cabin|cockpit|loading) )?(?:doors?|lights|windows|hatch(?:es)?) (?:open|shut|closed|ajar|on|off|flashing|blazing|down|up|wide)\b/;
/** Words that only say how a thing looks: a clause of them, after a vehicle taken out, is about it ("white with a red stripe", "red and rusting"). */
const LOOKS = set(
  'white black red blue green yellow grey gray silver orange brown pink purple gold golden cream dark light pale bright navy olive maroon beige rusty rusting rusted battered dented gleaming shiny polished dusty muddy dirty clean old new brand-new unmarked marked armoured armored painted striped tinted chrome matte glossy two-tone sleek boxy squat huge big small tiny long short',
);
/** What is drawn or worn on a thing, after LOOKS: "with a red stripe", "with a blue logo". */
const MARKS = set('stripe stripes logo logos markings livery decals lettering number numbers badge badges crest paint paintwork trim panels dents scratches rust');
/** A state a vehicle is in, said with no article after a link: it goes with the vehicle ("a ship at anchor", "a car on fire", "a lorry under repair", "a car up on blocks"). */
const STATE = /^(?:full )?(?:anchor|sail|fire|flames|repairs?|construction|tow|service|blocks|dry ?dock|standby|display)$/;

/** A word as written and as read: lower case, no accents or marks (a hyphen kept: "ship-to-shore" is one word), and whether it is a possessive ("the helicopter's"). */
interface Tok {
  raw: string;
  n: string;
  poss: boolean;
}

/** A phrase and the link that leads to it (none at the start of a clause). */
interface Seg {
  lead: Tok | null;
  np: Tok[];
}

/** A large kind named in a clause. `counted`: as standing in the picture. */
interface Mention {
  kind: string;
  seg: number;
  counted: boolean;
  several: boolean;
  /** Named as one already named ("the helicopter"). */
  same: boolean;
  thing: string;
  phrase: string;
  /** The words before the kind's word after the last that only points at it ("a", "their", "two"), plain (KIND-1): "stolen" in "a stolen helicopter", "robbers" in "the robbers' helicopter". */
  mods: string[];
  /** The kind's word names the thing itself, not something of it ("a helicopter rotor", "the helicopter crews": OF_IT). */
  head: boolean;
}

interface Clause {
  toks: Tok[];
  segs: Seg[];
  mentions: Mention[];
}

function tokensOf(clause: string): Tok[] {
  return (clause.match(/\S+/g) ?? []).map((raw) => {
    const flat = raw.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '');
    const poss = /[a-z0-9]['’]s?$/.test(flat);
    const n = flat
      .replace(/['’]s?$/, '')
      .replace(/[^a-z0-9-]+/g, '')
      .replace(/^-+|-+$/g, '');
    return { raw, n: raw === '&' ? 'and' : n, poss };
  });
}

/** Words as the kinds' patterns read them: a hyphen is a space ("hot-air balloon", "pick-up truck"). */
const joined = (toks: readonly Tok[]): string =>
  toks
    .map((t) => t.n.replace(/-/g, ' '))
    .filter(Boolean)
    .join(' ');

const isPosition = (np: readonly Tok[]): boolean => {
  const parts = np.flatMap((t) => t.n.split('-')).filter(Boolean);
  return parts.length > 0 && parts.every((p) => POSITION.has(p) || DET.has(p)) && parts.some((p) => POSITION.has(p));
};

/** Whether the "to" that leads to phrase `i` puts a thing beside it ("next to", "tied to", "leading up to"). */
function tiedTo(segs: readonly Seg[], i: number): boolean {
  let b = i - 1;
  while (b >= 1 && !segs[b]!.np.length && PARTICLE.has(segs[b]!.lead?.n ?? '')) b--;
  return b >= 0 && TIED_TO.has(segs[b]!.np.at(-1)?.n ?? '');
}

/** Words that end in a large kind's words, at any word: "a red car", "two parked vans". */
const namesKind = (toks: readonly Tok[]): boolean => toks.some((_, k) => KIND_PATTERNS.some((p) => p.re.test(joined(toks.slice(0, k + 1)))));

/** A phrase that says where a thing far off is: "on the horizon", "in the distance", "in the far distance". */
const isAfar = (s: Seg): boolean => !!s.lead && (IN.has(s.lead.n) || NEAR.has(s.lead.n)) && AFAR_PLACE.has(s.np.at(-1)?.n ?? '');

/**
 * The words around the vehicle of phrase `i` (its name ends at the phrase's word `end - 1`; after it, words of THERE,
 * GONE and AFAR) say it does not stand in the place: it is not there ("the helicopter not shown", "the van gone",
 * "the helicopter left", "the van out of shot", "the helicopter away on a call"), or it is far off ("a ship far out
 * at sea", "a plane high in the sky", "a ship on the horizon", "in the distance a ship").
 */
function notStanding(segs: readonly Seg[], i: number, end: number): boolean {
  const seg = segs[i]!;
  const next = segs[i + 1];
  const lead = next?.lead?.n ?? '';
  // "Not far from the gate", "not far off": near.
  const tail = seg.np
    .slice(end)
    .map((t) => t.n)
    .filter((w, k, all) => !(w === 'not' && all[k + 1] === 'far') && !(w === 'far' && all[k - 1] === 'not'));
  if (tail.some((w) => NOT.has(w) || GONE.has(w))) return true;
  if (tail.some((w) => AFAR.has(w)) && (!next || FAR_ON.has(lead))) return true;
  if ((next && isAfar(next)) || (!seg.lead && i > 0 && isAfar(segs[i - 1]!))) return true;
  // "The helicopter left", "the van just left": gone. Not "left of the pyramid", "left at the kerb", "left by the gate": left there.
  if (tail.includes('left') && lead !== 'of' && !(next && (IN.has(lead) || NEAR.has(lead)) && next.np.length > 0)) return true;
  // "The helicopter away", "the van off on a job", "a van out of shot", "a ship out at sea". Not "lifting off", "pulling out", "off to one side", "away from the gate".
  if (next && !next.np.length && (lead === 'away' || lead === 'off' || lead === 'out') && !tail.some((w) => PHRASAL.has(w))) {
    const then = segs[i + 2];
    const to = then?.lead?.n ?? '';
    const what = then ? joined(then.np) : '';
    if (!then || LIST.has(to) || REL.has(to) || FOR.has(to)) return true;
    if ((to === 'on' && ERRAND.test(what)) || (to === 'of' && OUT_OF.test(what)) || (to === 'at' && what === 'sea')) return true;
  }
  return false;
}

/** A clause that only says where a thing far off is: "in the distance", "far below", "on the horizon". */
const afarOnly = (c: Clause): boolean =>
  c.toks.length > 0 && c.toks.every((t) => AFAR_WORDS.has(t.n) || isLink(t.n) || DET.has(t.n)) && c.toks.some((t) => AFAR.has(t.n) || AFAR_PLACE.has(t.n));

/** A clause as its phrases, with every large kind it names and whether it names it as standing in the picture. */
function readClause(text: string): Clause {
  const toks = tokensOf(text);
  const segs: Seg[] = [{ lead: null, np: [] }];
  for (const t of toks) {
    if (isLink(t.n)) segs.push({ lead: t, np: [] });
    else segs[segs.length - 1]!.np.push(t);
  }
  // "In the middle a tram", "on the left the van": where it is, then the thing, as a phrase of its own.
  for (let i = 1; i < segs.length; i++) {
    const s = segs[i]!;
    if (!s.lead || !(IN.has(s.lead.n) || NEAR.has(s.lead.n))) continue;
    for (let k = s.np.length - 1; k >= 1; k--) {
      if (ARTICLE.has(s.np[k]!.n) && isPosition(s.np.slice(0, k))) {
        segs.splice(i + 1, 0, { lead: null, np: s.np.splice(k) });
        break;
      }
    }
  }
  // "Next to the postbox stands a red car", "there is no van": the thing after the verb is the one there, a phrase of its own (led by the verb).
  for (let i = 0; i < segs.length; i++) {
    const np = segs[i]!.np;
    for (let k = 1; k + 1 < np.length; k++) {
      const after = np[k + 1]!.n;
      if (!INVERT.has(np[k]!.n) || !(DET.has(after) || COUNT.has(after) || NOT.has(after) || /^\d+$/.test(after))) continue;
      if (!namesKind(np.slice(k + 1)) || namesKind(np.slice(0, k))) continue;
      segs.splice(i + 1, 0, { lead: np[k]!, np: np.splice(k).slice(1) });
      break;
    }
  }
  const mentions: Mention[] = [];
  // What a list goes on with is not shown either: "no van or car", "a photo of a car and a bus", "a spot for the helicopter and the van".
  let strong = false;
  let last: Mention | null = null;
  segs.forEach((seg, i) => {
    const lead = seg.lead?.n ?? '';
    const before = i > 0 ? (segs[i - 1]!.np.at(-1)?.n ?? '') : '';
    let shown: boolean;
    let group = false;
    if (lead === '' || lead === 'with' || NEAR.has(lead) || INVERT.has(lead)) {
      shown = true;
      strong = false;
    } else if (LIST.has(lead)) {
      if (lead === 'but' || lead === 'plus') strong = false;
      if (lead === 'nor') strong = true;
      shown = !strong;
    } else if (lead === 'of') {
      group = GROUP.test(before);
      shown = group || BESIDE_OF.has(before);
      strong = !shown && NOT_ITSELF.test(before);
    } else if (lead === 'to') {
      shown = tiedTo(segs, i);
      strong = false;
    } else {
      shown = false;
      strong = FOR.has(lead) || lead === 'between';
    }
    const np = seg.np;
    if (np.length && NOT.has(np[0]!.n)) {
      shown = false;
      strong = true;
    }
    // "…and another", "…and one in the corner": a second of the vehicle just named.
    if (LIST.has(lead) && last && ANOTHER_ONE.test(joined(np))) last.several = true;
    let end = np.length;
    while (end > 1 && (THERE.has(np[end - 1]!.n) || GONE.has(np[end - 1]!.n) || AFAR.has(np[end - 1]!.n) || np[end - 1]!.n === 'yet')) end--;
    if (shown && notStanding(segs, i, end)) shown = false;
    const head = joined(np.slice(0, end));
    const next = segs[i + 1];
    for (let at = 0; at < np.length; at++) {
      if (!np[at]!.n) continue;
      const upTo = joined(np.slice(0, at + 1));
      const hit = KIND_PATTERNS.find((k) => k.re.test(upTo));
      if (!hit) continue;
      const isHead = at === end - 1;
      // "A helicopter pad", "the boat shed": a thing of the place, named after the vehicle.
      if (!isHead && FEATURE.has(np[at + 1]?.n ?? '')) continue;
      const word = upTo.split(' ').pop() ?? '';
      // "Flat planes of colour", "a plane of glass": a surface, not an aircraft.
      if (/^planes?$/.test(word) && isHead && next?.lead?.n === 'of') continue;
      // "A train of camels", "a raft of paperwork": many of a thing, not the vehicle.
      const one = /^coach(?:es)?$/.test(word) ? 'coach' : word.replace(/s$/, '');
      const ofWhat = OF_VEHICLE[one];
      if (ofWhat && isHead && next?.lead?.n === 'of' && !next.np.some((t) => ofWhat.test(t.n))) continue;
      // "The coach on the touchline", "a camel train", "a plane on the workbench": another thing of the word.
      const sense = OTHER_SENSE[one];
      if (sense && ((sense.before && at > 0 && sense.before.test(np[at - 1]!.n)) || (sense.clause && sense.clause.test(joined(toks))))) continue;
      const earlier = np.slice(0, at);
      const counted =
        isHead &&
        shown &&
        !np[at]!.poss &&
        !SMALL_HEAD.test(head) &&
        !earlier.some((t) => NAMED.has(t.n) || COPY.has(t.n)) &&
        !(next?.lead?.n === 'in' && COPY_IN.test(joined(next.np)));
      const first = np[0]!.n;
      const counts = (t: Tok | undefined): boolean => !!t && (COUNT.has(t.n) || /^\d+$/.test(t.n));
      const several =
        (/s$/.test(word) && !/(?:us|ss)$/.test(word)) ||
        (word === 'aircraft' && (!ONE_OF.has(first) || earlier.some(counts))) ||
        earlier.some((t) => MORE.has(t.n)) ||
        group ||
        // "One helicopter of two inside" (not "a train of six carriages": those are the carriages).
        (isHead && next?.lead?.n === 'of' && counts(next.np[0]) && next.np.slice(1).every((t) => !t.n || THERE.has(t.n) || hit.re.test(t.n)));
      // What picks the thing out among others of its kind (KIND-1): the words after the last that only points at it.
      const pointer = earlier.findLastIndex((t) => DET.has(t.n) || COUNT.has(t.n) || ONE_OF.has(t.n) || NOT.has(t.n));
      const mods = earlier.slice(pointer + 1).flatMap((t) => t.n.split('-')).filter(Boolean);
      const m: Mention = { kind: hit.kind, seg: i, counted, several, same: SAME.has(first), thing: thingOf(hit.kind, upTo), phrase: joined(np), mods, head: !OF_IT.has(np[at + 1]?.n ?? '') };
      mentions.push(m);
      if (counted) last = m;
    }
  });
  return { toks, segs, mentions };
}

/** A text cut at its clauses' ends (the clauses at the even places, the marks between them at the odd), and which clauses stand in quotes. */
function clausesOf(text: string): { cut: string[]; quoted: Set<number> } {
  const cut = text.split(CLAUSE_CUT);
  // A full stop inside a sentence ends nothing: "the no. 7 bus", "a 3.5 tonne lorry".
  for (let i = 1; i + 1 < cut.length; i += 2) {
    if (cut[i] !== '.' || !/^\s*[\p{Ll}\d]/u.test(cut[i + 1]!)) continue;
    cut.splice(i - 1, 3, `${cut[i - 1]}.${cut[i + 1]}`);
    i -= 2;
  }
  const quoted = new Set<number>();
  let open = false;
  for (let i = 0; i < cut.length; i++) {
    if (i % 2 === 0) {
      if (open) quoted.add(i);
    } else if (cut[i] === '“') open = true;
    else if (cut[i] === '”') open = false;
    else if (cut[i] === '"') open = !open;
  }
  return { cut, quoted };
}

/** A large kind a place's words say stands in its picture: the phrase that names it, the thing it is (thingOf), and whether they name several ("two helicopters inside", "parked cars"). */
export interface LargeNamed {
  phrase: string;
  several: boolean;
  thing: string;
  /** The words name more than one thing of the kind ("a bus and a lorry"). */
  mixed: boolean;
}

/**
 * Every large kind a place's words say stands in its picture (see above), by the first phrase that names it; `several`
 * where any phrase names more than one, or a text names another of it ("a ferry and another ferry behind it"). Read
 * from each text in turn. Words in quotes are a sign's or a name's, and name nothing.
 */
export function largeKindsNamed(...texts: (string | null | undefined)[]): Map<string, LargeNamed> {
  const out = new Map<string, LargeNamed>();
  for (const text of texts) {
    const { cut, quoted } = clausesOf(text ?? '');
    const here = new Set<string>();
    // The clause before only said where a thing far off is: "in the distance, a ship".
    let afar = false;
    for (let c = 0; c < cut.length; c += 2) {
      if (quoted.has(c)) {
        afar = false;
        continue;
      }
      const read = readClause(cut[c]!);
      const far = afar && cut[c - 1] === ',';
      afar = afarOnly(read);
      for (const m of read.mentions) {
        if (!m.counted || (far && m.seg === 0)) continue;
        const was = out.get(m.kind);
        const another = here.has(m.kind) && !m.same;
        // A word for any of the kind ("the boat") is no other thing of it than one named ("a lifeboat"), and says less.
        const other = m.thing !== was?.thing && !anyThing(m.kind, m.thing) && !anyThing(m.kind, was?.thing ?? '');
        const thing = was && anyThing(m.kind, was.thing) ? m.thing : (was?.thing ?? m.thing);
        out.set(m.kind, was ? { ...was, thing, several: was.several || m.several || another, mixed: was.mixed || other } : { phrase: m.phrase, several: m.several, thing: m.thing, mixed: false });
        here.add(m.kind);
      }
    }
  }
  return out;
}

/** Every large kind a text names in any way (standing there or not, in quotes or not), but as a thing of the place named after it ("a helicopter pad"). */
export function largeKindsMentioned(text: string | null | undefined): Set<string> {
  const { cut } = clausesOf(text ?? '');
  const out = new Set<string>();
  for (let c = 0; c < cut.length; c += 2) for (const m of readClause(cut[c]!).mentions) out.add(m.kind);
  return out;
}

/** A large kind a text names (KIND-1): whether it names several, and the words that pick out which (see Mention.mods). */
export interface KindMention {
  kind: string;
  several: boolean;
  mods: string[];
  phrase: string;
  /** The kind's word names the thing itself (not "a helicopter rotor", "the helicopter crews"). */
  head: boolean;
}

/**
 * Every naming of a large kind in a text, in any way (standing there or not, in quotes or not), but as a thing of the
 * place named after it ("a helicopter pad"), in order (KIND-1): which of the story's things of a kind it may be is read
 * from whether it names several and the words that pick it out.
 */
export function kindMentions(text: string | null | undefined): KindMention[] {
  const { cut } = clausesOf(text ?? '');
  const out: KindMention[] = [];
  for (let c = 0; c < cut.length; c += 2) for (const m of readClause(cut[c]!).mentions) out.push({ kind: m.kind, several: m.several, mods: m.mods, phrase: m.phrase, head: m.head });
  return out;
}

/**
 * What hangs on the vehicle of phrase `t`, taken out with it: from the phrase after it, the words that only say where
 * ("to one side", "in the middle", "off", "on it"), what is the vehicle's own ("with its doors open", "ready for
 * take-off", "and its pilot"), and what is said to happen to it ("that blocks the gate"). `slot`: the first phrase
 * that names where it stood (a thing of the place: it takes the vehicle's place in the sentence), else -1; `next`:
 * the phrase the clause goes on with.
 */
function hangingOn(segs: readonly Seg[], t: number, noLead: boolean[], noNp: boolean[], isTarget: (i: number) => boolean): { next: number; slot: number } {
  const n = segs.length;
  const gone = (j: number) => {
    noLead[j] = true;
    noNp[j] = true;
  };
  let j = t + 1;
  while (j < n) {
    const s = segs[j]!;
    const lead = s.lead?.n ?? '';
    const back = BACK.has(s.np[0]?.n ?? '');
    if (lead === '') break;
    if (LIST.has(lead)) {
      if (!back) break;
      gone(j++);
      continue;
    }
    if (IN.has(lead) || NEAR.has(lead)) {
      if (!s.np.length || isPosition(s.np) || back || STATE.test(joined(s.np))) {
        gone(j++);
        continue;
      }
      if (isTarget(j)) break;
      return { next: j, slot: j };
    }
    if (REL.has(lead)) {
      for (; j < n; j++) gone(j);
      break;
    }
    gone(j++);
    while (j < n && segs[j]!.lead?.n === 'of') gone(j++);
  }
  return { next: j, slot: -1 };
}

/** The words left hanging before the link of phrase `t`, taken out with it: "a kiosk next [to]", "a rope tied [to]", "leading up [to]", "in front [of]", "loaded [with]". */
function hangingBefore(segs: readonly Seg[], t: number, noLead: boolean[], noNp: boolean[], trim: number[]): void {
  let i = t - 1;
  if (segs[t]!.lead?.n === 'of' && i >= 1 && IN.has(segs[i]!.lead?.n ?? '') && isPosition(segs[i]!.np)) {
    noLead[i] = true;
    noNp[i] = true;
    i--;
  }
  while (i >= 1 && !segs[i]!.np.length && (PARTICLE.has(segs[i]!.lead?.n ?? '') || VERBAL.has(segs[i]!.lead?.n ?? ''))) noLead[i--] = true;
  if (i < 0 || noNp[i]) return;
  const np = segs[i]!.np;
  let k = np.length - trim[i]!;
  while (k > 1 && HANGS.has(np[k - 1]!.n)) k--;
  trim[i] = np.length - k;
}

/** A clause's words as left: each kept link and phrase, without a link left hanging at its end or (where words before it went) at its start. */
function wordsLeft(c: Clause, noLead: readonly boolean[], noNp: readonly boolean[], trim: readonly number[]): Tok[] {
  const kept: { tok: Tok; link: boolean; seg: number }[] = [];
  c.segs.forEach((s, i) => {
    if (s.lead && !noLead[i]) kept.push({ tok: s.lead, link: true, seg: i });
    if (!noNp[i]) for (const tok of s.np.slice(0, s.np.length - trim[i]!)) kept.push({ tok, link: false, seg: i });
  });
  for (let last = kept.at(-1); last?.link && (LIST.has(last.tok.n) || last.tok.n === 'with' || c.segs[last.seg]!.np.length > 0); last = kept.at(-1)) kept.pop();
  while (kept[0]?.link && LIST.has(kept[0].tok.n) && c.segs.slice(0, kept[0].seg).some((s) => s.np.length > 0)) kept.shift();
  return kept.map((k) => k.tok);
}

/** What a clause after a vehicle taken out may be about: anything ('all': the clause before ended on the vehicle), or only the vehicle's parts ('parts': it ended on where the vehicle stood, which "its" may be of). */
type About = 'all' | 'parts' | false;

/**
 * A clause without the vehicles of those kinds: the words left; `final`: what follows may be about a vehicle taken out
 * (About); `placed`: it said where that vehicle was before naming it ("in the middle a tram": what follows says where
 * the next thing is). Null where the clause names none of them.
 */
function stripClause(c: Clause, drop: ReadonlySet<string>): { kept: Tok[]; final: About; placed: boolean } | null {
  const targets = c.mentions.filter((m) => drop.has(m.kind) && m.counted);
  const others = c.mentions.filter((m) => drop.has(m.kind) && !m.counted);
  if (!targets.length && !others.length) return null;
  const n = c.segs.length;
  const noLead = new Array<boolean>(n).fill(false);
  const noNp = new Array<boolean>(n).fill(false);
  const trim = new Array<number>(n).fill(0);
  const isTarget = (i: number) => targets.some((m) => m.seg === i);
  let final: About = false;
  let placed = false;
  const ends = (from: number): boolean => c.segs.slice(from).every((s) => !s.np.length);
  for (const m of targets) {
    const t = m.seg;
    if (noNp[t]) continue;
    noNp[t] = true;
    const lead = c.segs[t]!.lead?.n ?? '';
    const inverted = INVERT.has(lead);
    // "Next to the postbox stands a red car" is "the postbox"; "in the middle stands a tram", "there is a van", nothing: where it was said to stand takes its place.
    if (inverted) {
      noLead[t] = true;
      for (let b = t - 1; b >= 0; b--) {
        const s = c.segs[b]!;
        if (!s.lead) {
          if (s.np.every((tok) => TIED_TO.has(tok.n) || BESIDE_OF.has(tok.n) || POSITION.has(tok.n) || DET.has(tok.n))) noNp[b] = true;
          break;
        }
        if (!(IN.has(s.lead.n) || NEAR.has(s.lead.n))) break;
        noLead[b] = true;
        if (isPosition(s.np)) noNp[b] = true;
      }
    }
    const { next, slot } = hangingOn(c.segs, t, noLead, noNp, isTarget);
    final = false;
    // Where it stood takes its place: "a tram beside the fountain" is "the fountain". What follows it may still be of the vehicle ("a helicopter on the pad, rotors still turning").
    if (slot >= 0) {
      noLead[slot] = true;
      final = ends(slot + 1) ? 'parts' : false;
      continue;
    }
    if (inverted) {
      final = ends(next) ? 'all' : false;
      continue;
    }
    const more = next < n ? c.segs[next]! : null;
    // The list it was in goes on: "with a helicopter and a shed" is "with a shed"; "a helicopter and two drums", "two drums".
    const goesOn = !!more && LIST.has(more.lead?.n ?? '') && more.np.length > 0 && !isTarget(next);
    // "In the middle a tram": where it was said to be goes with it.
    const where = lead === '' && t > 0 ? c.segs[t - 1]! : null;
    if (where?.lead && (IN.has(where.lead.n) || NEAR.has(where.lead.n)) && isPosition(where.np)) noLead[t - 1] = noNp[t - 1] = placed = true;
    if ((lead === '' || lead === 'with') && goesOn) noLead[next] = true;
    else if (lead !== '') {
      noLead[t] = true;
      hangingBefore(c.segs, t, noLead, noNp, trim);
    }
    final = ends(next) ? 'all' : false;
  }
  // Any other word of the vehicle: the phrase it is in goes ("seen from the helicopter"); a clause that starts on it goes whole ("the helicopter's tail over the edge").
  for (const m of others) {
    const i = m.seg;
    if (noNp[i]) continue;
    if (!c.segs[i]!.lead) {
      noLead.fill(true);
      noNp.fill(true);
      final = 'all';
      break;
    }
    noLead[i] = true;
    noNp[i] = true;
    hangingBefore(c.segs, i, noLead, noNp, trim);
  }
  return { kept: wordsLeft(c, noLead, noNp, trim), final, placed };
}

/** A clause that only says how a thing looks: "white with a red stripe", "red and rusting". Not "white walls behind", "old and grey stone walls". */
function looks(c: Clause): boolean {
  const [first, ...rest] = c.segs;
  if (!first!.np.length || !first!.np.every((t) => LOOKS.has(t.n))) return false;
  return rest.every(
    (s) =>
      (s.lead?.n === 'with' || LIST.has(s.lead?.n ?? '')) &&
      s.np.length > 0 &&
      s.np.every((t, k) => LOOKS.has(t.n) || ARTICLE.has(t.n) || BACK.has(t.n) || (k === s.np.length - 1 && MARKS.has(t.n))),
  );
}

/**
 * A clause after one that ended on a vehicle taken out, and about that vehicle: "its rotor blades drooping", "which
 * has a dented door", "rotors still turning", "white with a red stripe", "beyond it". After one that ended on where
 * the vehicle stood (`about` 'parts'), only the vehicle's own parts: "its lights" may be the pad's.
 */
function isAbout(c: Clause, about: Exclude<About, false>): boolean {
  if (PARTS.test(joined(c.toks))) return true;
  if (about === 'parts') return false;
  if (BACK_START.has(c.toks[0]?.n ?? '')) return true;
  if (looks(c)) return true;
  return c.segs.length === 2 && !c.segs[0]!.np.length && /^(?:it|them)$/.test(joined(c.segs[1]!.np));
}

/** A clause after one that was a vehicle taken out, saying where it stood ("on a flat roof"): the place, without the link; null where the clause does not start so. */
function whereItStood(c: Clause): Tok[] | null {
  const first = c.segs[1];
  // "Waits by the kerb", "parked on the verge": words that only say it was there go with it.
  if (!c.segs[0]!.np.every((t) => THERE.has(t.n)) || !first?.lead || !(IN.has(first.lead.n) || NEAR.has(first.lead.n))) return null;
  const n = c.segs.length;
  const noLead = new Array<boolean>(n).fill(false);
  const noNp = new Array<boolean>(n).fill(false);
  noNp[0] = true;
  const { slot } = hangingOn(c.segs, 0, noLead, noNp, () => false);
  if (slot >= 0) noLead[slot] = true;
  return wordsLeft(c, noLead, noNp, new Array<number>(n).fill(0));
}

/** A clause that starts with where the next thing is: "outside number 12", "by the gate". */
const whereFirst = (c: Clause): boolean => c.segs.length >= 2 && !c.segs[0]!.np.length && !!c.segs[1]!.lead && (IN.has(c.segs[1]!.lead.n) || NEAR.has(c.segs[1]!.lead.n)) && c.segs[1]!.np.length > 0;

/** A clause that ends on a link with nothing after it yet: "a street with", "a fountain and". */
const endsOnLink = (c: Clause): boolean => {
  const last = c.segs.at(-1)!;
  return c.segs.length >= 2 && !last.np.length && (last.lead?.n === 'with' || LIST.has(last.lead?.n ?? ''));
};

/** A clause that only says where: "in the corner", "on the left". */
const onlyWhere = (c: Clause): boolean => c.segs.length === 2 && !c.segs[0]!.np.length && !!c.segs[1]!.lead && (IN.has(c.segs[1]!.lead.n) || NEAR.has(c.segs[1]!.lead.n)) && isPosition(c.segs[1]!.np);

const OPENS = /^[([“]$/;
const CLOSES = /^[)\]”]$/;
const ENDS = /^[.!?]$/;
const PARTS_APART = /^(?:[,;:]|\s[-–—]+\s|[–—])$/;

/** Brackets left without their other half, taken out. */
function balanced(text: string): string {
  const chars = [...text];
  const open: number[] = [];
  const out = new Set<number>();
  chars.forEach((ch, i) => {
    if (ch === '(' || ch === '[') open.push(i);
    else if (ch === ')' || ch === ']') {
      if (open.length) open.pop();
      else out.add(i);
    }
  });
  for (const i of open) out.add(i);
  return out.size ? chars.filter((_, i) => !out.has(i)).join('') : text;
}

/**
 * A place's words without the large kinds named (KI-803): what a set is painted from when the story brings its own
 * vehicle of that kind (see above). The text itself where it names none of them. Null where the place cannot be put
 * without them: nothing of it is left ("a helicopter", "a van at night"), or what is left still names one.
 */
export function withoutLargeKinds(text: string, kinds: Iterable<string>): string | null {
  const drop = new Set(kinds);
  if (!drop.size) return text;
  const { cut, quoted } = clausesOf(text);
  const out = cut.slice();
  const removed: number[] = [];
  let changed = false;
  // The clause before ended on a vehicle taken out, or where it stood: what follows may be about it. `whole`: that clause was the vehicle alone.
  let about: About = false;
  let whole = false;
  // The clauses inside brackets: there a colon goes on with the aside ("(the helicopter is not shown: it is a prop)").
  const inParens = new Set<number>();
  for (let i = 0, depth = 0; i < cut.length; i++) {
    if (i % 2 === 0) {
      if (depth > 0) inParens.add(i);
    } else if (/^[([]$/.test(cut[i]!)) depth++;
    else if (/^[)\]]$/.test(cut[i]!)) depth = Math.max(0, depth - 1);
  }
  // Inside brackets or dashes that open right after it: "a helicopter (white, with a red stripe)", "a helicopter—white, small—near the edge".
  let inBrackets = false;
  // The last clause of its own brackets.
  let ownEnded = -1;
  // The last clause left as it was that only says where ("in the corner").
  let placed = -1;
  let inDashes = false;
  const isDash = (mark: string | undefined): boolean => !!mark && /^(?:\s[-\u2013\u2014]+\s|[\u2013\u2014])$/.test(mark);
  /** A pair of dashes opens before clause `c`: another follows before the sentence ends. */
  const dashesFrom = (c: number): boolean => {
    if (!isDash(cut[c - 1])) return false;
    for (let d = c + 1; d < cut.length; d += 2) {
      if (isDash(cut[d])) return true;
      if (ENDS.test(cut[d]!)) return false;
    }
    return false;
  };
  const put = (c: number, kept: readonly Tok[]) => {
    if (!kept.length) {
      removed.push(c);
      return;
    }
    const was = cut[c]!;
    out[c] = `${/^\s/.test(was) ? ' ' : ''}${kept.map((t) => t.raw).join(' ')}${/\s$/.test(was) ? ' ' : ''}`;
  };
  for (let c = 0; c < cut.length; c += 2) {
    const read = readClause(cut[c]!);
    if (!read.toks.length) continue;
    const named = read.mentions.some((m) => drop.has(m.kind));
    if (inBrackets || (about === 'all' && OPENS.test(cut[c - 1] ?? '') && !quoted.has(c))) {
      inBrackets = !CLOSES.test(cut[c + 1] ?? ')');
      ownEnded = c;
      removed.push(c);
      changed = true;
      continue;
    }
    if (inDashes || (about === 'all' && dashesFrom(c))) {
      inDashes = !isDash(cut[c + 1]);
      removed.push(c);
      changed = true;
      continue;
    }
    // What follows a closing mark, a full stop or a colon is a new thing, not more of the vehicle (but after its own brackets).
    const mark = cut[c - 1] ?? '';
    if ((CLOSES.test(mark) && ownEnded !== c - 2) || ENDS.test(mark) || (mark === ':' && !inParens.has(c)) || mark === '"') {
      about = false;
      whole = false;
    }
    if (quoted.has(c)) {
      // A sign or a name with the vehicle's word in it goes, quotes and all.
      if (named) {
        removed.push(c);
        changed = true;
      }
      continue;
    }
    if (about && isAbout(read, about)) {
      removed.push(c);
      changed = true;
      continue;
    }
    const stood: Tok[] | null = whole && !named ? whereItStood(read) : null;
    about = false;
    whole = false;
    if (stood) {
      put(c, stood);
      changed = true;
      whole = !stood.length;
      about = whole ? 'all' : false;
      continue;
    }
    const r = stripClause(read, drop);
    if (!r) {
      // "In the corner, a black car"; "with, outside number 12, a parked red car": a clause that only says where the next thing is.
      const before = c >= 2 && out[c - 2] === cut[c - 2] && /^[,;]$/.test(cut[c - 1] ?? '') ? readClause(cut[c - 2]!) : null;
      placed = onlyWhere(read) || (!!before && endsOnLink(before) && whereFirst(read)) ? c : -1;
      continue;
    }
    changed = true;
    put(c, r.kept);
    about = r.final;
    whole = !r.kept.length && !r.placed;
    // "In the corner, a black car": the clause that only said where it was goes with it, and what follows says where the next thing is.
    if (!r.kept.length && placed === c - 2 && cut[c - 1] === ',') {
      removed.push(placed);
      whole = false;
    }
  }
  if (!changed) return text;
  // A clause that went takes one of the marks around it with it: both brackets or quotes around it, else the mark that set it off.
  // Clauses that went side by side, set apart by a comma or a semicolon, go as one, the mark between them too.
  const gone = [...new Set(removed)].sort((a, b) => a - b);
  for (let i = 0; i < gone.length; i++) {
    const from = gone[i]!;
    while (i + 1 < gone.length && gone[i + 1] === gone[i]! + 2 && /^[,;:]$/.test(out[gone[i]! + 1]!)) i++;
    const to = gone[i]!;
    for (let c = from; c <= to; c++) out[c] = '';
    const left = from > 0 ? out[from - 1]! : '';
    const right = to + 1 < out.length ? out[to + 1]! : '';
    const inQuotes = quoted.has(from) && quoted.has(to);
    const opens = OPENS.test(left) || (left === '"' && inQuotes);
    const closes = CLOSES.test(right) || (right === '"' && inQuotes);
    if (opens && closes) out[from - 1] = out[to + 1] = '';
    else if (opens) {
      if (PARTS_APART.test(right)) out[to + 1] = '';
    } else if (closes) {
      if (PARTS_APART.test(left)) out[from - 1] = '';
    } else if (!left) {
      if (PARTS_APART.test(right) || ENDS.test(right)) out[to + 1] = '';
    } else if (!right) {
      if (PARTS_APART.test(left)) out[from - 1] = '';
    } else if (ENDS.test(left) || (left === ':' && !ENDS.test(right))) out[to + 1] = '';
    // "A lane behind the depot; [a white van, engine running,] waits by the kerb": the stronger mark stays.
    else if (left === ';' && right === ',') out[to + 1] = '';
    else out[from - 1] = '';
  }
  let tidy = balanced(out.join(''))
    .replace(/\s+/g, ' ')
    .replace(/\s+([.;:,!?)\]”])/g, '$1')
    .replace(/([([“])\s+/g, '$1')
    .replace(/\(\s*\)|\[\s*\]|“\s*”|"\s*"/g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s+([.;:,!?)\]”])/g, '$1')
    // A thing's article left alone before a link or a mark: "a [helicopter] and a shed".
    .replace(/(^|[\s(])(?:a|an|the)(?=\s+(?:and|or|but)\s|\s*[.;:,!?)]|\s*$)/gi, '$1')
    .replace(/\s+/g, ' ')
    .replace(/\s+([.;:,!?)\]”])/g, '$1')
    // A link left with nothing after it: "a fountain and[, to the right, a tram waiting].", "houses with[, outside number 12, a parked car].".
    .replace(/\s+(?:and|or|but|plus|nor|with)(?=\s*(?:[.;:!?)\]]|$))/gi, '')
    .replace(/[,;:](?=\s*[.;:,!?])/g, '')
    .replace(/^[\s.;:,!?)\]”–—-]+/, '')
    .replace(/[\s,;:([“–—-]+$/, '')
    .trim();
  // A link left at the very start by what went before it: "[a helicopter,] by the glass pyramid".
  const firstWas = tokensOf(text)[0]?.n ?? '';
  for (let first = tokensOf(tidy)[0]; first && first.n !== firstWas && isLink(first.n) && !REL.has(first.n); first = tokensOf(tidy)[0]) tidy = tidy.slice(tidy.indexOf(first.raw) + first.raw.length).trim();
  if (!/\p{L}{3}/u.test(tidy)) return null;
  const left = tokensOf(tidy);
  // Something of the place is left: a word that is no link, no position and no time of day.
  const ofThePlace = (t: Tok): boolean => t.n.length >= 3 && !isLink(t.n) && !t.n.split('-').every((p) => POSITION.has(p) || DET.has(p) || TIME.has(p) || COUNT.has(p) || THERE.has(p) || HANGS.has(p));
  if (!left.some(ofThePlace) || BACK_START.has(left[0]!.n) || BACK.has(left[0]!.n)) return null;
  // It never names the kind again, in any form.
  if ([...largeKindsMentioned(tidy)].some((kind) => drop.has(kind))) return null;
  // Sentences start as they did.
  if (/^\s*\p{Lu}/u.test(text)) tidy = tidy.replace(/^\p{Ll}/u, (ch) => ch.toUpperCase());
  if (/[.!?]\s+\p{Lu}/u.test(text) && !/[.!?]\s+\p{Ll}/u.test(text)) tidy = tidy.replace(/([.!?]\s+)(\p{Ll})/gu, (_, gap: string, ch: string) => gap + ch.toUpperCase());
  return tidy;
}
