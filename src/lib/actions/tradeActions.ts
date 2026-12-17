import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  runTransaction,
  serverTimestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import { db } from '../firebase';
import {
  computeRequiredBalanceUsd,
  computeScenarioPnl,
  computeScenarioTargetPrice,
  getSignalCreatedAtMs,
  getSignalExpiresAtMs,
} from '../signalScenario';
import type { SignalData } from '../../types';
import {
  asActionError,
  createNotification,
  pushAdminFeed,
  requireAuthUser,
  safeNum,
  sanitizeId,
  sanitizeText,
} from './common';

interface CandleSlice {
  high: number;
  low: number;
  close: number;
  timeMs: number;
}

async function fetchBinanceCandlesSince(symbolId: string, sinceMs: number): Promise<CandleSlice[]> {
  if (!symbolId.endsWith('USDT')) return [];
  try {
    const startTime = Math.max(sinceMs - 60000, Date.now() - 1000 * 60 * 60 * 24 * 7);
    const url = `https://api.binance.com/api/v3/klines?symbol=${encodeURIComponent(symbolId)}&interval=1m&startTime=${startTime}&limit=500`;
    const resp = await fetch(url, { signal: AbortSignal.timeout(3500) });
    if (!resp.ok) return [];
    const rows = (await resp.json()) as unknown[];
    if (!Array.isArray(rows)) return [];
    return rows
      .filter((r): r is [number, string, string, string, string] => Array.isArray(r) && r.length >= 5)
      .map((r) => ({
        timeMs: Number(r[0]),
        high: Number(r[2]),
        low: Number(r[3]),
        close: Number(r[4]),
      }))
      .filter((c) => Number.isFinite(c.high) && Number.isFinite(c.low) && Number.isFinite(c.close));
  } catch {
    return [];
  }
}

async function closeSignalDocIfExpired(sigId: string): Promise<void> {
  if (!sigId) return;
  try {
    const sigRef = doc(db, 'signals', sigId);
    const snap = await getDoc(sigRef);
    if (!snap.exists()) return;
    const data = snap.data();
    if (data.status !== 'active') return;
    const exp =
      (data.expiresAt as { toMillis?: () => number } | undefined)?.toMillis?.() ||
      Number(data.expiresAtMs || 0);
    if (exp > 0 && Date.now() < exp) return;
    await updateDoc(sigRef, {
      status: 'closed',
      active: false,
      closedAt: serverTimestamp(),
    });
  } catch {
    // Non-fatal: server clock / permissions / concurrent close
  }
}

function computePnl(side: string, entryPrice: number, exitPrice: number, sizeUsd: number): number {
  if (entryPrice <= 0) return 0;
  const pct = side === 'buy' ? (exitPrice - entryPrice) / entryPrice : (entryPrice - exitPrice) / entryPrice;
  return Number((sizeUsd * pct).toFixed(2));
}

function evaluateCandlesForTrigger(params: {
  side: string;
  entryPrice: number;
  sizeUsd: number;
  marginUsed: number;
  takeProfit: number | null;
  stopLoss: number | null;
  candles: CandleSlice[];
  fallbackPrice: number;
}): { closePrice: number; reason: 'manual' | 'tp' | 'sl' | 'liquidation' } {
  const { side, entryPrice, sizeUsd, marginUsed, takeProfit, stopLoss, candles, fallbackPrice } = params;
  const liqLossUsd = marginUsed * 0.85;
  const liqMovePct = liqLossUsd / Math.max(sizeUsd, 1);
  const liqPrice =
    side === 'buy' ? entryPrice * (1 - liqMovePct) : entryPrice * (1 + liqMovePct);

  for (const c of candles) {
    if (side === 'buy') {
      if (c.low <= liqPrice) return { closePrice: Number(liqPrice.toFixed(6)), reason: 'liquidation' };
      if (stopLoss !== null && stopLoss > 0 && c.low <= stopLoss) return { closePrice: stopLoss, reason: 'sl' };
      if (takeProfit !== null && takeProfit > 0 && c.high >= takeProfit) return { closePrice: takeProfit, reason: 'tp' };
    } else {
      if (c.high >= liqPrice) return { closePrice: Number(liqPrice.toFixed(6)), reason: 'liquidation' };
      if (stopLoss !== null && stopLoss > 0 && c.high >= stopLoss) return { closePrice: stopLoss, reason: 'sl' };
      if (takeProfit !== null && takeProfit > 0 && c.low <= takeProfit) return { closePrice: takeProfit, reason: 'tp' };
    }
  }

  if (side === 'buy') {
    if (fallbackPrice <= liqPrice) return { closePrice: Number(liqPrice.toFixed(6)), reason: 'liquidation' };
    if (stopLoss !== null && stopLoss > 0 && fallbackPrice <= stopLoss) return { closePrice: stopLoss, reason: 'sl' };
    if (takeProfit !== null && takeProfit > 0 && fallbackPrice >= takeProfit) return { closePrice: takeProfit, reason: 'tp' };
  } else {
    if (fallbackPrice >= liqPrice) return { closePrice: Number(liqPrice.toFixed(6)), reason: 'liquidation' };
    if (stopLoss !== null && stopLoss > 0 && fallbackPrice >= stopLoss) return { closePrice: stopLoss, reason: 'sl' };
    if (takeProfit !== null && takeProfit > 0 && fallbackPrice <= takeProfit) return { closePrice: takeProfit, reason: 'tp' };
  }

  return { closePrice: fallbackPrice, reason: 'manual' };
}

