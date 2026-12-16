import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { BOT_PERSONAS, makeDefaultScreenshotDataUrl } from '../botContent';
import { callApi } from '../apiClient';
import { auth, db } from '../firebase';
import { isValidSolanaAddress } from '../solanaConfig';
import type {
  DepositCryptoCoin,
  DepositTxVerification,
  NotificationSeverity,
  UserProfile,
  UserWallet,
} from '../../types';
import { buildTxClaimId } from './walletActions';
import {
  asActionError,
  createNotification,
  DEFAULT_COINS,
  DEFAULT_PLATFORM_SETTINGS,
  isOwnerEmail,
  pushAdminFeed,
  pushAuditLog,
  requireAuthUser,
  safeNum,
  sanitizeId,
  sanitizeText,
} from './common';

async function getAdminUsername(uid: string): Promise<string> {
  const snap = await getDoc(doc(db, 'users', uid));
  return String(snap.data()?.username || 'Admin');
}

async function verifySiteAdminAccess(
  uid: string,
  email?: string | null
): Promise<{ adminUsername: string }> {
  const [adminDocSnap, userDocSnap] = await Promise.all([
    getDoc(doc(db, 'admins', uid)),
    getDoc(doc(db, 'users', uid)),
  ]);
  const userData = userDocSnap.data();
  const role = String(userData?.role || 'user');
  const allowed =
    isOwnerEmail(email) || adminDocSnap.exists() || role === 'admin' || role === 'owner';
  if (!allowed) {
    throw new Error('Only authorized site admins can perform this action.');
  }
  return {
    adminUsername: String(userData?.username || 'Admin'),
  };
}

function resolveDepositTimestampMs(raw: unknown): number | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return raw;
  }
  if (raw && typeof raw === 'object') {
    const withToMillis = raw as { toMillis?: () => number; seconds?: number };
    if (typeof withToMillis.toMillis === 'function') {
      const ms = withToMillis.toMillis();
      return Number.isFinite(ms) && ms > 0 ? ms : undefined;
    }
    if (typeof withToMillis.seconds === 'number' && Number.isFinite(withToMillis.seconds)) {
      return withToMillis.seconds * 1000;
    }
  }
  return undefined;
}

async function runOnChainDepositVerification(
  depRef: ReturnType<typeof doc>,
  dep: Record<string, unknown>
): Promise<DepositTxVerification> {
  const coin: DepositCryptoCoin =
    String(dep.coin || (String(dep.network || '').toUpperCase().includes('SOL') ? 'SOL' : 'BTC')).toUpperCase() === 'SOL'
      ? 'SOL'
      : 'BTC';
  const txHash = String(dep.txHash || '').trim();
  const address = String(dep.address || '').trim();
  const expectedCrypto = Number(dep.cryptoAmount || 0);
  const minBlockTimeMs = resolveDepositTimestampMs(dep.createdAt);

  if (!txHash) {
    throw new Error('No transaction hash has been submitted by the user yet.');
  }
  if (!address) {
    throw new Error('Receiving wallet address is missing on this deposit record.');
  }
  if (!Number.isFinite(expectedCrypto) || expectedCrypto <= 0) {
    throw new Error('This deposit has no quoted crypto amount to verify on-chain.');
  }

  const resp = await callApi<{ ok?: boolean; verification?: DepositTxVerification }>(
    'verify-deposit',
    {
      coin,
      txHash,
      expectedAddress: address,
      expectedCrypto,
      ...(minBlockTimeMs ? { minBlockTimeMs } : {}),
    },
    { retries: 1 }
  );

  if (!resp.verification) {
    throw new Error('Blockchain verification did not return a result.');
  }

  await updateDoc(depRef, {
    txVerification: resp.verification,
    updatedAt: serverTimestamp(),
  });

  return resp.verification;
}

export async function verifyDepositOnChain(depositIdRaw: string): Promise<DepositTxVerification> {
  try {
    const user = requireAuthUser();
    await verifySiteAdminAccess(user.uid, user.email);
    const depositId = sanitizeId(depositIdRaw, 'deposit');
    const depRef = doc(db, 'deposits', depositId);
    const depSnap = await getDoc(depRef);
    if (!depSnap.exists()) throw new Error('Deposit request not found.');
    return await runOnChainDepositVerification(depRef, depSnap.data() as Record<string, unknown>);
  } catch (err) {
    throw asActionError(err);
  }
}

export async function reviewDeposit(params: {
  depositId: string;
  decision: 'under_review' | 'confirmed' | 'approved' | 'rejected';
  adminNote?: string;
  allowManualOverride?: boolean;
}): Promise<{ decision: 'under_review' | 'confirmed' | 'rejected' }> {
  try {
    const user = requireAuthUser();
    const { adminUsername } = await verifySiteAdminAccess(user.uid, user.email);
    const depositId = sanitizeId(params.depositId, 'deposit');
    const decision: 'under_review' | 'confirmed' | 'rejected' =
      params.decision === 'confirmed' || params.decision === 'approved'
        ? 'confirmed'
        : params.decision === 'under_review'
          ? 'under_review'
          : 'rejected';
    const allowManualOverride = Boolean(params.allowManualOverride);
    const adminNote = sanitizeText(params.adminNote, 240, '');
    const depRef = doc(db, 'deposits', depositId);

    let verifiedProof: DepositTxVerification | null = null;
    let verifiedTxHash = '';

    if (decision === 'confirmed') {
      const preSnap = await getDoc(depRef);
      if (!preSnap.exists()) throw new Error('Deposit request not found.');
      const preDep = preSnap.data() as Record<string, unknown>;
      if (preDep.status !== 'pending' && preDep.status !== 'under_review') {
        throw new Error(`Deposit was already ${String(preDep.status)}.`);
      }

      verifiedTxHash = String(preDep.txHash || '').trim();
      if (verifiedTxHash) {
        try {
          verifiedProof = await runOnChainDepositVerification(depRef, preDep);
          if (verifiedProof.recommendedStatus === 'rejected') {
            throw new Error(
              `Cannot confirm & accept: ${verifiedProof.note || 'Transaction failed on-chain checks.'}`
            );
          }
          if (
            !allowManualOverride &&
            (!verifiedProof.verified ||
              !verifiedProof.matchedAddress ||
              !verifiedProof.amountMatched ||
              verifiedProof.confirmations < 1)
          ) {
            throw new Error(
              `Cannot confirm & credit yet: ${verifiedProof.note || 'On-chain transfer is not confirmed yet.'}`
            );
          }
        } catch (verifyErr) {
          const msg = verifyErr instanceof Error ? verifyErr.message : '';
          if (msg.startsWith('Cannot confirm & accept:') || !allowManualOverride) {
            throw verifyErr;
          }
          verifiedProof = null;
        }
      }
    }

    let targetUid = '';
    let targetUsername = '';
    let amount = 0;

    await runTransaction(db, async (tx) => {
      const depSnap = await tx.get(depRef);
      if (!depSnap.exists()) throw new Error('Deposit request not found.');
      const dep = depSnap.data();
      if (dep.status !== 'pending' && dep.status !== 'under_review') {
        throw new Error(`Deposit was already ${dep.status}.`);
      }

      targetUid = String(dep.uid);
      targetUsername = String(dep.username || 'Trader');
      amount = Number(dep.usdAmount ?? dep.amount ?? 0);

      const walletRef = doc(db, 'users', targetUid, 'private', 'wallet');
      const walletSnap = await tx.get(walletRef);
      if (decision === 'confirmed' && !walletSnap.exists()) {
        throw new Error('User wallet not found.');
      }

      let nextClaimId = String(dep.txClaimId || '');
      const cleanTxHash = String(dep.txHash || '').trim();
      if (decision === 'confirmed') {
        if (cleanTxHash !== verifiedTxHash) {
          throw new Error('Deposit transaction changed during verification. Please retry verification.');
        }
        if (cleanTxHash && !verifiedProof?.verified && !allowManualOverride) {
          throw new Error('On-chain verification incomplete. Retry verification or confirm manually.');
        }
        if (cleanTxHash && !nextClaimId) {
          const coin: DepositCryptoCoin =
            String(dep.coin || (String(dep.network || '').toUpperCase().includes('SOL') ? 'SOL' : 'BTC')).toUpperCase() === 'SOL'
              ? 'SOL'
              : 'BTC';
          nextClaimId = buildTxClaimId(coin, cleanTxHash);
          const claimRef = doc(db, 'deposit_tx_claims', nextClaimId);
          const claimSnap = await tx.get(claimRef);
          if (claimSnap.exists()) {
            throw new Error('Duplicate transaction hash detected — this txHash was already credited.');
          }
          tx.set(claimRef, {
            claimId: nextClaimId,
            depositId,
            uid: targetUid,
            coin,
            txHash: cleanTxHash,
            createdAt: serverTimestamp(),
          });
        }
      }

      if (decision === 'under_review') {
        tx.update(depRef, {
          status: 'under_review',
          adminNote,
          reviewedBy: user.uid,
          updatedAt: serverTimestamp(),
        });
        return;
      }

      tx.update(depRef, {
        status: decision,
        ...(nextClaimId ? { txClaimId: nextClaimId } : {}),
        ...(decision === 'confirmed' && verifiedProof ? { txVerification: verifiedProof } : {}),
        adminNote,
        reviewedBy: user.uid,
        updatedAt: serverTimestamp(),
      });

      if (decision === 'confirmed' && walletSnap.exists()) {
        const curMain = Number(walletSnap.data().mainBalance || 0);
        const curDep = Number(walletSnap.data().totalDeposited || 0);
        tx.update(walletRef, {
          mainBalance: Number((curMain + amount).toFixed(2)),
          totalDeposited: Number((curDep + amount).toFixed(2)),
          updatedAt: serverTimestamp(),
        });
      }

      tx.set(doc(collection(db, 'transactions')), {
        uid: targetUid,
        username: targetUsername,
        type: 'deposit',
        amount,
        balanceType: 'main',
        status: decision === 'confirmed' ? 'completed' : 'rejected',
        note:
          decision === 'confirmed'
            ? `Deposit confirmed (${dep.network}${dep.cryptoAmount && dep.coin ? ` · ${dep.cryptoAmount} ${dep.coin}` : ''})`
            : `Deposit rejected${adminNote ? `: ${adminNote}` : ''}`,
        counterpartyUsername: '',
        createdAt: serverTimestamp(),
      });
    });

    const titleMap = {
      under_review: 'Deposit Under Review',
      confirmed: 'Deposit Confirmed',
      rejected: 'Deposit Rejected',
    } as const;
    const msgMap = {
      under_review: `Your deposit of $${amount.toFixed(2)} has been placed Under Review by our compliance desk.`,
      confirmed: `Your deposit of $${amount.toFixed(2)} has been verified and credited to your Main Balance.`,
      rejected: `Your deposit of $${amount.toFixed(2)} was rejected. ${adminNote || 'Contact support for details.'}`,
    } as const;
    const typeMap = {
      under_review: 'deposit_pending',
      confirmed: 'deposit_approved',
      rejected: 'deposit_rejected',
    } as const;

    await Promise.all([
      createNotification({
        uid: targetUid,
        title: titleMap[decision],
        message: msgMap[decision],
        type: typeMap[decision],
        link: '/wallet',
      }),
      pushAuditLog({
        adminUid: user.uid,
        adminUsername,
        action: `deposit_${decision}`,
        targetId: depositId,
        details: `${decision} $${amount.toFixed(2)} deposit for @${targetUsername}`,
      }),
      pushAdminFeed({
        category: 'deposit',
        actorUid: user.uid,
        actorUsername: adminUsername,
        summary: `Admin @${adminUsername} marked $${amount.toFixed(2)} deposit for @${targetUsername} as ${decision}`,
      }),
    ]);

    return { decision };
  } catch (err) {
    throw asActionError(err);
  }
}

