import { describe, expect, it } from 'vitest';
import { movesElsewhere, takesAway } from './taken-away.ts';

/**
 * KI-977: what a person's own words about a beat want gone from it. Any word of the place's name counted before, and
 * a shot of "three hostages in the lobby, not two" was planned with no place at all.
 */

const LOBBY = 'The bank lobby';
const QUAY = 'The quay';

describe('whether words take a place away', () => {
  it('not where they only name it', () => {
    for (const asked of [
      'Show three hostages in the lobby, not two.',
      'The robber walks into the bank faster.',
      'Put the policeman behind the counter of the bank.',
      'Make the bank lobby fuller: more people.',
      'Let the guard fall down in front of the bank counter.',
      'Do not let the robber leave the bank.',
      'No people in the bank lobby.',
      'No bank sign over the door.',
      'Never two robbers in the lobby at once.',
      'Move this to the vault.',
      '',
    ])
      expect({ asked, gone: takesAway(asked, LOBBY) }).toEqual({ asked, gone: false });
  });

  it('where the word before its name does', () => {
    for (const asked of [
      'Not in the bank lobby.',
      'This is not in a bank any more.',
      "The robber isn't in the lobby any more.",
      "Don't show the old bank lobby.",
      'Away from the bank, please.',
      'Take him out of the lobby.',
      'The street instead of the bank lobby.',
      'No lobby.',
      'Closer on his face, without the bank lobby.',
      'We are no longer at the bank.',
    ])
      expect({ asked, gone: takesAway(asked, LOBBY) }).toEqual({ asked, gone: true });
    expect(takesAway('No torches.', 'The quay by night, torches on poles')).toBe(true);
    expect(takesAway('Not on a quay any more.', '')).toBe(false);
  });

  it('not where something else of it goes, or it is what must stay', () => {
    for (const asked of [
      "Don't show the bank manager yet.",
      "Don't show the bank clerk's face.",
      "Don't show the lobby's clock.",
      'Replace the lobby lights with candles.',
      'Cut the lobby shot shorter.',
      'The man in the lobby should go.',
      'The lobby should go quiet.',
      'He does not leave this lobby.',
      'Do not change this lobby, only add people.',
      'Do not remove the lobby.',
      "Don't replace the lobby.",
      'Do not take him out of the lobby.',
      "I can't see the lobby.",
      'Change the lobby to look darker.',
      'Change the bank lobby to a busier one.',
    ])
      expect({ asked, gone: takesAway(asked, LOBBY) }).toEqual({ asked, gone: false });
    expect(takesAway('These are not quay workers, they are sailors.', QUAY)).toBe(false);
  });

  it('where another place is to take its place, or it should go, whatever is said after its name', () => {
    for (const asked of [
      'Replace the lobby with the vault.',
      'Swap the bank lobby for the vault.',
      'Change the bank lobby to the vault.',
      'The lobby should go.',
      'The old bank lobby has to go, please.',
      'Not in the lobby this time.',
      'Not in the bank lobby now.',
      "Don't show the bank's lobby.",
    ])
      expect({ asked, gone: takesAway(asked, LOBBY) }).toEqual({ asked, gone: true });
  });
});

describe('whether they take the shot to another place', () => {
  it.each([
    ['Move this to the vault.', true],
    ['Set the scene in the vault instead.', true],
    ['Move everything outside.', true],
    ['Closer on him, then move it into the street.', true],
    ['Move this scene to the vault.', true],
    ['Move it from the lobby to the vault.', true],
    ['Set the scene in the vault at night.', true],
    ['Set it in Paris 1973.', true],
    ['Set it in the winter garden.', true],
    ['Move it to the door of the vault.', true],
    ['Set it outside at night.', true],
    // To the place it is in, to another part of the picture, or somebody else who moves.
    ['Move this to the back of the bank lobby.', false],
    ['Move it to the left.', false],
    ['Move the policeman to the vault.', false],
    ['Put it on the counter.', false],
    ['Show the vault door behind him.', false],
    ['Move it to the counter.', false],
    ["Don't move this to the vault.", false],
  ])('%s', (asked, elsewhere) => {
    expect(movesElsewhere(asked, LOBBY)).toBe(elsewhere);
  });

  // "Set the scene at night" and "Move it into close-up" left the shot with no place.
  it.each([
    'Set the scene at night.',
    'Set it in the early morning.',
    'Set this in winter.',
    'Set the scene in 1973.',
    'Set it in the late 1970s.',
    'Set it at nine o’clock.',
    'Set it in the evening light.',
    'Set the scene in black and white.',
    'Set it in the rain at dusk.',
    'Set everything on fire.',
    'Stage it in one long take.',
    'Play it in slow motion.',
    'Play it at half speed.',
    'Play the scene in silhouette.',
    'Play it on his face.',
    'Move it into close-up.',
    'Move this to a close-up of his face.',
    'Move it into a wide shot.',
    'Move the shot to a lower angle.',
    'Move it to the next beat.',
    'Play it in the same place.',
  ])('not a time, a light, a pace or a framing: %s', (asked) => {
    expect(movesElsewhere(asked, LOBBY)).toBe(false);
  });
});
