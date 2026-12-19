import {
  collection,
  doc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  getDoc,
} from 'firebase/firestore';
import {
  auth,
  db,
  handleFirestoreError,
  OperationType,
} from './firebase';
import {
  DEFAULT_POLICY,
  SEED_AUDIT_LOGS,
  SEED_MARKERS,
  SEED_SESSIONS,
} from './seedData';
import type {
  AuditLogEntry,
  MonitoringSession,
  SessionMarker,
  WorkspacePolicy,
} from '../types/monitor';

const LS_SESSIONS_KEY = 'screenwatch_sessions_v1';
const LS_MARKERS_KEY = 'screenwatch_markers_v1';
const LS_AUDIT_KEY = 'screenwatch_audit_v1';
const LS_POLICY_KEY = 'screenwatch_policy_v1';

function readLocal<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeLocal<T>(key: string, value: T): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadLocalWorkspace() {
  return {
    sessions: readLocal<MonitoringSession[]>(LS_SESSIONS_KEY, SEED_SESSIONS),
    markersBySession: readLocal<Record<string, SessionMarker[]>>(LS_MARKERS_KEY, SEED_MARKERS),
    auditLogs: readLocal<AuditLogEntry[]>(LS_AUDIT_KEY, SEED_AUDIT_LOGS),
    policy: readLocal<WorkspacePolicy>(LS_POLICY_KEY, DEFAULT_POLICY),
  };
}

export function saveLocalWorkspace(data: {
  sessions?: MonitoringSession[];
  markersBySession?: Record<string, SessionMarker[]>;
  auditLogs?: AuditLogEntry[];
  policy?: WorkspacePolicy;
}) {
  if (data.sessions) writeLocal(LS_SESSIONS_KEY, data.sessions);
  if (data.markersBySession) writeLocal(LS_MARKERS_KEY, data.markersBySession);
  if (data.auditLogs) writeLocal(LS_AUDIT_KEY, data.auditLogs);
  if (data.policy) writeLocal(LS_POLICY_KEY, data.policy);
}

function isFirebaseReadyUser(): string | null {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return null;
  return user.uid;
}

