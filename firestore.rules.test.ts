import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const rulesContent = fs.readFileSync(new URL('./firestore.rules', import.meta.url), 'utf8');

test('firestore.rules includes Global Safety Net catch-all deny rule', () => {
  assert.match(rulesContent, /match \/\{document=\*\*\}\s*\{\s*allow read, write: if false;\s*\}/);
});

test('firestore.rules enforces verified email and bootstrapped admin email', () => {
  assert.match(rulesContent, /request\.auth\.token\.email_verified == true/);
  assert.match(rulesContent, /request\.auth\.token\.email == 'adarshrawat9679@gmail\.com'/);
});

test('firestore.rules enforces 4-hour hard session cap (15..240 mins) and terminal ended lock', () => {
  assert.match(rulesContent, /data\.maxDurationMinutes >= 15 && data\.maxDurationMinutes <= 240/);
  assert.match(rulesContent, /existing\(\)\.status != 'ended'/);
});

test('firestore.rules makes auditLogs immutable and isolates user PII', () => {
  assert.match(rulesContent, /match \/auditLogs\/\{logId\}[\s\S]*allow update: if false;\s*allow delete: if false;/);
  assert.match(rulesContent, /match \/private\/\{docId\}/);
});

test('firestore.rules has no blanket allow list: if isSignedIn() rules', () => {
  assert.doesNotMatch(rulesContent, /allow list:\s*if\s*isSignedIn\(\);/);
  assert.doesNotMatch(rulesContent, /allow read:\s*if\s*isSignedIn\(\);/);
});
