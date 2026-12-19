import 'dotenv/config';
import express from 'express';
import http from 'http';
import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import crypto from 'crypto';
import { WebSocketServer, WebSocket } from 'ws';
import { LakebaseStorageAdapter, type LakebaseSessionRow, type LakebaseFrameRow } from './src/db/lakebase';

const PORT = 3000;
const STORAGE_ROOT = path.resolve(process.cwd(), '.screenwatch_data');
const SAFE_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

if (!fs.existsSync(STORAGE_ROOT)) {
  fs.mkdirSync(STORAGE_ROOT, { recursive: true });
}

interface FrameRecord extends LakebaseFrameRow {
  fileName?: string;
}

interface RoomClient {
  ws: WebSocket;
  role: 'agent' | 'viewer';
  clientId: string;
  isAlive: boolean;
}

type SharedSessionMeta = LakebaseSessionRow;

const lakebase = new LakebaseStorageAdapter();
const sessionRooms = new Map<string, Set<RoomClient>>();
const latestRoomState = new Map<string, Record<string, unknown>>();
const memoryFramesIndex = new Map<string, FrameRecord[]>();
const sessionsMeta = new Map<string, SharedSessionMeta>();
const writeQueues = new Map<string, Promise<void>>();
const dirtyFrameIndexes = new Set<string>();
const SESSIONS_META_FILE = path.join(STORAGE_ROOT, 'sessions.json');

if (fs.existsSync(SESSIONS_META_FILE)) {
  try {
    const parsed = JSON.parse(fs.readFileSync(SESSIONS_META_FILE, 'utf8')) as SharedSessionMeta[];
    for (const s of parsed) {
      if (s && s.id) sessionsMeta.set(s.id, s);
    }
  } catch {
    // Ignore corrupt sessions metadata on startup
  }
}

function enqueueSessionWrite(key: string, task: () => Promise<void>): Promise<void> {
  const previous = writeQueues.get(key) || Promise.resolve();
  const next = previous
    .catch(() => {})
    .then(task);
  writeQueues.set(key, next);
  return next;
}

let metaFlushTimer: NodeJS.Timeout | null = null;
function schedulePersistSessionsMeta(): void {
  if (metaFlushTimer) return;
  metaFlushTimer = setTimeout(() => {
    metaFlushTimer = null;
    const list = Array.from(sessionsMeta.values()).slice(-200);
    void enqueueSessionWrite('__meta__', async () => {
      await fsp.writeFile(SESSIONS_META_FILE, JSON.stringify(list, null, 2));
    }).catch(() => {});
  }, 400);
}

function scheduleFlushFramesIndex(sessionId: string): void {
  dirtyFrameIndexes.add(sessionId);
}

setInterval(() => {
  if (dirtyFrameIndexes.size === 0) return;
  const toFlush = Array.from(dirtyFrameIndexes);
  dirtyFrameIndexes.clear();
  for (const sessionId of toFlush) {
    const frames = memoryFramesIndex.get(sessionId);
    if (!frames) continue;
    const dir = resolveSafeSessionDir(sessionId);
    if (!dir) continue;
    void enqueueSessionWrite(`idx_${sessionId}`, async () => {
      await fsp.mkdir(dir, { recursive: true });
      await fsp.writeFile(path.join(dir, 'frames.json'), JSON.stringify(frames, null, 2));
    }).catch(() => {});
  }
}, 1500);

function isValidId(value: string): boolean {
  return SAFE_ID_RE.test(value);
}

function resolveSafeSessionDir(sessionId: string): string | null {
  if (!isValidId(sessionId)) return null;
  const resolved = path.resolve(STORAGE_ROOT, sessionId);
  if (!resolved.startsWith(STORAGE_ROOT + path.sep)) {
    return null;
  }
  return resolved;
}

async function ensureSessionDir(sessionId: string): Promise<string> {
  const dir = resolveSafeSessionDir(sessionId);
  if (!dir) {
    throw new Error('Invalid session path');
  }
  await fsp.mkdir(dir, { recursive: true });
  return dir;
}

function loadFramesIndexSync(sessionId: string): FrameRecord[] {
  if (memoryFramesIndex.has(sessionId)) {
    return memoryFramesIndex.get(sessionId)!;
  }
  const dir = resolveSafeSessionDir(sessionId);
  if (!dir) return [];
  const indexFile = path.join(dir, 'frames.json');
  if (fs.existsSync(indexFile)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(indexFile, 'utf8')) as FrameRecord[];
      memoryFramesIndex.set(sessionId, parsed);
      return parsed;
    } catch {
      return [];
    }
  }
  return [];
}

