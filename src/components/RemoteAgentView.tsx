import { useEffect, useRef, useState } from 'react';
import {
  ShieldCheck,
  Clock,
  Eye,
  Lock,
  Pause,
  Play,
  Square,
  AlertTriangle,
  Monitor,
  Wifi,
} from 'lucide-react';
import { ScreenCaptureController } from '../lib/captureEngine';
import {
  computeReconnectDelayMs,
  evaluateSessionClock,
  formatBytes,
  formatDuration,
} from '../lib/sessionEngine';
import type { LiveRelayTelemetry, MonitoringSession } from '../types/monitor';

interface RemoteAgentViewProps {
  sessionId: string;
  joinToken: string;
}

interface BufferedFramePayload {
  frameId: string;
  dataUrl: string;
  offsetSec: number;
  diffPct: number;
  activeApp: string;
  markerType: string;
  encrypted: boolean;
}

export function RemoteAgentView({ sessionId, joinToken }: RemoteAgentViewProps) {
  const [session, setSession] = useState<MonitoringSession | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [captureError, setCaptureError] = useState<string | null>(null);
  const [declined, setDeclined] = useState(false);

  const [status, setStatus] = useState<'pending_consent' | 'active' | 'paused' | 'ended'>('pending_consent');
  const [elapsedSec, setElapsedSec] = useState(0);
  const [frameCount, setFrameCount] = useState(0);
  const [bytesSent, setBytesSent] = useState(0);
  const [activeApp, setActiveApp] = useState('Awaiting consent');
  const [reconnecting, setReconnecting] = useState(false);
  const [bufferedCount, setBufferedCount] = useState(0);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const captureRef = useRef<ScreenCaptureController | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectAttemptRef = useRef(0);
  const reconnectTimerRef = useRef<number | null>(null);
  const keepaliveTimerRef = useRef<number | null>(null);
  const offlineFrameQueueRef = useRef<BufferedFramePayload[]>([]);
  const elapsedRef = useRef(0);
  const frameCountRef = useRef(0);
  const bytesRef = useRef(0);
  const warn15Ref = useRef(false);
  const warn5Ref = useRef(false);
  const statusRef = useRef(status);
  statusRef.current = status;
  const sessionRef = useRef<MonitoringSession | null>(null);
  sessionRef.current = session;

  useEffect(() => {
    if (status !== 'pending_consent' && status !== 'ended' && videoRef.current && streamRef.current) {
      if (videoRef.current.srcObject !== streamRef.current) {
        videoRef.current.srcObject = streamRef.current;
        void videoRef.current.play().catch(() => {});
      }
    }
  }, [status]);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/sessions/${encodeURIComponent(sessionId)}?token=${encodeURIComponent(joinToken)}`)
      .then(async (res) => {
        if (!res.ok) {
          const data = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(data.error || 'Invite link is invalid or expired.');
        }
        return res.json() as Promise<{ session: MonitoringSession }>;
      })
      .then((data) => {
        if (!cancelled) {
          setSession(data.session);
          setStatus(data.session.status);
          setLoading(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : 'Unable to load session invite.');
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
      if (reconnectTimerRef.current !== null) window.clearTimeout(reconnectTimerRef.current);
      if (keepaliveTimerRef.current !== null) window.clearInterval(keepaliveTimerRef.current);
      captureRef.current?.stop();
      wsRef.current?.close();
    };
  }, [sessionId, joinToken]);

  // 1-second countdown clock when active
  useEffect(() => {
    if (status !== 'active' || !session) return;
    const timer = window.setInterval(() => {
      elapsedRef.current += 1;
      setElapsedSec(elapsedRef.current);

      const clock = evaluateSessionClock({
        maxDurationMinutes: session.maxDurationMinutes,
        elapsedActiveSec: elapsedRef.current,
        warning15Sent: warn15Ref.current,
        warning5Sent: warn5Ref.current,
        status: 'active',
      });

      if (clock.shouldWarn15) {
        warn15Ref.current = true;
      }
      if (clock.shouldWarn5) {
        warn5Ref.current = true;
      }
      if (clock.shouldAutoStop) {
        void stopSharing(true);
      }
    }, 1000);

    return () => window.clearInterval(timer);
  }, [status, session?.id]);

  const flushOfflineFrames = async (sessId: string) => {
    if (offlineFrameQueueRef.current.length === 0) return;
    const pending = [...offlineFrameQueueRef.current];
    offlineFrameQueueRef.current = [];
    setBufferedCount(0);

    for (const item of pending) {
      try {
        const res = await fetch(`/api/sessions/${sessId}/frames`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(item),
        });
        if (!res.ok) throw new Error('Retry deferred');
      } catch {
        if (offlineFrameQueueRef.current.length < 40) {
          offlineFrameQueueRef.current.push(item);
          setBufferedCount(offlineFrameQueueRef.current.length);
        }
        break;
      }
    }
  };

  const connectAgentSocket = (sess: MonitoringSession, isInitialConsent: boolean) => {
    if (reconnectTimerRef.current !== null) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if (keepaliveTimerRef.current !== null) {
      window.clearInterval(keepaliveTimerRef.current);
      keepaliveTimerRef.current = null;
    }
    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${window.location.host}/ws`);
    wsRef.current = ws;

    ws.onopen = () => {
      reconnectAttemptRef.current = 0;
      setReconnecting(false);

      ws.send(
        JSON.stringify({
          type: 'join',
          sessionId: sess.id,
          role: 'agent',
          clientId: `remote_${sess.agentDeviceName}`,
        })
      );

      if (isInitialConsent) {
        ws.send(
          JSON.stringify({
            type: 'control:command',
            sessionId: sess.id,
            payload: { action: 'agent:consent_granted', deviceName: sess.agentDeviceName },
          })
        );
      }

      keepaliveTimerRef.current = window.setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'ping', ts: Date.now() }));
        }
      }, 15000);

      void flushOfflineFrames(sess.id);
    };

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data) as {
          type: string;
          payload?: { action?: string };
        };
        if (msg.type === 'control:command' && msg.payload?.action) {
          if (msg.payload.action === 'host:pause') {
            captureRef.current?.setPaused(true);
            setStatus('paused');
          } else if (msg.payload.action === 'host:resume') {
            captureRef.current?.setPaused(false);
            setStatus('active');
          } else if (msg.payload.action === 'host:stop') {
            void stopSharing(false);
          }
        }
      } catch {
        // Ignore malformed control command
      }
    };

    ws.onclose = () => {
      if (keepaliveTimerRef.current !== null) {
        window.clearInterval(keepaliveTimerRef.current);
        keepaliveTimerRef.current = null;
      }
      if (statusRef.current === 'active' || statusRef.current === 'paused') {
        setReconnecting(true);
        const delayMs = computeReconnectDelayMs(reconnectAttemptRef.current);
        reconnectAttemptRef.current += 1;
        reconnectTimerRef.current = window.setTimeout(() => {
          const latestSession = sessionRef.current;
          if (latestSession && (statusRef.current === 'active' || statusRef.current === 'paused')) {
            connectAgentSocket(latestSession, false);
          }
        }, delayMs);
      }
    };
  };

  const startSharing = async (sourceType: 'display' | 'test_workstation') => {
    if (!session) return;
    setCaptureError(null);

    const controller = new ScreenCaptureController(
      session.id,
      session.captureMode,
      session.targetFps,
      session.resolution,
      session.windowTitleTracking,
      {
        onFrameCaptured: ({ dataUrl, diffPct, byteSize, activeApp: appName, markerType, persistToStorage }) => {
          frameCountRef.current += 1;
          bytesRef.current += byteSize;
          setFrameCount(frameCountRef.current);
          setBytesSent(bytesRef.current);
          setActiveApp(appName);

          const offsetSec = elapsedRef.current;
          const frameId = `frm_${Date.now()}_${frameCountRef.current}`;

          if (persistToStorage) {
            const framePayload: BufferedFramePayload = {
              frameId,
              dataUrl,
              offsetSec,
              diffPct,
              activeApp: appName,
              markerType,
              encrypted: true,
            };

            if (navigator.onLine) {
              void fetch(`/api/sessions/${session.id}/frames`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(framePayload),
              })
                .then((res) => {
                  if (!res.ok) throw new Error('Upload error');
                  if (offlineFrameQueueRef.current.length > 0) {
                    void flushOfflineFrames(session.id);
                  }
                })
                .catch(() => {
                  if (offlineFrameQueueRef.current.length < 40) {
                    offlineFrameQueueRef.current.push(framePayload);
                    setBufferedCount(offlineFrameQueueRef.current.length);
                  }
                });
            } else if (offlineFrameQueueRef.current.length < 40) {
              offlineFrameQueueRef.current.push(framePayload);
              setBufferedCount(offlineFrameQueueRef.current.length);
            }
          }

          const telemetryPacket: LiveRelayTelemetry = {
            sessionId: session.id,
            status: 'active',
            remainingSec: Math.max(0, session.maxDurationMinutes * 60 - offsetSec),
            elapsedSec: offsetSec,
            currentFps: session.targetFps,
            bytesSent: bytesRef.current,
            frameCount: frameCountRef.current,
            activeApp: appName,
            diffPct,
            bufferQueued: offlineFrameQueueRef.current.length,
            reconnecting,
            viewerCount: 1,
            encrypted: true,
            latestFrameDataUrl: dataUrl,
          };

          if (
            wsRef.current &&
            wsRef.current.readyState === WebSocket.OPEN &&
            wsRef.current.bufferedAmount < 1_500_000
          ) {
            wsRef.current.send(
              JSON.stringify({
                type: 'telemetry:update',
                sessionId: session.id,
                payload: telemetryPacket,
              })
            );
          }
        },
        onChunkUploaded: (totalBytes, pendingChunks) => {
          bytesRef.current = Math.max(bytesRef.current, totalBytes);
          setBytesSent(bytesRef.current);
          setBufferedCount(offlineFrameQueueRef.current.length + pendingChunks);
        },
        onStreamEnded: () => {
          void stopSharing(false);
        },
      }
    );

    try {
      const stream = await controller.start(sourceType);
      streamRef.current = stream;
      captureRef.current = controller;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        void videoRef.current.play().catch(() => {});
      }

      elapsedRef.current = 0;
      frameCountRef.current = 0;
      bytesRef.current = 0;
      setStatus('active');

      await fetch(`/api/sessions/${session.id}?token=${encodeURIComponent(joinToken)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'active', consentGranted: true }),
      }).catch(() => {});

      connectAgentSocket(session, true);
    } catch (err) {
      controller.stop();
      setCaptureError(
        err instanceof Error
          ? err.message
          : 'Screen sharing permission was denied or unavailable.'
      );
    }
  };

  const handleDecline = async () => {
    setDeclined(true);
    if (session) {
      await fetch(`/api/sessions/${session.id}?token=${encodeURIComponent(joinToken)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'ended', consentGranted: false }),
      }).catch(() => {});
    }
  };

  const togglePause = async () => {
    if (!session) return;
    const nextPaused = status === 'active';
    const nextStatus = nextPaused ? 'paused' : 'active';
    captureRef.current?.setPaused(nextPaused);
    setStatus(nextStatus);

    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({
          type: 'control:command',
          sessionId: session.id,
          payload: { action: nextPaused ? 'agent:pause' : 'agent:resume' },
        })
      );
    }
    await fetch(`/api/sessions/${session.id}?token=${encodeURIComponent(joinToken)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: nextStatus }),
    }).catch(() => {});
  };

  const stopSharing = async (autoStopped: boolean) => {
    const current = sessionRef.current;
    if (reconnectTimerRef.current !== null) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if (keepaliveTimerRef.current !== null) {
      window.clearInterval(keepaliveTimerRef.current);
      keepaliveTimerRef.current = null;
    }
    captureRef.current?.stop();
    captureRef.current = null;
    streamRef.current = null;
    setStatus('ended');
    statusRef.current = 'ended';

    if (current) {
      await flushOfflineFrames(current.id);
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(
          JSON.stringify({
            type: 'control:command',
            sessionId: current.id,
            payload: { action: autoStopped ? 'agent:auto_stop' : 'agent:stop' },
          })
        );
      }
      wsRef.current?.close();
      wsRef.current = null;

      await fetch(`/api/sessions/${current.id}?token=${encodeURIComponent(joinToken)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          status: 'ended',
          actualBytes: bytesRef.current,
          frameCount: frameCountRef.current,
        }),
      }).catch(() => {});
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="text-sm font-mono text-slate-600">Loading session invitation...</div>
      </div>
    );
  }

  if (loadError || !session) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-white border border-slate-200 rounded-xl p-6 space-y-3">
          <h1 className="text-lg font-semibold text-slate-900">Session Invite Unavailable</h1>
          <p className="text-sm text-slate-600">
            {loadError || 'This monitoring session could not be found or has expired.'}
          </p>
        </div>
      </div>
    );
  }

  if (declined) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-white border border-slate-200 rounded-xl p-6 space-y-3">
          <h1 className="text-lg font-semibold text-slate-900">Screen Sharing Declined</h1>
          <p className="text-sm text-slate-600">
            No screen content was captured or transmitted. You can close this browser tab safely.
          </p>
        </div>
      </div>
    );
  }

  if (status === 'ended') {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-white border border-slate-200 rounded-xl p-6 space-y-3">
          <h1 className="text-lg font-semibold text-slate-900">Screen Sharing Ended</h1>
          <p className="text-sm text-slate-600">
            Your screen capture session for <strong>{session.title}</strong> has stopped and the stream is closed.
          </p>
          <div className="text-xs font-mono text-slate-500 pt-2 border-t border-slate-200">
            Duration: {formatDuration(elapsedSec)} · Frames sent: {frameCount} · {formatBytes(bytesSent)}
          </div>
        </div>
      </div>
    );
  }

  const remainingSec = Math.max(0, session.maxDurationMinutes * 60 - elapsedSec);

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 p-4 sm:p-8">
      <div className="max-w-4xl mx-auto space-y-6">
        <div className="flex items-center justify-between">
          <span className="text-base font-bold tracking-tight text-slate-900">
            ScreenWatch Monitor
          </span>
          <span className="text-xs font-mono text-slate-500">
            Participant Share Portal · {session.agentDeviceName}
          </span>
        </div>

        {status === 'pending_consent' ? (
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-6 py-4 bg-slate-900 text-white flex items-center gap-2.5">
              <ShieldCheck className="w-5 h-5 text-sky-400 shrink-0" />
              <h1 className="text-base font-semibold">
                Explicit Consent Required to Share Your Screen
              </h1>
            </div>

            <div className="p-6 space-y-5">
              <p className="text-sm text-slate-700 leading-relaxed">
                <strong className="text-slate-900">{session.hostName}</strong> invited you to share your screen for{' '}
                <strong className="text-slate-900">{session.title}</strong>.
                Nothing is captured or transmitted until you grant consent and choose a screen or window in your browser.
              </p>

              <div className="border border-slate-200 rounded-lg divide-y divide-slate-200 text-sm">
                <div className="px-4 py-3 flex items-center justify-between gap-4">
                  <span className="text-slate-500 flex items-center gap-2">
                    <Clock className="w-4 h-4 text-slate-400" />
                    Auto-Stop Limit
                  </span>
                  <span className="font-mono font-medium text-slate-900">
                    {session.maxDurationMinutes} min (alerts at 15m &amp; 5m left)
                  </span>
                </div>
                <div className="px-4 py-3 flex items-center justify-between gap-4">
                  <span className="text-slate-500 flex items-center gap-2">
                    <Eye className="w-4 h-4 text-slate-400" />
                    Capture Mode
                  </span>
                  <span className="font-mono font-medium text-slate-900">
                    {session.captureMode === 'adaptive_video' ? 'Adaptive Video' : 'Delta Keyframes'} · {session.targetFps} FPS · {session.resolution}
                  </span>
                </div>
                <div className="px-4 py-3 flex items-center justify-between gap-4">
                  <span className="text-slate-500 flex items-center gap-2">
                    <Lock className="w-4 h-4 text-slate-400" />
                    Encryption &amp; Retention
                  </span>
                  <span className="font-mono font-medium text-slate-900">
                    TLS 1.3 / AES-256 · {session.retentionDays}d auto-delete
                  </span>
                </div>
              </div>

              {captureError && (
                <div className="p-4 bg-red-50 border border-red-200 rounded-lg space-y-3 text-xs text-red-800">
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
                    <div>
                      <div className="font-semibold">Screen capture could not start</div>
                      <div className="mt-0.5">{captureError}</div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void startSharing('test_workstation')}
                    className="px-3.5 py-2 text-xs font-medium text-slate-900 bg-white border border-red-300 rounded-lg hover:bg-red-100/50 transition-colors"
                  >
                    Share Simulated Test Workstation Instead
                  </button>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => void handleDecline()}
                  className="px-4 py-2.5 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors"
                >
                  Decline &amp; Exit
                </button>
                <button
                  type="button"
                  onClick={() => void startSharing('display')}
                  className="px-5 py-2.5 text-sm font-medium text-white bg-emerald-600 rounded-lg hover:bg-emerald-700 transition-colors"
                >
                  I Consent — Share My Screen
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div className="space-y-5">
            <div
              className={`rounded-xl border px-5 py-3.5 flex flex-wrap items-center justify-between gap-4 ${
                status === 'paused'
                  ? 'bg-amber-50 border-amber-200 text-amber-950'
                  : 'bg-slate-900 border-slate-800 text-white'
              }`}
            >
              <div className="space-y-0.5">
                <div className="text-sm font-semibold">
                  {status === 'paused' ? 'Screen Sharing Paused' : 'Screen Sharing Active'} · {session.title}
                </div>
                <div className={`text-xs font-mono ${status === 'paused' ? 'text-amber-800' : 'text-slate-300'}`}>
                  Elapsed {formatDuration(elapsedSec)} · Auto-stop in {formatDuration(remainingSec)} · {frameCount} frames ({formatBytes(bytesSent)})
                </div>
              </div>
              <div className="flex items-center gap-2.5">
                {session.allowAgentPause && (
                  <button
                    type="button"
                    onClick={() => void togglePause()}
                    className={`px-3.5 py-2 text-xs font-medium rounded-lg inline-flex items-center gap-1.5 ${
                      status === 'paused'
                        ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                        : 'bg-amber-600 text-white hover:bg-amber-700'
                    }`}
                  >
                    {status === 'paused' ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
                    {status === 'paused' ? 'Resume Sharing' : 'Pause Sharing'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void stopSharing(false)}
                  className="px-3.5 py-2 text-xs font-medium text-white bg-red-600 rounded-lg hover:bg-red-700 inline-flex items-center gap-1.5"
                >
                  <Square className="w-3.5 h-3.5" />
                  Stop Sharing
                </button>
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-5 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
                <span className="inline-flex items-center gap-2 font-medium text-slate-900">
                  <Monitor className="w-4 h-4 text-slate-500" />
                  Local Outbound Preview
                </span>
                <div className="flex items-center gap-3 font-mono">
                  <span className={`inline-flex items-center gap-1 ${reconnecting ? 'text-amber-600' : 'text-emerald-700'}`}>
                    <Wifi className="w-3.5 h-3.5" />
                    {reconnecting
                      ? `Reconnecting (${bufferedCount} buffered)`
                      : bufferedCount > 0
                        ? `Flushing ${bufferedCount} queued`
                        : 'TLS 1.3 Relay'}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>{activeApp}</span>
                </div>
              </div>
              <div className="aspect-video bg-slate-950 flex items-center justify-center">
                <video
                  ref={videoRef}
                  muted
                  playsInline
                  className="w-full h-full object-contain"
                />
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
