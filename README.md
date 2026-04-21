# DentalScan Engineering Challenge Submission

This repository contains my submission for the DentalScan full-stack engineering assessment.

## Assignment Summary

The challenge had two phases:

1. **Explore and audit the live demo**
   - Perform the 5-angle scan flow on the main website.
   - Identify UX/technical gaps and document them in an audit.
2. **Implement improvements in the provided starter kit**
   - Frontend scan enhancement with better guidance quality.
   - Backend notification trigger for scan completion.
   - Full-stack messaging flow between patient and clinic.

## What I Delivered

### 1) Product + UX Audit
- Added `audit.md` with findings from the demo and practical recommendations.
- Focused on:
  - false-positive captures
  - noisy/flickering error messaging
  - mobile camera stability constraints
  - better guidance and capture gating strategy

### 2) Scan Enhancement (Frontend)
- Implemented in `starter-kit/src/components/ScanningFlow.tsx`.
- Added:
  - centered face guide and mouth guide overlays
  - quality indicator (`Low`, `Medium`, `High`)
  - contextual guidance copy (`move left/right/up/down`, `move closer/farther`)
  - user-activity-based guidance updates (not just time progression)
  - manual override capture option with warnings
  - capture status feedback and per-step capture metadata

### 3) Notification System (Backend + State)
- Implemented in `starter-kit/src/app/api/notify/route.ts`.
- Behavior:
  - validates payload
  - when scan is completed, persists a `Notification` record
  - supports unread tracking via Prisma model
  - returns clear API response with notification id

### 4) Messaging System (Full-Stack)
- Implemented API in `starter-kit/src/app/api/messaging/route.ts`.
- Behavior:
  - `GET` fetches ordered thread history
  - `POST` validates and persists a new message
  - thread upsert logic ensures data integrity for new threads
- Integrated Quick Message panel in the post-scan view.
- Supports external `threadId` query param, with per-session fallback thread id.

### 5) Prisma Client Reliability
- Added shared Prisma singleton in `starter-kit/src/lib/prisma.ts` and updated routes to use it.
- This resolves route-level Prisma client import/runtime instability in this environment.

## Project Structure

- `audit.md` - UX/technical audit from demo exploration
- `docs/assignment.md` - original assignment brief
- `starter-kit/` - implementation workspace
  - `src/components/ScanningFlow.tsx`
  - `src/app/api/notify/route.ts`
  - `src/app/api/messaging/route.ts`
  - `src/lib/prisma.ts`

## Run Locally

```bash
cd starter-kit
npm install
npx prisma db push
npx prisma generate
npm run dev
```

Open `http://localhost:3000`.

## Quick Verification Checklist

- Complete 5 scan steps and confirm scan completion state.
- Verify notification rows in Prisma Studio (`npx prisma studio`).
- Send messages in quick-message panel and verify persistence after refresh.
