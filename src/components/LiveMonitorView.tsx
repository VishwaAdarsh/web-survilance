import { useEffect, useRef, useState } from 'react';
import {
  Play,
  Pause,
  Square,
  BookmarkPlus,
  AlertTriangle,
  Shield,
  Monitor,
  Wifi,
  Clock,
  Link2,
  Copy,
  Check,
  ExternalLink,
} from 'lucide-react';
import {
  buildShareableSessionUrl,
  formatBytes,
  formatDuration,
} from '../lib/sessionEngine';
import type {
  LiveRelayTelemetry,
  MonitoringSession,
  SessionMarker,
  UserRole,
} from '../types/monitor';

interface LiveMonitorViewProps {
  activeSession: MonitoringSession | null;
  localStream: MediaStream | null;
  telemetry: LiveRelayTelemetry | null;
  markers: SessionMarker[];
  role: UserRole;
  onOpenNewSession: () => void;
  onQuickPreset: (minutes: number, mode: 'adaptive_video' | 'delta_keyframes', title: string) => void;
  onPauseResume: () => void;
  onStopSession: () => void;
  onAddBookmark: () => void;
  onOpenConsent: () => void;
}

export function LiveMonitorView({
  activeSession,
  localStream,
  telemetry,
  markers,
  role,
  onOpenNewSession,
  onQuickPreset,
  onPauseResume,
  onStopSession,
  onAddBookmark,
  onOpenConsent,
}: LiveMonitorViewProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);

  const shareUrl =
    activeSession?.joinToken
      ? buildShareableSessionUrl(
          window.location.origin,
          activeSession.id,
          activeSession.joinToken
        )
      : null;

  const handleCopyShareLink = async () => {
    if (!shareUrl) return;
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopiedLink(true);
      window.setTimeout(() => setCopiedLink(false), 2500);
    } catch {
      // Fallback: user can copy directly from readonly input
    }
  };

  useEffect(() => {
    if (videoRef.current && localStream) {
      videoRef.current.srcObject = localStream;
      void videoRef.current.play().catch(() => {});
    }
  }, [localStream]);

  if (!activeSession) {
    return (
      <div className="space-y-8">
        <div className="bg-white border border-slate-200 rounded-xl p-8">
          <div className="max-w-2xl space-y-3">
            <div className="text-xs font-medium text-sky-700">
              Consent-First Monitoring Workbench
            </div>
            <h1 className="text-2xl font-semibold text-slate-900">
              Start a 2 to 4 hour continuous screen session
            </h1>
            <p className="text-sm text-slate-600 leading-relaxed">
              Capture troubleshooting, QA observation, or proctored lab sessions with explicit participant opt-in, visible countdown indicators, automatic 15-minute and 5-minute warnings, and a hard 4-hour safety cap.
            </p>
            <div className="pt-3 flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={onOpenNewSession}
                className="px-5 py-2.5 text-sm font-medium text-white bg-sky-600 rounded-lg hover:bg-sky-700 transition-colors whitespace-nowrap shrink-0"
              >
                New Capture Session
              </button>
              <button
                type="button"
                onClick={() =>
                  onQuickPreset(
                    120,
                    'delta_keyframes',
                    '2h Guided QA Observation (Delta Keyframes)'
                  )
                }
                className="px-4 py-2.5 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
              >
                Launch 2h Delta Preset
              </button>
              <button
                type="button"
                onClick={() =>
                  onQuickPreset(
                    240,
                    'adaptive_video',
                    '4h Proctored Engineering Lab (Adaptive Stream)'
                  )
                }
                className="px-4 py-2.5 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
              >
                Launch 4h Adaptive Preset
              </button>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-2">
            <div className="text-sm font-semibold text-slate-900">
              01. Explicit Consent &amp; Tray Notice
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">
              Every session stays blocked in pending consent until the monitored workstation user reviews duration, retention, and window tracking terms.
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-2">
            <div className="text-sm font-semibold text-slate-900">
              02. Dual-Mode Bandwidth Guardrails
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">
              Choose 5–15 FPS Adaptive WebM streaming or Event-Driven Delta Keyframes that keep 4-hour recordings well under 500 MB.
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-2">
            <div className="text-sm font-semibold text-slate-900">
              03. 4-Hour Endurance &amp; Auto-Stop
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">
              Alerts both Host and Agent at 15m and 5m remaining, buffers frames during brief disconnects, and finalizes automatically at the cap.
            </p>
          </div>
        </div>
      </div>
    );
  }

  const remainingSec = telemetry?.remainingSec ?? activeSession.maxDurationMinutes * 60;
  const elapsedSec = telemetry?.elapsedSec ?? 0;
  const isPendingConsent = activeSession.status === 'pending_consent';
  const isPaused = activeSession.status === 'paused';
  const isWarning15 = remainingSec <= 15 * 60 && remainingSec > 5 * 60 && !isPendingConsent;
  const isWarning5 = remainingSec <= 5 * 60 && !isPendingConsent;
  const canAgentControl = role !== 'agent' || activeSession.allowAgentPause;

  return (
    <div className="space-y-6">
      {/* Persistent Visual Recording Indicator Banner (PRD 3.4) */}
      <div
        data-testid="active-recording-indicator"
        className={`rounded-xl border px-5 py-3.5 flex flex-wrap items-center justify-between gap-4 ${
          isPendingConsent
            ? 'bg-amber-50 border-amber-200 text-amber-950'
            : isWarning5
              ? 'bg-red-50 border-red-300 text-red-950'
              : isPaused
                ? 'bg-amber-50 border-amber-200 text-amber-950'
                : 'bg-slate-900 border-slate-800 text-white'
        }`}
      >
        <div className="flex items-center gap-3 min-w-0">
          {isPendingConsent ? (
            <Shield className="w-5 h-5 text-amber-600 shrink-0" />
          ) : isWarning5 ? (
            <AlertTriangle className="w-5 h-5 text-red-600 shrink-0" />
          ) : isPaused ? (
            <Pause className="w-5 h-5 text-amber-600 shrink-0" />
          ) : (
            <span className="inline-flex items-center gap-1.5 text-xs font-mono font-semibold text-emerald-400 shrink-0">
              <span className="w-2 h-2 rounded-full bg-emerald-400" />
              REC ACTIVE
            </span>
          )}
          <div className="min-w-0">
            <div className="text-sm font-semibold truncate">
              {activeSession.title}
            </div>
            <div
              className={`text-xs font-mono ${
                isPendingConsent || isPaused || isWarning5
                  ? 'text-slate-700'
                  : 'text-slate-300'
              }`}
            >
              {isPendingConsent
                ? 'Awaiting explicit opt-in consent from monitored workstation'
                : isPaused
                  ? `Paused · ${formatDuration(remainingSec)} remaining until cap`
                  : isWarning5
                    ? `Final 5-minute notice · Auto-stop in ${formatDuration(remainingSec)}`
                    : isWarning15
                      ? `15-minute notice · ${formatDuration(remainingSec)} remaining`
                      : `Visible indicator active · ${formatDuration(remainingSec)} remaining`}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {isPendingConsent ? (
            <button
              type="button"
              onClick={onOpenConsent}
              className="px-4 py-2 text-xs font-medium text-white bg-emerald-600 rounded-lg hover:bg-emerald-700 transition-colors whitespace-nowrap shrink-0"
            >
              Review Consent Prompt
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={onAddBookmark}
                className={`px-3 py-2 text-xs font-medium rounded-lg border transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                  isPaused || isWarning5
                    ? 'bg-white border-slate-300 text-slate-800 hover:bg-slate-50'
                    : 'bg-slate-800 border-slate-700 text-slate-100 hover:bg-slate-700'
                }`}
              >
                <BookmarkPlus className="w-3.5 h-3.5" />
                Bookmark
              </button>
              {canAgentControl && (
                <button
                  type="button"
                  onClick={onPauseResume}
                  className={`px-3.5 py-2 text-xs font-medium rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                    isPaused
                      ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                      : 'bg-amber-600 text-white hover:bg-amber-700'
                  }`}
                >
                  {isPaused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
                  {isPaused ? 'Resume Capture' : 'Pause Capture'}
                </button>
              )}
              <button
                type="button"
                onClick={onStopSession}
                className="px-3.5 py-2 text-xs font-medium text-white bg-red-600 rounded-lg hover:bg-red-700 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <Square className="w-3.5 h-3.5" />
                End Session
              </button>
            </>
          )}
        </div>
      </div>

      {/* Shareable Remote Participant Link */}
      {shareUrl && (
        <div className="bg-white border border-slate-200 rounded-xl px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <Link2 className="w-4 h-4 text-sky-600 shrink-0" />
            <div className="min-w-0">
              <div className="text-xs font-semibold text-slate-900">
                Shareable Participant Screen-Share Link
              </div>
              <div className="text-[11px] text-slate-500">
                Send this link to a remote participant (or open in a standalone browser tab) to capture their OS screen.
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 flex-1 sm:flex-initial justify-end min-w-0">
            <input
              type="text"
              readOnly
              aria-label="Shareable participant invite URL"
              value={shareUrl}
              onClick={(e) => (e.target as HTMLInputElement).select()}
              className="px-3 py-1.5 text-xs font-mono text-slate-700 bg-slate-50 border border-slate-200 rounded-lg w-full sm:w-72 truncate"
            />
            <button
              type="button"
              onClick={() => void handleCopyShareLink()}
              className="px-3 py-1.5 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              {copiedLink ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedLink ? 'Copied' : 'Copy Link'}
            </button>
            <a
              href={shareUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="px-3 py-1.5 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              Open in New Tab
            </a>
          </div>
        </div>
      )}

      {/* Main 2-column Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Live Viewport */}
        <div className="lg:col-span-8 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
            <div className="flex items-center gap-2 font-medium text-slate-900">
              <Monitor className="w-4 h-4 text-slate-500" />
              <span>
                {role === 'host'
                  ? 'Live Relay Feed (Reviewer View)'
                  : 'Local Agent Capture Preview'}
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-mono text-slate-500">{activeSession.agentDeviceName}</span>
            </div>
            <div className="flex items-center gap-3 font-mono">
              <span className="inline-flex items-center gap-1 text-emerald-700">
                <Wifi className="w-3.5 h-3.5" />
                {telemetry?.reconnecting ? 'Reconnecting...' : 'TLS 1.3 Relay'}
              </span>
              <span aria-hidden="true">·</span>
              <span>{telemetry?.viewerCount ?? 1} viewer</span>
            </div>
          </div>

          <div className="aspect-video bg-slate-950 relative flex items-center justify-center">
            {isPendingConsent ? (
              <div className="text-center px-6 space-y-3 max-w-md">
                <Shield className="w-8 h-8 text-amber-400 mx-auto" />
                <div className="text-sm font-medium text-white">
                  Awaiting participant opt-in consent
                </div>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Share the link above with the remote participant so they can grant screen-sharing consent in their browser, or start capture on this device.
                </p>
                <button
                  type="button"
                  onClick={onOpenConsent}
                  className="px-4 py-2 text-xs font-medium text-slate-900 bg-white rounded-lg hover:bg-slate-100 transition-colors"
                >
                  Open Local Consent Dialog
                </button>
              </div>
            ) : isPaused ? (
              <div className="text-center px-6 space-y-2">
                <Pause className="w-8 h-8 text-amber-400 mx-auto" />
                <div className="text-sm font-medium text-white">
                  Privacy Pause Active — Frames Suspended
                </div>
                <div className="text-xs text-slate-400">
                  No screen content is transmitted or recorded while paused.
                </div>
              </div>
            ) : localStream && role === 'agent' ? (
              <video
                ref={videoRef}
                muted
                playsInline
                className="w-full h-full object-contain"
              />
            ) : telemetry?.latestFrameDataUrl ? (
              <img
                src={telemetry.latestFrameDataUrl}
                alt={`Live screen feed from ${activeSession.agentDeviceName}`}
                className="w-full h-full object-contain"
              />
            ) : localStream ? (
              <video
                ref={videoRef}
                muted
                playsInline
                className="w-full h-full object-contain"
              />
            ) : (
              <div className="text-xs font-mono text-slate-400">
                Waiting for initial keyframe from workstation...
              </div>
            )}
          </div>

          <div className="px-5 py-3 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600">
            <div className="truncate max-w-md">
              Active Window:{' '}
              <span className="font-mono text-slate-900">
                {activeSession.windowTitleTracking
                  ? telemetry?.activeApp || 'Initializing...'
                  : 'Redacted by privacy policy'}
              </span>
            </div>
            <div className="font-mono">
              Visual Diff: {(telemetry?.diffPct ?? 0).toFixed(1)}% · AES-256 Encrypted
            </div>
          </div>
        </div>

        {/* Telemetry & Markers Sidebar */}
        <div className="lg:col-span-4 space-y-6">
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900">Session Clock &amp; Budget</h3>
              <Clock className="w-4 h-4 text-slate-400" />
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <div className="text-xs text-slate-500">Elapsed Active</div>
                <div className="text-lg font-mono font-semibold text-slate-900 mt-0.5">
                  {formatDuration(elapsedSec)}
                </div>
              </div>
              <div>
                <div className="text-xs text-slate-500">Auto-Stop In</div>
                <div
                  className={`text-lg font-mono font-semibold mt-0.5 ${
                    isWarning5 ? 'text-red-600' : isWarning15 ? 'text-amber-600' : 'text-slate-900'
                  }`}
                >
                  {formatDuration(remainingSec)}
                </div>
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
                <div
                  className="h-full bg-sky-600 transition-all duration-300"
                  style={{
                    width: `${Math.min(
                      100,
                      Math.round((elapsedSec / (activeSession.maxDurationMinutes * 60)) * 100)
                    )}%`,
                  }}
                />
              </div>
              <div className="flex justify-between text-[11px] font-mono text-slate-500">
                <span>0m</span>
                <span>15m / 5m alerts</span>
                <span>{activeSession.maxDurationMinutes}m cap</span>
              </div>
            </div>

            <div className="pt-3 border-t border-slate-200 grid grid-cols-2 gap-3 text-xs">
              <div>
                <div className="text-slate-500">Frames Indexed</div>
                <div className="font-mono font-semibold text-slate-900 mt-0.5">
                  {telemetry?.frameCount ?? activeSession.frameCount}
                </div>
              </div>
              <div>
                <div className="text-slate-500">Stored Size</div>
                <div className="font-mono font-semibold text-slate-900 mt-0.5">
                  {formatBytes(telemetry?.bytesSent ?? activeSession.actualBytes)} /{' '}
                  {activeSession.estimatedStorageMb} MB
                </div>
              </div>
              <div>
                <div className="text-slate-500">Capture Mode</div>
                <div className="font-mono text-slate-900 mt-0.5">
                  {activeSession.captureMode === 'adaptive_video' ? 'Adaptive' : 'Delta'} · {activeSession.targetFps} FPS
                </div>
              </div>
              <div>
                <div className="text-slate-500">Buffer Queue</div>
                <div className="font-mono text-slate-900 mt-0.5">
                  {telemetry?.bufferQueued ?? 0} pending
                </div>
              </div>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900">Session Event Markers</h3>
              <span className="text-xs font-mono text-slate-500">{markers.length} events</span>
            </div>

            {markers.length === 0 ? (
              <p className="text-xs text-slate-500 py-4">
                Markers for start, pause, resume, window changes, and warnings appear here.
              </p>
            ) : (
              <ul className="divide-y divide-slate-100 max-h-64 overflow-y-auto">
                {[...markers].reverse().map((m) => (
                  <li key={m.id} className="py-2.5 text-xs space-y-0.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-slate-900">{m.type}</span>
                      <span className="font-mono text-slate-500">
                        T+{formatDuration(m.offsetSec)}
                      </span>
                    </div>
                    <div className="text-slate-600">{m.label}</div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
