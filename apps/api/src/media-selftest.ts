import { runEpisodeMediaSelfTest, type EpisodeMediaSelfTest } from '@docengine/render';

/**
 * The release step's check of the episode media chain on this image's
 * ffmpeg (runEpisodeMediaSelfTest), logged line by line: the version, the
 * verdict, then pass or FAIL and what each check saw. Log only: it always
 * resolves (true when every check passed), so it never fails a deploy.
 */
export async function logEpisodeMediaSelfTest(log: (line: string) => void = console.log, selfTest: () => Promise<EpisodeMediaSelfTest> = runEpisodeMediaSelfTest): Promise<boolean> {
  try {
    const r = await selfTest();
    const on = `ffmpeg ${r.ffmpegVersion ?? '(no answer)'}`;
    log(r.ok ? `Episode media self-test passed on ${on} in ${(r.ms / 1000).toFixed(1)} s` : `Episode media self-test FAILED on ${on} in ${(r.ms / 1000).toFixed(1)} s (logged only: the deploy goes on)`);
    for (const c of r.checks) log(`  ${c.ok ? 'pass' : 'FAIL'}  ${c.name}: ${c.detail}`);
    return r.ok;
  } catch (err) {
    log(`Episode media self-test could not run: ${err instanceof Error ? err.message : String(err)} (logged only: the deploy goes on)`);
    return false;
  }
}
