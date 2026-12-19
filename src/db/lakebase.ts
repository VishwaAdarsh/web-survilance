import { Pool } from 'pg';
import { classifyDatabaseTarget } from '../lib/sessionEngine';

export interface LakebaseSessionRow {
  id: string;
  title: string;
  hostName: string;
  agentDeviceName: string;
  captureMode: 'adaptive_video' | 'delta_keyframes';
  targetFps: number;
  resolution: '720p' | '1080p';
  maxDurationMinutes: number;
  status: 'pending_consent' | 'active' | 'paused' | 'ended';
  consentGranted: boolean;
  windowTitleTracking: boolean;
  allowAgentPause: boolean;
  retentionDays: 7 | 30 | 90;
  estimatedStorageMb: number;
  actualBytes: number;
  frameCount: number;
  joinToken: string;
  createdAt: string;
  updatedAt: string;
}

export interface LakebaseFrameRow {
  id: string;
  sessionId: string;
  offsetSec: number;
  diffPct: number;
  activeApp: string;
  markerType: string;
  byteSize: number;
  encrypted: boolean;
  imageUrl: string;
  createdAt: string;
  mimeType?: string;
}

export class LakebaseStorageAdapter {
  private pool: Pool | null = null;
  private initialized = false;
  private connectError: string | null = null;
  private readonly connectionString: string;

  constructor() {
    this.connectionString = (
      process.env.LAKEBASE_DATABASE_URL ||
      process.env.DATABASE_URL ||
      ''
    ).trim();
  }

  public isConfigured(): boolean {
    return classifyDatabaseTarget(this.connectionString).configured;
  }

  public getTargetInfo() {
    return classifyDatabaseTarget(this.connectionString);
  }

  public isConnected(): boolean {
    return Boolean(this.pool && this.initialized && !this.connectError);
  }

  public getConnectionError(): string | null {
    return this.connectError;
  }