export async function syncUserProfileToFirestore(): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return;

  const userPath = `users/${user.uid}`;
  try {
    const existingSnap = await getDoc(doc(db, 'users', user.uid));
    if (!existingSnap.exists()) {
      await setDoc(doc(db, 'users', user.uid), {
        uid: user.uid,
        displayName: (user.displayName || 'Workspace Operator').slice(0, 100),
        role: 'host',
        department: 'Operations',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(doc(db, 'users', user.uid), {
        displayName: (user.displayName || 'Workspace Operator').slice(0, 100),
        updatedAt: serverTimestamp(),
      });
    }
    if (user.email) {
      await setDoc(doc(db, 'users', user.uid, 'private', 'info'), {
        uid: user.uid,
        email: user.email.slice(0, 254),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, userPath);
  }
}

export async function loadFirestoreSessions(): Promise<MonitoringSession[] | null> {
  const uid = isFirebaseReadyUser();
  if (!uid) return null;

  try {
    const q = query(
      collection(db, 'sessions'),
      where('hostId', '==', uid),
      orderBy('createdAt', 'desc'),
      limit(30)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        ...data,
        createdAt: data.createdAt?.toDate ? data.createdAt.toDate().toISOString() : String(data.createdAt ?? ''),
        updatedAt: data.updatedAt?.toDate ? data.updatedAt.toDate().toISOString() : String(data.updatedAt ?? ''),
      } as MonitoringSession;
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'sessions');
  }
}

export async function loadFirestoreAuditLogs(): Promise<AuditLogEntry[] | null> {
  const uid = isFirebaseReadyUser();
  if (!uid) return null;

  try {
    const q = query(
      collection(db, 'auditLogs'),
      where('actorId', '==', uid),
      orderBy('createdAt', 'desc'),
      limit(60)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        ...data,
        createdAt: data.createdAt?.toDate ? data.createdAt.toDate().toISOString() : String(data.createdAt ?? ''),
      } as AuditLogEntry;
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'auditLogs');
  }
}

export async function createSessionInFirestore(session: MonitoringSession): Promise<void> {
  const uid = isFirebaseReadyUser();
  if (!uid) return;

  const path = `sessions/${session.id}`;
  try {
    await setDoc(doc(db, 'sessions', session.id), {
      id: session.id,
      title: session.title.slice(0, 140),
      hostId: uid,
      hostName: session.hostName.slice(0, 100),
      agentId: uid,
      agentDeviceName: session.agentDeviceName.slice(0, 100),
      captureMode: session.captureMode,
      targetFps: session.targetFps,
      resolution: session.resolution,
      maxDurationMinutes: session.maxDurationMinutes,
      status: 'pending_consent',
      consentGranted: false,
      warning15Sent: false,
      warning5Sent: false,
      windowTitleTracking: session.windowTitleTracking,
      allowAgentPause: session.allowAgentPause,
      retentionDays: session.retentionDays,
      estimatedStorageMb: session.estimatedStorageMb,
      actualBytes: 0,
      frameCount: 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateSessionFieldsInFirestore(
  sessionId: string,
  patch: Record<string, unknown>
): Promise<void> {
  const uid = isFirebaseReadyUser();
  if (!uid) return;

  const path = `sessions/${sessionId}`;
  try {
    await updateDoc(doc(db, 'sessions', sessionId), {
      ...patch,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function createMarkerInFirestore(marker: SessionMarker): Promise<void> {
  const uid = isFirebaseReadyUser();
  if (!uid) return;

  const path = `sessions/${marker.sessionId}/markers/${marker.id}`;
  try {
    const payload: Record<string, unknown> = {
      id: marker.id,
      sessionId: marker.sessionId,
      actorId: uid,
      type: marker.type,
      offsetSec: marker.offsetSec,
      label: marker.label.slice(0, 180),
      createdAt: serverTimestamp(),
    };
    if (marker.activeApp) payload.activeApp = marker.activeApp.slice(0, 120);
    if (marker.frameRef) payload.frameRef = marker.frameRef.slice(0, 240);

    await setDoc(doc(db, 'sessions', marker.sessionId, 'markers', marker.id), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function createAuditLogInFirestore(entry: AuditLogEntry): Promise<void> {
  const uid = isFirebaseReadyUser();
  if (!uid) return;

  const path = `auditLogs/${entry.id}`;
  try {
    await setDoc(doc(db, 'auditLogs', entry.id), {
      id: entry.id,
      sessionId: entry.sessionId,
      actorId: uid,
      actorName: entry.actorName.slice(0, 100),
      action: entry.action,
      deviceId: entry.deviceId.slice(0, 100),
      durationSec: Math.min(14400, Math.max(0, Math.round(entry.durationSec))),
      details: entry.details.slice(0, 300),
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function savePolicyInFirestore(policy: WorkspacePolicy): Promise<void> {
  const uid = isFirebaseReadyUser();
  if (!uid) return;

  const path = `policies/${policy.id}`;
  try {
    const existing = await getDoc(doc(db, 'policies', policy.id));
    if (!existing.exists()) {
      await setDoc(doc(db, 'policies', policy.id), {
        id: policy.id,
        defaultRetentionDays: policy.defaultRetentionDays,
        maxSessionMinutes: policy.maxSessionMinutes,
        allowAgentPause: policy.allowAgentPause,
        requireWindowTitleConsent: policy.requireWindowTitleConsent,
        defaultCaptureMode: policy.defaultCaptureMode,
        defaultFps: policy.defaultFps,
        updatedBy: uid,
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(doc(db, 'policies', policy.id), {
        defaultRetentionDays: policy.defaultRetentionDays,
        maxSessionMinutes: policy.maxSessionMinutes,
        allowAgentPause: policy.allowAgentPause,
        requireWindowTitleConsent: policy.requireWindowTitleConsent,
        defaultCaptureMode: policy.defaultCaptureMode,
        defaultFps: policy.defaultFps,
        updatedBy: uid,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}
