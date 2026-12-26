import { describe, expect, it } from 'vitest';
import { SEX_CLAIMS, faceHidden, personSexOf, planSpec, sexCheckedOf, sexClaimOf, sexClaims, withSexChecked } from './sex.ts';
import type { CastPlanCharacter } from './types.ts';

/** A person of the plan, as the art director words a reused one (story 1's depot worker by default). */
const person = (over: Partial<CastPlanCharacter> = {}): CastPlanCharacter => ({
  key: 'g4s-staff-member',
  name: 'Depot staff member',
  subjectKey: null,
  basis: 'GENERIC',
  reuse: true,
  description: 'A woman, a generic unidentifiable cash-depot worker who counts money, carries bags to the vault and waits.',
  costume: 'Plain dark grey work fleece over a warm cream shirt, navy trousers, black shoes, no logo.',
  features: 'Woman in her forties, medium build, brown hair in a low ponytail, plain round face with dot eyes.',
  role: 'a depot worker',
  genericFigure: null,
  group: null,
  ...over,
});
/** The library's row of a drawing made for another story, from words that never said who they are. */
const row = (over: Partial<{ key: string; description: string; costume: string | null; features: string | null; qa: unknown }> = {}) => ({
  key: 'g4s-staff-member',
  name: 'Depot staff member',
  description: 'A generic, unidentifiable cash-depot worker of 2009 Stockholm, one person, simple cartoon figure with dot eyes and no distinguishing features.',
  costume: null,
  features: null,
  qa: { recheck: { version: 'x', passed: true } },
  ...over,
});

describe('personSexOf (SEX-1, KI-842): whom one person’s words make them', () => {
  it('reads the art director’s words: "A woman, …", "Woman in her forties", "A man, …", "Man in his thirties"', () => {
    expect(personSexOf(person())).toBe('woman');
    expect(personSexOf({ description: 'A man, the getaway pilot, drawn as a generic masked figure' })).toBe('man');
    expect(personSexOf({ features: 'Man in his thirties, average build, round masked head with dot eyes' })).toBe('man');
    expect(personSexOf({ features: 'in her early sixties, grey hair in a bun' })).toBe('woman');
    expect(personSexOf({ name: 'Masked man in a balaclava' })).toBe('man');
    expect(personSexOf({ description: 'one single robber, a woman, in her thirties, tall and thin with a long face' })).toBe('woman');
  });

  it('counts a beard or a moustache as a man’s, but not one the words deny (a group’s woman has "no beard or moustache")', () => {
    expect(personSexOf({ features: 'a short dark beard, dot eyes' })).toBe('man');
    expect(personSexOf({ features: 'a bushy brown moustache' })).toBe('man');
    expect(personSexOf({ description: 'one single reporter, a woman, in her sixties', features: 'grey hair; the same clothes in a lighter shade; no beard or moustache' })).toBe('woman');
    expect(personSexOf({ features: 'no beard, no moustache, without stubble' })).toBeNull();
    expect(personSexOf({ features: 'beardless and round-faced' })).toBeNull();
  });

  it('says nothing where the words say neither, or both', () => {
    expect(personSexOf(row())).toBeNull();
    expect(personSexOf({ description: 'An anonymous everyday reader who presents what each publication reported' })).toBeNull();
    expect(personSexOf({ description: 'a man and a woman at a market stall' })).toBeNull();
    expect(personSexOf({ description: 'A woman who hands her keys to the masked man' })).toBeNull();
  });

  it('never reads a pronoun or a relation as the person’s own: they name someone else as often as them', () => {
    expect(personSexOf({ description: 'a pilot who flew with his wife' })).toBeNull();
    expect(personSexOf({ description: 'a clerk who lays out the call chains on her table' })).toBeNull();
    expect(personSexOf({ description: 'the mother of the accused, waiting' })).toBeNull();
    expect(personSexOf({ description: 'a policeman of the night shift, a human-resources manager' })).toBeNull();
  });

  it('takes "pregnant" as a woman’s word (story 1: "a pregnant employee feared a miscarriage")', () => {
    expect(personSexOf({ name: 'Pregnant employee', description: 'a depot worker' })).toBe('woman');
  });
});

