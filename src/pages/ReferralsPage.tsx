import React, { useEffect, useState } from 'react';
import { Check, Copy, Gift, Share2, Users } from 'lucide-react';
import { collection, limit, onSnapshot, orderBy, query, where } from 'firebase/firestore';
import { SkeletonBox } from '../components/Skeleton';
import { useToast } from '../components/Toast';
import { useAuth } from '../hooks/useAuth';
import { db } from '../lib/firebase';
import { handleFirestoreError, OperationType } from '../lib/firestoreErrors';
import { formatDateTime, formatUsd } from '../lib/format';
import type { TransactionRecord } from '../types';

export const ReferralsPage: React.FC = () => {
  const { user, profile, profileLoading, settings } = useAuth();
  const { showToast } = useToast();
  const [copiedCode, setCopiedCode] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [bonuses, setBonuses] = useState<TransactionRecord[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!user) return;
    const unsub = onSnapshot(
      query(
        collection(db, 'transactions'),
        where('uid', '==', user.uid),
        orderBy('createdAt', 'desc'),
        limit(40)
      ),
      (snap) => {
        const list = snap.docs
          .map((d) => ({ id: d.id, ...(d.data() as Omit<TransactionRecord, 'id'>) }))
          .filter((t) => t.type === 'referral' || t.type === 'referral_bonus');
        setBonuses(list);
        setLoading(false);
      },
      (err) => {
        handleFirestoreError(err, OperationType.LIST, 'transactions/referrals');
        setLoading(false);
      }
    );
    return unsub;
  }, [user]);

  const refCode = profile?.referralCode || '';
  const refUrl = refCode ? `${window.location.origin}/?ref=${refCode}` : window.location.origin;
  const totalEarned = bonuses.reduce((sum, b) => sum + Number(b.amount || 0), 0);

  const copyText = async (text: string, type: 'code' | 'link') => {
    try {
      await navigator.clipboard.writeText(text);
      if (type === 'code') {
        setCopiedCode(true);
        setTimeout(() => setCopiedCode(false), 2000);
      } else {
        setCopiedLink(true);
        setTimeout(() => setCopiedLink(false), 2000);
      }
      showToast(type === 'code' ? 'Referral code copied' : 'Invite link copied', 'success');
    } catch {
      showToast('Copy failed. Please select and copy manually.', 'error');
    }
  };

  return (
    <div className="max-w-3xl mx-auto p-4 lg:p-6 space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Refer &amp; Earn</h1>
        <p className="text-sm text-zinc-400">
          Invite fellow traders to PhantomTradex and earn {formatUsd(settings.referralBonus)} in Main Balance for each verified signup.
        </p>
      </div>

      {/* Invite Banner Card */}
      <div className="rounded-3xl bg-[#14141B] border border-[#23232F] p-6 space-y-5">
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="text-xs font-semibold uppercase tracking-wider text-[#AB9FF2]">
              Reward Per Referral
            </div>
            <div className="text-3xl font-bold font-mono-tabular text-[#22C55E]">
              +{formatUsd(settings.referralBonus)}
            </div>
            <p className="text-xs text-zinc-400">
              Credited automatically on your invitee&apos;s first sign-in.
            </p>
          </div>
          <div className="w-12 h-12 rounded-2xl bg-[#AB9FF2]/15 flex items-center justify-center text-[#AB9FF2] shrink-0">
            <Gift className="w-6 h-6" />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] p-3.5 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-[11px] text-zinc-400">Your Referral Code</div>
              {profileLoading ? (
                <SkeletonBox className="h-5 w-24 mt-1" />
              ) : (
                <div className="text-sm font-bold font-mono-tabular text-white truncate">
                  {refCode || 'Loading...'}
                </div>
              )}
            </div>
            <button
              type="button"
              disabled={!refCode}
              onClick={() => void copyText(refCode, 'code')}
              className="min-h-[38px] px-3 rounded-xl bg-[#14141B] border border-[#2C2C3D] hover:border-[#AB9FF2] text-xs font-semibold flex items-center gap-1.5 shrink-0"
            >
              {copiedCode ? <Check className="w-3.5 h-3.5 text-[#22C55E]" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copiedCode ? 'Copied' : 'Copy'}</span>
            </button>
          </div>

          <div className="rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] p-3.5 flex items-center justify-between gap-2">
            <div className="min-w-0 flex-1">
              <div className="text-[11px] text-zinc-400">Shareable Link</div>
              <div className="text-xs font-mono-tabular text-zinc-200 truncate">{refUrl}</div>
            </div>
            <button
              type="button"
              disabled={!refCode}
              onClick={() => void copyText(refUrl, 'link')}
              className="min-h-[38px] px-3 rounded-xl bg-[#AB9FF2] text-[#0B0B0F] text-xs font-bold flex items-center gap-1.5 shrink-0"
            >
              {copiedLink ? <Check className="w-3.5 h-3.5" /> : <Share2 className="w-3.5 h-3.5" />}
              <span>{copiedLink ? 'Copied' : 'Share'}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-2 gap-4">
        <div className="rounded-2xl bg-[#14141B] border border-[#23232F] p-4">
          <div className="text-xs text-zinc-400">Referred Signups</div>
          <div className="text-2xl font-bold font-mono-tabular mt-1">{bonuses.length}</div>
        </div>
        <div className="rounded-2xl bg-[#14141B] border border-[#23232F] p-4">
          <div className="text-xs text-zinc-400">Total Rewards Earned</div>
          <div className="text-2xl font-bold font-mono-tabular text-[#22C55E] mt-1">
            {formatUsd(totalEarned)}
          </div>
        </div>
      </div>

      {/* Referral History */}
      <div className="rounded-3xl bg-[#14141B] border border-[#23232F] p-5 space-y-4">
        <div className="flex items-center gap-2 font-semibold">
          <Users className="w-4 h-4 text-[#AB9FF2]" />
          <h2>Referral Payout History</h2>
        </div>

        {loading ? (
          <div className="space-y-2">
            <SkeletonBox className="h-14 w-full rounded-2xl" />
            <SkeletonBox className="h-14 w-full rounded-2xl" />
          </div>
        ) : bonuses.length === 0 ? (
          <div className="rounded-2xl bg-[#1C1C26]/50 p-6 text-center text-sm text-zinc-400">
            Share your link above to start earning referral rewards.
          </div>
        ) : (
          <div className="space-y-2">
            {bonuses.map((b) => (
              <div
                key={b.id}
                className="rounded-2xl bg-[#1C1C26] px-4 py-3 flex items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <div className="text-sm font-medium text-white truncate">{b.note}</div>
                  <div className="text-[11px] font-mono-tabular text-zinc-400">
                    {formatDateTime(b.createdAt)}
                  </div>
                </div>
                <span className="text-sm font-bold font-mono-tabular text-[#22C55E] shrink-0">
                  +{formatUsd(b.amount)}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