export async function openOrder(params: {
  coinId: string;
  side: 'buy' | 'sell';
  orderType: 'market' | 'limit';
  sizeUsd: number;
  leverage: number;
  marketPrice: number;
  limitPrice?: number | null;
  takeProfit?: number | null;
  stopLoss?: number | null;
  signalId?: string;
}): Promise<{ positionId: string; entryPrice: number }> {
  try {
    const user = requireAuthUser();
    const coinId = sanitizeId(params.coinId, 'coin');
    const side = params.side === 'sell' ? 'sell' : 'buy';
    const orderType = params.orderType === 'limit' ? 'limit' : 'market';
    const sizeUsd = safeNum(params.sizeUsd, 0.5, 100000000, 'position size');
    const leverage = safeNum(params.leverage, 1, 200, 'leverage');
    const marketPrice = safeNum(params.marketPrice, 0.000001, 10000000, 'market price');
    const limitPrice = orderType === 'limit' ? safeNum(params.limitPrice, 0.000001, 10000000, 'limit price') : null;
    const takeProfit = params.takeProfit ? safeNum(params.takeProfit, 0.000001, 10000000, 'take profit') : null;
    const stopLoss = params.stopLoss ? safeNum(params.stopLoss, 0.000001, 10000000, 'stop loss') : null;
    const signalId = sanitizeText(params.signalId, 128, '');

    const coinSnap = await getDoc(doc(db, 'coins', coinId));
    const coinData = coinSnap.exists() ? coinSnap.data() : null;
    const maxLev = Number(coinData?.maxLeverage ?? 100);
    if (leverage > maxLev) {
      throw new Error(`Maximum leverage for ${coinId} is ${maxLev}x.`);
    }
    const spreadBps = Number(coinData?.spreadBps ?? 4);
    const spreadFactor = spreadBps / 10000;
    const baseExecPrice = orderType === 'limit' && limitPrice ? limitPrice : marketPrice;
    const entryPrice =
      orderType === 'market'
        ? Number((side === 'buy' ? baseExecPrice * (1 + spreadFactor / 2) : baseExecPrice * (1 - spreadFactor / 2)).toFixed(6))
        : baseExecPrice;

    if (takeProfit !== null) {
      if (side === 'buy' && takeProfit <= entryPrice) {
        throw new Error('For a Buy position, Take Profit must be above entry price.');
      }
      if (side === 'sell' && takeProfit >= entryPrice) {
        throw new Error('For a Sell position, Take Profit must be below entry price.');
      }
    }
    if (stopLoss !== null) {
      if (side === 'buy' && stopLoss >= entryPrice) {
        throw new Error('For a Buy position, Stop Loss must be below entry price.');
      }
      if (side === 'sell' && stopLoss <= entryPrice) {
        throw new Error('For a Sell position, Stop Loss must be above entry price.');
      }
    }

    const marginUsed = Number((sizeUsd / leverage).toFixed(2));
    const fee = Number((sizeUsd * 0.0006).toFixed(2));
    const totalCost = Number((marginUsed + fee).toFixed(2));
    const lots = Number((sizeUsd / Math.max(entryPrice, 0.0001)).toFixed(4));

    const userRef = doc(db, 'users', user.uid);
    const walletRef = doc(db, 'users', user.uid, 'private', 'wallet');
    const posRef = doc(collection(db, 'positions'));
    let actorUsername = 'Trader';

    await runTransaction(db, async (tx) => {
      const [userSnap, walletSnap] = await Promise.all([
        tx.get(userRef),
        tx.get(walletRef),
      ]);
      if (!userSnap.exists() || !walletSnap.exists()) throw new Error('Wallet not found.');
      const userData = userSnap.data();
      actorUsername = String(userData.username || 'Trader');
      if (userData.banned || userData.frozen) {
        throw new Error('Trading is restricted on this account.');
      }
      const tradeBal = Number(walletSnap.data().tradeProfitBalance || 0);
      if (tradeBal < totalCost) {
        throw new Error(
          `Insufficient Trade Account Balance. Required margin + fee is $${totalCost.toFixed(2)}, available $${tradeBal.toFixed(2)}.`
        );
      }

      tx.update(walletRef, {
        tradeProfitBalance: Number((tradeBal - totalCost).toFixed(2)),
        lastOpType: 'trade_open',
        lastOpRef: posRef.id,
        updatedAt: serverTimestamp(),
      });

      tx.set(posRef, {
        uid: user.uid,
        username: actorUsername,
        coinId,
        symbol: String(coinData?.symbol || coinId),
        side,
        orderType,
        status: orderType === 'market' ? 'open' : 'pending_limit',
        sizeUsd,
        lots,
        leverage,
        marginUsed,
        fee,
        entryPrice,
        limitPrice,
        takeProfit,
        stopLoss,
        closePrice: null,
        realizedPnl: 0,
        lastSettledPnl: 0,
        signalId,
        openedAtMs: Date.now(),
        openedAt: serverTimestamp(),
        closedAt: null,
        updatedAt: serverTimestamp(),
      });

      tx.set(doc(collection(db, 'transactions')), {
        uid: user.uid,
        username: actorUsername,
        type: 'trade_open',
        amount: totalCost,
        balanceType: 'profit',
        status: 'completed',
        note: `${side.toUpperCase()} ${coinData?.symbol || coinId} $${sizeUsd.toFixed(0)} @ ${leverage}x (${orderType})`,
        counterpartyUsername: '',
        createdAt: serverTimestamp(),
      });
    });

    await Promise.all([
      createNotification({
        uid: user.uid,
        title: orderType === 'market' ? 'Position Opened' : 'Limit Order Placed',
        message: `${side.toUpperCase()} ${coinData?.symbol || coinId} ($${sizeUsd.toFixed(2)} at ${leverage}x) at $${entryPrice}.`,
        type: 'trade_open',
        link: '/positions',
      }),
      pushAdminFeed({
        category: 'trade',
        actorUid: user.uid,
        actorUsername,
        summary: `@${actorUsername} opened ${side.toUpperCase()} ${coinData?.symbol || coinId} ($${sizeUsd.toFixed(0)} · ${leverage}x)`,
      }),
    ]);

    return { positionId: posRef.id, entryPrice };
  } catch (err) {
    throw asActionError(err);
  }
}

