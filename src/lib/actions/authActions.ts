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
    const isOwner = isOwnerEmail(email);
    const refCodeInput = sanitizeText(refCodeRaw, 32, '').toUpperCase();

    // Read settings for referral bonus amount (fallback cleanly if unavailable)
    let referralBonus = DEFAULT_PLATFORM_SETTINGS.referralBonus;
    try {
      const settingsSnap = await getDoc(doc(db, 'settings', 'platform'));
      if (settingsSnap.exists()) {
        referralBonus = Number(settingsSnap.data().referralBonus ?? 15);
      } else if (isOwner) {
        await writeBatch(db)
          .set(doc(db, 'settings', 'platform'), {
            ...DEFAULT_PLATFORM_SETTINGS,
            updatedAt: serverTimestamp(),
          })
          .commit()
          .catch(() => {});
      }
    } catch {
      // Keep default
    }

    if (isOwner) {
      try {
        const coinsCheck = await getDocs(query(collection(db, 'coins'), limit(1)));
        if (coinsCheck.empty) {
          const batch = writeBatch(db);
          for (const c of DEFAULT_COINS) {
            batch.set(doc(db, 'coins', c.id), { ...c, updatedAt: serverTimestamp() });
          }
          await batch.commit();
        }
      } catch {
        // Ignore non-fatal seed failure
      }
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
      const uniqueUsername =
        email === 'janny.will19@gmail.com'
          ? 'janny_will19'
          : `${baseUsername}_${firebaseUser.uid.slice(0, 4).toLowerCase()}`;
      const myReferralCode = `TX${firebaseUser.uid.slice(0, 6).toUpperCase()}`;

      // Existing user: repair legacy schema if needed and never overwrite balances
      if (userSnap.exists()) {
        const userData = userSnap.data();
        const currentRole = String(userData.role || 'user');
        const allowedKeys = new Set([
          'uid', 'username', 'displayName', 'avatar', 'bio', 'role',
          'kycStatus', 'frozen', 'banned', 'referralCode', 'referredBy',
          'watchlist', 'following', 'stats', 'preferences', 'createdAt', 'updatedAt',
        ]);
        const hasExtraKeys = Object.keys(userData).some((k) => !allowedKeys.has(k));
        const needsOwnerRepair =
          isOwner &&
          (currentRole !== 'owner' ||
            typeof userData.frozen !== 'boolean' ||
            typeof userData.banned !== 'boolean' ||
            !userData.kycStatus ||
            !userData.createdAt ||
            hasExtraKeys);

        if (needsOwnerRepair) {
          const validKyc = ['none', 'pending', 'approved', 'rejected'].includes(String(userData.kycStatus || ''))
            ? String(userData.kycStatus)
            : 'none';
          const repairedUsername =
            typeof userData.username === 'string' && userData.username.trim().length >= 2
              ? userData.username.trim().slice(0, 32)
              : uniqueUsername;
          tx.set(userRef, {
            uid: firebaseUser.uid,
            username: repairedUsername,
            displayName:
              typeof userData.displayName === 'string' && userData.displayName.trim().length >= 1
                ? userData.displayName.trim().slice(0, 64)
                : firebaseUser.displayName || repairedUsername,
            avatar: typeof userData.avatar === 'string' ? userData.avatar.slice(0, 120000) : firebaseUser.photoURL || '',
            bio: typeof userData.bio === 'string' ? userData.bio.slice(0, 240) : '',
            role: 'owner',
            kycStatus: validKyc,
            frozen: Boolean(userData.frozen),
            banned: Boolean(userData.banned),
            referralCode:
              typeof userData.referralCode === 'string' && userData.referralCode.trim()
                ? userData.referralCode.trim()
                : myReferralCode,
            referredBy: typeof userData.referredBy === 'string' ? userData.referredBy : '',
            watchlist: Array.isArray(userData.watchlist)
              ? userData.watchlist.filter((s: unknown) => typeof s === 'string').slice(0, 50)
              : ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XAUUSD'],
            following: Array.isArray(userData.following)
              ? userData.following.filter((s: unknown) => typeof s === 'string').slice(0, 50)
              : [],
            stats:
              userData.stats && typeof userData.stats === 'object'
                ? userData.stats
                : { totalTrades: 0, winningTrades: 0, totalProfit: 0, bestTrade: 0 },
            preferences:
              userData.preferences && typeof userData.preferences === 'object'
                ? userData.preferences
                : { currency: 'USD', notifications: true, theme: 'dark', language: 'en' },
            createdAt: userData.createdAt || serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }

        if ((isOwner || currentRole === 'admin' || currentRole === 'owner') && !adminSnap.exists()) {
          tx.set(adminRef, {
            uid: firebaseUser.uid,
            email,
            role: isOwner || currentRole === 'owner' ? 'owner' : 'admin',
            createdAt: serverTimestamp(),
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
            role: isOwner ? 'owner' : currentRole,
            username: String(userData.username || uniqueUsername),
          };
        }
      }

      createdNewUser = !userSnap.exists();

      if (!userSnap.exists()) {
        tx.set(userRef, {
          uid: firebaseUser.uid,
          username: uniqueUsername,
          displayName: firebaseUser.displayName || uniqueUsername,
          avatar: firebaseUser.photoURL || '',
          bio: '',
          role: isOwner ? 'owner' : 'user',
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

      if (isOwner && !adminSnap?.exists()) {
        tx.set(adminRef, {
          uid: firebaseUser.uid,
          email,
          role: 'owner',
          createdAt: serverTimestamp(),
        });
      }

      return {
        isNew: true,
        role: isOwner ? 'owner' : 'user',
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

    return result;
  } catch (err) {
    throw asActionError(err);
  }
}
