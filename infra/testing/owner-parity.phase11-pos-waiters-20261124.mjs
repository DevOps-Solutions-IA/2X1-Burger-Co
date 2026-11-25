// Append-only exact six-source review for owner-requested POS table waiter assignments.
import { createHash } from 'node:crypto';
const sha256 = value => createHash('sha256').update(value).digest('hex');
const fail = () => { throw new Error('OWNER_PHASE11_POS_WAITER_SOURCE_INVALID'); };
const SOURCE = "96469b44b01ffd6b45a915bdcfc9b3c789b112e4";
const PARENT = "9b20417370b9fe267719ab6fafe4662801f3c069d74591615909f208d4d07999";
const APPROVED = [["85bdc14196f73603cfe9c63415ec8d91137594970ae0220aa2fde9b8f8460a09", "0af1d1735d0fe457cc023dcc6b6eea8ae65bfb2c1beb61970d4014bfbcab02aa", "POS_TABLE_ORDER_WAITER_SNAPSHOT_AND_AUTHORIZATION"], ["bd47b9a5fccd6d413489dd7d4c6a8d920d569bee2523556828a48b1b0dcc0948", "d0c2de668f1738021099c0314d8ed16253bd3981e7336b5098500cffb3acc8ce", "POS_ELIGIBLE_WAITER_SELECTION_AND_AUTO_ASSIGN"], ["207172378237272c329df9c416e67abf45e03da1eb3fe548ad4805b884769774", "054fca4fa36b1e733d3f9452e5baecaa6bb97ceb08f891d9be5cacd8108ba663", "POS_WAITER_METADATA_TYPES"], ["feae9eb1f8bf327a477b1718268e2077d3aa03e92ecae53e1997566b6895cbb3", "a97fb3f095dbd485b187b912832e734c3f91aeb8b1b490e30e47e06c4aea7494", "POS_ACCESSIBLE_WAITER_SELECTION"], ["d72afe3ca317a57b0635541c31eabbaf2c7a04a0dcdb6d471dbb877c514ee83a", "92f47e16286105ce696df84616de9845151e13487e1274331a3aa2545682db14", "POS_CREATE_WAITER_DTO_CONTRACT"], ["068b92d26b05a829c0d60a4c19c5d6da246803a15ff7887c2389c7e97d51f8db", "7297c7e5c52c5706b16bd6a5dfaccab5c98004ec9fa9ec87565bc37654166224", "POS_UPDATE_WAITER_DTO_CONTRACT"]];
const PATHS = ["apps/api/src/modules/orders/orders.service.ts", "apps/web/src/app/(app)/pos/page.tsx", "apps/web/src/features/pos/pos.types.ts", "apps/web/src/features/pos/PosOrderMetadataPanel.tsx", "apps/api/src/modules/orders/dto/create-order-ticket.dto.ts", "apps/api/src/modules/orders/dto/update-order-ticket.dto.ts"];
export function verifyPhase11PosWaiterApproval(approval, readCurrent, readHistorical) {
  if (!approval || typeof approval !== 'object' || Array.isArray(approval) ||
    Object.keys(approval).sort().join(',') !== 'approvalId,changes,parentApprovalSha256,schemaVersion,sourceCommit' ||
    approval.schemaVersion !== 1 || approval.approvalId !== 'preprod-phase11-pos-multi-waiter-20261124-v1' ||
    approval.sourceCommit !== SOURCE || approval.parentApprovalSha256 !== PARENT ||
    !Array.isArray(approval.changes) || approval.changes.length !== PATHS.length) fail();
  for (let i = 0; i < PATHS.length; i++) {
    const item = approval.changes[i];
    if (!item || Object.keys(item).sort().join(',') !==
      'approvedSha256,classification,evidence,mode,path,previousSha256,reason' ||
      item.path !== PATHS[i] || item.mode !== 'MODIFIED' ||
      item.previousSha256 !== APPROVED[i][0] || item.approvedSha256 !== APPROVED[i][1] ||
      item.classification !== APPROVED[i][2] ||
      JSON.stringify(item.evidence) !==
        JSON.stringify(['USER_REQUEST_20261124_PRODUCT_TABLE_POS','JEST_50_OF_50_RECIPES_TABLES_PRODUCTS',
          'API_WEB_TYPESCRIPT_ESLINT_PASS','OWNER_PARITY_EXACT_SIX_PATH_REVIEW']) ||
      typeof item.reason !== 'string' || item.reason.length < 140 || item.reason.length > 700 ||
      item.reason.includes('/home/') || item.reason.includes('**')) fail();
    let current, before;
    try { current = readCurrent(item.path); before = readHistorical(SOURCE, item.path); }
    catch { fail(); }
    if (!before || sha256(before) !== APPROVED[i][0] ||
      sha256(current) !== APPROVED[i][1] || sha256(current) === sha256(before)) fail();
  }
  return { status: 'PASS', sourceCommit: SOURCE, reviewedPaths: PATHS.length };
}