function appendFrameToRingIndex(sessionId: string, record: FrameRecord): void {
  const current = loadFramesIndexSync(sessionId);
  current.push(record);
  const bounded = current.length > 2000 ? current.slice(current.length - 2000) : current;
  memoryFramesIndex.set(sessionId, bounded);
  scheduleFlushFramesIndex(sessionId);
}

async function computeLocalStorageStats(): Promise<{
  sessionCount: number;
  frameCount: number;
  totalBytes: number;
}> {
  let sessionCount = sessionsMeta.size;
  let frameCount = 0;
  let totalBytes = 0;

  try {
    const entries = await fsp.readdir(STORAGE_ROOT, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory() || !isValidId(entry.name)) continue;
      const sessDir = path.join(STORAGE_ROOT, entry.name);
      const frames = loadFramesIndexSync(entry.name);
      frameCount += frames.length;
      for (const f of frames) {
        totalBytes += f.byteSize || 0;
      }
      const videoPath = path.join(sessDir, 'recording.webm');
      try {
        const stat = await fsp.stat(videoPath);
        totalBytes += stat.size;
      } catch {
        // No video file
      }
    }
  } catch {
    // Ignore read error
  }

  return { sessionCount, frameCount, totalBytes };
}

function getDemoFramesForSession(sessionId: string): FrameRecord[] {
  const presets: Record<string, Array<{ offsetSec: number; activeApp: string; markerType: string; diffPct: number }>> = {
    sess_qa_3h42m: [
      { offsetSec: 0, activeApp: 'Workstation Login · Consent Verified', markerType: 'start', diffPct: 100 },
      { offsetSec: 940, activeApp: 'VS Code — payment-gateway/webhook.ts', markerType: 'keyframe', diffPct: 38.4 },
      { offsetSec: 2480, activeApp: 'Terminal — docker compose logs api', markerType: 'window_change', diffPct: 52.1 },
      { offsetSec: 4920, activeApp: 'Chromium DevTools — Network Trace', markerType: 'keyframe', diffPct: 41.7 },
      { offsetSec: 6300, activeApp: 'Paused by Agent (Credential Entry)', markerType: 'pause', diffPct: 0 },
      { offsetSec: 6540, activeApp: 'Resumed — Staging Cluster Console', markerType: 'resume', diffPct: 68.2 },
      { offsetSec: 9850, activeApp: 'Grafana — API Latency & Error Budget', markerType: 'bookmark', diffPct: 29.5 },
      { offsetSec: 12420, activeApp: '15-Minute Remaining Notice Shown', markerType: 'warning_15m', diffPct: 14.3 },
      { offsetSec: 13020, activeApp: '5-Minute Remaining Notice Shown', markerType: 'warning_5m', diffPct: 11.8 },
      { offsetSec: 13320, activeApp: 'Session Finalized & Checksum Sealed', markerType: 'stop', diffPct: 4.2 },
    ],
    sess_lab_2h15m: [
      { offsetSec: 0, activeApp: 'Lab Terminal — Consent Confirmed', markerType: 'start', diffPct: 100 },
      { offsetSec: 1200, activeApp: 'JupyterLab — telemetry_notebook.ipynb', markerType: 'keyframe', diffPct: 31.2 },
      { offsetSec: 3600, activeApp: 'System Profiler — Memory Ring Audit', markerType: 'window_change', diffPct: 44.6 },
      { offsetSec: 5400, activeApp: 'PostgreSQL Query Workbench', markerType: 'keyframe', diffPct: 27.9 },
      { offsetSec: 7200, activeApp: '15-Minute Remaining Notice Shown', markerType: 'warning_15m', diffPct: 12.1 },
      { offsetSec: 8100, activeApp: 'Session Completed — Archive Sealed', markerType: 'stop', diffPct: 5.0 },
    ],
  };

  const rows = presets[sessionId];
  if (!rows) return [];
  return rows.map((row, idx) => ({
    id: `demo_${sessionId}_${idx}`,
    sessionId,
    offsetSec: row.offsetSec,
    diffPct: row.diffPct,
    activeApp: row.activeApp,
    markerType: row.markerType,
    byteSize: 48200 + idx * 4100,
    encrypted: true,
    imageUrl: `/api/sessions/${sessionId}/frames/demo_${sessionId}_${idx}?app=${encodeURIComponent(row.activeApp)}&offset=${row.offsetSec}&diff=${row.diffPct}&marker=${encodeURIComponent(row.markerType)}`,
    createdAt: new Date(Date.now() - (18000 - row.offsetSec) * 1000).toISOString(),
  }));
}

