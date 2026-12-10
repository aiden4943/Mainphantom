import React, { useMemo, useState } from 'react';
import { Flame, Search, Star, TrendingDown, TrendingUp, Volume2 } from 'lucide-react';
import { doc, serverTimestamp, updateDoc } from 'firebase/firestore';
import { useNavigate } from 'react-router-dom';
import { CoinBadge } from '../components/Avatar';
import { useToast } from '../components/Toast';
import { useAuth } from '../hooks/useAuth';
import { useMarketPrices } from '../hooks/useMarketPrices';
import { db } from '../lib/firebase';
import { formatCompactNumber, formatPrice } from '../lib/format';

const CATEGORIES = ['all', 'watchlist', 'crypto', 'forex', 'metals', 'custom'] as const;

export const MarketsPage: React.FC = () => {
  const { user, profile } = useAuth();
  const { coins, getTicker, wsConnected } = useMarketPrices();
  const { showToast } = useToast();
  const navigate = useNavigate();

  const [category, setCategory] = useState<string>('all');
  const [search, setSearch] = useState('');

  const watchlist = profile?.watchlist || [];

  const highlights = useMemo(() => {
    if (coins.length === 0) return { topGainer: null, topVolume: null };
    let topGainer = coins[0];
    let topGainerChg = getTicker(topGainer.id)?.change24h ?? topGainer.change24h;
    let topVolume = coins[0];
    let topVolVal = getTicker(topVolume.id)?.volume24h ?? topVolume.volume24h;

    for (const c of coins) {
      const chg = getTicker(c.id)?.change24h ?? c.change24h;
      const vol = getTicker(c.id)?.volume24h ?? c.volume24h;
      if (chg > topGainerChg) {
        topGainer = c;
        topGainerChg = chg;
      }
      if (vol > topVolVal) {
        topVolume = c;
        topVolVal = vol;
      }
    }
    return {
      topGainer: { coin: topGainer, change: topGainerChg, price: getTicker(topGainer.id)?.price ?? topGainer.basePrice },
      topVolume: { coin: topVolume, volume: topVolVal, price: getTicker(topVolume.id)?.price ?? topVolume.basePrice },
    };
  }, [coins, getTicker]);

  const filteredCoins = useMemo(() => {
    const q = search.trim().toLowerCase();
    return coins.filter((c) => {
      if (category === 'watchlist' && !watchlist.includes(c.id)) return false;
      if (category !== 'all' && category !== 'watchlist' && c.category !== category) return false;
      if (q && !c.symbol.toLowerCase().includes(q) && !c.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [coins, category, search, watchlist]);

  const toggleWatchlist = async (e: React.MouseEvent, coinId: string) => {
    e.stopPropagation();
    if (!user) return;
    const next = watchlist.includes(coinId)
      ? watchlist.filter((id) => id !== coinId)
      : [...watchlist, coinId].slice(0, 50);
    try {
      await updateDoc(doc(db, 'users', user.uid), {
        watchlist: next,
        updatedAt: serverTimestamp(),
      });
    } catch {
      showToast('Could not update watchlist.', 'error');
    }
  };

  return (
    <div className="max-w-7xl mx-auto p-4 lg:p-6 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Live Markets</h1>
          <p className="text-sm text-zinc-400">
            Real-time Crypto, Forex, Metals &amp; Exchange Pairs · {wsConnected ? 'Live Stream Active' : 'Syncing Feeds'}
          </p>
        </div>
      </div>

      {/* Exchange Market Highlights Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        {highlights.topGainer && (
          <button
            type="button"
            onClick={() => navigate(`/trade?coin=${highlights.topGainer!.coin.id}`)}
            className="rounded-2xl bg-[#14141B] border border-[#23232F] hover:border-[#AB9FF2]/50 p-4 text-left transition-colors"
          >
            <div className="flex items-center justify-between text-xs text-zinc-400">
              <span>Top 24h Gainer</span>
              <Flame className="w-3.5 h-3.5 text-[#22C55E]" />
            </div>
            <div className="mt-1.5 flex items-baseline justify-between gap-2">
              <span className="text-base font-bold text-white truncate">
                {highlights.topGainer.coin.symbol}
              </span>
              <span className="text-sm font-bold font-mono-tabular text-[#22C55E]">
                {highlights.topGainer.change >= 0 ? '+' : ''}
                {highlights.topGainer.change.toFixed(2)}%
              </span>
            </div>
            <div className="text-xs font-mono-tabular text-zinc-400 mt-0.5">
              ${formatPrice(highlights.topGainer.price, highlights.topGainer.coin.decimals)}
            </div>
          </button>
        )}

        {highlights.topVolume && (
          <button
            type="button"
            onClick={() => navigate(`/trade?coin=${highlights.topVolume!.coin.id}`)}
            className="rounded-2xl bg-[#14141B] border border-[#23232F] hover:border-[#AB9FF2]/50 p-4 text-left transition-colors"
          >
            <div className="flex items-center justify-between text-xs text-zinc-400">
              <span>Volume Leader</span>
              <Volume2 className="w-3.5 h-3.5 text-[#AB9FF2]" />
            </div>
            <div className="mt-1.5 flex items-baseline justify-between gap-2">
              <span className="text-base font-bold text-white truncate">
                {highlights.topVolume.coin.symbol}
              </span>
              <span className="text-sm font-bold font-mono-tabular text-[#AB9FF2]">
                ${formatCompactNumber(highlights.topVolume.volume)}
              </span>
            </div>
            <div className="text-xs font-mono-tabular text-zinc-400 mt-0.5">
              ${formatPrice(highlights.topVolume.price, highlights.topVolume.coin.decimals)}
            </div>
          </button>
        )}

        <div className="rounded-2xl bg-[#14141B] border border-[#23232F] p-4 flex flex-col justify-between">
          <div className="text-xs text-zinc-400">Available Instruments</div>
          <div className="mt-1.5 flex items-baseline justify-between">
            <span className="text-base font-bold font-mono-tabular text-white">{coins.length} Pairs</span>
            <span className="text-xs text-[#22C55E] font-medium">Up to 200x</span>
          </div>
          <div className="text-xs text-zinc-500 mt-0.5">Crypto, FX &amp; Commodities</div>
        </div>
      </div>

      <div className="flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1 min-w-0">
          <Search className="w-4 h-4 text-zinc-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search BTC, EUR/USD, Gold..."
            className="w-full min-h-[44px] rounded-2xl bg-[#14141B] border border-[#23232F] pl-10 pr-4 text-white placeholder:text-zinc-500 focus:outline-none focus:border-[#AB9FF2]"
          />
        </div>

        <div className="flex items-center gap-1.5 scroll-x-fade">
          {CATEGORIES.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setCategory(cat)}
              className={`min-h-[44px] px-4 rounded-2xl text-xs font-semibold capitalize whitespace-nowrap shrink-0 transition-colors ${
                category === cat
                  ? 'bg-[#AB9FF2] text-[#0B0B0F]'
                  : 'bg-[#14141B] border border-[#23232F] text-zinc-300 hover:text-white'
              }`}
            >
              {cat}
            </button>
          ))}
        </div>
      </div>

      <div className="rounded-3xl bg-[#14141B] border border-[#23232F] overflow-hidden">
        <div className="hidden md:grid grid-cols-12 px-5 py-3 text-xs font-medium text-zinc-400 border-b border-[#23232F]">
          <div className="col-span-4">Pair</div>
          <div className="col-span-2 text-right">Last Price</div>
          <div className="col-span-2 text-right">24h Change</div>
          <div className="col-span-2 text-right">24h Range</div>
          <div className="col-span-2 text-right">24h Volume</div>
        </div>

        <div className="divide-y divide-[#23232F]">
          {filteredCoins.map((c) => {
            const ticker = getTicker(c.id);
            const price = ticker?.price ?? c.basePrice;
            const chg = ticker?.change24h ?? c.change24h;
            const high = ticker?.high24h ?? c.high24h;
            const low = ticker?.low24h ?? c.low24h;
            const vol = ticker?.volume24h ?? c.volume24h;
            const up = chg >= 0;
            const starred = watchlist.includes(c.id);

            return (
              <div
                key={c.id}
                onClick={() => navigate(`/trade?coin=${c.id}`)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') navigate(`/trade?coin=${c.id}`);
                }}
                className="px-3.5 sm:px-5 py-3.5 grid grid-cols-12 items-center gap-2 hover:bg-[#1C1C26]/70 cursor-pointer transition-colors"
              >
                <div className="col-span-7 md:col-span-4 flex items-center gap-2.5 sm:gap-3 min-w-0">
                  <button
                    type="button"
                    aria-label="Toggle watchlist"
                    onClick={(e) => void toggleWatchlist(e, c.id)}
                    className="p-1.5 -ml-1 text-zinc-500 hover:text-amber-400 shrink-0"
                  >
                    <Star className={`w-4 h-4 ${starred ? 'fill-amber-400 text-amber-400' : ''}`} />
                  </button>
                  <CoinBadge coin={c.symbol} color={c.badgeColor} size="sm" />
                  <div className="min-w-0">
                    <div className="text-sm font-bold text-white truncate">{c.symbol}</div>
                    <div className="text-xs text-zinc-400 truncate">
                      {c.name} · {c.maxLeverage}x
                    </div>
                  </div>
                </div>

                <div className="col-span-5 md:col-span-2 text-right font-mono-tabular">
                  <div className="text-sm font-bold text-white">${formatPrice(price, c.decimals)}</div>
                  <div
                    className={`md:hidden text-xs inline-flex items-center gap-1 ${
                      up ? 'text-[#22C55E]' : 'text-[#EF4444]'
                    }`}
                  >
                    {up ? '+' : ''}
                    {chg.toFixed(2)}%
                  </div>
                </div>

                <div
                  className={`hidden md:flex col-span-2 items-center justify-end gap-1 text-sm font-mono-tabular font-semibold ${
                    up ? 'text-[#22C55E]' : 'text-[#EF4444]'
                  }`}
                >
                  {up ? <TrendingUp className="w-3.5 h-3.5" /> : <TrendingDown className="w-3.5 h-3.5" />}
                  <span>
                    {up ? '+' : ''}
                    {chg.toFixed(2)}%
                  </span>
                </div>

                <div className="hidden md:block col-span-2 text-right text-xs font-mono-tabular text-zinc-400">
                  <div>H {formatPrice(high, c.decimals)}</div>
                  <div>L {formatPrice(low, c.decimals)}</div>
                </div>

                <div className="hidden md:block col-span-2 text-right text-xs font-mono-tabular text-zinc-300">
                  ${formatCompactNumber(vol)}
                </div>
              </div>
            );
          })}

          {filteredCoins.length === 0 && (
            <div className="p-10 text-center text-sm text-zinc-400">No matching market pairs found.</div>
          )}
        </div>
      </div>
    </div>
  );
};
