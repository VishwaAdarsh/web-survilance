# ScreenWatch Monitor Security Specification

## Data Invariants
1. **Master Gate & Ownership**: A `SessionMarker` under `/sessions/{sessionId}/markers/{markerId}` cannot be created or read unless the parent `/sessions/{sessionId}` exists and the caller is `hostId`, `agentId`, or an `admin`.
2. **PII Isolation**: User email is stored exclusively in `/users/{userId}/private/info` and is readable only by the owner (`userId == request.auth.uid`) or an authenticated verified admin.
3. **Privilege Escalation Prevention**: Users creating `/users/{userId}` can only assign themselves `host` or `agent` roles—never `admin`. Admin privileges require an explicit verified admin grant or bootstrapped verified admin email (`adarshrawat9679@gmail.com` with `email_verified == true`).
4. **Hard Session Cap & Bounds**: `maxDurationMinutes` must be between `15` and `240` (4-hour hard cap). `targetFps` must be between `1` and `15`. `retentionDays` must be in `[7, 30, 90]`.
5. **Terminal State Locking**: Once a `MonitoringSession` reaches `status == 'ended'`, non-admin users cannot transition it back to `active` or `paused` or alter session metrics.
6. **Immutability**: `AuditLogEntry` records are append-only (`allow update, delete: if false`) and `createdAt` / `hostId` / `id` fields on sessions cannot be altered after creation.
7. **Temporal Integrity**: `createdAt` and `updatedAt` on all writes must equal `request.time`.

## The Dirty Dozen Adversarial Payloads
1. **Shadow Update on Session**: `{ "status": "paused", "isVerified": true, "updatedAt": "<server>" }` -> Rejected by `affectedKeys().hasOnly(...)` and `keys().hasOnly(...)`.
2. **Self-Assigned Admin Role**: `POST /users/{uid}` with `{ "role": "admin" }` by non-admin -> Rejected by `role in ['host', 'agent']`.
3. **Email Spoofing Admin Bypass**: Token with `email: "adarshrawat9679@gmail.com"` and `email_verified: false` -> Rejected by `email_verified == true`.
4. **Cross-User PII Read**: Non-owner authenticated user reads `/users/{otherUid}/private/info` -> Rejected by `isOwner(userId) || isAdmin()`.
5. **Unbounded List Scraping**: Calling `list` on `/sessions` without filtering by own `hostId`/`agentId` -> Rejected because `allow list` enforces `resource.data.hostId == request.auth.uid || resource.data.agentId == request.auth.uid || isAdmin()`.
6. **ID Poisoning**: Document ID of 500 chars or containing `../` -> Rejected by `isValidId(id)`.
7. **4-Hour Cap Bypass**: Creating a session with `maxDurationMinutes: 600` -> Rejected by `maxDurationMinutes >= 15 && maxDurationMinutes <= 240`.
8. **Terminal State Re-Open**: Non-admin updating an `'ended'` session back to `'active'` -> Rejected by terminal state lock (`existing().status != 'ended'`).
9. **Spoofed Host Identity**: Creating a session with `hostId: "someone_else"` -> Rejected by `incoming().hostId == request.auth.uid`.
10. **Orphaned Marker Creation**: Creating `/sessions/nonexistent/markers/m1` -> Rejected by `exists(/databases/$(database)/documents/sessions/$(sessionId))`.
11. **Audit Log Tampering**: Updating or deleting `/auditLogs/{logId}` -> Rejected by `allow update, delete: if false`.
12. **Client-Forged Timestamp**: Creating a session with `createdAt` set to a past client timestamp instead of `request.time` -> Rejected by `incoming().createdAt == request.time`.