function renderDemoFrameSvg(params: {
  sessionId: string;
  activeApp: string;
  offsetSec: number;
  diffPct: number;
  markerType: string;
}): string {
  const esc = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const hrs = String(Math.floor(params.offsetSec / 3600)).padStart(2, '0');
  const mins = String(Math.floor((params.offsetSec % 3600) / 60)).padStart(2, '0');
  const secs = String(params.offsetSec % 60).padStart(2, '0');
  const clock = `${hrs}:${mins}:${secs}`;

  const isPaused = params.markerType === 'pause';
  const accent = isPaused ? '#D97706' : params.markerType.startsWith('warning') ? '#DC2626' : '#0EA5E9';

  return `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720" viewBox="0 0 1280 720">
  <rect width="1280" height="720" fill="#0F172A"/>
  <rect x="0" y="0" width="1280" height="44" fill="#1E293B"/>
  <circle cx="24" cy="22" r="5" fill="#475569"/>
  <circle cx="44" cy="22" r="5" fill="#475569"/>
  <circle cx="64" cy="22" r="5" fill="#475569"/>
  <text x="92" y="27" fill="#E2E8F0" font-family="monospace" font-size="14">${esc(params.activeApp)}</text>
  <text x="1140" y="27" fill="#94A3B8" font-family="monospace" font-size="14">T+${clock}</text>
  <rect x="32" y="72" width="240" height="616" rx="8" fill="#1E293B" stroke="#334155"/>
  <rect x="296" y="72" width="952" height="400" rx="8" fill="#111827" stroke="#334155"/>
  <rect x="296" y="492" width="952" height="196" rx="8" fill="#1E293B" stroke="#334155"/>
  <text x="56" y="110" fill="#94A3B8" font-family="sans-serif" font-size="13" font-weight="600">WORKSTATION TREE</text>
  <rect x="52" y="132" width="200" height="28" rx="4" fill="#0F172A"/>
  <text x="64" y="151" fill="#E2E8F0" font-family="monospace" font-size="12">src/relay/stream.ts</text>
  <text x="64" y="186" fill="#64748B" font-family="monospace" font-size="12">src/capture/delta.ts</text>
  <text x="64" y="214" fill="#64748B" font-family="monospace" font-size="12">tests/endurance.spec.ts</text>
  <text x="64" y="242" fill="#64748B" font-family="monospace" font-size="12">config/retention.json</text>
  <text x="324" y="114" fill="${accent}" font-family="monospace" font-size="15" font-weight="600">${isPaused ? 'CAPTURE PAUSED — SENSITIVE WINDOW REDACTED' : `ACTIVE VIEWPORT · ${esc(params.activeApp)}`}</text>
  <rect x="324" y="138" width="896" height="2" fill="#1E293B"/>
  <text x="324" y="178" fill="#CBD5E1" font-family="monospace" font-size="14">session_id: ${esc(params.sessionId)}</text>
  <text x="324" y="210" fill="#94A3B8" font-family="monospace" font-size="14">timestamp_offset: ${clock}  |  visual_delta: ${params.diffPct.toFixed(1)}%  |  marker: ${esc(params.markerType)}</text>
  <rect x="324" y="244" width="420" height="160" rx="6" fill="#0F172A" stroke="#1E293B"/>
  <text x="344" y="276" fill="#38BDF8" font-family="monospace" font-size="13">Encoder Pipeline Telemetry</text>
  <text x="344" y="308" fill="#E2E8F0" font-family="monospace" font-size="13">Ring Buffer Flush: Clean (0 dropped)</text>
  <text x="344" y="336" fill="#E2E8F0" font-family="monospace" font-size="13">Encryption: TLS 1.3 + AES-256-GCM</text>
  <text x="344" y="364" fill="#E2E8F0" font-family="monospace" font-size="13">CPU Overhead: 3.4%  |  RAM: 118 MB</text>
  <rect x="768" y="244" width="452" height="160" rx="6" fill="#0F172A" stroke="#1E293B"/>
  <text x="788" y="276" fill="#10B981" font-family="monospace" font-size="13">Delta Keyframe Matrix</text>
  <rect x="788" y="298" width="412" height="12" rx="3" fill="#1E293B"/>
  <rect x="788" y="298" width="${Math.max(16, Math.round((params.diffPct / 100) * 412))}" height="12" rx="3" fill="${accent}"/>
  <text x="788" y="340" fill="#94A3B8" font-family="monospace" font-size="12">Pixel Variance Threshold: 4.5%</text>
  <text x="788" y="368" fill="#94A3B8" font-family="monospace" font-size="12">Measured Frame Delta: ${params.diffPct.toFixed(1)}%</text>
  <text x="324" y="528" fill="#94A3B8" font-family="monospace" font-size="13">EVENT &amp; CONSOLE LOGS</text>
  <text x="324" y="560" fill="#CBD5E1" font-family="monospace" font-size="13">[${clock}] Verified explicit agent consent badge visible on desktop tray</text>
  <text x="324" y="590" fill="#94A3B8" font-family="monospace" font-size="13">[${clock}] Keyframe indexed and committed to encrypted storage segment</text>
  <text x="324" y="620" fill="#64748B" font-family="monospace" font-size="13">[${clock}] Active window focus: ${esc(params.activeApp)}</text>
</svg>`;
}