export async function reviewWithdrawal(params: {
  withdrawalId: string;
  decision: 'approved' | 'rejected';
  adminNote?: string;
}): Promise<{ decision: 'approved' | 'rejected' }> {
  try {
    const user = requireAuthUser();
    const withdrawalId = sanitizeId(params.withdrawalId, 'withdrawal');
    const decision = params.decision === 'approved' ? 'approved' : 'rejected';
    const adminNote = sanitizeText(params.adminNote, 240, '');
    const adminUsername = await getAdminUsername(user.uid);
    const wdRef = doc(db, 'withdrawals', withdrawalId);

    let targetUid = '';
    let targetUsername = '';
    let amount = 0;
    let totalHold = 0;

    await runTransaction(db, async (tx) => {
      const wdSnap = await tx.get(wdRef);
      if (!wdSnap.exists()) throw new Error('Withdrawal request not found.');
      const wd = wdSnap.data();
      if (wd.status !== 'pending') throw new Error(`Withdrawal was already ${wd.status}.`);

      targetUid = String(wd.uid);
      targetUsername = String(wd.username || 'Trader');
      amount = Number(wd.amount || 0);
      totalHold = Number(wd.totalHold || amount + Number(wd.fee || 0));

      const walletRef = doc(db, 'users', targetUid, 'private', 'wallet');
      const walletSnap = await tx.get(walletRef);

      tx.update(wdRef, {
        status: decision,
        adminNote,
        reviewedBy: user.uid,
        updatedAt: serverTimestamp(),
      });

      if (walletSnap.exists()) {
        if (decision === 'rejected') {
          const curMain = Number(walletSnap.data().mainBalance || 0);
          tx.update(walletRef, {
            mainBalance: Number((curMain + totalHold).toFixed(2)),
            updatedAt: serverTimestamp(),
          });
        } else {
          const curWd = Number(walletSnap.data().totalWithdrawn || 0);
          tx.update(walletRef, {
            totalWithdrawn: Number((curWd + amount).toFixed(2)),
            updatedAt: serverTimestamp(),
          });
        }
      }

      tx.set(doc(collection(db, 'transactions')), {
        uid: targetUid,
        username: targetUsername,
        type: 'withdrawal',
        amount: decision === 'rejected' ? totalHold : amount,
        balanceType: 'main',
        status: decision === 'approved' ? 'completed' : 'rejected',
        note:
          decision === 'approved'
            ? `Withdrawal of $${amount.toFixed(2)} sent`
            : `Withdrawal rejected & $${totalHold.toFixed(2)} refunded${adminNote ? `: ${adminNote}` : ''}`,
        counterpartyUsername: '',
        createdAt: serverTimestamp(),
      });
    });

    await Promise.all([
      createNotification({
        uid: targetUid,
        title: decision === 'approved' ? 'Withdrawal Processed' : 'Withdrawal Rejected & Refunded',
        message:
          decision === 'approved'
            ? `Your withdrawal of $${amount.toFixed(2)} has been approved and sent.`
            : `Your withdrawal of $${amount.toFixed(2)} was declined (${adminNote || 'see note'}). $${totalHold.toFixed(2)} was refunded to your Main Balance.`,
        type: decision === 'approved' ? 'withdrawal_approved' : 'withdrawal_rejected',
        link: '/wallet',
      }),
      pushAuditLog({
        adminUid: user.uid,
        adminUsername,
        action: `withdrawal_${decision}`,
        targetId: withdrawalId,
        details: `${decision} $${amount.toFixed(2)} withdrawal for @${targetUsername}`,
      }),
      pushAdminFeed({
        category: 'withdrawal',
        actorUid: user.uid,
        actorUsername: adminUsername,
        summary: `Admin @${adminUsername} ${decision} $${amount.toFixed(2)} withdrawal for @${targetUsername}`,
      }),
    ]);

    return { decision };
  } catch (err) {
    throw asActionError(err);
  }
}

export async function adjustBalance(params: {
  targetUid: string;
  balanceType: 'main' | 'profit';
  mode: 'set' | 'delta';
  amount: number;
  reason: string;
}): Promise<{ nextBal: number }> {
  try {
    const user = requireAuthUser();
    const targetUid = sanitizeId(params.targetUid, 'user');
    const balanceField = params.balanceType === 'profit' ? 'tradeProfitBalance' : 'mainBalance';
    const mode = params.mode === 'set' ? 'set' : 'delta';
    const amount = safeNum(params.amount, -10000000, 10000000, 'amount');
    const reason = sanitizeText(params.reason, 200);
    if (reason.length < 3) throw new Error('A mandatory reason is required when adjusting balances.');

    const adminUsername = await getAdminUsername(user.uid);
    const targetUserRef = doc(db, 'users', targetUid);
    const walletRef = doc(db, 'users', targetUid, 'private', 'wallet');
    let targetUsername = 'Trader';
    let nextBal = 0;

    await runTransaction(db, async (tx) => {
      const [uSnap, wSnap] = await Promise.all([tx.get(targetUserRef), tx.get(walletRef)]);
      if (!uSnap.exists() || !wSnap.exists()) throw new Error('User wallet not found.');
      targetUsername = String(uSnap.data().username || 'Trader');
      const cur = Number(wSnap.data()[balanceField] || 0);
      nextBal = mode === 'set' ? Number(amount.toFixed(2)) : Number((cur + amount).toFixed(2));
      if (nextBal < 0) nextBal = 0;

      tx.update(walletRef, {
        [balanceField]: nextBal,
        updatedAt: serverTimestamp(),
      });
      tx.set(doc(collection(db, 'transactions')), {
        uid: targetUid,
        username: targetUsername,
        type: 'admin_adjust',
        amount: mode === 'set' ? nextBal : amount,
        balanceType: params.balanceType === 'profit' ? 'profit' : 'main',
        status: 'completed',
        note: `Admin adjustment (${mode}): ${reason}`,
        counterpartyUsername: adminUsername,
        createdAt: serverTimestamp(),
      });
    });

    await Promise.all([
      createNotification({
        uid: targetUid,
        title: 'Balance Updated',
        message: `Your ${params.balanceType === 'profit' ? 'Trade Profit' : 'Main'} Balance was updated to $${nextBal.toFixed(2)}. Reason: ${reason}`,
        type: 'admin_adjust',
        link: '/wallet',
      }),
      pushAuditLog({
        adminUid: user.uid,
        adminUsername,
        action: 'adjust_balance',
        targetId: targetUid,
        details: `${balanceField} ${mode} ${amount} for @${targetUsername} — ${reason}`,
      }),
      pushAdminFeed({
        category: 'admin',
        actorUid: user.uid,
        actorUsername: adminUsername,
        summary: `@${adminUsername} adjusted @${targetUsername}'s ${balanceField} (${reason})`,
      }),
    ]);

    return { nextBal };
  } catch (err) {
    throw asActionError(err);
  }
}

export interface AdminCreditResult {
  txId: string;
  targetUid: string;
  targetUsername: string;
  amount: number;
  previousBalance: number;
  newBalance: number;
  adminUid: string;
  adminUsername: string;
  reason: string;
}

export async function adminCreditUserBalance(params: {
  targetUid: string;
  amount: number;
  reason?: string;
  requestId: string;
}): Promise<AdminCreditResult> {
  try {
    const user = requireAuthUser();
    const { adminUsername } = await verifySiteAdminAccess(user.uid, user.email);
    const targetUid = sanitizeId(params.targetUid, 'user');
    const rawAmount = safeNum(params.amount, 0.01, 10000000, 'credit amount');
    const amount = Number(rawAmount.toFixed(2));
    if (amount <= 0) {
      throw new Error('Credit amount must be greater than $0.00.');
    }
    const reason = sanitizeText(params.reason, 200, '');
    const reqId = sanitizeId(params.requestId, 'submission reference');
    const txDocId = sanitizeId(`ac_${reqId}`, 'transaction reference');

    const targetUserRef = doc(db, 'users', targetUid);
    const walletRef = doc(db, 'users', targetUid, 'private', 'wallet');
    const txRef = doc(db, 'transactions', txDocId);

    let targetUsername = 'Trader';
    let previousBalance = 0;
    let newBalance = 0;

    await runTransaction(db, async (tx) => {
      const [uSnap, wSnap, existingTxSnap] = await Promise.all([
        tx.get(targetUserRef),
        tx.get(walletRef),
        tx.get(txRef),
      ]);

      if (existingTxSnap.exists()) {
        throw new Error('Duplicate credit prevented: this submission reference was already processed.');
      }
      if (!uSnap.exists() || !wSnap.exists()) {
        throw new Error('Selected user account or wallet was not found.');
      }

      targetUsername = String(uSnap.data().username || 'Trader');
      previousBalance = Number(Number(wSnap.data().mainBalance || 0).toFixed(2));
      newBalance = Number((previousBalance + amount).toFixed(2));

      tx.update(walletRef, {
        mainBalance: newBalance,
        lastOpType: 'admin_credit',
        lastOpRef: txDocId,
        updatedAt: serverTimestamp(),
      });

      tx.set(txRef, {
        uid: targetUid,
        username: targetUsername,
        type: 'admin_credit',
        amount,
        previousBalance,
        newBalance,
        balanceType: 'main',
        status: 'completed',
        note: reason ? `Admin Credit — ${reason}` : 'Admin Credit to Main Balance',
        reason,
        counterpartyUsername: adminUsername,
        adminUid: user.uid,
        adminUsername,
        opRef: txDocId,
        createdAt: serverTimestamp(),
      });
    });

    await Promise.all([
      pushAuditLog({
        adminUid: user.uid,
        adminUsername,
        action: 'admin_credit',
        targetId: targetUid,
        details: `Credited $${amount.toFixed(2)} to @${targetUsername} Main Balance ($${previousBalance.toFixed(2)} -> $${newBalance.toFixed(2)}, ref: ${txDocId})${reason ? ` — ${reason}` : ''}`,
      }),
      pushAdminFeed({
        category: 'admin',
        actorUid: user.uid,
        actorUsername: adminUsername,
        summary: `@${adminUsername} credited $${amount.toFixed(2)} to @${targetUsername}'s Main Balance (${txDocId})`,
      }),
    ]);

    return {
      txId: txDocId,
      targetUid,
      targetUsername,
      amount,
      previousBalance,
      newBalance,
      adminUid: user.uid,
      adminUsername,
      reason,
    };
  } catch (err) {
    throw asActionError(err);
  }
}

export type AdminProfitAdjustMode = 'add' | 'subtract' | 'set';

export interface AdminProfitAdjustResult {
  txId: string;
  targetUid: string;
  targetUsername: string;
  mode: AdminProfitAdjustMode;
  requestedAmount: number;
  delta: number;
  previousBalance: number;
  newBalance: number;
  mainBalance: number;
  adminUid: string;
  adminUsername: string;
  reason: string;
}

export async function adminAdjustTradeProfitBalance(params: {
  targetUid: string;
  mode: AdminProfitAdjustMode;
  amount: number;
  reason?: string;
  requestId: string;
}): Promise<AdminProfitAdjustResult> {
  try {
    const user = requireAuthUser();
    const { adminUsername } = await verifySiteAdminAccess(user.uid, user.email);
    const targetUid = sanitizeId(params.targetUid, 'user');
    const mode: AdminProfitAdjustMode =
      params.mode === 'subtract' ? 'subtract' : params.mode === 'set' ? 'set' : 'add';

    const requestedAmount =
      mode === 'set'
        ? Number(safeNum(params.amount, 0, 100000000, 'target Trade Profit Balance').toFixed(2))
        : Number(safeNum(params.amount, 0.01, 10000000, 'adjustment amount').toFixed(2));

    if (mode !== 'set' && requestedAmount <= 0) {
      throw new Error('Adjustment amount must be greater than $0.00.');
    }

    const reason = sanitizeText(params.reason, 200, '');
    const reqId = sanitizeId(params.requestId, 'submission reference');
    const txDocId = sanitizeId(`tp_${reqId}`, 'transaction reference');

    const targetUserRef = doc(db, 'users', targetUid);
    const walletRef = doc(db, 'users', targetUid, 'private', 'wallet');
    const txRef = doc(db, 'transactions', txDocId);

    let targetUsername = 'Trader';
    let previousBalance = 0;
    let newBalance = 0;
    let delta = 0;
    let mainBalance = 0;

    await runTransaction(db, async (tx) => {
      const [uSnap, wSnap, existingTxSnap] = await Promise.all([
        tx.get(targetUserRef),
        tx.get(walletRef),
        tx.get(txRef),
      ]);

      if (existingTxSnap.exists()) {
        throw new Error(
          'Duplicate adjustment prevented: this submission reference was already processed.'
        );
      }
      if (!uSnap.exists() || !wSnap.exists()) {
        throw new Error('Selected user account or wallet was not found.');
      }

      const walletData = wSnap.data();
      targetUsername = String(uSnap.data().username || 'Trader');
      previousBalance = Number(Number(walletData.tradeProfitBalance || 0).toFixed(2));
      mainBalance = Number(Number(walletData.mainBalance || 0).toFixed(2));

      if (mode === 'add') {
        newBalance = Number((previousBalance + requestedAmount).toFixed(2));
      } else if (mode === 'subtract') {
        if (requestedAmount > previousBalance) {
          throw new Error(
            `Cannot subtract $${requestedAmount.toFixed(2)} — current Trade Profit Balance is $${previousBalance.toFixed(2)}.`
          );
        }
        newBalance = Number((previousBalance - requestedAmount).toFixed(2));
      } else {
        newBalance = requestedAmount;
        if (newBalance === previousBalance) {
          throw new Error(
            `Trade Profit Balance is already $${previousBalance.toFixed(2)}. Enter a different amount.`
          );
        }
      }

      if (newBalance < 0 || newBalance > 100000000) {
        throw new Error('Resulting Trade Profit Balance must stay between $0.00 and $100,000,000.00.');
      }

      delta = Number((newBalance - previousBalance).toFixed(2));
      const modeVerb =
        mode === 'add'
          ? `Added +$${requestedAmount.toFixed(2)}`
          : mode === 'subtract'
            ? `Subtracted -$${requestedAmount.toFixed(2)}`
            : `Set exact balance to $${newBalance.toFixed(2)}`;

      // Update ONLY tradeProfitBalance — never modify mainBalance
      tx.update(walletRef, {
        tradeProfitBalance: newBalance,
        lastOpType: 'admin_profit_adjust',
        lastOpRef: txDocId,
        updatedAt: serverTimestamp(),
      });

      tx.set(txRef, {
        uid: targetUid,
        username: targetUsername,
        type: 'admin_profit_adjust',
        amount: delta,
        delta,
        requestedAmount,
        mode,
        previousBalance,
        newBalance,
        balanceType: 'profit',
        status: 'completed',
        note: reason
          ? `Admin Trade Profit Balance (${modeVerb}) — ${reason}`
          : `Admin Trade Profit Balance (${modeVerb})`,
        reason,
        counterpartyUsername: adminUsername,
        adminUid: user.uid,
        adminUsername,
        opRef: txDocId,
        createdAt: serverTimestamp(),
      });
    });

    const signedDeltaText =
      delta >= 0 ? `+$${delta.toFixed(2)}` : `-$${Math.abs(delta).toFixed(2)}`;

    await Promise.all([
      createNotification({
        uid: targetUid,
        title: 'Trade Profit Balance Updated',
        message: `Your Trade Profit Balance was adjusted (${signedDeltaText}) from $${previousBalance.toFixed(2)} to $${newBalance.toFixed(2)}${reason ? `. Reason: ${reason}` : '.'}`,
        type: 'admin_profit_adjust',
        opRef: txDocId,
        link: '/wallet',
      }),
      pushAuditLog({
        adminUid: user.uid,
        adminUsername,
        action: `admin_profit_${mode}`,
        targetId: targetUid,
        details: `${mode.toUpperCase()} Trade Profit Balance for @${targetUsername}: $${previousBalance.toFixed(2)} -> $${newBalance.toFixed(2)} (${signedDeltaText}, ref: ${txDocId})${reason ? ` — ${reason}` : ''}`,
      }),
      pushAdminFeed({
        category: 'admin',
        actorUid: user.uid,
        actorUsername: adminUsername,
        summary: `@${adminUsername} adjusted @${targetUsername}'s Trade Profit Balance (${signedDeltaText} → $${newBalance.toFixed(2)}, ${txDocId})`,
      }),
    ]);

    return {
      txId: txDocId,
      targetUid,
      targetUsername,
      mode,
      requestedAmount,
      delta,
      previousBalance,
      newBalance,
      mainBalance,
      adminUid: user.uid,
      adminUsername,
      reason,
    };
  } catch (err) {
    throw asActionError(err);
  }
}

