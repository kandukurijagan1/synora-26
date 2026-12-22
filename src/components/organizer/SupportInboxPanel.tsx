import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Inbox,
  RefreshCw,
  Send,
  Search,
  MailCheck,
  MailWarning,
  Loader2,
  CheckCircle2,
  AlertCircle,
} from 'lucide-react';
import { SupportTicket, SupportTicketStatus } from '../../types';
import {
  listSupportTickets,
  replyToSupportTicket,
} from '../../services/platformService';

interface SupportInboxPanelProps {
  onOpenCountChange?: (openCount: number, urgentCount: number) => void;
}

const URGENCY_BADGES: Record<string, string> = {
  urgent: 'bg-rose-500/20 text-rose-200 border-rose-500/45',
  high: 'bg-amber-500/20 text-amber-200 border-amber-500/40',
  normal: 'bg-slate-700/40 text-slate-300 border-slate-600/50',
  low: 'bg-slate-800/50 text-slate-400 border-slate-700/50',
};

const STATUS_BADGES: Record<string, string> = {
  open: 'bg-amber-500/15 text-amber-300 border-amber-500/40',
  in_progress: 'bg-sky-500/15 text-sky-300 border-sky-500/40',
  answered: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40',
  resolved: 'bg-emerald-500/25 text-emerald-200 border-emerald-400/50',
  closed: 'bg-slate-700/40 text-slate-300 border-slate-600/50',
};

