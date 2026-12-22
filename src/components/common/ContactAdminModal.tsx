import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Mail,
  Send,
  X,
  CheckCircle2,
  AlertCircle,
  Loader2,
  MessageSquare,
  Inbox,
  Clock,
  Copy,
  Check,
} from 'lucide-react';
import {
  SupportTicket,
  SupportTicketCategory,
  SupportTicketUrgency,
} from '../../types';
import {
  fetchMySupportTickets,
  submitSupportTicket,
} from '../../services/platformService';
import { fetchMyRegisteredTeamFromSupabase } from '../../services/supabaseApi';
import { supabase, isSupabaseConfigured } from '../../services/supabaseClient';

export const OPEN_CONTACT_ADMIN_EVENT = 'synora-open-contact-admin';

export interface ContactAdminPrefill {
  category?: SupportTicketCategory;
  urgency?: SupportTicketUrgency;
  subject?: string;
  message?: string;
  teamId?: string;
  pageContext?: string;
  tab?: 'compose' | 'history';
}

export function openContactAdminModal(prefill: ContactAdminPrefill = {}): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(OPEN_CONTACT_ADMIN_EVENT, { detail: prefill }));
}

interface ContactAdminModalProps {
  isOpen: boolean;
  onClose: () => void;
  prefill?: ContactAdminPrefill;
  defaultPageContext?: string;
}

const CATEGORY_OPTIONS: Array<{ value: SupportTicketCategory; label: string }> = [
  { value: 'registration', label: 'Registration Help' },
  { value: 'payment', label: 'Payment / UTR Issue' },
  { value: 'pass', label: 'Digital Pass / Entry ID' },
  { value: 'change_request', label: 'Edit / Change Request' },
  { value: 'technical', label: 'Website / Technical Issue' },
  { value: 'other', label: 'General Question / Other' },
];

const STATUS_BADGES: Record<string, string> = {
  open: 'bg-amber-500/15 text-amber-300 border-amber-500/40',
  in_progress: 'bg-sky-500/15 text-sky-300 border-sky-500/40',
  answered: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40',
  resolved: 'bg-emerald-500/20 text-emerald-200 border-emerald-400/40',
  closed: 'bg-slate-700/40 text-slate-300 border-slate-600/50',
};

