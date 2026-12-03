import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// Registry-inspected Node 22 / Alpine 3.24 patch: musl 1.2.6-r3 and zlib 1.3.2-r1.
// This pins reviewed inputs; only an executed image scan can certify current vulnerabilities.
const reviewed = 'node:22-alpine3.24@sha256:0e1754758c2df4cfa3e68d59e2e1b7374bb7fd9ea6328eaaacf15cc934af8202';
const osPatch = "# F40.8: signed, exact OS packages; fail closed if the pinned bytes are unavailable.\nRUN set -eu; \\\n    test \"$(apk --print-arch)\" = x86_64; \\\n    d=\"$(mktemp -d)\"; cd \"$d\"; \\\n    for f in busybox-1.37.0-r32.apk busybox-binsh-1.37.0-r32.apk libcrypto3-3.5.10-r0.apk libssl3-3.5.10-r0.apk ssl_client-1.37.0-r32.apk; do \\\n      wget -q -O \"$f\" \"https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/$f\"; \\\n    done; \\\n    printf '%s\\n' \\\n      '5aa726009dd00e4b0f07cc78b8ed7310c02dd628e2cc093cd8d2af577538b88b  busybox-1.37.0-r32.apk' \\\n      'd07c503fd58968b3246c37a03084f053e58aaa81e7317a89983e603e93c30b8b  busybox-binsh-1.37.0-r32.apk' \\\n      '4d83ddbbfb98473a7a203abcef0388a1ded210d9e08d9605cc3efb1f5904c817  libcrypto3-3.5.10-r0.apk' \\\n      'f854b75592662f5cf4057386deda2af70b88cf24c688ab516c45bb08039534a4  libssl3-3.5.10-r0.apk' \\\n      '4e3079af6bfb7ff406283fca446100744543defdbae4baa61b1787028e4d7739  ssl_client-1.37.0-r32.apk' | sha256sum -c -; \\\n    apk verify ./*.apk; \\\n    apk add --logfile=no --no-network ./*.apk; \\\n    cd /; rm -rf \"$d\"\n";
for (const role of ['api', 'web']) {
  test(`${role} uses the reviewed immutable base in builder and runtime without weakening hardening`, () => {
    const source = readFileSync(new URL(`../docker/Dockerfile.${role}`, import.meta.url), 'utf8');
    const bases = [...source.matchAll(/^FROM (node:\S+) AS (?:base|runner)$/gm)].map(x => x[1]);
    assert.deepEqual(bases, [reviewed, reviewed]);
    assert.equal(source.split(osPatch).length - 1, 2);
    assert.equal((source.match(/apk add --logfile=no --no-network/g) ?? []).length, 2);
    assert.doesNotMatch(source, /--allow-untrusted|--no-check-certificate/);
    assert.match(source, /^USER node$/m);
    assert.match(source, /--frozen-lockfile/);
    assert.match(source, /rm -rf \/usr\/local\/lib\/node_modules\/npm/);
    assert.doesNotMatch(source, /:latest\b|--ignore-unfixed|allowlist|apk upgrade/);
  });
}
