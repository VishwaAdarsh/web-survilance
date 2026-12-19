# ScreenWatch Monitor

Consent-first continuous screen monitoring, adaptive capture, live WebSocket relay, and timeline playback console designed for 2 to 4 hour sessions.

## Features

- **Consent-First Sessions:** Explicit agent consent flow with configurable duration caps (15–240 min), pause controls, and window-title tracking toggle.
- **Adaptive Capture Engine:** Supports `adaptive_video` and `delta_keyframes` capture modes at 720p/1080p (`1–15` FPS), pixel-delta filtering, and `MediaRecorder` WebM chunk uploads.
- **Live Relay & Presence:** Real-time WebSocket relay (`/ws`) with heartbeat monitoring, viewer counts, room state sync, and control commands (`pause`, `resume`, `stop`).
- **Timeline Playback & Export:** Frame-by-frame scrubber with markers (`start`, `keyframe`, `window_change`, `pause`, `resume`, `warning_15m`, `warning_5m`, `bookmark`, `stop`), WebM playback, and JSON manifest export.
- **Audit Logs & Policies:** Append-only audit events, workspace retention policies (`7`, `30`, or `90` days), and automated retention purging.
- **Hybrid Storage:** Optional PostgreSQL / Databricks Lakebase persistence with automatic local ring-disk fallback and Firebase Auth/Firestore integration.

## Tech Stack

- **Frontend:** React 19, TypeScript, Vite 8, Tailwind CSS v4, `lucide-react`, `motion`
- **Backend:** Express 4, `ws` (WebSocket), `tsx`
- **Storage & Auth:** Firebase Auth & Firestore, optional PostgreSQL / Databricks Lakebase (`pg`), local disk fallback

## Project Structure

```text
├── server.ts                  # Express API, WebSocket relay, Vite dev/prod server
├── src/
│   ├── App.tsx                # Host workspace and remote agent router
│   ├── components/            # LiveMonitor, RemoteAgent, Playback, AuditLog, Policies, Modals
│   ├── db/lakebase.ts         # Optional PostgreSQL / Lakebase storage adapter
│   ├── lib/
│   │   ├── captureEngine.ts   # Screen capture, delta detection, chunk upload loop
│   │   ├── firebase.ts        # Firebase Auth & Firestore setup
│   │   ├── sessionEngine.ts   # Clock, budget, delta, reconnect & URL helpers
│   │   └── storageService.ts  # Firestore & local workspace persistence helpers
│   └── types/monitor.ts       # Shared TypeScript interfaces
├── firestore.rules            # Firestore security rules
├── firestore.rules.test.ts    # Security rules test file
├── firebase-blueprint.json    # Firestore entity schema blueprint
├── firebase-config.json       # Firebase client web configuration
└── security_spec.md           # Data invariants & adversarial payload specs
```

## Getting Started

### Prerequisites

- Node.js 18+ (or Bun)
- Firebase project with Authentication (Google Sign-In) and Firestore enabled (configure `firebase-config.json` with your project credentials)

### Installation

```bash
npm install
```

### Environment Variables

Copy `.env.example` to `.env` and configure any optional values:

```bash
cp .env.example .env
```

| Variable | Required | Description |
| --- | --- | --- |
| `DATABASE_URL` | No | PostgreSQL / Databricks Lakebase connection URI for durable frame and video storage |
| `LAKEBASE_DATABASE_URL` | No | Alternative URI variable checked before `DATABASE_URL` |
| `NODE_ENV` | No | Set to `production` to serve the built `dist/` bundle |

When no database URL is provided, captured frames and recordings automatically fall back to local disk storage in `.screenwatch_data/`.

### Development

```bash
npm run dev
```

The server starts on `http://localhost:3000` (API + WebSocket relay + Vite dev middleware).

### Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Start Express + WebSocket + Vite dev server via `tsx` |
| `npm run build` | Build production frontend bundle to `dist/` |
| `npm run preview` | Preview the built frontend locally |
| `npm run lint` | Type-check the project (`tsc --noEmit`) |

## API & WebSocket Overview

- `GET /api/health` — Service and database connectivity status
- `GET /api/storage/status` — Active storage engine and usage counters
- `POST /api/storage/purge` — Purge sessions exceeding configured retention days
- `POST /api/sessions` — Create a monitoring session and generate a `joinToken`
- `GET /api/sessions/:id` — Fetch session metadata (requires `token` / `x-session-token`)
- `PATCH /api/sessions/:id` — Update session state/metrics (requires `token` / `x-session-token`)
- `GET /api/sessions/:id/frames` & `POST /api/sessions/:id/frames` — List or upload captured frames
- `GET /api/sessions/:id/frames/:frameId` — Retrieve a stored frame image
- `POST /api/sessions/:id/chunks` & `GET /api/sessions/:id/recording` — Append/stream WebM recording
- `GET /api/sessions/:id/export` — Download JSON manifest export
- `WS /ws` — Real-time room join, `telemetry:update` / `telemetry:sync`, `presence:update`, and `control:command`

## Security

See [security_spec.md](security_spec.md) and [firestore.rules](firestore.rules) for the Firestore ownership, PII isolation, session duration cap, terminal-state locking, and append-only audit log rules.
