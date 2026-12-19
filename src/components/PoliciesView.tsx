import { useEffect, useState } from 'react';
import { Check, Database, Shield, Trash2 } from 'lucide-react';
import { clampFps, clampSessionDurationMinutes, formatBytes } from '../lib/sessionEngine';
import type { CaptureMode, WorkspacePolicy } from '../types/monitor';

interface PoliciesViewProps {
  policy: WorkspacePolicy;
  onSavePolicy: (next: WorkspacePolicy) => void;
}

interface StorageStatusSnapshot {
  engine: string;
  lakebaseConfigured: boolean;
  lakebaseConnected: boolean;
  lakebaseHost: string;
  connectionError: string | null;
  maxCapacityLabel: string;
  sessionCount: number;
  frameCount: number;
  totalBytes: number;
}

export function PoliciesView({ policy, onSavePolicy }: PoliciesViewProps) {
  const [retentionDays, setRetentionDays] = useState<7 | 30 | 90>(policy.defaultRetentionDays);
  const [maxSessionMinutes, setMaxSessionMinutes] = useState<number>(policy.maxSessionMinutes);
  const [defaultCaptureMode, setDefaultCaptureMode] = useState<CaptureMode>(policy.defaultCaptureMode);
  const [defaultFps, setDefaultFps] = useState<number>(policy.defaultFps);
  const [allowAgentPause, setAllowAgentPause] = useState<boolean>(policy.allowAgentPause);
  const [requireWindowTitleConsent, setRequireWindowTitleConsent] = useState<boolean>(
    policy.requireWindowTitleConsent
  );
  const [savedBanner, setSavedBanner] = useState(false);

  const [storageStatus, setStorageStatus] = useState<StorageStatusSnapshot | null>(null);
  const [purgeNotice, setPurgeNotice] = useState<string | null>(null);
  const [purging, setPurging] = useState(false);

  const fetchStorageStatus = async () => {
    try {
      const res = await fetch('/api/storage/status');
      if (res.ok) {
        const data = (await res.json()) as StorageStatusSnapshot;
        setStorageStatus(data);
      }
    } catch {
      // Ignore offline status error
    }
  };

  useEffect(() => {
    void fetchStorageStatus();
  }, []);

  const handleRunPurge = async () => {
    setPurging(true);
    setPurgeNotice(null);
    try {
      const res = await fetch('/api/storage/purge', { method: 'POST' });
      if (res.ok) {
        const data = (await res.json()) as { purgedCount: number };
        setPurgeNotice(
          data.purgedCount > 0
            ? `Purged ${data.purgedCount} expired session(s) past retention window`
            : 'No expired sessions past retention threshold'
        );
        await fetchStorageStatus();
      }
    } finally {
      setPurging(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const updated: WorkspacePolicy = {
      ...policy,
      defaultRetentionDays: retentionDays,
      maxSessionMinutes: clampSessionDurationMinutes(maxSessionMinutes),
      defaultCaptureMode,
      defaultFps: clampFps(defaultFps, defaultCaptureMode),
      allowAgentPause,
      requireWindowTitleConsent,
      updatedAt: new Date().toISOString(),
    };
    onSavePolicy(updated);
    setSavedBanner(true);
    window.setTimeout(() => setSavedBanner(false), 3000);
  };

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-xl font-semibold text-slate-900">
          Retention Policies &amp; Role Access Control
        </h1>
        <p className="text-xs text-slate-500 mt-0.5">
          Enforce 4-hour hard limits, automatic recording expiration, and consent guardrails across the workspace
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <form
          onSubmit={handleSubmit}
          className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-6 space-y-5"
        >
          <div className="flex items-center justify-between border-b border-slate-200 pb-3">
            <h2 className="text-sm font-semibold text-slate-900">
              Global Session &amp; Retention Policy
            </h2>
            <span className="text-xs font-mono text-slate-500">
              TLS 1.3 · AES-256-GCM
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="policy-retention" className="block text-xs font-medium text-slate-700 mb-1.5">
                Auto-Deletion Retention Window
              </label>
              <select
                id="policy-retention"
                value={retentionDays}
                onChange={(e) => setRetentionDays(Number(e.target.value) as 7 | 30 | 90)}
                className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg bg-white"
              >
                <option value={7}>7 days (Strict privacy)</option>
                <option value={30}>30 days (Standard QA)</option>
                <option value={90}>90 days (Compliance archive)</option>
              </select>
            </div>

            <div>
              <label htmlFor="policy-max-minutes" className="block text-xs font-medium text-slate-700 mb-1.5">
                Max Session Cap (15–240 min)
              </label>
              <input
                id="policy-max-minutes"
                type="number"
                min={15}
                max={240}
                value={maxSessionMinutes}
                onChange={(e) => setMaxSessionMinutes(Number(e.target.value))}
                className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg bg-white"
              />
            </div>

            <div>
              <label htmlFor="policy-mode" className="block text-xs font-medium text-slate-700 mb-1.5">
                Default Capture Mode
              </label>
              <select
                id="policy-mode"
                value={defaultCaptureMode}
                onChange={(e) => {
                  const next = e.target.value as CaptureMode;
                  setDefaultCaptureMode(next);
                  setDefaultFps(next === 'adaptive_video' ? 10 : 2);
                }}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
              >
                <option value="delta_keyframes">Delta Keyframes (&lt;500 MB / 4h)</option>
                <option value="adaptive_video">Adaptive Video Stream (5–15 FPS)</option>
              </select>
            </div>

            <div>
              <label htmlFor="policy-fps" className="block text-xs font-medium text-slate-700 mb-1.5">
                Default Target FPS
              </label>
              <input
                id="policy-fps"
                type="number"
                min={1}
                max={defaultCaptureMode === 'adaptive_video' ? 15 : 5}
                value={defaultFps}
                onChange={(e) => setDefaultFps(Number(e.target.value))}
                className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg bg-white"
              />
            </div>
          </div>

          <div className="space-y-2.5 pt-1">
            <label className="flex items-center gap-2.5 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={allowAgentPause}
                onChange={(e) => setAllowAgentPause(e.target.checked)}
                className="rounded border-slate-300 text-sky-600 focus:ring-sky-600"
              />
              <span>Allow monitored PC users to pause capture for breaks or sensitive windows</span>
            </label>
            <label className="flex items-center gap-2.5 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={requireWindowTitleConsent}
                onChange={(e) => setRequireWindowTitleConsent(e.target.checked)}
                className="rounded border-slate-300 text-sky-600 focus:ring-sky-600"
              />
              <span>Enable active window title indexing by default (disclosed in opt-in prompt)</span>
            </label>
          </div>

          <div className="flex items-center justify-between pt-3 border-t border-slate-200">
            <div className="text-xs text-emerald-700 flex items-center gap-1.5">
              {savedBanner && (
                <>
                  <Check className="w-4 h-4" />
                  <span>Policy saved and logged to audit trail</span>
                </>
              )}
            </div>
            <button
              type="submit"
              className="px-4 py-2 text-sm font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
            >
              Save Workspace Policy
            </button>
          </div>
        </form>

        {/* RBAC Matrix */}
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex items-center gap-2 border-b border-slate-200 pb-3">
            <Shield className="w-4 h-4 text-sky-600" />
            <h2 className="text-sm font-semibold text-slate-900">
              Role-Based Access Matrix
            </h2>
          </div>

          <div className="divide-y divide-slate-100 text-xs">
            <div className="py-3 space-y-1">
              <div className="font-semibold text-slate-900">Session Host / Reviewer</div>
              <p className="text-slate-600">
                Configures 15m–4h sessions, views live WebSocket relay feeds, adds timeline bookmarks, scrubs recorded sessions, and exports audit packages.
              </p>
            </div>
            <div className="py-3 space-y-1">
              <div className="font-semibold text-slate-900">Monitored PC User (Agent Host)</div>
              <p className="text-slate-600">
                Must explicitly accept the opt-in consent dialog before capture begins, sees the persistent recording badge/timer, and can pause or terminate capture.
              </p>
            </div>
            <div className="py-3 space-y-1">
              <div className="font-semibold text-slate-900">System / Workspace Admin</div>
              <p className="text-slate-600">
                Governs retention windows (7 / 30 / 90 days), enforces encryption and pause policies, and audits cross-session access trails.
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* Storage Engine & Lakebase Capacity */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3">
          <div className="flex items-center gap-2">
            <Database className="w-4 h-4 text-sky-600" />
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                Storage Engine &amp; Database Capacity
              </h2>
              <p className="text-xs text-slate-500">
                Supports Databricks Lakebase (PostgreSQL up to 8 TB) via <span className="font-mono">DATABASE_URL</span> or local ring disk + Firebase Firestore
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={purging}
            onClick={() => void handleRunPurge()}
            className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-50"
          >
            <Trash2 className="w-3.5 h-3.5" />
            {purging ? 'Checking Retention...' : 'Run Retention Cleanup'}
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
          <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg space-y-1">
            <div className="text-slate-500">Active Storage Backend</div>
            <div className="font-semibold text-slate-900">
              {storageStatus?.engine || 'Loading...'}
            </div>
            <div className="font-mono text-[11px] text-slate-500 truncate">
              {storageStatus?.lakebaseConnected
                ? `Connected (${storageStatus.lakebaseHost})`
                : 'Set DATABASE_URL secret to enable Lakebase'}
            </div>
          </div>

          <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg space-y-1">
            <div className="text-slate-500">Capacity Ceiling</div>
            <div className="font-semibold text-slate-900">
              {storageStatus?.lakebaseConnected ? 'Up to 8 TB' : '~1–10 GB Local'}
            </div>
            <div className="text-[11px] text-slate-500">
              {storageStatus?.maxCapacityLabel || 'Evaluating capacity...'}
            </div>
          </div>

          <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg space-y-1">
            <div className="text-slate-500">Stored Media Footprint</div>
            <div className="font-mono text-base font-semibold text-slate-900">
              {storageStatus ? formatBytes(storageStatus.totalBytes) : '—'}
            </div>
            <div className="font-mono text-[11px] text-slate-500">
              {storageStatus ? `${storageStatus.frameCount} indexed frames` : '—'}
            </div>
          </div>

          <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg space-y-1">
            <div className="text-slate-500">Active Relay Sessions</div>
            <div className="font-mono text-base font-semibold text-slate-900">
              {storageStatus ? storageStatus.sessionCount : '—'}
            </div>
            <div className="text-[11px] text-slate-500">
              4h Delta &lt;500 MB · 4h Video 1.8–3.6 GB
            </div>
          </div>
        </div>

        {purgeNotice && (
          <div className="text-xs text-slate-700 font-mono pt-1">
            {purgeNotice}
          </div>
        )}
      </div>
    </div>
  );
}
