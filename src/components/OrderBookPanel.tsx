import React, { useMemo } from 'react';
import { formatPrice } from '../lib/format';
import type { CoinConfig } from '../types';

interface OrderBookPanelProps {
  coin: CoinConfig;
  livePrice: number;
  onSelectPrice?: (price: number) => void;
}

interface BookLevel {
  price: number;
  size: number;
  total: number;
  depthPct: number;
}

export const OrderBookPanel: React.FC<OrderBookPanelProps> = ({
  coin,
  livePrice,
  onSelectPrice,
}) => {
  const { asks, bids, spreadValue, spreadPct, recentTrades } = useMemo(() => {
    const decimals = coin.decimals ?? 2;
    const base = livePrice > 0 ? livePrice : coin.basePrice;
    const spreadBps = Math.max(2, coin.spreadBps || 4);
    const halfSpread = base * (spreadBps / 20000);
    const tick = Math.max(base * 0.00035, Math.pow(10, -decimals));

    // Deterministic, price-reactive ladder so depth breathes organically on ticks without layout jump
    const seedInt = Math.floor((base * 100) % 997);
    const rawAsks: Omit<BookLevel, 'depthPct'>[] = [];
    const rawBids: Omit<BookLevel, 'depthPct'>[] = [];

    let askCum = 0;
    let bidCum = 0;

    for (let i = 0; i < 8; i++) {
      const askPrice = Number((base + halfSpread + tick * (i + 1)).toFixed(decimals));
      const askNoise = ((seedInt + i * 37) % 85) / 100 + 0.25;
      const askSize = Number(((1800 / Math.max(base, 0.1)) * askNoise * (1 + i * 0.18)).toFixed(base > 1000 ? 3 : 2));
      askCum += askSize;
      rawAsks.push({ price: askPrice, size: askSize, total: Number(askCum.toFixed(base > 1000 ? 3 : 2)) });

      const bidPrice = Number(Math.max(0.00001, base - halfSpread - tick * (i + 1)).toFixed(decimals));
      const bidNoise = ((seedInt + i * 53) % 85) / 100 + 0.25;
      const bidSize = Number(((1800 / Math.max(base, 0.1)) * bidNoise * (1 + i * 0.18)).toFixed(base > 1000 ? 3 : 2));
      bidCum += bidSize;
      rawBids.push({ price: bidPrice, size: bidSize, total: Number(bidCum.toFixed(base > 1000 ? 3 : 2)) });
    }

    const maxTotal = Math.max(askCum, bidCum, 1);
    const formattedAsks: BookLevel[] = rawAsks
      .map((a) => ({ ...a, depthPct: Math.min(100, Math.round((a.total / maxTotal) * 100)) }))
      .reverse();
    const formattedBids: BookLevel[] = rawBids.map((b) => ({
      ...b,
      depthPct: Math.min(100, Math.round((b.total / maxTotal) * 100)),
    }));

    const bestAsk = rawAsks[0]?.price ?? base;
    const bestBid = rawBids[0]?.price ?? base;
    const spreadVal = Math.max(0, bestAsk - bestBid);
    const spreadRatio = base > 0 ? (spreadVal / base) * 100 : 0;

    const trades = Array.from({ length: 6 }).map((_, idx) => {
      const isBuy = (seedInt + idx * 13) % 2 === 0;
      const delta = tick * ((idx % 3) + 0.4) * (isBuy ? 1 : -1);
      const p = Number(Math.max(0.00001, base + delta).toFixed(decimals));
      const q = Number(((950 / Math.max(base, 0.1)) * (((seedInt + idx * 19) % 70) / 100 + 0.2)).toFixed(base > 1000 ? 3 : 2));
      const secOffset = idx * 4;
      const d = new Date(Date.now() - secOffset * 1000);
      const timeStr = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
      return { id: idx, price: p, size: q, side: isBuy ? 'buy' : 'sell', time: timeStr };
    });

    return {
      asks: formattedAsks,
      bids: formattedBids,
      spreadValue: spreadVal,
      spreadPct: spreadRatio,
      recentTrades: trades,
    };
  }, [coin.basePrice, coin.decimals, coin.spreadBps, livePrice]);

  const baseTicker = coin.symbol.split('/')[0] || coin.id;

  return (
    <div className="rounded-3xl bg-[#14141B] border border-[#23232F] p-4 space-y-3 h-full flex flex-col justify-between">
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-bold text-white uppercase tracking-wider">Order Book</h3>
          <span className="text-[11px] font-mono-tabular text-zinc-400">
            Tap price for limit
          </span>
        </div>

        <div className="grid grid-cols-3 text-[11px] text-zinc-500 font-medium px-1.5">
          <span>Price (USD)</span>
          <span className="text-right">Size ({baseTicker})</span>
          <span className="text-right">Sum</span>
        </div>

        {/* Asks (Sells) */}
        <div className="space-y-0.5">
          {asks.map((lvl, idx) => (
            <button
              key={`ask-${idx}`}
              type="button"
              onClick={() => onSelectPrice?.(lvl.price)}
              className="relative w-full grid grid-cols-3 items-center px-1.5 py-1 rounded-md text-xs font-mono-tabular hover:bg-[#1C1C26] transition-colors overflow-hidden text-left"
            >
              <span
                className="absolute right-0 top-0 bottom-0 bg-[#EF4444]/12 pointer-events-none"
                style={{ width: `${lvl.depthPct}%` }}
              />
              <span className="relative text-[#EF4444] font-medium">
                {formatPrice(lvl.price, coin.decimals)}
              </span>
              <span className="relative text-right text-zinc-300">{lvl.size}</span>
              <span className="relative text-right text-zinc-400">{lvl.total}</span>
            </button>
          ))}
        </div>

        {/* Spread Mid Price Line */}
        <div className="rounded-xl bg-[#0E0E14] border border-[#23232F] px-2.5 py-2 flex items-center justify-between gap-2">
          <span className="text-sm font-bold font-mono-tabular text-white">
            ${formatPrice(livePrice, coin.decimals)}
          </span>
          <span className="text-[11px] font-mono-tabular text-zinc-400">
            Spread ${formatPrice(spreadValue, coin.decimals)} ({spreadPct.toFixed(3)}%)
          </span>
        </div>

        {/* Bids (Buys) */}
        <div className="space-y-0.5">
          {bids.map((lvl, idx) => (
            <button
              key={`bid-${idx}`}
              type="button"
              onClick={() => onSelectPrice?.(lvl.price)}
              className="relative w-full grid grid-cols-3 items-center px-1.5 py-1 rounded-md text-xs font-mono-tabular hover:bg-[#1C1C26] transition-colors overflow-hidden text-left"
            >
              <span
                className="absolute right-0 top-0 bottom-0 bg-[#22C55E]/12 pointer-events-none"
                style={{ width: `${lvl.depthPct}%` }}
              />
              <span className="relative text-[#22C55E] font-medium">
                {formatPrice(lvl.price, coin.decimals)}
              </span>
              <span className="relative text-right text-zinc-300">{lvl.size}</span>
              <span className="relative text-right text-zinc-400">{lvl.total}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Market Tape */}
      <div className="pt-2 border-t border-[#23232F] space-y-1.5">
        <div className="flex items-center justify-between text-[11px] text-zinc-500 font-medium px-1">
          <span>Recent Fills</span>
          <span>Time</span>
        </div>
        <div className="space-y-0.5">
          {recentTrades.slice(0, 4).map((t) => (
            <div
              key={t.id}
              className="grid grid-cols-3 px-1 py-0.5 text-[11px] font-mono-tabular"
            >
              <span className={t.side === 'buy' ? 'text-[#22C55E]' : 'text-[#EF4444]'}>
                {formatPrice(t.price, coin.decimals)}
              </span>
              <span className="text-right text-zinc-300">{t.size}</span>
              <span className="text-right text-zinc-500">{t.time}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
