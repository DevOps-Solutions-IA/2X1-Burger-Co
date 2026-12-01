// Append-only, byte-exact owner review for the recipes dirty-on-input fix.
import { createHash } from 'node:crypto';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const ensure = yes => { if (!yes) throw new Error('OWNER_PHASE14_RECIPES_DIRTY_INPUT_INVALID'); };
const keys = obj => Object.keys(obj).sort().join(',');
const SOURCE = '0b8ea66976c5894cd6e56f778d8b48136b5c1d46';
const PARENT = 'fb407cb5e3e7909e0eb8a6ebcfbcb708418672f6fe5d772043f7011ef5bbb03e';
const EXACT = [
  {
    path: 'apps/web/src/app/(app)/recipes/page.tsx', mode: 'MODIFIED',
    previousSha256: '46d23717cdae68726a11b4d89cfe645c0a0d55a2ad5bf48adfdb6e593266c4ed',
    approvedSha256: '4b540f1d609c0fe85f36e883636c60e42179f96ae96f687d5de159ddf9ab171f',
    classification: 'DIRTY_ON_INPUT_PRESERVES_UNSAVED_RECIPE_EDITS',
    evidence: ['INSTRUMENTED_CHROMIUM_INPUT_EVENT_ONLY_NO_CHANGE_EVENT',
      'DIRTY_FLAG_NEVER_SET_BEFORE_BACKGROUND_QUERY_UPDATE',
      'RESET_EFFECT_DISCARDED_UNSAVED_QUANTITY',
      'FULL_COMMERCIAL_45_FILES_121_TESTS_PASS_AFTER_FIX'],
  },
];

export function verifyPhase14RecipesDirtyInputApproval(approval, readCurrent, readHistorical) {
  ensure(approval && typeof approval === 'object' && !Array.isArray(approval));
  ensure(keys(approval) === 'approvalId,changes,parentApprovalSha256,schemaVersion,sourceCommit');
  ensure(approval.schemaVersion === 1);
  ensure(approval.approvalId === 'preprod-phase14-recipes-dirty-input-20261201-v1');
  ensure(approval.parentApprovalSha256 === PARENT && approval.sourceCommit === SOURCE);
  ensure(Array.isArray(approval.changes) && approval.changes.length === EXACT.length);
  for (let i = 0; i < EXACT.length; i++) {
    const actual = approval.changes[i];
    const expected = EXACT[i];
    ensure(actual && typeof actual === 'object' && !Array.isArray(actual));
    ensure(keys(actual) === 'approvedSha256,classification,evidence,mode,path,previousSha256,reason');
    for (const field of ['path', 'mode', 'previousSha256', 'approvedSha256', 'classification']) {
      ensure(actual[field] === expected[field]);
    }
    ensure(JSON.stringify(actual.evidence) === JSON.stringify(expected.evidence));
    ensure(typeof actual.reason === 'string' && actual.reason.length >= 120 && actual.reason.length <= 650);
    ensure(!actual.reason.includes('/home/') && !actual.reason.includes('/Users/'));
    let current, historical;
    try { current = readCurrent(expected.path); }
    catch { throw new Error('OWNER_PHASE14_RECIPES_DIRTY_INPUT_SOURCE_UNAVAILABLE'); }
    try { historical = readHistorical(SOURCE, expected.path); }
    catch { throw new Error('OWNER_PHASE14_RECIPES_DIRTY_INPUT_HISTORY_UNAVAILABLE'); }
    ensure(hash(current) === expected.approvedSha256);
    if (expected.mode === 'MODIFIED') {
      ensure(historical !== null && hash(historical) === expected.previousSha256);
      ensure(hash(current) !== hash(historical));
    } else {
      ensure(historical === null && expected.previousSha256 === null);
    }
  }
  return { status: 'PASS', sourceCommit: SOURCE, parentApprovalSha256: PARENT, reviewedPaths: EXACT.length };
}
