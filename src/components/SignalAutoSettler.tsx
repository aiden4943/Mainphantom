import React, { useEffect, useRef } from 'react';
import { collection, limit, onSnapshot, query, where } from 'firebase/firestore';
import { useAuth } from '../hooks/useAuth';
import { useMarketPrices } from '../hooks/useMarketPrices';
import { syncPositions } from '../lib/actions/tradeActions';
import { db } from '../lib/firebase';
import { useToast } from './Toast';

/**
 * Watches the authenticated user's open training-scenario positions and settles them
 * automatically when their `signalExpiresAtMs` timer expires (both live and on load if offline).
 */
export const SignalAutoSettler: React.FC = () => {
  const { authReady, user } = useAuth();
  const { tickers } = useMarketPrices();
  const { showToast } = useToast();

  const tickersRef = useRef(tickers);
  tickersRef.current = tickers;
  const syncingRef = useRef(false);

  useEffect(() => {
    if (!authReady || !user) return;

    let timerId: number | null = null;
    let disposed = false;
    let hasOpenExpiredRef = false;

    const triggerSync = async () => {
      if (syncingRef.current || disposed) return;
      syncingRef.current = true;
      try {
        const pricesMap: Record<string, number> = {};
        for (const [k, v] of Object.entries(tickersRef.current)) {
          pricesMap[k] = v.price;
        }
        const res = await syncPositions(pricesMap);
        if (res.settledIds.length > 0) {
          showToast(
            `${res.settledIds.length} timed signal position${
              res.settledIds.length > 1 ? 's' : ''
            } settled automatically.`,
            'info'
          );
        }
      } catch {
        // Retry if any expired position still remains open
      } finally {
        syncingRef.current = false;
        if (!disposed && hasOpenExpiredRef && timerId === null) {
          timerId = window.setTimeout(() => {
            timerId = null;
            void triggerSync();
          }, 4000);
        }
      }
    };

    const q = query(
      collection(db, 'positions'),
      where('uid', '==', user.uid),
      where('status', '==', 'open'),
      limit(30)
    );

    const unsub = onSnapshot(q, (snap) => {
      if (timerId !== null) {
        window.clearTimeout(timerId);
        timerId = null;
      }

      const now = Date.now();
      let earliestUpcomingMs = Infinity;
      let hasExpired = false;

      for (const d of snap.docs) {
        const p = d.data();
        if (!p.isTrainingScenario || !p.signalExpiresAtMs) continue;
        const exp = Number(p.signalExpiresAtMs);
        if (exp <= now) {
          hasExpired = true;
        } else if (exp < earliestUpcomingMs) {
          earliestUpcomingMs = exp;
        }
      }

      hasOpenExpiredRef = hasExpired;
      if (hasExpired) {
        void triggerSync();
      } else if (Number.isFinite(earliestUpcomingMs)) {
        const waitMs = Math.max(400, earliestUpcomingMs - now + 350);
        timerId = window.setTimeout(() => {
          timerId = null;
          void triggerSync();
        }, Math.min(waitMs, 2_147_000_000));
      }
    });

    return () => {
      disposed = true;
      if (timerId !== null) window.clearTimeout(timerId);
      unsub();
    };
  }, [authReady, user, showToast]);

  return null;
};
