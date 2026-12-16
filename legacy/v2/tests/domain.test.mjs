import test from 'node:test';
import assert from 'node:assert/strict';
import { groupUrl, groupUrls, revision, requireApproved, normalizeInput, duplicateTarget, intervalMinutes } from '../domain.mjs';

test('Only Facebook group destinations are accepted and query parameters are removed', () => {
  assert.equal(groupUrl('https://m.facebook.com/groups/tuyen-dung/?ref=share'), 'https://www.facebook.com/groups/tuyen-dung/');
  for (const input of ['https://facebook.com.evil.test/groups/123', 'http://facebook.com/groups/123', 'https://facebook.com/profile.php', 'https://facebook.com/groups/1/posts/2', 'https://example.com/groups/1']) assert.throws(() => groupUrl(input));
});
test('Multiple group links normalize and deduplicate, and invalid lists fail as a whole', () => {
  assert.deepEqual(groupUrls('https://facebook.com/groups/1?ref=share\nhttps://www.facebook.com/groups/1/; https://m.facebook.com/groups/2/'), ['https://www.facebook.com/groups/1/','https://www.facebook.com/groups/2/']);
  assert.throws(() => groupUrls('https://facebook.com/groups/1\nhttps://evil.example/groups/2'));
  assert.deepEqual(groupUrls(''), []);
  const d = { caption: 'Bài', groupUrls: ['https://www.facebook.com/groups/1/'], status: 'approved' }; d.approvedRevision = revision(d);
  assert.throws(() => requireApproved({ ...d, groupUrls: [...d.groupUrls, 'https://www.facebook.com/groups/2/'] }));
});
test('Duplicate prevention covers separate drafts and uncertain results, respects group and 24h window', () => {
  const now = Date.now(), url = 'https://www.facebook.com/groups/1/';
  const draft = { caption: 'Tuyển\nnhân viên', image: null };
  const prior = { caption: 'Tuyển nhân viên', image: null, targets: [{ url, status: 'submitted', attemptedAt: new Date(now - 1000).toISOString() }] };
  assert.equal(duplicateTarget([prior], draft, url, now), true);
  assert.equal(duplicateTarget([prior], draft, 'https://www.facebook.com/groups/2/', now), false);
  prior.targets[0].attemptedAt = new Date(now - 86400001).toISOString();
  assert.equal(duplicateTarget([prior], draft, url, now), false);
  prior.targets[0].status = 'uncertain';
  assert.equal(duplicateTarget([prior], draft, url, now), true);
  prior.targets[0].status = 'pending';
  assert.equal(duplicateTarget([prior], draft, url, now), false);
});
test('Posting interval cannot be disabled or made invalid', () => {
  assert.equal(intervalMinutes(), 15); assert.equal(intervalMinutes('5'), 5);
  for (const input of [0, -1, 'x', 4, 5.5, 1441]) assert.throws(() => intervalMinutes(input));
});
test('Changes to content, image or destination invalidate approval', () => {
  const d = { caption: 'Bài đã duyệt', image: 'one.png', groupUrl: 'https://www.facebook.com/groups/1/', status: 'approved' };
  d.approvedRevision = revision(d);
  assert.doesNotThrow(() => requireApproved(d));
  for (const key of ['caption','image','groupUrl']) assert.throws(() => requireApproved({ ...d, [key]: 'changed' }));
  assert.throws(() => requireApproved({ ...d, status: 'draft' }));
  assert.throws(() => requireApproved({ ...d, status: 'submitted' }));
});
test('Required recruiting inputs must be supplied', () => {
  assert.throws(() => normalizeInput({ position: ' ', details: 'Nội dung' }));
  assert.throws(() => normalizeInput({ position: 'Nhân viên' }));
  assert.equal(normalizeInput({ position: ' Nhân viên ', details: ' Yêu cầu ' }).position, 'Nhân viên');
});