export async function enterSignalTrade(params: {
  signalId: string;
  leverage?: number;
}): Promise<{ positionId: string; entryPrice: number; stakeUsd: number }> {
  try {
    const user = requireAuthUser();
    const signalId = sanitizeId(params.signalId, 'signal');

    const signalRef = doc(db, 'signals', signalId);
    const partRef = doc(db, 'signals', signalId, 'participants', user.uid);
    const userRef = doc(db, 'users', user.uid);
    const walletRef = doc(db, 'users', user.uid, 'private', 'wallet');
    const posRef = doc(collection(db, 'positions'));

    let actorUsername = 'Trader';
    let entryPrice = 0;
    let stakeUsd = 0;
    let pair = '';
    let side: 'buy' | 'sell' = 'buy';
    let leverage = 10;

    await runTransaction(db, async (tx) => {
      const [sigSnap, partSnap, userSnap, walletSnap] = await Promise.all([
        tx.get(signalRef),
        tx.get(partRef),
        tx.get(userRef),
        tx.get(walletRef),
      ]);

      if (!sigSnap.exists()) throw new Error('Signal not found.');
      const sig = sigSnap.data() as SignalData;
      const expiresAtMs = getSignalExpiresAtMs(sig);
      const startedAtMs = getSignalCreatedAtMs(sig);

      if (sig.status !== 'active' || Date.now() >= expiresAtMs) {
        throw new Error('This signal has closed. Wait for the next signal.');
      }
      if (partSnap.exists()) {
        throw new Error('You have already joined this signal.');
      }
      if (!userSnap.exists() || !walletSnap.exists()) {
        throw new Error('Wallet not found.');
      }

      const userData = userSnap.data();
      actorUsername = String(userData.username || 'Trader');
      if (userData.banned || userData.frozen) {
        throw new Error('Trading is restricted on this account.');
      }

      const isSiteAdminRole = userData.role === 'owner' || userData.role === 'admin';
      if (!isSiteAdminRole && sig.communityId) {
        const [roomMemSnap, userMemSnap] = await Promise.all([
          tx.get(doc(db, 'communities_state', sig.communityId, 'members', user.uid)),
          tx.get(doc(db, 'users', user.uid, 'memberships', sig.communityId)),
        ]);
        const effectiveStatus = roomMemSnap.exists()
          ? String(roomMemSnap.data()?.status || '')
          : userMemSnap.exists()
            ? String(userMemSnap.data()?.status || '')
            : '';
        if (effectiveStatus !== 'approved' && effectiveStatus !== 'muted') {
          throw new Error('Join and get approved in this trading community before entering its signals.');
        }
      }

      entryPrice = Number(sig.entry);
      const requiredUnits = Number(sig.requiredUnits || 1);
      stakeUsd = Number(sig.requiredBalanceUsd || computeRequiredBalanceUsd(requiredUnits, entryPrice));

      const tradeBal = Number(walletSnap.data().tradeProfitBalance || 0);
      if (tradeBal < stakeUsd) {
        throw new Error(
          `Insufficient Trade Account Balance. This signal requires $${stakeUsd.toFixed(2)} (${requiredUnits} × $${entryPrice}) in your Trade Account Balance. Available: $${tradeBal.toFixed(2)}.`
        );
      }

      side = sig.direction === 'sell' ? 'sell' : 'buy';
      pair = String(sig.pair || sig.coinId);
      leverage = Math.min(200, Math.max(1, Number(params.leverage || sig.leverage || 10)));
      const sizeUsd = Number((stakeUsd * leverage).toFixed(2));
      const lots = Number((requiredUnits || stakeUsd / Math.max(entryPrice, 0.0001)).toFixed(4));

      tx.update(walletRef, {
        tradeProfitBalance: Number((tradeBal - stakeUsd).toFixed(2)),
        lastOpType: 'trade_open',
        lastOpRef: posRef.id,
        updatedAt: serverTimestamp(),
      });

      tx.set(posRef, {
        uid: user.uid,
        username: actorUsername,
        coinId: sig.coinId,
        symbol: pair,
        side,
        orderType: 'market',
        status: 'open',
        sizeUsd,
        lots,
        leverage,
        marginUsed: stakeUsd,
        fee: 0,
        entryPrice,
        limitPrice: null,
        takeProfit: Number(sig.takeProfit || 0) || null,
        stopLoss: Number(sig.stopLoss || 0) || null,
        closePrice: null,
        realizedPnl: 0,
        lastSettledPnl: 0,
        signalId,
        isTrainingScenario: true,
        scenarioOutcome: sig.scenarioOutcome === 'loss' ? 'loss' : 'profit',
        scenarioPct: Number(sig.scenarioPct ?? 20),
        signalExpiresAtMs: expiresAtMs,
        startedAtMs,
        requiredUnits,
        openedAtMs: Date.now(),
        openedAt: serverTimestamp(),
        closedAt: null,
        updatedAt: serverTimestamp(),
      });

      tx.set(partRef, {
        uid: user.uid,
        username: actorUsername,
        signalId,
        positionId: posRef.id,
        stakeUsd,
        side,
        entryPrice,
        settled: false,
        pnl: 0,
        joinedAt: serverTimestamp(),
      });

      tx.update(signalRef, {
        participantsCount: Number(sig.participantsCount || 0) + 1,
      });

      tx.set(doc(collection(db, 'transactions')), {
        uid: user.uid,
        username: actorUsername,
        type: 'trade_open',
        amount: stakeUsd,
        fee: 0,
        balanceType: 'profit',
        status: 'completed',
        note: `Signal ${side.toUpperCase()} ${pair} ($${stakeUsd.toFixed(2)} stake @ ${leverage}x)`,
        counterpartyUsername: '',
        createdAt: serverTimestamp(),
      });
    });

    await Promise.all([
      createNotification({
        uid: user.uid,
        title: `Joined ${pair} Signal`,
        message: `Staked $${stakeUsd.toFixed(2)} from Trade Account Balance on ${side.toUpperCase()} ${pair} at $${entryPrice}. Settles automatically at timer end.`,
        type: 'trade_open',
        link: '/positions',
      }),
      pushAdminFeed({
        category: 'trade',
        actorUid: user.uid,
        actorUsername,
        summary: `@${actorUsername} entered ${pair} signal ($${stakeUsd.toFixed(2)} stake)`,
      }),
    ]);

    return { positionId: posRef.id, entryPrice, stakeUsd };
  } catch (err) {
    throw asActionError(err);
  }
}

