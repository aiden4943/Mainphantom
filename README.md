# PhantomTradex — Multi-Asset Trading & Community Platform

Mobile-first trading terminal, real-time wallet & ledger, 508 live trading desks, KYC onboarding, and full admin operations built with **Vite + React 19 + TypeScript + Tailwind CSS v4**, **Firebase Auth & Cloud Firestore (Client SDK + Strict Rules)**, and **Google Gemini (`gemini-4-hydrogen`)**.

---

## 1. Architecture Overview

- **Pure Client Firebase SDK + Hardened `firestore.rules`**:
  - Works identically in AI Studio preview and Vercel on the Firebase Starter Tier — **no `firebase-admin`**, **no `FIREBASE_SERVICE_ACCOUNT`**, and **no IAM or billing upgrades** required.
  - All user onboarding, wallet deposits/withdrawals/transfers, leveraged trades & position settlement, KYC submissions/reviews, support tickets, admin actions, bot scheduling, and lease-coordinated ambient room chatter execute directly via authenticated client Firestore `runTransaction` / `writeBatch` calls validated by `firestore.rules` (using `getAfter()` balance conservation checks, zero-bonus `$0.00` account creation rule, room lock/kick rules, and admin checks).
- **Frontend**: Vite SPA (`src/`) with persistent Firestore offline/IndexedDB cache (`persistentLocalCache`), real-time `onSnapshot` listeners, `lightweight-charts` v5 candlestick charting, Binance WebSocket + OKX/FX live feeds, and PWA installability.
- **Stateless AI Endpoint (`/api/bot-reply.ts`)**: The only serverless function in `/api/`. Verifies Firebase ID tokens with Google public x509 certificates, calls Gemini (`gemini-4-hydrogen`) with the room conversation context, and returns reply text so the client writes the message to Firestore.

---

## 2. Environment Variables

Create `.env.local` locally or configure these in **Vercel → Project Settings → Environment Variables**:

| Variable | Required | Description |
| --- | --- | --- |
| `OWNER_EMAIL` | **Yes** | Site Owner email (`janny.will19@gmail.com`). |
| `VITE_OWNER_EMAIL` | **Yes** | Same email exposed to the client UI and security-checked on Owner elevation. |
| `GEMINI_API_KEY` | Recommended | Gemini API key used server-side by `/api/bot-reply.ts` (`gemini-4-hydrogen`). |
| `VITE_FIREBASE_API_KEY` ... `VITE_FIREBASE_DATABASE_ID` | Optional | Overrides `firebase-applet-config.json` if deploying with custom Firebase project values. |

Note: `FIREBASE_SERVICE_ACCOUNT` is **not** used and should not be set.

---

## 3. Firebase Setup Steps

1. **Authorized Domains (Critical for Google Sign-In)**
   In **Firebase Console → Authentication → Settings → Authorized domains**, add:
   - `localhost`
   - Your Vercel domain (e.g. `your-app.vercel.app`) and any custom domain.
2. **Deploy Security Rules & Composite Indexes**:
   `firestore.rules` has been deployed for this project; deploy composite indexes (and re-deploy rules anytime you change them) with:
   ```bash
   npx firebase-tools login
   npx firebase-tools deploy --only firestore:indexes
   npx firebase-tools deploy --only firestore:rules
   ```

---

## 4. Deploy to Vercel (GitHub Workflow)

1. Push this repository to GitHub (`main` branch).
2. Import the repository in **Vercel → Add New Project**.
3. Framework Preset: **Vite** (`npm run build`, output directory `dist`).
4. Add the Environment Variables listed in Section 2 (`OWNER_EMAIL`, `VITE_OWNER_EMAIL`, `GEMINI_API_KEY`).
5. Click **Deploy**. `vercel.json` automatically configures `/api/bot-reply.ts` as a serverless function and SPA fallback rewrites.
6. Sign in with your Owner Google account (`janny.will19@gmail.com`) and optionally tap **Admin Panel → Settings & Broadcast → Seed Default Config & Coins** to customize platform settings, custom assets, and community screenshot pools.

---

## 5. Local Development

```bash
npm install
npm run dev
```

Runs Vite on `http://localhost:3000` with built-in dev middleware bridging `/api/bot-reply` directly to `/api/bot-reply.ts`.
