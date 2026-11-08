import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// Registry-inspected Node 22 / Alpine 3.24 patch: musl 1.2.6-r3 and zlib 1.3.2-r1.
// This pins reviewed inputs; only an executed image scan can certify current vulnerabilities.
const reviewed = 'node:22-alpine3.24@sha256:0e1754758c2df4cfa3e68d59e2e1b7374bb7fd9ea6328eaaacf15cc934af8202';
for (const role of ['api', 'web']) {
  test(`${role} uses the reviewed immutable base in builder and runtime without weakening hardening`, () => {
    const source = readFileSync(new URL(`../docker/Dockerfile.${role}`, import.meta.url), 'utf8');
    const bases = [...source.matchAll(/^FROM (node:\S+) AS (?:base|runner)$/gm)].map(x => x[1]);
    assert.deepEqual(bases, [reviewed, reviewed]);
    assert.match(source, /^USER node$/m);
    assert.match(source, /--frozen-lockfile/);
    assert.match(source, /rm -rf \/usr\/local\/lib\/node_modules\/npm/);
    assert.doesNotMatch(source, /:latest\b|--ignore-unfixed|allowlist|apk upgrade/);
  });
}
