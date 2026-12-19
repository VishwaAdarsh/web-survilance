import { useEffect, useMemo, useState } from 'react';
import {
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Download,
  Search,
  Film,
  Layers,
} from 'lucide-react';
import { formatBytes, formatDuration } from '../lib/sessionEngine';
import type {
  CapturedFrameMeta,
  MonitoringSession,
  SessionMarker,
} from '../types/monitor';

interface PlaybackViewProps {
  sessions: MonitoringSession[];
  markersBySession: Record<string, SessionMarker[]>;
  selectedSessionId: string;
  onSelectSession: (sessionId: string) => void;
  onExportSession: (session: MonitoringSession) => void;
  onPlaybackOpened: (session: MonitoringSession) => void;
}

export function PlaybackView({
  sessions,
  markersBySession,
  selectedSessionId,
  onSelectSession,
  onExportSession,
  onPlaybackOpened,
}: PlaybackViewProps) {
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'ended' | 'active'>('all');
  const [frames, setFrames] = useState<CapturedFrameMeta[]>([]);
  const [loadingFrames, setLoadingFrames] = useState(false);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playbackSpeed, setPlaybackSpeed] = useState<1 | 2 | 4>(1);
  const [hasWebmVideo, setHasWebmVideo] = useState(false);
  const [playerMode, setPlayerMode] = useState<'keyframes' | 'video'>('keyframes');

  const filteredSessions = useMemo(() => {
    return sessions.filter((s) => {
      const matchesStatus =
        statusFilter === 'all'
          ? true
          : statusFilter === 'ended'
            ? s.status === 'ended'
            : s.status === 'active' || s.status === 'paused';
      const q = searchTerm.trim().toLowerCase();
      const matchesQuery =
        !q ||
        s.title.toLowerCase().includes(q) ||
        s.agentDeviceName.toLowerCase().includes(q) ||
        s.hostName.toLowerCase().includes(q);
      return matchesStatus && matchesQuery;
    });
  }, [sessions, statusFilter, searchTerm]);

  const activeSession =
    sessions.find((s) => s.id === selectedSessionId) || filteredSessions[0] || null;

  useEffect(() => {
    if (!activeSession) {
      setFrames([]);
      return;
    }

    let cancelled = false;
    setLoadingFrames(true);
    setIsPlaying(false);
    setCurrentIndex(0);
    setPlayerMode('keyframes');

    fetch(`/api/sessions/${activeSession.id}/frames`)
      .then((res) => res.json())
      .then((data: { frames?: CapturedFrameMeta[]; hasVideoRecording?: boolean }) => {
        if (!cancelled) {
          setFrames(data.frames || []);
          setHasWebmVideo(Boolean(data.hasVideoRecording));
          setLoadingFrames(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setFrames([]);
          setHasWebmVideo(false);
          setLoadingFrames(false);
        }
      });

    onPlaybackOpened(activeSession);

    return () => {
      cancelled = true;
    };
  }, [activeSession?.id]);

  useEffect(() => {
    if (!isPlaying || frames.length <= 1) return;
    const interval = window.setInterval(() => {
      setCurrentIndex((prev) => {
        if (prev + 1 >= frames.length) {
          setIsPlaying(false);
          return prev;
        }
        return prev + 1;
      });
    }, Math.round(1100 / playbackSpeed));
    return () => window.clearInterval(interval);
  }, [isPlaying, frames.length, playbackSpeed]);

  const sessionMarkers = activeSession ? markersBySession[activeSession.id] || [] : [];
  const currentFrame = frames[currentIndex] || null;
  const maxOffsetSec = useMemo(() => {
    const lastFrameSec = frames.length > 0 ? frames[frames.length - 1].offsetSec : 0;
    const lastMarkerSec =
      sessionMarkers.length > 0 ? sessionMarkers[sessionMarkers.length - 1].offsetSec : 0;
    return Math.max(1, lastFrameSec, lastMarkerSec, activeSession?.elapsedSec ?? 0);
  }, [frames, sessionMarkers, activeSession]);

  const jumpToOffset = (offsetSec: number) => {
    if (frames.length === 0) return;
    let bestIdx = 0;
    let bestDelta = Infinity;
    frames.forEach((f, idx) => {
      const d = Math.abs(f.offsetSec - offsetSec);
      if (d < bestDelta) {
        bestDelta = d;
        bestIdx = idx;
      }
    });
    setCurrentIndex(bestIdx);
    setIsPlaying(false);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">
            Recordings &amp; Timeline Playback
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Scrub indexed keyframes, inspect window focus transitions, and export compliance bundles
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              aria-label="Search recorded sessions"
              placeholder="Search sessions or devices..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-sky-600 w-56"
            />
          </div>
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
            {(['all', 'ended', 'active'] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setStatusFilter(tab)}
                className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  statusFilter === tab
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {tab === 'all' ? 'All' : tab === 'ended' ? 'Completed' : 'Live'}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Session Archive Selector */}
        <div className="lg:col-span-4 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 text-xs font-semibold text-slate-700">
            Recorded Sessions ({filteredSessions.length})
          </div>
          {filteredSessions.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500">
              No sessions match the current search filter.
            </div>
          ) : (
            <ul className="divide-y divide-slate-100 max-h-[540px] overflow-y-auto">
              {filteredSessions.map((sess) => {
                const isSelected = activeSession?.id === sess.id;
                return (
                  <li key={sess.id}>
                    <button
                      type="button"
                      onClick={() => onSelectSession(sess.id)}
                      className={`w-full text-left px-4 py-3.5 transition-colors ${
                        isSelected ? 'bg-sky-50/80' : 'hover:bg-slate-50'
                      }`}
                    >
                      <div className="text-sm font-medium text-slate-900 line-clamp-1">
                        {sess.title}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500 mt-1 font-mono">
                        <span>{sess.agentDeviceName}</span>
                        <span aria-hidden="true">·</span>
                        <span>
                          {sess.captureMode === 'adaptive_video' ? 'Adaptive' : 'Delta'}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{formatBytes(sess.actualBytes)}</span>
                      </div>
                      <div className="flex items-center justify-between text-[11px] text-slate-500 mt-1.5">
                        <span>{sess.hostName}</span>
                        <span
                          className={
                            sess.status === 'ended' ? 'text-slate-600' : 'text-emerald-700 font-medium'
                          }
                        >
                          {sess.status === 'ended' ? 'Sealed' : 'Active'} · {sess.retentionDays}d
                        </span>
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* Scrubbable Player */}
        <div className="lg:col-span-8 space-y-5">
          {!activeSession ? (
            <div className="bg-white border border-slate-200 rounded-xl p-10 text-center text-sm text-slate-500">
              Select a recorded session to review its timeline and export compliance logs.
            </div>
          ) : (
            <>
              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0">
                    <h2 className="text-sm font-semibold text-slate-900 truncate">
                      {activeSession.title}
                    </h2>
                    <div className="text-xs text-slate-500 font-mono mt-0.5">
                      {activeSession.agentDeviceName} · {activeSession.resolution} ·{' '}
                      {activeSession.targetFps} FPS · {activeSession.retentionDays}d retention
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {hasWebmVideo && (
                      <div className="flex items-center gap-1 p-0.5 bg-slate-100 rounded-lg">
                        <button
                          type="button"
                          onClick={() => setPlayerMode('keyframes')}
                          className={`px-2.5 py-1 text-xs rounded-md inline-flex items-center gap-1 whitespace-nowrap ${
                            playerMode === 'keyframes'
                              ? 'bg-white text-slate-900 shadow-sm'
                              : 'text-slate-600'
                          }`}
                        >
                          <Layers className="w-3 h-3" />
                          Keyframes
                        </button>
                        <button
                          type="button"
                          onClick={() => setPlayerMode('video')}
                          className={`px-2.5 py-1 text-xs rounded-md inline-flex items-center gap-1 whitespace-nowrap ${
                            playerMode === 'video'
                              ? 'bg-white text-slate-900 shadow-sm'
                              : 'text-slate-600'
                          }`}
                        >
                          <Film className="w-3 h-3" />
                          WebM Stream
                        </button>
                      </div>
                    )}
                    <button
                      type="button"
                      onClick={() => onExportSession(activeSession)}
                      className="px-3.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                    >
                      <Download className="w-3.5 h-3.5" />
                      Export Session Log
                    </button>
                  </div>
                </div>

                {/* Viewport */}
                <div className="aspect-video bg-slate-950 flex items-center justify-center">
                  {playerMode === 'video' && hasWebmVideo ? (
                    <video
                      src={`/api/sessions/${activeSession.id}/recording`}
                      controls
                      className="w-full h-full object-contain"
                    />
                  ) : loadingFrames ? (
                    <div className="text-xs font-mono text-slate-400">
                      Loading indexed keyframes...
                    </div>
                  ) : currentFrame ? (
                    <img
                      src={currentFrame.imageUrl}
                      alt={`Keyframe at T+${formatDuration(currentFrame.offsetSec)}`}
                      className="w-full h-full object-contain"
                    />
                  ) : (
                    <div className="text-xs font-mono text-slate-400">
                      No keyframes recorded in this session yet.
                    </div>
                  )}
                </div>

                {/* Scrubber & Controls */}
                <div className="p-4 space-y-3 border-t border-slate-200 bg-slate-50">
                  <div className="relative">
                    <input
                      type="range"
                      aria-label="Timeline frame scrubber"
                      min={0}
                      max={Math.max(0, frames.length - 1)}
                      value={currentIndex}
                      onChange={(e) => {
                        setCurrentIndex(Number(e.target.value));
                        setIsPlaying(false);
                      }}
                      disabled={frames.length <= 1}
                      className="w-full accent-sky-600"
                    />
                    {sessionMarkers.length > 0 && (
                      <div className="relative h-2 mt-1">
                        {sessionMarkers.map((m) => {
                          const leftPct = Math.min(98, Math.max(0, (m.offsetSec / maxOffsetSec) * 100));
                          const pinColor =
                            m.type === 'pause' || m.type === 'warning_15m'
                              ? 'bg-amber-500'
                              : m.type === 'warning_5m' || m.type === 'stop'
                                ? 'bg-red-500'
                                : 'bg-sky-600';
                          return (
                            <button
                              key={m.id}
                              type="button"
                              onClick={() => jumpToOffset(m.offsetSec)}
                              title={`${m.type} at T+${formatDuration(m.offsetSec)}`}
                              aria-label={`Jump to ${m.type} at ${formatDuration(m.offsetSec)}`}
                              style={{ left: `${leftPct}%` }}
                              className={`absolute top-0 w-2 h-2 rounded-full -translate-x-1/2 ${pinColor} hover:scale-125 transition-transform`}
                            />
                          );
                        })}
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        aria-label="Previous keyframe"
                        onClick={() => setCurrentIndex((i) => Math.max(0, i - 1))}
                        disabled={currentIndex === 0}
                        className="p-2 text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-100 disabled:opacity-40"
                      >
                        <SkipBack className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setIsPlaying((p) => !p)}
                        disabled={frames.length <= 1}
                        className="px-3.5 py-2 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-40 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                      >
                        {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                        {isPlaying ? 'Pause' : 'Play Timeline'}
                      </button>
                      <button
                        type="button"
                        aria-label="Next keyframe"
                        onClick={() => setCurrentIndex((i) => Math.min(frames.length - 1, i + 1))}
                        disabled={currentIndex >= frames.length - 1}
                        className="p-2 text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-100 disabled:opacity-40"
                      >
                        <SkipForward className="w-3.5 h-3.5" />
                      </button>
                      <select
                        aria-label="Playback speed"
                        value={playbackSpeed}
                        onChange={(e) => setPlaybackSpeed(Number(e.target.value) as 1 | 2 | 4)}
                        className="px-2.5 py-1.5 text-xs font-mono border border-slate-200 rounded-lg bg-white"
                      >
                        <option value={1}>1x</option>
                        <option value={2}>2x</option>
                        <option value={4}>4x</option>
                      </select>
                    </div>

                    <div className="text-xs font-mono text-slate-700">
                      {currentFrame ? (
                        <>
                          Frame {currentIndex + 1}/{frames.length} · T+
                          {formatDuration(currentFrame.offsetSec)} · Delta {currentFrame.diffPct.toFixed(1)}%
                        </>
                      ) : (
                        '0 frames'
                      )}
                    </div>
                  </div>

                  {currentFrame && (
                    <div className="text-xs text-slate-600 pt-1 border-t border-slate-200 flex flex-wrap justify-between gap-2">
                      <span>
                        Window Focus:{' '}
                        <strong className="font-mono text-slate-900">{currentFrame.activeApp}</strong>
                      </span>
                      <span className="font-mono text-slate-500">
                        Marker: {currentFrame.markerType}
                      </span>
                    </div>
                  )}
                </div>
              </div>

              {/* Jumpable Session Markers Table */}
              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="px-5 py-3 border-b border-slate-200 text-xs font-semibold text-slate-700">
                  Indexed Timeline Markers ({sessionMarkers.length})
                </div>
                {sessionMarkers.length === 0 ? (
                  <div className="p-5 text-xs text-slate-500">
                    No markers recorded for this session.
                  </div>
                ) : (
                  <div className="divide-y divide-slate-100 max-h-56 overflow-y-auto">
                    {sessionMarkers.map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => jumpToOffset(m.offsetSec)}
                        className="w-full text-left px-5 py-2.5 hover:bg-slate-50 transition-colors flex items-center justify-between gap-4 text-xs"
                      >
                        <div className="min-w-0 flex items-center gap-2.5">
                          <span className="font-mono font-semibold text-slate-900 shrink-0">
                            {m.type}
                          </span>
                          <span className="text-slate-600 truncate">{m.label}</span>
                        </div>
                        <span className="font-mono text-sky-700 shrink-0">
                          Jump T+{formatDuration(m.offsetSec)}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
