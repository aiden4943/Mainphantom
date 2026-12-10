import React, { useState } from 'react';
import { Bell, BellRing, CheckCheck, ChevronRight } from 'lucide-react';
import { doc, updateDoc, writeBatch } from 'firebase/firestore';
import { useNavigate } from 'react-router-dom';
import { useToast } from '../components/Toast';
import { useAuth } from '../hooks/useAuth';
import { db } from '../lib/firebase';
import { formatDateTime } from '../lib/format';
import type { NotificationItem } from '../types';

export const NotificationsPage: React.FC = () => {
  const { user, notifications, unreadCount } = useAuth();
  const { showToast } = useToast();
  const navigate = useNavigate();
  const [busyAll, setBusyAll] = useState(false);
  const [permState, setPermState] = useState<string>(
    typeof window !== 'undefined' && 'Notification' in window
      ? Notification.permission
      : 'unsupported'
  );

  const markOneRead = async (item: NotificationItem) => {
    if (!user || item.uid !== user.uid || item.read) return;
    try {
      await updateDoc(doc(db, 'notifications', item.id), { read: true });
    } catch {
      // Ignore silent read failures
    }
  };

  const handleOpen = async (item: NotificationItem) => {
    await markOneRead(item);
    if (item.link) {
      navigate(item.link);
    }
  };

  const handleMarkAllRead = async () => {
    if (!user) return;
    const unreadPersonal = notifications.filter((n) => n.uid === user.uid && !n.read);
    if (unreadPersonal.length === 0) return;
    setBusyAll(true);
    try {
      const batch = writeBatch(db);
      for (const n of unreadPersonal.slice(0, 100)) {
        batch.update(doc(db, 'notifications', n.id), { read: true });
      }
      await batch.commit();
      showToast('All personal notifications marked as read.', 'success');
    } catch {
      showToast('Unable to update notifications right now.', 'error');
    } finally {
      setBusyAll(false);
    }
  };

  const handleEnableBrowserAlerts = async () => {
    if (typeof window === 'undefined' || !('Notification' in window)) {
      showToast('Browser notifications are not supported on this device.', 'info');
      return;
    }
    try {
      const res = await Notification.requestPermission();
      setPermState(res);
      if (res === 'granted') {
        showToast('Browser alerts enabled for live signals and fills.', 'success');
      } else {
        showToast('Browser alerts remain disabled.', 'info');
      }
    } catch {
      showToast('Unable to request notification permission.', 'error');
    }
  };

  return (
    <div className="max-w-3xl mx-auto p-4 lg:p-6 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Notifications</h1>
          <p className="text-sm text-zinc-400">
            {unreadCount > 0 ? `${unreadCount} unread updates` : 'You are all caught up'}
          </p>
        </div>

        <div className="flex items-center gap-2">
          {permState === 'default' && (
            <button
              type="button"
              onClick={() => void handleEnableBrowserAlerts()}
              className="min-h-[42px] px-3.5 rounded-2xl bg-[#14141B] border border-[#2C2C3D] hover:border-[#AB9FF2]/50 text-xs font-semibold text-zinc-200 flex items-center gap-2"
            >
              <BellRing className="w-4 h-4 text-[#AB9FF2]" />
              <span>Enable Alerts</span>
            </button>
          )}
          {unreadCount > 0 && (
            <button
              type="button"
              disabled={busyAll}
              onClick={() => void handleMarkAllRead()}
              className="min-h-[42px] px-3.5 rounded-2xl bg-[#AB9FF2] text-[#0B0B0F] text-xs font-bold flex items-center gap-1.5 disabled:opacity-60"
            >
              <CheckCheck className="w-4 h-4" />
              <span>Mark all read</span>
            </button>
          )}
        </div>
      </div>

      {notifications.length === 0 ? (
        <div className="rounded-3xl bg-[#14141B] border border-[#23232F] p-12 text-center space-y-3">
          <Bell className="w-10 h-10 text-zinc-500 mx-auto" />
          <div className="font-semibold text-zinc-200">No notifications yet</div>
          <p className="text-sm text-zinc-400">
            Trade executions, deposits, community signals, and announcements appear here in real time.
          </p>
        </div>
      ) : (
        <div className="space-y-2.5">
          {notifications.map((item) => {
            const isUnread = item.uid === user?.uid && !item.read;
            return (
              <div
                key={item.id}
                onClick={() => void handleOpen(item)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleOpen(item);
                }}
                className={`rounded-2xl border p-4 flex items-start justify-between gap-3 cursor-pointer transition-colors ${
                  isUnread
                    ? 'bg-[#181824] border-[#AB9FF2]/40 hover:border-[#AB9FF2]'
                    : 'bg-[#14141B] border-[#23232F] hover:border-[#2C2C3D]'
                }`}
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center gap-2">
                    {isUnread && <span className="w-2 h-2 rounded-full bg-[#AB9FF2] shrink-0" />}
                    <h2 className="text-sm font-semibold text-white truncate">{item.title}</h2>
                    {item.uid === 'ALL' && (
                      <span className="text-[11px] font-medium text-[#AB9FF2] shrink-0">
                        Announcement
                      </span>
                    )}
                  </div>
                  <p className="text-sm text-zinc-300 leading-relaxed">{item.message}</p>
                  <div className="text-[11px] font-mono-tabular text-zinc-500">
                    {formatDateTime(item.createdAt)}
                  </div>
                </div>

                {item.link && <ChevronRight className="w-4 h-4 text-zinc-500 shrink-0 mt-1" />}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
