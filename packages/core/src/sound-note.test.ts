import { describe, expect, it } from 'vitest';
import { soundNoteOf } from './sound-note.ts';

/** A render report's `sfx` section as the render writes it (sfx/checks.ts SfxReport): only what the note reads. */
const report = (sfx: { placed?: unknown[]; missing?: { key: string; why: string }[]; mixedWithout?: string | null } | null) => ({ durationMs: 1000, ...(sfx ? { sfx: { placed: [], missing: [], mixedWithout: null, ...sfx } } : {}) });
const CREDIT = 'the provider refused: [elevenlabs] /v1/sound-generation HTTP 401: quota_exceeded: You have 0 credits remaining';

describe('what the owner is told of a video made without its sound effects (KI-935)', () => {
  it('says nothing where every planned sound is in the video, the channel asks for none, or there is no report', () => {
    expect(soundNoteOf(report({ placed: [{}, {}] }))).toBeNull();
    expect(soundNoteOf(report(null))).toBeNull();
    for (const none of [null, undefined, 'x', 3, [], { sfx: null }, { sfx: 'none' }, { sfx: { missing: 'many' } }]) expect(soundNoteOf(none)).toBeNull();
  });

  it('a voice account with no credit left: the video has none, said as that, with what puts it right', () => {
    const none = soundNoteOf(report({ missing: [{ key: 'a', why: `the provider failed: ${CREDIT}` }, { key: 'b', why: CREDIT }, { key: 'c', why: CREDIT }] }));
    expect(none).toBe('This video has no sound effects: the voice account had no credit left for them. Making the video again adds them, once the account has credit.');
    // Some are in (reused from an earlier render) and some could not be bought.
    const some = soundNoteOf(report({ placed: [{}, {}, {}], missing: [{ key: 'a', why: CREDIT }, { key: 'b', why: CREDIT }] }));
    expect(some).toBe('2 of this video’s sound effects are missing: the voice account had no credit left for them. Making the video again adds them, once the account has credit.');
    expect(soundNoteOf(report({ placed: [{}], missing: [{ key: 'a', why: CREDIT }] }))).toMatch(/^1 of this video’s sound effects is missing: /);
  });

  it("each of the render's own reasons is said in the owner's words, never as the provider's or the code's", () => {
    const said = (why: string) => soundNoteOf(report({ missing: [{ key: 'a', why }] }))!;
    expect(said("the voice account's plan does not allow its sounds in a public video (ElevenLabs' free plan (status free): its audio may be used non-commercially only); nothing was spent")).toBe(
      'This video has no sound effects: the voice account is on a plan whose sounds may not be used in a public video. Making the video again adds them, once the account is on a paid plan.',
    );
    expect(said("generating it (≈ $0.040) would pass the render's ceiling")).toBe('This video has no sound effects: the video’s budget had no room left for them. Making the video again adds them, once there is room in the budget.');
    expect(said('the sound effect has no price')).toContain('they could not be priced, so none were bought');
    expect(said('the voice provider makes no sound effects')).toContain('the voice service in use makes none');
    expect(said('the provider failed: [elevenlabs] /v1/sound-generation HTTP 500: upstream')).toBe('This video has no sound effects: the sound service could not make them. Making the video again adds them, if the service can make them then.');
    for (const why of [CREDIT, 'the provider failed: socket hang up', '']) expect(said(why)).not.toMatch(/HTTP|elevenlabs|quota_exceeded|provider|\[|\$/);
  });

  it('several reasons: the one most of them share is the one said', () => {
    const note = soundNoteOf(report({ missing: [{ key: 'a', why: 'the provider failed: socket hang up' }, { key: 'b', why: CREDIT }, { key: 'c', why: CREDIT }] }));
    expect(note).toContain('the voice account had no credit left for them');
    const other = soundNoteOf(report({ missing: [{ key: 'a', why: 'the provider failed: x' }, { key: 'b', why: 'the provider failed: y' }, { key: 'c', why: CREDIT }] }));
    expect(other).toContain('the sound service could not make them');
  });

  it('sounds that were had but could not be mixed in: the video has none, and that is what is said', () => {
    expect(soundNoteOf(report({ placed: [], missing: [{ key: 'a', why: CREDIT }], mixedWithout: 'the mix with them failed: ffmpeg exited 1' }))).toBe('This video has no sound effects: they could not be mixed in. Making the video again tries them again.');
  });
});