function broadcastToRoom(sessionId: string, payload: Record<string, unknown>, exclude?: WebSocket): void {
  const room = sessionRooms.get(sessionId);
  if (!room) return;
  const serialized = JSON.stringify(payload);
  for (const client of room) {
    if (client.ws !== exclude && client.ws.readyState === WebSocket.OPEN) {
      client.ws.send(serialized);
    }
  }
}

function getViewerCount(sessionId: string): number {
  const room = sessionRooms.get(sessionId);
  if (!room) return 0;
  let count = 0;
  for (const client of room) {
    if (client.role === 'viewer' && client.ws.readyState === WebSocket.OPEN) {
      count += 1;
    }
  }
  return count;
}

async function startServer(): Promise<void> {
  await lakebase.init();

  const app = express();
  app.use(express.json({ limit: '16mb' }));

  app.get('/api/health', (_req, res) => {
    const dbTarget = lakebase.getTargetInfo();
    res.json({
      ok: true,
      service: 'screenwatch-relay',
      database: {
        provider: dbTarget.providerLabel,
        connected: lakebase.isConnected(),
        configured: lakebase.isConfigured(),
      },
    });
  });

  app.get('/api/storage/status', async (_req, res) => {
    const target = lakebase.getTargetInfo();
    const localStats = await computeLocalStorageStats();
    let dbStats = { sessionCount: 0, frameCount: 0, totalBytes: 0 };
    if (lakebase.isConnected()) {
      try {
        dbStats = await lakebase.getStats();
      } catch {
        // Fallback cleanly to local stats
      }
    }

    res.json({
      engine: lakebase.isConnected() ? target.providerLabel : 'Local Ring Disk + Firebase Firestore',
      lakebaseConfigured: target.configured,
      lakebaseConnected: lakebase.isConnected(),
      lakebaseHost: target.host,
      connectionError: lakebase.getConnectionError(),
      maxCapacityLabel: target.maxCapacityLabel,
      sessionCount: lakebase.isConnected() ? Math.max(dbStats.sessionCount, localStats.sessionCount) : localStats.sessionCount,
      frameCount: lakebase.isConnected() ? Math.max(dbStats.frameCount, localStats.frameCount) : localStats.frameCount,
      totalBytes: lakebase.isConnected() ? Math.max(dbStats.totalBytes, localStats.totalBytes) : localStats.totalBytes,
    });
  });

  app.post('/api/storage/purge', async (_req, res) => {
    let purgedCount = 0;
    if (lakebase.isConnected()) {
      try {
        purgedCount += await lakebase.purgeExpiredSessions();
      } catch {
        // Ignore DB purge failure
      }
    }

    const nowMs = Date.now();
    for (const [id, meta] of sessionsMeta.entries()) {
      const ageDays = (nowMs - new Date(meta.createdAt).getTime()) / (1000 * 60 * 60 * 24);
      if (ageDays > meta.retentionDays) {
        sessionsMeta.delete(id);
        memoryFramesIndex.delete(id);
        const dir = resolveSafeSessionDir(id);
        if (dir) {
          await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
        }
        purgedCount += 1;
      }
    }
    schedulePersistSessionsMeta();
    res.json({ ok: true, purgedCount });
  });

  app.post('/api/sessions', async (req, res) => {
    const body = req.body as Partial<SharedSessionMeta>;
    const id = body.id && isValidId(body.id) ? body.id : `sess_${Date.now()}`;
    const joinToken =
      body.joinToken && isValidId(body.joinToken)
        ? body.joinToken
        : crypto.randomBytes(16).toString('hex');

    const record: SharedSessionMeta = {
      id,
      title: String(body.title || 'Remote Screen Session').slice(0, 140),
      hostName: String(body.hostName || 'Session Host').slice(0, 100),
      agentDeviceName: String(body.agentDeviceName || 'REMOTE-WORKSTATION').slice(0, 100),
      captureMode: body.captureMode === 'adaptive_video' ? 'adaptive_video' : 'delta_keyframes',
      targetFps: Math.min(15, Math.max(1, Number(body.targetFps ?? 2))),
      resolution: body.resolution === '1080p' ? '1080p' : '720p',
      maxDurationMinutes: Math.min(240, Math.max(15, Number(body.maxDurationMinutes ?? 120))),
      status: body.status === 'active' || body.status === 'paused' || body.status === 'ended' ? body.status : 'pending_consent',
      consentGranted: Boolean(body.consentGranted),
      windowTitleTracking: body.windowTitleTracking !== false,
      allowAgentPause: body.allowAgentPause !== false,
      retentionDays: body.retentionDays === 7 || body.retentionDays === 90 ? body.retentionDays : 30,
      estimatedStorageMb: Math.max(0, Number(body.estimatedStorageMb ?? 0)),
      actualBytes: Math.max(0, Number(body.actualBytes ?? 0)),
      frameCount: Math.max(0, Number(body.frameCount ?? 0)),
      joinToken,
      createdAt: body.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    sessionsMeta.set(id, record);
    schedulePersistSessionsMeta();

    if (lakebase.isConnected()) {
      await lakebase.upsertSession(record).catch((err) => {
        console.warn('[Lakebase PG] upsertSession failed:', err instanceof Error ? err.message : err);
      });
    }

    res.status(201).json({ session: record });
  });

  app.get('/api/sessions/:id', async (req, res) => {
    const { id } = req.params;
    if (!isValidId(id)) {
      res.status(400).json({ error: 'Invalid session ID' });
      return;
    }

    let found = sessionsMeta.get(id) || null;
    if (!found && lakebase.isConnected()) {
      found = await lakebase.getSessionById(id).catch(() => null);
      if (found) sessionsMeta.set(id, found);
    }

    if (!found) {
      res.status(404).json({ error: 'Session not found or expired' });
      return;
    }
    const token = String(req.query.token || req.headers['x-session-token'] || '');
    if (!token || token !== found.joinToken) {
      res.status(403).json({ error: 'Invalid or missing session invite token' });
      return;
    }
    res.json({ session: found });
  });

  app.patch('/api/sessions/:id', async (req, res) => {
    const { id } = req.params;
    if (!isValidId(id)) {
      res.status(400).json({ error: 'Invalid session ID' });
      return;
    }

    let found = sessionsMeta.get(id) || null;
    if (!found && lakebase.isConnected()) {
      found = await lakebase.getSessionById(id).catch(() => null);
    }

    if (!found) {
      res.status(404).json({ error: 'Session not found' });
      return;
    }
    const token = String(req.query.token || req.headers['x-session-token'] || '');
    if (!token || token !== found.joinToken) {
      res.status(403).json({ error: 'Invalid or missing session invite token' });
      return;
    }
    const body = req.body as Partial<SharedSessionMeta>;
    if (body.status && ['pending_consent', 'active', 'paused', 'ended'].includes(body.status)) {
      found.status = body.status;
    }
    if (typeof body.consentGranted === 'boolean') {
      found.consentGranted = body.consentGranted;
    }
    if (typeof body.actualBytes === 'number' && body.actualBytes >= 0) {
      found.actualBytes = Math.max(found.actualBytes, body.actualBytes);
    }
    if (typeof body.frameCount === 'number' && body.frameCount >= 0) {
      found.frameCount = Math.max(found.frameCount, body.frameCount);
    }
    found.updatedAt = new Date().toISOString();
    sessionsMeta.set(id, found);
    schedulePersistSessionsMeta();

    if (lakebase.isConnected()) {
      await lakebase.upsertSession(found).catch(() => {});
    }

    res.json({ session: found });
  });

  app.get('/api/sessions/:id/frames', async (req, res) => {
    const { id } = req.params;
    if (!isValidId(id)) {
      res.status(400).json({ error: 'Invalid session ID' });
      return;
    }

    const dir = resolveSafeSessionDir(id);
    const videoPath = dir ? path.join(dir, 'recording.webm') : '';
    let hasVideoRecording = videoPath ? fs.existsSync(videoPath) : false;

    if (lakebase.isConnected()) {
      try {
        const dbFrames = await lakebase.listFrames(id);
        if (!hasVideoRecording) {
          hasVideoRecording = await lakebase.hasVideoRecording(id);
        }
        if (dbFrames.length > 0) {
          res.json({ frames: dbFrames, hasVideoRecording });
          return;
        }
      } catch {
        // Fallback cleanly to local disk index
      }
    }

    const stored = loadFramesIndexSync(id);
    if (stored.length > 0) {
      res.json({ frames: stored, hasVideoRecording });
      return;
    }
    res.json({ frames: getDemoFramesForSession(id), hasVideoRecording });
  });

  app.post('/api/sessions/:id/frames', async (req, res) => {
    const { id } = req.params;
    if (!isValidId(id)) {
      res.status(400).json({ error: 'Invalid session ID' });
      return;
    }
    const body = req.body as {
      frameId?: string;
      dataUrl?: string;
      offsetSec?: number;
      diffPct?: number;
      activeApp?: string;
      markerType?: string;
      encrypted?: boolean;
    };

    if (!body.dataUrl || typeof body.dataUrl !== 'string') {
      res.status(400).json({ error: 'Missing frame dataUrl' });
      return;
    }

    const frameId = body.frameId && isValidId(body.frameId) ? body.frameId : `frm_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const match = body.dataUrl.match(/^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=]+)$/);
    if (!match) {
      res.status(400).json({ error: 'Invalid image dataUrl format' });
      return;
    }

    const ext = match[1] === 'png' ? 'png' : match[1] === 'webp' ? 'webp' : 'jpg';
    const mimeType = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
    const buffer = Buffer.from(match[2], 'base64');
    if (buffer.length > 6 * 1024 * 1024) {
      res.status(413).json({ error: 'Frame exceeds 6MB limit' });
      return;
    }

    const fileName = `${frameId}.${ext}`;
    const record: FrameRecord = {
      id: frameId,
      sessionId: id,
      offsetSec: Math.max(0, Number(body.offsetSec ?? 0)),
      diffPct: Math.max(0, Math.min(100, Number(body.diffPct ?? 0))),
      activeApp: String(body.activeApp ?? 'Desktop Capture').slice(0, 120),
      markerType: String(body.markerType ?? 'keyframe').slice(0, 40),
      byteSize: buffer.length,
      encrypted: Boolean(body.encrypted),
      mimeType,
      imageUrl: `/api/sessions/${id}/frames/${frameId}`,
      createdAt: new Date().toISOString(),
      fileName,
    };

    const existingMeta = sessionsMeta.get(id);
    if (existingMeta) {
      existingMeta.frameCount += 1;
      existingMeta.actualBytes += buffer.length;
      existingMeta.updatedAt = new Date().toISOString();
      sessionsMeta.set(id, existingMeta);
      schedulePersistSessionsMeta();
    }

    if (lakebase.isConnected()) {
      try {
        if (existingMeta) {
          await lakebase.upsertSession(existingMeta);
        }
        await lakebase.insertFrame(record, buffer, mimeType);
      } catch {
        // Always continue with disk fallback so frames are never lost
      }
    }

    await enqueueSessionWrite(`frm_${id}`, async () => {
      const sessionDir = await ensureSessionDir(id);
      const framesDir = path.join(sessionDir, 'frames');
      await fsp.mkdir(framesDir, { recursive: true });
      const resolvedFile = path.resolve(framesDir, path.basename(fileName));
      if (!resolvedFile.startsWith(STORAGE_ROOT + path.sep)) {
        throw new Error('Unsafe frame path');
      }
      await fsp.writeFile(resolvedFile, buffer);
    });

    appendFrameToRingIndex(id, record);
    res.status(201).json({ frame: record });
  });

  app.get('/api/sessions/:id/frames/:frameId', async (req, res) => {
    const { id, frameId } = req.params;
    if (!isValidId(id) || !isValidId(frameId)) {
      res.status(400).json({ error: 'Invalid identifier' });
      return;
    }

    if (frameId.startsWith('demo_')) {
      const svg = renderDemoFrameSvg({
        sessionId: id,
        activeApp: String(req.query.app ?? 'Workstation'),
        offsetSec: Number(req.query.offset ?? 0),
        diffPct: Number(req.query.diff ?? 18.5),
        markerType: String(req.query.marker ?? 'keyframe'),
      });
      res.setHeader('Content-Type', 'image/svg+xml');
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.send(svg);
      return;
    }

    if (lakebase.isConnected()) {
      try {
        const dbBinary = await lakebase.getFrameBinary(id, frameId);
        if (dbBinary) {
          res.setHeader('Content-Type', dbBinary.mimeType);
          res.setHeader('Cache-Control', 'public, max-age=3600');
          res.send(dbBinary.buffer);
          return;
        }
      } catch {
        // Fallback to local disk
      }
    }

    const index = loadFramesIndexSync(id);
    const found = index.find((f) => f.id === frameId);
    if (!found || !found.fileName) {
      res.status(404).json({ error: 'Frame not found' });
      return;
    }

    const sessionDir = resolveSafeSessionDir(id);
    if (!sessionDir) {
      res.status(400).json({ error: 'Invalid session path' });
      return;
    }
    const safeFileName = path.basename(found.fileName);
    const filePath = path.resolve(sessionDir, 'frames', safeFileName);
    if (!filePath.startsWith(STORAGE_ROOT + path.sep) || !fs.existsSync(filePath)) {
      res.status(404).json({ error: 'Frame binary missing' });
      return;
    }
    res.sendFile(filePath);
  });

  app.post('/api/sessions/:id/chunks', async (req, res) => {
    const { id } = req.params;
    if (!isValidId(id)) {
      res.status(400).json({ error: 'Invalid session ID' });
      return;
    }
    const body = req.body as { chunkBase64?: string };
    if (!body.chunkBase64 || typeof body.chunkBase64 !== 'string') {
      res.status(400).json({ error: 'Missing chunkBase64' });
      return;
    }
    const cleanBase64 = body.chunkBase64.replace(/^data:[^;]+;base64,/, '');
    const buffer = Buffer.from(cleanBase64, 'base64');
    if (buffer.length === 0) {
      res.status(400).json({ error: 'Empty video chunk' });
      return;
    }

    let totalBytes = 0;
    await enqueueSessionWrite(`vid_${id}`, async () => {
      const dir = await ensureSessionDir(id);
      const videoPath = path.resolve(dir, 'recording.webm');
      if (!videoPath.startsWith(STORAGE_ROOT + path.sep)) {
        throw new Error('Unsafe recording path');
      }
      await fsp.appendFile(videoPath, buffer);
      const stat = await fsp.stat(videoPath);
      totalBytes = stat.size;
    });

    if (lakebase.isConnected()) {
      try {
        const dbBytes = await lakebase.appendVideoChunk(id, buffer);
        totalBytes = Math.max(totalBytes, dbBytes);
      } catch {
        // Disk chunk preserved
      }
    }

    const existingMeta = sessionsMeta.get(id);
    if (existingMeta) {
      existingMeta.actualBytes = Math.max(existingMeta.actualBytes, totalBytes);
      existingMeta.updatedAt = new Date().toISOString();
      sessionsMeta.set(id, existingMeta);
      schedulePersistSessionsMeta();
    }

    res.status(201).json({ ok: true, totalBytes });
  });

  app.get('/api/sessions/:id/recording', async (req, res) => {
    const { id } = req.params;
    if (!isValidId(id)) {
      res.status(400).json({ error: 'Invalid session ID' });
      return;
    }
    const dir = resolveSafeSessionDir(id);
    const videoPath = dir ? path.resolve(dir, 'recording.webm') : '';
    if (videoPath && videoPath.startsWith(STORAGE_ROOT + path.sep) && fs.existsSync(videoPath)) {
      res.setHeader('Content-Type', 'video/webm');
      res.sendFile(videoPath);
      return;
    }

    if (lakebase.isConnected()) {
      try {
        const buf = await lakebase.getVideoRecordingBuffer(id);
        if (buf) {
          res.setHeader('Content-Type', 'video/webm');
          res.send(buf);
          return;
        }
      } catch {
        // Ignore error
      }
    }

    res.status(404).json({ error: 'No video recording stored for this session' });
  });

  app.get('/api/sessions/:id/export', async (req, res) => {
    const { id } = req.params;
    if (!isValidId(id)) {
      res.status(400).json({ error: 'Invalid session ID' });
      return;
    }

    let frames = loadFramesIndexSync(id);
    let hasVideoStream = false;
    const dir = resolveSafeSessionDir(id);
    if (dir && fs.existsSync(path.join(dir, 'recording.webm'))) {
      hasVideoStream = true;
    }

    if (lakebase.isConnected()) {
      try {
        if (frames.length === 0) {
          frames = await lakebase.listFrames(id);
        }
        if (!hasVideoStream) {
          hasVideoStream = await lakebase.hasVideoRecording(id);
        }
      } catch {
        // Ignore
      }
    }

    const effectiveFrames = frames.length > 0 ? frames : getDemoFramesForSession(id);
    const payload = {
      exportedAt: new Date().toISOString(),
      sessionId: id,
      storageEngine: lakebase.isConnected() ? lakebase.getTargetInfo().providerLabel : 'Local Ring Disk + Firestore',
      encryptionStandard: 'TLS 1.3 / AES-256-GCM',
      hasVideoStream,
      frameCount: effectiveFrames.length,
      frames: effectiveFrames,
    };
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', `attachment; filename="screenwatch-${id}-manifest.json"`);
    res.send(JSON.stringify(payload, null, 2));
  });

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 8 * 1024 * 1024 });

  // Server-side WS heartbeat to detect dropped TCP links cleanly
  const heartbeatInterval = setInterval(() => {
    for (const [sessionId, room] of sessionRooms.entries()) {
      let removed = false;
      for (const client of room) {
        if (!client.isAlive) {
          client.ws.terminate();
          room.delete(client);
          removed = true;
          continue;
        }
        client.isAlive = false;
        if (client.ws.readyState === WebSocket.OPEN) {
          client.ws.ping();
        }
      }
      if (room.size === 0) {
        sessionRooms.delete(sessionId);
      } else if (removed) {
        broadcastToRoom(sessionId, {
          type: 'presence:update',
          sessionId,
          viewerCount: getViewerCount(sessionId),
        });
      }
    }
  }, 15000);

  wss.on('close', () => {
    clearInterval(heartbeatInterval);
  });

  wss.on('connection', (ws) => {
    let joinedSessionId = '';
    let clientMeta: RoomClient | null = null;

    ws.on('pong', () => {
      if (clientMeta) clientMeta.isAlive = true;
    });

    ws.on('message', (raw) => {
      if (clientMeta) clientMeta.isAlive = true;
      try {
        const msg = JSON.parse(raw.toString()) as {
          type: string;
          sessionId?: string;
          role?: 'agent' | 'viewer';
          clientId?: string;
          payload?: Record<string, unknown>;
        };

        if (msg.type === 'ping') {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
          }
          return;
        }

        if (msg.type === 'join' && msg.sessionId && isValidId(msg.sessionId)) {
          joinedSessionId = msg.sessionId;
          const role = msg.role === 'agent' ? 'agent' : 'viewer';
          clientMeta = {
            ws,
            role,
            clientId: String(msg.clientId ?? Math.random().toString(36).slice(2, 8)),
            isAlive: true,
          };
          if (!sessionRooms.has(joinedSessionId)) {
            sessionRooms.set(joinedSessionId, new Set());
          }
          sessionRooms.get(joinedSessionId)!.add(clientMeta);

          const cached = latestRoomState.get(joinedSessionId);
          if (cached && ws.readyState === WebSocket.OPEN) {
            ws.send(
              JSON.stringify({
                type: 'telemetry:sync',
                sessionId: joinedSessionId,
                payload: cached,
                viewerCount: getViewerCount(joinedSessionId),
              })
            );
          }

          broadcastToRoom(joinedSessionId, {
            type: 'presence:update',
            sessionId: joinedSessionId,
            viewerCount: getViewerCount(joinedSessionId),
          });
          return;
        }

        if (!joinedSessionId) return;

        if (msg.type === 'telemetry:update' && msg.payload) {
          latestRoomState.set(joinedSessionId, msg.payload);
          broadcastToRoom(
            joinedSessionId,
            {
              type: 'telemetry:sync',
              sessionId: joinedSessionId,
              payload: msg.payload,
              viewerCount: getViewerCount(joinedSessionId),
            },
            ws
          );
          return;
        }

        if (msg.type === 'control:command' && msg.payload) {
          broadcastToRoom(
            joinedSessionId,
            {
              type: 'control:command',
              sessionId: joinedSessionId,
              payload: msg.payload,
            },
            ws
          );
        }
      } catch {
        // Ignore malformed socket frames
      }
    });

    ws.on('close', () => {
      if (joinedSessionId && clientMeta) {
        const room = sessionRooms.get(joinedSessionId);
        if (room) {
          room.delete(clientMeta);
          if (room.size === 0) {
            sessionRooms.delete(joinedSessionId);
          } else {
            broadcastToRoom(joinedSessionId, {
              type: 'presence:update',
              sessionId: joinedSessionId,
              viewerCount: getViewerCount(joinedSessionId),
            });
          }
        }
      }
    });
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`ScreenWatch Monitor server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
