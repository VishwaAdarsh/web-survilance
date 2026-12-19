import type { CaptureMode, CaptureResolution, SessionStatus } from '../types/monitor';

export const MIN_SESSION_MINUTES = 15;
export const MAX_SESSION_MINUTES = 240; // Hard 4-hour cap per PRD
export const WARNING_15M_SEC = 15 * 60;
export const WARNING_5M_SEC = 5 * 60;
export const ALLOWED_RETENTION_DAYS = [7, 30, 90] as const;

export function clampSessionDurationMinutes(minutes: number): number {
  if (!Number.isFinite(minutes)) return 120;
  return Math.min(MAX_SESSION_MINUTES, Math.max(MIN_SESSION_MINUTES, Math.round(minutes)));
}

export function clampFps(fps: number, mode: CaptureMode): number {
  if (!Number.isFinite(fps)) return mode === 'adaptive_video' ? 10 : 1;
  const max = mode === 'adaptive_video' ? 15 : 5;
  return Math.min(max, Math.max(1, Math.round(fps)));
}

export interface StorageBudgetEstimate {
  avgBitrateKbps: number;
  estimatedMb: number;
  estimatedGb: number;
  cpuOverheadPct: number;
  ramFootprintMb: number;
  guardrailLevel: 'optimal' | 'moderate' | 'heavy';
}

export function estimateSessionBudget(params: {
  captureMode: CaptureMode;
  targetFps: number;
  resolution: CaptureResolution;
  durationMinutes: number;
}): StorageBudgetEstimate {
  const durationMinutes = clampSessionDurationMinutes(params.durationMinutes);
  const fps = clampFps(params.targetFps, params.captureMode);
  const resFactor = params.resolution === '1080p' ? 1.45 : 1.0;

  let avgBitrateKbps: number;
  let cpuOverheadPct: number;
  let ramFootprintMb: number;

  if (params.captureMode === 'adaptive_video') {
    // 4-hour session at 10-15 FPS averages ~1.0-2.0 Mbps (1.8-3.6 GB)
    avgBitrateKbps = Math.round((420 + fps * 95) * resFactor);
    cpuOverheadPct = Number((2.4 + fps * 0.24 * resFactor).toFixed(1));
    ramFootprintMb = Math.round(92 + fps * 4.5 * resFactor);
  } else {
    // Delta / Event-Driven Keyframes stays well under 500 MB for 4 hours (~140-280 kbps effective)
    avgBitrateKbps = Math.round((85 + fps * 38) * resFactor);
    cpuOverheadPct = Number((1.1 + fps * 0.22 * resFactor).toFixed(1));
    ramFootprintMb = Math.round(64 + fps * 3.0);
  }

  const totalSeconds = durationMinutes * 60;
  const estimatedMb = Math.round((avgBitrateKbps * totalSeconds) / 8 / 1024);
  const estimatedGb = Number((estimatedMb / 1024).toFixed(2));

  let guardrailLevel: 'optimal' | 'moderate' | 'heavy' = 'optimal';
  if (estimatedMb > 2800 || cpuOverheadPct > 7.5) {
    guardrailLevel = 'heavy';
  } else if (estimatedMb > 900 || cpuOverheadPct > 4.5) {
    guardrailLevel = 'moderate';
  }

  return {
    avgBitrateKbps,
    estimatedMb,
    estimatedGb,
    cpuOverheadPct,
    ramFootprintMb,
    guardrailLevel,
  };
}

export interface SessionClockEvaluation {
  maxDurationSec: number;
  elapsedSec: number;
  remainingSec: number;
  progressPct: number;
  shouldWarn15: boolean;
  shouldWarn5: boolean;
  shouldAutoStop: boolean;
}

export function evaluateSessionClock(params: {
  maxDurationMinutes: number;
  elapsedActiveSec: number;
  warning15Sent: boolean;
  warning5Sent: boolean;
  status: SessionStatus;
}): SessionClockEvaluation {
  const maxDurationSec = clampSessionDurationMinutes(params.maxDurationMinutes) * 60;
  const elapsedSec = Math.max(0, Math.min(maxDurationSec, Math.floor(params.elapsedActiveSec)));
  const remainingSec = Math.max(0, maxDurationSec - elapsedSec);
  const progressPct = Number(((elapsedSec / maxDurationSec) * 100).toFixed(1));

  const isRunning = params.status === 'active';
  const shouldAutoStop = isRunning && remainingSec === 0;
  const shouldWarn5 =
    isRunning &&
    !params.warning5Sent &&
    remainingSec <= WARNING_5M_SEC &&
    maxDurationSec > WARNING_5M_SEC;
  const shouldWarn15 =
    isRunning &&
    !params.warning15Sent &&
    remainingSec <= WARNING_15M_SEC &&
    remainingSec > WARNING_5M_SEC &&
    maxDurationSec > WARNING_15M_SEC;

  return {
    maxDurationSec,
    elapsedSec,
    remainingSec,
    progressPct,
    shouldWarn15,
    shouldWarn5,
    shouldAutoStop,
  };
}

/**
 * Computes percentage of pixels whose luminance shifted significantly between frames.
 * Used by Delta / Event-Driven Keyframe mode to avoid storing redundant idle frames.
 */
