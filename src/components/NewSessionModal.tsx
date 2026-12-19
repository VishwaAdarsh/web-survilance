import { useState } from 'react';
import { X, ShieldAlert, HardDrive, Cpu } from 'lucide-react';
import {
  clampFps,
  clampSessionDurationMinutes,
  estimateSessionBudget,
  validateSessionConfig,
} from '../lib/sessionEngine';
import type {
  CaptureMode,
  CaptureResolution,
  WorkspacePolicy,
} from '../types/monitor';

export interface NewSessionInput {
  title: string;
  agentDeviceName: string;
  captureMode: CaptureMode;
  targetFps: number;
  resolution: CaptureResolution;
  maxDurationMinutes: number;
  retentionDays: 7 | 30 | 90;
  windowTitleTracking: boolean;
  allowAgentPause: boolean;
  sourceType: 'display' | 'test_workstation';
}

interface NewSessionModalProps {
  policy: WorkspacePolicy;
  onClose: () => void;
  onCreate: (input: NewSessionInput) => void;
}

export function NewSessionModal({ policy, onClose, onCreate }: NewSessionModalProps) {
  const [title, setTitle] = useState('Staging QA Troubleshooting Observation');
  const [agentDeviceName, setAgentDeviceName] = useState('WS-DEV-WORKSTATION-01');
  const [captureMode, setCaptureMode] = useState<CaptureMode>(policy.defaultCaptureMode);
  const [targetFps, setTargetFps] = useState<number>(policy.defaultFps);
  const [resolution, setResolution] = useState<CaptureResolution>('720p');
  const [maxDurationMinutes, setMaxDurationMinutes] = useState<number>(
    Math.min(180, policy.maxSessionMinutes)
  );
  const [retentionDays, setRetentionDays] = useState<7 | 30 | 90>(policy.defaultRetentionDays);
  const [windowTitleTracking, setWindowTitleTracking] = useState<boolean>(
    policy.requireWindowTitleConsent
  );
  const [allowAgentPause, setAllowAgentPause] = useState<boolean>(policy.allowAgentPause);
  const [sourceType, setSourceType] = useState<'display' | 'test_workstation'>('display');
  const [errors, setErrors] = useState<Record<string, string>>({});

  const budget = estimateSessionBudget({
    captureMode,
    targetFps,
    resolution,
    durationMinutes: maxDurationMinutes,
  });

  const handleModeChange = (nextMode: CaptureMode) => {
    setCaptureMode(nextMode);
    setTargetFps(nextMode === 'adaptive_video' ? 10 : 2);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const validation = validateSessionConfig({
      title,
      agentDeviceName,
      maxDurationMinutes,
      targetFps,
      captureMode,
      retentionDays,
    });
    if (!validation.valid) {
      setErrors(validation.errors);
      return;
    }
    setErrors({});
    onCreate({
      title: title.trim(),
      agentDeviceName: agentDeviceName.trim(),
      captureMode,
      targetFps: clampFps(targetFps, captureMode),
      resolution,
      maxDurationMinutes: clampSessionDurationMinutes(maxDurationMinutes),
      retentionDays,
      windowTitleTracking,
      allowAgentPause,
      sourceType,
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-[2px] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="new-session-title"
    >
      <div className="bg-white border border-slate-200 rounded-xl w-full max-w-2xl max-h-[92vh] overflow-y-auto">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200">
          <div>
            <h2 id="new-session-title" className="text-lg font-semibold text-slate-900">
              Configure Capture Session
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Hard 4-hour duration cap · Explicit participant opt-in required before capture
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close session configuration"
            className="p-2 text-slate-500 hover:text-slate-900 rounded-lg hover:bg-slate-100 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-5">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label htmlFor="session-title-input" className="block text-xs font-medium text-slate-700 mb-1.5">
                Session Title
              </label>
              <input
                id="session-title-input"
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                maxLength={140}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-sky-600"
              />
              {errors.title && (
                <p className="text-xs text-red-600 mt-1">{errors.title}</p>
              )}
            </div>

            <div>
              <label htmlFor="device-name-input" className="block text-xs font-medium text-slate-700 mb-1.5">
                Monitored Workstation ID
              </label>
              <input
                id="device-name-input"
                type="text"
                value={agentDeviceName}
                onChange={(e) => setAgentDeviceName(e.target.value)}
                maxLength={100}
                className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-sky-600"
              />
              {errors.agentDeviceName && (
                <p className="text-xs text-red-600 mt-1">{errors.agentDeviceName}</p>
              )}
            </div>
          </div>

          <div>
            <span className="block text-xs font-medium text-slate-700 mb-1.5">
              Duration Window ({maxDurationMinutes} min · {(maxDurationMinutes / 60).toFixed(2)} hrs)
            </span>
            <div className="flex flex-wrap items-center gap-2 mb-2">
              {[15, 60, 120, 180, 240].map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setMaxDurationMinutes(preset)}
                  className={`px-3 py-1.5 text-xs font-mono rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
                    maxDurationMinutes === preset
                      ? 'bg-slate-900 text-white border-slate-900'
                      : 'bg-white text-slate-700 border-slate-200 hover:border-slate-300'
                  }`}
                >
                  {preset >= 60 ? `${preset / 60}h (${preset}m)` : `${preset}m`}
                </button>
              ))}
            </div>
            <input
              aria-label="Session duration in minutes"
              type="range"
              min={15}
              max={240}
              step={15}
              value={maxDurationMinutes}
              onChange={(e) => setMaxDurationMinutes(Number(e.target.value))}
              className="w-full accent-sky-600"
            />
            {errors.maxDurationMinutes && (
              <p className="text-xs text-red-600 mt-1">{errors.maxDurationMinutes}</p>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <span className="block text-xs font-medium text-slate-700 mb-1.5">
                Capture Pipeline Mode
              </span>
              <div className="grid grid-cols-1 gap-2">
                <button
                  type="button"
                  onClick={() => handleModeChange('delta_keyframes')}
                  className={`text-left px-3.5 py-2.5 rounded-lg border transition-colors ${
                    captureMode === 'delta_keyframes'
                      ? 'border-sky-600 bg-sky-50/60 text-slate-900'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <div className="text-xs font-semibold">Delta Keyframes + Snapshots</div>
                  <div className="text-xs text-slate-500 mt-0.5">
                    Baseline every 5s + visual diff frames · &lt;500 MB / 4h
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => handleModeChange('adaptive_video')}
                  className={`text-left px-3.5 py-2.5 rounded-lg border transition-colors ${
                    captureMode === 'adaptive_video'
                      ? 'border-sky-600 bg-sky-50/60 text-slate-900'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <div className="text-xs font-semibold">Adaptive Video Stream (VP9/WebM)</div>
                  <div className="text-xs text-slate-500 mt-0.5">
                    Continuous 5–15 FPS live stream + chunked recording
                  </div>
                </button>
              </div>
            </div>

            <div className="space-y-3">
              <div>
                <label htmlFor="fps-select" className="block text-xs font-medium text-slate-700 mb-1.5">
                  Target Frame Rate
                </label>
                <select
                  id="fps-select"
                  value={targetFps}
                  onChange={(e) => setTargetFps(Number(e.target.value))}
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-sky-600"
                >
                  {captureMode === 'delta_keyframes' ? (
                    <>
                      <option value={1}>1 FPS (Ultra-low bandwidth)</option>
                      <option value={2}>2 FPS (Balanced delta polling)</option>
                      <option value={5}>5 FPS (High-precision diff)</option>
                    </>
                  ) : (
                    <>
                      <option value={5}>5 FPS (Low bandwidth stream)</option>
                      <option value={10}>10 FPS (Standard QA &amp; Troubleshooting)</option>
                      <option value={15}>15 FPS (High-motion UI capture)</option>
                    </>
                  )}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="resolution-select" className="block text-xs font-medium text-slate-700 mb-1.5">
                    Resolution
                  </label>
                  <select
                    id="resolution-select"
                    value={resolution}
                    onChange={(e) => setResolution(e.target.value as CaptureResolution)}
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-sky-600"
                  >
                    <option value="720p">720p</option>
                    <option value="1080p">1080p</option>
                  </select>
                </div>

                <div>
                  <label htmlFor="retention-select" className="block text-xs font-medium text-slate-700 mb-1.5">
                    Auto-Delete Retention
                  </label>
                  <select
                    id="retention-select"
                    value={retentionDays}
                    onChange={(e) => setRetentionDays(Number(e.target.value) as 7 | 30 | 90)}
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-sky-600"
                  >
                    <option value={7}>7 days</option>
                    <option value={30}>30 days</option>
                    <option value={90}>90 days</option>
                  </select>
                </div>
              </div>
            </div>
          </div>

          <div>
            <label htmlFor="source-select" className="block text-xs font-medium text-slate-700 mb-1.5">
              Monitored Display Source
            </label>
            <select
              id="source-select"
              value={sourceType}
              onChange={(e) => setSourceType(e.target.value as 'display' | 'test_workstation')}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-sky-600"
            >
              <option value="display">OS Display / Window Picker (getDisplayMedia)</option>
              <option value="test_workstation">Built-in Test Workstation Feed (Sandboxed / No OS Picker)</option>
            </select>
          </div>

          <div className="flex flex-wrap gap-6 pt-1">
            <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={windowTitleTracking}
                onChange={(e) => setWindowTitleTracking(e.target.checked)}
                className="rounded border-slate-300 text-sky-600 focus:ring-sky-600"
              />
              <span>Index active application / window titles</span>
            </label>
            <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={allowAgentPause}
                onChange={(e) => setAllowAgentPause(e.target.checked)}
                className="rounded border-slate-300 text-sky-600 focus:ring-sky-600"
              />
              <span>Permit agent privacy pause during breaks or credentials</span>
            </label>
          </div>

          {/* Storage & Resource Guardrail Preview */}
          <div className="bg-slate-50 border border-slate-200 rounded-lg p-4">
            <div className="flex items-center justify-between mb-3">
              <span className="text-xs font-semibold text-slate-800">
                Pre-Session Storage &amp; Overhead Estimate
              </span>
              <span
                className={`text-xs font-medium ${
                  budget.guardrailLevel === 'optimal'
                    ? 'text-emerald-700'
                    : budget.guardrailLevel === 'moderate'
                      ? 'text-amber-700'
                      : 'text-red-700'
                }`}
              >
                {budget.guardrailLevel === 'optimal'
                  ? 'Optimal Budget'
                  : budget.guardrailLevel === 'moderate'
                    ? 'Moderate Bandwidth'
                    : 'High Storage Usage'}
              </span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
              <div>
                <div className="text-slate-500 flex items-center gap-1.5">
                  <HardDrive className="w-3.5 h-3.5" />
                  <span>Est. Storage</span>
                </div>
                <div className="font-mono font-semibold text-slate-900 mt-1">
                  {budget.estimatedMb >= 1024 ? `${budget.estimatedGb} GB` : `${budget.estimatedMb} MB`}
                </div>
              </div>
              <div>
                <div className="text-slate-500">Avg Bitrate</div>
                <div className="font-mono font-semibold text-slate-900 mt-1">
                  {budget.avgBitrateKbps} kbps
                </div>
              </div>
              <div>
                <div className="text-slate-500 flex items-center gap-1.5">
                  <Cpu className="w-3.5 h-3.5" />
                  <span>Est. CPU Load</span>
                </div>
                <div className="font-mono font-semibold text-slate-900 mt-1">
                  {budget.cpuOverheadPct}%
                </div>
              </div>
              <div>
                <div className="text-slate-500">Agent RAM Cap</div>
                <div className="font-mono font-semibold text-slate-900 mt-1">
                  {budget.ramFootprintMb} MB / 250 MB
                </div>
              </div>
            </div>
          </div>

          <div className="flex items-center justify-between pt-2 border-t border-slate-200">
            <div className="flex items-center gap-2 text-xs text-slate-500">
              <ShieldAlert className="w-4 h-4 text-amber-600 shrink-0" />
              <span>Proceeds to explicit agent opt-in consent prompt</span>
            </div>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 text-sm font-medium text-white bg-sky-600 rounded-lg hover:bg-sky-700 transition-colors whitespace-nowrap shrink-0"
              >
                Request Consent &amp; Prepare
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
