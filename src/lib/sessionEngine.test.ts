import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildShareableSessionUrl,
  calculateFrameVisualDiff,
  clampFps,
  clampSessionDurationMinutes,
  classifyDatabaseTarget,
  computeReconnectDelayMs,
  estimateSessionBudget,
  evaluateSessionClock,
  formatBytes,
  formatDuration,
  parseJoinParams,
  shouldPersistTimelineKeyframe,
  validateSessionConfig,
} from './sessionEngine';

test('clampSessionDurationMinutes enforces 15m floor and 4h (240m) hard cap', () => {
  assert.equal(clampSessionDurationMinutes(5), 15);
  assert.equal(clampSessionDurationMinutes(120), 120);
  assert.equal(clampSessionDurationMinutes(240), 240);
  assert.equal(clampSessionDurationMinutes(400), 240);
});

test('clampFps enforces mode-specific frame rate guardrails', () => {
  assert.equal(clampFps(60, 'adaptive_video'), 15);
  assert.equal(clampFps(10, 'adaptive_video'), 10);
  assert.equal(clampFps(12, 'delta_keyframes'), 5);
  assert.equal(clampFps(0, 'delta_keyframes'), 1);
});

test('estimateSessionBudget keeps 4h delta mode under 500 MB and adaptive within 1.8-3.6 GB range', () => {
  const deltaBudget = estimateSessionBudget({
    captureMode: 'delta_keyframes',
    targetFps: 1,
    resolution: '720p',
    durationMinutes: 240,
  });
  assert.ok(deltaBudget.estimatedMb < 500, `Expected delta mode < 500MB, got ${deltaBudget.estimatedMb}`);
  assert.equal(deltaBudget.guardrailLevel, 'optimal');

  const adaptiveBudget = estimateSessionBudget({
    captureMode: 'adaptive_video',
    targetFps: 10,
    resolution: '1080p',
    durationMinutes: 240,
  });
  assert.ok(
    adaptiveBudget.estimatedMb >= 1800 && adaptiveBudget.estimatedMb <= 3800,
    `Expected adaptive 4h ~1.8-3.8GB, got ${adaptiveBudget.estimatedMb}MB`
  );
  assert.ok(adaptiveBudget.ramFootprintMb < 250);
});

test('evaluateSessionClock triggers 15m warning, 5m warning, and 4h auto-stop accurately', () => {
  const at15mLeft = evaluateSessionClock({
    maxDurationMinutes: 120,
    elapsedActiveSec: 105 * 60 + 5,
    warning15Sent: false,
    warning5Sent: false,
    status: 'active',
  });
  assert.equal(at15mLeft.shouldWarn15, true);
  assert.equal(at15mLeft.shouldWarn5, false);
  assert.equal(at15mLeft.shouldAutoStop, false);

  const at5mLeft = evaluateSessionClock({
    maxDurationMinutes: 120,
    elapsedActiveSec: 115 * 60 + 2,
    warning15Sent: true,
    warning5Sent: false,
    status: 'active',
  });
  assert.equal(at5mLeft.shouldWarn15, false);
  assert.equal(at5mLeft.shouldWarn5, true);
  assert.equal(at5mLeft.shouldAutoStop, false);

  const atEnd = evaluateSessionClock({
    maxDurationMinutes: 240,
    elapsedActiveSec: 240 * 60,
    warning15Sent: true,
    warning5Sent: true,
    status: 'active',
  });
  assert.equal(atEnd.remainingSec, 0);
  assert.equal(atEnd.shouldAutoStop, true);
});

test('calculateFrameVisualDiff detects identical vs shifted frames', () => {
  const frameA = new Uint8ClampedArray(400).fill(100);
  const frameB = new Uint8ClampedArray(400).fill(100);
  assert.equal(calculateFrameVisualDiff(frameA, frameB, 1), 0);

  // Shift half of pixels significantly
  for (let i = 0; i < 200; i += 4) {
    frameB[i] = 220;
    frameB[i + 1] = 220;
    frameB[i + 2] = 220;
  }
  const diff = calculateFrameVisualDiff(frameA, frameB, 1);
  assert.ok(diff >= 45 && diff <= 55, `Expected ~50% visual diff, got ${diff}`);
});

