import React from 'react';
import {
  ArrowLeftRight,
  BookOpen,
  Clock,
  LineChart,
  ShieldCheck,
  Users,
  Wallet,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';

export const HowItWorksPage: React.FC = () => {
  const { settings } = useAuth();

  return (
    <div className="max-w-4xl mx-auto p-4 lg:p-6 space-y-6">
      <div className="rounded-3xl bg-[#14141B] border border-[#23232F] p-5 sm:p-7 space-y-3">
        <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-white">
          How this platform works
        </h1>
        <p className="text-sm text-zinc-400 leading-relaxed max-w-2xl">
          PhantomTradex is a multi-asset trading and community desk platform offering live market
          execution, leveraged positions, wallet transfers, and timed desk signals.
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <section className="rounded-3xl bg-[#14141B] border border-[#23232F] p-5 space-y-3">
          <div className="w-10 h-10 rounded-2xl bg-[#AB9FF2]/15 text-[#AB9FF2] flex items-center justify-center">
            <Wallet className="w-5 h-5" />
          </div>
          <h2 className="text-base font-bold text-white">1. Main Account (Phantom) vs. Trade Account</h2>
          <p className="text-xs text-zinc-400 leading-relaxed">
            Your portfolio connects your live Phantom wallet with your platform Trade Account:
          </p>
          <ul className="space-y-2 text-xs text-zinc-300">
            <li className="rounded-xl bg-[#1C1C26] p-3">
              <strong className="text-white block mb-0.5">Main Account (Connected Phantom Wallet)</strong>
              Displays your live Phantom wallet balance. When a trade or signal asks for more than
              your current Trade Account balance, transfer only the shortfall from Main Account to
              Trade Account on-chain via Phantom.
            </li>
            <li className="rounded-xl bg-[#1C1C26] p-3">
              <strong className="text-white block mb-0.5">Trade Account (Trading &amp; Profits)</strong>
              Receives your transferred deposits and trading profits. When your Trade Account already
              covers a trade, opening orders debits your Trade Account balance directly without
              requiring a real wallet deposit.
            </li>
          </ul>
        </section>

        <section className="rounded-3xl bg-[#14141B] border border-[#23232F] p-5 space-y-3">
          <div className="w-10 h-10 rounded-2xl bg-[#22C55E]/15 text-[#22C55E] flex items-center justify-center">
            <ArrowLeftRight className="w-5 h-5" />
          </div>
          <h2 className="text-base font-bold text-white">2. Shortfall Transfers &amp; Profit Swaps</h2>
          <p className="text-xs text-zinc-400 leading-relaxed">
            Only transfer the missing amount when a trade exceeds your{' '}
            <strong className="text-zinc-200">Trade Account</strong>. You can also swap internal
            app balances in Wallet &rarr; Swap Balances.
          </p>
          <div className="rounded-xl bg-[#1C1C26] p-3 space-y-1.5 text-xs text-zinc-300">
            <div className="flex justify-between font-mono-tabular">
              <span className="text-zinc-400">Gas Fee</span>
              <span className="text-white font-bold">${Number(settings.gasFee ?? 1.5).toFixed(2)}</span>
            </div>
            <div className="flex justify-between font-mono-tabular">
              <span className="text-zinc-400">Profit Swap Fee</span>
              <span className="text-white font-bold">{settings.swapFeePct}%</span>
            </div>
            <p className="text-[11px] text-zinc-400 leading-relaxed">
              Swapping from Trade Account back to internal{' '}
              <strong className="text-zinc-200">Main Balance</strong> deducts the gas &amp; swap
              fee from your internal Main Balance at swap time.
            </p>
          </div>
        </section>

        <section className="rounded-3xl bg-[#14141B] border border-[#23232F] p-5 space-y-3">
          <div className="w-10 h-10 rounded-2xl bg-amber-500/15 text-amber-400 flex items-center justify-center">
            <Clock className="w-5 h-5" />
          </div>
          <h2 className="text-base font-bold text-white">3. Timed Desk Signals</h2>
          <p className="text-xs text-zinc-400 leading-relaxed">
            Community rooms host timed trading signals labeled{' '}
            <strong className="text-[#AB9FF2]">Timed signal</strong>:
          </p>
          <ul className="space-y-1.5 text-xs text-zinc-300 list-disc pl-4">
            <li>Each signal has a live synced countdown timer. Once expired, it closes for everyone.</li>
            <li>
              Entry requires <strong className="text-white">units &times; entry price</strong> in
              your Trade Account (if short, transfer only the difference from Phantom Main Account).
            </li>
            <li>Each trader can enter a signal once while active.</li>
            <li>
              During the timer, price action develops and settles profits directly into your Trade Account.
            </li>
          </ul>
        </section>

        <section className="rounded-3xl bg-[#14141B] border border-[#23232F] p-5 space-y-3">
          <div className="w-10 h-10 rounded-2xl bg-sky-500/15 text-sky-400 flex items-center justify-center">
            <LineChart className="w-5 h-5" />
          </div>
          <h2 className="text-base font-bold text-white">4. Live Market Trading &amp; Communities</h2>
          <ul className="space-y-2 text-xs text-zinc-300">
            <li className="rounded-xl bg-[#1C1C26] p-3">
              <strong className="text-white block mb-0.5">Standard Market &amp; Limit Orders</strong>
              Trades opened directly on the Trade page track live external price feeds with real-time
              Take Profit, Stop Loss, and manual closing.
            </li>
            <li className="rounded-xl bg-[#1C1C26] p-3 flex items-start gap-2">
              <Users className="w-4 h-4 text-[#AB9FF2] shrink-0 mt-0.5" />
              <div>
                <strong className="text-white block mb-0.5">Active Trading Rooms</strong>
                Rooms connect traders and desk analysts with live signal drops, market commentary,
                and verified execution updates.
              </div>
            </li>
          </ul>
        </section>
      </div>

      <div className="rounded-3xl bg-[#14141B] border border-[#23232F] p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <ShieldCheck className="w-5 h-5 text-[#22C55E] shrink-0 mt-0.5" />
          <div>
            <div className="text-sm font-bold text-white">Ready to trade?</div>
            <div className="text-xs text-zinc-400">
              Review live charts, check your Main Balance, or join an active desk signal.
            </div>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link
            to="/signals"
            className="min-h-[40px] px-4 rounded-xl bg-[#AB9FF2] text-[#0B0B0F] text-xs font-bold flex items-center gap-1.5"
          >
            <BookOpen className="w-3.5 h-3.5" />
            <span>View Signals</span>
          </Link>
          <Link
            to="/trade"
            className="min-h-[40px] px-4 rounded-xl bg-[#1C1C26] border border-[#23232F] text-zinc-200 text-xs font-semibold flex items-center"
          >
            Open Terminal
          </Link>
          <Link
            to="/wallet"
            className="min-h-[40px] px-4 rounded-xl bg-[#1C1C26] border border-[#23232F] text-zinc-200 text-xs font-semibold flex items-center"
          >
            Go to Wallet
          </Link>
        </div>
      </div>
    </div>
  );
};
