import { useEffect, useRef, useState } from 'react';
import {
  Activity,
  Film,
  FileText,
  Sliders,
  Plus,
  LogIn,
  LogOut,
  Menu,
  X,
} from 'lucide-react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  auth,
  signInWithGoogle,
  signOutUser,
  testFirestoreConnection,
} from './lib/firebase';
import { ScreenCaptureController } from './lib/captureEngine';
import {
  computeReconnectDelayMs,
  evaluateSessionClock,
  estimateSessionBudget,
  parseJoinParams,
} from './lib/sessionEngine';
import {
  createAuditLogInFirestore,
  createMarkerInFirestore,
  createSessionInFirestore,
  loadFirestoreAuditLogs,
  loadFirestoreSessions,
  loadLocalWorkspace,
  saveLocalWorkspace,
  savePolicyInFirestore,
  syncUserProfileToFirestore,
  updateSessionFieldsInFirestore,
} from './lib/storageService';
import { ErrorBoundary } from './components/ErrorBoundary';
import { NewSessionModal, type NewSessionInput } from './components/NewSessionModal';
import { ConsentDialog } from './components/ConsentDialog';
import { LiveMonitorView } from './components/LiveMonitorView';
import { PlaybackView } from './components/PlaybackView';
import { AuditLogView } from './components/AuditLogView';
import { PoliciesView } from './components/PoliciesView';
import { RemoteAgentView } from './components/RemoteAgentView';
import type {
  AuditAction,
  AuditLogEntry,
  LiveRelayTelemetry,
  MarkerType,
  MonitoringSession,
  SessionMarker,
  UserRole,
  WorkspacePolicy,
} from './types/monitor';

type ActiveTab = 'live' | 'playback' | 'audit' | 'policies';

export default function App() {
  const joinParams = parseJoinParams(window.location.search);
  if (joinParams) {
    return (
      <ErrorBoundary>
        <RemoteAgentView
          sessionId={joinParams.sessionId}
          joinToken={joinParams.token}
        />
      </ErrorBoundary>
    );
  }
  return <HostWorkspace />;
}

