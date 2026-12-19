export type UserRole = 'host' | 'agent' | 'admin';

export type CaptureMode = 'adaptive_video' | 'delta_keyframes';

export type CaptureResolution = '720p' | '1080p';

export type SessionStatus = 'pending_consent' | 'active' | 'paused' | 'ended';

export type MarkerType =
  | 'start'
  | 'pause'
  | 'resume'
  | 'warning_15m'
  | 'warning_5m'
  | 'reconnect'
  | 'keyframe'
  | 'window_change'
  | 'bookmark'
  | 'stop';

export type AuditAction =
  | 'session_created'
  | 'consent_granted'
  | 'consent_declined'
  | 'session_paused'
  | 'session_resumed'
  | 'session_stopped'
  | 'auto_stopped'
  | 'playback_viewed'
  | 'log_exported'
  | 'policy_updated'
  | 'session_deleted';

export interface MonitoringSession {
  id: string;
  title: string;
  hostId: string;
  hostName: string;
  agentId: string;
  agentDeviceName: string;
  captureMode: CaptureMode;
  targetFps: number;
  resolution: CaptureResolution;
  maxDurationMinutes: number;
  status: SessionStatus;
  consentGranted: boolean;
  warning15Sent: boolean;
  warning5Sent: boolean;
  windowTitleTracking: boolean;
  allowAgentPause: boolean;
  retentionDays: 7 | 30 | 90;
  estimatedStorageMb: number;
  actualBytes: number;
  frameCount: number;
  createdAt: string;
  updatedAt: string;
  elapsedSec?: number;
  sourceType?: 'display' | 'test_workstation';
  hasVideoRecording?: boolean;
  joinToken?: string;
}

export interface SessionMarker {
  id: string;
  sessionId: string;
  actorId: string;
  type: MarkerType;
  offsetSec: number;
  label: string;
  activeApp?: string;
  frameRef?: string;
  diffPct?: number;
  createdAt: string;
}

export interface CapturedFrameMeta {
  id: string;
  sessionId: string;
  offsetSec: number;
  diffPct: number;
  activeApp: string;
  markerType: MarkerType;
  byteSize: number;
  encrypted: boolean;
  imageUrl: string;
  createdAt: string;
}

export interface AuditLogEntry {
  id: string;
  sessionId: string;
  actorId: string;
  actorName: string;
  action: AuditAction;
  deviceId: string;
  durationSec: number;
  details: string;
  createdAt: string;
}

export interface WorkspacePolicy {
  id: string;
  defaultRetentionDays: 7 | 30 | 90;
  maxSessionMinutes: number;
  allowAgentPause: boolean;
  requireWindowTitleConsent: boolean;
  defaultCaptureMode: CaptureMode;
  defaultFps: number;
  updatedBy: string;
  updatedAt: string;
}

export interface LiveRelayTelemetry {
  sessionId: string;
  status: SessionStatus;
  remainingSec: number;
  elapsedSec: number;
  currentFps: number;
  bytesSent: number;
  frameCount: number;
  activeApp: string;
  diffPct: number;
  bufferQueued: number;
  reconnecting: boolean;
  viewerCount: number;
  encrypted: boolean;
  latestFrameDataUrl?: string;
}
