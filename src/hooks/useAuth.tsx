import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import { collection, doc, limit, onSnapshot, orderBy, query, where } from 'firebase/firestore';
import { bootstrapUser } from '../lib/actions/authActions';
import { auth, db, googleProvider } from '../lib/firebase';
import { handleFirestoreError, OperationType } from '../lib/firestoreErrors';
import { DEFAULT_PLATFORM_SETTINGS, normalizePlatformSettings } from '../lib/actions/common';
import type { NotificationItem, PlatformSettings, UserMembership, UserProfile, UserWallet } from '../types';

interface AuthContextValue {
  authReady: boolean;
  user: User | null;
  profile: UserProfile | null;
  wallet: UserWallet | null;
  walletLoading: boolean;
  profileLoading: boolean;
  settings: PlatformSettings;
  memberships: Record<string, UserMembership>;
  notifications: NotificationItem[];
  unreadCount: number;
  isOwner: boolean;
  isSiteAdmin: boolean;
  isAnyAdmin: boolean;
  signingIn: boolean;
  bootstrapError: string | null;
  signInWithGoogle: () => Promise<void>;
  logOut: () => Promise<void>;
  retryBootstrap: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function getConfiguredOwnerEmails(): string[] {
  const raw = import.meta.env.VITE_OWNER_EMAIL || 'janny.will19@gmail.com,goal51510@gmail.com';
  return String(raw)
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [rawWallet, setRawWallet] = useState<UserWallet | null>(null);
  const [depositWalletOverride, setDepositWalletOverride] = useState<{
    btcDepositAddress?: string;
    solDepositAddress?: string;
  } | null>(null);
  const [profileLoading, setProfileLoading] = useState(true);
  const [walletLoading, setWalletLoading] = useState(true);
  const [settings, setSettings] = useState<PlatformSettings>(DEFAULT_PLATFORM_SETTINGS);
  const [memberships, setMemberships] = useState<Record<string, UserMembership>>({});
  const [personalNotifs, setPersonalNotifs] = useState<NotificationItem[]>([]);
  const [broadcastNotifs, setBroadcastNotifs] = useState<NotificationItem[]>([]);
  const [signingIn, setSigningIn] = useState(false);
  const [bootstrapError, setBootstrapError] = useState<string | null>(null);
  const bootstrappedUidRef = useRef<string | null>(null);

  // Capture referral code from query string if present
  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      const ref = params.get('ref');
      if (ref && /^[a-zA-Z0-9_-]{3,32}$/.test(ref)) {
        sessionStorage.setItem('tomx_ref', ref.toUpperCase());
      }
    } catch {
      // Ignore
    }
  }, []);

  const runBootstrap = useCallback(async (firebaseUser: User) => {
    try {
      setBootstrapError(null);
      const refCode = sessionStorage.getItem('tomx_ref') || '';
      await bootstrapUser(firebaseUser, refCode);
      bootstrappedUidRef.current = firebaseUser.uid;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to initialize account.';
      setBootstrapError(msg);
    }
  }, []);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (fbUser) => {
      setUser(fbUser);
      setAuthReady(true);
      if (!fbUser) {
        setProfile(null);
        setRawWallet(null);
        setDepositWalletOverride(null);
        setMemberships({});
        setPersonalNotifs([]);
        setBroadcastNotifs([]);
        setProfileLoading(false);
        setWalletLoading(false);
        bootstrappedUidRef.current = null;
        return;
      }

      setProfileLoading(true);
      setWalletLoading(true);
      if (bootstrappedUidRef.current !== fbUser.uid) {
        void runBootstrap(fbUser);
      }
    });
    return unsub;
  }, [runBootstrap]);

  // Attach real-time Firestore listeners once authenticated
  useEffect(() => {
    if (!authReady || !user) return;
    const uid = user.uid;

    const unsubProfile = onSnapshot(
      doc(db, 'users', uid),
      (snap) => {
        setProfile(snap.exists() ? (snap.data() as UserProfile) : null);
        setProfileLoading(false);
      },
      (err) => {
        handleFirestoreError(err, OperationType.GET, `users/${uid}`);
        setProfileLoading(false);
      }
    );

    const unsubWallet = onSnapshot(
      doc(db, 'users', uid, 'private', 'wallet'),
      (snap) => {
        setRawWallet(snap.exists() ? (snap.data() as UserWallet) : null);
        setWalletLoading(false);
      },
      (err) => {
        handleFirestoreError(err, OperationType.GET, `users/${uid}/private/wallet`);
        setWalletLoading(false);
      }
    );

    const unsubDepositWallet = onSnapshot(
      doc(db, 'settings', `deposit_wallet_${uid}`),
      (snap) => {
        if (!snap.exists()) {
          setDepositWalletOverride(null);
          return;
        }
        const data = snap.data();
        setDepositWalletOverride({
          btcDepositAddress:
            typeof data.btcDepositAddress === 'string' ? data.btcDepositAddress : undefined,
          solDepositAddress:
            typeof data.solDepositAddress === 'string' ? data.solDepositAddress : undefined,
        });
      },
      () => {
        // Non-fatal fallback to private/wallet fields
      }
    );

    const unsubMemberships = onSnapshot(
      collection(db, 'users', uid, 'memberships'),
      (snap) => {
        const map: Record<string, UserMembership> = {};
        snap.forEach((d) => {
          map[d.id] = d.data() as UserMembership;
        });
        setMemberships(map);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, `users/${uid}/memberships`)
    );

    const unsubSettings = onSnapshot(
      doc(db, 'settings', 'platform'),
      (snap) => {
        if (snap.exists()) {
          setSettings(normalizePlatformSettings(snap.data() as Record<string, unknown>));
        }
      },
      (err) => handleFirestoreError(err, OperationType.GET, 'settings/platform')
    );

    const unsubPersonalNotifs = onSnapshot(
      query(collection(db, 'notifications'), where('uid', '==', uid), orderBy('createdAt', 'desc'), limit(40)),
      (snap) => {
        setPersonalNotifs(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<NotificationItem, 'id'>) })));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'notifications/personal')
    );

    const unsubBroadcastNotifs = onSnapshot(
      query(collection(db, 'notifications'), where('uid', '==', 'ALL'), orderBy('createdAt', 'desc'), limit(15)),
      (snap) => {
        setBroadcastNotifs(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<NotificationItem, 'id'>) })));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'notifications/broadcast')
    );

    return () => {
      unsubProfile();
      unsubWallet();
      unsubDepositWallet();
      unsubMemberships();
      unsubSettings();
      unsubPersonalNotifs();
      unsubBroadcastNotifs();
    };
  }, [authReady, user]);

  const wallet = useMemo<UserWallet | null>(() => {
    if (!rawWallet && !depositWalletOverride) return null;
    const base: UserWallet = rawWallet || {
      uid: user?.uid || '',
      email: (user?.email || '').toLowerCase(),
      mainBalance: 0,
      tradeProfitBalance: 0,
      bonusClaimed: false,
      totalDeposited: 0,
      totalWithdrawn: 0,
    };
    const btcDepositAddress =
      typeof depositWalletOverride?.btcDepositAddress === 'string'
        ? depositWalletOverride.btcDepositAddress
        : String(base.btcDepositAddress || '');
    const solDepositAddress =
      typeof depositWalletOverride?.solDepositAddress === 'string'
        ? depositWalletOverride.solDepositAddress
        : String(base.solDepositAddress || '');
    return {
      ...base,
      btcDepositAddress,
      solDepositAddress,
    };
  }, [rawWallet, depositWalletOverride, user?.uid, user?.email]);

  const notifications = useMemo(() => {
    const merged = [...personalNotifs, ...broadcastNotifs];
    merged.sort((a, b) => {
      const am = (a.createdAt as { toMillis?: () => number } | undefined)?.toMillis?.() ?? 0;
      const bm = (b.createdAt as { toMillis?: () => number } | undefined)?.toMillis?.() ?? 0;
      return bm - am;
    });
    return merged.slice(0, 50);
  }, [personalNotifs, broadcastNotifs]);

  const unreadCount = useMemo(
    () => personalNotifs.filter((n) => !n.read).length,
    [personalNotifs]
  );

  const isOwner = useMemo(() => {
    const email = (user?.email || '').toLowerCase();
    return profile?.role === 'owner' || getConfiguredOwnerEmails().includes(email);
  }, [user?.email, profile?.role]);

  const isSiteAdmin = useMemo(
    () => isOwner || profile?.role === 'admin',
    [isOwner, profile?.role]
  );

  const isAnyAdmin = useMemo(
    () =>
      isSiteAdmin ||
      profile?.role === 'community_admin' ||
      Object.values(memberships).some((m) => m.status === 'approved' && m.role === 'admin'),
    [isSiteAdmin, profile?.role, memberships]
  );

  const signInWithGoogle = useCallback(async () => {
    if (signingIn) return;
    setSigningIn(true);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      const code = (err as { code?: string })?.code || '';
      if (code === 'auth/unauthorized-domain') {
        const host = typeof window !== 'undefined' ? window.location.hostname : 'this domain';
        throw new Error(
          `Domain "${host}" is not authorized for Google sign-in yet. Add it in Firebase Console → Authentication → Settings → Authorized domains.`
        );
      }
      if (code !== 'auth/popup-closed-by-user' && code !== 'auth/cancelled-popup-request') {
        throw err;
      }
    } finally {
      setSigningIn(false);
    }
  }, [signingIn]);

  const logOut = useCallback(async () => {
    await signOut(auth);
  }, []);

  const retryBootstrap = useCallback(async () => {
    if (user) {
      await runBootstrap(user);
    }
  }, [user, runBootstrap]);

  const value: AuthContextValue = {
    authReady,
    user,
    profile,
    wallet,
    walletLoading,
    profileLoading,
    settings,
    memberships,
    notifications,
    unreadCount,
    isOwner,
    isSiteAdmin,
    isAnyAdmin,
    signingIn,
    bootstrapError,
    signInWithGoogle,
    logOut,
    retryBootstrap,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
