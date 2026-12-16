import React, { useState } from 'react';
import {
  Activity,
  ArrowDownToLine,
  ArrowLeftRight,
  ArrowUpFromLine,
  Bell,
  BookOpen,
  CandlestickChart as ChartIcon,
  Gift,
  HelpCircle,
  Home,
  LineChart,
  LogOut,
  Menu,
  MessageSquare,
  Radio,
  Receipt,
  Settings,
  ShieldAlert,
  Trophy,
  Wallet,
  X,
} from 'lucide-react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import { usePhantomWallet } from '../hooks/usePhantomWallet';
import { formatUsd } from '../lib/format';
import { UserAvatar } from './Avatar';
import { OfflineBanner, PWAInstallButton } from './PWAInstallButton';
import { PopupNotificationModal } from './PopupNotificationModal';
import { SkeletonBox } from './Skeleton';
import { useToast } from './Toast';
import { useBodyScrollLock } from '../lib/useBodyScrollLock';

interface NavLinkItem {
  to: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  adminOnly?: boolean;
}

const SIDEBAR_ITEMS: NavLinkItem[] = [
  { to: '/', label: 'Home', icon: Home },
  { to: '/markets', label: 'Markets', icon: LineChart },
  { to: '/trade', label: 'Trade', icon: ChartIcon },
  { to: '/positions', label: 'Positions', icon: Activity },
  { to: '/wallet', label: 'Wallet', icon: Wallet },
  { to: '/wallet?tab=deposit', label: 'Deposit', icon: ArrowDownToLine },
  { to: '/wallet?tab=withdraw', label: 'Withdraw', icon: ArrowUpFromLine },
  { to: '/wallet?tab=transfer', label: 'Transfer', icon: ArrowLeftRight },
  { to: '/transactions', label: 'Transactions', icon: Receipt },
  { to: '/communities', label: 'Communities', icon: MessageSquare },
  { to: '/signals', label: 'Signals', icon: Radio },
  { to: '/how-it-works', label: 'How this platform works', icon: BookOpen },
  { to: '/leaderboard', label: 'Leaderboard', icon: Trophy },
  { to: '/referrals', label: 'Referrals', icon: Gift },
  { to: '/notifications', label: 'Notifications', icon: Bell },
  { to: '/support', label: 'Support & Help', icon: HelpCircle },
  { to: '/settings', label: 'Settings', icon: Settings },
  { to: '/admin', label: 'Admin Panel', icon: ShieldAlert, adminOnly: true },
];

const BOTTOM_TABS = [
  { to: '/', label: 'Home', icon: Home },
  { to: '/markets', label: 'Markets', icon: LineChart },
  { to: '/trade', label: 'Trade', icon: ChartIcon },
  { to: '/communities', label: 'Communities', icon: MessageSquare },
  { to: '/wallet', label: 'Wallet', icon: Wallet },
];

