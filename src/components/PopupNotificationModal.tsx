import React, { useEffect, useMemo, useState } from 'react';
import { AlertOctagon, AlertTriangle, Bell, Info, ShieldAlert, ShieldCheck, X } from 'lucide-react';
import { doc, updateDoc } from 'firebase/firestore';
import { useAuth } from '../hooks/useAuth';
import { db } from '../lib/firebase';
import { formatDateTime } from '../lib/format';
import { useBodyScrollLock } from '../lib/useBodyScrollLock';
import type { NotificationItem, NotificationSeverity } from '../types';

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

function readDismissedPopupIds(uid: string): string[] {
  try {
    const raw = localStorage.getItem(`pt_dismissed_popups_${uid}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function saveDismissedPopupId(uid: string, notifId: string): string[] {
  const existing = readDismissedPopupIds(uid);
  const next = [notifId, ...existing.filter((id) => id !== notifId)].slice(0, 200);
  try {
    localStorage.setItem(`pt_dismissed_popups_${uid}`, JSON.stringify(next));
  } catch {
    // Ignore storage quota issues
  }
  return next;
}

function getCreatedAtMs(item: NotificationItem): number {
  const ts = item.createdAt as { toMillis?: () => number } | number | undefined;
  if (typeof ts === 'number') return ts;
  if (ts && typeof ts.toMillis === 'function') return ts.toMillis();
  return Date.now();
}

const SEVERITY_CONFIG: Record<
  NotificationSeverity,
  {
    label: string;
    border: string;
    badgeBg: string;
    iconBg: string;
    buttonBg: string;
    Icon: React.ComponentType<{ className?: string }>;
  }
> = {
  critical: {
    label: 'Critical Notice',
    border: 'border-red-500/50',
    badgeBg: 'bg-red-500/15 border-red-500/40 text-red-300',
    iconBg: 'bg-red-500/15 text-red-400',
    buttonBg: 'bg-red-500 hover:bg-red-400 text-white',
    Icon: AlertOctagon,
  },
  alert: {
    label: 'Account Alert',
    border: 'border-orange-500/50',
    badgeBg: 'bg-orange-500/15 border-orange-500/40 text-orange-300',
    iconBg: 'bg-orange-500/15 text-orange-400',
    buttonBg: 'bg-orange-500 hover:bg-orange-400 text-[#0B0B0F]',
    Icon: ShieldAlert,
  },
  warning: {
    label: 'Warning',
    border: 'border-amber-500/50',
    badgeBg: 'bg-amber-500/15 border-amber-500/40 text-amber-300',
    iconBg: 'bg-amber-500/15 text-amber-400',
    buttonBg: 'bg-amber-400 hover:bg-amber-300 text-[#0B0B0F]',
    Icon: AlertTriangle,
  },
  info: {
    label: 'Announcement',
    border: 'border-[#AB9FF2]/50',
    badgeBg: 'bg-[#AB9FF2]/15 border-[#AB9FF2]/40 text-[#AB9FF2]',
    iconBg: 'bg-[#AB9FF2]/15 text-[#AB9FF2]',
    buttonBg: 'bg-[#AB9FF2] hover:bg-[#9687EB] text-[#0B0B0F]',
    Icon: Info,
  },
};

export const PopupNotificationModal: React.FC = () => {
  const { user, notifications } = useAuth();
  const [dismissedIds, setDismissedIds] = useState<string[]>([]);
  const [acknowledging, setAcknowledging] = useState(false);

  useEffect(() => {
    if (!user) {
      setDismissedIds([]);
      return;
    }
    setDismissedIds(readDismissedPopupIds(user.uid));
  }, [user]);

  const activePopup = useMemo(() => {
    if (!user) return null;
    const now = Date.now();
    const dismissedSet = new Set(dismissedIds);
    return (
      notifications.find((item) => {
        if (!item.isPopup) return false;
        if (dismissedSet.has(item.id)) return false;
        if (item.uid === user.uid) {
          return !item.read;
        }
        if (item.uid === 'ALL') {
          const createdMs = getCreatedAtMs(item);
          return now - createdMs <= SEVEN_DAYS_MS;
        }
        return false;
      }) || null
    );
  }, [user, notifications, dismissedIds]);

  useBodyScrollLock(Boolean(activePopup));

  if (!user || !activePopup) return null;

  const severity: NotificationSeverity =
    activePopup.severity && activePopup.severity in SEVERITY_CONFIG
      ? activePopup.severity
      : 'info';
  const cfg = SEVERITY_CONFIG[severity];
  const Icon = cfg.Icon;

  const handleDismiss = async () => {
    if (acknowledging) return;
    setAcknowledging(true);
    try {
      const nextDismissed = saveDismissedPopupId(user.uid, activePopup.id);
      setDismissedIds(nextDismissed);
      if (activePopup.uid === user.uid && !activePopup.read) {
        await updateDoc(doc(db, 'notifications', activePopup.id), { read: true }).catch(() => {});
      }
    } finally {
      setAcknowledging(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="admin-popup-title"
      className="fixed inset-0 z-[70] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
    >
      <div
        className={`w-full max-w-md rounded-3xl bg-[#14141B] border ${cfg.border} p-5 sm:p-6 space-y-4 shadow-2xl animate-in fade-in zoom-in-95 duration-200`}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className={`w-11 h-11 rounded-2xl flex items-center justify-center shrink-0 ${cfg.iconBg}`}>
              <Icon className="w-6 h-6" />
            </div>
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-lg border text-[10px] font-bold uppercase ${cfg.badgeBg}`}>
                  {cfg.label}
                </span>
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-[#1C1C26] border border-[#2C2C3D] text-zinc-200 text-[10px] font-semibold">
                  <ShieldCheck className="w-3 h-3 text-[#AB9FF2]" />
                  <span>From: Admin</span>
                </span>
                {activePopup.uid === 'ALL' && (
                  <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-zinc-400">
                    <Bell className="w-3 h-3" />
                    <span>All Users</span>
                  </span>
                )}
              </div>
              <h2 id="admin-popup-title" className="text-base sm:text-lg font-bold text-white break-words">
                {activePopup.title}
              </h2>
            </div>
          </div>

          <button
            type="button"
            aria-label="Dismiss popup"
            disabled={acknowledging}
            onClick={() => void handleDismiss()}
            className="p-2 rounded-xl bg-[#1C1C26] text-zinc-400 hover:text-white shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="rounded-2xl bg-[#1C1C26] border border-[#23232F] p-4 text-sm text-zinc-100 leading-relaxed whitespace-pre-wrap break-words">
          {activePopup.message}
        </div>

        <div className="flex items-center justify-between gap-3 pt-1">
          <span className="text-[11px] font-mono-tabular text-zinc-500">
            {formatDateTime(activePopup.createdAt)}
          </span>
          <button
            type="button"
            disabled={acknowledging}
            onClick={() => void handleDismiss()}
            className={`min-h-[42px] px-5 rounded-xl font-bold text-xs sm:text-sm transition-colors disabled:opacity-60 ${cfg.buttonBg}`}
          >
            Acknowledge &amp; Dismiss
          </button>
        </div>
      </div>
    </div>
  );
};
