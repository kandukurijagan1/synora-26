import React, { useMemo, useState } from 'react';
import {
  Users,
  Search,
  Download,
  Copy,
  Check,
  ExternalLink,
  Lock,
  Unlock,
  ChevronDown,
  ChevronUp,
  Building,
  Mail,
  Phone,
  FileText,
  CreditCard,
  CheckCircle2,
  Clock,
  Trash2,
  ShieldCheck,
  Ban,
  Send,
  Loader2,
} from 'lucide-react';
import { TeamTicket } from '../../types';

interface RegistrationsHubProps {
  teams: TeamTicket[];
  isMainAdmin: boolean;
  onOpenTeamDetails: (team: TeamTicket) => void;
  onOpenPass?: (teamId: string) => void;
  onToggleRegEditAccess: (team: TeamTicket) => Promise<void>;
  onDeleteTeam?: (team: TeamTicket) => void;
  onResendEmail?: (team: TeamTicket) => Promise<{ ok: boolean; message: string }>;
  onUpdatePaymentStatus?: (
    team: TeamTicket,
    status: 'pending' | 'verified' | 'rejected',
    note?: string
  ) => Promise<void>;
}

type RegFilter =
  | 'all'
  | 'internal'
  | 'external'
  | 'student'
  | 'faculty'
  | 'checked_in'
  | 'pending'
  | 'edit_open'
  | 'pay_pending'
  | 'pay_verified'
  | 'pay_rejected';
type RegSort = 'newest' | 'oldest' | 'teamName' | 'college' | 'teamSize';

