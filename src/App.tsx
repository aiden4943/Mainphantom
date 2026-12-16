import React, { Suspense, lazy } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { LogOut, ShieldAlert } from 'lucide-react';
import { ErrorBoundary } from './components/ErrorBoundary';
import { AppLayout, SignInScreen } from './components/Layout';
import { SignalAutoSettler } from './components/SignalAutoSettler';
import { SkeletonBox } from './components/Skeleton';
import { ToastProvider } from './components/Toast';
import { AuthProvider, useAuth } from './hooks/useAuth';
import { MarketProvider } from './hooks/useMarketPrices';
import { PhantomProvider } from './hooks/usePhantomWallet';
import { isFirebaseConfigured } from './lib/firebase';

import { HomePage } from './pages/HomePage';

function isChunkLoadError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  return (
    msg.includes('Failed to fetch dynamically imported module') ||
    msg.includes('Importing a module script failed') ||
    msg.includes('Loading chunk') ||
    msg.includes('Unable to preload CSS')
  );
}

function lazyWithRetry<T extends React.ComponentType<any>>(
  factory: () => Promise<{ default: T }>
): React.LazyExoticComponent<T> {
  return lazy(async () => {
    const delays = [200, 600];
    let lastError: unknown;
    for (let attempt = 0; attempt <= delays.length; attempt++) {
      try {
        const mod = await factory();
        if (typeof window !== 'undefined') {
          try {
            window.sessionStorage.removeItem('pt_chunk_reload_at');
          } catch {
            // ignore storage access error
          }
        }
        return mod;
      } catch (err) {
        lastError = err;
        if (attempt < delays.length && isChunkLoadError(err)) {
          await new Promise((r) => window.setTimeout(r, delays[attempt]));
          continue;
        }
      }
    }
    if (typeof window !== 'undefined' && isChunkLoadError(lastError)) {
      try {
        const prev = Number(window.sessionStorage.getItem('pt_chunk_reload_at') || 0);
        if (!prev || Date.now() - prev > 15_000) {
          window.sessionStorage.setItem('pt_chunk_reload_at', String(Date.now()));
          window.location.reload();
          return new Promise<{ default: T }>(() => {});
        }
      } catch {
        // ignore storage access error
      }
    }
    throw lastError;
  });
}

const MarketsPage = lazyWithRetry(() => import('./pages/MarketsPage').then((m) => ({ default: m.MarketsPage })));
const TradePage = lazyWithRetry(() => import('./pages/TradePage').then((m) => ({ default: m.TradePage })));
const PositionsPage = lazyWithRetry(() => import('./pages/PositionsPage').then((m) => ({ default: m.PositionsPage })));
const WalletPage = lazyWithRetry(() => import('./pages/WalletPage').then((m) => ({ default: m.WalletPage })));
const TransactionsPage = lazyWithRetry(() => import('./pages/TransactionsPage').then((m) => ({ default: m.TransactionsPage })));
const CommunitiesPage = lazyWithRetry(() => import('./pages/CommunitiesPage').then((m) => ({ default: m.CommunitiesPage })));
const CommunityRoomPage = lazyWithRetry(() => import('./pages/CommunityRoomPage').then((m) => ({ default: m.CommunityRoomPage })));
const SignalsPage = lazyWithRetry(() => import('./pages/SignalsPage').then((m) => ({ default: m.SignalsPage })));
const HowItWorksPage = lazyWithRetry(() => import('./pages/HowItWorksPage').then((m) => ({ default: m.HowItWorksPage })));
const NotificationsPage = lazyWithRetry(() => import('./pages/NotificationsPage').then((m) => ({ default: m.NotificationsPage })));
const LeaderboardPage = lazyWithRetry(() => import('./pages/LeaderboardPage').then((m) => ({ default: m.LeaderboardPage })));
const ReferralsPage = lazyWithRetry(() => import('./pages/ReferralsPage').then((m) => ({ default: m.ReferralsPage })));
const ProfilePage = lazyWithRetry(() => import('./pages/ProfilePage').then((m) => ({ default: m.ProfilePage })));
const SupportPage = lazyWithRetry(() => import('./pages/SupportPage').then((m) => ({ default: m.SupportPage })));
const SettingsPage = lazyWithRetry(() => import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage })));
const AdminPage = lazyWithRetry(() => import('./pages/AdminPage').then((m) => ({ default: m.AdminPage })));

