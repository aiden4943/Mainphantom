import {
  collection,
  doc,
  getDoc,
  getDocs,
  increment,
  limit,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import type { User } from 'firebase/auth';
import { db } from '../firebase';
import {
  asActionError,
  DEFAULT_COINS,
  DEFAULT_PLATFORM_SETTINGS,
  isOwnerEmail,
  pushAdminFeed,
  sanitizeText,
} from './common';

function generateUsernameBase(name: string, email: string, uid: string): string {
  const source = name && name !== 'Trader' ? name : email.split('@')[0] || 'trader';
  const cleaned = source.toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 16);
  return cleaned.length >= 3 ? cleaned : `trader_${uid.slice(0, 5).toLowerCase()}`;
}

export async function bootstrapUser(
  firebaseUser: User,
  refCodeRaw = ''
): Promise<{ isNew: boolean; role: string; username: string }> {
  try {
    const email = (firebaseUser.email || '').toLowerCase();
    const ownerMatch = isOwnerEmail(email);
    const refCodeInput = sanitizeText(refCodeRaw, 32, '').toUpperCase();

    // Read settings for referral bonus amount (fallback cleanly if unavailable)
    let referralBonus = DEFAULT_PLATFORM_SETTINGS.referralBonus;
    try {
      const settingsSnap = await getDoc(doc(db, 'settings', 'platform'));
      if (settingsSnap.exists()) {
        referralBonus = Number(settingsSnap.data().referralBonus ?? 15);
      }
    } catch {
      // Keep default
    }

    // Lookup optional referrer outside transaction
    let referrerUid: string | null = null;
    let referrerUsername = 'Trader';
    if (refCodeInput) {
      try {
        const refQuery = await getDocs(
          query(
            collection(db, 'users'),
            where('banned', '==', false),
            where('referralCode', '==', refCodeInput),
            limit(1)
          )
        );
        if (!refQuery.empty && refQuery.docs[0].id !== firebaseUser.uid) {
          referrerUid = refQuery.docs[0].id;
          referrerUsername = String(refQuery.docs[0].data().username || 'Trader');
        }
      } catch {
        // Ignore invalid referral lookup
      }
    }

    const userRef = doc(db, 'users', firebaseUser.uid);
    const walletRef = doc(db, 'users', firebaseUser.uid, 'private', 'wallet');
    const adminRef = doc(db, 'admins', firebaseUser.uid);

    let createdNewUser = false;

    const result = await runTransaction(db, async (tx) => {
      const [userSnap, walletSnap, adminSnap] = await Promise.all([
        tx.get(userRef),
        tx.get(walletRef),
        tx.get(adminRef),
      ]);

      const baseUsername = generateUsernameBase(firebaseUser.displayName || '', email, firebaseUser.uid);
      const uniqueUsername = `${baseUsername}_${firebaseUser.uid.slice(0, 4).toLowerCase()}`;
      const myReferralCode = `TX${firebaseUser.uid.slice(0, 6).toUpperCase()}`;

      // Existing user: keep balances intact; auto-elevate Site Owner email if needed
      if (userSnap.exists()) {
        const userData = userSnap.data();
        const currentRole = String(userData.role || 'user');
        const resolvedRole = ownerMatch ? 'owner' : currentRole;
        const resolvedUsername = String(userData.username || uniqueUsername);

        if (ownerMatch && currentRole !== 'owner') {
          tx.update(userRef, {
            role: 'owner',
            updatedAt: serverTimestamp(),
          });
        }

        if ((ownerMatch || resolvedRole === 'owner' || resolvedRole === 'admin') && !adminSnap.exists()) {
          tx.set(adminRef, {
            uid: firebaseUser.uid,
            email,
            username: resolvedUsername,
            role: resolvedRole === 'owner' ? 'owner' : 'admin',
            addedByUid: ownerMatch ? 'SYSTEM_OWNER' : firebaseUser.uid,
            addedByUsername: ownerMatch ? 'SYSTEM_OWNER' : resolvedUsername,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }

        if (walletSnap.exists()) {
          const walletData = walletSnap.data();
          const allowedWalletKeys = new Set([
            'uid', 'email', 'mainBalance', 'tradeProfitBalance',
            'bonusClaimed', 'totalDeposited', 'totalWithdrawn',
            'btcDepositAddress', 'solDepositAddress',
            'lastOpType', 'lastOpRef', 'updatedAt',
          ]);
          const hasExtraWalletKeys = Object.keys(walletData).some((k) => !allowedWalletKeys.has(k));
          const needsWalletRepair =
            walletData.uid !== firebaseUser.uid ||
            typeof walletData.email !== 'string' ||
            typeof walletData.mainBalance !== 'number' ||
            !Number.isFinite(walletData.mainBalance) ||
            typeof walletData.tradeProfitBalance !== 'number' ||
            !Number.isFinite(walletData.tradeProfitBalance) ||
            typeof walletData.bonusClaimed !== 'boolean' ||
            typeof walletData.totalDeposited !== 'number' ||
            !Number.isFinite(walletData.totalDeposited) ||
            typeof walletData.totalWithdrawn !== 'number' ||
            !Number.isFinite(walletData.totalWithdrawn) ||
            hasExtraWalletKeys;

          if (needsWalletRepair) {
            tx.set(walletRef, {
              uid: firebaseUser.uid,
              email: typeof walletData.email === 'string' && walletData.email ? walletData.email : email,
              mainBalance: Number.isFinite(Number(walletData.mainBalance)) ? Math.max(0, Number(walletData.mainBalance)) : 0,
              tradeProfitBalance: Number.isFinite(Number(walletData.tradeProfitBalance)) ? Math.max(0, Number(walletData.tradeProfitBalance)) : 0,
              bonusClaimed: Boolean(walletData.bonusClaimed),
              totalDeposited: Number.isFinite(Number(walletData.totalDeposited)) ? Math.max(0, Number(walletData.totalDeposited)) : 0,
              totalWithdrawn: Number.isFinite(Number(walletData.totalWithdrawn)) ? Math.max(0, Number(walletData.totalWithdrawn)) : 0,
              ...(typeof walletData.btcDepositAddress === 'string' && walletData.btcDepositAddress
                ? { btcDepositAddress: walletData.btcDepositAddress.slice(0, 128) }
                : {}),
              ...(typeof walletData.solDepositAddress === 'string' && walletData.solDepositAddress
                ? { solDepositAddress: walletData.solDepositAddress.slice(0, 128) }
                : {}),
              updatedAt: serverTimestamp(),
            });
          }

          return {
            isNew: false,
            role: resolvedRole,
            username: resolvedUsername,
          };
        }
      }

      createdNewUser = !userSnap.exists();
      const initialRole = ownerMatch ? 'owner' : 'user';

      if (!userSnap.exists()) {
        tx.set(userRef, {
          uid: firebaseUser.uid,
          username: uniqueUsername,
          displayName: firebaseUser.displayName || uniqueUsername,
          avatar: firebaseUser.photoURL || '',
          bio: '',
          role: initialRole,
          kycStatus: 'none',
          frozen: false,
          banned: false,
          referralCode: myReferralCode,
          referredBy: referrerUid || '',
          watchlist: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XAUUSD'],
          following: [],
          stats: {
            totalTrades: 0,
            winningTrades: 0,
            totalProfit: 0,
            bestTrade: 0,
          },
          preferences: {
            currency: 'USD',
            notifications: true,
            theme: 'dark',
            language: 'en',
          },
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        if (ownerMatch) {
          tx.set(adminRef, {
            uid: firebaseUser.uid,
            email,
            username: uniqueUsername,
            role: 'owner',
            addedByUid: 'SYSTEM_OWNER',
            addedByUsername: 'SYSTEM_OWNER',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      }

      if (!walletSnap.exists()) {
        // New users start at $0 Main Balance enforced by firestore.rules
        tx.set(walletRef, {
          uid: firebaseUser.uid,
          email,
          mainBalance: 0,
          tradeProfitBalance: 0,
          bonusClaimed: false,
          totalDeposited: 0,
          totalWithdrawn: 0,
          updatedAt: serverTimestamp(),
        });

        tx.set(doc(collection(db, 'notifications')), {
          uid: firebaseUser.uid,
          title: 'Welcome to PhantomTradex',
          message: 'Your account is live with $0.00 balance. Deposit funds to your Main Balance to start trading.',
          type: 'system',
          read: false,
          link: '/wallet?tab=deposit',
          createdAt: serverTimestamp(),
        });

        if (referrerUid) {
          const claimRef = doc(db, 'referral_claims', firebaseUser.uid);
          const refWalletRef = doc(db, 'users', referrerUid, 'private', 'wallet');
          tx.set(claimRef, {
            uid: firebaseUser.uid,
            referrerUid,
            bonusAmount: referralBonus,
            createdAt: serverTimestamp(),
          });
          tx.update(refWalletRef, {
            mainBalance: increment(referralBonus),
            lastOpType: 'referral_claim',
            lastOpRef: firebaseUser.uid,
            updatedAt: serverTimestamp(),
          });
          tx.set(doc(collection(db, 'transactions')), {
            uid: referrerUid,
            username: referrerUsername,
            type: 'referral',
            amount: referralBonus,
            balanceType: 'main',
            status: 'completed',
            note: `Referral reward for @${uniqueUsername}`,
            counterpartyUsername: uniqueUsername,
            createdAt: serverTimestamp(),
          });
          tx.set(doc(collection(db, 'notifications')), {
            uid: referrerUid,
            title: 'Referral Bonus Credited',
            message: `You earned $${referralBonus.toFixed(2)} because @${uniqueUsername} joined with your referral link.`,
            type: 'referral',
            read: false,
            link: '/referrals',
            createdAt: serverTimestamp(),
          });
        }
      }

      return {
        isNew: true,
        role: initialRole,
        username: uniqueUsername,
      };
    });

    if (createdNewUser) {
      await pushAdminFeed({
        category: 'signup',
        actorUid: firebaseUser.uid,
        actorUsername: result.username,
        summary: `New trader @${result.username} signed up`,
      });
    }

    // Ensure fresh Starter Tier database has default settings/platform and coins when owner/admin signs in
    if (result.role === 'owner' || result.role === 'admin') {
      try {
        const [settingsSnap, coinsSnap] = await Promise.all([
          getDoc(doc(db, 'settings', 'platform')),
          getDocs(query(collection(db, 'coins'), limit(1))),
        ]);
        if (!settingsSnap.exists()) {
          await setDoc(doc(db, 'settings', 'platform'), {
            ...DEFAULT_PLATFORM_SETTINGS,
            updatedAt: serverTimestamp(),
          });
        }
        if (coinsSnap.empty) {
          const batch = writeBatch(db);
          for (const coin of DEFAULT_COINS) {
            batch.set(doc(db, 'coins', coin.id), {
              ...coin,
              updatedAt: serverTimestamp(),
            });
          }
          await batch.commit();
        }
      } catch {
        // Non-fatal if already initialized or permission blocked
      }
    }

    return result;
  } catch (err) {
    throw asActionError(err);
  }
}
