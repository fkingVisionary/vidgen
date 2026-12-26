/**
 * Things with a face or legs of their own (KI-980). A thing is asked for as an object that is no character: "no face,
 * no eyes, no mouth, no arms, no legs", and its check fails one that has them (a window once grew a face and legs). A
 * guard dog, a horse, a statue or a mask asked for so comes out faceless and legless, or fails its check and is lost.
 * Only the thing's own noun is read: a dog lead is no dog, a horse box no horse and a mask's box no mask. A name is
 * often no more than a name ("Black Hawk", a helicopter; "Dove with Green Peas", a painting), so what the description
 * says the thing is goes before it.
 */
import { harnessOf } from '../stage/harness.ts';
import { largeKindOf, type LargeKind } from '../stage/scale.ts';

/**
 * What has a face of its own: an animal, a thing made in the likeness of a person or an animal, or an animal in harness
 * (harness.ts), of which half is an animal and half a cart, a carriage or a load.
 */
export type OwnFace = 'animal' | 'likeness' | 'harness';

const anyOf = (...lines: string[]) => lines.join(' ').replaceAll(' ', '|').replaceAll('_', ' ');

/** Animals by their noun ("_" is a space inside one). */
const ANIMALS = anyOf(
  'animals? creatures? beasts? dogs? puppy puppies hounds? bloodhounds? greyhounds? bulldogs? sheepdogs? alsatians?',
  'german_shepherds? labradors? retrievers? terriers? poodles? spaniels? collies? dachshunds? rottweilers?',
  'dobermans? husky huskies beagles? cats? kittens? (?:sea)?horses? pony ponies foals? mares? stallions? donkeys?',
  'mules? zebras? camels? llamas? alpacas? giraffes? cows? calf calves cattle bulls? ox oxen bison buffalo(?:es)?',
  'goats? sheep lambs? pigs? piglets? hogs? boars? deer stags? reindeer moose elks? bears? pandas? koalas?',
  'kangaroos? wombats? wolf wolves fox foxes lions? lioness(?:es)? tigers? leopards? cheetahs? panthers? elephants?',
  'rhinos? rhinoceros(?:es)? hippos? hippopotamus(?:es)? monkeys? apes? gorillas? chimps? chimpanzees?',
  'orang_?utans? baboons? rabbits? hares? hamsters? guinea_pigs? mouse mice rats? squirrels? hedgehogs? badgers?',
  'otters? beavers? ferrets? weasels? raccoons? skunks? snakes? pythons? cobras? lizards? iguanas? crocodiles?',
  'alligators? tortoises? turtles? frogs? toads? birds? parrots? pigeons? doves? crows? ravens? magpies?',
  '(?:sea)?gulls? owls? eagles? hawks? falcons? vultures? swans? goose geese ducks? ducklings? hens? chickens?',
  'chicks? roosters? cockerels? turkeys? peacocks? flamingos? flamingoes pelicans? penguins? ostrich(?:es)? emus?',
  'whales? dolphins? porpoises? sharks? walrus(?:es)? octopus(?:es)? squids? fish goldfish crabs? lobsters?',
  'spiders? scorpions? bees? wasps? ants? butterfly butterflies moths? snails? worms? dinosaurs? dragons? unicorns?',
);
/** Things made in the likeness of a person or an animal, and what is worn as a face or as a whole animal. */
const LIKENESSES = `${anyOf(
  'statues? statuettes? busts? figurines? waxworks? effigy effigies dolls? puppets? marionettes? mannequins? manikins?',
  'dummy dummies scarecrows? gargoyles? teddy teddies masks? suits?_of_armou?r snowman snowmen gnomes? robots?',
  '(?:wax|action|toy|carved|plastic|clay|wooden|stone|bronze)_figures? skeletons? skulls?',
)}|(?:${ANIMALS}|mascot) (?:costume|suit)s?`;
/**
 * Phrases whose last word is an animal's or a likeness's and which are none: a clothes horse, a computer mouse, a hot
 * dog, a meal, a baby's dummy, and a robot that is a machine at work and has no face.
 */
