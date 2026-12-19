import { ShieldCheck, AlertTriangle, Eye, Clock, Lock } from 'lucide-react';
import type { MonitoringSession } from '../types/monitor';

interface ConsentDialogProps {
  session: MonitoringSession;
  errorMessage?: string | null;
  onAccept: (overrideSource?: 'display' | 'test_workstation') => void;
  onDecline: () => void;
}

export function ConsentDialog({
  session,
  errorMessage,
  onAccept,
  onDecline,
}: ConsentDialogProps) {
  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-[2px] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="consent-dialog-title"
    >
      <div className="bg-white border border-slate-200 rounded-xl w-full max-w-xl overflow-hidden">
        <div className="px-6 py-4 bg-slate-900 text-white flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="w-5 h-5 text-sky-400 shrink-0" />
            <h2 id="consent-dialog-title" className="text-base font-semibold">
              Explicit Screen Capture Opt-In Required
            </h2>
          </div>
          <span className="text-xs font-mono text-slate-300">
            {session.agentDeviceName}
          </span>
        </div>

        <div className="p-6 space-y-5">
          <p className="text-sm text-slate-700 leading-relaxed">
            <strong className="font-semibold text-slate-900">{session.hostName}</strong> is requesting
            permission to start a time-bounded screen monitoring session for{' '}
            <strong className="font-semibold text-slate-900">{session.title}</strong>.
            No video or keyframes are captured until you explicitly consent below.
          </p>

          <div className="border border-slate-200 rounded-lg divide-y divide-slate-200 text-sm">
            <div className="px-4 py-3 flex items-center justify-between gap-4">
              <span className="text-slate-500 flex items-center gap-2">
                <Clock className="w-4 h-4 text-slate-400" />
                Session Auto-Stop Limit
              </span>
              <span className="font-mono font-medium text-slate-900">
                {session.maxDurationMinutes} min (warnings at 15m &amp; 5m left)
              </span>
            </div>
            <div className="px-4 py-3 flex items-center justify-between gap-4">
              <span className="text-slate-500 flex items-center gap-2">
                <Eye className="w-4 h-4 text-slate-400" />
                Capture Profile
              </span>
              <span className="font-mono font-medium text-slate-900">
                {session.captureMode === 'adaptive_video' ? 'Adaptive Video' : 'Delta Keyframes'} · {session.targetFps} FPS · {session.resolution}
              </span>
            </div>
            <div className="px-4 py-3 flex items-center justify-between gap-4">
              <span className="text-slate-500 flex items-center gap-2">
                <Lock className="w-4 h-4 text-slate-400" />
                Security &amp; Retention
              </span>
              <span className="font-mono font-medium text-slate-900">
                TLS 1.3 / AES-256 · {session.retentionDays}d auto-delete
              </span>
            </div>
          </div>

          <div className="text-xs text-slate-600 space-y-1.5 bg-slate-50 border border-slate-200 rounded-lg p-3.5">
            <div>
              • A persistent recording banner and remaining-time clock will remain visible while active.
            </div>
            <div>
              • Active window titles:{' '}
              <strong className="text-slate-900">
                {session.windowTitleTracking ? 'Recorded in timeline metadata' : 'Disabled / Redacted'}
              </strong>
              .
            </div>
            <div>
              • Privacy Pause:{' '}
              <strong className="text-slate-900">
                {session.allowAgentPause
                  ? 'You may pause capture at any time for breaks or credential entry'
                  : 'Restricted by session policy (you may still end the session)'}
              </strong>
              .
            </div>
          </div>

          {errorMessage && (
            <div className="p-3.5 bg-red-50 border border-red-200 rounded-lg text-xs text-red-800 space-y-2.5">
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
                <span>{errorMessage}</span>
              </div>
              <button
                type="button"
                onClick={() => onAccept('test_workstation')}
                className="px-3 py-1.5 text-xs font-medium text-slate-900 bg-white border border-red-300 rounded-lg hover:bg-red-100/60 transition-colors"
              >
                Use Built-in Test Workstation Feed Instead
              </button>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={onDecline}
              className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
            >
              Decline &amp; Cancel
            </button>
            <button
              type="button"
              onClick={() => onAccept()}
              className="px-4 py-2 text-sm font-medium text-white bg-emerald-600 rounded-lg hover:bg-emerald-700 transition-colors whitespace-nowrap shrink-0"
            >
              I Consent — Start Capture
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