export const ContactAdminModal: React.FC<ContactAdminModalProps> = ({
  isOpen,
  onClose,
  prefill,
  defaultPageContext = 'home',
}) => {
  const [tab, setTab] = useState<'compose' | 'history'>('compose');
  const [signedInEmail, setSignedInEmail] = useState('');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [teamId, setTeamId] = useState('');
  const [category, setCategory] = useState<SupportTicketCategory>('other');
  const [urgency, setUrgency] = useState<SupportTicketUrgency>('normal');
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; ticketCode?: string; message: string } | null>(null);

  const [myTickets, setMyTickets] = useState<SupportTicket[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [knownPassId, setKnownPassId] = useState('');
  const [copiedKnownPass, setCopiedKnownPass] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setResult(null);
    setKnownPassId('');
    setCopiedKnownPass(false);
    setTab(prefill?.tab || 'compose');
    setCategory(prefill?.category || 'other');
    setUrgency(prefill?.urgency || 'normal');
    setSubject(prefill?.subject || '');
    setMessage(prefill?.message || '');
    setTeamId(prefill?.teamId || '');

    if (isSupabaseConfigured && supabase) {
      void supabase.auth.getSession().then(({ data }) => {
        const user = data?.session?.user;
        if (user?.email) {
          setSignedInEmail(user.email);
          setEmail(user.email);
          const metaName =
            (user.user_metadata?.full_name as string) ||
            (user.user_metadata?.name as string) ||
            '';
          if (metaName) setName((prev) => prev || metaName);
          void fetchMyRegisteredTeamFromSupabase(false).then((teamRes) => {
            const foundId = teamRes.ok && teamRes.ticket?.teamId ? teamRes.ticket.teamId : teamRes.teamId || '';
            if (foundId) {
              setKnownPassId(foundId);
              setTeamId((prev) => prev || foundId);
            }
          });
        } else {
          setSignedInEmail('');
        }
      });
    }
  }, [isOpen, prefill]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  useEffect(() => {
    if (!isOpen || tab !== 'history' || !signedInEmail) return;
    setLoadingHistory(true);
    void fetchMySupportTickets()
      .then((res) => {
        if (res.ok) setMyTickets(res.tickets);
      })
      .finally(() => setLoadingHistory(false));
  }, [isOpen, tab, signedInEmail]);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSending(true);
    setResult(null);
    const res = await submitSupportTicket({
      name: name.trim() || 'Participant',
      email: (signedInEmail || email).trim().toLowerCase(),
      phone: phone.trim() || undefined,
      teamId: teamId.trim().toUpperCase() || undefined,
      category,
      urgency,
      subject: subject.trim(),
      message: message.trim(),
      pageContext: prefill?.pageContext || defaultPageContext,
    });
    setSending(false);
    setResult(res);
    if (res.ok) {
      setSubject('');
      setMessage('');
      if (signedInEmail) {
        void fetchMySupportTickets().then((h) => {
          if (h.ok) setMyTickets(h.tickets);
        });
      }
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[130] flex items-center justify-center bg-black/75 backdrop-blur-sm p-2.5 sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg rounded-2xl border border-cyan-500/35 bg-slate-950/95 shadow-2xl overflow-hidden max-h-[92dvh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="contact-admin-title"
      >
        {/* Header */}
        <div className="px-4 sm:px-5 py-3.5 sm:py-4 border-b border-white/10 flex items-center justify-between gap-3 bg-gradient-to-r from-cyan-950/40 via-slate-900 to-slate-900 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="p-2 rounded-xl bg-cyan-500/15 text-cyan-300 border border-cyan-500/30 shrink-0">
              <Mail className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3 id="contact-admin-title" className="text-sm font-bold text-white truncate">
                Contact Admin &amp; Issue Support
              </h3>
              <p className="text-[11px] text-slate-400 truncate">
                Sends a confirmation email straight to the Admin for quick reply
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-white/10 text-slate-400 hover:text-white cursor-pointer"
            aria-label="Close contact admin dialog"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Tabs */}
        <div className="px-4 sm:px-5 pt-2.5 flex items-center gap-2 border-b border-white/5 shrink-0">
          <button
            type="button"
            onClick={() => setTab('compose')}
            className={`px-3 py-2 text-xs font-semibold border-b-2 transition cursor-pointer inline-flex items-center gap-1.5 ${
              tab === 'compose'
                ? 'border-cyan-400 text-cyan-300'
                : 'border-transparent text-slate-400 hover:text-white'
            }`}
          >
            <MessageSquare className="w-3.5 h-3.5" />
            Send Message
          </button>
          <button
            type="button"
            onClick={() => setTab('history')}
            className={`px-3 py-2 text-xs font-semibold border-b-2 transition cursor-pointer inline-flex items-center gap-1.5 ${
              tab === 'history'
                ? 'border-cyan-400 text-cyan-300'
                : 'border-transparent text-slate-400 hover:text-white'
            }`}
          >
            <Inbox className="w-3.5 h-3.5" />
            My Replies{myTickets.length > 0 ? ` (${myTickets.length})` : ''}
          </button>
        </div>

        {/* Body */}
        <div className="p-4 sm:p-5 overflow-y-auto overscroll-contain space-y-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
          {tab === 'compose' ? (
            <>
              {knownPassId && (
                <div className="rounded-xl border border-emerald-500/40 bg-emerald-950/35 p-3.5 text-xs flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-emerald-300">
                      Your Entry Pass ID (Found Automatically)
                    </div>
                    <div className="font-mono font-bold text-sm text-white break-all mt-0.5">
                      {knownPassId}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard?.writeText(knownPassId);
                      setCopiedKnownPass(true);
                      setTimeout(() => setCopiedKnownPass(false), 1800);
                    }}
                    className="px-3 py-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/40 text-emerald-100 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer shrink-0"
                  >
                    {copiedKnownPass ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedKnownPass ? 'Copied' : 'Copy Pass ID'}</span>
                  </button>
                </div>
              )}

              {result && (
                <div
                  className={`rounded-xl border p-3.5 text-xs flex items-start gap-2.5 ${
                    result.ok
                      ? 'bg-emerald-950/40 border-emerald-500/40 text-emerald-200'
                      : 'bg-rose-950/40 border-rose-500/40 text-rose-200'
                  }`}
                >
                  {result.ok ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                  ) : (
                    <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                  )}
                  <div className="min-w-0">
                    <div className="font-semibold">
                      {result.ok ? 'Message Sent to Admin' : 'Could Not Send'}
                    </div>
                    <p className="mt-0.5 text-white/85 break-words">{result.message}</p>
                    {result.ok && result.ticketCode && (
                      <p className="mt-1.5 text-[11px] text-emerald-200/80 leading-relaxed">
                        Message Tracking Ref: <span className="font-mono text-white/90">{result.ticketCode}</span>{' '}
                        — this is <strong>not</strong> your Entry Pass ID. Real Pass IDs start with{' '}
                        <span className="font-mono text-white/90">SYN26-</span>.
                      </p>
                    )}
                  </div>
                </div>
              )}

              <form onSubmit={handleSubmit} className="space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-300 mb-1">
                      Your Name
                    </label>
                    <input
                      type="text"
                      required
                      maxLength={100}
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="Full name"
                      className="w-full px-3 py-2 rounded-xl bg-white/5 border border-white/10 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-cyan-400"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-300 mb-1">
                      Your Email (for reply)
                    </label>
                    <input
                      type="email"
                      required
                      readOnly={Boolean(signedInEmail)}
                      value={signedInEmail || email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="you@college.edu"
                      className={`w-full px-3 py-2 rounded-xl border text-sm text-white placeholder-slate-500 focus:outline-none ${
                        signedInEmail
                          ? 'bg-emerald-950/25 border-emerald-500/35 text-emerald-200 cursor-not-allowed'
                          : 'bg-white/5 border-white/10 focus:border-cyan-400'
                      }`}
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-300 mb-1">
                      Mobile Number (optional)
                    </label>
                    <input
                      type="tel"
                      maxLength={20}
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      placeholder="10-digit WhatsApp / mobile"
                      className="w-full px-3 py-2 rounded-xl bg-white/5 border border-white/10 text-xs font-mono text-white placeholder-slate-500 focus:outline-none focus:border-cyan-400"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-300 mb-1">
                      Pass ID (optional)
                    </label>
                    <input
                      type="text"
                      maxLength={32}
                      value={teamId}
                      onChange={(e) => setTeamId(e.target.value.toUpperCase())}
                      placeholder="SYN26-XXXX-XXXX"
                      className="w-full px-3 py-2 rounded-xl bg-white/5 border border-white/10 text-xs font-mono text-white placeholder-slate-500 uppercase focus:outline-none focus:border-cyan-400"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-300 mb-1">
                      Issue Type
                    </label>
                    <select
                      value={category}
                      onChange={(e) => setCategory(e.target.value as SupportTicketCategory)}
                      className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-white/10 text-xs text-white focus:outline-none focus:border-cyan-400"
                    >
                      {CATEGORY_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-300 mb-1">
                      Urgency
                    </label>
                    <select
                      value={urgency}
                      onChange={(e) => setUrgency(e.target.value as SupportTicketUrgency)}
                      className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-white/10 text-xs text-white focus:outline-none focus:border-cyan-400"
                    >
                      <option value="normal">Normal</option>
                      <option value="high">High (Blocking me)</option>
                      <option value="urgent">Urgent (Payment/Check-in)</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-slate-300 mb-1">
                    Subject
                  </label>
                  <input
                    type="text"
                    required
                    minLength={3}
                    maxLength={160}
                    value={subject}
                    onChange={(e) => setSubject(e.target.value)}
                    placeholder="Short summary of your issue or question"
                    className="w-full px-3 py-2 rounded-xl bg-white/5 border border-white/10 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-cyan-400"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-slate-300 mb-1">
                    Details
                  </label>
                  <textarea
                    required
                    minLength={5}
                    maxLength={4000}
                    rows={4}
                    value={message}
                    onChange={(e) => setMessage(e.target.value)}
                    placeholder="Describe what happened (include UTR reference or error message if relevant, never passwords)."
                    className="w-full px-3 py-2 rounded-xl bg-white/5 border border-white/10 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-cyan-400 resize-y"
                  />
                </div>

                <div className="flex flex-col-reverse sm:flex-row sm:items-center justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={onClose}
                    className="w-full sm:w-auto min-h-[42px] px-4 py-2 rounded-xl bg-white/5 hover:bg-white/10 text-xs font-semibold text-slate-300 cursor-pointer"
                  >
                    Close
                  </button>
                  <button
                    type="submit"
                    disabled={sending}
                    className="w-full sm:w-auto min-h-[42px] justify-center inline-flex items-center gap-2 px-5 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold text-xs transition disabled:opacity-50 cursor-pointer"
                  >
                    {sending ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Send className="w-3.5 h-3.5" />
                    )}
                    {sending ? 'Sending...' : 'Send to Admin'}
                  </button>
                </div>
              </form>
            </>
          ) : !signedInEmail ? (
            <div className="rounded-xl border border-white/10 bg-white/5 p-6 text-center text-xs text-slate-300">
              Sign in with Google on the Registration or Team Portal section to track replies on-site.
              Replies are also sent straight to the email address you submitted.
            </div>
          ) : loadingHistory ? (
            <div className="py-10 flex items-center justify-center gap-2 text-xs text-slate-400">
              <Loader2 className="w-4 h-4 animate-spin" />
              Loading your messages...
            </div>
          ) : myTickets.length === 0 ? (
            <div className="rounded-xl border border-white/10 bg-white/5 p-6 text-center text-xs text-slate-400">
              No messages sent yet with <strong className="text-slate-200">{signedInEmail}</strong>.
            </div>
          ) : (
            <div className="space-y-3">
              {myTickets.map((t) => (
                <div
                  key={t.id}
                  className="rounded-xl border border-white/10 bg-slate-900/70 p-4 space-y-2 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-[10px] font-mono text-slate-400">
                      Support Ref #{t.ticketCode} <span className="text-slate-500">(not Pass ID)</span>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase border ${
                        STATUS_BADGES[t.status] || STATUS_BADGES.open
                      }`}
                    >
                      {t.status.replace('_', ' ')}
                    </span>
                  </div>
                  <div className="text-sm font-semibold text-white">{t.subject}</div>
                  <p className="text-slate-300 whitespace-pre-wrap leading-relaxed">{t.message}</p>
                  {t.adminReply ? (
                    <div className="rounded-lg border border-emerald-500/35 bg-emerald-950/30 p-3 mt-2">
                      <div className="text-[10px] font-bold uppercase tracking-wider text-emerald-300 mb-1">
                        Admin Reply
                      </div>
                      <p className="text-emerald-100 whitespace-pre-wrap leading-relaxed">
                        {t.adminReply}
                      </p>
                    </div>
                  ) : (
                    <div className="flex items-center gap-1.5 text-[11px] text-amber-300/80 pt-1">
                      <Clock className="w-3 h-3" />
                      Waiting for admin reply (you will also get an email)
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
};
