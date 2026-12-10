import React, { useEffect, useState } from 'react';
import { HelpCircle, MessageCircle, Plus, Send } from 'lucide-react';
import { collection, limit, onSnapshot, orderBy, query, where } from 'firebase/firestore';
import { SkeletonBox } from '../components/Skeleton';
import { useToast } from '../components/Toast';
import { useAuth } from '../hooks/useAuth';
import { createTicket, replyTicket } from '../lib/actions/kycSupportActions';
import { db } from '../lib/firebase';
import { handleFirestoreError, OperationType } from '../lib/firestoreErrors';
import { formatClockTime, formatDateTime } from '../lib/format';
import type { SupportTicket } from '../types';

interface SupportMsg {
  id: string;
  authorId: string;
  authorUsername: string;
  isAdmin: boolean;
  text: string;
  createdAt?: unknown;
}

export const SupportPage: React.FC = () => {
  const { user } = useAuth();
  const { showToast } = useToast();

  const [tickets, setTickets] = useState<SupportTicket[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [messages, setMessages] = useState<SupportMsg[]>([]);

  const [subject, setSubject] = useState('');
  const [initialMsg, setInitialMsg] = useState('');
  const [creating, setCreating] = useState(false);

  const [replyText, setReplyText] = useState('');
  const [sending, setSending] = useState(false);

  useEffect(() => {
    if (!user) return;
    const unsub = onSnapshot(
      query(
        collection(db, 'support_tickets'),
        where('uid', '==', user.uid),
        orderBy('updatedAt', 'desc'),
        limit(20)
      ),
      (snap) => {
        const list = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<SupportTicket, 'id'>) }));
        setTickets(list);
        setLoading(false);
        if (!selectedId && list.length > 0) {
          setSelectedId(list[0].id);
        }
      },
      (err) => {
        handleFirestoreError(err, OperationType.LIST, 'support_tickets');
        setLoading(false);
      }
    );
    return unsub;
  }, [user, selectedId]);

  useEffect(() => {
    if (!selectedId) {
      setMessages([]);
      return;
    }
    const unsub = onSnapshot(
      query(
        collection(db, 'support_tickets', selectedId, 'messages'),
        orderBy('createdAt', 'asc'),
        limit(100)
      ),
      (snap) => {
        setMessages(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<SupportMsg, 'id'>) })));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, `support_tickets/${selectedId}/messages`)
    );
    return unsub;
  }, [selectedId]);

  const activeTicket = tickets.find((t) => t.id === selectedId) || null;

  const handleCreateTicket = async (e: React.FormEvent) => {
    e.preventDefault();
    if (subject.trim().length < 3 || initialMsg.trim().length < 2) {
      showToast('Please enter a subject and detailed message.', 'error');
      return;
    }
    setCreating(true);
    try {
      const res = await createTicket({
        subject: subject.trim(),
        text: initialMsg.trim(),
      });
      setSubject('');
      setInitialMsg('');
      setSelectedId(res.ticketId);
      showToast('Support ticket created.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to create ticket.', 'error');
    } finally {
      setCreating(false);
    }
  };

  const handleReply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedId || !replyText.trim()) return;
    setSending(true);
    try {
      await replyTicket({
        ticketId: selectedId,
        text: replyText.trim(),
        isAdmin: false,
      });
      setReplyText('');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to send reply.', 'error');
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="max-w-5xl mx-auto p-4 lg:p-6 space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Support &amp; Help</h1>
        <p className="text-sm text-zinc-400">
          Direct desk assistance for deposits, withdrawals, verification, and execution questions.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-5 gap-6">
        {/* Left: New Ticket + Ticket List */}
        <div className="lg:col-span-2 space-y-4">
          <form
            onSubmit={(e) => void handleCreateTicket(e)}
            className="rounded-3xl bg-[#14141B] border border-[#23232F] p-5 space-y-3"
          >
            <div className="flex items-center gap-2 font-semibold text-sm">
              <Plus className="w-4 h-4 text-[#AB9FF2]" />
              <h2>Open New Ticket</h2>
            </div>
            <input
              type="text"
              required
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder="Subject (e.g. Withdrawal question)"
              className="w-full min-h-[44px] rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] px-3.5 text-base sm:text-sm text-white focus:outline-none focus:border-[#AB9FF2]"
            />
            <textarea
              required
              rows={3}
              value={initialMsg}
              onChange={(e) => setInitialMsg(e.target.value)}
              placeholder="Describe how our team can help..."
              className="w-full rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] p-3.5 text-base sm:text-sm text-white focus:outline-none focus:border-[#AB9FF2]"
            />
            <button
              type="submit"
              disabled={creating}
              className="w-full min-h-[44px] rounded-2xl bg-[#AB9FF2] hover:bg-[#9687EB] text-[#0B0B0F] font-bold text-sm disabled:opacity-60"
            >
              {creating ? 'Submitting...' : 'Create Ticket'}
            </button>
          </form>

          <div className="rounded-3xl bg-[#14141B] border border-[#23232F] p-4 space-y-2">
            <h2 className="text-sm font-semibold px-1">Your Tickets</h2>
            {loading ? (
              <SkeletonBox className="h-24 w-full rounded-2xl" />
            ) : tickets.length === 0 ? (
              <div className="p-4 text-xs text-zinc-400 text-center">No tickets opened yet.</div>
            ) : (
              <div className="space-y-2">
                {tickets.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setSelectedId(t.id)}
                    className={`w-full text-left rounded-2xl p-3 border transition-colors ${
                      selectedId === t.id
                        ? 'bg-[#1C1C26] border-[#AB9FF2]'
                        : 'bg-[#1C1C26]/50 border-[#23232F] hover:border-[#2C2C3D]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold truncate">{t.subject}</span>
                      <span
                        className={`text-[11px] font-semibold capitalize shrink-0 ${
                          t.status === 'answered'
                            ? 'text-[#22C55E]'
                            : t.status === 'closed'
                              ? 'text-zinc-500'
                              : 'text-[#AB9FF2]'
                        }`}
                      >
                        {t.status}
                      </span>
                    </div>
                    <div className="text-xs text-zinc-400 truncate mt-1">{t.lastMessage}</div>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Right: Ticket Thread */}
        <div className="lg:col-span-3 rounded-3xl bg-[#14141B] border border-[#23232F] flex flex-col min-h-[440px]">
          {!activeTicket ? (
            <div className="flex-1 flex flex-col items-center justify-center p-8 text-center space-y-2">
              <HelpCircle className="w-10 h-10 text-zinc-500" />
              <div className="font-semibold text-zinc-200">Select or open a ticket</div>
              <p className="text-xs text-zinc-400">
                Support replies appear live in this conversation thread.
              </p>
            </div>
          ) : (
            <>
              <div className="p-4 border-b border-[#23232F] flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="font-semibold truncate">{activeTicket.subject}</h3>
                  <div className="text-xs text-zinc-400">
                    Updated {formatDateTime(activeTicket.updatedAt || activeTicket.createdAt)}
                  </div>
                </div>
                <span className="text-xs font-semibold capitalize text-[#AB9FF2]">
                  {activeTicket.status}
                </span>
              </div>

              <div className="flex-1 overflow-y-auto p-4 space-y-3 max-h-[380px]">
                {messages.map((m) => (
                  <div
                    key={m.id}
                    className={`rounded-2xl p-3 max-w-[85%] ${
                      m.isAdmin
                        ? 'bg-[#AB9FF2]/15 border border-[#AB9FF2]/30 mr-auto'
                        : 'bg-[#1C1C26] ml-auto'
                    }`}
                  >
                    <div className="flex items-center gap-2 text-xs mb-1">
                      <span className="font-semibold text-white">
                        {m.isAdmin ? `Support (@${m.authorUsername})` : `@${m.authorUsername}`}
                      </span>
                      <span className="font-mono-tabular text-[11px] text-zinc-400">
                        {formatClockTime(m.createdAt)}
                      </span>
                    </div>
                    <p className="text-sm text-zinc-200 whitespace-pre-wrap break-words">{m.text}</p>
                  </div>
                ))}
              </div>

              {activeTicket.status !== 'closed' ? (
                <form
                  onSubmit={(e) => void handleReply(e)}
                  className="p-3 border-t border-[#23232F] flex items-center gap-2"
                >
                  <input
                    type="text"
                    value={replyText}
                    onChange={(e) => setReplyText(e.target.value)}
                    placeholder="Write a message to support..."
                    className="flex-1 min-h-[44px] rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] px-4 text-base sm:text-sm text-white focus:outline-none focus:border-[#AB9FF2]"
                  />
                  <button
                    type="submit"
                    disabled={sending || !replyText.trim()}
                    aria-label="Send support message"
                    className="min-h-[44px] min-w-[44px] rounded-2xl bg-[#AB9FF2] text-[#0B0B0F] flex items-center justify-center disabled:opacity-50"
                  >
                    <Send className="w-4 h-4" />
                  </button>
                </form>
              ) : (
                <div className="p-3 border-t border-[#23232F] text-center text-xs text-zinc-400 flex items-center justify-center gap-2">
                  <MessageCircle className="w-4 h-4" />
                  <span>This ticket is closed. Open a new ticket if you need further help.</span>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