const NOT_ONE = new RegExp(
  `(?:^| )(?:${anyOf(
    '(?:clothes|saw|pommel|vaulting)_horses? (?:computer|wireless|optical|usb|bluetooth|pc)_(?:mouse|mice)',
    '(?:hot|corn)_dogs? (?:roast(?:ed)?|fried|grilled|cooked|boiled|baked|smoked|tinned|canned|frozen)_.+',
    'bab(?:y|ys|ies)_(?:dummy|dummies)',
    '(?:bomb|disposal|industrial|factory|welding|warehouse|delivery|cleaning|vacuum|mowing)_robots?',
  )})$`,
);
/** Makes called after an animal: the name says nothing of a face, and the description decides. */
const MAKES = new RegExp(`(?:^| )(?:${anyOf('(?:black|sea)_hawks? ford_falcons?')})$`);
/**
 * Things with no face that are often called after an animal, by the noun a description has for them: a picture, a coin,
 * a sign, a book. A vehicle or a piece of furniture is known by its large kind (largeKindOf). A thing that is on
 * neither list ("a big mean brute") leaves it to the name.
 */
const FACELESS = new RegExp(
  `(?:^| )(?:${anyOf(
    'frames? pictures? paintings? portraits? canvas(?:es)? prints? posters? photos? photographs? drawings?',
    'sketch(?:es)? engravings? etchings? tapestry tapestries postcards? stamps? stickers? labels? logos? signs?',
    'flags? banners? cards? coins? medals? badges? brooch(?:es)? pendants? necklaces? bracelets? rings? jewels?',
    'gems? diamonds? books? notebooks? box(?:es)? cases? crates? bags? sacks? bottles? cans? tins? jars? packets?',
    'cages? traps? kennels? beds? sheds? saddles? leads? leash(?:es)? collars? harness(?:es)? machines? devices?',
    'tools? safes? locks? keys? guns? pistols? revolvers? rifles? knife knives watch(?:es)? clocks? engines?',
    'crafts? rockets? missiles? buildings? houses? pubs? vacuums? cleaners? mowers?',
  )})$`,
);
/** A copy of whatever it is a copy of: "The bear", "a stuffed toy with a ribbon". Alone it says nothing of a face. */
const COPY = /(?:^| )(?:toys?|ornaments?|carvings?|sculptures?|trophy|trophies|piggy banks?)$/;
/** Words that say an animal is a made one ("a toy horse", "a bronze lion"): it has its face, and it is no animal. */
const MADE = new RegExp(
  `(?:^| )(?:${anyOf(
    'toy teddy gummy stuffed plush rocking hobby rubber plastic wooden carved stone marble bronze brass gold',
    'golden(?!_(?:retriever|labrador|eagle)s?$)',
    'silver metal glass china porcelain ceramic clay paper cardboard chocolate inflatable knitted mechanical clockwork',
    'robot(?:ic)?',
  )}) `,
);
const ANIMAL = new RegExp(`(?:^| )(?:${ANIMALS})$`);
const LIKENESS = new RegExp(`(?:^| )(?:${LIKENESSES})$`);

/** Several of a thing are that thing: "a pair of horses", "a pack of dogs". */
const SOME_OF = /^(?:an? |the )?(?:pair|team|herd|flock|pack|string|couple|swarm|shoal|litter) of /;
/** Where a thing's own noun ends: the words that say where it is, what it has or what it does. */
const NOUN_ENDS = new RegExp(
  `\\b(?:${anyOf(
    'with without of on in at from for by near under beside behind inside outside across along against into onto over',
    // "Round" is most often a look: "a round grey vacuum cleaner".
    'around round_(?:an?|the|its|his|her|their) showing depicting',
    'through and or that which who while whose as to like wearing holding carrying called named',
    '[a-z]+ing_(?:an?|the|its|his|her|their)',
  )})\\b`,
);
/**
 * Said of the thing after its noun: "a dog lying down", "a horse tied up". By name and never by their ending: a dog
 * bed, a cow shed, bird seed, a bull ring and a chicken wing end as these do, and are no animals.
 */
const SAID_AFTER = new RegExp(
  `^(?:${anyOf(
    'lying sitting standing sleeping resting waiting crouching kneeling hanging leaning looking staring watching',
    'barking growling snarling howling running walking trotting galloping jumping leaping rearing prowling grazing',
    'eating drinking swimming flying tied tethered chained leashed muzzled harnessed saddled curled perched caged',
    'trapped mounted seated dressed painted displayed abandoned discarded toppled cracked chipped folded wrapped',
    'filled covered marked sealed shaped made broken torn worn up down out asleep still alone',
  )})$`,
);

