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
    'a steel door',
    'the abandoned Bell 206 JetRanger',
    '',
  ])('%s: an object without them', (words) => expect(ownFaceOf(words)).toBeNull());

  it('a name that says nothing leaves it to the description; one that names a thing with no face too', () => {
    expect(ownFaceOf('Rex', 'a large brown guard dog')).toBe('animal');
    expect(ownFaceOf('The lead', 'a leather lead for a guard dog')).toBeNull();
  });
});