export async function editTpSl(params: {
  positionId: string;
  takeProfit?: number | null;
  stopLoss?: number | null;
}): Promise<void> {
  try {
    const user = requireAuthUser();
    const posId = sanitizeId(params.positionId, 'position');
    const takeProfit = params.takeProfit ? safeNum(params.takeProfit, 0.000001, 10000000, 'take profit') : null;
    const stopLoss = params.stopLoss ? safeNum(params.stopLoss, 0.000001, 10000000, 'stop loss') : null;

    const posRef = doc(db, 'positions', posId);
    const posSnap = await getDoc(posRef);
    if (!posSnap.exists() || posSnap.data().uid !== user.uid) {
      throw new Error('Position not found.');
    }
    const pos = posSnap.data();
    if (pos.status !== 'open' && pos.status !== 'pending_limit') {
      throw new Error('Only active or pending positions can be updated.');
    }
    const entry = Number(pos.entryPrice);
    if (takeProfit !== null) {
      if (pos.side === 'buy' && takeProfit <= entry) throw new Error('Take Profit must be above entry.');
      if (pos.side === 'sell' && takeProfit >= entry) throw new Error('Take Profit must be below entry.');
    }
    if (stopLoss !== null) {
      if (pos.side === 'buy' && stopLoss >= entry) throw new Error('Stop Loss must be below entry.');
      if (pos.side === 'sell' && stopLoss <= entry) throw new Error('Stop Loss must be above entry.');
    }

    await updateDoc(posRef, {
      takeProfit,
      stopLoss,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    throw asActionError(err);
  }
}

export async function closePosition(params: {
  positionId: string;
  currentPrice: number;
  partialPct?: number;
}): Promise<{ pnl?: number; cancelled?: boolean; closePrice?: number; reason?: string }> {
  try {
    const user = requireAuthUser();
    const posId = sanitizeId(params.positionId, 'position');
    const currentPrice = safeNum(params.currentPrice, 0.000001, 10000000, 'current price');
    const partialPct = params.partialPct ? safeNum(params.partialPct, 10, 100, 'partial percentage') : 100;

    const userRef = doc(db, 'users', user.uid);
    const walletRef = doc(db, 'users', user.uid, 'private', 'wallet');
    const posRef = doc(db, 'positions', posId);
    const preSnap = await getDoc(posRef);
    if (!preSnap.exists() || preSnap.data().uid !== user.uid) {
      throw new Error('Position not found.');
    }
    const preData = preSnap.data();

    if (preData.status === 'pending_limit') {
      const cancelTxRef = doc(db, 'transactions', `tc_${posId}`);
      await runTransaction(db, async (tx) => {
        const [pSnap, uSnap, wSnap, txSnap] = await Promise.all([
          tx.get(posRef),
          tx.get(userRef),
          tx.get(walletRef),
          tx.get(cancelTxRef),
        ]);
        if (!pSnap.exists() || pSnap.data().status !== 'pending_limit' || txSnap.exists()) {
          throw new Error('Order was already updated.');
        }
        const p = pSnap.data();
        const u = uSnap.data() || {};
        const refund = Number((Number(p.marginUsed) + Number(p.fee)).toFixed(2));
        const tradeBal = Number(wSnap.data()?.tradeProfitBalance || 0);
        tx.update(walletRef, {
          tradeProfitBalance: Number((tradeBal + refund).toFixed(2)),
          lastOpType: 'trade_cancel',
          lastOpRef: posId,
          updatedAt: serverTimestamp(),
        });
        tx.update(posRef, {
          status: 'closed',
          closePrice: Number(p.entryPrice),
          realizedPnl: 0,
          lastSettledPnl: 0,
          closedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        tx.set(cancelTxRef, {
          uid: user.uid,
          username: String(u.username || p.username || 'Trader'),
          type: 'trade_close',
          amount: refund,
          balanceType: 'profit',
          status: 'completed',
          note: `${String(p.symbol)} Limit order cancelled ($${refund.toFixed(2)} refunded to Trade Account Balance)`,
          counterpartyUsername: '',
          createdAt: serverTimestamp(),
        });
      });
      return { cancelled: true };
    }

    if (preData.status !== 'open') {
      throw new Error('This position is already closed.');
    }

    if (preData.isTrainingScenario && preData.signalExpiresAtMs) {
      const expiresAtMs = Number(preData.signalExpiresAtMs);
      if (Date.now() < expiresAtMs) {
        throw new Error('Timed signal trades settle automatically when the signal timer ends.');
      }
      const scenarioOutcome = preData.scenarioOutcome === 'loss' ? 'loss' : 'profit';
      const scenarioPct = Number(preData.scenarioPct ?? 20);
      const targetExit = computeScenarioTargetPrice({
        side: preData.side === 'sell' ? 'sell' : 'buy',
        entryPrice: Number(preData.entryPrice),
        leverage: Number(preData.leverage || 10),
        scenarioOutcome,
        scenarioPct,
      });
      const sigId = String(preData.signalId || '');
      const partRef = sigId ? doc(db, 'signals', sigId, 'participants', user.uid) : null;
      const tradeRef = doc(db, 'trades', `tr_${posId}`);
      const txRef = doc(db, 'transactions', `tc_${posId}`);
      let settledPnl = 0;
      let actorUsername = 'Trader';

      await runTransaction(db, async (tx) => {
        const [pSnap, uSnap, wSnap, partSnap, tradeSnap, txSnap] = await Promise.all([
          tx.get(posRef),
          tx.get(userRef),
          tx.get(walletRef),
          partRef ? tx.get(partRef) : Promise.resolve(null),
          tx.get(tradeRef),
          tx.get(txRef),
        ]);
        if (!pSnap.exists() || pSnap.data().status !== 'open' || tradeSnap.exists() || txSnap.exists()) {
          throw new Error('This position was already settled.');
        }
        const p = pSnap.data();
        const u = uSnap.data() || {};
        const w = wSnap.data() || {};
        actorUsername = String(u.username || 'Trader');
        const marginUsed = Number(p.marginUsed);
        settledPnl = computeScenarioPnl({ marginUsed, scenarioOutcome, scenarioPct });
        const isLoss = scenarioOutcome === 'loss' || settledPnl < 0;
        const lossUsd = isLoss ? Number(Math.min(marginUsed, Math.abs(settledPnl)).toFixed(2)) : 0;
        if (isLoss) {
          settledPnl = Number((-lossUsd).toFixed(2));
        }
        const returnedMargin = isLoss
          ? Number(Math.max(0, marginUsed - lossUsd).toFixed(2))
          : marginUsed;
        const payoutToProfit = isLoss
          ? returnedMargin
          : Number((marginUsed + Math.max(0, settledPnl)).toFixed(2));
        const fullLoss = isLoss && returnedMargin <= 0;

        tx.update(walletRef, {
          mainBalance: Number(Math.max(0, Number(w.mainBalance || 0)).toFixed(2)),
          tradeProfitBalance: Number(Math.max(0, Number(w.tradeProfitBalance || 0) + payoutToProfit).toFixed(2)),
          lastOpType: 'trade_close',
          lastOpRef: posId,
          updatedAt: serverTimestamp(),
        });
        const prevStats = (u.stats || {}) as Record<string, number>;
        tx.update(userRef, {
          stats: {
            totalTrades: Number(prevStats.totalTrades || 0) + 1,
            winningTrades: Number(prevStats.winningTrades || 0) + (settledPnl > 0 ? 1 : 0),
            totalProfit: Number((Number(prevStats.totalProfit || 0) + settledPnl).toFixed(2)),
            bestTrade: Math.max(Number(prevStats.bestTrade || 0), settledPnl),
          },
          updatedAt: serverTimestamp(),
        });
        tx.update(posRef, {
          status: fullLoss ? 'liquidated' : 'closed',
          closePrice: targetExit,
          realizedPnl: settledPnl,
          lastSettledPnl: settledPnl,
          closedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        if (partRef && partSnap && partSnap.exists() && !partSnap.data().settled) {
          tx.update(partRef, { settled: true, pnl: settledPnl });
        }
        tx.set(tradeRef, {
          uid: user.uid,
          username: actorUsername,
          coinId: p.coinId,
          symbol: p.symbol,
          side: p.side,
          sizeUsd: p.sizeUsd,
          leverage: p.leverage,
          entryPrice: p.entryPrice,
          exitPrice: targetExit,
          pnl: settledPnl,
          fee: p.fee || 0,
          closeReason: 'scenario_expiry',
          signalId: sigId,
          isTrainingScenario: true,
          openedAt: p.openedAt,
          closedAt: serverTimestamp(),
        });
        tx.set(txRef, {
          uid: user.uid,
          username: actorUsername,
          type: 'trade_close',
          amount: payoutToProfit,
          balanceType: 'profit',
          status: 'completed',
          note: isLoss
            ? `${String(p.symbol)} Signal settled (-$${lossUsd.toFixed(2)} loss · $${payoutToProfit.toFixed(2)} moved to Trade Profit Balance)`
            : `${String(p.symbol)} Signal settled ($${marginUsed.toFixed(2)} stake + $${settledPnl.toFixed(2)} profit = +$${payoutToProfit.toFixed(2)} to Trade Profit Balance)`,
          counterpartyUsername: '',
          createdAt: serverTimestamp(),
        });
      });

      await closeSignalDocIfExpired(sigId);
      return { pnl: settledPnl, closePrice: targetExit, reason: 'scenario_expiry' };
    }

    const candles = await fetchBinanceCandlesSince(
      String(preData.coinId),
      Number(preData.openedAtMs || Date.now() - 3600000)
    );
    const trigger = evaluateCandlesForTrigger({
      side: String(preData.side),
      entryPrice: Number(preData.entryPrice),
      sizeUsd: Number(preData.sizeUsd),
      marginUsed: Number(preData.marginUsed),
      takeProfit: preData.takeProfit ? Number(preData.takeProfit) : null,
      stopLoss: preData.stopLoss ? Number(preData.stopLoss) : null,
      candles,
      fallbackPrice: currentPrice,
    });

    const isFullClose = partialPct >= 99.9 || trigger.reason !== 'manual';
    const fraction = isFullClose ? 1 : partialPct / 100;
    const partialNonce = isFullClose ? '' : `_${Date.now()}_${Math.floor(Math.random() * 10000)}`;
    const tradeRef = doc(db, 'trades', `tr_${posId}${partialNonce}`);
    const txRef = doc(db, 'transactions', `tc_${posId}${partialNonce}`);
    const sigId = String(preData.signalId || '');
    const partRef = isFullClose && sigId ? doc(db, 'signals', sigId, 'participants', user.uid) : null;

    let settledPnl = 0;
    let actorUsername = 'Trader';

    await runTransaction(db, async (tx) => {
      const [pSnap, uSnap, wSnap, tradeSnap, txSnap, partSnap] = await Promise.all([
        tx.get(posRef),
        tx.get(userRef),
        tx.get(walletRef),
        tx.get(tradeRef),
        tx.get(txRef),
        partRef ? tx.get(partRef) : Promise.resolve(null),
      ]);
      if (!pSnap.exists() || pSnap.data().status !== 'open' || tradeSnap.exists() || txSnap.exists()) {
        throw new Error('This position was already settled.');
      }
      const p = pSnap.data();
      const u = uSnap.data() || {};
      const w = wSnap.data() || {};
      actorUsername = String(u.username || 'Trader');

      const fullSizeUsd = Number(p.sizeUsd);
      const fullMargin = Number(p.marginUsed);
      const closedSizeUsd = Number((fullSizeUsd * fraction).toFixed(2));
      const closedMargin = Number((fullMargin * fraction).toFixed(2));

      let rawPnl = computePnl(String(p.side), Number(p.entryPrice), trigger.closePrice, closedSizeUsd);
      if (trigger.reason === 'liquidation' || rawPnl < -closedMargin) {
        rawPnl = -closedMargin;
      }
      settledPnl = Number(rawPnl.toFixed(2));

      const mainBal = Number(w.mainBalance || 0);
      const profitBal = Number(w.tradeProfitBalance || 0);
      const payoutToProfit =
        trigger.reason === 'liquidation'
          ? 0
          : Number(Math.max(0, closedMargin + settledPnl).toFixed(2));

      tx.update(walletRef, {
        mainBalance: Number(Math.max(0, mainBal).toFixed(2)),
        tradeProfitBalance: Number(Math.max(0, profitBal + payoutToProfit).toFixed(2)),
        lastOpType: 'trade_close',
        lastOpRef: posId,
        updatedAt: serverTimestamp(),
      });

      const prevStats = (u.stats || {}) as Record<string, number>;
      tx.update(userRef, {
        stats: {
          totalTrades: Number(prevStats.totalTrades || 0) + 1,
          winningTrades: Number(prevStats.winningTrades || 0) + (settledPnl > 0 ? 1 : 0),
          totalProfit: Number((Number(prevStats.totalProfit || 0) + settledPnl).toFixed(2)),
          bestTrade: Math.max(Number(prevStats.bestTrade || 0), settledPnl),
        },
        updatedAt: serverTimestamp(),
      });

      if (isFullClose) {
        tx.update(posRef, {
          status: trigger.reason === 'liquidation' ? 'liquidated' : 'closed',
          closePrice: trigger.closePrice,
          realizedPnl: settledPnl,
          lastSettledPnl: settledPnl,
          closedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        if (partRef && partSnap && partSnap.exists() && !partSnap.data().settled) {
          tx.update(partRef, { settled: true, pnl: settledPnl });
        }
      } else {
        tx.update(posRef, {
          sizeUsd: Number((fullSizeUsd - closedSizeUsd).toFixed(2)),
          marginUsed: Number((fullMargin - closedMargin).toFixed(2)),
          lots: Number((Number(p.lots) * (1 - fraction)).toFixed(4)),
          lastSettledPnl: settledPnl,
          updatedAt: serverTimestamp(),
        });
      }

      tx.set(tradeRef, {
        uid: user.uid,
        username: actorUsername,
        coinId: p.coinId,
        symbol: p.symbol,
        side: p.side,
        sizeUsd: closedSizeUsd,
        leverage: p.leverage,
        entryPrice: p.entryPrice,
        exitPrice: trigger.closePrice,
        pnl: settledPnl,
        fee: p.fee,
        closeReason: isFullClose ? trigger.reason : 'partial',
        signalId: p.signalId || '',
        openedAt: p.openedAt,
        closedAt: serverTimestamp(),
      });

      tx.set(txRef, {
        uid: user.uid,
        username: actorUsername,
        type: 'trade_close',
        amount: payoutToProfit,
        balanceType: 'profit',
        status: 'completed',
        note: `${String(p.symbol)} ${isFullClose ? trigger.reason.toUpperCase() : 'PARTIAL'} P&L: ${settledPnl >= 0 ? '+' : ''}$${settledPnl.toFixed(2)} ($${payoutToProfit.toFixed(2)} to Trade Profit Balance)`,
        counterpartyUsername: '',
        createdAt: serverTimestamp(),
      });
    });

    const pnlLabel = `${settledPnl >= 0 ? '+' : '-'}$${Math.abs(settledPnl).toFixed(2)}`;
    const notifTitle =
      trigger.reason === 'tp'
        ? 'Take Profit Hit'
        : trigger.reason === 'sl'
          ? 'Stop Loss Hit'
          : trigger.reason === 'liquidation'
            ? 'Position Liquidated'
            : 'Position Closed';

    await Promise.all([
      createNotification({
        uid: user.uid,
        title: notifTitle,
        message: `${preData.symbol} settled at $${trigger.closePrice} (${pnlLabel}; payout moved to Trade Profit Balance).`,
        type: trigger.reason === 'liquidation' ? 'liquidation' : 'trade_close',
        link: '/positions',
      }),
      pushAdminFeed({
        category: 'trade',
        actorUid: user.uid,
        actorUsername,
        summary: `@${actorUsername} closed ${preData.symbol} (${pnlLabel}) via ${trigger.reason}`,
      }),
    ]);

    return { pnl: settledPnl, closePrice: trigger.closePrice, reason: trigger.reason };
  } catch (err) {
    throw asActionError(err);
  }
}

export async function syncPositions(pricesMap: Record<string, number>): Promise<{ settledIds: string[] }> {
  try {
    const user = requireAuthUser();
    const userRef = doc(db, 'users', user.uid);
    const walletRef = doc(db, 'users', user.uid, 'private', 'wallet');

    const openSnap = await getDocs(
      query(
        collection(db, 'positions'),
        where('uid', '==', user.uid),
        where('status', 'in', ['open', 'pending_limit']),
        limit(30)
      )
    );

    const settledIds: string[] = [];

    for (const docSnap of openSnap.docs) {
      const p = docSnap.data();
      const coinId = String(p.coinId);
      const livePrice = Number(pricesMap[coinId] || p.entryPrice);
      const candles = await fetchBinanceCandlesSince(coinId, Number(p.openedAtMs || Date.now() - 3600000));

      if (p.status === 'pending_limit' && p.limitPrice) {
        const limitPrice = Number(p.limitPrice);
        const triggered =
          p.side === 'buy'
            ? candles.some((c) => c.low <= limitPrice) || livePrice <= limitPrice
            : candles.some((c) => c.high >= limitPrice) || livePrice >= limitPrice;
        if (triggered) {
          await updateDoc(docSnap.ref, {
            status: 'open',
            entryPrice: limitPrice,
            openedAtMs: Date.now(),
            updatedAt: serverTimestamp(),
          });
        }
        continue;
      }

      if (p.status === 'open' && p.isTrainingScenario && p.signalExpiresAtMs) {
        const expiresAtMs = Number(p.signalExpiresAtMs);
        if (Date.now() < expiresAtMs) {
          continue;
        }
        const scenarioOutcome = p.scenarioOutcome === 'loss' ? 'loss' : 'profit';
        const scenarioPct = Number(p.scenarioPct ?? 20);
        const targetExit = computeScenarioTargetPrice({
          side: p.side === 'sell' ? 'sell' : 'buy',
          entryPrice: Number(p.entryPrice),
          leverage: Number(p.leverage || 10),
          scenarioOutcome,
          scenarioPct,
        });
        const sigId = String(p.signalId || '');
        const partRef = sigId ? doc(db, 'signals', sigId, 'participants', user.uid) : null;
        const tradeRef = doc(db, 'trades', `tr_${docSnap.id}`);
        const txRef = doc(db, 'transactions', `tc_${docSnap.id}`);
        let didSettle = false;

        await runTransaction(db, async (tx) => {
          didSettle = false;
          const [freshPos, freshUser, freshWallet, partSnap, tradeSnap, txSnap] = await Promise.all([
            tx.get(docSnap.ref),
            tx.get(userRef),
            tx.get(walletRef),
            partRef ? tx.get(partRef) : Promise.resolve(null),
            tx.get(tradeRef),
            tx.get(txRef),
          ]);
          if (
            !freshPos.exists() ||
            freshPos.data().status !== 'open' ||
            tradeSnap.exists() ||
            txSnap.exists()
          ) {
            return;
          }
          const fp = freshPos.data();
          const fu = freshUser.data() || {};
          const fw = freshWallet.data() || {};
          const marginUsed = Number(fp.marginUsed);
          let pnl = computeScenarioPnl({ marginUsed, scenarioOutcome, scenarioPct });
          const isLoss = scenarioOutcome === 'loss' || pnl < 0;
          const lossUsd = isLoss ? Number(Math.min(marginUsed, Math.abs(pnl)).toFixed(2)) : 0;
          if (isLoss) {
            pnl = Number((-lossUsd).toFixed(2));
          }
          const returnedMargin = isLoss
            ? Number(Math.max(0, marginUsed - lossUsd).toFixed(2))
            : marginUsed;
          const payoutToProfit = isLoss
            ? returnedMargin
            : Number((marginUsed + Math.max(0, pnl)).toFixed(2));
          const fullLoss = isLoss && returnedMargin <= 0;

          tx.update(walletRef, {
            mainBalance: Number(Math.max(0, Number(fw.mainBalance || 0)).toFixed(2)),
            tradeProfitBalance: Number(Math.max(0, Number(fw.tradeProfitBalance || 0) + payoutToProfit).toFixed(2)),
            lastOpType: 'trade_close',
            lastOpRef: docSnap.id,
            updatedAt: serverTimestamp(),
          });
          const prevStats = (fu.stats || {}) as Record<string, number>;
          tx.update(userRef, {
            stats: {
              totalTrades: Number(prevStats.totalTrades || 0) + 1,
              winningTrades: Number(prevStats.winningTrades || 0) + (pnl > 0 ? 1 : 0),
              totalProfit: Number((Number(prevStats.totalProfit || 0) + pnl).toFixed(2)),
              bestTrade: Math.max(Number(prevStats.bestTrade || 0), pnl),
            },
            updatedAt: serverTimestamp(),
          });
          tx.update(docSnap.ref, {
            status: fullLoss ? 'liquidated' : 'closed',
            closePrice: targetExit,
            realizedPnl: pnl,
            lastSettledPnl: pnl,
            closedAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          if (partRef && partSnap && partSnap.exists() && !partSnap.data().settled) {
            tx.update(partRef, { settled: true, pnl });
          }
          tx.set(tradeRef, {
            uid: user.uid,
            username: fu.username || 'Trader',
            coinId: fp.coinId,
            symbol: fp.symbol,
            side: fp.side,
            sizeUsd: fp.sizeUsd,
            leverage: fp.leverage,
            entryPrice: fp.entryPrice,
            exitPrice: targetExit,
            pnl,
            fee: fp.fee || 0,
            closeReason: 'scenario_expiry',
            signalId: sigId,
            isTrainingScenario: true,
            openedAt: fp.openedAt,
            closedAt: serverTimestamp(),
          });
          tx.set(txRef, {
            uid: user.uid,
            username: fu.username || 'Trader',
            type: 'trade_close',
            amount: payoutToProfit,
            balanceType: 'profit',
            status: 'completed',
            note: isLoss
              ? `${String(fp.symbol)} Signal settled (-$${lossUsd.toFixed(2)} loss · $${payoutToProfit.toFixed(2)} moved to Trade Profit Balance)`
              : `${String(fp.symbol)} Signal settled ($${marginUsed.toFixed(2)} stake + $${pnl.toFixed(2)} profit = +$${payoutToProfit.toFixed(2)} to Trade Profit Balance)`,
            counterpartyUsername: '',
            createdAt: serverTimestamp(),
          });
          tx.set(doc(collection(db, 'notifications')), {
            uid: user.uid,
            title: 'Signal Settled',
            message: isLoss
              ? `${fp.symbol} signal ended at $${targetExit} (-$${lossUsd.toFixed(2)} loss; $${payoutToProfit.toFixed(2)} moved to Trade Profit Balance).`
              : `${fp.symbol} signal ended at $${targetExit} ($${marginUsed.toFixed(2)} stake + $${pnl.toFixed(2)} profit = +$${payoutToProfit.toFixed(2)} moved to Trade Profit Balance).`,
            type: 'trade_close',
            read: false,
            link: '/positions',
            createdAt: serverTimestamp(),
          });
          didSettle = true;
        });

        await closeSignalDocIfExpired(sigId);
        if (didSettle) {
          settledIds.push(docSnap.id);
        }
        continue;
      }

      if (p.status === 'open') {
        const trigger = evaluateCandlesForTrigger({
          side: String(p.side),
          entryPrice: Number(p.entryPrice),
          sizeUsd: Number(p.sizeUsd),
          marginUsed: Number(p.marginUsed),
          takeProfit: p.takeProfit ? Number(p.takeProfit) : null,
          stopLoss: p.stopLoss ? Number(p.stopLoss) : null,
          candles,
          fallbackPrice: livePrice,
        });

        if (trigger.reason !== 'manual') {
          const sigId = String(p.signalId || '');
          const partRef = sigId ? doc(db, 'signals', sigId, 'participants', user.uid) : null;
          const tradeRef = doc(db, 'trades', `tr_${docSnap.id}`);
          const txRef = doc(db, 'transactions', `tc_${docSnap.id}`);
          let didSettle = false;

          await runTransaction(db, async (tx) => {
            didSettle = false;
            const [freshPos, freshUser, freshWallet, partSnap, tradeSnap, txSnap] = await Promise.all([
              tx.get(docSnap.ref),
              tx.get(userRef),
              tx.get(walletRef),
              partRef ? tx.get(partRef) : Promise.resolve(null),
              tx.get(tradeRef),
              tx.get(txRef),
            ]);
            if (
              !freshPos.exists() ||
              freshPos.data().status !== 'open' ||
              tradeSnap.exists() ||
              txSnap.exists()
            ) {
              return;
            }
            const fp = freshPos.data();
            const fu = freshUser.data() || {};
            const fw = freshWallet.data() || {};
            const marginUsed = Number(fp.marginUsed);
            let pnl = computePnl(String(fp.side), Number(fp.entryPrice), trigger.closePrice, Number(fp.sizeUsd));
            if (trigger.reason === 'liquidation' || pnl < -marginUsed) pnl = -marginUsed;
            pnl = Number(pnl.toFixed(2));
            const payoutToProfit =
              trigger.reason === 'liquidation' ? 0 : Number(Math.max(0, marginUsed + pnl).toFixed(2));

            tx.update(walletRef, {
              mainBalance: Number(Math.max(0, Number(fw.mainBalance || 0)).toFixed(2)),
              tradeProfitBalance: Number(Math.max(0, Number(fw.tradeProfitBalance || 0) + payoutToProfit).toFixed(2)),
              lastOpType: 'trade_close',
              lastOpRef: docSnap.id,
              updatedAt: serverTimestamp(),
            });
            const prevStats = (fu.stats || {}) as Record<string, number>;
            tx.update(userRef, {
              stats: {
                totalTrades: Number(prevStats.totalTrades || 0) + 1,
                winningTrades: Number(prevStats.winningTrades || 0) + (pnl > 0 ? 1 : 0),
                totalProfit: Number((Number(prevStats.totalProfit || 0) + pnl).toFixed(2)),
                bestTrade: Math.max(Number(prevStats.bestTrade || 0), pnl),
              },
              updatedAt: serverTimestamp(),
            });
            tx.update(docSnap.ref, {
              status: trigger.reason === 'liquidation' ? 'liquidated' : 'closed',
              closePrice: trigger.closePrice,
              realizedPnl: pnl,
              lastSettledPnl: pnl,
              closedAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
            if (partRef && partSnap && partSnap.exists() && !partSnap.data().settled) {
              tx.update(partRef, { settled: true, pnl });
            }
            tx.set(tradeRef, {
              uid: user.uid,
              username: fu.username || 'Trader',
              coinId: fp.coinId,
              symbol: fp.symbol,
              side: fp.side,
              sizeUsd: fp.sizeUsd,
              leverage: fp.leverage,
              entryPrice: fp.entryPrice,
              exitPrice: trigger.closePrice,
              pnl,
              fee: fp.fee,
              closeReason: trigger.reason,
              signalId: sigId,
              openedAt: fp.openedAt,
              closedAt: serverTimestamp(),
            });
            tx.set(txRef, {
              uid: user.uid,
              username: fu.username || 'Trader',
              type: 'trade_close',
              amount: payoutToProfit,
              balanceType: 'profit',
              status: 'completed',
              note: `${String(fp.symbol)} ${trigger.reason.toUpperCase()} P&L: ${pnl >= 0 ? '+' : ''}$${pnl.toFixed(2)} ($${payoutToProfit.toFixed(2)} to Trade Profit Balance)`,
              counterpartyUsername: '',
              createdAt: serverTimestamp(),
            });
            tx.set(doc(collection(db, 'notifications')), {
              uid: user.uid,
              title:
                trigger.reason === 'tp'
                  ? 'Take Profit Hit'
                  : trigger.reason === 'sl'
                    ? 'Stop Loss Hit'
                    : 'Position Liquidated',
              message: `${fp.symbol} auto-settled at $${trigger.closePrice} (${pnl >= 0 ? '+' : ''}$${pnl.toFixed(2)}).`,
              type: trigger.reason === 'liquidation' ? 'liquidation' : 'trade_close',
              read: false,
              link: '/positions',
              createdAt: serverTimestamp(),
            });
            didSettle = true;
          });
          if (didSettle) {
            settledIds.push(docSnap.id);
          }
        }
      }
    }

    return { settledIds };
  } catch (err) {
    throw asActionError(err);
  }
}