function HostWorkspace() {
  const initialLocal = loadLocalWorkspace();

  const [activeTab, setActiveTab] = useState<ActiveTab>('live');
  const [role, setRole] = useState<UserRole>('host');
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const [sessions, setSessions] = useState<MonitoringSession[]>(initialLocal.sessions);
  const [markersBySession, setMarkersBySession] = useState<Record<string, SessionMarker[]>>(
    initialLocal.markersBySession
  );
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>(initialLocal.auditLogs);
  const [policy, setPolicy] = useState<WorkspacePolicy>(initialLocal.policy);

  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [selectedPlaybackId, setSelectedPlaybackId] = useState<string>(
    initialLocal.sessions[0]?.id || ''
  );
  const [showNewSessionModal, setShowNewSessionModal] = useState(false);
  const [showConsentModal, setShowConsentModal] = useState(false);
  const [consentError, setConsentError] = useState<string | null>(null);

  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [telemetry, setTelemetry] = useState<LiveRelayTelemetry | null>(null);

  const captureRef = useRef<ScreenCaptureController | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const wsKeepaliveRef = useRef<number | null>(null);
  const wsReconnectTimerRef = useRef<number | null>(null);
  const wsReconnectAttemptRef = useRef<number>(0);
  const offlineBufferRef = useRef<Array<{ frameId: string; dataUrl: string; offsetSec: number; diffPct: number; activeApp: string; markerType: MarkerType; encrypted?: boolean }>>([]);
  const elapsedSecRef = useRef<number>(0);
  const bytesSentRef = useRef<number>(0);
  const frameCountRef = useRef<number>(0);
  const activeSessionRef = useRef<MonitoringSession | null>(null);

  const activeSession = sessions.find((s) => s.id === activeSessionId) || null;
  activeSessionRef.current = activeSession;

  // Test Firestore connectivity and subscribe to auth state
  useEffect(() => {
    void testFirestoreConnection();
    const unsubscribe = onAuthStateChanged(auth, async (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
      if (nextUser && nextUser.emailVerified) {
        try {
          await syncUserProfileToFirestore();
          const [remoteSessions, remoteLogs] = await Promise.all([
            loadFirestoreSessions(),
            loadFirestoreAuditLogs(),
          ]);
          if (remoteSessions && remoteSessions.length > 0) {
            setSessions((prev) => {
              const ids = new Set(remoteSessions.map((r) => r.id));
              return [...remoteSessions, ...prev.filter((p) => !ids.has(p.id))];
            });
          }
          if (remoteLogs && remoteLogs.length > 0) {
            setAuditLogs((prev) => {
              const ids = new Set(remoteLogs.map((r) => r.id));
              return [...remoteLogs, ...prev.filter((p) => !ids.has(p.id))];
            });
          }
        } catch {
          // Local workspace remains active if Firestore profile sync encounters transient error
        }
      }
    });
    return unsubscribe;
  }, []);

  // Persist workspace state locally across reloads
  useEffect(() => {
    saveLocalWorkspace({ sessions, markersBySession, auditLogs, policy });
  }, [sessions, markersBySession, auditLogs, policy]);

  const appendAuditLog = (
    sessionId: string,
    action: AuditAction,
    deviceId: string,
    durationSec: number,
    details: string
  ) => {
    const entry: AuditLogEntry = {
      id: `aud_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      sessionId,
      actorId: user?.uid || 'local_operator',
      actorName: user?.displayName || (role === 'agent' ? 'Workstation Agent' : role === 'admin' ? 'Workspace Admin' : 'Session Host'),
      action,
      deviceId,
      durationSec,
      details,
      createdAt: new Date().toISOString(),
    };
    setAuditLogs((prev) => [entry, ...prev]);
    void createAuditLogInFirestore(entry).catch(() => {});
  };

  const appendMarker = (
    sessionId: string,
    type: MarkerType,
    offsetSec: number,
    label: string,
    activeApp?: string
  ) => {
    const marker: SessionMarker = {
      id: `mrk_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      sessionId,
      actorId: user?.uid || 'local_operator',
      type,
      offsetSec,
      label,
      activeApp,
      createdAt: new Date().toISOString(),
    };
    setMarkersBySession((prev) => ({
      ...prev,
      [sessionId]: [...(prev[sessionId] || []), marker],
    }));
    void createMarkerInFirestore(marker).catch(() => {});
  };

  // WebSocket relay connection for active session
  const connectRelaySocket = (sessionId: string, clientRole: 'agent' | 'viewer') => {
    if (wsReconnectTimerRef.current !== null) {
      window.clearTimeout(wsReconnectTimerRef.current);
      wsReconnectTimerRef.current = null;
    }
    if (wsKeepaliveRef.current !== null) {
      window.clearInterval(wsKeepaliveRef.current);
      wsKeepaliveRef.current = null;
    }
    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${window.location.host}/ws`);
    wsRef.current = ws;

    ws.onopen = () => {
      wsReconnectAttemptRef.current = 0;
      ws.send(
        JSON.stringify({
          type: 'join',
          sessionId,
          role: clientRole,
          clientId: user?.uid || 'local_browser',
        })
      );
      setTelemetry((prev) => (prev ? { ...prev, reconnecting: false } : prev));
      wsKeepaliveRef.current = window.setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'ping', ts: Date.now() }));
        }
      }, 15000);

      // Flush any buffered frames
      if (offlineBufferRef.current.length > 0) {
        const queued = [...offlineBufferRef.current];
        offlineBufferRef.current = [];
        queued.forEach((f) => {
          void fetch(`/api/sessions/${sessionId}/frames`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(f),
          }).catch(() => {
            if (offlineBufferRef.current.length < 40) {
              offlineBufferRef.current.push(f);
            }
          });
        });
      }
    };

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data) as {
          type: string;
          sessionId?: string;
          viewerCount?: number;
          payload?: LiveRelayTelemetry & { action?: string; deviceName?: string };
        };
        if (msg.type === 'presence:update' && typeof msg.viewerCount === 'number') {
          setTelemetry((prev) => (prev ? { ...prev, viewerCount: msg.viewerCount! } : prev));
        }
        if (msg.type === 'telemetry:sync' && msg.payload) {
          const incoming = msg.payload;
          setTelemetry((prev) => ({
            ...incoming,
            viewerCount: msg.viewerCount ?? prev?.viewerCount ?? 1,
          }));
          if (msg.sessionId) {
            setSessions((prev) =>
              prev.map((s) =>
                s.id === msg.sessionId
                  ? {
                      ...s,
                      status: s.status === 'pending_consent' ? 'active' : s.status,
                      consentGranted: true,
                      actualBytes: incoming.bytesSent ?? s.actualBytes,
                      frameCount: incoming.frameCount ?? s.frameCount,
                      elapsedSec: incoming.elapsedSec ?? s.elapsedSec,
                    }
                  : s
              )
            );
            elapsedSecRef.current = incoming.elapsedSec ?? elapsedSecRef.current;
            bytesSentRef.current = incoming.bytesSent ?? bytesSentRef.current;
            frameCountRef.current = incoming.frameCount ?? frameCountRef.current;
          }
        }
        if (msg.type === 'control:command' && msg.payload?.action && msg.sessionId) {
          const sid = msg.sessionId;
          const action = msg.payload.action;
          if (action === 'agent:consent_granted') {
            setSessions((prev) =>
              prev.map((s) =>
                s.id === sid
                  ? { ...s, status: 'active', consentGranted: true, updatedAt: new Date().toISOString() }
                  : s
              )
            );
            appendMarker(sid, 'start', 0, 'Remote participant accepted consent and began screen sharing');
            appendAuditLog(
              sid,
              'consent_granted',
              msg.payload.deviceName || 'REMOTE-WORKSTATION',
              0,
              'Remote participant accepted opt-in consent via shareable link'
            );
          } else if (action === 'agent:pause' || action === 'agent:resume') {
            const nextStatus = action === 'agent:pause' ? 'paused' : 'active';
            setSessions((prev) =>
              prev.map((s) =>
                s.id === sid ? { ...s, status: nextStatus, updatedAt: new Date().toISOString() } : s
              )
            );
            setTelemetry((prev) => (prev ? { ...prev, status: nextStatus } : prev));
            appendMarker(
              sid,
              action === 'agent:pause' ? 'pause' : 'resume',
              elapsedSecRef.current,
              action === 'agent:pause' ? 'Remote participant paused screen sharing' : 'Remote participant resumed screen sharing'
            );
          } else if (action === 'agent:stop' || action === 'agent:auto_stop') {
            void finalizeActiveSession(action === 'agent:auto_stop');
          }
        }
      } catch {
        // Ignore malformed WS message
      }
    };

    ws.onclose = () => {
      if (wsKeepaliveRef.current !== null) {
        window.clearInterval(wsKeepaliveRef.current);
        wsKeepaliveRef.current = null;
      }
      const current = activeSessionRef.current;
      if (current && (current.status === 'active' || current.status === 'paused' || current.status === 'pending_consent')) {
        setTelemetry((prev) => (prev ? { ...prev, reconnecting: true } : prev));
        const delayMs = computeReconnectDelayMs(wsReconnectAttemptRef.current);
        wsReconnectAttemptRef.current += 1;
        wsReconnectTimerRef.current = window.setTimeout(() => {
          const latest = activeSessionRef.current;
          if (latest && latest.id === sessionId && latest.status !== 'ended') {
            connectRelaySocket(sessionId, clientRole);
          }
        }, delayMs);
      }
    };
  };

  // Session 1-second active clock & 15m/5m/4h auto-stop evaluation
  useEffect(() => {
    if (!activeSession || activeSession.status !== 'active') return;

    const timer = window.setInterval(() => {
      elapsedSecRef.current += 1;
      const evalResult = evaluateSessionClock({
        maxDurationMinutes: activeSession.maxDurationMinutes,
        elapsedActiveSec: elapsedSecRef.current,
        warning15Sent: activeSession.warning15Sent,
        warning5Sent: activeSession.warning5Sent,
        status: activeSession.status,
      });

      if (evalResult.shouldWarn15) {
        appendMarker(
          activeSession.id,
          'warning_15m',
          evalResult.elapsedSec,
          '15-minute remaining notice sent to Host and Monitored PC'
        );
        setSessions((prev) =>
          prev.map((s) => (s.id === activeSession.id ? { ...s, warning15Sent: true } : s))
        );
        void updateSessionFieldsInFirestore(activeSession.id, { warning15Sent: true }).catch(() => {});
      }

      if (evalResult.shouldWarn5) {
        appendMarker(
          activeSession.id,
          'warning_5m',
          evalResult.elapsedSec,
          '5-minute remaining final notice sent to Host and Monitored PC'
        );
        setSessions((prev) =>
          prev.map((s) => (s.id === activeSession.id ? { ...s, warning5Sent: true } : s))
        );
        void updateSessionFieldsInFirestore(activeSession.id, { warning5Sent: true }).catch(() => {});
      }

      if (evalResult.shouldAutoStop) {
        void finalizeActiveSession(true);
        return;
      }

      setTelemetry((prev) =>
        prev
          ? {
              ...prev,
              elapsedSec: evalResult.elapsedSec,
              remainingSec: evalResult.remainingSec,
              bufferQueued: offlineBufferRef.current.length,
            }
          : prev
      );
    }, 1000);

    return () => window.clearInterval(timer);
  }, [activeSession?.id, activeSession?.status, activeSession?.warning15Sent, activeSession?.warning5Sent]);

  const handleCreateSession = async (
    input: NewSessionInput,
    options?: { openLocalConsent?: boolean }
  ) => {
    const budget = estimateSessionBudget({
      captureMode: input.captureMode,
      targetFps: input.targetFps,
      resolution: input.resolution,
      durationMinutes: input.maxDurationMinutes,
    });

    const sessionId = `sess_${Date.now()}`;
    let joinToken = `tok_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;

    try {
      const res = await fetch('/api/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: sessionId,
          title: input.title,
          hostName: user?.displayName || 'Session Host',
          agentDeviceName: input.agentDeviceName,
          captureMode: input.captureMode,
          targetFps: input.targetFps,
          resolution: input.resolution,
          maxDurationMinutes: input.maxDurationMinutes,
          windowTitleTracking: input.windowTitleTracking,
          allowAgentPause: input.allowAgentPause,
          retentionDays: input.retentionDays,
          estimatedStorageMb: budget.estimatedMb,
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as { session?: { joinToken?: string } };
        if (data.session?.joinToken) {
          joinToken = data.session.joinToken;
        }
      }
    } catch {
      // Continue with local token if offline
    }

    const newSession: MonitoringSession = {
      id: sessionId,
      title: input.title,
      hostId: user?.uid || 'local_operator',
      hostName: user?.displayName || 'Session Host',
      agentId: user?.uid || 'local_operator',
      agentDeviceName: input.agentDeviceName,
      captureMode: input.captureMode,
      targetFps: input.targetFps,
      resolution: input.resolution,
      maxDurationMinutes: input.maxDurationMinutes,
      status: 'pending_consent',
      consentGranted: false,
      warning15Sent: false,
      warning5Sent: false,
      windowTitleTracking: input.windowTitleTracking,
      allowAgentPause: input.allowAgentPause,
      retentionDays: input.retentionDays,
      estimatedStorageMb: budget.estimatedMb,
      actualBytes: 0,
      frameCount: 0,
      elapsedSec: 0,
      sourceType: input.sourceType,
      joinToken,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    setSessions((prev) => [newSession, ...prev]);
    setActiveSessionId(newSession.id);
    setShowNewSessionModal(false);
    setConsentError(null);
    setShowConsentModal(Boolean(options?.openLocalConsent));
    setActiveTab('live');
    connectRelaySocket(newSession.id, 'viewer');

    appendAuditLog(
      newSession.id,
      'session_created',
      newSession.agentDeviceName,
      0,
      `Created ${newSession.maxDurationMinutes}m ${newSession.captureMode} session (${newSession.targetFps} FPS, ${newSession.retentionDays}d retention)`
    );
    void createSessionInFirestore(newSession).catch(() => {});
  };

  const handleQuickPreset = (
    minutes: number,
    mode: 'adaptive_video' | 'delta_keyframes',
    title: string
  ) => {
    void handleCreateSession(
      {
        title,
        agentDeviceName: 'WS-QUICK-NODE-01',
        captureMode: mode,
        targetFps: mode === 'adaptive_video' ? 10 : 2,
        resolution: '720p',
        maxDurationMinutes: Math.min(minutes, policy.maxSessionMinutes),
        retentionDays: policy.defaultRetentionDays,
        windowTitleTracking: policy.requireWindowTitleConsent,
        allowAgentPause: policy.allowAgentPause,
        sourceType: 'test_workstation',
      },
      { openLocalConsent: true }
    );
  };

  const handleAcceptConsent = async (overrideSource?: 'display' | 'test_workstation') => {
    if (!activeSession) return;
    setConsentError(null);
    const effectiveSource = overrideSource || activeSession.sourceType || 'display';

    const controller = new ScreenCaptureController(
      activeSession.id,
      activeSession.captureMode,
      activeSession.targetFps,
      activeSession.resolution,
      activeSession.windowTitleTracking,
      {
        onFrameCaptured: ({ dataUrl, diffPct, byteSize, activeApp, markerType, persistToStorage }) => {
          frameCountRef.current += 1;
          bytesSentRef.current += byteSize;
          const offsetSec = elapsedSecRef.current;
          const frameId = `frm_${Date.now()}_${frameCountRef.current}`;

          if (persistToStorage) {
            const payload = {
              frameId,
              dataUrl,
              offsetSec,
              diffPct,
              activeApp,
              markerType,
              encrypted: true,
            };

            if (navigator.onLine) {
              void fetch(`/api/sessions/${activeSession.id}/frames`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
              }).catch(() => {
                if (offlineBufferRef.current.length < 40) {
                  offlineBufferRef.current.push(payload);
                }
              });
            } else if (offlineBufferRef.current.length < 40) {
              offlineBufferRef.current.push(payload);
            }
          }

          const telemetryPacket: LiveRelayTelemetry = {
            sessionId: activeSession.id,
            status: 'active',
            remainingSec: Math.max(0, activeSession.maxDurationMinutes * 60 - offsetSec),
            elapsedSec: offsetSec,
            currentFps: activeSession.targetFps,
            bytesSent: bytesSentRef.current,
            frameCount: frameCountRef.current,
            activeApp,
            diffPct,
            bufferQueued: offlineBufferRef.current.length,
            reconnecting: false,
            viewerCount: 1,
            encrypted: true,
            latestFrameDataUrl: dataUrl,
          };

          setTelemetry(telemetryPacket);
          setSessions((prev) =>
            prev.map((s) =>
              s.id === activeSession.id
                ? {
                    ...s,
                    actualBytes: bytesSentRef.current,
                    frameCount: frameCountRef.current,
                    elapsedSec: offsetSec,
                  }
                : s
            )
          );

          if (
            wsRef.current &&
            wsRef.current.readyState === WebSocket.OPEN &&
            wsRef.current.bufferedAmount < 1_500_000
          ) {
            wsRef.current.send(
              JSON.stringify({
                type: 'telemetry:update',
                sessionId: activeSession.id,
                payload: telemetryPacket,
              })
            );
          }

          if (markerType === 'window_change' && frameCountRef.current > 1) {
            appendMarker(
              activeSession.id,
              'window_change',
              offsetSec,
              `Visual shift (${diffPct.toFixed(1)}%) · ${activeApp}`,
              activeApp
            );
          }
        },
        onChunkUploaded: (totalBytes, pendingChunks) => {
          bytesSentRef.current = Math.max(bytesSentRef.current, totalBytes);
          setTelemetry((prev) =>
            prev ? { ...prev, bufferQueued: offlineBufferRef.current.length + pendingChunks } : prev
          );
        },
        onStreamEnded: (reason) => {
          appendMarker(activeSession.id, 'reconnect', elapsedSecRef.current, reason);
          void finalizeActiveSession(false);
        },
      }
    );

    try {
      const stream = await controller.start(effectiveSource);
      captureRef.current = controller;
      setLocalStream(stream);
      elapsedSecRef.current = 0;
      bytesSentRef.current = 0;
      frameCountRef.current = 0;

      setSessions((prev) =>
        prev.map((s) =>
          s.id === activeSession.id
            ? { ...s, status: 'active', consentGranted: true, updatedAt: new Date().toISOString() }
            : s
        )
      );
      setTelemetry({
        sessionId: activeSession.id,
        status: 'active',
        remainingSec: activeSession.maxDurationMinutes * 60,
        elapsedSec: 0,
        currentFps: activeSession.targetFps,
        bytesSent: 0,
        frameCount: 0,
        activeApp: 'Capture Initialized',
        diffPct: 0,
        bufferQueued: 0,
        reconnecting: false,
        viewerCount: 1,
        encrypted: true,
      });

      setShowConsentModal(false);
      connectRelaySocket(activeSession.id, 'agent');
      appendMarker(
        activeSession.id,
        'start',
        0,
        'Explicit opt-in consent granted; capture started'
      );
      appendAuditLog(
        activeSession.id,
        'consent_granted',
        activeSession.agentDeviceName,
        0,
        'Explicit opt-in consent accepted and visible recording indicator activated'
      );
      void updateSessionFieldsInFirestore(activeSession.id, {
        status: 'active',
        consentGranted: true,
      }).catch(() => {});
    } catch (err) {
      controller.stop();
      setConsentError(
        err instanceof Error
          ? `${err.message} You can switch source to Built-in Test Workstation Feed if OS screen sharing is blocked.`
          : 'Screen capture permission was denied.'
      );
    }
  };

  const handleDeclineConsent = () => {
    if (!activeSession) return;
    appendAuditLog(
      activeSession.id,
      'consent_declined',
      activeSession.agentDeviceName,
      0,
      'Monitored workstation declined opt-in screen capture request'
    );
    setSessions((prev) =>
      prev.map((s) =>
        s.id === activeSession.id
          ? { ...s, status: 'ended', consentGranted: false, updatedAt: new Date().toISOString() }
          : s
      )
    );
    setShowConsentModal(false);
    setActiveSessionId(null);
  };

  const handlePauseResume = () => {
    if (!activeSession) return;
    const nextPaused = activeSession.status === 'active';
    const nextStatus = nextPaused ? 'paused' : 'active';
    captureRef.current?.setPaused(nextPaused);
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({
          type: 'control:command',
          sessionId: activeSession.id,
          payload: { action: nextPaused ? 'host:pause' : 'host:resume' },
        })
      );
    }

    setSessions((prev) =>
      prev.map((s) =>
        s.id === activeSession.id
          ? { ...s, status: nextStatus, updatedAt: new Date().toISOString() }
          : s
      )
    );
    setTelemetry((prev) => (prev ? { ...prev, status: nextStatus } : prev));
    appendMarker(
      activeSession.id,
      nextPaused ? 'pause' : 'resume',
      elapsedSecRef.current,
      nextPaused ? 'Session paused by operator for privacy' : 'Session capture resumed'
    );
    appendAuditLog(
      activeSession.id,
      nextPaused ? 'session_paused' : 'session_resumed',
      activeSession.agentDeviceName,
      elapsedSecRef.current,
      nextPaused ? 'Capture suspended during privacy pause' : 'Capture resumed'
    );
    void updateSessionFieldsInFirestore(activeSession.id, { status: nextStatus }).catch(() => {});
  };

  const handleAddBookmark = () => {
    if (!activeSession) return;
    appendMarker(
      activeSession.id,
      'bookmark',
      elapsedSecRef.current,
      `Reviewer bookmark added at T+${elapsedSecRef.current}s`,
      telemetry?.activeApp
    );
  };

  const finalizeActiveSession = async (autoStopped: boolean) => {
    const current = activeSessionRef.current;
    if (!current || current.status === 'ended') return;

    activeSessionRef.current = { ...current, status: 'ended' };
    if (wsReconnectTimerRef.current !== null) {
      window.clearTimeout(wsReconnectTimerRef.current);
      wsReconnectTimerRef.current = null;
    }
    if (wsKeepaliveRef.current !== null) {
      window.clearInterval(wsKeepaliveRef.current);
      wsKeepaliveRef.current = null;
    }

    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({
          type: 'control:command',
          sessionId: current.id,
          payload: { action: 'host:stop' },
        })
      );
    }
    captureRef.current?.stop();
    captureRef.current = null;
    wsRef.current?.close();
    wsRef.current = null;
    setLocalStream(null);

    const finalOffset = elapsedSecRef.current;
    const finalBytes = bytesSentRef.current;
    const finalFrames = frameCountRef.current;

    setSessions((prev) =>
      prev.map((s) =>
        s.id === current.id
          ? {
              ...s,
              status: 'ended',
              actualBytes: finalBytes,
              frameCount: finalFrames,
              elapsedSec: finalOffset,
              updatedAt: new Date().toISOString(),
            }
          : s
      )
    );

    appendMarker(
      current.id,
      'stop',
      finalOffset,
      autoStopped
        ? 'Session automatically stopped at configured duration cap'
        : 'Session ended and sealed for archive playback'
    );
    appendAuditLog(
      current.id,
      autoStopped ? 'auto_stopped' : 'session_stopped',
      current.agentDeviceName,
      finalOffset,
      `Finalized session (${finalFrames} frames indexed)`
    );

    void updateSessionFieldsInFirestore(current.id, {
      status: 'ended',
      actualBytes: finalBytes,
      frameCount: finalFrames,
      warning15Sent: current.warning15Sent,
      warning5Sent: current.warning5Sent,
    }).catch(() => {});

    setSelectedPlaybackId(current.id);
    setActiveSessionId(null);
    setTelemetry(null);
  };

  const handleExportSession = (session: MonitoringSession) => {
    appendAuditLog(
      session.id,
      'log_exported',
      session.agentDeviceName,
      session.elapsedSec ?? 0,
      `Exported session manifest and frame index for ${session.title}`
    );
    const a = document.createElement('a');
    a.href = `/api/sessions/${session.id}/export`;
    a.download = `screenwatch-${session.id}-manifest.json`;
    a.click();
  };

  const handleSavePolicy = (next: WorkspacePolicy) => {
    const updated = { ...next, updatedBy: user?.uid || 'workspace_admin' };
    setPolicy(updated);
    appendAuditLog(
      'workspace_policy',
      'policy_updated',
      'WORKSPACE-POLICY',
      0,
      `Retention=${updated.defaultRetentionDays}d, MaxCap=${updated.maxSessionMinutes}m, Mode=${updated.defaultCaptureMode}`
    );
    void savePolicyInFirestore(updated).catch(() => {});
  };

  const navItems: Array<{ id: ActiveTab; label: string; icon: typeof Activity }> = [
    { id: 'live', label: 'Live Monitor', icon: Activity },
    { id: 'playback', label: 'Recordings & Playback', icon: Film },
    { id: 'audit', label: 'Audit Log', icon: FileText },
    { id: 'policies', label: 'Policies & Roles', icon: Sliders },
  ];

  const activeTabLabel = navItems.find((n) => n.id === activeTab)?.label || 'Live Monitor';

  return (
    <ErrorBoundary>
      <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col lg:flex-row">
        {/* Sidebar Navigation */}
        <aside
          className={`fixed inset-y-0 left-0 z-40 w-64 bg-white border-r border-slate-200 flex flex-col justify-between transition-transform duration-200 lg:static lg:translate-x-0 ${
            mobileNavOpen ? 'translate-x-0' : '-translate-x-full'
          }`}
        >
          <div className="p-5 space-y-6">
            <div className="flex items-center justify-between">
              <a
                href="/"
                className="text-base font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
              >
                ScreenWatch Monitor
              </a>
              <button
                type="button"
                aria-label="Close navigation menu"
                onClick={() => setMobileNavOpen(false)}
                className="p-1.5 text-slate-500 lg:hidden"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <nav aria-label="Primary sections" className="space-y-1">
              {navItems.map((item) => {
                const Icon = item.icon;
                const isActive = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveTab(item.id);
                      setMobileNavOpen(false);
                    }}
                    className={`w-full flex items-center gap-2.5 px-3 py-2 text-sm font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                      isActive
                        ? 'bg-slate-900 text-white'
                        : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>

            <div className="pt-4 border-t border-slate-200 space-y-2">
              <div className="text-xs font-medium text-slate-500 px-1">
                Active Operator Perspective
              </div>
              <div className="grid grid-cols-1 gap-1 p-1 bg-slate-100 rounded-lg">
                {(
                  [
                    { id: 'host', label: 'Session Host / Reviewer' },
                    { id: 'agent', label: 'Monitored PC Agent' },
                    { id: 'admin', label: 'Workspace Admin' },
                  ] as const
                ).map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => setRole(r.id)}
                    className={`px-2.5 py-1.5 text-xs font-medium text-left rounded-md transition-colors whitespace-nowrap shrink-0 ${
                      role === r.id
                        ? 'bg-white text-slate-900 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {r.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="p-4 border-t border-slate-200 space-y-2">
            {authReady && user ? (
              <div className="space-y-2">
                <div className="text-xs text-slate-900 font-medium truncate">
                  {user.displayName || user.email}
                </div>
                <button
                  type="button"
                  onClick={() => void signOutUser()}
                  className="w-full px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  Sign Out
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => void signInWithGoogle().catch(() => {})}
                className="w-full px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
              >
                <LogIn className="w-3.5 h-3.5" />
                Sign In with Google (Sync)
              </button>
            )}
          </div>
        </aside>

        {/* Main Viewport */}
        <div className="flex-1 flex flex-col min-w-0">
          <header className="bg-white border-b border-slate-200 px-4 sm:px-6 py-3.5 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <button
                type="button"
                aria-label="Open navigation menu"
                onClick={() => setMobileNavOpen(true)}
                className="p-2 text-slate-600 hover:text-slate-900 rounded-lg border border-slate-200 lg:hidden"
              >
                <Menu className="w-4 h-4" />
              </button>
              <div className="text-sm text-slate-500 truncate">
                <span className="hidden sm:inline">
                  Workspace <span aria-hidden="true">/</span>{' '}
                </span>
                <span className="font-medium text-slate-900">{activeTabLabel}</span>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setShowNewSessionModal(true)}
              className="px-3 sm:px-4 py-2 text-xs font-medium text-white bg-sky-600 rounded-lg hover:bg-sky-700 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              New Capture Session
            </button>
          </header>

          <main className="flex-1 p-6 max-w-7xl w-full mx-auto">
            {activeTab === 'live' && (
              <LiveMonitorView
                activeSession={activeSession}
                localStream={localStream}
                telemetry={telemetry}
                markers={activeSession ? markersBySession[activeSession.id] || [] : []}
                role={role}
                onOpenNewSession={() => setShowNewSessionModal(true)}
                onQuickPreset={handleQuickPreset}
                onPauseResume={handlePauseResume}
                onStopSession={() => void finalizeActiveSession(false)}
                onAddBookmark={handleAddBookmark}
                onOpenConsent={() => setShowConsentModal(true)}
              />
            )}

            {activeTab === 'playback' && (
              <PlaybackView
                sessions={sessions}
                markersBySession={markersBySession}
                selectedSessionId={selectedPlaybackId}
                onSelectSession={setSelectedPlaybackId}
                onExportSession={handleExportSession}
                onPlaybackOpened={(session) => {
                  appendAuditLog(
                    session.id,
                    'playback_viewed',
                    session.agentDeviceName,
                    session.elapsedSec ?? 0,
                    `Opened timeline playback for ${session.title}`
                  );
                }}
              />
            )}

            {activeTab === 'audit' && <AuditLogView logs={auditLogs} />}

            {activeTab === 'policies' && (
              <PoliciesView policy={policy} onSavePolicy={handleSavePolicy} />
            )}
          </main>
        </div>

        {showNewSessionModal && (
          <NewSessionModal
            policy={policy}
            onClose={() => setShowNewSessionModal(false)}
            onCreate={(input) => void handleCreateSession(input, { openLocalConsent: false })}
          />
        )}

        {showConsentModal && activeSession && activeSession.status === 'pending_consent' && (
          <ConsentDialog
            session={activeSession}
            errorMessage={consentError}
            onAccept={(overrideSource) => void handleAcceptConsent(overrideSource)}
            onDecline={handleDeclineConsent}
          />
        )}
      </div>
    </ErrorBoundary>
  );
}