export interface AdminDirectNotificationResult {
  notifId: string;
  targetUid: string;
  targetUsername: string;
  title: string;
  message: string;
  severity: NotificationSeverity;
  isPopup: boolean;
  adminUid: string;
  adminUsername: string;
}

const VALID_SEVERITIES = new Set<NotificationSeverity>(['info', 'warning', 'alert', 'critical']);

export async function sendAdminUserNotification(params: {
  targetUid: string;
  title: string;
  message: string;
  requestId: string;
  severity?: NotificationSeverity;
  isPopup?: boolean;
}): Promise<AdminDirectNotificationResult> {
  try {
    const user = requireAuthUser();
    const { adminUsername } = await verifySiteAdminAccess(user.uid, user.email);
    const targetUid = sanitizeId(params.targetUid, 'recipient user');
    const isAllUsers = targetUid === 'ALL';
    const title = sanitizeText(params.title, 120);
    const message = sanitizeText(params.message, 500);
    const severity: NotificationSeverity = VALID_SEVERITIES.has(params.severity as NotificationSeverity)
      ? (params.severity as NotificationSeverity)
      : 'info';
    const isPopup = Boolean(params.isPopup);

    if (!title) {
      throw new Error('Notification title is required.');
    }
    if (!message) {
      throw new Error('Notification message is required.');
    }
    const reqId = sanitizeId(params.requestId, 'notification reference');
    const notifId = sanitizeId(`adn_${reqId}`, 'notification reference');

    const targetUserRef = isAllUsers ? null : doc(db, 'users', targetUid);
    const notifRef = doc(db, 'notifications', notifId);
    let targetUsername = isAllUsers ? 'All Users' : 'Trader';

    const writeDirectNotificationTx = async (includeExtendedFields: boolean) => {
      await runTransaction(db, async (tx) => {
        const existingNotifSnap = await tx.get(notifRef);
        if (existingNotifSnap.exists()) {
          throw new Error('Duplicate notification prevented: this message was already sent.');
        }

        if (targetUserRef) {
          const uSnap = await tx.get(targetUserRef);
          if (!uSnap.exists()) {
            throw new Error('Selected recipient user was not found.');
          }
          targetUsername = String(uSnap.data().username || 'Trader');
        }

        tx.set(notifRef, {
          uid: targetUid,
          title,
          message,
          type: isAllUsers ? 'broadcast' : 'admin_direct',
          ...(includeExtendedFields
            ? {
                severity,
                isPopup,
                fromLabel: 'Admin',
                senderRole: 'admin',
                senderUsername: adminUsername,
                adminUid: user.uid,
              }
            : {}),
          opRef: notifId,
          read: false,
          link: '/notifications',
          createdAt: serverTimestamp(),
        });
      });
    };

    try {
      await writeDirectNotificationTx(true);
    } catch (txErr) {
      const code = (txErr as { code?: string })?.code || '';
      const msg = txErr instanceof Error ? txErr.message.toLowerCase() : String(txErr || '').toLowerCase();
      const isPermDenied =
        code === 'permission-denied' ||
        msg.includes('permission-denied') ||
        msg.includes('missing or insufficient permissions');
      if (!isPermDenied) {
        throw txErr;
      }
      await writeDirectNotificationTx(false);
    }

    await Promise.all([
      pushAuditLog({
        adminUid: user.uid,
        adminUsername,
        action: isAllUsers ? 'admin_broadcast_notification' : 'admin_send_notification',
        targetId: targetUid,
        details: `Sent ${isPopup ? 'popup ' : ''}${severity} notification "${title}" to ${isAllUsers ? 'ALL USERS' : `@${targetUsername}`} (ref: ${notifId})`,
      }),
      pushAdminFeed({
        category: isAllUsers ? 'broadcast' : 'admin',
        actorUid: user.uid,
        actorUsername: adminUsername,
        summary: `@${adminUsername} sent ${isPopup ? 'live popup ' : ''}"${title}" to ${isAllUsers ? 'All Users' : `@${targetUsername}`}`,
      }),
    ]);

    return {
      notifId,
      targetUid,
      targetUsername,
      title,
      message,
      severity,
      isPopup,
      adminUid: user.uid,
      adminUsername,
    };
  } catch (err) {
    throw asActionError(err);
  }
}

export async function adminLookupUserRecord(
  uidRaw: string
): Promise<{ profile: UserProfile; wallet: UserWallet | null } | null> {
  try {
    const user = requireAuthUser();
    await verifySiteAdminAccess(user.uid, user.email);
    const uid = sanitizeId(uidRaw, 'user ID');
    const [uSnap, wSnap] = await Promise.all([
      getDoc(doc(db, 'users', uid)),
      getDoc(doc(db, 'users', uid, 'private', 'wallet')),
    ]);
    if (!uSnap.exists()) return null;
    return {
      profile: uSnap.data() as UserProfile,
      wallet: wSnap.exists() ? (wSnap.data() as UserWallet) : null,
    };
  } catch {
    return null;
  }
}

export interface SiteAdminEntry {
  uid: string;
  email: string;
  username: string;
  role: 'owner' | 'admin';
  addedByUid: string;
  addedByUsername: string;
  createdAtMs: number | null;
}

export interface AdminRoleAuditItem {
  id: string;
  action: string;
  adminUid: string;
  adminUsername: string;
  targetId: string;
  targetUsername: string;
  targetEmail: string;
  details: string;
  createdAtMs: number | null;
}

async function findTargetUserForAdminRole(identifierRaw: string): Promise<{
  uid: string;
  email: string;
  username: string;
  role: string;
  banned: boolean;
}> {
  const clean = identifierRaw.trim();
  if (!clean) {
    throw new Error('Enter an email address or username.');
  }

  // 1. Lookup by Email if input contains '@' (and not only a leading '@username')
  if (clean.includes('@') && !clean.startsWith('@')) {
    const emailLower = clean.toLowerCase();
    const usersSnap = await getDocs(query(collection(db, 'users'), limit(500)));
    const realUsers = usersSnap.docs.filter((d) => !d.id.startsWith('bot_'));
    for (let i = 0; i < realUsers.length; i += 25) {
      const slice = realUsers.slice(i, i + 25);
      const walletSnaps = await Promise.all(
        slice.map((uDoc) => getDoc(doc(db, 'users', uDoc.id, 'private', 'wallet')).catch(() => null))
      );
      for (let j = 0; j < slice.length; j++) {
        const wSnap = walletSnaps[j];
        const wEmail = String(wSnap?.data()?.email || '').trim().toLowerCase();
        if (wEmail === emailLower) {
          const uDoc = slice[j];
          const uData = uDoc.data();
          return {
            uid: uDoc.id,
            email: wEmail,
            username: String(uData.username || emailLower.split('@')[0] || 'trader'),
            role: String(uData.role || 'user'),
            banned: Boolean(uData.banned),
          };
        }
      }
    }
    throw new Error(
      `No account found for email "${emailLower}". The user must sign in to the app at least once first.`
    );
  }

  // 2. Lookup by username or UID
  const usernameClean = clean.replace(/^@+/, '');
  const exactSnap = await getDocs(
    query(collection(db, 'users'), where('username', '==', usernameClean), limit(1))
  );
  let matched = exactSnap.empty ? null : exactSnap.docs[0];

  if (!matched && usernameClean.toLowerCase() !== usernameClean) {
    const lowerSnap = await getDocs(
      query(collection(db, 'users'), where('username', '==', usernameClean.toLowerCase()), limit(1))
    );
    if (!lowerSnap.empty) {
      matched = lowerSnap.docs[0];
    }
  }

  if (!matched) {
    const byUid = await getDoc(doc(db, 'users', usernameClean)).catch(() => null);
    if (byUid && byUid.exists()) {
      matched = byUid;
    }
  }

  if (!matched) {
    const allUsersSnap = await getDocs(query(collection(db, 'users'), limit(500)));
    const targetLower = usernameClean.toLowerCase();
    matched =
      allUsersSnap.docs.find(
        (d) => String(d.data()?.username || '').trim().toLowerCase() === targetLower
      ) || null;
  }

  if (!matched || !matched.exists()) {
    throw new Error(`No user found with username "${usernameClean}".`);
  }

  const uData = matched.data() || {};
  const uid = matched.id;
  if (uid.startsWith('bot_')) {
    throw new Error('Community bot accounts cannot be granted admin access.');
  }

  const wSnap = await getDoc(doc(db, 'users', uid, 'private', 'wallet')).catch(() => null);
  return {
    uid,
    email: String(wSnap?.data()?.email || '').trim().toLowerCase(),
    username: String(uData.username || uid),
    role: String(uData.role || 'user'),
    banned: Boolean(uData.banned),
  };
}

export async function listSiteAdmins(): Promise<{
  admins: SiteAdminEntry[];
  logs: AdminRoleAuditItem[];
}> {
  try {
    const user = requireAuthUser();
    await verifySiteAdminAccess(user.uid, user.email);

    const [adminsSnap, roleUsersSnap, logsSnap] = await Promise.all([
      getDocs(query(collection(db, 'admins'), limit(100))),
      getDocs(query(collection(db, 'users'), where('role', 'in', ['admin', 'owner']), limit(100))),
      getDocs(
        query(
          collection(db, 'audit_log'),
          where('action', 'in', ['grant_site_admin', 'revoke_site_admin', 'user_set_role']),
          limit(40)
        )
      ),
    ]);

    const merged = new Map<string, SiteAdminEntry>();
    for (const d of adminsSnap.docs) {
      const data = d.data();
      const roleRaw = String(data.role || 'admin');
      merged.set(d.id, {
        uid: d.id,
        email: String(data.email || ''),
        username: String(data.username || d.id),
        role: roleRaw === 'owner' ? 'owner' : 'admin',
        addedByUid: String(data.addedByUid || ''),
        addedByUsername: String(data.addedByUsername || ''),
        createdAtMs: resolveDepositTimestampMs(data.createdAt) ?? null,
      });
    }

    for (const d of roleUsersSnap.docs) {
      if (d.id.startsWith('bot_')) continue;
      const data = d.data();
      const roleRaw = String(data.role || 'user');
      if (roleRaw !== 'admin' && roleRaw !== 'owner') continue;
      const existing = merged.get(d.id);
      if (!existing) {
        merged.set(d.id, {
          uid: d.id,
          email: '',
          username: String(data.username || d.id),
          role: roleRaw === 'owner' ? 'owner' : 'admin',
          addedByUid: '',
          addedByUsername: '',
          createdAtMs: resolveDepositTimestampMs(data.createdAt) ?? null,
        });
      } else if (roleRaw === 'owner') {
        existing.role = 'owner';
      }
    }

    const admins = Array.from(merged.values()).sort((a, b) => {
      if (a.role === 'owner' && b.role !== 'owner') return -1;
      if (b.role === 'owner' && a.role !== 'owner') return 1;
      return a.username.localeCompare(b.username);
    });

    const logs: AdminRoleAuditItem[] = logsSnap.docs
      .map((d) => {
        const data = d.data();
        return {
          id: d.id,
          action: String(data.action || ''),
          adminUid: String(data.adminUid || ''),
          adminUsername: String(data.adminUsername || ''),
          targetId: String(data.targetId || ''),
          targetUsername: String(data.targetUsername || ''),
          targetEmail: String(data.targetEmail || ''),
          details: String(data.details || ''),
          createdAtMs: resolveDepositTimestampMs(data.createdAt) ?? null,
        };
      })
      .sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0))
      .slice(0, 25);

    return { admins, logs };
  } catch (err) {
    throw asActionError(err);
  }
}

