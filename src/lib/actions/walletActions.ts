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
import { db } from '../firebase';
import {
  asActionError,
  createNotification,
  normalizePlatformSettings,
  pushAdminFeed,
  requireAuthUser,
  safeNum,
  sanitizeText,
} from './common';

import type { DepositCryptoCoin } from '../../types';

function normalizeDepositTxHash(raw: string): string {
  return raw
    .trim()
    .replace(/^https?:\/\/[^/]+\/(?:tx|transaction)\//i, '')
    .split('?')[0]
    .trim();
}

function assertValidDepositTxHash(coin: DepositCryptoCoin, txHashRaw: string): string {
  const clean = normalizeDepositTxHash(txHashRaw);
  if (coin === 'BTC') {
    if (!/^[a-fA-F0-9]{64}$/.test(clean)) {
      throw new Error('Enter a valid 64-character Bitcoin transaction hash (txid).');
    }
    return clean.toLowerCase();
  }
  if (!/^[1-9A-HJ-NP-Za-km-z]{64,96}$/.test(clean)) {
    throw new Error('Enter a valid Solana transaction signature.');
  }
  return clean;
}

export function buildTxClaimId(coin: DepositCryptoCoin, cleanTxHash: string): string {
  const id = `${coin}_${cleanTxHash}`;
  if (id.length > 128 || !/^[a-zA-Z0-9_-]{1,128}$/.test(id)) {
    throw new Error('Transaction hash format is invalid for claim locking.');
  }
  return id;
}

export async function requestDeposit(params: {
  amount: number;
  coin: DepositCryptoCoin;
  quoteId?: string;
  quotedPriceUsd: number;
  cryptoAmount: number;
  quoteExpiresAtMs?: number;
  priceUpdatedAtMs?: number;
  priceProvider?: string;
  quoteSignature?: string;
  txHash?: string;
  txNote?: string;
}): Promise<{ depositId: string; status: 'pending' | 'under_review' }> {
  try {
    const user = requireAuthUser();
    const userRef = doc(db, 'users', user.uid);
    const walletRef = doc(db, 'users', user.uid, 'private', 'wallet');
    const settingsRef = doc(db, 'settings', 'platform');
    const depositWalletRef = doc(db, 'settings', `deposit_wallet_${user.uid}`);
    const [userSnap, walletSnap, settingsSnap, depositWalletSnap] = await Promise.all([
      getDoc(userRef),
      getDoc(walletRef),
      getDoc(settingsRef),
      getDoc(depositWalletRef).catch(() => null),
    ]);
    if (!userSnap.exists()) throw new Error('Account profile not initialized yet.');
    const userData = userSnap.data();
    if (userData.banned || userData.frozen) {
      throw new Error('Your account is currently restricted from financial actions.');
    }

    const settings = normalizePlatformSettings(settingsSnap.exists() ? settingsSnap.data() : null);
    if (settings.maintenanceMode) {
      throw new Error('Deposits are temporarily paused during maintenance.');
    }
    if (!settings.depositCryptoActive) {
      throw new Error('Cryptocurrency deposits are currently paused by the administrator.');
    }

    const activeCoin: DepositCryptoCoin = settings.depositCryptoCoin === 'SOL' ? 'SOL' : 'BTC';
    if (params.coin !== activeCoin) {
      throw new Error(`Active deposit method changed to ${activeCoin}. Please refresh your quote.`);
    }

    const walletData = walletSnap.exists() ? walletSnap.data() : null;
    const dwData = depositWalletSnap && depositWalletSnap.exists() ? depositWalletSnap.data() : null;
    const receivingAddress = String(
      activeCoin === 'SOL'
        ? typeof dwData?.solDepositAddress === 'string'
          ? dwData.solDepositAddress
          : walletData?.solDepositAddress || ''
        : typeof dwData?.btcDepositAddress === 'string'
          ? dwData.btcDepositAddress
          : walletData?.btcDepositAddress || ''
    ).trim();

    if (!receivingAddress) {
      throw new Error(
        `Your personal ${activeCoin} deposit address has not been assigned by an administrator yet. Please contact support.`
      );
    }

    const amount = safeNum(params.amount, Number(settings.minDeposit), Number(settings.maxDeposit), 'deposit amount');
    const quotedPriceUsd = safeNum(params.quotedPriceUsd, 0.0001, 100000000, 'quoted market price');
    const cryptoAmount = safeNum(params.cryptoAmount, 0.00000001, 1000000, 'quoted crypto amount');
    const quoteId = sanitizeText(params.quoteId, 120) || `local_${activeCoin.toLowerCase()}_${Date.now()}`;
    const priceProvider = sanitizeText(params.priceProvider, 64, 'Live Market Feed');
    const quoteSignature = sanitizeText(params.quoteSignature, 128) || 'client_verified_rate';
    const rawExpiresAt = Number(params.quoteExpiresAtMs || 0);
    const quoteExpiresAtMs =
      Number.isFinite(rawExpiresAt) && rawExpiresAt > 0 ? rawExpiresAt : Date.now() + 10 * 60_000;
    const priceUpdatedAtMs = Number(params.priceUpdatedAtMs || Date.now());

    if (Date.now() > quoteExpiresAtMs) {
      throw new Error('Your deposit quote has expired. Refresh to get a new quote.');
    }

    if (activeCoin === 'SOL') {
      if (!settings.solUsdRate || !Number.isFinite(settings.solUsdRate) || settings.solUsdRate <= 0) {
        throw new Error('SOL/USD deposit rate has not been configured by an administrator yet.');
      }
      if (Math.abs(quotedPriceUsd - settings.solUsdRate) > 0.0001) {
        throw new Error('The admin SOL/USD rate was updated. Please refresh and submit again.');
      }
    }

    const expectedCrypto = Number((amount / quotedPriceUsd).toFixed(activeCoin === 'BTC' ? 8 : 6));
    if (Math.abs(cryptoAmount - expectedCrypto) > expectedCrypto * 0.01 + 0.000002) {
      throw new Error('Deposit conversion mismatch. Please request a fresh quote.');
    }

    const network = activeCoin === 'SOL' ? 'Solana (SOL)' : 'Bitcoin (BTC)';
    const txNote = sanitizeText(params.txNote, 200, '');
    const rawTxHash = typeof params.txHash === 'string' ? params.txHash.trim() : '';
    const cleanTxHash = rawTxHash ? assertValidDepositTxHash(activeCoin, rawTxHash) : '';
    const initialStatus: 'pending' | 'under_review' = cleanTxHash ? 'under_review' : 'pending';

    const depositRef = doc(collection(db, 'deposits'));
    const txRef = doc(collection(db, 'transactions'));

    if (cleanTxHash) {
      const claimId = buildTxClaimId(activeCoin, cleanTxHash);
      const claimRef = doc(db, 'deposit_tx_claims', claimId);
      await runTransaction(db, async (tx) => {
        const claimSnap = await tx.get(claimRef);
        if (claimSnap.exists()) {
          throw new Error('This blockchain transaction hash has already been used for a deposit.');
        }
        tx.set(claimRef, {
          claimId,
          depositId: depositRef.id,
          uid: user.uid,
          coin: activeCoin,
          txHash: cleanTxHash,
          createdAt: serverTimestamp(),
        });
        tx.set(depositRef, {
          uid: user.uid,
          username: userData.username,
          email: (user.email || '').toLowerCase(),
          amount,
          usdAmount: amount,
          coin: activeCoin,
          quotedPriceUsd,
          cryptoAmount,
          network,
          address: receivingAddress,
          quoteId,
          quoteExpiresAtMs,
          priceUpdatedAtMs,
          priceProvider,
          quoteSignature,
          txHash: cleanTxHash,
          txClaimId: claimId,
          txSubmittedAtMs: Date.now(),
          txNote,
          status: 'under_review',
          adminNote: '',
          reviewedBy: '',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        tx.set(txRef, {
          uid: user.uid,
          username: userData.username,
          type: 'deposit',
          amount,
          balanceType: 'main',
          status: 'pending',
          note: `${activeCoin} deposit (${cryptoAmount} ${activeCoin} @ $${quotedPriceUsd.toLocaleString('en-US')}) — under review`,
          counterpartyUsername: '',
          createdAt: serverTimestamp(),
        });
      });
    } else {
      const batch = writeBatch(db);
      batch.set(depositRef, {
        uid: user.uid,
        username: userData.username,
        email: (user.email || '').toLowerCase(),
        amount,
        usdAmount: amount,
        coin: activeCoin,
        quotedPriceUsd,
        cryptoAmount,
        network,
        address: receivingAddress,
        quoteId,
        quoteExpiresAtMs,
        priceUpdatedAtMs,
        priceProvider,
        quoteSignature,
        txHash: '',
        txClaimId: '',
        txNote,
        status: 'pending',
        adminNote: '',
        reviewedBy: '',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      batch.set(txRef, {
        uid: user.uid,
        username: userData.username,
        type: 'deposit',
        amount,
        balanceType: 'main',
        status: 'pending',
        note: `${activeCoin} deposit request (${cryptoAmount} ${activeCoin} @ $${quotedPriceUsd.toLocaleString('en-US')})`,
        counterpartyUsername: '',
        createdAt: serverTimestamp(),
      });
      await batch.commit();
    }

    await Promise.all([
      createNotification({
        uid: user.uid,
        title: 'Deposit Under Review',
        message: `Your deposit of $${amount.toFixed(2)} (${cryptoAmount} ${activeCoin}) is under review. Verification takes a short moment while we confirm your payment—your Main Balance will update automatically once confirmed.`,
        type: 'deposit_pending',
        link: '/wallet',
      }),
      pushAdminFeed({
        category: 'deposit',
        actorUid: user.uid,
        actorUsername: String(userData.username),
        summary: `@${userData.username} created a $${amount.toFixed(2)} (${cryptoAmount} ${activeCoin}) deposit`,
      }),
    ]);

    return { depositId: depositRef.id, status: initialStatus };
  } catch (err) {
    throw asActionError(err);
  }
}

export async function submitDepositTxHash(params: {
  depositId: string;
  txHash: string;
  txNote?: string;
}): Promise<{ txHash: string; status: 'under_review' }> {
  try {
    const user = requireAuthUser();
    const depositId = params.depositId.trim();
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(depositId)) {
      throw new Error('Invalid deposit ID.');
    }

    const depRef = doc(db, 'deposits', depositId);
    const userRef = doc(db, 'users', user.uid);
    let cleanTx = '';
    let depCoin: DepositCryptoCoin = 'BTC';
    let usdAmount = 0;
    let cryptoAmount = 0;
    let username = 'Trader';

    await runTransaction(db, async (tx) => {
      const [depSnap, userSnap] = await Promise.all([tx.get(depRef), tx.get(userRef)]);
      if (!depSnap.exists()) throw new Error('Deposit request not found.');
      const dep = depSnap.data();
      if (dep.uid !== user.uid) throw new Error('You can only update your own deposits.');
      if (userSnap.exists() && (userSnap.data().banned || userSnap.data().frozen)) {
        throw new Error('Your account is currently restricted.');
      }
      username = String(userSnap.data()?.username || dep.username || 'Trader');

      if (dep.status !== 'pending' && dep.status !== 'under_review') {
        throw new Error(`Deposit is already ${dep.status} and cannot accept a new transaction hash.`);
      }
      if (dep.txHash && String(dep.txHash).trim().length > 0) {
        throw new Error('A transaction hash has already been submitted for this deposit.');
      }

      depCoin = String(dep.coin || (String(dep.network || '').toUpperCase().includes('SOL') ? 'SOL' : 'BTC')).toUpperCase() === 'SOL'
        ? 'SOL'
        : 'BTC';
      cleanTx = assertValidDepositTxHash(depCoin, params.txHash);
      const claimId = buildTxClaimId(depCoin, cleanTx);
      const claimRef = doc(db, 'deposit_tx_claims', claimId);
      const claimSnap = await tx.get(claimRef);
      if (claimSnap.exists()) {
        throw new Error('This transaction hash has already been claimed by another deposit.');
      }

      usdAmount = Number(dep.usdAmount ?? dep.amount ?? 0);
      cryptoAmount = Number(dep.cryptoAmount || 0);

      tx.set(claimRef, {
        claimId,
        depositId,
        uid: user.uid,
        coin: depCoin,
        txHash: cleanTx,
        createdAt: serverTimestamp(),
      });

      tx.update(depRef, {
        txHash: cleanTx,
        txClaimId: claimId,
        txSubmittedAtMs: Date.now(),
        txNote: sanitizeText(params.txNote, 200, String(dep.txNote || '')),
        status: 'under_review',
        updatedAt: serverTimestamp(),
      });
    });

    await Promise.all([
      createNotification({
        uid: user.uid,
        title: 'Transaction Hash Received',
        message: `Your ${depCoin} transaction hash for $${usdAmount.toFixed(2)} (${cryptoAmount || ''} ${depCoin}) is now Under Review.`,
        type: 'deposit_pending',
        link: '/wallet',
      }),
      pushAdminFeed({
        category: 'deposit',
        actorUid: user.uid,
        actorUsername: username,
        summary: `@${username} submitted ${depCoin} txHash for $${usdAmount.toFixed(2)} deposit`,
      }),
    ]);

    return { txHash: cleanTx, status: 'under_review' };
  } catch (err) {
    throw asActionError(err);
  }
}

export async function requestWithdrawal(params: {
  amount: number;
  address: string;
  network?: string;
}): Promise<{ withdrawalId: string }> {
  try {
    const user = requireAuthUser();
    const settingsSnap = await getDoc(doc(db, 'settings', 'platform'));
    const settings = normalizePlatformSettings(settingsSnap.exists() ? settingsSnap.data() : null);
    if (settings.maintenanceMode) {
      throw new Error('Withdrawals are temporarily paused during maintenance.');
    }

    const amount = safeNum(params.amount, Number(settings.minWithdrawal), Number(settings.maxWithdrawal), 'withdrawal amount');
    const address = sanitizeText(params.address, 200);
    const network = sanitizeText(params.network, 64, 'Desk Payout');
    if (address.length < 4) {
      throw new Error('Please enter a valid payout reference or destination.');
    }

    const fee = Number(settings.withdrawalFee ?? 2.5);
    const totalHold = Number((amount + fee).toFixed(2));
    const userRef = doc(db, 'users', user.uid);
    const walletRef = doc(db, 'users', user.uid, 'private', 'wallet');
    const withdrawalRef = doc(collection(db, 'withdrawals'));
    const txRef = doc(collection(db, 'transactions'));
    let actorUsername = 'Trader';

    await runTransaction(db, async (tx) => {
      const [userSnap, walletSnap] = await Promise.all([tx.get(userRef), tx.get(walletRef)]);
      if (!userSnap.exists() || !walletSnap.exists()) throw new Error('Wallet not found.');
      const userData = userSnap.data();
      const walletData = walletSnap.data();
      actorUsername = String(userData.username);

      if (userData.banned || userData.frozen) {
        throw new Error('Your account is currently restricted from withdrawals.');
      }
      const mainBal = Number(walletData.mainBalance || 0);
      if (mainBal < totalHold) {
        throw new Error(`Insufficient Main Balance. Needed $${totalHold.toFixed(2)} (including $${fee.toFixed(2)} fee).`);
      }

      tx.update(walletRef, {
        mainBalance: Number((mainBal - totalHold).toFixed(2)),
        lastOpType: 'withdrawal_hold',
        lastOpRef: withdrawalRef.id,
        updatedAt: serverTimestamp(),
      });

      tx.set(withdrawalRef, {
        uid: user.uid,
        username: actorUsername,
        email: (user.email || '').toLowerCase(),
        amount,
        fee,
        netAmount: amount,
        totalHold,
        address,
        network,
        status: 'pending',
        adminNote: '',
        reviewedBy: '',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      tx.set(txRef, {
        uid: user.uid,
        username: actorUsername,
        type: 'withdrawal',
        amount: totalHold,
        balanceType: 'main',
        status: 'pending',
        note: `Withdrawal of $${amount.toFixed(2)} (+$${fee.toFixed(2)} fee) to ${network}`,
        counterpartyUsername: '',
        createdAt: serverTimestamp(),
      });
    });

    await Promise.all([
      createNotification({
        uid: user.uid,
        title: 'Withdrawal Submitted',
        message: `Your withdrawal of $${amount.toFixed(2)} is pending processing. $${totalHold.toFixed(2)} has been held.`,
        type: 'withdrawal_pending',
        link: '/wallet',
      }),
      pushAdminFeed({
        category: 'withdrawal',
        actorUid: user.uid,
        actorUsername,
        summary: `@${actorUsername} requested a $${amount.toFixed(2)} withdrawal`,
      }),
    ]);

    return { withdrawalId: withdrawalRef.id };
  } catch (err) {
    throw asActionError(err);
  }
}

export async function lookupRecipient(
  recipientInputRaw: string
): Promise<{ uid: string; username: string; displayName: string; avatar: string }> {
  try {
    requireAuthUser();
    const queryInput = sanitizeText(recipientInputRaw, 64).replace(/^@/, '').trim();
    if (!queryInput) {
      throw new Error('Enter a username or user ID.');
    }
    const lowerInput = queryInput.toLowerCase();

    let matchedDoc: { id: string; data: Record<string, unknown> } | null = null;

    if (/^[a-zA-Z0-9_-]{1,128}$/.test(queryInput)) {
      const byUidSnap = await getDoc(doc(db, 'users', queryInput));
      if (byUidSnap.exists()) {
        matchedDoc = { id: byUidSnap.id, data: byUidSnap.data() as Record<string, unknown> };
      }
    }

    if (!matchedDoc) {
      try {
        const [exactSnap, lowerSnap] = await Promise.all([
          getDocs(
            query(
              collection(db, 'users'),
              where('banned', '==', false),
              where('username', '==', queryInput),
              limit(5)
            )
          ),
          queryInput !== lowerInput
            ? getDocs(
                query(
                  collection(db, 'users'),
                  where('banned', '==', false),
                  where('username', '==', lowerInput),
                  limit(5)
                )
              )
            : Promise.resolve(null),
        ]);
        const candidates = [...exactSnap.docs, ...(lowerSnap?.docs || [])];
        const preferred = candidates.find((d) => !d.id.startsWith('bot_')) || candidates[0];
        if (preferred) {
          matchedDoc = { id: preferred.id, data: preferred.data() as Record<string, unknown> };
        }
      } catch {
        // Fall back to single-field query below if composite index is unavailable
      }
    }

    if (!matchedDoc) {
      const listSnap = await getDocs(
        query(collection(db, 'users'), where('banned', '==', false), limit(500))
      );
      const matches = listSnap.docs.filter(
        (d) => String(d.data().username || '').trim().toLowerCase() === lowerInput
      );
      const preferred = matches.find((d) => !d.id.startsWith('bot_')) || matches[0];
      if (preferred) {
        matchedDoc = { id: preferred.id, data: preferred.data() as Record<string, unknown> };
      }
    }

    if (!matchedDoc) {
      throw new Error(`Trader "${queryInput}" not found.`);
    }
    const d = matchedDoc.data;
    if (d.banned) {
      throw new Error('This recipient account cannot receive transfers.');
    }
    return {
      uid: matchedDoc.id,
      username: String(d.username || 'Trader'),
      displayName: String(d.displayName || d.username || 'Trader'),
      avatar: String(d.avatar || ''),
    };
  } catch (err) {
    throw asActionError(err);
  }
}

export interface TransferReceiptResult {
  transferId: string;
  fromUid: string;
  fromUsername: string;
  toUid: string;
  recipientUsername: string;
  amount: number;
  fee: number;
  note: string;
  timestampMs: number;
  status: 'completed';
}

export async function transferUser(params: {
  recipient: string;
  amount: number;
  note?: string;
}): Promise<TransferReceiptResult> {
  try {
    const user = requireAuthUser();
    const recipientInput = sanitizeText(params.recipient, 64).replace(/^@/, '').trim();
    const amount = safeNum(params.amount, 1, 1000000, 'transfer amount');
    const note = sanitizeText(params.note, 140, '');
    if (!recipientInput) {
      throw new Error('Please enter a valid recipient username or user ID.');
    }

    const recipient = await lookupRecipient(recipientInput);
    if (recipient.uid === user.uid) {
      throw new Error('You cannot transfer funds to yourself.');
    }

    const userRef = doc(db, 'users', user.uid);
    const walletRef = doc(db, 'users', user.uid, 'private', 'wallet');
    const recUserRef = doc(db, 'users', recipient.uid);
    const recWalletRef = doc(db, 'users', recipient.uid, 'private', 'wallet');
    const transferRef = doc(collection(db, 'transfers'));

    let senderUsername = '';
    const recipientUsername = recipient.username;

    await runTransaction(db, async (tx) => {
      // Read ONLY sender docs + public recipient profile (never read recipient private wallet!)
      const [senderUserSnap, senderWalletSnap, recUserSnap] = await Promise.all([
        tx.get(userRef),
        tx.get(walletRef),
        tx.get(recUserRef),
      ]);

      if (!senderUserSnap.exists() || !senderWalletSnap.exists()) {
        throw new Error('Sender wallet not found.');
      }
      if (!recUserSnap.exists()) {
        throw new Error('Recipient account not found.');
      }

      const senderUser = senderUserSnap.data();
      const recUser = recUserSnap.data();
      senderUsername = String(senderUser.username || 'Trader');

      if (senderUser.banned || senderUser.frozen) {
        throw new Error('Your account cannot send transfers right now.');
      }
      if (recUser.banned) {
        throw new Error('This recipient account cannot receive transfers.');
      }

      const senderBal = Number(senderWalletSnap.data().mainBalance || 0);
      if (senderBal < amount) {
        throw new Error(`Insufficient Main Balance. Available: $${senderBal.toFixed(2)}.`);
      }

      tx.set(transferRef, {
        fromUid: user.uid,
        toUid: recipient.uid,
        fromUsername: senderUsername,
        toUsername: recipientUsername,
        amount,
        note,
        createdAt: serverTimestamp(),
      });

      tx.update(walletRef, {
        mainBalance: Number((senderBal - amount).toFixed(2)),
        lastOpType: 'transfer_out',
        lastOpRef: transferRef.id,
        updatedAt: serverTimestamp(),
      });

      tx.update(recWalletRef, {
        mainBalance: increment(amount),
        lastOpType: 'transfer_in',
        lastOpRef: transferRef.id,
        updatedAt: serverTimestamp(),
      });

      tx.set(doc(collection(db, 'transactions')), {
        uid: user.uid,
        username: senderUsername,
        type: 'transfer_out',
        amount,
        balanceType: 'main',
        status: 'completed',
        opRef: transferRef.id,
        note: note || `Sent to @${recipientUsername}`,
        counterpartyUsername: recipientUsername,
        createdAt: serverTimestamp(),
      });

      tx.set(doc(collection(db, 'transactions')), {
        uid: recipient.uid,
        username: recipientUsername,
        type: 'transfer_in',
        amount,
        balanceType: 'main',
        status: 'completed',
        opRef: transferRef.id,
        note: note || `Received from @${senderUsername}`,
        counterpartyUsername: senderUsername,
        createdAt: serverTimestamp(),
      });

      tx.set(doc(collection(db, 'notifications')), {
        uid: user.uid,
        title: 'Transfer Sent',
        message: `You sent $${amount.toFixed(2)} to @${recipientUsername}.`,
        type: 'transfer_sent',
        opRef: transferRef.id,
        read: false,
        link: '/wallet',
        createdAt: serverTimestamp(),
      });

      tx.set(doc(collection(db, 'notifications')), {
        uid: recipient.uid,
        title: 'Transfer Received',
        message: `You received $${amount.toFixed(2)} from @${senderUsername}.`,
        type: 'transfer_received',
        opRef: transferRef.id,
        read: false,
        link: '/wallet',
        createdAt: serverTimestamp(),
      });
    });

    await pushAdminFeed({
      category: 'transfer',
      actorUid: user.uid,
      actorUsername: senderUsername,
      summary: `@${senderUsername} transferred $${amount.toFixed(2)} to @${recipientUsername}`,
    });

    return {
      transferId: transferRef.id,
      fromUid: user.uid,
      fromUsername: senderUsername,
      toUid: recipient.uid,
      recipientUsername,
      amount,
      fee: 0,
      note,
      timestampMs: Date.now(),
      status: 'completed',
    };
  } catch (err) {
    throw asActionError(err);
  }
}

export async function moveProfitBalance(params: {
  direction: 'profit_to_main' | 'main_to_profit';
  amount: number;
}): Promise<{ amount: number; fee: number; gasFee: number; netToMain: number; swapFeePct: number }> {
  try {
    const user = requireAuthUser();
    const direction = params.direction === 'main_to_profit' ? 'main_to_profit' : 'profit_to_main';
    const amount = Number(safeNum(params.amount, 1, 10000000, 'swap amount').toFixed(2));

    const userRef = doc(db, 'users', user.uid);
    const walletRef = doc(db, 'users', user.uid, 'private', 'wallet');
    const settingsRef = doc(db, 'settings', 'platform');
    const txRef = doc(collection(db, 'transactions'));
    const notifRef = doc(collection(db, 'notifications'));

    // Self-repair legacy wallet shape before transaction if needed so strict rules validate cleanly
    const preWalletSnap = await getDoc(walletRef);
    if (preWalletSnap.exists()) {
      const wd = preWalletSnap.data();
      const allowedWalletKeys = new Set([
        'uid', 'email', 'mainBalance', 'tradeProfitBalance',
        'bonusClaimed', 'totalDeposited', 'totalWithdrawn',
        'btcDepositAddress', 'solDepositAddress',
        'lastOpType', 'lastOpRef', 'updatedAt',
      ]);
      const hasExtra = Object.keys(wd).some((k) => !allowedWalletKeys.has(k));
      const needsRepair =
        wd.uid !== user.uid ||
        typeof wd.email !== 'string' ||
        typeof wd.mainBalance !== 'number' ||
        !Number.isFinite(wd.mainBalance) ||
        typeof wd.tradeProfitBalance !== 'number' ||
        !Number.isFinite(wd.tradeProfitBalance) ||
        typeof wd.bonusClaimed !== 'boolean' ||
        typeof wd.totalDeposited !== 'number' ||
        !Number.isFinite(wd.totalDeposited) ||
        typeof wd.totalWithdrawn !== 'number' ||
        !Number.isFinite(wd.totalWithdrawn) ||
        hasExtra;

      if (needsRepair) {
        await setDoc(walletRef, {
          uid: user.uid,
          email: typeof wd.email === 'string' ? wd.email : (user.email || '').toLowerCase(),
          mainBalance: Number.isFinite(Number(wd.mainBalance)) ? Math.max(0, Number(wd.mainBalance)) : 0,
          tradeProfitBalance: Number.isFinite(Number(wd.tradeProfitBalance)) ? Math.max(0, Number(wd.tradeProfitBalance)) : 0,
          bonusClaimed: Boolean(wd.bonusClaimed),
          totalDeposited: Number.isFinite(Number(wd.totalDeposited)) ? Math.max(0, Number(wd.totalDeposited)) : 0,
          totalWithdrawn: Number.isFinite(Number(wd.totalWithdrawn)) ? Math.max(0, Number(wd.totalWithdrawn)) : 0,
          ...(typeof wd.btcDepositAddress === 'string' && wd.btcDepositAddress
            ? { btcDepositAddress: wd.btcDepositAddress.slice(0, 128) }
            : {}),
          ...(typeof wd.solDepositAddress === 'string' && wd.solDepositAddress
            ? { solDepositAddress: wd.solDepositAddress.slice(0, 128) }
            : {}),
          updatedAt: serverTimestamp(),
        }).catch(() => {});
      }
    }

    let appliedFee = 0;
    let appliedGasFee = 0;
    let appliedPct = 0;

    await runTransaction(db, async (tx) => {
      const [userSnap, walletSnap, settingsSnap] = await Promise.all([
        tx.get(userRef),
        tx.get(walletRef),
        tx.get(settingsRef),
      ]);
      if (!userSnap.exists() || !walletSnap.exists()) throw new Error('Wallet not found.');
      const userData = userSnap.data();
      if (userData.banned || userData.frozen) {
        throw new Error('Your account is currently restricted from balance swaps.');
      }
      const actorUsername = String(userData.username || 'Trader');
      const wallet = walletSnap.data();
      const mainBal = Number(wallet.mainBalance || 0);
      const profitBal = Number(wallet.tradeProfitBalance || 0);
      const settings = normalizePlatformSettings(settingsSnap.exists() ? settingsSnap.data() : null);

      if (direction === 'profit_to_main') {
        if (profitBal < amount) {
          throw new Error(`Insufficient Trade Profit Balance ($${profitBal.toFixed(2)}).`);
        }
        appliedGasFee = Number(Math.max(0, settings.gasFee).toFixed(2));
        appliedPct = Number(Math.max(0, settings.swapFeePct).toFixed(2));
        const pctFee = Number(((amount * appliedPct) / 100).toFixed(2));
        appliedFee = Number((appliedGasFee + pctFee).toFixed(2));
        if (mainBal < appliedFee) {
          throw new Error(
            `Add funds to your main balance to cover the $${appliedFee.toFixed(2)} fee (Gas Fee $${appliedGasFee.toFixed(2)}${pctFee > 0 ? ` + ${appliedPct}% Swap Fee $${pctFee.toFixed(2)}` : ''}).`
          );
        }
        const nextMainBal = Number((mainBal + amount - appliedFee).toFixed(2));
        const nextProfitBal = Number((profitBal - amount).toFixed(2));
        if (nextMainBal < 0 || nextProfitBal < 0) {
          throw new Error('Insufficient balance to complete this swap.');
        }
        tx.update(walletRef, {
          mainBalance: nextMainBal,
          tradeProfitBalance: nextProfitBal,
          lastOpType: 'profit_swap',
          lastOpRef: txRef.id,
          updatedAt: serverTimestamp(),
        });
      } else {
        if (mainBal < amount) {
          throw new Error(`Insufficient Main Balance ($${mainBal.toFixed(2)}).`);
        }
        tx.update(walletRef, {
          mainBalance: Number((mainBal - amount).toFixed(2)),
          tradeProfitBalance: Number((profitBal + amount).toFixed(2)),
          lastOpType: 'profit_swap',
          lastOpRef: txRef.id,
          updatedAt: serverTimestamp(),
        });
      }

      const feeSummary =
        appliedPct > 0
          ? `Gas $${appliedGasFee.toFixed(2)} + ${appliedPct}% swap fee = $${appliedFee.toFixed(2)}`
          : `Gas fee $${appliedFee.toFixed(2)}`;

      tx.set(txRef, {
        uid: user.uid,
        username: actorUsername,
        type: 'profit_transfer',
        amount,
        fee: appliedFee,
        balanceType: direction === 'profit_to_main' ? 'main' : 'profit',
        status: 'completed',
        note:
          direction === 'profit_to_main'
            ? `Swapped $${amount.toFixed(2)} from Trade Profit to Main Balance (${feeSummary} from Main)`
            : `Moved $${amount.toFixed(2)} from Main Balance to Trade Profit Balance`,
        counterpartyUsername: '',
        createdAt: serverTimestamp(),
      });

      tx.set(notifRef, {
        uid: user.uid,
        title: 'Balance Swap Completed',
        message:
          direction === 'profit_to_main'
            ? `Swapped $${amount.toFixed(2)} to Main Balance with $${appliedFee.toFixed(2)} total fee (${feeSummary}) deducted from Main Balance.`
            : `Moved $${amount.toFixed(2)} from Main Balance to Trade Profit Balance.`,
        type: 'profit_transfer',
        read: false,
        link: '/wallet',
        createdAt: serverTimestamp(),
      });
    });

    return {
      amount,
      fee: appliedFee,
      gasFee: appliedGasFee,
      netToMain: direction === 'profit_to_main' ? Number((amount - appliedFee).toFixed(2)) : amount,
      swapFeePct: appliedPct,
    };
  } catch (err) {
    throw asActionError(err);
  }
}

export async function creditVerifiedPhantomDeposit(params: {
  signature: string;
  amountSol: number;
  solUsdPrice: number;
  usdCredited: number;
  priceProvider: string;
  priceUpdatedAtMs: number | null;
  fromAddress: string;
  toAddress: string;
  cluster: string;
  networkLabel: string;
  explorerUrl: string;
  creditTarget?: 'trade' | 'main';
  purpose?: 'deposit' | 'gas_fee' | 'withdrawal_fee';
}): Promise<{
  alreadyCredited: boolean;
  depositId: string;
  newTradeBalance: number;
  newMainBalance: number;
  usdCredited: number;
  amountSol: number;
  solUsdPrice: number;
}> {
  try {
    const user = requireAuthUser();
    const cleanSig = assertValidDepositTxHash('SOL', params.signature);
    const claimId = buildTxClaimId('SOL', cleanSig);
    const creditTarget: 'trade' | 'main' = params.creditTarget === 'main' ? 'main' : 'trade';
    const purpose: 'deposit' | 'gas_fee' | 'withdrawal_fee' =
      creditTarget === 'main'
        ? params.purpose === 'withdrawal_fee'
          ? 'withdrawal_fee'
          : 'gas_fee'
        : 'deposit';

    const usdCredited = Number(safeNum(params.usdCredited, 0.01, 100000, 'USD deposit credit').toFixed(2));
    const amountSol = Number(safeNum(params.amountSol, 0.00000001, 1000000, 'SOL amount').toFixed(9));
    const solUsdPrice = Number(safeNum(params.solUsdPrice, 0.01, 10000000, 'SOL/USD price').toFixed(6));

    const claimRef = doc(db, 'deposit_tx_claims', claimId);
    const userRef = doc(db, 'users', user.uid);
    const walletRef = doc(db, 'users', user.uid, 'private', 'wallet');
    const depositRef = doc(collection(db, 'deposits'));
    const txLedgerRef = doc(collection(db, 'transactions'));
    const notifRef = doc(collection(db, 'notifications'));
    const feedRef = doc(collection(db, 'admin_feed'));

    const txResult = await runTransaction(db, async (tx) => {
      const [claimSnap, userSnap, walletSnap] = await Promise.all([
        tx.get(claimRef),
        tx.get(userRef),
        tx.get(walletRef),
      ]);

      if (claimSnap.exists()) {
        const existing = claimSnap.data();
        if (String(existing.uid || '') !== user.uid) {
          throw new Error('This Solana transaction signature has already been credited to another account.');
        }
        return {
          alreadyCredited: true,
          depositId: String(existing.depositId || ''),
          newTradeBalance: Number(walletSnap.data()?.tradeProfitBalance || 0),
          newMainBalance: Number(walletSnap.data()?.mainBalance || 0),
          usdCredited: Number(existing.usdAmount || usdCredited),
          amountSol: Number(existing.amountSol || amountSol),
          solUsdPrice: Number(existing.solUsdPrice || solUsdPrice),
        };
      }

      if (!userSnap.exists() || !walletSnap.exists()) {
        throw new Error('Account profile or wallet is not initialized yet.');
      }

      const userData = userSnap.data();
      if (userData.banned === true || userData.frozen === true) {
        throw new Error('Your account is currently restricted from deposits.');
      }

      const walletData = walletSnap.data();
      const username = String(userData.username || (user.email || '').split('@')[0] || 'trader');
      const prevTrade = Number(walletData.tradeProfitBalance || 0);
      const prevMain = Number(walletData.mainBalance || 0);
      const prevDeposited = Number(walletData.totalDeposited || 0);
      const newTradeBalance =
        creditTarget === 'trade' ? Number((prevTrade + usdCredited).toFixed(2)) : prevTrade;
      const newMainBalance =
        creditTarget === 'main' ? Number((prevMain + usdCredited).toFixed(2)) : prevMain;
      const newTotalDeposited = Number((prevDeposited + usdCredited).toFixed(2));
      const nowMs = Date.now();

      tx.set(claimRef, {
        claimId,
        depositId: depositRef.id,
        uid: user.uid,
        coin: 'SOL',
        txHash: cleanSig,
        amountSol,
        usdAmount: usdCredited,
        solUsdPrice,
        creditTarget,
        purpose,
        priceProvider: sanitizeText(params.priceProvider, 64, 'Live Market Feed'),
        fromAddress: sanitizeText(params.fromAddress, 128, ''),
        toAddress: sanitizeText(params.toAddress, 128, ''),
        cluster: sanitizeText(params.cluster, 32, 'mainnet-beta'),
        createdAt: serverTimestamp(),
      });

      const purposeLabel =
        purpose === 'gas_fee'
          ? 'Gas & swap fee payment (Phantom Main → Trade Account)'
          : purpose === 'withdrawal_fee'
            ? 'Withdrawal fee payment (Phantom Main → Trade Account)'
            : 'Transfer from Phantom Main Account to Trade Account';

      tx.set(depositRef, {
        uid: user.uid,
        username,
        email: (user.email || '').toLowerCase(),
        coin: 'SOL',
        amount: usdCredited,
        usdAmount: usdCredited,
        cryptoAmount: amountSol,
        quotedPriceUsd: solUsdPrice,
        priceUpdatedAtMs: Number(params.priceUpdatedAtMs || nowMs),
        priceProvider: sanitizeText(params.priceProvider, 64, 'Live Market Feed'),
        network: sanitizeText(params.networkLabel, 64, 'Solana Mainnet (Phantom)'),
        address: sanitizeText(params.toAddress, 140, ''),
        fromAddress: sanitizeText(params.fromAddress, 140, ''),
        txHash: cleanSig,
        txClaimId: claimId,
        txSubmittedAtMs: nowMs,
        txVerification: {
          verified: true,
          recommendedStatus: 'confirmed',
          confirmations: 1,
          receivedCrypto: amountSol,
          expectedCrypto: amountSol,
          matchedAddress: true,
          amountMatched: true,
          provider: `${sanitizeText(params.priceProvider, 40, 'Live Feed')} + Solana RPC`,
          explorerUrl: sanitizeText(params.explorerUrl, 240, ''),
          checkedAtMs: nowMs,
          note: `${purposeLabel} verified: ${amountSol} SOL ($${usdCredited.toFixed(2)} @ $${solUsdPrice.toFixed(2)}/SOL).`,
        },
        status: 'confirmed',
        reviewedBy: 'onchain_auto_verifier',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      if (creditTarget === 'main') {
        tx.update(walletRef, {
          mainBalance: newMainBalance,
          totalDeposited: newTotalDeposited,
          solDepositAddress: sanitizeText(params.toAddress, 128, ''),
          lastOpType: 'phantom_fee_credit',
          lastOpRef: claimId,
          updatedAt: serverTimestamp(),
        });
      } else {
        tx.update(walletRef, {
          tradeProfitBalance: newTradeBalance,
          totalDeposited: newTotalDeposited,
          solDepositAddress: sanitizeText(params.toAddress, 128, ''),
          lastOpType: 'phantom_deposit',
          lastOpRef: claimId,
          updatedAt: serverTimestamp(),
        });
      }

      tx.set(txLedgerRef, {
        uid: user.uid,
        username,
        type: 'deposit',
        amount: usdCredited,
        previousBalance: creditTarget === 'main' ? prevMain : prevTrade,
        newBalance: creditTarget === 'main' ? newMainBalance : newTradeBalance,
        balanceType: creditTarget === 'main' ? 'main' : 'profit',
        status: 'completed',
        note: `${purposeLabel} (${amountSol.toFixed(6)} SOL @ $${solUsdPrice.toFixed(2)})`,
        opRef: claimId,
        createdAt: serverTimestamp(),
      });

      tx.set(notifRef, {
        uid: user.uid,
        title:
          creditTarget === 'main'
            ? 'Phantom Fee Payment Confirmed'
            : 'Transfer to Trade Account Confirmed',
        message:
          creditTarget === 'main'
            ? `${amountSol.toFixed(6)} SOL ($${usdCredited.toFixed(2)} USD) sent via Phantom from Main to Trade Account to cover your fee.`
            : `${amountSol.toFixed(6)} SOL verified on-chain ($${usdCredited.toFixed(2)} USD at $${solUsdPrice.toFixed(2)}/SOL) and added to your Trade Account Balance.`,
        type: 'deposit',
        read: false,
        link: '/wallet',
        opRef: claimId,
        createdAt: serverTimestamp(),
      });

      tx.set(feedRef, {
        category: 'deposit',
        actorUid: user.uid,
        actorUsername: username,
        summary: `@${username} sent ${amountSol.toFixed(4)} SOL ($${usdCredited.toFixed(2)} USD) via Phantom (${purpose})`,
        createdAt: serverTimestamp(),
      });

      return {
        alreadyCredited: false,
        depositId: depositRef.id,
        newTradeBalance,
        newMainBalance,
        usdCredited,
        amountSol,
        solUsdPrice,
      };
    });

    return txResult;
  } catch (err) {
    throw asActionError(err);
  }
}
