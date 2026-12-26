import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { rehearsalDatabaseName, refusal, type Asked } from './begin.ts';

const asked = (a: Partial<Asked> = {}): Asked => ({ want: 'all', dir: '/kept', kept: false, reset: false, ...a });

describe('what may begin a rehearsal (KI-985)', () => {
  it.each<[string, Partial<Asked>, boolean, RegExp | null]>([
    ['a first run on an empty database', {}, false, null],
    ['going on where it was ended', { kept: true }, true, null],
    ['beginning again by hand', { reset: true }, true, null],
    ['a new directory while an episode is kept elsewhere', {}, true, /holds an episode.*REHEARSAL_RESET=1/],
    ['a part, from a new directory', { want: 'scripts' }, true, /holds an episode/],
    ['a word that is no part', { want: 'script' }, false, /"script" is no part.*usage: all \| report \| start/],
    ['a word that is no part, with the reset', { want: 'raport', reset: true }, true, /no part/],
    ['a report of a kept run', { want: 'report', kept: true }, true, null],
    ['a report of a new directory', { want: 'report' }, true, /No rehearsal is kept in \/kept/],
    ['a report that would empty the database', { want: 'report', kept: true, reset: true }, true, /begins nothing/],
  ])('%s', async (_, a, holds, no) => {
    const why = await refusal(asked(a), async () => holds);
    if (no) expect(why).toMatch(no);
    else expect(why).toBeNull();
  });

  it('opens only a database with "rehearsal" in its name, and never repeats the address', () => {
    expect(rehearsalDatabaseName('postgresql://a:hidden@127.0.0.1:1/my_rehearsal_6')).toBe('my_rehearsal_6');
    for (const url of ['postgresql://a:hidden@127.0.0.1:1/prod', 'hidden']) {
      expect(() => rehearsalDatabaseName(url)).toThrow(/^(?!.*hidden)/);
    }
  });

  // run.sh itself: it used to empty the database for these two before it had looked at the word.
  it.each([
    ['report', 'No rehearsal is kept in'],
    ['scirpts', '"scirpts" is no part of the rehearsal'],
  ])('run.sh %s in a new directory touches nothing', { timeout: 120_000 }, async (want, why) => {
    const home = await mkdtemp(join(tmpdir(), 'begin-'));
    const dir = join(home, 'typo');
    // Nothing listens there: a run that went on would say that the database cannot be reached.
    const env = { ...process.env, DATABASE_URL: 'postgresql://a:b@127.0.0.1:1/no_rehearsal_here', REHEARSAL_DIR: dir };
    const r = await new Promise<{ code: unknown; out: string }>((done) => {
      execFile('bash', [resolve(import.meta.dirname, 'run.sh'), want], { env }, (err, out, errors) =>
        done({ code: err?.code ?? 0, out: out + errors }),
      );
    });
    expect(r).toMatchObject({ code: 1, out: expect.stringContaining(why) });
    expect(existsSync(dir)).toBe(false);
    await rm(home, { recursive: true, force: true });
  });
});