/** Words that say only how a thing looks. */
const LOOKS = `(?:${anyOf(
  'very rather large big huge giant small little tiny long short tall wide narrow broad deep flat round square thin',
  'thick slim fat lean heavy light dark pale bright plain simple shiny glossy matt smooth rough soft hard old new',
  'young antique modern vintage dirty clean dusty muddy rusty battered dented scratched worn torn ragged scruffy',
  'shaggy fluffy furry hairy woolly fierce angry friendly sturdy stocky bulky chunky muscular strong elegant ornate',
  'black white grey gray brown tan beige cream red orange yellow green blue navy purple pink gold golden silver bronze',
)})`;
const MORE_LOOKS = new RegExp(`\\b(${LOOKS}) and (?=${LOOKS}\\b)`, 'g');
/** Looks alone up to a comma, and the thing itself after it. */
const LOOKS_FIRST = new RegExp(
  `^((?:(?:an?|the|one|two|three) )?${LOOKS}(?: ${LOOKS})*), ` +
    '(?!(?:an?|the|its|his|her|with|no|one|two|and|but|[a-z]+ing)\\b)',
);

/**
 * A text in small letters, the looks it opens with drawn together so that they lead to the thing: "a large, dark guard
 * dog" is a dog and "a black and white cat" a cat, and both were read as far as "a large" and "a black".
 */
function inOnePhrase(text: string): string {
  let t = text
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/(?<=\w)-(?=\w)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(MORE_LOOKS, '$1 ');
  while (LOOKS_FIRST.test(t)) t = t.replace(LOOKS_FIRST, '$1 ');
  return t;
}

/** The vehicle or the piece of furniture a description is of (largeKindOf), its looks read as one phrase; else null. */
export const largeKindIn = (description: string): LargeKind | null =>
  largeKindOf(description) ?? largeKindOf(inOnePhrase(description));

/**
 * What a phrase is about, in small letters: the words of its first clause up to where its noun ends. Without an article
 * a comma ends it ("brown, leather collar" is a brown dog's collar, and not a brown collar).
 */
export function nounPhrase(text: string): string {
  const clause = (/^\s*(?:an?|the|one|two|three)\s/i.test(text) ? inOnePhrase(text) : inOnePhrase(text.split(',')[0]!))
    .split(/[.,;:()!?–—]| - /)[0]!
    .replace(/\s+/g, ' ')
    .trim()
    .replace(SOME_OF, '');
  // The one name here with an "of" in it.
  const armour = /^(?:.* )?suits? of armou?r\b/.exec(clause);
  if (armour) return armour[0];
  const words = clause.split(NOUN_ENDS)[0]!.trim().split(' ');
  while (words.length > 1 && SAID_AFTER.test(words.at(-1)!)) words.pop();
  return words.join(' ');
}

/** What a thing is made of, and words that name no kind of thing. */
const STUFF = anyOf(
  'steel iron metal metallic aluminium aluminum chrome brass copper wood wooden leather canvas plastic rubber glass',
  'fabric cloth paint painted striped things? objects? items? ones? shapes? body bodies',
);
const NO_KIND = new RegExp(`^(?:${LOOKS}|${STUFF})$`);
/**
 * Whether a description says how a thing looks and never what it is ("white with a red stripe", "black, thick"): the
 * phrase it opens with ends in a look, or in what the thing is made of.
 */
export const looksAlone = (description: string): boolean =>
  NO_KIND.test(nounPhrase(description).split(' ').at(-1)!);

/** What a text says of a thing's face: one of its own, none, or nothing either way (null: "Rex", "brown and white"). */
function faceIn(text: string): 'animal' | 'likeness' | 'none' | 'copy' | null {
  const noun = nounPhrase(text);
  if (NOT_ONE.test(noun) || FACELESS.test(noun)) return 'none';
  if (MAKES.test(noun)) return null;
  if (LIKENESS.test(noun)) return 'likeness';
  if (ANIMAL.test(noun)) return MADE.test(noun) ? 'likeness' : 'animal';
  if (COPY.test(noun)) return 'copy';
  return largeKindIn(text) ? 'none' : null;
}

/**
 * Whether a thing has a face or legs of its own, read off the noun of its name and of its description ("Rex", "a large
 * brown guard dog"). A description that says it is another thing decides against its name ("Black Hawk", "a dark green
 * military helicopter"; "Dove with Green Peas", "a flat picture frame"). Null for every other thing: it is drawn, and
 * checked, as an object without them. An animal and what it pulls are known before either of the two is read alone:
 * the one was "just the animal", the other an object with no legs, and each lost the other half (KI-981).
 */
export function ownFaceOf(name: string, description = ''): OwnFace | null {
  if (harnessOf(name, description)) return 'harness';
  const [called, told] = [faceIn(name), faceIn(description)];
  if (told === 'none' || (called === 'none' && told !== 'likeness')) return null;
  if (called === 'likeness' || told === 'likeness') return 'likeness';
  if (called !== 'animal' && told !== 'animal') return null;
  return called === 'copy' || told === 'copy' ? 'likeness' : 'animal';
}
