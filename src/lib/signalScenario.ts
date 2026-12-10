import { toMillis } from './format';
import type { PositionRecord, SignalData } from '../types';

export interface ActiveScenarioConfig {
  signalId: string;
  coinId: string;
  side: 'buy' | 'sell';
  entryPrice: number;
  leverage: number;
  scenarioOutcome: 'profit' | 'loss';
  scenarioPct: number;
  startedAtMs: number;
  expiresAtMs: number;
}

export function getSignalExpiresAtMs(sig: Pick<SignalData, 'expiresAt' | 'expiresAtMs' | 'createdAt' | 'createdAtMs' | 'durationMinutes'>): number {
  if (sig.expiresAt) {
    const ms = toMillis(sig.expiresAt);
    if (ms > 0) return ms;
  }
  if (typeof sig.expiresAtMs === 'number' && sig.expiresAtMs > 0) {
    return sig.expiresAtMs;
  }
  const baseCreated = sig.createdAt ? toMillis(sig.createdAt) : (sig.createdAtMs || Date.now());
  const mins = Number(sig.durationMinutes || 15);
  return baseCreated + mins * 60_000;
}

export function getSignalCreatedAtMs(sig: Pick<SignalData, 'createdAt' | 'createdAtMs'>): number {
  if (sig.createdAt) {
    const ms = toMillis(sig.createdAt);
    if (ms > 0) return ms;
  }
  return sig.createdAtMs || Date.now();
}

export function isSignalExpired(sig: Pick<SignalData, 'status' | 'expiresAt' | 'expiresAtMs' | 'createdAt' | 'createdAtMs' | 'durationMinutes'>, nowMs = Date.now()): boolean {
  if (sig.status === 'closed') return true;
  return nowMs >= getSignalExpiresAtMs(sig);
}

export function formatCountdown(remainingMs: number): string {
  const clamped = Math.max(0, Math.floor(remainingMs / 1000));
  const hrs = Math.floor(clamped / 3600);
  const mins = Math.floor((clamped % 3600) / 60);
  const secs = clamped % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (hrs > 0) {
    return `${pad(hrs)}:${pad(mins)}:${pad(secs)}`;
  }
  return `${pad(mins)}:${pad(secs)}`;
}

export function computeRequiredBalanceUsd(requiredUnits: number, entryPrice: number): number {
  const raw = Math.max(0, Number(requiredUnits || 0)) * Math.max(0, Number(entryPrice || 0));
  return Number(raw.toFixed(2));
}

/**
 * Computes the scripted target exit price so a position with given entry, side,
 * leverage, and stake settles at the exact scenario percentage (`+scenarioPct%` or `-scenarioPct%`).
 * Note: Margin = stakeUsd, Notional = stakeUsd * leverage.
 * PnL = Notional * priceMovePct = Margin * leverage * priceMovePct.
 * Therefore, for PnL / Margin = targetRoePct / 100, priceMovePct = targetRoePct / (100 * leverage).
 */
export function computeScenarioTargetPrice(params: {
  side: 'buy' | 'sell';
  entryPrice: number;
  leverage: number;
  scenarioOutcome: 'profit' | 'loss';
  scenarioPct: number;
}): number {
  const { side, entryPrice, leverage, scenarioOutcome, scenarioPct } = params;
  const lev = Math.max(1, Number(leverage || 1));
  const rawPct = Math.max(0, Number(scenarioPct || 0));
  const safePct = scenarioOutcome === 'loss' ? Math.min(99.9, rawPct) : rawPct;
  const signedRoe = scenarioOutcome === 'profit' ? safePct / 100 : -safePct / 100;
  const priceDeltaRatio = signedRoe / lev;
  const target = side === 'buy'
    ? entryPrice * (1 + priceDeltaRatio)
    : entryPrice * (1 - priceDeltaRatio);
  return Math.max(entryPrice * 0.001, Number(target.toFixed(6)));
}

