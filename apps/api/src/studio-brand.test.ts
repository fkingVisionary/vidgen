import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('customer image', () => {
  it('keeps owner media out of the shared build and customer runtime stages', () => {
    const docker = readFileSync(new URL('../../../Dockerfile', import.meta.url), 'utf8');
    expect(docker).toContain('ARG STUDIO_KIND=owner');
    expect(docker).toContain('COPY --exclude=brand --exclude=modules/animation/assets . .');
    expect(docker).toContain('FROM build-${STUDIO_KIND} AS build');
    expect(docker).toContain('FROM runtime-${STUDIO_KIND} AS runtime');
    const stages = docker.split(/(?=^FROM )/m);
    const customer = stages.find((stage) => stage.startsWith('FROM runtime-common AS runtime-customer'));
    expect(customer).toContain('ENV STUDIO_KIND=customer');
    expect(customer).toContain('test ! -e /app/brand && test ! -e /app/modules/animation/assets');
    for (const stage of stages) {
      if (/^FROM .* AS (?:build|runtime)-owner$/m.test(stage)) continue;
      expect(stage).not.toMatch(/^COPY (?!.*--exclude=brand).*(?:brand\/|modules\/animation\/assets|\. \.$)/m);
    }
  });

  it.each([['owner', 'customer'], ['customer', 'owner'], ['owner', 'unknown']])('rejects image %s with runtime %s before migration', (built, runtime) => {
    // Isolated fixture with no application, migration executable or database configuration.
    const dir = mkdtempSync(join(tmpdir(), 'studio-release-'));
    try {
      mkdirSync(join(dir, 'scripts'));
      copyFileSync(new URL('../../../scripts/release.sh', import.meta.url), join(dir, 'scripts/release.sh'));
      writeFileSync(join(dir, '.studio-kind'), built);
      const result = spawnSync('sh', ['scripts/release.sh'], { cwd: dir, encoding: 'utf8', env: { STUDIO_KIND: runtime } });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('STUDIO_KIND');
      expect(result.stdout).not.toContain('applying database migrations');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
