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

export async function requestDeposit(params: {
  amount: number;
  network?: string;
  txNote?: string;
}): Promise<{ depositId: string }> {
  try {
    const user = requireAuthUser();
    const userRef = doc(db, 'users', user.uid);
    const settingsRef = doc(db, 'settings', 'platform');
    const [userSnap, settingsSnap] = await Promise.all([getDoc(userRef), getDoc(settingsRef)]);
    if (!userSnap.exists()) throw new Error('Account profile not initialized yet.');
    const userData = userSnap.data();
    if (userData.banned || userData.frozen) {
      throw new Error('Your account is currently restricted from financial actions.');
    }

    const settings = normalizePlatformSettings(settingsSnap.exists() ? settingsSnap.data() : null);
    if (settings.maintenanceMode) {
      throw new Error('Deposits are temporarily paused during maintenance.');
    }

    const amount = safeNum(params.amount, Number(settings.minDeposit), Number(settings.maxDeposit), 'deposit amount');
    const network = sanitizeText(params.network, 64, String(settings.depositNetwork));
    const txNote = sanitizeText(params.txNote, 200, '');

    const depositRef = doc(collection(db, 'deposits'));
    const txRef = doc(collection(db, 'transactions'));
    const batch = writeBatch(db);
    batch.set(depositRef, {
      uid: user.uid,
      username: userData.username,
      email: (user.email || '').toLowerCase(),
      amount,
      network,
      address: String(settings.depositAddress),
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
      note: `Deposit request (${network})`,
      counterpartyUsername: '',
      createdAt: serverTimestamp(),
    });
    await batch.commit();

    await Promise.all([
      createNotification({
        uid: user.uid,
        title: 'Deposit Pending Review',
        message: `Your deposit request of $${amount.toFixed(2)} has been submitted and is awaiting confirmation.`,
        type: 'deposit_pending',
        link: '/wallet',
      }),
      pushAdminFeed({
        category: 'deposit',
        actorUid: user.uid,
        actorUsername: String(userData.username),
        summary: `@${userData.username} submitted a $${amount.toFixed(2)} deposit request`,
      }),
    ]);

    return { depositId: depositRef.id };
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

    let docSnap = await getDoc(doc(db, 'users', queryInput));
    if (!docSnap.exists()) {
      const q = await getDocs(
        query(collection(db, 'users'), where('username', '==', queryInput.toLowerCase()), limit(1))
      );
      if (!q.empty) docSnap = q.docs[0];
    }
    if (!docSnap.exists()) {
      throw new Error(`Trader "${queryInput}" not found.`);
    }
    const d = docSnap.data();
    return {
      uid: docSnap.id,
      username: String(d.username || 'Trader'),
      displayName: String(d.displayName || d.username || 'Trader'),
      avatar: String(d.avatar || ''),
    };
  } catch (err) {
    throw asActionError(err);
  }
}

export async function transferUser(params: {
  recipient: string;
  amount: number;
  note?: string;
}): Promise<{ recipientUsername: string; amount: number }> {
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

    return { recipientUsername, amount };
  } catch (err) {
    throw asActionError(err);
  }
}

export async function moveProfitBalance(params: {
  direction: 'profit_to_main' | 'main_to_profit';
  amount: number;
}): Promise<{ amount: number; fee: number; netToMain: number; swapFeePct: number }> {
  try {
    const user = requireAuthUser();
    const direction = params.direction === 'main_to_profit' ? 'main_to_profit' : 'profit_to_main';
    const amount = safeNum(params.amount, 1, 10000000, 'swap amount');

    const userRef = doc(db, 'users', user.uid);
    const walletRef = doc(db, 'users', user.uid, 'private', 'wallet');
    const settingsRef = doc(db, 'settings', 'platform');
    const txRef = doc(collection(db, 'transactions'));
    const notifRef = doc(collection(db, 'notifications'));

    let appliedFee = 0;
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
        appliedPct = settings.swapFeePct;
        appliedFee = Number(((amount * appliedPct) / 100).toFixed(2));
        if (mainBal < appliedFee) {
          throw new Error('Add funds to your main balance to cover the swap fee');
        }
        tx.update(walletRef, {
          mainBalance: Number((mainBal + amount - appliedFee).toFixed(2)),
          tradeProfitBalance: Number((profitBal - amount).toFixed(2)),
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
            ? `Swapped $${amount.toFixed(2)} from Trade Profit to Main Balance (${appliedPct}% fee: $${appliedFee.toFixed(2)} from Main)`
            : `Moved $${amount.toFixed(2)} from Main Balance to Trade Profit Balance`,
        counterpartyUsername: '',
        createdAt: serverTimestamp(),
      });

      tx.set(notifRef, {
        uid: user.uid,
        title: 'Balance Swap Completed',
        message:
          direction === 'profit_to_main'
            ? `Swapped $${amount.toFixed(2)} to Main Balance with $${appliedFee.toFixed(2)} (${appliedPct}%) fee deducted from Main Balance.`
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
      netToMain: direction === 'profit_to_main' ? Number((amount - appliedFee).toFixed(2)) : amount,
      swapFeePct: appliedPct,
    };
  } catch (err) {
    throw asActionError(err);
  }
}
