import test from 'node:test';
import assert from 'node:assert/strict';
import { facebookState, facebookRows } from './facebook-stats.js';

test('Successful send alone never counts as Facebook approval or verified pending moderation',()=>{
  assert.equal(facebookState({status:'submitted'}),'unverified');
  assert.equal(facebookState({status:'submitted',facebookApproval:'pending'}),'unverified');
  assert.equal(facebookState({status:'submitted',facebookApproval:'pending',approvalCheckStatus:'unknown'}),'unverified');
  assert.equal(facebookState({status:'submitted',facebookApproval:'pending',approvalCheckStatus:'pending'}),'awaiting');
  assert.equal(facebookState({status:'submitted',facebookApproval:'approved',approvalCheckStatus:'unknown'}),'approved');
});
test('Send problems are independent of moderation and every post-group pair is counted once',()=>{
  for(const status of ['pending','submitting','failed','uncertain'])assert.equal(facebookState({status,facebookApproval:'approved'}),status);
  const posts=[{id:'a',targets:[{status:'submitted',facebookApproval:'approved'},{status:'submitted'},{status:'failed'}]},{id:'b',targets:[]}];
  const rows=facebookRows(posts);
  assert.equal(rows.length,3);
  assert.deepEqual(rows.map(row=>row.state),['approved','unverified','failed']);
  assert.equal(rows[0].post.id,'a');
});

test('Rejected posts have their own statistic instead of unverified or send error',()=>{
  const rows=facebookRows([{targets:[{status:'submitted',facebookApproval:'rejected',approvalCheckStatus:'rejected'},{status:'submitted'},{status:'uncertain',facebookApproval:'rejected'}]}]);
  assert.deepEqual(rows.map(row=>row.state),['rejected','unverified','rejected']);
});

test('Each of the four Facebook categories has a separate statistic',()=>{
  const rows=facebookRows([{targets:['pending','approved','rejected','removed'].map(status=>({status:'submitted',facebookApproval:status,approvalCheckStatus:status}))}]);
  assert.deepEqual(rows.map(row=>row.state),['awaiting','approved','rejected','removed']);
});
