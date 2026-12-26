import { describe, expect, it } from 'vitest';
import { ownFaceOf } from './own-face.ts';

const HARNESSED = 'a brown horse harnessed to a small wooden cart';

// KI-980: a guard dog, a horse or a statue was asked for with "no face, no legs", and its check failed one that had
// them. Only the thing's own noun decides: a dog lead is no dog.
describe('things with a face or legs of their own (KI-980)', () => {
  it.each([
    ['a large brown guard dog with a studded collar', 'animal'],
    ['the police horse', 'animal'],
    ['a pair of horses', 'animal'],
    ['a pack of dogs, barking', 'animal'],
    ['a German shepherd lying on its side', 'animal'],
    ['a black cat asleep on a cushion', 'animal'],
    ['a horse tied up outside the bank', 'animal'],
    ['three emus', 'animal'],
    ['a large, dark guard dog with a collar', 'animal'],
    ['a black and white cat', 'animal'],
    ['a dog called Rex', 'animal'],
    ['a golden retriever', 'animal'],
    ['a bull chained to a post', 'animal'],
    ['a beached whale', 'animal'],
    ['a flock of geese', 'animal'],
    ['a marble statue of a general', 'likeness'],
    ['a bronze bust on a wooden stand', 'likeness'],
    ['an old porcelain doll', 'likeness'],
    ['a shop mannequin in a red coat', 'likeness'],
    ["the tailor's dummy", 'likeness'],
    ['a suit of armour holding a spear', 'likeness'],
    ['a dented suit of armor', 'likeness'],
    ['a carnival mask', 'likeness'],
    ['a black ski mask with two holes', 'likeness'],
    ['a toy horse', 'likeness'],
    ['a teddy bear with one eye', 'likeness'],
    ['a golden lion', 'likeness'],
    ['a stuffed bear rearing up', 'likeness'],
    ['a dummy tied to the driving seat', 'likeness'],
    ['a wax figure of the king', 'likeness'],
    ['a snowman with a carrot nose', 'likeness'],
    ['a silver robot with a square head and two arms', 'likeness'],
    ['a skeleton hanging from a hook', 'likeness'],
    ['a human skull', 'likeness'],
    ['a garden gnome holding a fishing rod', 'likeness'],
    ['a brown bear costume', 'likeness'],
    ['a gorilla suit', 'likeness'],
  ] as const)('%s: %s', (words, kind) => expect(ownFaceOf(words)).toBe(kind));

  it.each([
    'a dog lead',
    // Words that end as "lying" and "tied" do, and are nouns of their own.
    'a dog bed',
    'a cow shed',
    'a dog sled',
    'bird seed',
    'horse feed',
    'a bull ring',
    'a chicken wing',
    "a guard dog's collar",
    'a horse box',
    'a bird cage with a parrot in it',
    'a mouse trap',
    "a doll's house",
    'a mask box',
    'a clothes horse',
    'a computer mouse',
    'a hot dog in a paper tray',
    'a roast chicken on a plate',
    "a baby's dummy",
    'a bomb robot on tracks',
    'a robot vacuum cleaner',
    'a skeleton key',
    'a police costume',
    'a grey suit',
    'a photograph of a dog',
    'a leather saddle for a horse',
    'a painting showing the horse',
    'a gold frame around a painted horse',
    'a gold frame round a painted horse',
    'a steel door',
    'the abandoned Bell 206 JetRanger',
    '',
  ])('%s: an object without them', (words) => expect(ownFaceOf(words)).toBeNull());

  it('a name that says nothing leaves it to the description; one that names a thing with no face too', () => {
    expect(ownFaceOf('Rex', 'a large brown guard dog')).toBe('animal');
    expect(ownFaceOf('The lead', 'a leather lead for a guard dog')).toBeNull();
  });

  // Many a name ends in an animal and is only a name: a helicopter was asked for as "a single animal ... with the face
  // and the legs such an animal has", and its check told that a face is no fault.
  it.each([
    ['Black Hawk', 'a dark green military helicopter', null],
    ['Black Hawk', 'a large, dark green helicopter', null],
    ['Black Hawk', 'large, dark green military helicopter', null],
    ['The Ford Falcon', 'a white 1970s sedan with a dented door', null],
    ['The Ford Falcon', 'white, with a dented door', null],
    ['Dove with Green Peas', 'a flat picture frame with a simple coloured landscape inside, no people in it', null],
    ['The Sea Wolf', 'a small fishing boat', null],
    ['The Bull', 'a wooden pub sign', null],
    ['Golden Eagle', 'a heavy gold coin', null],
    ['The mouse', 'a grey computer mouse with a cable', null],
    ['The bird cage', 'a green parrot behind bars', null],
    ['The guard dog', 'large and brown, with a studded collar', 'animal'],
    ['The guard dog', 'a big mean brute with a studded collar', 'animal'],
    ['The guard dog', 'brown, leather collar', 'animal'],
    ['The police horse', 'brown, with a white stripe down its nose', 'animal'],
    ['Maltese Falcon', 'a small black statuette of a bird', 'likeness'],
    ['The statue', 'a large lion on a plinth', 'likeness'],
    ['The bear', 'a stuffed toy with a red ribbon', 'likeness'],
    ['The mask', 'black wool with two holes', 'likeness'],
    ['The dummy', 'a pink plastic body in a suit', 'likeness'],
    ['The robot', 'silver with square head and two arms', 'likeness'],
    ['The robot', 'a round grey vacuum cleaner', null],
    ['The robot', 'a small tracked machine with a camera', null],
    ['The Lion', 'a round wooden box', null],
    ['Bear costume', 'brown fur with a big round head', 'likeness'],
  ] as const)('%s, "%s": %s', (name, description, kind) => expect(ownFaceOf(name, description)).toBe(kind));

  // An animal and what it pulls or carries: "just the animal ... nothing else" and "no face, no legs" both lost half.
  it.each([
    ['Horse and cart', HARNESSED],
    ['Horse and cart', ''],
    ['Horse and cart', 'an old wooden cart with two big wheels'],
    ['Horse and carriage', 'black, with a tall wheel'],
    ['Horse-drawn cart', 'a small wooden cart'],
    ['a horse-drawn carriage', ''],
    ['Cart', 'a small wooden cart pulled by a brown horse'],
    ['Hay cart', 'a wooden cart piled high with hay, pulled by a grey donkey'],
    ['Hay cart', 'piled high with hay and pulled by a donkey'],
    ['Ox cart', 'brown and old'],
    ['two horses pulling a cart', ''],
    ['The horse', 'brown, pulling a cart'],
    ['The coach', 'a golden carriage drawn by a team of white horses'],
    ['The donkey', 'a grey donkey with two heavy sacks on its back'],
    ['The mule', 'a mule laden with crates'],
    ['Old Bess', 'a large, brown horse hitched to a small, old wagon'],
    ['Milk cart', 'a white cart, a grey horse in front'],
    ['Cart', 'an old cart in the lane, a brown horse harnessed to it'],
    ['The sledge', 'a sledge pulled by six huskies'],
    ['The missing horse and cart', ''],
  ])('%s, "%s": an animal in harness', (name, description) => expect(ownFaceOf(name, description)).toBe('harness'));

  it.each([
    ['Horse', 'a brown horse', 'animal'],
    ['Cart horse', 'a heavy brown horse', 'animal'],
    ['The horse', 'a brown horse tied to a post beside a cart', 'animal'],
    ['The horse', 'a horse carrying a rider', 'animal'],
    ['The horse', 'a brown horse in a stable with a cart', 'animal'],
    ['Cart', 'a wooden cart in a yard with a horse', null],
    ['Guard dog', 'a dog pulling at its chain', 'animal'],
    ['Cart', 'a small wooden cart', null],
    ['Luggage cart', 'a steel cart with four wheels', null],
    ['Horse box', 'a white trailer', null],
    ['Horse and Carriage', 'a white van', null],
    ['Horse and cart sign', 'a wooden pub sign', null],
    ['Saddle', 'a leather saddle for a horse pulling a cart', null],
    ['Cart', 'a horse-drawn cart without its horse', null],
    ['Cart', 'a cart with a horse painted on its side', null],
    ['Horse and cart', 'a flat picture frame with a simple landscape inside', null],
    ['Railway carriage', 'a railway carriage with a horse in it', null],
    ['Toy horse and cart', 'painted wood', 'likeness'],
    ['Horse and cart', 'a small brass ornament', 'likeness'],
  ] as const)('%s, "%s": %s, and no animal in harness', (name, description, kind) => {
    expect(ownFaceOf(name, description)).toBe(kind);
  });
});