describe('faceHidden', () => {
  it('a mask, a balaclava, a silhouette, a figure seen from behind', () => {
    expect(faceHidden({ description: 'one single robber, a woman; round masked heads' })).toBe(true);
    expect(faceHidden({ costume: 'Charcoal black balaclava covering the whole head' })).toBe(true);
    expect(faceHidden({ description: 'a faceless gang figure' }, { description: 'two figures seen from behind' })).toBe(true);
    expect(faceHidden(person(), row())).toBe(false);
  });
});

describe('sexClaims: the reused people whose drawing the re-check is asked about', () => {
  it('asks of each reused person whose words say who they are, once: story 1’s depot worker as a woman, the pilot as a man', () => {
    const pilot = person({ key: 'the-pilot', name: 'The getaway pilot', description: 'A man, the getaway pilot', costume: 'a black bomber jacket', features: 'Man in his thirties' });
    const asked = sexClaims([person(), pilot], [row(), row({ key: 'the-pilot', description: 'Cut-out cartoon figure, round masked head, dot eyes' })]);
    expect([...asked]).toEqual([
      ['g4s-staff-member', 'woman'],
      ['the-pilot', 'man'],
    ]);
  });

  it('never asks again of a drawing checked for that sex (seen or drawn again for it); asks again where it was checked for the other', () => {
    const qa = (sex: 'man' | 'woman', by: 'seen' | 'redrawn') => withSexChecked({ recheck: { version: 'x' } }, sex, by, '2026-12-17T21:00:00.000Z');
    expect(sexClaims([person()], [row({ qa: qa('woman', 'seen') })]).size).toBe(0);
    expect(sexClaims([person()], [row({ qa: qa('woman', 'redrawn') })]).size).toBe(0);
    expect([...sexClaims([person()], [row({ qa: qa('man', 'seen') })])]).toEqual([['g4s-staff-member', 'woman']]);
  });

  it('asks nothing of a person drawn new (from its own words), one whose words say neither, or one the plan does not have', () => {
    expect(sexClaims([person({ reuse: false })], [row()]).size).toBe(0);
    expect(sexClaims([person({ description: 'a depot worker', features: 'dot eyes, a ponytail' })], [row()]).size).toBe(0);
    expect(sexClaims([person()], [row({ key: 'somebody-else' })]).size).toBe(0);
  });

  it('asks nothing of a drawing made with its owner’s note, which may have made her a man (KI-980)', () => {
    const at = '2026-12-26T09:00:00.000Z';
    const tried = (drawn: boolean) => ({ note: 'make her a man', at, renderId: 'r9', drawn });
    expect(sexClaims([person()], [row({ qa: { redrawTried: tried(true) } })]).size).toBe(0);
    // Asked for and not had: the drawing is the one it was, and is asked about as ever.
    expect(sexClaims([person()], [row({ qa: { redrawTried: tried(false) } })]).size).toBe(1);
    const asked = { note: 'make her a man', by: 'the owner', at };
    expect(sexClaims([person()], [row({ qa: { redrawAsked: asked } })]).size).toBe(1);
  });

  it('asks nothing of a woman whose face is hidden (no drawing of her plainly shows a woman), but still of a masked man', () => {
    const robber = person({ key: 'the-robbers-1', description: 'one single robber, a woman, in her thirties; round masked heads', features: 'a lean build' });
    expect(sexClaims([robber], [row({ key: 'the-robbers-1' })]).size).toBe(0);
    // Hidden by the library's words alone.
    expect(sexClaims([person()], [row({ costume: 'a black balaclava over the whole head' })]).size).toBe(0);
    const masked = person({ key: 'a-masked-man', description: 'A man, the unidentified gang member', costume: 'Charcoal black balaclava', features: 'Man, lean and hunched' });
    expect([...sexClaims([masked], [row({ key: 'a-masked-man' })])]).toEqual([['a-masked-man', 'man']]);
  });
});

