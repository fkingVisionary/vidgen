import { describe, expect, it } from 'vitest';
import { objectOnly, placesIt } from './object-only.ts';

describe('objectOnly: a prop asked for without the place its description puts it in (KI-848)', () => {
  it.each([
    ['a single GPS unit on the seat, no brand logo', 'a single GPS unit, no brand logo'],
    ['a single bundle of zip ties on the seat', 'a single bundle of zip ties'],
    ['a single calendar sheet with one circled day on the table', 'a single calendar sheet with one circled day'],
    ['a sack of cash in the back of the van', 'a sack of cash'],
    ["a GPS unit lying on the helicopter's back seat", 'a GPS unit'],
    ['a GPS unit on the back seat of the helicopter, screen lit', 'a GPS unit, screen lit'],
    ['a phone left on the desk and a mug', 'a phone and a mug'],
    ['a red balloon in the air', 'a red balloon'],
    ['a wooden rowing boat on the water', 'a wooden rowing boat'],
    ['a rug on the floor', 'a rug'],
    ['On the table, a birthday cake', 'a birthday cake'],
    ['a bicycle propped against the wall.', 'a bicycle.'],
    ['a briefcase under the passenger seat with cash inside', 'a briefcase with cash inside'],
  ])('%s', (asked, alone) => {
    expect(objectOnly(asked)).toBe(alone);
    expect(placesIt(asked)).toBe(true);
  });

  it.each([
    'a cake on a plate',
    'a ship in a bottle',
    'a sack of cash',
    'a lamp on a stand',
    'a seat belt buckle',
    'a toy car',
    'a car seat for a child',
    'a map pin at Arninge',
    'a table lamp',
    'a photo of the helicopter',
    'a clay pipe glowing at night',
    'an air conditioner on a bracket',
    'the abandoned Bell 206 JetRanger',
    'on the seat',
  ])('%s: kept as it is', (asked) => {
    expect(objectOnly(asked)).toBe(asked);
    expect(placesIt(asked)).toBe(false);
  });
});
