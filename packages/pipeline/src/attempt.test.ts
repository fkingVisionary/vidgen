import { describe, expect, it } from 'vitest';
import { asAttempt, partSaved } from './attempt.ts';

/** KI-970: a part of a job's work that was stored is noted for the attempt that stored it, and for no other. */
describe('partSaved', () => {
  const tick = () => new Promise((resolve) => setTimeout(resolve, 1));

  it('is noted on the attempt it was said in, however deep, and not on another running at the same time', async () => {
    const [saving, idle] = [{ partSaved: false }, { partSaved: false }];
    const store = async () => {
      await tick();
      partSaved();
    };
    await Promise.all([
      asAttempt(saving, async () => {
        await tick();
        await store();
      }),
      asAttempt(idle, async () => {
        await tick();
        await tick();
        await tick();
      }),
    ]);
    expect([saving, idle]).toEqual([{ partSaved: true }, { partSaved: false }]);
  });

  it('does nothing outside a job, and hands on what the job gives or throws', async () => {
    expect(() => partSaved()).not.toThrow();
    expect(await asAttempt({ partSaved: false }, async () => 'done')).toBe('done');
    await expect(asAttempt({ partSaved: false }, async () => { throw new Error('no'); })).rejects.toThrow('no');
  });
});
