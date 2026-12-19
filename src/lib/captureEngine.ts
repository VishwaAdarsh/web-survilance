import { calculateFrameVisualDiff, shouldPersistTimelineKeyframe } from './sessionEngine';
import type { CaptureMode, CaptureResolution, MarkerType } from '../types/monitor';

const SIMULATED_APPS = [
  'VS Code — src/services/relay.ts',
  'Terminal — npm run test:endurance',
  'Chromium — Staging API Inspector',
  'Postgres Console — audit_events',
  'System Monitor — Ring Buffer Stats',
];

export interface CaptureEngineCallbacks {
  onFrameCaptured: (frame: {
    dataUrl: string;
    diffPct: number;
    byteSize: number;
    activeApp: string;
    markerType: MarkerType;
    persistToStorage: boolean;
  }) => void;
  onChunkUploaded: (totalBytes: number, pendingChunks: number) => void;
  onStreamEnded: (reason: string) => void;
}

export class ScreenCaptureController {
  private stream: MediaStream | null = null;
  private videoEl: HTMLVideoElement | null = null;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private prevRgba: Uint8ClampedArray | null = null;
  private timerId: number | null = null;
  private simAnimId: number | null = null;
  private simCanvas: HTMLCanvasElement | null = null;
  private mediaRecorder: MediaRecorder | null = null;
  private lastBaselineTime = 0;
  private lastPersistedTime = 0;
  private paused = false;
  private destroyed = false;
  private isSampling = false;
  private tickCount = 0;
  private pendingChunks: string[] = [];
  private flushingChunks = false;

  constructor(
    private sessionId: string,
    private captureMode: CaptureMode,
    private targetFps: number,
    private resolution: CaptureResolution,
    private windowTitleTracking: boolean,
    private callbacks: CaptureEngineCallbacks
  ) {
    this.canvas = document.createElement('canvas');
    const width = resolution === '1080p' ? 1280 : 960;
    const height = resolution === '1080p' ? 720 : 540;
    this.canvas.width = width;
    this.canvas.height = height;
    const context = this.canvas.getContext('2d', { willReadFrequently: true });
    if (!context) {
      throw new Error('Could not initialize 2D capture context');
    }
    this.ctx = context;
  }

  public async start(sourceType: 'display' | 'test_workstation'): Promise<MediaStream> {
    if (sourceType === 'display') {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
        throw new Error('Screen capture API is unavailable in this browser context.');
      }
      const height = this.resolution === '1080p' ? 1080 : 720;
      const width = this.resolution === '1080p' ? 1920 : 1280;
      this.stream = await navigator.mediaDevices.getDisplayMedia({
        video: {
          frameRate: { ideal: this.targetFps, max: 15 },
          width: { ideal: width },
          height: { ideal: height },
        },
        audio: false,
      });

      const [videoTrack] = this.stream.getVideoTracks();
      if (videoTrack) {
        videoTrack.onended = () => {
          if (!this.destroyed) {
            this.callbacks.onStreamEnded('Display sharing was stopped by the user or display disconnected.');
          }
        };
      }
    } else {
      this.stream = this.createSimulatedWorkstationStream();
    }

    this.videoEl = document.createElement('video');
    this.videoEl.muted = true;
    this.videoEl.playsInline = true;
    this.videoEl.srcObject = this.stream;
    await this.videoEl.play();

    if (this.captureMode === 'adaptive_video' && typeof MediaRecorder !== 'undefined') {
      this.startMediaRecorder(this.stream);
    }

    const intervalMs = this.captureMode === 'adaptive_video'
      ? Math.max(250, Math.round(1000 / Math.min(4, this.targetFps)))
      : Math.max(500, Math.round(1000 / this.targetFps));

    this.lastBaselineTime = 0;
    this.lastPersistedTime = 0;
    // Capture first frame right away so viewer does not wait a full interval
    window.setTimeout(() => {
      void this.sampleFrame();
    }, 150);

    this.timerId = window.setInterval(() => {
      void this.sampleFrame();
    }, intervalMs);