function csvSafeCell(value: unknown): string {
  const raw = String(value ?? '');
  const neutralized = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${neutralized.replace(/"/g, '""')}"`;
}

function getMemberCount(team: TeamTicket): number {
  const coCount = Array.isArray(team.memberDetails) && team.memberDetails.length > 0
    ? team.memberDetails.length
    : Array.isArray(team.members)
      ? team.members.length
      : 0;
  return 1 + coCount;
}

export const RegistrationsHub: React.FC<RegistrationsHubProps> = ({
  teams,
  isMainAdmin,
  onOpenTeamDetails,
  onOpenPass,
  onToggleRegEditAccess,
  onDeleteTeam,
  onResendEmail,
  onUpdatePaymentStatus,
}) => {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<RegFilter>('all');
  const [sort, setSort] = useState<RegSort>('newest');
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [busyTeamId, setBusyTeamId] = useState<string | null>(null);
  const [resendingId, setResendingId] = useState<string | null>(null);
  const [resentOkId, setResentOkId] = useState<string | null>(null);
  const [visibleLimit, setVisibleLimit] = useState(75);

  const handleResendClick = async (team: TeamTicket) => {
    if (!onResendEmail) return;
    setResendingId(team.teamId);
    try {
      const res = await onResendEmail(team);
      if (res.ok) {
        setResentOkId(team.teamId);
        setTimeout(() => setResentOkId((cur) => (cur === team.teamId ? null : cur)), 3000);
      } else {
        alert(`Resend failed: ${res.message}`);
      }
    } finally {
      setResendingId(null);
    }
  };

  const stats = useMemo(() => {
    let totalDelegates = 0;
    let internal = 0;
    let external = 0;
    let checkedIn = 0;
    let editOpen = 0;
    let totalFees = 0;
    let payPending = 0;
    let payVerified = 0;
    let payRejected = 0;

    for (const t of teams) {
      totalDelegates += getMemberCount(t);
      if (t.collegeType === 'internal') internal += 1;
      else external += 1;
      if (t.checkedIn) checkedIn += 1;
      if (t.registrationEditUnlocked) editOpen += 1;
      if (t.collegeType !== 'internal') {
        totalFees += Number(t.totalFee ?? 0) || 0;
      }
      const pStatus = t.collegeType === 'internal' ? 'verified' : t.paymentStatus || 'pending';
      if (pStatus === 'verified') payVerified += 1;
      else if (pStatus === 'rejected') payRejected += 1;
      else payPending += 1;
    }

    return {
      totalTeams: teams.length,
      totalDelegates,
      internal,
      external,
      checkedIn,
      pending: Math.max(0, teams.length - checkedIn),
      editOpen,
      totalFees,
      payPending,
      payVerified,
      payRejected,
    };
  }, [teams]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = teams.filter((t) => {
      if (filter === 'internal' && t.collegeType !== 'internal') return false;
      if (filter === 'external' && t.collegeType === 'internal') return false;
      if (filter === 'student' && t.participantCategory === 'faculty') return false;
      if (filter === 'faculty' && t.participantCategory !== 'faculty') return false;
      if (filter === 'checked_in' && !t.checkedIn) return false;
      if (filter === 'pending' && t.checkedIn) return false;
      if (filter === 'edit_open' && !t.registrationEditUnlocked) return false;
      const pStatus = t.collegeType === 'internal' ? 'verified' : t.paymentStatus || 'pending';
      if (filter === 'pay_pending' && pStatus !== 'pending') return false;
      if (filter === 'pay_verified' && pStatus !== 'verified') return false;
      if (filter === 'pay_rejected' && pStatus !== 'rejected') return false;

      if (!q) return true;
      const memberBlob = [
        ...(Array.isArray(t.members) ? t.members : []),
        ...(Array.isArray(t.memberDetails)
          ? t.memberDetails.flatMap((m) => [m.name, m.email, m.phone, m.designation])
          : []),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();

      return (
        (t.teamId || '').toLowerCase().includes(q) ||
        (t.teamName || '').toLowerCase().includes(q) ||
        (t.college || '').toLowerCase().includes(q) ||
        (t.leaderName || '').toLowerCase().includes(q) ||
        (t.leaderEmail || '').toLowerCase().includes(q) ||
        (t.leaderPhone || '').toLowerCase().includes(q) ||
        (t.txnId || '').toLowerCase().includes(q) ||
        (t.internalRegNo || '').toLowerCase().includes(q) ||
        memberBlob.includes(q)
      );
    });

    list.sort((a, b) => {
      if (sort === 'teamName') return (a.teamName || '').localeCompare(b.teamName || '');
      if (sort === 'college') return (a.college || '').localeCompare(b.college || '');
      if (sort === 'teamSize') return getMemberCount(b) - getMemberCount(a);
      const timeA = a.registeredAt ? new Date(a.registeredAt).getTime() || 0 : 0;
      const timeB = b.registeredAt ? new Date(b.registeredAt).getTime() || 0 : 0;
      return sort === 'oldest' ? timeA - timeB : timeB - timeA;
    });

    return list;
  }, [teams, search, filter, sort]);

  const handleExportCsv = () => {
    const header = [
      'Pass ID',
      'Team Name',
      'College',
      'College Type',
      'Category',
      'Delegates',
      'Leader Name',
      'Leader Email',
      'Leader Phone',
      'Leader Designation',
      'Co-Delegates',
      'Fee (INR)',
      'Payment Status',
      'Payment Note',
      'Txn / Reg No',
      'Attendance',
      'Problem Statement',
      'Registration Lock',
      'Registered At',
    ];
    const rows = filtered.map((t) => {
      const membersStr =
        Array.isArray(t.memberDetails) && t.memberDetails.length > 0
          ? t.memberDetails
              .map((m) => [m.name, m.email, m.phone].filter(Boolean).join(' / '))
              .join('; ')
          : Array.isArray(t.members)
            ? t.members.join('; ')
            : '';
      return [
        t.teamId,
        t.teamName,
        t.college,
        t.collegeType || 'external',
        t.participantCategory || 'student',
        getMemberCount(t),
        t.leaderName,
        t.leaderEmail,
        t.leaderPhone || '',
        t.leaderDesignation || '',
        membersStr,
        t.collegeType === 'internal' ? 0 : t.totalFee ?? 0,
        t.collegeType === 'internal' ? 'verified' : t.paymentStatus || 'pending',
        t.paymentNote || '',
        t.collegeType === 'internal' ? t.internalRegNo || '' : t.txnId || '',
        t.checkedIn ? 'Checked In' : 'Pending',
        t.problemStatement || '',
        t.registrationEditUnlocked ? 'Edit Unlocked' : 'Locked',
        t.registeredAt || '',
      ]
        .map(csvSafeCell)
        .join(',');
    });

    const csv = [header.map(csvSafeCell).join(','), ...rows].join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `registrations-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleToggleEdit = async (team: TeamTicket) => {
    setBusyTeamId(team.teamId);
    try {
      await onToggleRegEditAccess(team);
    } finally {
      setBusyTeamId(null);
    }
  };

  const handlePaymentAction = async (
    team: TeamTicket,
    status: 'pending' | 'verified' | 'rejected'
  ) => {
    if (!onUpdatePaymentStatus) return;
    let note: string | undefined;
    if (status === 'rejected') {
      const entered = window.prompt(
        `Reason for rejecting payment of "${team.teamName}" (${team.teamId}):`,
        team.paymentNote || 'UTR could not be matched in bank statement'
      );
      if (entered === null) return;
      note = entered.trim() || undefined;
    }
    setBusyTeamId(team.teamId);
    try {
      await onUpdatePaymentStatus(team, status, note);
    } finally {
      setBusyTeamId(null);
    }
  };

  const filterChips: Array<{ id: RegFilter; label: string }> = [
    { id: 'all', label: `All (${stats.totalTeams})` },
    { id: 'pay_pending', label: `Pay Pending (${stats.payPending})` },
    { id: 'pay_verified', label: `Pay Verified (${stats.payVerified})` },
    { id: 'pay_rejected', label: `Pay Rejected (${stats.payRejected})` },
    { id: 'internal', label: `SIMATS (${stats.internal})` },
    { id: 'external', label: `External (${stats.external})` },
    { id: 'student', label: 'Students' },
    { id: 'faculty', label: 'Faculty' },
    { id: 'checked_in', label: `Checked In (${stats.checkedIn})` },
    { id: 'pending', label: `Pending (${stats.pending})` },
    { id: 'edit_open', label: `Edit Open (${stats.editOpen})` },
  ];

  return (
    <div className="p-4 sm:p-5 space-y-4">
      {/* Summary KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <div className="p-3.5 rounded-xl bg-stone-950/70 border border-cyan-500/30">
          <div className="text-[10px] uppercase tracking-wider text-stone-400 font-semibold">Registered Teams</div>
          <div className="text-2xl font-black text-cyan-300 mt-0.5">{stats.totalTeams}</div>
          <div className="text-[11px] text-stone-400">{stats.totalDelegates} total delegates</div>
        </div>
        <div className="p-3.5 rounded-xl bg-stone-950/70 border border-orange-500/30">
          <div className="text-[10px] uppercase tracking-wider text-stone-400 font-semibold">SIMATS / External</div>
          <div className="text-2xl font-black text-orange-300 mt-0.5">
            {stats.internal} <span className="text-stone-500 text-base">/</span> {stats.external}
          </div>
          <div className="text-[11px] text-stone-400">Internal free vs external paid</div>
        </div>
        <div className="p-3.5 rounded-xl bg-stone-950/70 border border-emerald-500/30">
          <div className="text-[10px] uppercase tracking-wider text-stone-400 font-semibold">Check-In Status</div>
          <div className="text-2xl font-black text-emerald-300 mt-0.5">
            {stats.checkedIn} <span className="text-stone-500 text-base">/</span> {stats.totalTeams}
          </div>
          <div className="text-[11px] text-stone-400">{stats.pending} awaiting arrival</div>
        </div>
        <div className="p-3.5 rounded-xl bg-stone-950/70 border border-amber-500/30">
          <div className="text-[10px] uppercase tracking-wider text-stone-400 font-semibold">Edit Lock Status</div>
          <div className="text-2xl font-black text-amber-300 mt-0.5">{stats.editOpen}</div>
          <div className="text-[11px] text-stone-400">
            {stats.totalTeams - stats.editOpen} locked · {stats.editOpen} unlocked
          </div>
        </div>
        <div className="p-3.5 rounded-xl bg-stone-950/70 border border-rose-500/30 col-span-2 lg:col-span-1">
          <div className="text-[10px] uppercase tracking-wider text-stone-400 font-semibold">Recorded External Fees</div>
          <div className="text-2xl font-black text-white mt-0.5">₹{stats.totalFees.toLocaleString('en-IN')}</div>
          <div className="text-[11px] text-stone-400">Sum of external teams</div>
        </div>
      </div>

      {/* Search, Filter & Export Toolbar */}
      <div className="p-3.5 rounded-xl bg-stone-950/60 border border-stone-800 space-y-3">
        <div className="flex flex-col md:flex-row md:items-center gap-2.5">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-stone-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search team name, Pass ID, leader, member, college, phone, UTR..."
              className="w-full pl-9 pr-3 py-2 rounded-lg bg-stone-900 border border-stone-700 text-xs text-white placeholder-stone-500 focus:outline-none focus:border-cyan-400"
            />
          </div>
          <select
            value={sort}
            onChange={(e) => setSort(e.target.value as RegSort)}
            className="px-3 py-2 rounded-lg bg-stone-900 border border-stone-700 text-xs text-white"
          >
            <option value="newest">Newest First</option>
            <option value="oldest">Oldest First</option>
            <option value="teamName">Team Name (A–Z)</option>
            <option value="college">College (A–Z)</option>
            <option value="teamSize">Largest Team First</option>
          </select>
          <button
            type="button"
            onClick={handleExportCsv}
            className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 border border-emerald-500/40 text-xs font-semibold cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export CSV ({filtered.length})</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {filterChips.map((chip) => (
            <button
              key={chip.id}
              type="button"
              onClick={() => setFilter(chip.id)}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition cursor-pointer ${
                filter === chip.id
                  ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-400/50'
                  : 'bg-stone-900 text-stone-400 hover:text-white border border-stone-800'
              }`}
            >
              {chip.label}
            </button>
          ))}
        </div>
      </div>

      {/* Registrations Cards List */}
      <div className="space-y-2.5">
        {filtered.slice(0, visibleLimit).map((team) => {
          const isExpanded = Boolean(expandedIds[team.teamId]);
          const membersCount = getMemberCount(team);
          const hasMemberDetails = Array.isArray(team.memberDetails) && team.memberDetails.length > 0;
          const memberNames = Array.isArray(team.members) ? team.members : [];

          return (
            <div
              key={team.teamId}
              className="rounded-xl bg-stone-950/75 border border-stone-800 hover:border-cyan-500/35 transition overflow-hidden"
            >
              <div className="p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono font-bold text-xs px-2 py-0.5 rounded bg-orange-500/15 text-orange-300 border border-orange-500/30">
                      {team.teamId}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard.writeText(team.teamId);
                        setCopiedId(team.teamId);
                        setTimeout(() => setCopiedId(null), 1500);
                      }}
                      className="text-stone-400 hover:text-white cursor-pointer"
                      title="Copy Pass ID"
                    >
                      {copiedId === team.teamId ? (
                        <Check className="w-3.5 h-3.5 text-emerald-400" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                    </button>
                    <span className="font-bold text-sm text-white truncate">{team.teamName}</span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                        team.collegeType === 'internal'
                          ? 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30'
                          : 'bg-purple-500/15 text-purple-300 border-purple-500/30'
                      }`}
                    >
                      {team.collegeType === 'internal' ? 'SIMATS' : 'EXTERNAL'}
                    </span>
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-stone-800 text-stone-300 uppercase">
                      {team.participantCategory || 'student'} · {membersCount} pax
                    </span>
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                        team.checkedIn
                          ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                          : 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                      }`}
                    >
                      {team.checkedIn ? <CheckCircle2 className="w-2.5 h-2.5" /> : <Clock className="w-2.5 h-2.5" />}
                      {team.checkedIn ? 'Checked In' : 'Pending'}
                    </span>
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                        team.registrationEditUnlocked
                          ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                          : 'bg-stone-800/80 text-stone-400 border-stone-700'
                      }`}
                    >
                      {team.registrationEditUnlocked ? <Unlock className="w-2.5 h-2.5" /> : <Lock className="w-2.5 h-2.5" />}
                      {team.registrationEditUnlocked ? 'Edit Open' : 'Locked'}
                    </span>
                    {team.collegeType !== 'internal' && (
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                          team.paymentStatus === 'verified'
                            ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                            : team.paymentStatus === 'rejected'
                              ? 'bg-rose-500/20 text-rose-200 border-rose-500/45'
                              : 'bg-amber-500/15 text-amber-200 border-amber-500/35'
                        }`}
                        title={team.paymentNote || undefined}
                      >
                        {team.paymentStatus === 'verified'
                          ? 'Pay Verified ✓'
                          : team.paymentStatus === 'rejected'
                            ? 'Pay Rejected · Hold'
                            : 'Pay Pending'}
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-stone-300">
                    <span className="inline-flex items-center gap-1 text-stone-400">
                      <Building className="w-3 h-3" /> {team.college}
                    </span>
                    <span className="inline-flex items-center gap-1 text-white font-medium">
                      <Users className="w-3 h-3 text-orange-400" /> {team.leaderName}
                    </span>
                    <span className="inline-flex items-center gap-1 font-mono text-cyan-300">
                      <Mail className="w-3 h-3" /> {team.leaderEmail}
                    </span>
                    {team.leaderPhone && (
                      <span className="inline-flex items-center gap-1 font-mono text-stone-300">
                        <Phone className="w-3 h-3 text-amber-400" /> {team.leaderPhone}
                      </span>
                    )}
                    <span className="inline-flex items-center gap-1 text-amber-300 font-semibold">
                      <CreditCard className="w-3 h-3" />
                      {team.collegeType === 'internal' ? '₹0 (Free)' : `₹${team.totalFee ?? 0}`}
                      {team.collegeType !== 'internal' && Number(team.addonFeeAmount || 0) > 0 && (
                        <span className="px-1.5 py-0.5 rounded bg-cyan-500/20 text-cyan-200 border border-cyan-500/35 text-[10px]">
                          +₹{team.addonFeeAmount} Add-on
                        </span>
                      )}
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {onUpdatePaymentStatus && team.collegeType !== 'internal' && (
                    <>
                      {team.paymentStatus !== 'verified' && (
                        <button
                          type="button"
                          disabled={busyTeamId === team.teamId}
                          onClick={() => void handlePaymentAction(team, 'verified')}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border text-[11px] font-semibold cursor-pointer disabled:opacity-50 bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 border-emerald-500/35"
                          title="Mark payment verified"
                        >
                          <ShieldCheck className="w-3 h-3" />
                          Verify
                        </button>
                      )}
                      {team.paymentStatus !== 'rejected' && (
                        <button
                          type="button"
                          disabled={busyTeamId === team.teamId}
                          onClick={() => void handlePaymentAction(team, 'rejected')}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border text-[11px] font-semibold cursor-pointer disabled:opacity-50 bg-rose-500/15 hover:bg-rose-500/25 text-rose-200 border-rose-500/35"
                          title="Reject payment & place Digital Pass on hold"
                        >
                          <Ban className="w-3 h-3" />
                          Reject
                        </button>
                      )}
                    </>
                  )}
                  {isMainAdmin && (
                    <button
                      type="button"
                      disabled={busyTeamId === team.teamId}
                      onClick={() => void handleToggleEdit(team)}
                      className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border text-[11px] font-semibold cursor-pointer disabled:opacity-50 ${
                        team.registrationEditUnlocked
                          ? 'bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border-rose-500/35'
                          : 'bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-300 border-cyan-500/35'
                      }`}
                    >
                      {team.registrationEditUnlocked ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
                      {team.registrationEditUnlocked ? 'Lock Edit' : 'Allow Edit'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      setExpandedIds((prev) => ({ ...prev, [team.teamId]: !prev[team.teamId] }))
                    }
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-stone-800 hover:bg-stone-700 text-stone-200 text-[11px] font-semibold cursor-pointer"
                  >
                    {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                    <span>{isExpanded ? 'Hide' : 'Team'}</span>
                  </button>
                  {onResendEmail && (
                    <button
                      type="button"
                      disabled={resendingId === team.teamId}
                      onClick={() => void handleResendClick(team)}
                      className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border text-[11px] font-semibold cursor-pointer disabled:opacity-50 ${
                        resentOkId === team.teamId
                          ? 'bg-emerald-500/20 text-emerald-200 border-emerald-500/40'
                          : 'bg-sky-500/15 hover:bg-sky-500/25 text-sky-200 border-sky-500/35'
                      }`}
                      title={`Resend official confirmation email to ${team.leaderEmail}`}
                    >
                      {resendingId === team.teamId ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : resentOkId === team.teamId ? (
                        <Check className="w-3 h-3" />
                      ) : (
                        <Send className="w-3 h-3" />
                      )}
                      <span>
                        {resendingId === team.teamId
                          ? 'Sending...'
                          : resentOkId === team.teamId
                            ? 'Sent!'
                            : 'Resend Mail'}
                      </span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onOpenTeamDetails(team)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-orange-500/20 hover:bg-orange-500/30 text-orange-200 border border-orange-500/40 text-[11px] font-semibold cursor-pointer"
                  >
                    <FileText className="w-3 h-3" />
                    <span>Details</span>
                  </button>
                  {onOpenPass && (
                    <button
                      type="button"
                      onClick={() => onOpenPass(team.teamId)}
                      className="p-1.5 rounded-lg bg-stone-800 hover:bg-stone-700 text-stone-300 hover:text-white cursor-pointer"
                      title="Open Digital Pass"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                    </button>
                  )}
                  {isMainAdmin && onDeleteTeam && (
                    <button
                      type="button"
                      onClick={() => onDeleteTeam(team)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-rose-600/20 hover:bg-rose-600/35 text-rose-300 border border-rose-500/40 text-[11px] font-semibold cursor-pointer"
                      title="Permanently delete registration"
                    >
                      <Trash2 className="w-3 h-3" />
                      <span>Delete</span>
                    </button>
                  )}
                </div>
              </div>

              {isExpanded && (
                <div className="px-4 pb-4 pt-2 border-t border-stone-800 bg-black/25 grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                  <div className="space-y-1.5">
                    <div className="text-[10px] uppercase font-bold tracking-wider text-cyan-300">
                      Co-Delegates / Members
                    </div>
                    {hasMemberDetails ? (
                      <div className="space-y-1">
                        {team.memberDetails!.map((m, i) => (
                          <div key={i} className="px-2.5 py-1.5 rounded-lg bg-stone-900 border border-stone-800">
                            <span className="font-semibold text-white">Member {i + 2}: {m.name}</span>
                            {m.email && <span className="text-stone-400 font-mono ml-2">{m.email}</span>}
                            {m.phone && <span className="text-stone-400 font-mono ml-2">· {m.phone}</span>}
                            {m.designation && <div className="text-[11px] text-stone-500">{m.designation}</div>}
                          </div>
                        ))}
                      </div>
                    ) : memberNames.length > 0 ? (
                      <div className="flex flex-wrap gap-1.5">
                        {memberNames.map((n, i) => (
                          <span key={i} className="px-2.5 py-1 rounded bg-stone-900 border border-stone-800 text-stone-200">
                            Member {i + 2}: {n}
                          </span>
                        ))}
                      </div>
                    ) : (
                      <div className="text-stone-500 italic">No co-delegates listed.</div>
                    )}
                  </div>
                  <div className="space-y-1.5">
                    <div className="text-[10px] uppercase font-bold tracking-wider text-orange-300">
                      Registration &amp; Status Metadata
                    </div>
                    <div className="p-2.5 rounded-lg bg-stone-900 border border-stone-800 space-y-1 text-stone-300">
                      <div>
                        <span className="text-stone-500">Registered:</span>{' '}
                        {team.registeredAt ? new Date(team.registeredAt).toLocaleString() : '—'}
                      </div>
                      <div>
                        <span className="text-stone-500">Ref / UTR:</span>{' '}
                        <span className="font-mono text-orange-300">
                          {team.collegeType === 'internal' ? team.internalRegNo || 'SIMATS Verified' : team.txnId || '—'}
                        </span>
                        {team.addonTxnId && (
                          <span className="font-mono text-cyan-300 ml-2">
                            (Add-on: {team.addonTxnId})
                          </span>
                        )}
                      </div>
                      <div>
                        <span className="text-stone-500">Problem Statement:</span>{' '}
                        <span className="text-white">{team.problemStatement || 'Not selected yet'}</span>
                      </div>
                      <div>
                        <span className="text-stone-500">Certificate:</span>{' '}
                        <span className="uppercase text-cyan-300">{team.certificateStatus || 'pending'}</span>
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>
          );
        })}

        {filtered.length > visibleLimit && (
          <div className="pt-1 text-center">
            <button
              type="button"
              onClick={() => setVisibleLimit((n) => n + 75)}
              className="px-4 py-2 rounded-lg bg-stone-900 hover:bg-stone-800 text-cyan-300 border border-stone-700 text-xs font-semibold cursor-pointer"
            >
              Show more ({filtered.length - visibleLimit} remaining of {filtered.length})
            </button>
          </div>
        )}

        {filtered.length === 0 && (
          <div className="py-12 text-center rounded-xl bg-stone-950/50 border border-stone-800 text-stone-400 text-xs">
            No registered teams match your current search or filter.
          </div>
        )}
      </div>
    </div>
  );
};