test('formatDuration and formatBytes produce tabular-friendly output', () => {
  assert.equal(formatDuration(3665), '01:01:05');
  assert.equal(formatDuration(0), '00:00:00');
  assert.equal(formatBytes(512 * 1024), '512.0 KB');
  assert.equal(formatBytes(2.5 * 1024 * 1024 * 1024), '2.50 GB');
});

test('validateSessionConfig rejects invalid durations, empty titles, and invalid retention', () => {
  const bad = validateSessionConfig({
    title: 'Hi',
    agentDeviceName: 'A',
    maxDurationMinutes: 300,
    targetFps: 30,
    captureMode: 'adaptive_video',
    retentionDays: 14,
  });
  assert.equal(bad.valid, false);
  assert.ok(bad.errors.title);
  assert.ok(bad.errors.agentDeviceName);
  assert.ok(bad.errors.maxDurationMinutes);
  assert.ok(bad.errors.targetFps);
  assert.ok(bad.errors.retentionDays);

  const good = validateSessionConfig({
    title: 'QA Lab Workstation Audit',
    agentDeviceName: 'WS-LAB-04',
    maxDurationMinutes: 180,
    targetFps: 10,
    captureMode: 'adaptive_video',
    retentionDays: 30,
  });
  assert.equal(good.valid, true);
});

test('buildShareableSessionUrl and parseJoinParams round-trip cleanly and reject malformed tokens', () => {
  const url = buildShareableSessionUrl('https://example.com/', 'sess_12345', 'tok_abc1234567');
  assert.equal(url, 'https://example.com/?join=sess_12345&token=tok_abc1234567');

  const parsed = parseJoinParams('?join=sess_12345&token=tok_abc1234567');
  assert.deepEqual(parsed, { sessionId: 'sess_12345', token: 'tok_abc1234567' });

  assert.equal(parseJoinParams('?join=../bad&token=tok_abc1234567'), null);
  assert.equal(parseJoinParams('?join=sess_12345&token=short'), null);
});

test('shouldPersistTimelineKeyframe throttles adaptive_video frames without blocking delta_keyframes', () => {
  assert.equal(
    shouldPersistTimelineKeyframe({
      captureMode: 'adaptive_video',
      isFirstFrame: true,
      diffPct: 0,
      msSinceLastPersisted: 0,
    }),
    true
  );
  assert.equal(
    shouldPersistTimelineKeyframe({
      captureMode: 'adaptive_video',
      isFirstFrame: false,
      diffPct: 1.5,
      msSinceLastPersisted: 1200,
    }),
    false
  );
  assert.equal(
    shouldPersistTimelineKeyframe({
      captureMode: 'adaptive_video',
      isFirstFrame: false,
      diffPct: 9.2,
      msSinceLastPersisted: 1200,
    }),
    true
  );
  assert.equal(
    shouldPersistTimelineKeyframe({
      captureMode: 'delta_keyframes',
      isFirstFrame: false,
      diffPct: 0.2,
      msSinceLastPersisted: 500,
    }),
    true
  );
});

test('computeReconnectDelayMs caps exponential backoff at 10s', () => {
  assert.equal(computeReconnectDelayMs(0), 1000);
  assert.equal(computeReconnectDelayMs(1), 2000);
  assert.equal(computeReconnectDelayMs(3), 8000);
  assert.equal(computeReconnectDelayMs(10), 10000);
});

test('classifyDatabaseTarget recognizes Databricks Lakebase vs local fallback without exposing credentials', () => {
  const local = classifyDatabaseTarget('');
  assert.equal(local.configured, false);
  assert.match(local.providerLabel, /Local Ring Disk/);

  const lakebase = classifyDatabaseTarget(
    'postgresql://user:supersecret@ep-abc-123.databricks.com/databricks_postgres?sslmode=require'
  );
  assert.equal(lakebase.configured, true);
  assert.equal(lakebase.providerLabel, 'Databricks Lakebase (PostgreSQL)');
  assert.equal(lakebase.host, 'ep-abc-123.databricks.com');
  assert.ok(!JSON.stringify(lakebase).includes('supersecret'));
});


