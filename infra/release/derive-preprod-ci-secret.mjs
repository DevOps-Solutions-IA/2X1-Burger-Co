#!/usr/bin/env node
// The GitHub Actions repository secret never enters a Docker layer, artifact or log.
// A unique 256-bit seed is derived for each run+commit and shared only inside CI jobs.
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

export function derivePreprodCiBuildSecret(seed, runId, commit) {
  assert.match(seed ?? '', /^[a-f0-9]{64}$/, 'missing private 256-bit CI seed');
  assert.match(runId ?? '', /^[0-9]{1,20}$/, 'invalid GitHub workflow run id');
  assert.match(commit ?? '', /^[a-f0-9]{40}$/, 'invalid source commit');
  return createHmac('sha256', Buffer.from(seed, 'hex'))
    .update(`2x1-ci-release-v1:${runId}:${commit}`)
    .digest('hex');
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.stdout.write(derivePreprodCiBuildSecret(
    process.env.CI_REPRODUCIBILITY_SEED,
    process.env.GITHUB_RUN_ID,
    process.env.GITHUB_SHA,
  ));
}
