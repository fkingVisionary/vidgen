/**
 * Things with a face or legs of their own (KI-980). A thing is asked for as an object that is no character: "no face,
 * no eyes, no mouth, no arms, no legs", and its check fails one that has them (a window once grew a face and legs). A
 * guard dog, a horse, a statue or a mask asked for so comes out faceless and legless, or fails its check and is lost.
 * Only the thing's own noun is read: a dog lead is no dog, a horse box no horse and a mask's box no mask.
 */

/** What has a face of its own: an animal, or a thing made in the likeness of a person or an animal. */
export type OwnFace = 'animal' | 'likeness';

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
/** Things made in the likeness of a person or an animal, and what is worn as a face. */
const LIKENESSES = anyOf(
  'statues? statuettes? busts? figurines? waxworks? effigy effigies dolls? puppets? marionettes? mannequins? manikins?',
  '(?:shop|display|tailors?|dressmakers?|crash_test|ventriloquists?)_(?:dummy|dummies) scarecrows? gargoyles? teddy',
  'teddies masks? suits?_of_armou?r',
);
/** Phrases whose last word is an animal's and which are none: a clothes horse, a computer mouse, a hot dog, a meal. */
const NOT_ONE = new RegExp(
  `(?:^| )(?:${anyOf(
    '(?:clothes|saw|pommel|vaulting)_horses? (?:computer|wireless|optical|usb|bluetooth|pc)_(?:mouse|mice)',
    '(?:hot|corn)_dogs? (?:roast(?:ed)?|fried|grilled|cooked|boiled|baked|smoked|tinned|canned|frozen)_.+',
  )})$`,
);
/** Words that say an animal is a made one ("a toy horse", "a bronze lion"): it has its face, and it is no animal. */
const MADE = new RegExp(
  `(?:^| )(?:${anyOf(
    'toy teddy gummy stuffed plush rocking hobby rubber plastic wooden carved stone marble bronze brass golden gold',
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
    'through and or that which who while whose as to like wearing holding carrying',
    '[a-z]+ing_(?:an?|the|its|his|her|their)',
  )})\\b`,
);
/** Said of the thing after its noun: "a dog lying down", "a horse tied up". */
const SAID_AFTER = /(?:ed|ing)$|^(?:up|down|out|asleep|still|alone)$/;

/** What a phrase is about: the words of its first clause up to where its noun ends. */
function nounPhrase(text: string): string {
  const clause = text
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/(?<=\w)-(?=\w)/g, ' ')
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

/**
 * Whether a thing has a face or legs of its own, read off the noun of its name, then of its description ("Rex", "a
 * large brown guard dog"). Null for every other thing: it is drawn, and checked, as an object without them.
 */
export function ownFaceOf(...texts: readonly string[]): OwnFace | null {
  for (const text of texts) {
    const noun = nounPhrase(text);
    if (NOT_ONE.test(noun)) return null;
    if (LIKENESS.test(noun)) return 'likeness';
    if (ANIMAL.test(noun)) return MADE.test(noun) ? 'likeness' : 'animal';
  }
  return null;
}