export const SupportInboxPanel: React.FC<SupportInboxPanelProps> = ({
  onOpenCountChange,
}) => {
  const [tickets, setTickets] = useState<SupportTicket[]>([]);
  const [openCount, setOpenCount] = useState(0);
  const [statusFilter, setStatusFilter] = useState<'all' | SupportTicketStatus>('all');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [replyDraft, setReplyDraft] = useState('');
  const [replyStatus, setReplyStatus] = useState<'in_progress' | 'answered' | 'resolved' | 'closed'>('answered');
  const [sendingId, setSendingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ ok: boolean; message: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    const res = await listSupportTickets('all', 250);
    setLoading(false);
    if (!res.ok) {
      setErrorMsg(res.message || 'Could not load support inbox.');
      return;
    }
    setTickets(res.tickets);
    setOpenCount(res.openCount);
    const urgent = res.tickets.filter(
      (t) => (t.status === 'open' || t.status === 'in_progress') && t.urgency === 'urgent'
    ).length;
    onOpenCountChange?.(res.openCount, urgent);
  }, [onOpenCountChange]);

  useEffect(() => {
    void load();
  }, [load]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return tickets.filter((t) => {
      if (statusFilter !== 'all' && t.status !== statusFilter) return false;
      if (!q) return true;
      return (
        t.ticketCode.toLowerCase().includes(q) ||
        t.reporterEmail.toLowerCase().includes(q) ||
        t.reporterName.toLowerCase().includes(q) ||
        t.subject.toLowerCase().includes(q) ||
        t.message.toLowerCase().includes(q) ||
        (t.teamId || '').toLowerCase().includes(q)
      );
    });
  }, [tickets, statusFilter, search]);

  const handleOpenReply = (ticket: SupportTicket) => {
    setActiveId(ticket.id);
    setReplyDraft(ticket.adminReply || '');
    setReplyStatus(ticket.status === 'resolved' ? 'resolved' : 'answered');
    setFeedback(null);
  };

  const handleSendReply = async (ticket: SupportTicket) => {
    const clean = replyDraft.trim();
    if (clean.length < 2) return;
    setSendingId(ticket.id);
    setFeedback(null);
    const res = await replyToSupportTicket({
      ticketId: ticket.id,
      reply: clean,
      status: replyStatus,
    });
    setSendingId(null);
    setFeedback({ ok: res.ok, message: res.message });
    if (res.ok) {
      setActiveId(null);
      setReplyDraft('');
      await load();
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-slate-900/70 border border-cyan-500/25 rounded-xl p-4">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-xl bg-cyan-500/15 text-cyan-300 border border-cyan-500/30">
            <Inbox className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-white font-semibold text-sm flex items-center gap-2">
              Admin Support Inbox
              <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-500/20 text-amber-300 border border-amber-500/40">
                {openCount} Open
              </span>
            </h3>
            <p className="text-xs text-slate-400">
              Replies are saved here, emailed directly to the participant&apos;s inbox, and pushed live on-site if they are online.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-semibold text-slate-200 cursor-pointer disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {feedback && (
        <div
          className={`rounded-xl border px-3.5 py-2.5 text-xs flex items-center gap-2 ${
            feedback.ok
              ? 'bg-emerald-950/35 border-emerald-500/40 text-emerald-200'
              : 'bg-rose-950/35 border-rose-500/40 text-rose-200'
          }`}
        >
          {feedback.ok ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          ) : (
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
          )}
          <span>{feedback.message}</span>
        </div>
      )}

      {errorMsg && (
        <div className="rounded-xl border border-amber-500/35 bg-amber-950/30 px-4 py-3 text-xs text-amber-200">
          {errorMsg}
        </div>
      )}

      {/* Filter bar */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1.5">
          {(['all', 'open', 'in_progress', 'answered', 'resolved', 'closed'] as const).map((st) => (
            <button
              key={st}
              type="button"
              onClick={() => setStatusFilter(st)}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold uppercase border transition cursor-pointer ${
                statusFilter === st
                  ? 'bg-cyan-500/20 text-cyan-200 border-cyan-400/50'
                  : 'bg-slate-900/60 text-slate-400 border-slate-800 hover:text-white'
              }`}
            >
              {st.replace('_', ' ')}
            </button>
          ))}
        </div>
        <div className="relative w-full md:w-72">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search ticket ID, email, team..."
            className="w-full pl-8 pr-3 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-cyan-400"
          />
        </div>
      </div>

      {/* Tickets list */}
      <div className="space-y-3">
        {loading && tickets.length === 0 ? (
          <div className="py-12 flex items-center justify-center gap-2 text-xs text-slate-400">
            <Loader2 className="w-4 h-4 animate-spin" />
            Loading support inbox...
          </div>
        ) : filtered.length === 0 ? (
          <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-8 text-center text-xs text-slate-400">
            No support tickets matching the current filter.
          </div>
        ) : (
          filtered.map((t) => {
            const isReplying = activeId === t.id;
            return (
              <div
                key={t.id}
                className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 space-y-2.5"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2 mb-1">
                      <span className="font-mono text-xs font-bold text-cyan-300">
                        {t.ticketCode}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase border ${
                          STATUS_BADGES[t.status] || STATUS_BADGES.open
                        }`}
                      >
                        {t.status.replace('_', ' ')}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase border ${
                          URGENCY_BADGES[t.urgency] || URGENCY_BADGES.normal
                        }`}
                      >
                        {t.urgency}
                      </span>
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-white/5 text-slate-300 border border-white/10">
                        {t.category.replace('_', ' ')}
                      </span>
                      {t.adminEmailSent ? (
                        <span className="inline-flex items-center gap-1 text-[10px] text-emerald-300">
                          <MailCheck className="w-3 h-3" /> Alert Emailed
                        </span>
                      ) : (
                        <span
                          className="inline-flex items-center gap-1 text-[10px] text-amber-300"
                          title={t.adminEmailError || 'Email notification not confirmed'}
                        >
                          <MailWarning className="w-3 h-3" /> Inbox Only
                        </span>
                      )}
                    </div>
                    <h4 className="text-sm font-semibold text-white">{t.subject}</h4>
                    <div className="text-[11px] text-slate-400 mt-0.5">
                      <strong className="text-slate-200">{t.reporterName}</strong> ({t.reporterEmail})
                      {t.teamId ? (
                        <>
                          {' '}· Pass <span className="font-mono text-cyan-300">{t.teamId}</span>
                        </>
                      ) : null}{' '}
                      · Page: {t.pageContext} · {new Date(t.createdAt).toLocaleString()}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => (isReplying ? setActiveId(null) : handleOpenReply(t))}
                    className="px-3 py-1.5 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/35 text-cyan-200 text-xs font-semibold cursor-pointer shrink-0"
                  >
                    {isReplying ? 'Cancel' : t.adminReply ? 'Update Reply' : 'Answer / Reply'}
                  </button>
                </div>

                <p className="text-xs text-slate-200 whitespace-pre-wrap leading-relaxed bg-slate-950/60 border border-slate-800 rounded-lg p-3">
                  {t.message}
                </p>

                {t.adminReply && !isReplying && (
                  <div className="rounded-lg border border-emerald-500/30 bg-emerald-950/25 p-3 text-xs">
                    <div className="text-[10px] font-bold uppercase text-emerald-300 mb-1">
                      Replied by {t.repliedBy || 'Admin'}
                      {t.repliedAt ? ` · ${new Date(t.repliedAt).toLocaleString()}` : ''}
                    </div>
                    <p className="text-emerald-100 whitespace-pre-wrap">{t.adminReply}</p>
                  </div>
                )}

                {isReplying && (
                  <div className="rounded-xl border border-cyan-500/30 bg-slate-950/80 p-3.5 space-y-2.5">
                    <textarea
                      rows={3}
                      maxLength={4000}
                      value={replyDraft}
                      onChange={(e) => setReplyDraft(e.target.value)}
                      placeholder="Write your reply — this will be emailed to the participant and shown live if they are online..."
                      className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-cyan-400"
                    />
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <select
                        value={replyStatus}
                        onChange={(e) =>
                          setReplyStatus(
                            e.target.value as 'in_progress' | 'answered' | 'resolved' | 'closed'
                          )
                        }
                        className="px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white"
                      >
                        <option value="in_progress">Mark In Progress</option>
                        <option value="answered">Mark Answered</option>
                        <option value="resolved">Mark Resolved</option>
                        <option value="closed">Close Ticket</option>
                      </select>
                      <button
                        type="button"
                        disabled={sendingId === t.id || replyDraft.trim().length < 2}
                        onClick={() => void handleSendReply(t)}
                        className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold text-xs disabled:opacity-50 cursor-pointer"
                      >
                        {sendingId === t.id ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Send className="w-3.5 h-3.5" />
                        )}
                        Send Reply &amp; Email User
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
