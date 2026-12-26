import { describe, expect, it } from 'vitest';
import { ownFaceOf } from './own-face.ts';

// KI-980: a guard dog, a horse or a statue was asked for with "no face, no legs", and its check failed one that had
// them. Only the thing's own noun decides: a dog lead is no dog.
describe('things with a face or legs of their own (KI-980)', () => {
  it.each([
    ['a large brown guard dog with a studded collar', 'animal'],
    ['the police horse', 'animal'],
    ['two horses pulling a cart', 'animal'],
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
    'a horse-drawn carriage',
    'a bird cage with a parrot in it',
    'a mouse trap',
    "a doll's house",
    'a mask box',
    'a clothes horse',
    'a computer mouse',
    'a hot dog in a paper tray',
    'a roast chicken on a plate',
    'a photograph of a dog',
    'a leather saddle for a horse',
    'a painting showing the horse',
    'a gold frame around a painted horse',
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
    ['The horse', 'brown, pulling a cart', 'animal'],
    ['The police horse', 'brown, with a white stripe down its nose', 'animal'],
    ['Maltese Falcon', 'a small black statuette of a bird', 'likeness'],
    ['The statue', 'a large lion on a plinth', 'likeness'],
    ['The bear', 'a stuffed toy with a red ribbon', 'likeness'],
    ['The mask', 'black wool with two holes', 'likeness'],
  ] as const)('%s, "%s": %s', (name, description, kind) => expect(ownFaceOf(name, description)).toBe(kind));
});