export const SignInScreen: React.FC = () => {
  const { signInWithGoogle, signingIn } = useAuth();
  const { showToast } = useToast();
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleGoogleTap = async () => {
    setErrorMsg(null);
    try {
      await signInWithGoogle();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to complete Google sign-in.';
      setErrorMsg(msg);
      showToast(msg, 'error');
    }
  };

  return (
    <div className="min-h-dvh bg-[#0B0B0F] text-[#F4F4F8] flex flex-col justify-between p-6">
      <div className="max-w-md w-full mx-auto pt-10 space-y-8">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-2xl bg-[#14141B] border border-[#23232F] flex items-center justify-center">
            <span className="text-xl font-extrabold text-[#AB9FF2]">P</span>
          </div>
          <div>
            <h1 className="text-xl font-bold tracking-tight">PhantomTradex</h1>
            <p className="text-xs text-zinc-400">Multi-asset terminal &amp; trader desks</p>
          </div>
        </div>

        <div className="rounded-3xl bg-[#14141B] border border-[#23232F] p-6 sm:p-8 space-y-6">
          <div className="space-y-2">
            <h2 className="text-2xl font-bold tracking-tight text-balance">
              Trade live markets &amp; join verified desks
            </h2>
            <p className="text-sm text-zinc-400 leading-relaxed">
              Sign in with Google for instant portfolio access, real-time crypto &amp; FX charting, and timed desk signals.
            </p>
          </div>

          <div className="grid grid-cols-3 gap-2 text-center">
            <div className="rounded-2xl bg-[#1C1C26] p-3">
              <div className="text-base font-bold font-mono-tabular text-[#22C55E]">200x</div>
              <div className="text-[11px] text-zinc-400">Max Leverage</div>
            </div>
            <div className="rounded-2xl bg-[#1C1C26] p-3">
              <div className="text-base font-bold font-mono-tabular text-[#AB9FF2]">508</div>
              <div className="text-[11px] text-zinc-400">Live Desks</div>
            </div>
            <div className="rounded-2xl bg-[#1C1C26] p-3">
              <div className="text-base font-bold font-mono-tabular text-white">24/7</div>
              <div className="text-[11px] text-zinc-400">Live Markets</div>
            </div>
          </div>

          {errorMsg && (
            <div className="rounded-xl bg-red-500/10 border border-red-500/30 px-3.5 py-2.5 text-xs text-red-300">
              {errorMsg}
            </div>
          )}

          <button
            type="button"
            disabled={signingIn}
            onClick={() => void handleGoogleTap()}
            className="w-full min-h-[48px] rounded-2xl bg-[#AB9FF2] hover:bg-[#9687EB] active:scale-[0.99] text-[#0B0B0F] font-bold text-sm flex items-center justify-center gap-3 transition-all disabled:opacity-60"
          >
            <svg className="w-5 h-5" viewBox="0 0 24 24" aria-hidden="true">
              <path
                fill="currentColor"
                d="M21.35 11.1h-9.17v2.73h6.51c-.33 3.81-3.5 5.44-6.5 5.44C8.36 19.27 5 16.25 5 12c0-4.1 3.2-7.27 7.2-7.27c3.09 0 4.9 1.97 4.9 1.97L19 4.72S16.56 2 12.1 2C6.42 2 2.03 6.8 2.03 12c0 5.05 4.13 10 10.22 10c5.35 0 9.25-3.67 9.25-9.09c0-1.15-.15-1.81-.15-1.81Z"
              />
            </svg>
            <span>{signingIn ? 'Connecting Google...' : 'Continue with Google'}</span>
          </button>

          <PWAInstallButton />
        </div>
      </div>

      <p className="text-center text-[11px] text-zinc-500 max-w-md mx-auto pt-6">
        Leveraged market execution carries significant risk. Manage margin carefully.
      </p>
    </div>
  );
};

export const AppLayout: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { profile, wallet, walletLoading, unreadCount, isAnyAdmin, bootstrapError, retryBootstrap, logOut } = useAuth();
  const phantom = usePhantomWallet();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();

  // Full-screen room view hides bottom nav & global top bar on mobile so WhatsApp-style layout shines
  const isChatRoom = /^\/communities\/[^/]+$/.test(location.pathname);

  useBodyScrollLock(sidebarOpen);

  const isRouteActive = (to: string): boolean => {
    const [pathPart, queryPart] = to.split('?');
    if (queryPart) {
      return location.pathname === pathPart && location.search.includes(queryPart);
    }
    if (pathPart === '/') return location.pathname === '/';
    return location.pathname.startsWith(pathPart) && !location.search;
  };

  const renderSidebarBody = (onClose?: () => void) => (
    <div className="flex flex-col h-full bg-[#0E0E14] text-[#F4F4F8]">
      <div className="p-4 border-b border-[#23232F] space-y-3">
        <div className="flex items-center justify-between">
          <Link to="/" onClick={onClose} className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-[#AB9FF2] text-[#0B0B0F] flex items-center justify-center font-extrabold text-sm">
              P
            </div>
            <span className="font-bold text-base tracking-tight">PhantomTradex</span>
          </Link>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close navigation menu"
              className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-zinc-400 hover:text-white hover:bg-[#1C1C26]"
            >
              <X className="w-5 h-5" />
            </button>
          )}
        </div>

        {/* Rich Profile Card */}
        <div
          onClick={() => {
            navigate('/profile');
            onClose?.();
          }}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              navigate('/profile');
              onClose?.();
            }
          }}
          className="rounded-2xl bg-[#14141B] border border-[#23232F] p-3 flex items-center gap-3 cursor-pointer hover:border-[#AB9FF2]/50 transition-colors"
        >
          <UserAvatar
            src={profile?.avatar}
            name={profile?.displayName || profile?.username || 'Trader'}
            color="#AB9FF2"
          />
          <div className="min-w-0 flex-1">
            <div className="text-sm font-semibold truncate">@{profile?.username || 'trader'}</div>
            <div className="text-xs text-zinc-400 flex items-center gap-1.5">
              <span>{profile?.frozen ? 'Account Frozen' : 'Active Trader'}</span>
              {isAnyAdmin && (
                <>
                  <span>·</span>
                  <span className="text-[#AB9FF2] font-medium">Admin</span>
                </>
              )}
            </div>
          </div>
        </div>
      </div>

      <nav className="flex-1 min-h-0 overflow-y-auto ios-scroll px-3 py-3 space-y-0.5">
        {SIDEBAR_ITEMS.filter((item) => !item.adminOnly || isAnyAdmin).map((item) => {
          const Icon = item.icon;
          const active = isRouteActive(item.to);
          return (
            <Link
              key={item.to}
              to={item.to}
              onClick={onClose}
              className={`min-h-[42px] px-3 rounded-xl flex items-center gap-3 text-sm font-medium transition-colors whitespace-nowrap ${
                active
                  ? 'bg-[#AB9FF2]/15 text-[#AB9FF2]'
                  : 'text-zinc-300 hover:bg-[#1C1C26] hover:text-white'
              }`}
            >
              <Icon className="w-4 h-4 shrink-0" />
              <span className="flex-1 truncate">{item.label}</span>
              {item.to === '/notifications' && unreadCount > 0 && (
                <span className="font-mono-tabular text-xs font-semibold text-[#AB9FF2]">
                  {unreadCount}
                </span>
              )}
            </Link>
          );
        })}
      </nav>

      <div className="p-3 border-t border-[#23232F] space-y-2">
        <PWAInstallButton />
        <button
          type="button"
          onClick={() => {
            onClose?.();
            void logOut();
          }}
          className="w-full min-h-[44px] px-3 rounded-xl flex items-center gap-3 text-sm font-medium text-red-400 hover:bg-red-500/10 transition-colors"
        >
          <LogOut className="w-4 h-4 shrink-0" />
          <span>Log out</span>
        </button>
      </div>
    </div>
  );

  return (
    <div className={`${isChatRoom ? 'h-dvh overflow-hidden' : 'min-h-dvh'} bg-[#0B0B0F] text-[#F4F4F8] flex`}>
      {/* Desktop Persistent Sidebar */}
      <aside className="hidden lg:block w-[260px] shrink-0 border-r border-[#23232F] sticky top-0 h-dvh">
        {renderSidebarBody()}
      </aside>

      {/* Mobile / Tablet Slide-over Sidebar */}
      {sidebarOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex overscroll-none">
          <div
            className="fixed inset-0 bg-black/70 backdrop-blur-sm"
            onClick={() => setSidebarOpen(false)}
          />
          <div className="relative w-72 max-w-[84vw] h-full border-r border-[#23232F] z-10 shadow-2xl">
            {renderSidebarBody(() => setSidebarOpen(false))}
          </div>
        </div>
      )}

      {/* Main Column */}
      <div className={`flex-1 min-w-0 flex flex-col ${isChatRoom ? 'h-dvh overflow-hidden' : 'min-h-dvh'}`}>
        <OfflineBanner />

        {bootstrapError && (
          <div className="bg-amber-500/15 border-b border-amber-500/30 px-4 py-2 text-xs text-amber-200 flex items-center justify-between gap-3">
            <span>{bootstrapError}</span>
            <button
              type="button"
              onClick={() => void retryBootstrap()}
              className="px-3 py-1 rounded-lg bg-amber-400 text-[#0B0B0F] font-semibold whitespace-nowrap shrink-0"
            >
              Retry
            </button>
          </div>
        )}

        {/* Top Bar (hidden on mobile inside full-screen chat rooms) */}
        <header
          className={`${
            isChatRoom ? 'hidden lg:flex' : 'flex'
          } sticky top-0 z-30 h-14 px-4 lg:px-6 bg-[#0B0B0F]/90 backdrop-blur-md border-b border-[#23232F] items-center justify-between gap-3 pt-safe`}
        >
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setSidebarOpen(true)}
              aria-label="Open menu"
              className="lg:hidden min-h-[44px] min-w-[44px] -ml-2 flex items-center justify-center rounded-xl hover:bg-[#14141B]"
            >
              <UserAvatar
                src={profile?.avatar}
                name={profile?.displayName || profile?.username || 'Trader'}
                size="sm"
                color="#AB9FF2"
              />
            </button>
            <button
              type="button"
              onClick={() => setSidebarOpen(true)}
              aria-label="Open sidebar"
              className="lg:hidden min-h-[40px] min-w-[40px] hidden sm:flex items-center justify-center rounded-xl text-zinc-400 hover:text-white"
            >
              <Menu className="w-5 h-5" />
            </button>
            <Link to="/wallet" className="flex flex-col min-w-0">
              <span className="text-[11px] text-zinc-400 leading-none">
                {phantom.connected ? 'Main Balance · Phantom' : 'Main Balance'}
              </span>
              {walletLoading ? (
                <SkeletonBox className="h-4 w-20 mt-1" />
              ) : (
                <span className="text-sm font-bold font-mono-tabular text-white truncate">
                  {formatUsd((wallet?.mainBalance ?? 0) + phantom.phantomUsdBalance)}
                </span>
              )}
            </Link>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {isAnyAdmin && !location.pathname.startsWith('/admin') && (
              <Link
                to="/admin"
                className="min-h-[36px] px-3 rounded-xl bg-[#AB9FF2]/15 text-[#AB9FF2] border border-[#AB9FF2]/30 text-xs font-semibold flex items-center gap-1.5 hover:bg-[#AB9FF2]/25 transition-colors whitespace-nowrap shrink-0"
              >
                <ShieldAlert className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Switch to Admin Panel</span>
                <span className="sm:hidden">Admin</span>
              </Link>
            )}

            <Link
              to="/notifications"
              aria-label="Notifications"
              className="relative min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl hover:bg-[#14141B] text-zinc-300"
            >
              <Bell className="w-5 h-5" />
              {unreadCount > 0 && (
                <span className="absolute top-1.5 right-1.5 min-w-[16px] h-4 px-1 rounded-full bg-[#AB9FF2] text-[#0B0B0F] font-mono-tabular text-[10px] font-bold flex items-center justify-center">
                  {unreadCount > 9 ? '9+' : unreadCount}
                </span>
              )}
            </Link>
          </div>
        </header>

        {/* Main Viewport */}
        <main className={`flex-1 min-w-0 ${isChatRoom ? 'min-h-0 flex flex-col overflow-hidden' : 'pb-24 lg:pb-8'}`}>
          {children}
        </main>

        {/* Mobile Bottom Navigation */}
        {!isChatRoom && (
          <nav
            aria-label="Primary mobile navigation"
            className="lg:hidden fixed bottom-0 left-0 right-0 z-40 bg-[#0E0E14]/95 backdrop-blur-md border-t border-[#23232F] pb-safe"
          >
            <div className="grid grid-cols-5 h-16 items-center">
              {BOTTOM_TABS.map((tab) => {
                const Icon = tab.icon;
                const active =
                  tab.to === '/'
                    ? location.pathname === '/'
                    : location.pathname.startsWith(tab.to);
                return (
                  <Link
                    key={tab.to}
                    to={tab.to}
                    className={`min-h-[44px] flex flex-col items-center justify-center gap-1 transition-colors ${
                      active ? 'text-[#AB9FF2]' : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    <Icon className="w-5 h-5" />
                    <span className="text-[11px] font-medium leading-none">{tab.label}</span>
                  </Link>
                );
              })}
            </div>
          </nav>
        )}
        {/* Live Admin Popup Modal */}
        <PopupNotificationModal />
      </div>
    </div>
  );
};