describe('the claim and what is kept of it', () => {
  it('for a woman: the drawing does not plainly show one; for a man: it plainly shows a woman', () => {
    expect(sexClaimOf('woman')).toBe(SEX_CLAIMS.woman);
    expect(sexClaimOf('woman')).toMatch(/is a woman, but the drawing does not plainly show one \(it reads as a man, or as nobody in particular\)/);
    expect(sexClaimOf('man')).toMatch(/is a man, but the drawing plainly shows a woman/);
  });

  it('is kept on the QA record beside what was there, and read back', () => {
    const qa = withSexChecked({ recheck: { version: 'x' }, model: 'm' }, 'woman', 'seen', '2026-12-17T21:00:00.000Z');
    expect(qa).toEqual({ recheck: { version: 'x' }, model: 'm', sexChecked: { sex: 'woman', by: 'seen', at: '2026-12-17T21:00:00.000Z' } });
    expect(sexCheckedOf(qa)).toBe('woman');
    expect(sexCheckedOf(null)).toBeNull();
    expect(sexCheckedOf({ sexChecked: { sex: 'other' } })).toBeNull();
    expect(withSexChecked(null, 'man', 'redrawn', 't')).toEqual({ sexChecked: { sex: 'man', by: 'redrawn', at: 't' } });
  });
});

describe('planSpec: what a reused person of the wrong sex is drawn again from', () => {
  const fromRow = { key: 'g4s-staff-member', name: 'Old name', description: 'A generic, unidentifiable cash-depot worker', role: 'a worker', basis: 'GENERIC' as const, costume: 'plain clothes', features: 'an ordinary face' };

  it('the plan’s words, which say who they are; the library’s key and basis', () => {
    expect(planSpec(person(), fromRow)).toEqual({
      key: 'g4s-staff-member',
      name: 'Depot staff member',
      description: person().description,
      role: 'a depot worker',
      basis: 'GENERIC',
      // "no logo" goes: a word that would put text into the picture (plainCharacter, as for a person drawn new).
      costume: 'Plain dark grey work fleece over a warm cream shirt, navy trousers, black shoes',
      features: person().features,
    });
  });

  it('the library’s words where the plan’s are empty (a group’s second member carries no features of its own)', () => {
    const spec = planSpec(person({ features: '', costume: '  ' }), fromRow);
    expect(spec).toMatchObject({ description: person().description, costume: 'plain clothes', features: 'an ordinary face' });
  });

  it('without what would put text into the picture, as for a person drawn new', () => {
    const spec = planSpec(person({ description: 'A woman, a depot worker holding a sign saying CLOSED' }), fromRow);
    expect(spec.description).not.toMatch(/CLOSED|saying/);
    expect(spec.description).toBe('A woman');
  });

  it('KI-978: with staging rules only the writing goes, never the cap it is on nor what the person does', () => {
    const wordy = person({
      description: 'A woman, a depot worker writing on a clipboard',
      costume: 'navy peaked cap with a plain round badge, navy jumper with a name tag, black shoes',
    });
    expect(planSpec(wordy, fromRow, true)).toMatchObject({
      description: 'A woman, a depot worker writing on a clipboard',
      costume: 'navy peaked cap with a plain round badge, navy jumper, black shoes',
    });
    // Everywhere else the clause goes with the word, as it did.
    expect(planSpec(wordy, fromRow)).toMatchObject({ description: 'A woman', costume: 'black shoes' });
  });

  it('a real person drawn as a generic figure takes the plan’s figure', () => {
    const real = { ...fromRow, basis: 'REAL_LABELLED' as const, genericFigure: 'a generic court clerk' };
    expect(planSpec(person({ basis: 'REAL_LABELLED', genericFigure: 'A woman, a generic court clerk in a grey suit' }), real).genericFigure).toBe('A woman, a generic court clerk in a grey suit');
    expect(planSpec(person({ genericFigure: 'ignored' }), fromRow)).not.toHaveProperty('genericFigure');
  });
});