export async function grantSiteAdmin(identifier: string): Promise<{
  uid: string;
  email: string;
  username: string;
  role: 'owner' | 'admin';
  alreadyAdmin: boolean;
}> {
  try {
    const user = requireAuthUser();
    const { adminUsername } = await verifySiteAdminAccess(user.uid, user.email);
    const clean = sanitizeText(identifier, 128, '');
    if (!clean) {
      throw new Error('Enter an email address or username.');
    }

    const target = await findTargetUserForAdminRole(clean);
    if (target.banned) {
      throw new Error(`Account @${target.username} is banned and cannot become an admin.`);
    }

    const targetUserRef = doc(db, 'users', target.uid);
    const targetAdminRef = doc(db, 'admins', target.uid);

    const txResult = await runTransaction(db, async (tx) => {
      const [uSnap, aSnap] = await Promise.all([tx.get(targetUserRef), tx.get(targetAdminRef)]);
      if (!uSnap.exists()) {
        throw new Error('Target user profile no longer exists.');
      }

      const uData = uSnap.data();
      const prevRole = String(uData.role || 'user');
      const nextRole: 'owner' | 'admin' = prevRole === 'owner' ? 'owner' : 'admin';
      const alreadyAdmin = (prevRole === 'admin' || prevRole === 'owner') && aSnap.exists();

      if (prevRole !== nextRole) {
        tx.update(targetUserRef, {
          role: nextRole,
          updatedAt: serverTimestamp(),
        });
      }

      if (!aSnap.exists()) {
        tx.set(targetAdminRef, {
          uid: target.uid,
          email: target.email,
          username: target.username,
          role: nextRole,
          addedByUid: user.uid,
          addedByUsername: adminUsername,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

      return { nextRole, alreadyAdmin };
    });

    if (!txResult.alreadyAdmin) {
      await Promise.all([
        pushAuditLog({
          adminUid: user.uid,
          adminUsername,
          action: 'grant_site_admin',
          targetId: target.uid,
          details: `@${adminUsername} granted full Site Admin access to @${target.username}${target.email ? ` (${target.email})` : ''}`,
        }),
        pushAdminFeed({
          category: 'admin',
          actorUid: user.uid,
          actorUsername: adminUsername,
          summary: `@${adminUsername} added @${target.username} as Site Admin`,
        }),
        createNotification({
          uid: target.uid,
          title: 'Site Admin Access Granted',
          message: `@${adminUsername} granted you full Site Admin access.`,
          type: 'admin_role',
          link: '/admin',
        }),
      ]);
    }

    return {
      uid: target.uid,
      email: target.email,
      username: target.username,
      role: txResult.nextRole,
      alreadyAdmin: txResult.alreadyAdmin,
    };
  } catch (err) {
    throw asActionError(err);
  }
}

export async function revokeSiteAdmin(targetUidRaw: string): Promise<void> {
  try {
    const user = requireAuthUser();
    const { adminUsername } = await verifySiteAdminAccess(user.uid, user.email);
    const targetUid = sanitizeId(targetUidRaw, 'admin');

    const [adminsSnap, roleUsersSnap] = await Promise.all([
      getDocs(query(collection(db, 'admins'), limit(100))),
      getDocs(query(collection(db, 'users'), where('role', 'in', ['admin', 'owner']), limit(100))),
    ]);

    const activeAdminIds = new Set<string>();
    for (const d of adminsSnap.docs) activeAdminIds.add(d.id);
    for (const d of roleUsersSnap.docs) {
      if (!d.id.startsWith('bot_')) activeAdminIds.add(d.id);
    }

    const targetUserRef = doc(db, 'users', targetUid);
    const targetAdminRef = doc(db, 'admins', targetUid);
    const [targetUserSnap, targetAdminSnap] = await Promise.all([
      getDoc(targetUserRef),
      getDoc(targetAdminRef),
    ]);

    if (!targetUserSnap.exists()) {
      throw new Error('User not found.');
    }

    const targetData = targetUserSnap.data();
    const targetUsername = String(targetData.username || targetUid);
    const targetEmail = String(targetAdminSnap.data()?.email || '');
    const currentRole = String(targetData.role || 'user');
    const adminDocRole = String(targetAdminSnap.data()?.role || '');

    if (currentRole === 'owner' || adminDocRole === 'owner') {
      throw new Error('The primary Site Owner account cannot be stripped of admin access.');
    }

    const isCurrentlyAdmin =
      activeAdminIds.has(targetUid) || currentRole === 'admin';
    if (isCurrentlyAdmin && activeAdminIds.size <= 1) {
      throw new Error('Cannot remove the last remaining site admin. At least one admin must always exist.');
    }

    await runTransaction(db, async (tx) => {
      const [uSnap, aSnap] = await Promise.all([tx.get(targetUserRef), tx.get(targetAdminRef)]);
      if (uSnap.exists() && String(uSnap.data()?.role || 'user') !== 'user') {
        tx.update(targetUserRef, {
          role: 'user',
          updatedAt: serverTimestamp(),
        });
      }
      if (aSnap.exists()) {
        tx.delete(targetAdminRef);
      }
    });

    await Promise.all([
      pushAuditLog({
        adminUid: user.uid,
        adminUsername,
        action: 'revoke_site_admin',
        targetId: targetUid,
        details: `@${adminUsername} removed Site Admin access from @${targetUsername}${targetEmail ? ` (${targetEmail})` : ''}`,
      }),
      pushAdminFeed({
        category: 'admin',
        actorUid: user.uid,
        actorUsername: adminUsername,
        summary: `@${adminUsername} removed Site Admin access from @${targetUsername}`,
      }),
      createNotification({
        uid: targetUid,
        title: 'Admin Access Updated',
        message: 'Your Site Admin privileges were removed and your account is now a Standard User.',
        type: 'admin_role',
        link: '/profile',
      }),
    ]);
  } catch (err) {
    throw asActionError(err);
  }
}

export async function updateUserStatus(params: {
  targetUid: string;
  subAction: 'freeze' | 'unfreeze' | 'ban' | 'unban' | 'set_role' | 'delete';
  role?: 'admin' | 'user';
}): Promise<void> {
  try {
    const user = requireAuthUser();
    const targetUid = sanitizeId(params.targetUid, 'user');
    const adminUsername = await getAdminUsername(user.uid);
    const targetRef = doc(db, 'users', targetUid);
    const targetSnap = await getDoc(targetRef);
    if (!targetSnap.exists()) throw new Error('User not found.');
    const target = targetSnap.data();

    if (params.subAction === 'set_role') {
      const nextRole = params.role === 'admin' ? 'admin' : 'user';
      if (nextRole === 'admin') {
        await grantSiteAdmin(targetUid);
      } else {
        await revokeSiteAdmin(targetUid);
        // Also strip any room-level community_admin assignments cleanly
        const adminMembershipsSnap = await getDocs(
          query(collection(db, 'users', targetUid, 'memberships'), where('role', '==', 'admin'))
        );
        if (!adminMembershipsSnap.empty) {
          const batch = writeBatch(db);
          for (const mDoc of adminMembershipsSnap.docs) {
            const cid = mDoc.id;
            batch.update(doc(db, 'users', targetUid, 'memberships', cid), {
              role: 'member',
              updatedAt: serverTimestamp(),
            });
            batch.update(doc(db, 'communities_state', cid, 'members', targetUid), {
              role: 'member',
            });
          }
          await batch.commit().catch(() => {});
        }
      }
      return;
    }

    if (target.role === 'owner' && targetUid !== user.uid) {
      throw new Error('Site Owner cannot be modified by another admin.');
    }

    if (params.subAction === 'freeze' || params.subAction === 'unfreeze') {
      await updateDoc(targetRef, { frozen: params.subAction === 'freeze', updatedAt: serverTimestamp() });
    } else if (params.subAction === 'ban' || params.subAction === 'unban') {
      await updateDoc(targetRef, { banned: params.subAction === 'ban', updatedAt: serverTimestamp() });
    } else if (params.subAction === 'delete') {
      await deleteDoc(doc(db, 'users', targetUid, 'private', 'wallet')).catch(() => {});
      await deleteDoc(targetRef);
    }

    await pushAuditLog({
      adminUid: user.uid,
      adminUsername,
      action: `user_${params.subAction}`,
      targetId: targetUid,
      details: `${params.subAction}${params.role ? ` (${params.role})` : ''} on @${target.username}`,
    });
  } catch (err) {
    throw asActionError(err);
  }
}

export async function adminUpdateUsername(params: {
  targetUid: string;
  username: string;
}): Promise<{ previousUsername: string; newUsername: string }> {
  try {
    const user = requireAuthUser();
    const { adminUsername } = await verifySiteAdminAccess(user.uid, user.email);
    const targetUid = sanitizeId(params.targetUid, 'user');
    const rawHandle = String(params.username || '').trim().replace(/^@+/, '');

    if (!/^[a-zA-Z0-9_]{2,32}$/.test(rawHandle)) {
      throw new Error('Username must be 2 to 32 letters, numbers, or underscores.');
    }
    const cleanUsername = rawHandle.toLowerCase();

    const targetRef = doc(db, 'users', targetUid);
    const targetSnap = await getDoc(targetRef);
    if (!targetSnap.exists()) {
      throw new Error('User not found.');
    }

    const target = targetSnap.data();
    const previousUsername = String(target.username || '');
    if (target.role === 'owner' && targetUid !== user.uid) {
      throw new Error('Site Owner cannot be modified by another admin.');
    }

    if (previousUsername === cleanUsername) {
      return { previousUsername, newUsername: cleanUsername };
    }

    const existingQuery = await getDocs(
      query(collection(db, 'users'), where('username', '==', cleanUsername), limit(5))
    );
    const conflict = existingQuery.docs.some((d) => d.id !== targetUid);
    if (conflict) {
      throw new Error(`Username @${cleanUsername} is already in use by another account.`);
    }

    const nextDisplayName =
      !target.displayName || String(target.displayName).toLowerCase() === previousUsername.toLowerCase()
        ? cleanUsername
        : String(target.displayName).trim().slice(0, 64);

    const allowedKeys = new Set([
      'uid', 'username', 'displayName', 'avatar', 'bio', 'role',
      'kycStatus', 'frozen', 'banned', 'referralCode', 'referredBy',
      'watchlist', 'following', 'stats', 'preferences', 'createdAt', 'updatedAt',
    ]);
    const hasExtraKeys = Object.keys(target).some((k) => !allowedKeys.has(k));
    const missingRequired =
      typeof target.uid !== 'string' ||
      !['user', 'community_admin', 'admin', 'owner'].includes(String(target.role || '')) ||
      !['none', 'pending', 'approved', 'rejected'].includes(String(target.kycStatus || '')) ||
      typeof target.frozen !== 'boolean' ||
      typeof target.banned !== 'boolean' ||
      !target.createdAt;

    if (hasExtraKeys || missingRequired) {
      const validRole = ['user', 'community_admin', 'admin', 'owner'].includes(String(target.role || ''))
        ? String(target.role)
        : 'user';
      const validKyc = ['none', 'pending', 'approved', 'rejected'].includes(String(target.kycStatus || ''))
        ? String(target.kycStatus)
        : 'none';
      await setDoc(targetRef, {
        uid: targetUid,
        username: cleanUsername,
        displayName: nextDisplayName || cleanUsername,
        avatar: typeof target.avatar === 'string' ? target.avatar.slice(0, 120000) : '',
        bio: typeof target.bio === 'string' ? target.bio.slice(0, 240) : '',
        role: validRole,
        kycStatus: validKyc,
        frozen: Boolean(target.frozen),
        banned: Boolean(target.banned),
        referralCode:
          typeof target.referralCode === 'string' && target.referralCode.trim()
            ? target.referralCode.trim().slice(0, 32)
            : `TX${targetUid.slice(0, 6).toUpperCase()}`,
        referredBy: typeof target.referredBy === 'string' ? target.referredBy.slice(0, 128) : '',
        watchlist: Array.isArray(target.watchlist)
          ? target.watchlist.filter((s: unknown) => typeof s === 'string').slice(0, 50)
          : ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XAUUSD'],
        following: Array.isArray(target.following)
          ? target.following.filter((s: unknown) => typeof s === 'string').slice(0, 50)
          : [],
        stats:
          target.stats && typeof target.stats === 'object'
            ? target.stats
            : { totalTrades: 0, winningTrades: 0, totalProfit: 0, bestTrade: 0 },
        preferences:
          target.preferences && typeof target.preferences === 'object'
            ? target.preferences
            : { currency: 'USD', notifications: true, theme: 'dark', language: 'en' },
        createdAt: target.createdAt || serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      const updatePayload: Record<string, unknown> = {
        username: cleanUsername,
        updatedAt: serverTimestamp(),
      };
      if (nextDisplayName !== target.displayName) {
        updatePayload.displayName = nextDisplayName;
      }
      await updateDoc(targetRef, updatePayload);
    }

    // Best-effort sync of username across community member roster docs for this user
    try {
      const membershipsSnap = await getDocs(
        query(collection(db, 'users', targetUid, 'memberships'), limit(100))
      );
      if (!membershipsSnap.empty) {
        const batch = writeBatch(db);
        for (const mDoc of membershipsSnap.docs) {
          batch.update(doc(db, 'communities_state', mDoc.id, 'members', targetUid), {
            username: cleanUsername,
            updatedAt: serverTimestamp(),
          });
        }
        await batch.commit().catch(() => {});
      }
    } catch {
      // Non-fatal if community roster docs are missing
    }

    await Promise.all([
      pushAuditLog({
        adminUid: user.uid,
        adminUsername,
        action: 'user_update_username',
        targetId: targetUid,
        details: `Changed username from @${previousUsername} to @${cleanUsername}`,
      }),
      pushAdminFeed({
        category: 'admin',
        actorUid: user.uid,
        actorUsername: adminUsername,
        summary: `@${adminUsername} updated @${previousUsername} username to @${cleanUsername}`,
      }),
    ]);

    return { previousUsername, newUsername: cleanUsername };
  } catch (err) {
    throw asActionError(err);
  }
}

export async function forceClosePosition(params: {
  positionId: string;
  exitPrice: number;
}): Promise<{ pnl: number }> {
  try {
    const user = requireAuthUser();
    const posId = sanitizeId(params.positionId, 'position');
    const exitPrice = safeNum(params.exitPrice, 0.000001, 10000000, 'exit price');
    const adminUsername = await getAdminUsername(user.uid);
    const posRef = doc(db, 'positions', posId);
    const tradeRef = doc(db, 'trades', `tr_${posId}`);
    const txRef = doc(db, 'transactions', `tc_${posId}`);

    let targetUid = '';
    let symbol = '';
    let pnl = 0;

    await runTransaction(db, async (tx) => {
      const [pSnap, existingTradeSnap, existingTxSnap] = await Promise.all([
        tx.get(posRef),
        tx.get(tradeRef),
        tx.get(txRef),
      ]);
      if (
        !pSnap.exists() ||
        pSnap.data().status !== 'open' ||
        existingTradeSnap.exists() ||
        existingTxSnap.exists()
      ) {
        throw new Error('Open position not found or already settled.');
      }
      const p = pSnap.data();
      targetUid = String(p.uid);
      symbol = String(p.symbol);
      const entry = Number(p.entryPrice);
      const sizeUsd = Number(p.sizeUsd);
      const margin = Number(p.marginUsed);
      const pct = p.side === 'buy' ? (exitPrice - entry) / entry : (entry - exitPrice) / entry;
      pnl = Number(Math.max(-margin, sizeUsd * pct).toFixed(2));
      const payoutToProfit = Number(Math.max(0, margin + pnl).toFixed(2));

      const uRef = doc(db, 'users', targetUid);
      const wRef = doc(db, 'users', targetUid, 'private', 'wallet');
      const sigId = String(p.signalId || '');
      const partRef = sigId ? doc(db, 'signals', sigId, 'participants', targetUid) : null;
      const [uSnap, wSnap, partSnap] = await Promise.all([
        tx.get(uRef),
        tx.get(wRef),
        partRef ? tx.get(partRef) : Promise.resolve(null),
      ]);

      if (wSnap.exists()) {
        tx.update(wRef, {
          mainBalance: Number(Math.max(0, Number(wSnap.data().mainBalance || 0)).toFixed(2)),
          tradeProfitBalance: Number(
            Math.max(0, Number(wSnap.data().tradeProfitBalance || 0) + payoutToProfit).toFixed(2)
          ),
          lastOpType: 'trade_close',
          lastOpRef: posId,
          updatedAt: serverTimestamp(),
        });
      }
      if (uSnap.exists()) {
        const prev = (uSnap.data().stats || {}) as Record<string, number>;
        tx.update(uRef, {
          stats: {
            totalTrades: Number(prev.totalTrades || 0) + 1,
            winningTrades: Number(prev.winningTrades || 0) + (pnl > 0 ? 1 : 0),
            totalProfit: Number((Number(prev.totalProfit || 0) + pnl).toFixed(2)),
            bestTrade: Math.max(Number(prev.bestTrade || 0), pnl),
          },
          updatedAt: serverTimestamp(),
        });
      }
      tx.update(posRef, {
        status: payoutToProfit <= 0 && pnl < 0 ? 'liquidated' : 'closed',
        closePrice: exitPrice,
        realizedPnl: pnl,
        lastSettledPnl: pnl,
        closedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      if (partRef && partSnap && partSnap.exists() && !partSnap.data().settled) {
        tx.update(partRef, { settled: true, pnl });
      }
      tx.set(tradeRef, {
        uid: targetUid,
        username: p.username,
        coinId: p.coinId,
        symbol,
        side: p.side,
        sizeUsd,
        leverage: p.leverage,
        entryPrice: entry,
        exitPrice,
        pnl,
        fee: p.fee || 0,
        closeReason: 'admin_force',
        signalId: sigId,
        openedAt: p.openedAt,
        closedAt: serverTimestamp(),
      });
      tx.set(txRef, {
        uid: targetUid,
        username: String(uSnap.data()?.username || p.username || 'Trader'),
        type: 'trade_close',
        amount: payoutToProfit,
        balanceType: 'profit',
        status: 'completed',
        note: `${symbol} Admin settled P&L: ${pnl >= 0 ? '+' : ''}$${pnl.toFixed(2)} ($${payoutToProfit.toFixed(2)} to Trade Profit Balance)`,
        counterpartyUsername: '',
        createdAt: serverTimestamp(),
      });
    });

    await Promise.all([
      createNotification({
        uid: targetUid,
        title: 'Position Settled by Admin',
        message: `Your ${symbol} position was closed at $${exitPrice} (${pnl >= 0 ? '+' : ''}$${pnl.toFixed(2)}; payout moved to Trade Profit Balance).`,
        type: 'trade_close',
        link: '/positions',
      }),
      pushAuditLog({
        adminUid: user.uid,
        adminUsername,
        action: 'force_close_position',
        targetId: posId,
        details: `Force closed ${symbol} at $${exitPrice} (PnL $${pnl})`,
      }),
    ]);

    return { pnl };
  } catch (err) {
    throw asActionError(err);
  }
}

export async function manageCommunity(params: {
  op: 'upsert' | 'delete';
  communityId: string;
  name?: string;
  category?: string;
  coin?: string;
  badgeColor?: string;
  description?: string;
  botCount?: number;
  activityLevel?: string;
  rules?: string;
  memberBase?: number;
  onlineBase?: number;
  locked?: boolean;
  custom?: boolean;
}): Promise<void> {
  try {
    const user = requireAuthUser();
    const communityId = sanitizeId(params.communityId, 'community');
    const adminUsername = await getAdminUsername(user.uid);
    const roomRef = doc(db, 'communities_state', communityId);

    if (params.op === 'delete') {
      await deleteDoc(roomRef);
      await pushAuditLog({
        adminUid: user.uid,
        adminUsername,
        action: 'delete_community',
        targetId: communityId,
        details: `Deleted community ${communityId}`,
      });
      return;
    }

    const payload: Record<string, unknown> = {
      id: communityId,
      name: sanitizeText(params.name, 80, communityId),
      category: sanitizeText(params.category, 32, 'Majors'),
      coin: sanitizeText(params.coin, 24, 'BTC').toUpperCase(),
      badgeColor: sanitizeText(params.badgeColor, 20, '#AB9FF2'),
      description: sanitizeText(params.description, 240, ''),
      botCount: Math.min(200, Math.max(0, Number(params.botCount ?? 25))),
      activityLevel: ['low', 'medium', 'high'].includes(String(params.activityLevel))
        ? String(params.activityLevel)
        : 'medium',
      rules: sanitizeText(params.rules, 2000, 'Follow room guidelines.'),
      custom: Boolean(params.custom ?? true),
      updatedAt: serverTimestamp(),
    };
    if (typeof params.memberBase === 'number') payload.memberBase = params.memberBase;
    if (typeof params.onlineBase === 'number') payload.onlineBase = params.onlineBase;
    if (typeof params.locked === 'boolean') payload.locked = params.locked;

    const existingSnap = await getDoc(roomRef);
    if (!existingSnap.exists()) {
      payload.locked = Boolean(params.locked ?? false);
      payload.memberBase = Number(params.memberBase ?? 150);
      payload.onlineBase = Number(params.onlineBase ?? 98);
      payload.leaseHolder = '';
      payload.leaseUntil = 0;
      payload.createdAt = serverTimestamp();
    }
    await setDoc(roomRef, payload, { merge: true });

    await pushAuditLog({
      adminUid: user.uid,
      adminUsername,
      action: 'upsert_community',
      targetId: communityId,
      details: `Updated community ${String(payload.name)}`,
    });
  } catch (err) {
    throw asActionError(err);
  }
}

export async function manageCoin(params: {
  op: 'upsert' | 'delete';
  coinId: string;
  symbol?: string;
  name?: string;
  category?: string;
  decimals?: number;
  spreadBps?: number;
  maxLeverage?: number;
  basePrice?: number;
  customPrice?: number | null;
  priceTarget?: number | null;
  targetAtMs?: number | null;
  change24h?: number;
  high24h?: number;
  low24h?: number;
  volume24h?: number;
  active?: boolean;
  badgeColor?: string;
}): Promise<void> {
  try {
    const user = requireAuthUser();
    const coinId = sanitizeId(params.coinId, 'coin').toUpperCase();
    const coinRef = doc(db, 'coins', coinId);

    if (params.op === 'delete') {
      await deleteDoc(coinRef);
      return;
    }

    const adminUsername = await getAdminUsername(user.uid);
    const coinData = {
      id: coinId,
      symbol: sanitizeText(params.symbol, 24, `${coinId}/USDT`).toUpperCase(),
      name: sanitizeText(params.name, 64, coinId),
      category: ['crypto', 'forex', 'metals', 'custom'].includes(String(params.category))
        ? String(params.category)
        : 'custom',
      decimals: Math.min(8, Math.max(0, Number(params.decimals ?? 2))),
      spreadBps: Math.min(500, Math.max(0, Number(params.spreadBps ?? 5))),
      maxLeverage: Math.min(200, Math.max(1, Number(params.maxLeverage ?? 50))),
      basePrice: safeNum(params.basePrice, 0.000001, 10000000, 'base price'),
      customPrice: params.customPrice ? safeNum(params.customPrice, 0.000001, 10000000, 'custom price') : null,
      priceTarget: params.priceTarget ? safeNum(params.priceTarget, 0.000001, 10000000, 'price target') : null,
      targetAtMs: params.targetAtMs ? Number(params.targetAtMs) : null,
      change24h: Number(params.change24h ?? 0),
      high24h: Number(params.high24h ?? params.basePrice ?? 1),
      low24h: Number(params.low24h ?? params.basePrice ?? 1),
      volume24h: Number(params.volume24h ?? 10000000),
      active: params.active !== false,
      badgeColor: sanitizeText(params.badgeColor, 20, '#AB9FF2'),
      updatedAt: serverTimestamp(),
    };

    await setDoc(coinRef, coinData, { merge: true });
    await pushAuditLog({
      adminUid: user.uid,
      adminUsername,
      action: 'upsert_coin',
      targetId: coinId,
      details: `Saved ${coinData.symbol} (${coinData.category})`,
    });
  } catch (err) {
    throw asActionError(err);
  }
}

export async function manageScreenshot(params: {
  op: 'upload' | 'delete';
  shotId?: string;
  title?: string;
  coin?: string;
  imageData?: string;
}): Promise<{ id?: string }> {
  try {
    const user = requireAuthUser();
    if (params.op === 'delete') {
      const shotId = sanitizeId(params.shotId, 'screenshot');
      await deleteDoc(doc(db, 'screenshots', shotId));
      return {};
    }

    const title = sanitizeText(params.title, 80, 'Trade PnL');
    const coin = sanitizeText(params.coin, 24, 'BTC').toUpperCase();
    const imageData = typeof params.imageData === 'string' ? params.imageData : '';
    if (!imageData.startsWith('data:image/') || imageData.length > 420000) {
      throw new Error('Upload a valid compressed image under 400KB.');
    }
    const ref = await addDoc(collection(db, 'screenshots'), {
      title,
      coin,
      imageData,
      createdBy: user.uid,
      createdAt: serverTimestamp(),
    });
    return { id: ref.id };
  } catch (err) {
    throw asActionError(err);
  }
}

export async function updatePlatformSettings(params: {
  minDeposit: number;
  maxDeposit: number;
  minWithdrawal: number;
  maxWithdrawal: number;
  maxProfitPct?: number;
  maxLossPct?: number;
  minResultPct?: number;
  minTradeAmount?: number;
  maxTradeAmount?: number;
  maxSignalProfitPct?: number;
  maxSignalLossPct?: number;
  minSignalResultPct?: number;
  withdrawalFee: number;
  gasFee: number;
  swapFeePct: number;
  defaultSignalDurations: number[];
  depositAddress?: string;
  depositNetwork?: string;
  depositCryptoCoin?: DepositCryptoCoin;
  depositCryptoActive?: boolean;
  btcDepositAddress?: string;
  solDepositAddress?: string;
  tradeAccountAddress?: string;
  solUsdRate?: number | null;
  priceRefreshSeconds?: number;
  startingBonus: number;
  referralBonus: number;
  maintenanceMode: boolean;
}): Promise<void> {
  try {
    const user = requireAuthUser();
    const [adminDocSnap, userDocSnap] = await Promise.all([
      getDoc(doc(db, 'admins', user.uid)),
      getDoc(doc(db, 'users', user.uid)),
    ]);
    const role = String(userDocSnap.data()?.role || 'user');
    const isSiteAdmin =
      isOwnerEmail(user.email) || adminDocSnap.exists() || role === 'admin' || role === 'owner';
    if (!isSiteAdmin) {
      throw new Error('Only site administrators can edit platform settings.');
    }
    const adminUsername = String(userDocSnap.data()?.username || 'Admin');
    const cleanedDurations = Array.isArray(params.defaultSignalDurations)
      ? Array.from(
          new Set(
            params.defaultSignalDurations
              .map((d) => Math.round(Number(d)))
              .filter((d) => Number.isFinite(d) && d >= 1 && d <= 1440)
          )
        ).sort((a, b) => a - b)
      : [5, 15, 30, 60];

    const maxProfitPct = safeNum(
      params.maxSignalProfitPct ?? params.maxProfitPct ?? DEFAULT_PLATFORM_SETTINGS.maxProfitPct,
      0.01,
      1000000,
      'maximum profit % per signal'
    );
    const maxLossPct = safeNum(
      params.maxSignalLossPct ?? params.maxLossPct ?? DEFAULT_PLATFORM_SETTINGS.maxLossPct,
      1,
      100,
      'maximum loss % per signal'
    );
    const minResultCap = Math.min(maxProfitPct, maxLossPct);
    const minResultPct = safeNum(
      params.minSignalResultPct ?? params.minResultPct ?? DEFAULT_PLATFORM_SETTINGS.minResultPct,
      0.01,
      minResultCap,
      'minimum result %'
    );
    const minTradeAmount = safeNum(
      params.minTradeAmount ?? DEFAULT_PLATFORM_SETTINGS.minTradeAmount,
      0.01,
      10000000,
      'minimum trade amount'
    );
    const maxTradeAmount = safeNum(
      params.maxTradeAmount ?? DEFAULT_PLATFORM_SETTINGS.maxTradeAmount,
      minTradeAmount,
      100000000,
      'maximum trade amount'
    );

    const depositCryptoCoin: DepositCryptoCoin = params.depositCryptoCoin === 'SOL' ? 'SOL' : 'BTC';
    const btcDepositAddress = sanitizeText(params.btcDepositAddress, 256, '');
    const solDepositAddress = sanitizeText(params.solDepositAddress, 256, '');
    const tradeAccountAddressRaw =
      params.tradeAccountAddress !== undefined ? sanitizeText(params.tradeAccountAddress, 128, '') : undefined;
    if (tradeAccountAddressRaw && !isValidSolanaAddress(tradeAccountAddressRaw)) {
      throw new Error('Trade Account Solana address must be a valid Solana public key.');
    }
    const depositCryptoActive = params.depositCryptoActive !== false;
    const priceRefreshSeconds = safeNum(
      params.priceRefreshSeconds ?? DEFAULT_PLATFORM_SETTINGS.priceRefreshSeconds,
      10,
      300,
      'price refresh interval (seconds)'
    );
    const activeAddress =
      depositCryptoCoin === 'SOL'
        ? solDepositAddress || sanitizeText(params.depositAddress, 256, '')
        : btcDepositAddress || sanitizeText(params.depositAddress, 256, '');
    const activeNetwork = depositCryptoCoin === 'SOL' ? 'Solana (SOL)' : 'Bitcoin (BTC)';

    const settingsRef = doc(db, 'settings', 'platform');
    let solRatePatch: {
      solUsdRate?: number;
      solRateUpdatedAtMs?: number;
      solRateUpdatedBy?: string;
    } = {};
    let solRateChangeDetails: { prevText: string; nextRate: number } | null = null;

    if (
      params.solUsdRate !== undefined &&
      params.solUsdRate !== null &&
      String(params.solUsdRate).trim() !== ''
    ) {
      const parsedSolRate = Number(
        safeNum(params.solUsdRate, 0.01, 10_000_000, 'SOL/USD exchange rate').toFixed(6)
      );
      const prevSnap = await getDoc(settingsRef);
      const prevRaw = prevSnap.exists() ? Number(prevSnap.data().solUsdRate) : NaN;
      const changed = !Number.isFinite(prevRaw) || Math.abs(prevRaw - parsedSolRate) > 0.000001;
      if (changed) {
        solRatePatch = {
          solUsdRate: parsedSolRate,
          solRateUpdatedAtMs: Date.now(),
          solRateUpdatedBy: adminUsername,
        };
        solRateChangeDetails = {
          prevText:
            Number.isFinite(prevRaw) && prevRaw > 0
              ? `$${prevRaw.toLocaleString('en-US')}`
              : 'Unset',
          nextRate: parsedSolRate,
        };
      }
    }

    const nextSettings = {
      minDeposit: safeNum(params.minDeposit, 1, 100000, 'min deposit'),
      maxDeposit: safeNum(params.maxDeposit, 10, 10000000, 'max deposit'),
      minWithdrawal: safeNum(params.minWithdrawal, 1, 100000, 'min withdrawal'),
      maxWithdrawal: safeNum(params.maxWithdrawal, 10, 10000000, 'max withdrawal'),
      maxProfitPct,
      maxLossPct,
      minResultPct,
      minTradeAmount,
      maxTradeAmount,
      maxSignalProfitPct: maxProfitPct,
      maxSignalLossPct: maxLossPct,
      minSignalResultPct: minResultPct,
      withdrawalFee: safeNum(params.withdrawalFee, 0, 5000, 'withdrawal fee'),
      gasFee: safeNum(params.gasFee, 0, 5000, 'gas fee'),
      swapFeePct: safeNum(params.swapFeePct, 0, 50, 'swap fee %'),
      defaultSignalDurations: cleanedDurations.length > 0 ? cleanedDurations : [5, 15, 30, 60],
      depositAddress: activeAddress,
      depositNetwork: activeNetwork,
      depositCryptoCoin,
      depositCryptoActive,
      btcDepositAddress,
      solDepositAddress,
      ...(tradeAccountAddressRaw !== undefined ? { tradeAccountAddress: tradeAccountAddressRaw } : {}),
      ...solRatePatch,
      priceRefreshSeconds: Math.round(priceRefreshSeconds),
      startingBonus: safeNum(params.startingBonus, 0, 10000, 'starting bonus'),
      referralBonus: safeNum(params.referralBonus, 0, 5000, 'referral bonus'),
      maintenanceMode: Boolean(params.maintenanceMode),
      updatedAt: serverTimestamp(),
    };
    await setDoc(settingsRef, nextSettings, { merge: true });

    const postSaves: Promise<unknown>[] = [
      pushAuditLog({
        adminUid: user.uid,
        adminUsername,
        action: 'update_settings',
        targetId: 'platform',
        details: `Updated platform settings (deposit ${depositCryptoCoin} ${depositCryptoActive ? 'active' : 'paused'}, refresh ${Math.round(priceRefreshSeconds)}s)`,
      }),
    ];
    if (solRateChangeDetails) {
      postSaves.push(
        pushAuditLog({
          adminUid: user.uid,
          adminUsername,
          action: 'update_sol_deposit_rate',
          targetId: 'platform',
          details: `SOL/USD rate changed from ${solRateChangeDetails.prevText} to $${solRateChangeDetails.nextRate.toLocaleString('en-US')}`,
        }),
        pushAdminFeed({
          category: 'settings',
          actorUid: user.uid,
          actorUsername: adminUsername,
          summary: `@${adminUsername} updated SOL/USD deposit rate to $${solRateChangeDetails.nextRate.toLocaleString('en-US')}`,
        })
      );
    }
    await Promise.all(postSaves);
  } catch (err) {
    throw asActionError(err);
  }
}

export async function updateSolDepositRate(params: {
  solUsdRate: number;
}): Promise<{ solUsdRate: number; solRateUpdatedAtMs: number; solRateUpdatedBy: string }> {
  try {
    const user = requireAuthUser();
    const [adminDocSnap, userDocSnap] = await Promise.all([
      getDoc(doc(db, 'admins', user.uid)),
      getDoc(doc(db, 'users', user.uid)),
    ]);
    const role = String(userDocSnap.data()?.role || 'user');
    const isSiteAdmin =
      isOwnerEmail(user.email) || adminDocSnap.exists() || role === 'admin' || role === 'owner';
    if (!isSiteAdmin) {
      throw new Error('Only authorized administrators can update the SOL/USD deposit rate.');
    }

    const rawRate = safeNum(params.solUsdRate, 0.01, 10_000_000, 'SOL/USD exchange rate');
    const solUsdRate = Number(rawRate.toFixed(6));
    const adminUsername = String(userDocSnap.data()?.username || 'Admin');
    const nowMs = Date.now();

    const settingsRef = doc(db, 'settings', 'platform');
    const prevSnap = await getDoc(settingsRef);
    const prevRaw = prevSnap.exists() ? Number(prevSnap.data().solUsdRate) : NaN;
    const prevText =
      Number.isFinite(prevRaw) && prevRaw > 0 ? `$${prevRaw.toLocaleString('en-US')}` : 'Unset';

    await setDoc(
      settingsRef,
      {
        solUsdRate,
        solRateUpdatedAtMs: nowMs,
        solRateUpdatedBy: adminUsername,
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );

    await Promise.all([
      pushAuditLog({
        adminUid: user.uid,
        adminUsername,
        action: 'update_sol_deposit_rate',
        targetId: 'platform',
        details: `SOL/USD rate changed from ${prevText} to $${solUsdRate.toLocaleString('en-US')}`,
      }),
      pushAdminFeed({
        category: 'settings',
        actorUid: user.uid,
        actorUsername: adminUsername,
        summary: `@${adminUsername} updated SOL/USD deposit rate to $${solUsdRate.toLocaleString('en-US')}`,
      }),
    ]);

    return {
      solUsdRate,
      solRateUpdatedAtMs: nowMs,
      solRateUpdatedBy: adminUsername,
    };
  } catch (err) {
    throw asActionError(err);
  }
}

export async function updateTradeAccountAddress(params: {
  address: string;
}): Promise<{ tradeAccountAddress: string }> {
  try {
    const user = requireAuthUser();
    const { adminUsername } = await verifySiteAdminAccess(user.uid, user.email);
    const clean = sanitizeText(params.address, 128, '');
    if (clean && !isValidSolanaAddress(clean)) {
      throw new Error('Enter a valid Solana public wallet address (never enter a private key).');
    }

    const settingsRef = doc(db, 'settings', 'platform');
    await setDoc(
      settingsRef,
      {
        tradeAccountAddress: clean,
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );

    await Promise.all([
      pushAuditLog({
        adminUid: user.uid,
        adminUsername,
        action: 'update_trade_account_address',
        targetId: 'platform',
        details: clean
          ? `Set Trade Account Solana transfer address to ${clean}`
          : 'Reset Trade Account Solana transfer address to code default',
      }),
      pushAdminFeed({
        category: 'settings',
        actorUid: user.uid,
        actorUsername: adminUsername,
        summary: clean
          ? `@${adminUsername} updated the Trade Account Solana transfer address`
          : `@${adminUsername} reset the Trade Account address to code default`,
      }),
    ]);

    return { tradeAccountAddress: clean };
  } catch (err) {
    throw asActionError(err);
  }
}

export async function adminCloseSignal(signalIdRaw: string): Promise<void> {
  try {
    const user = requireAuthUser();
    const signalId = sanitizeId(signalIdRaw, 'signal');
    const adminUsername = await getAdminUsername(user.uid);
    const sigRef = doc(db, 'signals', signalId);
    const snap = await getDoc(sigRef);
    if (!snap.exists()) throw new Error('Signal not found.');
    const sig = snap.data();
    await updateDoc(sigRef, {
      status: 'closed',
      active: false,
      closedAt: serverTimestamp(),
    });
    await Promise.all([
      pushAuditLog({
        adminUid: user.uid,
        adminUsername,
        action: 'close_signal',
        targetId: signalId,
        details: `Closed ${String(sig.pair || signalId)} signal`,
      }),
      pushAdminFeed({
        category: 'signal',
        actorUid: user.uid,
        actorUsername: adminUsername,
        summary: `@${adminUsername} closed ${String(sig.pair || '')} signal`,
      }),
    ]);
  } catch (err) {
    throw asActionError(err);
  }
}

export async function sendBroadcast(params: {
  targetUid?: string;
  title: string;
  message: string;
  severity?: NotificationSeverity;
  isPopup?: boolean;
}): Promise<void> {
  try {
    const user = requireAuthUser();
    const targetUid = sanitizeText(params.targetUid, 128, 'ALL');
    const title = sanitizeText(params.title, 120);
    const message = sanitizeText(params.message, 500);
    const severity: NotificationSeverity = VALID_SEVERITIES.has(params.severity as NotificationSeverity)
      ? (params.severity as NotificationSeverity)
      : 'info';
    const isPopup = Boolean(params.isPopup);
    if (!title || !message) {
      throw new Error('Broadcast title and message are required.');
    }
    const adminUsername = await getAdminUsername(user.uid);
    await createNotification({
      uid: targetUid || 'ALL',
      title,
      message,
      type: targetUid && targetUid !== 'ALL' ? 'admin_direct' : 'broadcast',
      severity,
      isPopup,
      fromLabel: 'Admin',
      senderRole: 'admin',
      senderUsername: adminUsername,
      adminUid: user.uid,
      link: '/notifications',
    });
    await Promise.all([
      pushAuditLog({
        adminUid: user.uid,
        adminUsername,
        action: 'broadcast',
        targetId: targetUid || 'ALL',
        details: `[${severity}${isPopup ? '/popup' : ''}] ${title}: ${message}`,
      }),
      pushAdminFeed({
        category: 'broadcast',
        actorUid: user.uid,
        actorUsername: adminUsername,
        summary: `@${adminUsername} sent ${isPopup ? 'live popup ' : ''}broadcast "${title}"`,
      }),
    ]);
  } catch (err) {
    throw asActionError(err);
  }
}

export async function syncBotUsersToDirectory(force = false): Promise<{ created: number }> {
  try {
    const user = requireAuthUser();
    const [adminDocSnap, userDocSnap] = await Promise.all([
      getDoc(doc(db, 'admins', user.uid)),
      getDoc(doc(db, 'users', user.uid)),
    ]);
    const role = String(userDocSnap.data()?.role || 'user');
    const isSiteAdmin =
      isOwnerEmail(user.email) || adminDocSnap.exists() || role === 'admin' || role === 'owner';
    if (!isSiteAdmin) {
      return { created: 0 };
    }

    const SYNC_SCHEMA_VERSION = 2;
    const sentinelRef = doc(db, 'settings', 'bot_users_sync');
    if (!force) {
      const sentinelSnap = await getDoc(sentinelRef);
      if (
        sentinelSnap.exists() &&
        Number(sentinelSnap.data()?.schemaVersion || 0) >= SYNC_SCHEMA_VERSION &&
        Number(sentinelSnap.data()?.count || 0) >= BOT_PERSONAS.length
      ) {
        return { created: 0 };
      }
    }

    const existingBotsSnap = await getDocs(
      query(
        collection(db, 'users'),
        where('uid', '>=', 'bot_'),
        where('uid', '<=', 'bot_\uf8ff'),
        limit(250)
      )
    );
    const existingById = new Map(existingBotsSnap.docs.map((d) => [d.id, d.data()]));
    const missing = BOT_PERSONAS.filter((p) => !existingById.has(p.id));
    const needsStatsUpgrade = BOT_PERSONAS.filter((p) => {
      const data = existingById.get(p.id);
      if (!data) return false;
      const st = data.stats as Record<string, unknown> | undefined;
      return !st || typeof st.winningTrades !== 'number' || typeof st.bestTrade !== 'number';
    });

    const buildStatsForPersona = (username: string) => {
      const seedHash = username.split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
      const totalTrades = 8 + (seedHash % 38);
      const winningTrades = Math.max(3, Math.round(totalTrades * (0.54 + (seedHash % 24) / 100)));
      const totalProfit = Number((120 + (seedHash % 24) * 135.4).toFixed(2));
      const bestTrade = Number((45 + (seedHash % 18) * 28.5).toFixed(2));
      return { totalTrades, winningTrades, totalProfit, bestTrade };
    };

    let created = 0;
    const chunkSize = 150; // each persona writes 2 docs (profile + wallet) -> 300 writes < 500 batch limit
    for (let i = 0; i < missing.length; i += chunkSize) {
      const slice = missing.slice(i, i + chunkSize);
      const batch = writeBatch(db);
      for (const p of slice) {
        const seedHash = p.username.split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
        const stats = buildStatsForPersona(p.username);
        const referralCode = `PT${p.username.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 6)}${(seedHash % 90) + 10}`;

        batch.set(doc(db, 'users', p.id), {
          uid: p.id,
          username: p.username,
          displayName: p.username,
          avatar: '',
          bio: '',
          role: 'user',
          kycStatus: 'approved',
          frozen: false,
          banned: false,
          referralCode,
          referredBy: '',
          watchlist: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XAUUSD'],
          following: [],
          stats,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        batch.set(doc(db, 'users', p.id, 'private', 'wallet'), {
          uid: p.id,
          mainBalance: 0,
          tradeProfitBalance: 0,
          bonusClaimed: false,
          totalDeposited: 0,
          totalWithdrawn: 0,
          updatedAt: serverTimestamp(),
        });
        created += 1;
      }
      await batch.commit();
    }

    for (let i = 0; i < needsStatsUpgrade.length; i += 300) {
      const slice = needsStatsUpgrade.slice(i, i + 300);
      const batch = writeBatch(db);
      for (const p of slice) {
        batch.update(doc(db, 'users', p.id), {
          stats: buildStatsForPersona(p.username),
          updatedAt: serverTimestamp(),
        });
      }
      await batch.commit();
    }

    await setDoc(
      sentinelRef,
      {
        synced: true,
        schemaVersion: SYNC_SCHEMA_VERSION,
        count: BOT_PERSONAS.length,
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );

    return { created };
  } catch {
    return { created: 0 };
  }
}

export async function seedDefaults(): Promise<void> {
  try {
    const user = requireAuthUser();
    const batch = writeBatch(db);
    const settingsRef = doc(db, 'settings', 'platform');
    const sSnap = await getDoc(settingsRef);
    if (!sSnap.exists()) {
      batch.set(settingsRef, { ...DEFAULT_PLATFORM_SETTINGS, updatedAt: serverTimestamp() });
    }
    for (const c of DEFAULT_COINS) {
      batch.set(doc(db, 'coins', c.id), { ...c, updatedAt: serverTimestamp() }, { merge: true });
    }
    const shotsCheck = await getDocs(query(collection(db, 'screenshots'), limit(1)));
    if (shotsCheck.empty) {
      const defaults = [
        { title: 'BTC Breakout Long', coin: 'BTC', pnl: '+48.6%' },
        { title: 'SOL Momentum Scalp', coin: 'SOL', pnl: '+74.2%' },
        { title: 'ETH Rotation Fill', coin: 'ETH', pnl: '+31.9%' },
      ];
      for (const item of defaults) {
        batch.set(doc(collection(db, 'screenshots')), {
          title: item.title,
          coin: item.coin,
          imageData: makeDefaultScreenshotDataUrl(item.title, item.coin, item.pnl),
          createdBy: user.uid,
          createdAt: serverTimestamp(),
        });
      }
    }
    await batch.commit();
    await syncBotUsersToDirectory(true);
  } catch (err) {
    throw asActionError(err);
  }
}

export function validateCryptoDepositAddress(
  coin: DepositCryptoCoin,
  rawAddress: string
): string {
  const trimmed = rawAddress.trim();
  if (!trimmed) return '';
  if (trimmed.length > 128) {
    throw new Error(`${coin} deposit address is too long (max 128 characters).`);
  }
  if (coin === 'BTC') {
    if (/^bc1[a-z0-9]{25,87}$/i.test(trimmed)) {
      return trimmed.toLowerCase();
    }
    if (/^[13][a-km-zA-HJ-NP-Z1-9]{25,34}$/.test(trimmed)) {
      return trimmed;
    }
    throw new Error(
      `Invalid Bitcoin (BTC) address "${trimmed.slice(0, 18)}...". Use a valid bc1, 1, or 3 address.`
    );
  }
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(trimmed)) {
    throw new Error(
      `Invalid Solana (SOL) address "${trimmed.slice(0, 18)}...". Use a valid Base58 Solana public key.`
    );
  }
  return trimmed;
}

const ALLOWED_WALLET_KEYS = new Set([
  'uid',
  'email',
  'mainBalance',
  'tradeProfitBalance',
  'bonusClaimed',
  'totalDeposited',
  'totalWithdrawn',
  'btcDepositAddress',
  'solDepositAddress',
  'lastOpType',
  'lastOpRef',
  'createdAt',
  'updatedAt',
]);

function buildCleanWalletUpdate(
  targetUid: string,
  existingData: Record<string, unknown> | undefined,
  patch: { btcDepositAddress?: string; solDepositAddress?: string }
): { mode: 'set' | 'update'; payload: Record<string, unknown>; result: UserWallet } {
  const baseMain = Number(Number(existingData?.mainBalance ?? 0).toFixed(2));
  const baseProfit = Number(Number(existingData?.tradeProfitBalance ?? 0).toFixed(2));
  const baseDeposited = Math.max(0, Number(Number(existingData?.totalDeposited ?? 0).toFixed(2)));
  const baseWithdrawn = Math.max(0, Number(Number(existingData?.totalWithdrawn ?? 0).toFixed(2)));
  const nextBtc =
    patch.btcDepositAddress !== undefined
      ? patch.btcDepositAddress
      : typeof existingData?.btcDepositAddress === 'string'
        ? existingData.btcDepositAddress
        : '';
  const nextSol =
    patch.solDepositAddress !== undefined
      ? patch.solDepositAddress
      : typeof existingData?.solDepositAddress === 'string'
        ? existingData.solDepositAddress
        : '';

  const needsRepair =
    !existingData ||
    existingData.uid !== targetUid ||
    typeof existingData.mainBalance !== 'number' ||
    typeof existingData.tradeProfitBalance !== 'number' ||
    typeof existingData.bonusClaimed !== 'boolean' ||
    (existingData.email !== undefined &&
      (typeof existingData.email !== 'string' || existingData.email.length > 128)) ||
    (existingData.totalDeposited !== undefined &&
      (typeof existingData.totalDeposited !== 'number' || existingData.totalDeposited < 0)) ||
    (existingData.totalWithdrawn !== undefined &&
      (typeof existingData.totalWithdrawn !== 'number' || existingData.totalWithdrawn < 0)) ||
    (existingData.btcDepositAddress !== undefined &&
      (typeof existingData.btcDepositAddress !== 'string' || existingData.btcDepositAddress.length > 128)) ||
    (existingData.solDepositAddress !== undefined &&
      (typeof existingData.solDepositAddress !== 'string' || existingData.solDepositAddress.length > 128)) ||
    Object.keys(existingData).some((k) => !ALLOWED_WALLET_KEYS.has(k));

  const cleanFull: Record<string, unknown> = {
    uid: targetUid,
    email: typeof existingData?.email === 'string' ? existingData.email.slice(0, 128) : '',
    mainBalance: Number.isFinite(baseMain) ? baseMain : 0,
    tradeProfitBalance: Number.isFinite(baseProfit) ? baseProfit : 0,
    bonusClaimed: typeof existingData?.bonusClaimed === 'boolean' ? existingData.bonusClaimed : false,
    totalDeposited: Number.isFinite(baseDeposited) ? baseDeposited : 0,
    totalWithdrawn: Number.isFinite(baseWithdrawn) ? baseWithdrawn : 0,
    btcDepositAddress: nextBtc,
    solDepositAddress: nextSol,
    ...(typeof existingData?.lastOpType === 'string' ? { lastOpType: existingData.lastOpType } : {}),
    ...(typeof existingData?.lastOpRef === 'string' ? { lastOpRef: existingData.lastOpRef } : {}),
    ...(existingData?.createdAt ? { createdAt: existingData.createdAt } : {}),
    updatedAt: serverTimestamp(),
  };

  const resultWallet: UserWallet = {
    uid: targetUid,
    email: String(cleanFull.email || ''),
    mainBalance: Number(cleanFull.mainBalance || 0),
    tradeProfitBalance: Number(cleanFull.tradeProfitBalance || 0),
    bonusClaimed: Boolean(cleanFull.bonusClaimed),
    totalDeposited: Number(cleanFull.totalDeposited || 0),
    totalWithdrawn: Number(cleanFull.totalWithdrawn || 0),
    btcDepositAddress: nextBtc,
    solDepositAddress: nextSol,
    updatedAt: Date.now(),
  };

  if (needsRepair) {
    return { mode: 'set', payload: cleanFull, result: resultWallet };
  }

  const updateFields: Record<string, unknown> = {
    updatedAt: serverTimestamp(),
  };
  if (patch.btcDepositAddress !== undefined) {
    updateFields.btcDepositAddress = nextBtc;
  }
  if (patch.solDepositAddress !== undefined) {
    updateFields.solDepositAddress = nextSol;
  }

  return { mode: 'update', payload: updateFields, result: resultWallet };
}

function isFirestorePermissionError(err: unknown): boolean {
  const raw = err instanceof Error ? err.message.toLowerCase() : String(err || '').toLowerCase();
  return raw.includes('permission-denied') || raw.includes('missing or insufficient permissions');
}

export async function adminAssignUserDepositAddress(params: {
  targetUid: string;
  btcDepositAddress?: string;
  solDepositAddress?: string;
  notifyUser?: boolean;
}): Promise<{ wallet: UserWallet; targetUsername: string }> {
  try {
    const user = requireAuthUser();
    const { adminUsername } = await verifySiteAdminAccess(user.uid, user.email);
    const targetUid = sanitizeId(params.targetUid, 'target user');
    if (targetUid.startsWith('bot_')) {
      throw new Error('Cannot assign deposit addresses to simulated bot accounts.');
    }

    const patch: { btcDepositAddress?: string; solDepositAddress?: string } = {};
    if (params.btcDepositAddress !== undefined) {
      patch.btcDepositAddress = validateCryptoDepositAddress('BTC', params.btcDepositAddress);
    }
    if (params.solDepositAddress !== undefined) {
      patch.solDepositAddress = validateCryptoDepositAddress('SOL', params.solDepositAddress);
    }
    if (patch.btcDepositAddress === undefined && patch.solDepositAddress === undefined) {
      throw new Error('Provide a BTC or SOL deposit address to save.');
    }

    const userRef = doc(db, 'users', targetUid);
    const walletRef = doc(db, 'users', targetUid, 'private', 'wallet');
    const depositWalletRef = doc(db, 'settings', `deposit_wallet_${targetUid}`);

    const [uSnap, wSnap, dwSnap] = await Promise.all([
      getDoc(userRef),
      getDoc(walletRef),
      getDoc(depositWalletRef),
    ]);
    if (!uSnap.exists()) {
      throw new Error('Target user account not found.');
    }

    const uData = uSnap.data();
    const targetUsername = String(uData.username || 'Trader');
    const existingWallet = wSnap.exists() ? (wSnap.data() as Record<string, unknown>) : undefined;
    const existingDw = dwSnap.exists() ? (dwSnap.data() as Record<string, unknown>) : undefined;

    const prevBtc =
      typeof existingDw?.btcDepositAddress === 'string'
        ? existingDw.btcDepositAddress
        : typeof existingWallet?.btcDepositAddress === 'string'
          ? existingWallet.btcDepositAddress
          : '';
    const prevSol =
      typeof existingDw?.solDepositAddress === 'string'
        ? existingDw.solDepositAddress
        : typeof existingWallet?.solDepositAddress === 'string'
          ? existingWallet.solDepositAddress
          : '';

    const nextBtc = patch.btcDepositAddress !== undefined ? patch.btcDepositAddress : prevBtc;
    const nextSol = patch.solDepositAddress !== undefined ? patch.solDepositAddress : prevSol;

    const changedCoins: string[] = [];
    if (patch.btcDepositAddress !== undefined && patch.btcDepositAddress !== prevBtc) {
      changedCoins.push(patch.btcDepositAddress ? 'BTC' : 'BTC (cleared)');
    }
    if (patch.solDepositAddress !== undefined && patch.solDepositAddress !== prevSol) {
      changedCoins.push(patch.solDepositAddress ? 'SOL' : 'SOL (cleared)');
    }

    await setDoc(depositWalletRef, {
      uid: targetUid,
      btcDepositAddress: nextBtc,
      solDepositAddress: nextSol,
      updatedBy: user.uid,
      updatedAt: serverTimestamp(),
    });

    const built = buildCleanWalletUpdate(targetUid, existingWallet, {
      btcDepositAddress: nextBtc,
      solDepositAddress: nextSol,
    });

    try {
      if (built.mode === 'set') {
        await setDoc(walletRef, built.payload);
      } else {
        await updateDoc(walletRef, built.payload);
      }
    } catch (walletErr) {
      if (!isFirestorePermissionError(walletErr)) {
        throw walletErr;
      }
    }

    const updatedWallet = built.result;

    const assignedNoticeCoins = [
      patch.btcDepositAddress ? 'BTC' : null,
      patch.solDepositAddress ? 'SOL' : null,
    ].filter(Boolean);

    const postTasks: Promise<unknown>[] = [
      pushAuditLog({
        adminUid: user.uid,
        adminUsername,
        action: 'assign_deposit_address',
        targetId: targetUid,
        details: `Updated deposit addresses for @${targetUsername} (${changedCoins.length > 0 ? changedCoins.join(', ') : 'saved'})`,
      }),
    ];

    if (params.notifyUser !== false && assignedNoticeCoins.length > 0) {
      postTasks.push(
        createNotification({
          uid: targetUid,
          title: 'Deposit Wallet Address Assigned',
          message: `Your personal ${assignedNoticeCoins.join(' & ')} deposit wallet address has been assigned. Open Wallet → Deposit to view and copy it.`,
          type: 'deposit_address_assigned',
          link: '/wallet?tab=deposit',
        })
      );
    }

    await Promise.all(postTasks);

    return { wallet: updatedWallet, targetUsername };
  } catch (err) {
    if (isFirestorePermissionError(err)) {
      const current = auth.currentUser;
      if (current && !current.emailVerified) {
        throw new Error('Your admin account email must be verified in Firebase Auth to write wallet addresses.');
      }
      throw new Error(
        'Only authorized site administrators with a verified email can assign deposit addresses.'
      );
    }
    throw asActionError(err);
  }
}

export async function adminBulkAssignDepositAddresses(params: {
  assignments: Array<{
    targetUid: string;
    btcDepositAddress?: string;
    solDepositAddress?: string;
  }>;
  notifyUsers?: boolean;
}): Promise<{ updatedCount: number; wallets: Record<string, UserWallet> }> {
  try {
    const user = requireAuthUser();
    const { adminUsername } = await verifySiteAdminAccess(user.uid, user.email);

    if (!Array.isArray(params.assignments) || params.assignments.length === 0) {
      throw new Error('Provide at least one user address assignment.');
    }
    if (params.assignments.length > 200) {
      throw new Error('You can assign up to 200 users per batch.');
    }

    const normalized: Array<{
      targetUid: string;
      btcDepositAddress?: string;
      solDepositAddress?: string;
    }> = [];
    const seenBtc = new Map<string, string>();
    const seenSol = new Map<string, string>();

    for (const item of params.assignments) {
      const targetUid = sanitizeId(item.targetUid, 'target user');
      if (targetUid.startsWith('bot_')) {
        throw new Error('Cannot assign deposit addresses to simulated bot accounts.');
      }
      const btcAddr =
        item.btcDepositAddress !== undefined
          ? validateCryptoDepositAddress('BTC', item.btcDepositAddress)
          : undefined;
      const solAddr =
        item.solDepositAddress !== undefined
          ? validateCryptoDepositAddress('SOL', item.solDepositAddress)
          : undefined;

      if (btcAddr) {
        const key = btcAddr.toLowerCase();
        const prevOwner = seenBtc.get(key);
        if (prevOwner && prevOwner !== targetUid) {
          throw new Error(`Duplicate BTC address "${btcAddr.slice(0, 14)}..." found in batch.`);
        }
        seenBtc.set(key, targetUid);
      }
      if (solAddr) {
        const prevOwner = seenSol.get(solAddr);
        if (prevOwner && prevOwner !== targetUid) {
          throw new Error(`Duplicate SOL address "${solAddr.slice(0, 14)}..." found in batch.`);
        }
        seenSol.set(solAddr, targetUid);
      }

      if (btcAddr !== undefined || solAddr !== undefined) {
        normalized.push({
          targetUid,
          ...(btcAddr !== undefined ? { btcDepositAddress: btcAddr } : {}),
          ...(solAddr !== undefined ? { solDepositAddress: solAddr } : {}),
        });
      }
    }

    if (normalized.length === 0) {
      throw new Error('No address changes to apply.');
    }

    const wallets: Record<string, UserWallet> = {};
    const notifyTargets: Array<{ uid: string; coins: string[] }> = [];

    for (let i = 0; i < normalized.length; i += 50) {
      const slice = normalized.slice(i, i + 50);
      const [walletSnaps, dwSnaps] = await Promise.all([
        Promise.all(
          slice.map((entry) => getDoc(doc(db, 'users', entry.targetUid, 'private', 'wallet')))
        ),
        Promise.all(
          slice.map((entry) => getDoc(doc(db, 'settings', `deposit_wallet_${entry.targetUid}`)))
        ),
      ]);

      const dwBatch = writeBatch(db);
      const walletBatch = writeBatch(db);

      for (let idx = 0; idx < slice.length; idx++) {
        const entry = slice[idx];
        const wSnap = walletSnaps[idx];
        const dwSnap = dwSnaps[idx];
        const wRef = doc(db, 'users', entry.targetUid, 'private', 'wallet');
        const dwRef = doc(db, 'settings', `deposit_wallet_${entry.targetUid}`);
        const existingData = wSnap.exists() ? (wSnap.data() as Record<string, unknown>) : undefined;
        const existingDw = dwSnap.exists() ? (dwSnap.data() as Record<string, unknown>) : undefined;

        const prevBtc =
          typeof existingDw?.btcDepositAddress === 'string'
            ? existingDw.btcDepositAddress
            : typeof existingData?.btcDepositAddress === 'string'
              ? existingData.btcDepositAddress
              : '';
        const prevSol =
          typeof existingDw?.solDepositAddress === 'string'
            ? existingDw.solDepositAddress
            : typeof existingData?.solDepositAddress === 'string'
              ? existingData.solDepositAddress
              : '';

        const nextBtc = entry.btcDepositAddress !== undefined ? entry.btcDepositAddress : prevBtc;
        const nextSol = entry.solDepositAddress !== undefined ? entry.solDepositAddress : prevSol;

        dwBatch.set(dwRef, {
          uid: entry.targetUid,
          btcDepositAddress: nextBtc,
          solDepositAddress: nextSol,
          updatedBy: user.uid,
          updatedAt: serverTimestamp(),
        });

        const built = buildCleanWalletUpdate(entry.targetUid, existingData, {
          btcDepositAddress: nextBtc,
          solDepositAddress: nextSol,
        });
        if (built.mode === 'set') {
          walletBatch.set(wRef, built.payload);
        } else {
          walletBatch.update(wRef, built.payload);
        }
        wallets[entry.targetUid] = built.result;

        const coins = [
          entry.btcDepositAddress ? 'BTC' : null,
          entry.solDepositAddress ? 'SOL' : null,
        ].filter((c): c is string => Boolean(c));
        if (coins.length > 0) {
          notifyTargets.push({ uid: entry.targetUid, coins });
        }
      }

      await dwBatch.commit();
      try {
        await walletBatch.commit();
      } catch (walletErr) {
        if (!isFirestorePermissionError(walletErr)) {
          throw walletErr;
        }
      }
    }

    await Promise.all([
      pushAuditLog({
        adminUid: user.uid,
        adminUsername,
        action: 'bulk_assign_deposit_addresses',
        targetId: 'users',
        details: `Assigned personal deposit addresses to ${normalized.length} user(s)`,
      }),
      pushAdminFeed({
        category: 'admin',
        actorUid: user.uid,
        actorUsername: adminUsername,
        summary: `@${adminUsername} assigned personal deposit addresses to ${normalized.length} user(s)`,
      }),
      ...(params.notifyUsers !== false
        ? notifyTargets.slice(0, 50).map((t) =>
            createNotification({
              uid: t.uid,
              title: 'Deposit Wallet Address Assigned',
              message: `Your personal ${t.coins.join(' & ')} deposit wallet address is ready in Wallet → Deposit.`,
              type: 'deposit_address_assigned',
              link: '/wallet?tab=deposit',
            })
          )
        : []),
    ]);

    return { updatedCount: normalized.length, wallets };
  } catch (err) {
    if (isFirestorePermissionError(err)) {
      const current = auth.currentUser;
      if (current && !current.emailVerified) {
        throw new Error('Your admin account email must be verified in Firebase Auth to write wallet addresses.');
      }
      throw new Error(
        'Only authorized site administrators with a verified email can assign deposit addresses.'
      );
    }
    throw asActionError(err);
  }
}