    return this.stream;
  }

  private createSimulatedWorkstationStream(): MediaStream {
    const sim = document.createElement('canvas');
    sim.width = this.canvas.width;
    sim.height = this.canvas.height;
    this.simCanvas = sim;
    const sctx = sim.getContext('2d')!;
    let frameIdx = 0;

    const drawWorkstation = () => {
      if (this.destroyed) return;
      frameIdx += 1;
      const w = sim.width;
      const h = sim.height;
      const appIndex = Math.floor(frameIdx / 25) % SIMULATED_APPS.length;
      const currentApp = SIMULATED_APPS[appIndex];

      sctx.fillStyle = '#0F172A';
      sctx.fillRect(0, 0, w, h);

      // Top desktop bar
      sctx.fillStyle = '#1E293B';
      sctx.fillRect(0, 0, w, 36);
      sctx.fillStyle = '#E2E8F0';
      sctx.font = '13px monospace';
      sctx.fillText(currentApp, 20, 23);
      sctx.fillStyle = '#94A3B8';
      sctx.fillText(new Date().toLocaleTimeString(), w - 120, 23);

      // Sidebar tree
      sctx.fillStyle = '#111827';
      sctx.fillRect(16, 52, 200, h - 72);
      sctx.strokeStyle = '#334155';
      sctx.strokeRect(16, 52, 200, h - 72);

      sctx.fillStyle = '#64748B';
      sctx.font = '11px monospace';
      ['server.ts', 'sessionEngine.ts', 'captureEngine.ts', 'firestore.rules'].forEach((name, idx) => {
        sctx.fillStyle = idx === (appIndex % 4) ? '#38BDF8' : '#94A3B8';
        sctx.fillText(name, 30, 86 + idx * 28);
      });

      // Main viewport area
      sctx.fillStyle = '#1E293B';
      sctx.fillRect(232, 52, w - 248, h - 200);
      sctx.strokeStyle = '#334155';
      sctx.strokeRect(232, 52, w - 248, h - 200);

      sctx.fillStyle = '#38BDF8';
      sctx.font = '14px monospace';
      sctx.fillText(`Active Workspace · ${currentApp}`, 254, 86);

      // Moving activity bars representing real desktop activity
      for (let row = 0; row < 6; row++) {
        const barW = 140 + ((frameIdx * 17 + row * 73) % (w - 460));
        sctx.fillStyle = row === appIndex ? '#0284C7' : '#334155';
        sctx.fillRect(254, 114 + row * 34, barW, 18);
      }

      // Moving cursor indicator
      const cursorX = 280 + ((frameIdx * 19) % Math.max(200, w - 340));
      const cursorY = 120 + ((frameIdx * 11) % Math.max(120, h - 260));
      sctx.fillStyle = '#F8FAFC';
      sctx.beginPath();
      sctx.moveTo(cursorX, cursorY);
      sctx.lineTo(cursorX + 14, cursorY + 10);
      sctx.lineTo(cursorX + 6, cursorY + 14);
      sctx.closePath();
      sctx.fill();

      // Bottom console pane
      sctx.fillStyle = '#0B1120';
      sctx.fillRect(232, h - 134, w - 248, 114);
      sctx.strokeStyle = '#334155';
      sctx.strokeRect(232, h - 134, w - 248, 114);
      sctx.fillStyle = '#10B981';
      sctx.font = '12px monospace';
      sctx.fillText(`[stream] frame=${frameIdx} mode=${this.captureMode} fps=${this.targetFps} enc=AES-256-GCM`, 250, h - 98);
      sctx.fillStyle = '#94A3B8';
      sctx.fillText(`[ring-buffer] clean flush verified · memory < 140MB`, 250, h - 70);
      sctx.fillText(`[window] ${this.windowTitleTracking ? currentApp : 'Window title tracking disabled by consent'}`, 250, h - 42);
    };

    drawWorkstation();
    this.simAnimId = window.setInterval(drawWorkstation, Math.max(180, Math.round(1000 / Math.max(1, this.targetFps))));
    return sim.captureStream(this.targetFps);
  }

  private async flushChunkQueue(): Promise<void> {
    if (this.flushingChunks || this.pendingChunks.length === 0) return;
    this.flushingChunks = true;
    try {
      while (this.pendingChunks.length > 0) {
        const nextChunk = this.pendingChunks[0];
        const res = await fetch(`/api/sessions/${this.sessionId}/chunks`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chunkBase64: nextChunk }),
        });
        if (!res.ok) {
          break;
        }
        this.pendingChunks.shift();
        const data = (await res.json()) as { totalBytes: number };
        this.callbacks.onChunkUploaded(data.totalBytes, this.pendingChunks.length);
      }
    } catch {
      // Keep remaining chunks in bounded queue for next interval
    } finally {
      this.flushingChunks = false;
    }
  }

  private startMediaRecorder(stream: MediaStream): void {
    const mimeCandidates = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
    const mimeType = mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m));
    if (!mimeType) return;

    try {
      const bitrate = this.resolution === '1080p' ? 1_400_000 : 850_000;
      const recorder = new MediaRecorder(stream, {
        mimeType,
        videoBitsPerSecond: bitrate,
      });

      recorder.ondataavailable = (event) => {
        if (this.paused || event.data.size === 0) return;
        const reader = new FileReader();
        reader.onloadend = () => {
          if (typeof reader.result !== 'string') return;
          if (this.pendingChunks.length >= 24) {
            this.pendingChunks.shift();
          }
          this.pendingChunks.push(reader.result);
          void this.flushChunkQueue();
        };
        reader.readAsDataURL(event.data);
      };

      recorder.start(4000);
      this.mediaRecorder = recorder;
    } catch {
      // Fallback gracefully to keyframe capture if MediaRecorder is unavailable
    }
  }

  private async sampleFrame(): Promise<void> {
    if (this.destroyed || this.paused || this.isSampling || !this.videoEl) return;
    if (this.videoEl.readyState < 2) return;

    this.isSampling = true;
    try {
      this.ctx.drawImage(this.videoEl, 0, 0, this.canvas.width, this.canvas.height);
      const imageData = this.ctx.getImageData(0, 0, this.canvas.width, this.canvas.height);
      const diffPct = this.prevRgba
        ? calculateFrameVisualDiff(this.prevRgba, imageData.data, 12)
        : 100;

      const now = Date.now();
      const baselineIntervalMs = 5000;
      const isBaselineDue = now - this.lastBaselineTime >= baselineIntervalMs;
      const isDeltaTriggered = diffPct >= 4.5;

      if (this.captureMode === 'delta_keyframes' && !isBaselineDue && !isDeltaTriggered) {
        return;
      }

      this.prevRgba = new Uint8ClampedArray(imageData.data);
      this.lastBaselineTime = now;
      this.tickCount += 1;

      const persistToStorage = shouldPersistTimelineKeyframe({
        captureMode: this.captureMode,
        isFirstFrame: this.tickCount === 1,
        diffPct,
        msSinceLastPersisted: now - this.lastPersistedTime,
      });
      if (persistToStorage) {
        this.lastPersistedTime = now;
      }

      const quality = this.captureMode === 'adaptive_video' ? 0.62 : 0.7;
      const dataUrl = this.canvas.toDataURL('image/jpeg', quality);
      const byteSize = Math.round((dataUrl.length * 3) / 4);
      const activeApp = this.windowTitleTracking
        ? SIMULATED_APPS[Math.floor(this.tickCount / 4) % SIMULATED_APPS.length]
        : 'Redacted (Window Tracking Off)';

      const markerType: MarkerType =
        this.tickCount === 1
          ? 'start'
          : isDeltaTriggered && diffPct >= 15
            ? 'window_change'
            : 'keyframe';

      this.callbacks.onFrameCaptured({
        dataUrl,
        diffPct,
        byteSize,
        activeApp,
        markerType,
        persistToStorage,
      });

      if (this.pendingChunks.length > 0 && navigator.onLine) {
        void this.flushChunkQueue();
      }
    } finally {
      this.isSampling = false;
    }
  }

  public setPaused(paused: boolean): void {
    this.paused = paused;
    if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
      if (paused && this.mediaRecorder.state === 'recording') {
        this.mediaRecorder.pause();
      } else if (!paused && this.mediaRecorder.state === 'paused') {
        this.mediaRecorder.resume();
      }
    }
  }

  public stop(): void {
    this.destroyed = true;
    if (this.timerId !== null) {
      window.clearInterval(this.timerId);
      this.timerId = null;
    }
    if (this.simAnimId !== null) {
      window.clearInterval(this.simAnimId);
      this.simAnimId = null;
    }
    if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
      try {
        this.mediaRecorder.stop();
      } catch {
        // Ignore stop race
      }
    }
    if (this.stream) {
      this.stream.getTracks().forEach((track) => track.stop());
      this.stream = null;
    }
    this.simCanvas = null;
    this.prevRgba = null;
  }
}
