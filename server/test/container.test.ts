import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(__dirname, '../..');
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');

describe('container files', () => {
  const dockerfile = read('Dockerfile');
  const lines = dockerfile.split(/\r?\n/);

  it('builds in stages and runs the server directly as a non-root user', () => {
    expect(lines.filter((l) => /^FROM /.test(l))).toHaveLength(2);
    const runner = dockerfile.slice(dockerfile.lastIndexOf('FROM '));
    expect(runner).toMatch(/^ENV NODE_ENV=production\r?$/m);
    expect(runner).toMatch(/^USER node\r?$/m);
    expect(runner).toMatch(/^CMD \["node", "[^"]+"\]\r?$/m);
    expect(runner.indexOf('USER node')).toBeLessThan(runner.indexOf('CMD'));
  });

  it('checks /livez with node, not curl or wget', () => {
    const check = lines.find((l) => l.startsWith('HEALTHCHECK'));
    expect(check).toBeDefined();
    expect(dockerfile).toContain('/livez');
    expect(dockerfile).not.toMatch(/curl|wget/);
  });

  it('keeps secrets out of build arguments and environment', () => {
    expect(dockerfile).not.toMatch(/^ARG /m);
    expect(dockerfile).not.toMatch(/^ENV .*(SECRET|TOKEN|PASSWORD|KEY)/im);
  });

  it('leaves dependencies, history, build output and env files out of the build context', () => {
    const ignored = read('.dockerignore').split(/\r?\n/).map((l) => l.trim());
    for (const entry of ['node_modules', '.git', 'client/dist', 'server/dist', 'coverage', '.env', '.env.*', '*.log']) {
      expect(ignored, entry).toContain(entry);
    }
  });

  it('uses the same probe in compose', () => {
    const compose = read('docker-compose.yml');
    expect(compose).toContain('/livez');
    expect(compose).not.toMatch(/wget|curl/);
  });
});