  public async init(): Promise<boolean> {
    if (!this.isConfigured()) {
      return false;
    }

    try {
      this.pool = new Pool({
        connectionString: this.connectionString,
        max: 10,
        idleTimeoutMillis: 30000,
        connectionTimeoutMillis: 8000,
        ssl: { rejectUnauthorized: false },
      });

      this.pool.on('error', (err) => {
        console.warn('[Lakebase PG] Idle client error:', err.message);
      });

      await this.pool.query(`
        CREATE TABLE IF NOT EXISTS sw_sessions (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          host_name TEXT NOT NULL,
          agent_device_name TEXT NOT NULL,
          capture_mode TEXT NOT NULL,
          target_fps INTEGER NOT NULL,
          resolution TEXT NOT NULL,
          max_duration_minutes INTEGER NOT NULL,
          status TEXT NOT NULL,
          consent_granted BOOLEAN NOT NULL DEFAULT FALSE,
          window_title_tracking BOOLEAN NOT NULL DEFAULT TRUE,
          allow_agent_pause BOOLEAN NOT NULL DEFAULT TRUE,
          retention_days INTEGER NOT NULL DEFAULT 30,
          estimated_storage_mb REAL NOT NULL DEFAULT 0,
          actual_bytes BIGINT NOT NULL DEFAULT 0,
          frame_count INTEGER NOT NULL DEFAULT 0,
          join_token TEXT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);

      await this.pool.query(`
        CREATE TABLE IF NOT EXISTS sw_frames (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL REFERENCES sw_sessions(id) ON DELETE CASCADE,
          offset_sec INTEGER NOT NULL DEFAULT 0,
          diff_pct REAL NOT NULL DEFAULT 0,
          active_app TEXT NOT NULL,
          marker_type TEXT NOT NULL,
          byte_size INTEGER NOT NULL DEFAULT 0,
          encrypted BOOLEAN NOT NULL DEFAULT TRUE,
          mime_type TEXT NOT NULL DEFAULT 'image/jpeg',
          image_data BYTEA NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);

      await this.pool.query(`
        CREATE INDEX IF NOT EXISTS idx_sw_frames_session_offset
        ON sw_frames (session_id, offset_sec ASC);
      `);

      await this.pool.query(`
        CREATE TABLE IF NOT EXISTS sw_video_chunks (
          id BIGSERIAL PRIMARY KEY,
          session_id TEXT NOT NULL REFERENCES sw_sessions(id) ON DELETE CASCADE,
          byte_size INTEGER NOT NULL,
          chunk_data BYTEA NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);

      await this.pool.query(`
        CREATE INDEX IF NOT EXISTS idx_sw_chunks_session_id
        ON sw_video_chunks (session_id, id ASC);
      `);

      this.initialized = true;
      this.connectError = null;
      console.log(`[Lakebase PG] Connected to ${this.getTargetInfo().providerLabel} (${this.getTargetInfo().host})`);
      return true;
    } catch (err) {
      this.connectError = err instanceof Error ? err.message : 'Unable to connect to PostgreSQL/Lakebase';
      console.warn('[Lakebase PG] Falling back to local ring disk:', this.connectError);
      this.pool = null;
      this.initialized = false;
      return false;
    }
  }

  public async upsertSession(s: LakebaseSessionRow): Promise<void> {
    if (!this.pool || !this.initialized) return;
    await this.pool.query(
      `INSERT INTO sw_sessions (
        id, title, host_name, agent_device_name, capture_mode, target_fps, resolution,
        max_duration_minutes, status, consent_granted, window_title_tracking, allow_agent_pause,
        retention_days, estimated_storage_mb, actual_bytes, frame_count, join_token, created_at, updated_at
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7,
        $8, $9, $10, $11, $12,
        $13, $14, $15, $16, $17, $18, $19
      )
      ON CONFLICT (id) DO UPDATE SET
        status = EXCLUDED.status,
        consent_granted = EXCLUDED.consent_granted,
        actual_bytes = GREATEST(sw_sessions.actual_bytes, EXCLUDED.actual_bytes),
        frame_count = GREATEST(sw_sessions.frame_count, EXCLUDED.frame_count),
        updated_at = EXCLUDED.updated_at`,
      [
        s.id,
        s.title,
        s.hostName,
        s.agentDeviceName,
        s.captureMode,
        s.targetFps,
        s.resolution,
        s.maxDurationMinutes,
        s.status,
        s.consentGranted,
        s.windowTitleTracking,
        s.allowAgentPause,
        s.retentionDays,
        s.estimatedStorageMb,
        s.actualBytes,
        s.frameCount,
        s.joinToken,
        s.createdAt,
        s.updatedAt,
      ]
    );
  }

  public async getSessionById(id: string): Promise<LakebaseSessionRow | null> {
    if (!this.pool || !this.initialized) return null;
    const result = await this.pool.query(
      `SELECT
        id, title, host_name, agent_device_name, capture_mode, target_fps, resolution,
        max_duration_minutes, status, consent_granted, window_title_tracking, allow_agent_pause,
        retention_days, estimated_storage_mb, actual_bytes, frame_count, join_token,
        created_at, updated_at
      FROM sw_sessions WHERE id = $1`,
      [id]
    );
    if (result.rows.length === 0) return null;
    const r = result.rows[0] as Record<string, unknown>;
    return {
      id: String(r.id),
      title: String(r.title),
      hostName: String(r.host_name),
      agentDeviceName: String(r.agent_device_name),
      captureMode: r.capture_mode === 'adaptive_video' ? 'adaptive_video' : 'delta_keyframes',
      targetFps: Number(r.target_fps),
      resolution: r.resolution === '1080p' ? '1080p' : '720p',
      maxDurationMinutes: Number(r.max_duration_minutes),
      status: r.status as LakebaseSessionRow['status'],
      consentGranted: Boolean(r.consent_granted),
      windowTitleTracking: Boolean(r.window_title_tracking),
      allowAgentPause: Boolean(r.allow_agent_pause),
      retentionDays: (Number(r.retention_days) === 7 || Number(r.retention_days) === 90 ? Number(r.retention_days) : 30) as 7 | 30 | 90,
      estimatedStorageMb: Number(r.estimated_storage_mb),
      actualBytes: Number(r.actual_bytes),
      frameCount: Number(r.frame_count),
      joinToken: String(r.join_token),
      createdAt: new Date(String(r.created_at)).toISOString(),
      updatedAt: new Date(String(r.updated_at)).toISOString(),
    };
  }

  public async insertFrame(
    frame: LakebaseFrameRow,
    imageBuffer: Buffer,
    mimeType: string
  ): Promise<void> {
    if (!this.pool || !this.initialized) return;
    await this.pool.query(
      `INSERT INTO sw_frames (
        id, session_id, offset_sec, diff_pct, active_app, marker_type,
        byte_size, encrypted, mime_type, image_data, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
      ON CONFLICT (id) DO NOTHING`,
      [
        frame.id,
        frame.sessionId,
        frame.offsetSec,
        frame.diffPct,
        frame.activeApp,
        frame.markerType,
        frame.byteSize,
        frame.encrypted,
        mimeType,
        imageBuffer,
        frame.createdAt,
      ]
    );
  }

  public async listFrames(sessionId: string, maxRows = 1500): Promise<LakebaseFrameRow[]> {
    if (!this.pool || !this.initialized) return [];
    const result = await this.pool.query(
      `SELECT id, session_id, offset_sec, diff_pct, active_app, marker_type,
              byte_size, encrypted, mime_type, created_at
       FROM sw_frames
       WHERE session_id = $1
       ORDER BY offset_sec ASC, created_at ASC
       LIMIT $2`,
      [sessionId, maxRows]
    );
    return result.rows.map((r: Record<string, unknown>) => ({
      id: String(r.id),
      sessionId: String(r.session_id),
      offsetSec: Number(r.offset_sec),
      diffPct: Number(r.diff_pct),
      activeApp: String(r.active_app),
      markerType: String(r.marker_type),
      byteSize: Number(r.byte_size),
      encrypted: Boolean(r.encrypted),
      mimeType: String(r.mime_type || 'image/jpeg'),
      imageUrl: `/api/sessions/${String(r.session_id)}/frames/${String(r.id)}`,
      createdAt: new Date(String(r.created_at)).toISOString(),
    }));
  }

  public async getFrameBinary(
    sessionId: string,
    frameId: string
  ): Promise<{ buffer: Buffer; mimeType: string } | null> {
    if (!this.pool || !this.initialized) return null;
    const result = await this.pool.query(
      `SELECT mime_type, image_data FROM sw_frames WHERE session_id = $1 AND id = $2 LIMIT 1`,
      [sessionId, frameId]
    );
    if (result.rows.length === 0) return null;
    const row = result.rows[0] as { mime_type: string; image_data: Buffer };
    return {
      buffer: row.image_data,
      mimeType: row.mime_type || 'image/jpeg',
    };
  }

  public async appendVideoChunk(sessionId: string, chunkBuffer: Buffer): Promise<number> {
    if (!this.pool || !this.initialized) return 0;
    await this.pool.query(
      `INSERT INTO sw_video_chunks (session_id, byte_size, chunk_data) VALUES ($1, $2, $3)`,
      [sessionId, chunkBuffer.length, chunkBuffer]
    );
    const totalRes = await this.pool.query(
      `SELECT COALESCE(SUM(byte_size), 0)::bigint AS total_bytes FROM sw_video_chunks WHERE session_id = $1`,
      [sessionId]
    );
    return Number((totalRes.rows[0] as { total_bytes: string | number }).total_bytes || 0);
  }

  public async hasVideoRecording(sessionId: string): Promise<boolean> {
    if (!this.pool || !this.initialized) return false;
    const res = await this.pool.query(
      `SELECT 1 FROM sw_video_chunks WHERE session_id = $1 LIMIT 1`,
      [sessionId]
    );
    return res.rows.length > 0;
  }

  public async getVideoRecordingBuffer(sessionId: string): Promise<Buffer | null> {
    if (!this.pool || !this.initialized) return null;
    const res = await this.pool.query(
      `SELECT chunk_data FROM sw_video_chunks WHERE session_id = $1 ORDER BY id ASC`,
      [sessionId]
    );
    if (res.rows.length === 0) return null;
    const parts = res.rows.map((r: { chunk_data: Buffer }) => r.chunk_data);
    return Buffer.concat(parts);
  }

  public async getStats(): Promise<{
    sessionCount: number;
    frameCount: number;
    totalBytes: number;
  }> {
    if (!this.pool || !this.initialized) {
      return { sessionCount: 0, frameCount: 0, totalBytes: 0 };
    }
    const [sessRes, frameRes, chunkRes] = await Promise.all([
      this.pool.query(`SELECT COUNT(*)::int AS cnt FROM sw_sessions`),
      this.pool.query(`SELECT COUNT(*)::int AS cnt, COALESCE(SUM(byte_size), 0)::bigint AS bytes FROM sw_frames`),
      this.pool.query(`SELECT COALESCE(SUM(byte_size), 0)::bigint AS bytes FROM sw_video_chunks`),
    ]);

    return {
      sessionCount: Number((sessRes.rows[0] as { cnt: number }).cnt || 0),
      frameCount: Number((frameRes.rows[0] as { cnt: number }).cnt || 0),
      totalBytes:
        Number((frameRes.rows[0] as { bytes: string }).bytes || 0) +
        Number((chunkRes.rows[0] as { bytes: string }).bytes || 0),
    };
  }

  public async purgeExpiredSessions(): Promise<number> {
    if (!this.pool || !this.initialized) return 0;
    const res = await this.pool.query(
      `DELETE FROM sw_sessions
       WHERE created_at < NOW() - make_interval(days => retention_days)
       RETURNING id`
    );
    return res.rowCount ?? res.rows.length;
  }
}