export function calculateFrameVisualDiff(
  prevRgba: Uint8ClampedArray,
  nextRgba: Uint8ClampedArray,
  pixelStride = 8
): number {
  if (prevRgba.length === 0 || prevRgba.length !== nextRgba.length) {
    return 100;
  }

  const byteStep = Math.max(1, pixelStride) * 4;
  let sampled = 0;
  let changed = 0;

  for (let i = 0; i + 2 < prevRgba.length; i += byteStep) {
    sampled += 1;
    const dr = Math.abs(prevRgba[i] - nextRgba[i]);
    const dg = Math.abs(prevRgba[i + 1] - nextRgba[i + 1]);
    const db = Math.abs(prevRgba[i + 2] - nextRgba[i + 2]);
    if (dr + dg + db > 42) {
      changed += 1;
    }
  }

  if (sampled === 0) return 0;
  return Number(((changed / sampled) * 100).toFixed(1));
}

export function formatDuration(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(hrs)}:${pad(mins)}:${pad(secs)}`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(1)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

export function validateSessionConfig(input: {
  title: string;
  agentDeviceName: string;
  maxDurationMinutes: number;
  targetFps: number;
  captureMode: CaptureMode;
  retentionDays: number;
}): { valid: boolean; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const title = input.title.trim();
  const device = input.agentDeviceName.trim();

  if (title.length < 3 || title.length > 140) {
    errors.title = 'Session title must be between 3 and 140 characters.';
  }
  if (device.length < 2 || device.length > 100) {
    errors.agentDeviceName = 'Workstation / device name must be between 2 and 100 characters.';
  }
  if (input.maxDurationMinutes < MIN_SESSION_MINUTES || input.maxDurationMinutes > MAX_SESSION_MINUTES) {
    errors.maxDurationMinutes = 'Duration must be between 15 minutes and 240 minutes (4-hour cap).';
  }
  const maxFps = input.captureMode === 'adaptive_video' ? 15 : 5;
  if (input.targetFps < 1 || input.targetFps > maxFps) {
    errors.targetFps = `FPS must be between 1 and ${maxFps} for the selected mode.`;
  }
  if (!ALLOWED_RETENTION_DAYS.includes(input.retentionDays as 7 | 30 | 90)) {
    errors.retentionDays = 'Retention period must be 7, 30, or 90 days.';
  }

  return { valid: Object.keys(errors).length === 0, errors };
}

export function buildShareableSessionUrl(
  origin: string,
  sessionId: string,
  joinToken: string
): string {
  const cleanOrigin = origin.replace(/\/+$/, '');
  const params = new URLSearchParams({
    join: sessionId,
    token: joinToken,
  });
  return `${cleanOrigin}/?${params.toString()}`;
}

export function parseJoinParams(search: string): {
  sessionId: string;
  token: string;
} | null {
  const params = new URLSearchParams(search);
  const sessionId = params.get('join')?.trim() || '';
  const token = params.get('token')?.trim() || '';
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(sessionId) || !/^[a-zA-Z0-9_-]{8,128}$/.test(token)) {
    return null;
  }
  return { sessionId, token };
}

export function shouldPersistTimelineKeyframe(params: {
  captureMode: CaptureMode;
  isFirstFrame: boolean;
  diffPct: number;
  msSinceLastPersisted: number;
}): boolean {
  if (params.isFirstFrame) return true;
  if (params.captureMode === 'delta_keyframes') {
    return true;
  }
  // In adaptive_video mode, WebM chunks carry full motion while DB/disk keyframes
  // are indexed every 5s or on significant visual shift (>= 8%) to avoid 50k+ row churn over 4h.
  return params.diffPct >= 8 || params.msSinceLastPersisted >= 5000;
}

export function computeReconnectDelayMs(attempt: number): number {
  const safeAttempt = Math.max(0, Math.min(4, Math.floor(attempt)));
  return Math.min(10000, 1000 * Math.pow(2, safeAttempt));
}

export function classifyDatabaseTarget(connectionString?: string): {
  configured: boolean;
  providerLabel: string;
  host: string;
  maxCapacityLabel: string;
} {
  const trimmed = (connectionString || '').trim();
  if (!trimmed) {
    return {
      configured: false,
      providerLabel: 'Local Ring Disk + Firebase Firestore',
      host: 'container-local',
      maxCapacityLabel: 'Container ephemeral disk (~1–10 GB) + Firestore metadata',
    };
  }
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname || 'postgres-host';
    const isLakebase =
      host.toLowerCase().includes('databricks') ||
      host.toLowerCase().includes('lakebase') ||
      parsed.pathname.toLowerCase().includes('databricks_postgres');
    return {
      configured: true,
      providerLabel: isLakebase ? 'Databricks Lakebase (PostgreSQL)' : 'PostgreSQL Database',
      host,
      maxCapacityLabel: isLakebase
        ? 'Up to 8 TB per Lakebase branch/instance'
        : 'Managed PostgreSQL storage quota',
    };
  } catch {
    return {
      configured: false,
      providerLabel: 'Local Ring Disk + Firebase Firestore',
      host: 'invalid-uri-fallback',
      maxCapacityLabel: 'Container ephemeral disk (~1–10 GB) + Firestore metadata',
    };
  }
}