const PageLoader: React.FC = () => (
  <div className="max-w-7xl mx-auto p-4 lg:p-6 space-y-4">
    <SkeletonBox className="h-9 w-56 rounded-2xl" />
    <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
      <SkeletonBox className="h-28 rounded-3xl" />
      <SkeletonBox className="h-28 rounded-3xl" />
      <SkeletonBox className="h-28 rounded-3xl" />
    </div>
    <SkeletonBox className="h-64 rounded-3xl" />
  </div>
);

const AppShell: React.FC = () => {
  const { authReady, user, profile, logOut } = useAuth();

  if (!isFirebaseConfigured) {
    return (
      <div className="min-h-dvh bg-[#0B0B0F] text-[#F4F4F8] flex items-center justify-center p-6">
        <div className="max-w-md w-full rounded-3xl bg-[#14141B] border border-[#23232F] p-6 space-y-3">
          <ShieldAlert className="w-9 h-9 text-amber-400" />
          <h1 className="text-lg font-bold">Firebase Configuration Required</h1>
          <p className="text-sm text-zinc-400">
            Configure your new Firebase Web credentials in <code className="text-zinc-200">.env</code> using the{' '}
            <code className="text-zinc-200">VITE_FIREBASE_*</code> variables listed in{' '}
            <code className="text-zinc-200">.env.example</code>, then restart or redeploy.
          </p>
        </div>
      </div>
    );
  }

  if (!authReady) {
    return (
      <div className="min-h-dvh bg-[#0B0B0F] p-6 max-w-4xl mx-auto space-y-5">
        <SkeletonBox className="h-12 w-48 rounded-2xl" />
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <SkeletonBox className="h-28 rounded-3xl" />
          <SkeletonBox className="h-28 rounded-3xl" />
          <SkeletonBox className="h-28 rounded-3xl" />
        </div>
        <SkeletonBox className="h-72 rounded-3xl" />
      </div>
    );
  }

  if (!user) {
    return <SignInScreen />;
  }

  if (profile?.banned) {
    return (
      <div className="min-h-dvh bg-[#0B0B0F] text-[#F4F4F8] flex items-center justify-center p-6">
        <div className="max-w-md w-full rounded-3xl bg-[#14141B] border border-[#23232F] p-6 text-center space-y-4">
          <ShieldAlert className="w-10 h-10 text-[#EF4444] mx-auto" />
          <h1 className="text-xl font-bold">Account Restricted</h1>
          <p className="text-sm text-zinc-400">
            Access for @{profile.username} has been suspended by a site administrator.
          </p>
          <button
            type="button"
            onClick={() => void logOut()}
            className="w-full min-h-[44px] rounded-2xl bg-[#1C1C26] text-sm font-semibold text-zinc-200 flex items-center justify-center gap-2"
          >
            <LogOut className="w-4 h-4" />
            <span>Sign Out</span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <MarketProvider>
      <PhantomProvider>
        <SignalAutoSettler />
        <AppLayout>
          <Suspense fallback={<PageLoader />}>
            <Routes>
              <Route path="/" element={<HomePage />} />
              <Route path="/markets" element={<MarketsPage />} />
              <Route path="/trade" element={<TradePage />} />
              <Route path="/positions" element={<PositionsPage />} />
              <Route path="/wallet" element={<WalletPage />} />
              <Route path="/transactions" element={<TransactionsPage />} />
              <Route path="/communities" element={<CommunitiesPage />} />
              <Route path="/communities/:communityId" element={<CommunityRoomPage />} />
              <Route path="/signals" element={<SignalsPage />} />
              <Route path="/how-it-works" element={<HowItWorksPage />} />
              <Route path="/kyc" element={<Navigate to="/communities" replace />} />
              <Route path="/leaderboard" element={<LeaderboardPage />} />
              <Route path="/referrals" element={<ReferralsPage />} />
              <Route path="/notifications" element={<NotificationsPage />} />
              <Route path="/profile" element={<ProfilePage />} />
              <Route path="/support" element={<SupportPage />} />
              <Route path="/settings" element={<SettingsPage />} />
              <Route path="/admin" element={<AdminPage />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </Suspense>
        </AppLayout>
      </PhantomProvider>
    </MarketProvider>
  );
};

export default function App() {
  return (
    <ErrorBoundary>
      <ToastProvider>
        <AuthProvider>
          <BrowserRouter>
            <AppShell />
          </BrowserRouter>
        </AuthProvider>
      </ToastProvider>
    </ErrorBoundary>
  );
}
