import React, { useMemo, useRef, useState } from 'react';
import { Bell, CheckCircle2, Loader2, Send, ShieldCheck } from 'lucide-react';
import { UserAvatar } from '../Avatar';
import { useToast } from '../Toast';
import {
  sendAdminUserNotification,
  type AdminDirectNotificationResult,
} from '../../lib/actions/adminActions';
import { formatDateTime } from '../../lib/format';
import type { UserProfile, UserWallet } from '../../types';
import { AdminUserSearchSelector } from './AdminUserSearchSelector';

interface AdminSendNotificationPanelProps {
  users: UserProfile[];
  walletsByUid: Record<string, UserWallet | null>;
  onUserDiscovered: (user: UserProfile, wallet: UserWallet | null) => void;
}

function makeClientRequestId(): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 14)
      : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  return `${Date.now().toString(36)}_${rand}`;
}

export const AdminSendNotificationPanel: React.FC<AdminSendNotificationPanelProps> = ({
  users,
  walletsByUid,
  onUserDiscovered,
}) => {
  const { showToast } = useToast();
  const [selectedUid, setSelectedUid] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [lastSent, setLastSent] = useState<
    (AdminDirectNotificationResult & { sentAtMs: number }) | null
  >(null);

  const inFlightRef = useRef(false);
  const pendingRequestIdRef = useRef<string>(makeClientRequestId());

  const selectedUser = useMemo(
    () => (selectedUid ? users.find((u) => u.uid === selectedUid) || null : null),
    [users, selectedUid]
  );

  const selectedWallet = selectedUid ? walletsByUid[selectedUid] ?? null : null;

  const rotateRequestKey = () => {
    pendingRequestIdRef.current = makeClientRequestId();
  };

  const handleSelectUser = (u: UserProfile) => {
    setSelectedUid(u.uid);
    rotateRequestKey();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (inFlightRef.current || busy) return;
    if (!selectedUser) {
      showToast('Select a recipient user first.', 'error');
      return;
    }
    if (!title.trim() || !message.trim()) {
      showToast('Both notification title and message are required.', 'error');
      return;
    }

    inFlightRef.current = true;
    setBusy(true);
    try {
      const result = await sendAdminUserNotification({
        targetUid: selectedUser.uid,
        title: title.trim(),
        message: message.trim(),
        requestId: pendingRequestIdRef.current,
      });

      setLastSent({ ...result, sentAtMs: Date.now() });
      setTitle('');
      setMessage('');
      rotateRequestKey();
      showToast(`Notification sent to @${result.targetUsername}.`, 'success');
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Unable to send notification.',
        'error'
      );
    } finally {
      setBusy(false);
      inFlightRef.current = false;
    }
  };

  return (
    <div className="space-y-5">
      <div className="rounded-3xl bg-[#14141B] border border-[#23232F] p-5 flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Bell className="w-5 h-5 text-[#AB9FF2]" />
            <h2 className="text-lg font-bold tracking-tight text-white">Send Notification</h2>
          </div>
          <p className="text-xs text-zinc-400">
            Send a direct personal notification to an individual user&apos;s notification center labeled From: Admin.
          </p>
        </div>
        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl bg-[#AB9FF2]/15 border border-[#AB9FF2]/30 text-[#AB9FF2] text-xs font-semibold">
          <ShieldCheck className="w-3.5 h-3.5" />
          From: Admin
        </span>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-5 gap-6">
        <div className="lg:col-span-2">
          <AdminUserSearchSelector
            users={users}
            walletsByUid={walletsByUid}
            selectedUid={selectedUid}
            onSelectUser={handleSelectUser}
            onUserDiscovered={onUserDiscovered}
            title="Select Recipient User"
          />
        </div>

        <div className="lg:col-span-3 space-y-4">
          <form
            onSubmit={(e) => void handleSubmit(e)}
            className="rounded-3xl bg-[#14141B] border border-[#23232F] p-5 space-y-4"
          >
            {!selectedUser ? (
              <div className="rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] p-4 text-xs text-zinc-400">
                Select a recipient user on the left by username, email, or user ID before sending.
              </div>
            ) : (
              <div className="rounded-2xl bg-[#1C1C26] border border-[#AB9FF2]/30 p-3.5 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <UserAvatar
                    src={selectedUser.avatar}
                    name={selectedUser.displayName || selectedUser.username}
                    size="sm"
                    color="#AB9FF2"
                  />
                  <div className="min-w-0">
                    <div className="text-sm font-bold text-white truncate">
                      Recipient: @{selectedUser.username}
                    </div>
                    <div className="text-[11px] text-zinc-400 truncate">
                      {selectedWallet?.email ? `${selectedWallet.email} · ` : ''}
                      UID: {selectedUser.uid}
                    </div>
                  </div>
                </div>
                <span className="px-2 py-0.5 rounded-lg bg-[#AB9FF2]/15 text-[#AB9FF2] text-[10px] font-bold uppercase shrink-0">
                  Private Delivery
                </span>
              </div>
            )}

            <div>
              <label className="text-xs text-zinc-400">Notification Title</label>
              <input
                type="text"
                maxLength={120}
                required
                value={title}
                onChange={(e) => {
                  setTitle(e.target.value);
                  rotateRequestKey();
                }}
                placeholder="e.g. Account Verification Update"
                className="w-full min-h-[44px] mt-1 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-sm text-white focus:outline-none focus:border-[#AB9FF2]"
              />
            </div>

            <div>
              <label className="text-xs text-zinc-400">Notification Message</label>
              <textarea
                rows={4}
                maxLength={500}
                required
                value={message}
                onChange={(e) => {
                  setMessage(e.target.value);
                  rotateRequestKey();
                }}
                placeholder="Write a clear message for this user..."
                className="w-full mt-1 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] p-3 text-sm text-white focus:outline-none focus:border-[#AB9FF2]"
              />
              <div className="text-right text-[11px] text-zinc-500 mt-1">
                {message.length}/500
              </div>
            </div>

            {/* Recipient Notification Preview */}
            {(title.trim() || message.trim()) && (
              <div className="rounded-2xl bg-[#181824] border border-[#AB9FF2]/30 p-3.5 space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-zinc-400">
                    Recipient Preview
                  </span>
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-[#AB9FF2]/15 border border-[#AB9FF2]/30 text-[#AB9FF2] text-[11px] font-bold">
                    Admin · From: Admin
                  </span>
                </div>
                <div className="text-sm font-semibold text-white">
                  {title.trim() || 'Notification Title'}
                </div>
                <p className="text-xs text-zinc-300 leading-relaxed whitespace-pre-wrap">
                  {message.trim() || 'Notification message preview'}
                </p>
              </div>
            )}

            <button
              type="submit"
              disabled={busy || !selectedUser || !title.trim() || !message.trim()}
              className="w-full sm:w-auto min-h-[44px] px-6 rounded-xl bg-[#AB9FF2] hover:bg-[#9687EB] text-[#0B0B0F] font-bold text-sm flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              {busy ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Sending Notification...</span>
                </>
              ) : (
                <>
                  <Send className="w-4 h-4" />
                  <span>Send Notification</span>
                </>
              )}
            </button>
          </form>

          {lastSent && (
            <div className="rounded-3xl bg-[#14141B] border border-[#22C55E]/40 p-4 space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-bold text-[#22C55E]">
                  <CheckCircle2 className="w-4 h-4" />
                  <span>Notification Delivered</span>
                </div>
                <span className="text-[11px] font-mono-tabular text-zinc-400">
                  {formatDateTime(lastSent.sentAtMs)}
                </span>
              </div>
              <div className="text-xs text-zinc-300">
                Sent to <span className="font-semibold text-white">@{lastSent.targetUsername}</span> ·{' '}
                <span className="text-[#AB9FF2] font-semibold">From: Admin</span> · Ref:{' '}
                <span className="font-mono-tabular text-zinc-400">{lastSent.notifId}</span>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