export function computeScenarioPnl(params: {
  marginUsed: number;
  scenarioOutcome: 'profit' | 'loss';
  scenarioPct: number;
}): number {
  const { marginUsed, scenarioOutcome, scenarioPct } = params;
  const pct = Math.max(0, Number(scenarioPct || 0));
  if (scenarioOutcome === 'profit') {
    return Number(((marginUsed * pct) / 100).toFixed(2));
  }
  const lossPct = Math.min(100, pct);
  return Number((-(marginUsed * lossPct) / 100).toFixed(2));
}

/**
 * Generates a realistic live price along a training scenario curve:
 * - Phase 1 (0% to 68% of duration): organic two-way oscillation around entry (up and down)
 * - Phase 2 (68% to 100% of duration): smooth trend toward the scripted target exit price
 * so participants watch unrealized profit/loss move realistically before final settlement.
 */
export function computeScenarioDisplayPrice(
  scenario: ActiveScenarioConfig,
  nowMs = Date.now(),
  decimals = 4
): number {
  const { entryPrice, side, leverage, scenarioOutcome, scenarioPct, startedAtMs, expiresAtMs, signalId } = scenario;
  const targetPrice = computeScenarioTargetPrice({
    side,
    entryPrice,
    leverage,
    scenarioOutcome,
    scenarioPct,
  });
  const duration = Math.max(10_000, expiresAtMs - startedAtMs);
  const elapsed = Math.max(0, nowMs - startedAtMs);
  const t = Math.min(1, elapsed / duration);

  // Deterministic seed hash from signalId so every client sees the exact same wave
  let seed = 0;
  for (let i = 0; i < signalId.length; i++) {
    seed = (seed * 31 + signalId.charCodeAt(i)) >>> 0;
  }
  const phaseA = (seed % 100) / 15;
  const phaseB = ((seed >> 4) % 100) / 19;

  // Amplitude of oscillation shrinks as t approaches 1.0 so final price lands right on targetPrice
  const moveSpan = Math.abs(targetPrice - entryPrice);
  const oscScale = Math.max(entryPrice * 0.0025, moveSpan * 0.28);
  const wave =
    (Math.sin(t * 19 + phaseA) * 0.55 + Math.cos(t * 37 + phaseB) * 0.3 + Math.sin(t * 61) * 0.15) *
    oscScale *
    (1 - Math.pow(t, 3));

  // Progress curve: lingers near entry with slight realistic push/pull until t=0.68, then accelerates smoothly to target
  let trendProgress = 0;
  if (t < 0.68) {
    trendProgress = (t / 0.68) * 0.18 + Math.sin(t * 8 + phaseA) * 0.08;
  } else {
    const k = (t - 0.68) / 0.32;
    const eased = 1 - Math.pow(1 - k, 2.2);
    trendProgress = 0.18 + eased * 0.82;
  }

  const rawPrice = entryPrice + (targetPrice - entryPrice) * trendProgress + wave;
  const finalPrice = t >= 0.995 ? targetPrice : Math.max(entryPrice * 0.01, rawPrice);
  return Number(finalPrice.toFixed(decimals));
}

export function scenarioFromSignal(sig: SignalData): ActiveScenarioConfig {
  const startedAtMs = getSignalCreatedAtMs(sig);
  const expiresAtMs = getSignalExpiresAtMs(sig);
  return {
    signalId: sig.id,
    coinId: sig.coinId,
    side: sig.direction,
    entryPrice: sig.entry,
    leverage: sig.leverage || 10,
    scenarioOutcome: sig.scenarioOutcome || 'profit',
    scenarioPct: Number(sig.scenarioPct ?? 20),
    startedAtMs,
    expiresAtMs,
  };
}

export function scenarioFromPosition(pos: PositionRecord): ActiveScenarioConfig | null {
  if (!pos.isTrainingScenario || !pos.signalId || !pos.signalExpiresAtMs) return null;
  return {
    signalId: pos.signalId,
    coinId: pos.coinId,
    side: pos.side,
    entryPrice: pos.entryPrice,
    leverage: pos.leverage || 10,
    scenarioOutcome: pos.scenarioOutcome || 'profit',
    scenarioPct: Number(pos.scenarioPct ?? 20),
    startedAtMs: pos.startedAtMs || pos.openedAtMs || Date.now() - 60_000,
    expiresAtMs: pos.signalExpiresAtMs,
  };
}
