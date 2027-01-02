import React, { useEffect, useMemo, useState } from 'react';
import {
  Award,
  Download,
  CheckCircle2,
  Send,
  Eye,
  X,
  Search,
  Lock,
  MailCheck,
  Trophy,
  Database,
  HardDrive,
  RefreshCw,
} from 'lucide-react';
import {
  downloadBlobCrossPlatform,
  downloadDataUrlCrossPlatform,
} from '../../utils/nativeApp';
import { TeamTicket } from '../../types';
import {
  JudgeScore,
  JudgeScoreEntry,
  batchIssueCertificatesInSupabase,
  fetchAllMultiJudgeScores,
  fetchJudgeScores,
  getLocalReleasedMap,
  issueCertificateInSupabase,
  subscribeToScoresRealtime,
} from '../../services/supabaseApi';
import {
  SystemUsageStats,
  dispatchCertificateEmailViaEdge,
  fetchEventConfig,
  fetchFeedbackSubmittedTeamIds,
  fetchSystemUsageStats,
  getLocalEmailedMap,
} from '../../services/platformService';
import {
  buildTeamCertificatesZip,
  buildTeamCertificatesZipAttachment,
  canvasToPdfBlob,
  preloadCertificateTemplate,
  renderCertificateCanvas,
} from '../../utils/certificateGenerator';

interface CertificateHubProps {
  teams: TeamTicket[];
  adminKey: string;
  canBulkMail?: boolean;
  onUpdateTeamCertificateStatus?: (teamId: string, issued: boolean) => void;
}

const DAILY_MAIL_QUOTA_KEY = 'synora_daily_mail_quota_v1';
const COLLEGE_DAILY_MAIL_LIMIT = 1500;

function formatBytes(bytes: number): string {
  const b = Math.max(0, Number(bytes) || 0);
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  if (b < 1024 * 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(1)} MB`;
  return `${(b / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function getTodayStamp(): string {
  return new Date().toISOString().slice(0, 10);
}

function readStoredMailQuota(): number | null {
  try {
    const raw = localStorage.getItem(DAILY_MAIL_QUOTA_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && parsed.date === getTodayStamp() && typeof parsed.remaining === 'number') {
      return parsed.remaining;
    }
  } catch {}
  return null;
}

function saveStoredMailQuota(remaining: number): void {
  try {
    localStorage.setItem(
      DAILY_MAIL_QUOTA_KEY,
      JSON.stringify({ date: getTodayStamp(), remaining: Math.max(0, Math.round(remaining)) })
    );
  } catch {}
}

function meterBarClass(pct: number): string {
  if (pct >= 85) return 'bg-rose-400';
  if (pct >= 60) return 'bg-amber-400';
  return 'bg-emerald-400';
}

export const CertificateHub: React.FC<CertificateHubProps> = ({
  teams,
  adminKey: _adminKey,
  canBulkMail = true,
  onUpdateTeamCertificateStatus,
}) => {
  const [scoresMap, setScoresMap] = useState<Record<string, JudgeScore>>({});
  const [multiScores, setMultiScores] = useState<JudgeScoreEntry[]>([]);
  const [autoStampWinners, setAutoStampWinners] = useState(true);
  const [allowIneligible, setAllowIneligible] = useState(false);
  const [confirmBulkAction, setConfirmBulkAction] = useState<null | {
    title: string;
    description: string;
    confirmLabel: string;
    run: () => Promise<void>;
  }>(null);
  const [releasingAll, setReleasingAll] = useState(false);
  const [mailingAll, setMailingAll] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [filterMode, setFilterMode] = useState<
    'all' | 'qualified' | 'released' | 'sent' | 'unsent' | 'feedback_pending' | 'ineligible'
  >('all');
  const [feedbackRequired, setFeedbackRequired] = useState(false);
  const [feedbackIds, setFeedbackIds] = useState<Set<string>>(() => new Set());
  const [search, setSearch] = useState('');
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewTitle, setPreviewTitle] = useState('');
  const [previewCanvas, setPreviewCanvas] = useState<HTMLCanvasElement | null>(null);
  const [previewFileBase, setPreviewFileBase] = useState('certificate');
  const [batchLimit, setBatchLimit] = useState(500);
  const [templateUrl, setTemplateUrl] = useState('./certificate-template.png');
  const [eventName, setEventName] = useState("SYNORA");
  const [emailedMap, setEmailedMap] = useState<Record<string, string>>(() => getLocalEmailedMap());
  const [failedMsgMap, setFailedMsgMap] = useState<Record<string, string>>({});
  const [batchProgress, setBatchProgress] = useState<{
    done: number;
    total: number;
    sent: number;
    failed: number;
    startedAt: number;
    remainingQuota?: number;
  } | null>(null);
  const [failedQueue, setFailedQueue] = useState<TeamTicket[]>([]);
  const [releasedAllFlag, setReleasedAllFlag] = useState(
    localStorage.getItem('synora_certificates_released_all') === 'true'
  );
  const [usageStats, setUsageStats] = useState<SystemUsageStats | null>(null);
  const [usageLoading, setUsageLoading] = useState(false);
  const [exactEmailsLeft, setExactEmailsLeft] = useState<number | null>(() => readStoredMailQuota());
  const [visibleRowLimit, setVisibleRowLimit] = useState(75);

  const loadUsageStats = async (forceRefresh = false) => {
    setUsageLoading(true);
    const res = await fetchSystemUsageStats(forceRefresh);
    setUsageLoading(false);
    if (res.ok) setUsageStats(res);
  };

  useEffect(() => {
    preloadCertificateTemplate('./certificate-template.png');
    void fetchEventConfig().then((cfg) => {
      if (cfg.certificateTemplateUrl) {
        setTemplateUrl(cfg.certificateTemplateUrl);
        preloadCertificateTemplate(cfg.certificateTemplateUrl);
      }
      if (cfg.eventName) setEventName(cfg.eventName);
      setFeedbackRequired(Boolean(cfg.feedbackRequiredForCertificates));
    });
    void fetchFeedbackSubmittedTeamIds().then(setFeedbackIds);
    void loadUsageStats(false);
  }, []);

  useEffect(() => {
    let scoreReloadTimer: number | undefined;
    const loadScores = () => {
      fetchAllMultiJudgeScores()
        .then((multi) => {
          setMultiScores(multi);
          const grouped: Record<string, JudgeScoreEntry[]> = {};
          multi.forEach((entry) => {
            if (!grouped[entry.teamId]) grouped[entry.teamId] = [];
            grouped[entry.teamId].push(entry);
          });
          const derived: Record<string, JudgeScore> = {};
          Object.entries(grouped).forEach(([teamId, rows]) => {
            const avg = (k: 'innovation' | 'execution' | 'presentation' | 'impact') =>
              Math.round((rows.reduce((s, r) => s + r[k], 0) / rows.length) * 10) / 10;
            const innov = avg('innovation');
            const exec = avg('execution');
            const pitch = avg('presentation');
            const impact = avg('impact');
            derived[teamId] = {
              teamId,
              innovation: innov,
              execution: exec,
              presentation: pitch,
              impact,
              totalScore: Math.round((innov + exec + pitch + impact) * 10) / 10,
              judgeEmail: `${rows.length} Judge(s)`,
              locked: rows.every((r) => r.locked),
            };
          });
          setScoresMap(derived);
        })
        .catch(() => {
          fetchJudgeScores().then((list) => {
            const map: Record<string, JudgeScore> = {};
            list.forEach((s) => {
              map[s.teamId] = s;
            });
            setScoresMap(map);
          });
        });
    };
    loadScores();
    const unsub = subscribeToScoresRealtime((updated) => {
      setScoresMap((prev) => ({ ...prev, [updated.teamId]: updated }));
      if (scoreReloadTimer !== undefined) window.clearTimeout(scoreReloadTimer);
      scoreReloadTimer = window.setTimeout(() => {
        if (!document.hidden) loadScores();
      }, 1500);
    });
    return () => {
      unsub();
      if (scoreReloadTimer !== undefined) window.clearTimeout(scoreReloadTimer);
    };
  }, []);

  const topRankMap = useMemo(() => {
    const avgScores: Array<{ teamId: string; avg: number }> = [];
    if (multiScores.length > 0) {
      const grouped: Record<string, number[]> = {};
      multiScores.forEach((entry) => {
        if (!grouped[entry.teamId]) grouped[entry.teamId] = [];
        grouped[entry.teamId].push(entry.totalScore);
      });
      Object.entries(grouped).forEach(([teamId, vals]) => {
        const avg = vals.reduce((s, v) => s + v, 0) / vals.length;
        avgScores.push({ teamId, avg });
      });
    } else {
      Object.values(scoresMap).forEach((s) => {
        avgScores.push({ teamId: s.teamId, avg: s.totalScore });
      });
    }

    const eligibleIds = new Set(
      teams.filter((t) => Boolean(t.checkedIn && t.problemStatementLocked)).map((t) => t.teamId)
    );
    const ranked = avgScores
      .filter((r) => eligibleIds.has(r.teamId) && r.avg > 0)
      .sort((a, b) => b.avg - a.avg);

    const labels: Record<string, { rank: number; label: string; avg: number }> = {};
    const names = [
      'WINNER — 1ST PLACE',
      'RUNNER-UP — 2ND PLACE',
      'SECOND RUNNER-UP — 3RD PLACE',
    ];
    ranked.slice(0, 3).forEach((item, idx) => {
      labels[item.teamId] = {
        rank: idx + 1,
        label: names[idx],
        avg: Math.round(item.avg * 10) / 10,
      };
    });
    return labels;
  }, [multiScores, scoresMap, teams]);

  const getRankLabel = (teamId: string): string | undefined =>
    autoStampWinners ? topRankMap[teamId]?.label : undefined;

  const getMailSentAt = (t: TeamTicket): string | undefined =>
    t.certificateEmailedAt || emailedMap[String(t?.teamId || '').toUpperCase()];

  const hasSubmittedFeedback = (teamId?: string): boolean =>
    feedbackIds.has(String(teamId || '').toUpperCase());

  // Organizer-only: verified-paid external teams qualify for participation certificates
  // even without locking PS / completing all judging rounds (never winner rankings!).
  const isExternalPaidEligible = (t: TeamTicket): boolean =>
    String(t.collegeType || '').trim().toLowerCase() === 'external' &&
    Boolean(t.checkedIn) &&
    String(t.paymentStatus || '').trim().toLowerCase() === 'verified' &&
    Number(t.totalFee || 0) > 0 &&
    Boolean(String(t.txnId || '').trim());

  const isStandardCompleted = (t: TeamTicket): boolean =>
    Boolean(t.checkedIn && t.problemStatementLocked && (scoresMap[t.teamId] || topRankMap[t.teamId]));

  const isTeamQualified = (t: TeamTicket) =>
    Boolean(
      (isStandardCompleted(t) || isExternalPaidEligible(t)) &&
        (!feedbackRequired || hasSubmittedFeedback(t.teamId))
    );

  const filteredTeams = useMemo(() => {
    const localReleased = getLocalReleasedMap();
    const q = search.trim().toLowerCase();
    return teams.filter((t) => {
      const qualified = isTeamQualified(t);
      const isIssued =
        qualified &&
        (t.certificateStatus === 'issued' ||
          Boolean(localReleased[String(t?.teamId || '').toUpperCase()]) ||
          releasedAllFlag);
      const sentAt = getMailSentAt(t);
      if (filterMode === 'qualified' && !qualified) return false;
      if (filterMode === 'released' && !isIssued) return false;
      if (filterMode === 'sent' && !sentAt) return false;
      if (filterMode === 'unsent' && (!qualified || Boolean(sentAt))) return false;
      if (filterMode === 'feedback_pending' && (!t.checkedIn || hasSubmittedFeedback(t.teamId))) return false;
      if (filterMode === 'ineligible' && qualified) return false;
      if (!q) return true;
      return (
        String(t.teamName || '').toLowerCase().includes(q) ||
        String(t.teamId || '').toLowerCase().includes(q) ||
        String(t.leaderName || '').toLowerCase().includes(q) ||
        String(t.leaderEmail || '').toLowerCase().includes(q)
      );
    });
  }, [teams, filterMode, search, releasedAllFlag, scoresMap, topRankMap, emailedMap, feedbackIds, feedbackRequired]);

  const mailSentCount = useMemo(
    () => teams.filter((t) => Boolean(getMailSentAt(t))).length,
    [teams, emailedMap]
  );

  const qualifiedCount = useMemo(
    () => teams.filter((t) => isTeamQualified(t)).length,
    [teams, scoresMap, topRankMap, feedbackIds, feedbackRequired]
  );

  const releasedCount = useMemo(() => {
    const localReleased = getLocalReleasedMap();
    return teams.filter(
      (t) =>
        isTeamQualified(t) &&
        (t.certificateStatus === 'issued' ||
          Boolean(localReleased[String(t?.teamId || '').toUpperCase()]) ||
          releasedAllFlag)
    ).length;
  }, [teams, releasedAllFlag, scoresMap, topRankMap, feedbackIds, feedbackRequired]);

  const handleReleaseQualified = async () => {
    const targets = teams.filter((t) => isTeamQualified(t));
    if (targets.length === 0) {
      setStatusMsg(
        feedbackRequired
          ? 'No teams qualify yet. A team must complete Attendance Check-In + Problem Statement Lock + Judge Evaluation + Event Feedback first.'
          : 'No teams qualify yet. A team must complete Attendance Check-In + Problem Statement Lock + Judge Evaluation first.'
      );
      return;
    }
    setReleasingAll(true);
    setStatusMsg(null);
    const relRes = await batchIssueCertificatesInSupabase(
      targets.map((t) => t.teamId),
      true
    );
    setReleasingAll(false);
    if (!relRes.ok) {
      setStatusMsg(`Release failed in Supabase: ${relRes.message || 'Please retry.'}`);
      return;
    }
    targets.forEach((t) => onUpdateTeamCertificateStatus?.(t.teamId, true));
    setStatusMsg(
      `Released certificates for ${relRes.count} qualified team(s)! Un-evaluated teams remain locked.`
    );
  };

  const handleToggleTeamRelease = async (team: TeamTicket) => {
    if (!isTeamQualified(team)) {
      setStatusMsg(
        `Cannot release for "${team.teamName}": requires Attendance + Problem Statement + Judge Evaluation.`
      );
      return;
    }
    const localReleased = getLocalReleasedMap();
    const currentlyIssued =
      team.certificateStatus === 'issued' || Boolean(localReleased[String(team?.teamId || '').toUpperCase()]);
    const nextState = !currentlyIssued;
    setBusyId(team.teamId);
    const res = await issueCertificateInSupabase(team, nextState);
    if (!nextState) {
      localStorage.removeItem('synora_certificates_released_all');
      setReleasedAllFlag(false);
    }
    onUpdateTeamCertificateStatus?.(team.teamId, nextState);
    setBusyId(null);
    setStatusMsg(
      res.ok
        ? `${nextState ? 'Released' : 'Held'} certificates for ${team.teamName}.`
        : `${nextState ? 'Released' : 'Held'} locally for ${team.teamName}.`
    );
  };

  const handlePreview = async (team: TeamTicket) => {
    setBusyId(team.teamId);
    try {
      const rankLabel = getRankLabel(team.teamId);
      const canvas = await renderCertificateCanvas(team.leaderName, team.teamName, team.college, {
        rankLabel,
        templateUrl,
      });
      setPreviewTitle(`${team.leaderName} (${team.teamName})${rankLabel ? ` · ${rankLabel}` : ''}`);
      setPreviewCanvas(canvas);
      setPreviewFileBase(
        `${team.leaderName.replace(/[^a-zA-Z0-9_-]/g, '_')}${
          rankLabel ? `-${rankLabel.replace(/[^a-zA-Z0-9]+/g, '_')}` : ''
        }-certificate`
      );
      setPreviewUrl(canvas.toDataURL('image/png'));
    } catch (err: any) {
      setStatusMsg(err?.message || 'Could not generate preview.');
    } finally {
      setBusyId(null);
    }
  };

  const handleDownloadZip = async (team: TeamTicket) => {
    const canDownload = isTeamQualified(team) || allowIneligible || Boolean(getMailSentAt(team));
    if (!canDownload) {
      setStatusMsg(
        `"${team.teamName}" is not eligible yet. Turn on "Allow Non-Eligible" to download anyway.`
      );
      return;
    }
    setBusyId(team.teamId);
    try {
      const zipBlob = await buildTeamCertificatesZip(team, getRankLabel(team.teamId), templateUrl);
      await downloadBlobCrossPlatform(zipBlob, `${team.teamId}-certificates.zip`);
    } finally {
      setBusyId(null);
    }
  };

  const pendingEligibleCount = useMemo(
    () =>
      teams.filter(
        (t) =>
          isTeamQualified(t) &&
          t.leaderEmail &&
          !getMailSentAt(t)
      ).length,
    [teams, scoresMap, topRankMap, emailedMap, feedbackIds, feedbackRequired]
  );

  const pendingAllWithEmailCount = useMemo(
    () =>
      teams.filter(
        (t) =>
          t.leaderEmail &&
          t.leaderEmail.includes('@') &&
          !getMailSentAt(t)
      ).length,
    [teams, emailedMap]
  );

  const dispatchOneTeamEmail = async (
    team: TeamTicket,
    autoReleaseIfNeeded = false,
    options?: { allowIneligible?: boolean; forceResend?: boolean }
  ): Promise<{ ok: boolean; msg: string; remainingQuota?: number }> => {
    const qualified = isTeamQualified(team);
    const shouldOverride = Boolean(options?.allowIneligible) || !qualified;
    const shouldForceResend = Boolean(options?.forceResend);

    // Auto-release eligible team inside 1-click flow so Edge Function DB eligibility check passes
    if (autoReleaseIfNeeded && qualified && team.certificateStatus !== 'issued') {
      const rel = await issueCertificateInSupabase(team, true);
      if (!rel.ok) {
        const failMsg = `Could not release certificate in Supabase: ${rel.message || 'Unknown error'}`;
        setFailedMsgMap((prev) => ({ ...prev, [String(team?.teamId || '').toUpperCase()]: failMsg }));
        return { ok: false, msg: failMsg };
      }
      onUpdateTeamCertificateStatus?.(team.teamId, true);
    }

    const zipAttachment = await buildTeamCertificatesZipAttachment(
      team,
      getRankLabel(team.teamId),
      templateUrl
    );

    const edgeRes = await dispatchCertificateEmailViaEdge({
      teamId: team.teamId,
      eventName,
      attachments: [zipAttachment],
      allowIneligible: shouldOverride,
      forceResend: shouldForceResend,
    });
    if (edgeRes.ok) {
      setEmailedMap(getLocalEmailedMap());
      const key = String(team?.teamId || '').toUpperCase();
      setFailedMsgMap((prev) => {
        if (!prev[key]) return prev;
        const next = { ...prev };
        delete next[key];
        return next;
      });
      const qMatch = edgeRes.message.match(/\((\d+)\s+emails?\s+left/i);
      const parsedQuota = qMatch ? Number(qMatch[1]) : undefined;
      if (typeof parsedQuota === 'number' && Number.isFinite(parsedQuota)) {
        setExactEmailsLeft((prev) => {
          const next = typeof prev === 'number' ? Math.min(prev, parsedQuota) : parsedQuota;
          saveStoredMailQuota(next);
          return next;
        });
      }
      return {
        ok: true,
        msg: edgeRes.message,
        remainingQuota: parsedQuota,
      };
    }
    const failMsg =
      edgeRes.message ||
      'Could not dispatch certificate ZIP. Check College Mailer secrets in Supabase Edge Functions.';
    const hitQuota = /quota exhausted|0 emails left/i.test(failMsg);
    if (hitQuota) {
      setExactEmailsLeft(0);
      saveStoredMailQuota(0);
    }
    setFailedMsgMap((prev) => ({ ...prev, [String(team?.teamId || '').toUpperCase()]: failMsg }));
    return {
      ok: false,
      msg: failMsg,
      remainingQuota: hitQuota ? 0 : undefined,
    };
  };

  const handleSendMail = async (team: TeamTicket, isResend = false) => {
    const qualified = isTeamQualified(team);
    const alreadySent = Boolean(getMailSentAt(team));
    const allowThisOverride = allowIneligible || (isResend && alreadySent);
    if (!qualified && !allowThisOverride) {
      setStatusMsg(
        `Cannot email "${team.teamName}": not yet eligible. Turn on "Allow Non-Eligible" to send anyway.`
      );
      return;
    }
    setBusyId(team.teamId);
    setStatusMsg(null);
    try {
      const t0 = performance.now();
      const outcome = await dispatchOneTeamEmail(team, true, {
        allowIneligible: !qualified,
        forceResend: isResend || alreadySent,
      });
      const secs = ((performance.now() - t0) / 1000).toFixed(1);
      setStatusMsg(`${outcome.msg} (${secs}s)`);
      if (outcome.ok) void loadUsageStats(true);
    } catch (err: any) {
      setStatusMsg(err?.message || `Failed to generate/send certificates for ${team.teamName}.`);
    } finally {
      setBusyId(null);
    }
  };

  // Controlled parallel worker pool (2 safe concurrent workers respects Apps Script quota/locking)
  const runParallelBatch = async (
    targets: TeamTicket[],
    autoRelease: boolean,
    options?: { allowIneligible?: boolean; forceResend?: boolean }
  ) => {
    if (targets.length === 0) {
      setStatusMsg('No matching teams to send right now.');
      return;
    }
    const CONCURRENCY = Math.min(2, targets.length);
    const startedAt = Date.now();
    let cursor = 0;
    let done = 0;
    let sent = 0;
    let failed = 0;
    let stopForQuota = false;
    let latestQuota: number | undefined;
    const failedTeams: TeamTicket[] = [];
    const errorsSample: string[] = [];

    setMailingAll(true);
    setFailedQueue([]);
    setBatchProgress({ done: 0, total: targets.length, sent: 0, failed: 0, startedAt });
    setStatusMsg(`Sending ${targets.length} certificate ZIP(s) safely (${CONCURRENCY} at a time)...`);

    const worker = async () => {
      while (!stopForQuota) {
        const idx = cursor++;
        if (idx >= targets.length) break;
        const team = targets[idx];
        try {
          const outcome = await dispatchOneTeamEmail(team, autoRelease, options);
          if (outcome.ok) {
            sent++;
            if (typeof outcome.remainingQuota === 'number') {
              latestQuota =
                typeof latestQuota === 'number'
                  ? Math.min(latestQuota, outcome.remainingQuota)
                  : outcome.remainingQuota;
              if (outcome.remainingQuota <= 0) stopForQuota = true;
            }
          } else {
            failed++;
            failedTeams.push(team);
            if (outcome.remainingQuota === 0) {
              latestQuota = 0;
              stopForQuota = true;
            }
            if (errorsSample.length < 2) errorsSample.push(`${team.teamName}: ${outcome.msg}`);
          }
        } catch (err: any) {
          failed++;
          failedTeams.push(team);
          if (errorsSample.length < 2) {
            errorsSample.push(`${team.teamName}: ${err?.message || 'Error'}`);
          }
        } finally {
          done++;
          setBatchProgress({
            done,
            total: targets.length,
            sent,
            failed,
            startedAt,
            remainingQuota: latestQuota,
          });
        }
      }
    };

    await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
    const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
    setFailedQueue(failedTeams);
    setMailingAll(false);
    void loadUsageStats(true);
    setStatusMsg(
      `1-Click dispatch finished in ${elapsedSec}s: ${sent}/${targets.length} sent` +
        `${failed > 0 ? `, ${failed} failed` : ''}` +
        `${typeof latestQuota === 'number' ? ` · ${latestQuota} emails left today` : ''}.` +
        `${errorsSample.length > 0 ? ` (${errorsSample[0]})` : ''}`
    );
  };

  // TRUE 1-CLICK: Auto-releases + sends certificate ZIP to EVERY un-emailed eligible team in parallel
  // (or ALL unsent teams including non-eligible when the Admin enables "Allow Non-Eligible")
  const handleSendAllOneClick = async () => {
    const targets = teams
      .filter(
        (t) =>
          (allowIneligible || isTeamQualified(t)) &&
          t.leaderEmail &&
          t.leaderEmail.includes('@') &&
          !getMailSentAt(t)
      )
      .slice(0, Math.max(1, batchLimit));

    if (allowIneligible && targets.length > 0) {
      setConfirmBulkAction({
        title: `Send to ${targets.length} Team(s) Including Not Eligible?`,
        description:
          'Allow Non-Eligible is ON. This will generate and email 300 DPI certificate ZIPs to ALL unsent teams listed — even those missing Attendance, Problem Statement, or Evaluation.',
        confirmLabel: `Send All (${targets.length})`,
        run: async () => {
          await runParallelBatch(targets, true, { allowIneligible: true });
        },
      });
      return;
    }
    await runParallelBatch(targets, true, { allowIneligible: false });
  };

  const handleResendAllSent = () => {
    const sentTargets = teams
      .filter((t) => Boolean(getMailSentAt(t)) && t.leaderEmail && t.leaderEmail.includes('@'))
      .slice(0, Math.max(1, batchLimit));
    if (sentTargets.length === 0) {
      setStatusMsg('No previously sent teams found to resend.');
      return;
    }
    setConfirmBulkAction({
      title: `Resend Certificates to ${sentTargets.length} Already-Sent Team(s)?`,
      description:
        'Each listed Team Leader will receive a fresh copy of their team certificate ZIP (bypasses the 2-minute duplicate cooldown for Admin).',
      confirmLabel: `Resend All (${sentTargets.length})`,
      run: async () => {
        await runParallelBatch(sentTargets, true, { allowIneligible: true, forceResend: true });
      },
    });
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 bg-slate-900/70 border border-amber-500/30 rounded-xl p-4">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-lg bg-amber-500/15 text-amber-400">
            <Award className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-white font-semibold">Certificates, Eligibility & Mail Hub</h3>
            <p className="text-xs text-slate-400">
              {qualifiedCount} qualified (Att ✓ + PS ✓ + Eval ✓) · {releasedCount} released ·{' '}
              <span className="text-emerald-300 font-semibold">{mailSentCount} mail sent</span> ·{' '}
              <span className="text-amber-300 font-semibold">{pendingEligibleCount} pending</span>
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setAutoStampWinners((v) => !v)}
            className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold border transition ${
              autoStampWinners
                ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                : 'bg-slate-900 text-slate-400 border-slate-700 hover:text-white'
            }`}
            title="Automatically stamp 1st / 2nd / 3rd Place merit badges onto certificates based on live judge panel scores"
          >
            <Trophy className="w-3.5 h-3.5" />
            Winner Badges: {autoStampWinners ? 'ON' : 'OFF'}
          </button>

          <button
            type="button"
            onClick={handleReleaseQualified}
            disabled={releasingAll || mailingAll}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 border border-emerald-500/40 font-semibold text-xs disabled:opacity-50"
          >
            <CheckCircle2 className="w-4 h-4" />
            {releasingAll ? 'Releasing...' : `Release Qualified (${qualifiedCount})`}
          </button>

          {canBulkMail && (
            <button
              type="button"
              onClick={() => setAllowIneligible((v) => !v)}
              className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold border transition cursor-pointer ${
                allowIneligible
                  ? 'bg-rose-500/20 text-rose-200 border-rose-500/50'
                  : 'bg-slate-900 text-slate-400 border-slate-700 hover:text-white'
              }`}
              title="Admin override: allow downloading, mailing, and resending certificates for teams missing Attendance, PS, or Evaluation"
            >
              <Lock className="w-3.5 h-3.5" />
              Allow Non-Eligible: {allowIneligible ? 'ON' : 'OFF'}
            </button>
          )}

          {canBulkMail && (
            <div className="inline-flex flex-wrap items-center gap-1.5">
              <input
                type="number"
                min={1}
                max={1500}
                value={batchLimit}
                onChange={(e) => setBatchLimit(Number(e.target.value) || 500)}
                className="w-16 px-2 py-2 rounded-lg bg-slate-950 border border-slate-700 text-xs text-cyan-300 text-center font-mono"
                title="Max teams per 1-click run (college mail limit: 1,500/day)"
              />
              <button
                type="button"
                onClick={() => void handleSendAllOneClick()}
                disabled={
                  mailingAll ||
                  releasingAll ||
                  (allowIneligible ? pendingAllWithEmailCount === 0 : pendingEligibleCount === 0)
                }
                className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-lg font-bold text-xs shadow-lg disabled:opacity-50 cursor-pointer ${
                  allowIneligible
                    ? 'bg-gradient-to-r from-amber-500 to-rose-500 hover:from-amber-400 hover:to-rose-400 text-slate-950'
                    : 'bg-gradient-to-r from-cyan-500 to-emerald-500 hover:from-cyan-400 hover:to-emerald-400 text-slate-950'
                }`}
                title="Automatically releases & emails 300 DPI certificate ZIPs (2 safe workers)"
              >
                <MailCheck className="w-4 h-4" />
                {mailingAll
                  ? `Sending ${batchProgress?.done ?? 0}/${batchProgress?.total ?? 0}...`
                  : allowIneligible
                    ? `Send All (${pendingAllWithEmailCount})`
                    : `Send All Eligible (${pendingEligibleCount})`}
              </button>
              {mailSentCount > 0 && (
                <button
                  type="button"
                  onClick={handleResendAllSent}
                  disabled={mailingAll || releasingAll}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-600 font-semibold text-xs disabled:opacity-50 cursor-pointer"
                  title="Resend certificate ZIPs to teams already marked Sent"
                >
                  <Send className="w-3.5 h-3.5" />
                  Resend Sent ({mailSentCount})
                </button>
              )}
              {failedQueue.length > 0 && !mailingAll && (
                <button
                  type="button"
                  onClick={() =>
                    void runParallelBatch(failedQueue, true, {
                      allowIneligible,
                      forceResend: true,
                    })
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 text-rose-200 border border-rose-500/40 font-semibold text-xs cursor-pointer"
                >
                  Retry Failed ({failedQueue.length})
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Live Email Quota, Database Storage & File Storage Meter Bar */}
      {(() => {
        const dbUsed = usageStats?.dbBytes ?? 0;
        const dbLimit = usageStats?.dbLimitBytes ?? 524_288_000;
        const dbPct = usageStats ? Math.min(100, Math.round((dbUsed / Math.max(1, dbLimit)) * 100)) : 0;

        const stUsed = usageStats?.storageBytes ?? 0;
        const stLimit = usageStats?.storageLimitBytes ?? 1_073_741_824;
        const stPct = usageStats ? Math.min(100, Math.round((stUsed / Math.max(1, stLimit)) * 100)) : 0;

        const sentToday = usageStats?.emailLogsToday ?? 0;
        const emailsLeft =
          exactEmailsLeft !== null
            ? exactEmailsLeft
            : Math.max(0, COLLEGE_DAILY_MAIL_LIMIT - sentToday);
        const mailUsedPct = Math.min(
          100,
          Math.round(((COLLEGE_DAILY_MAIL_LIMIT - emailsLeft) / COLLEGE_DAILY_MAIL_LIMIT) * 100)
        );
        const mailBarCls =
          emailsLeft <= 100 ? 'bg-rose-400' : emailsLeft <= 350 ? 'bg-amber-400' : 'bg-cyan-400';

        return (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
            {/* 1. Daily Email Quota Left */}
            <div className="rounded-xl bg-slate-900/80 border border-cyan-500/30 p-3 space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="inline-flex items-center gap-1.5 font-semibold text-cyan-200">
                  <MailCheck className="w-3.5 h-3.5" />
                  Emails Left Today
                </span>
                <span className="font-mono text-[10px] text-slate-400">
                  {exactEmailsLeft !== null ? 'live quota' : 'estimated'}
                </span>
              </div>
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-lg font-extrabold text-white font-mono">
                  {emailsLeft.toLocaleString()}
                </span>
                <span className="text-[11px] text-slate-400 font-mono">
                  / {COLLEGE_DAILY_MAIL_LIMIT.toLocaleString()}
                </span>
              </div>
              <div className="h-1.5 rounded-full bg-slate-950 overflow-hidden">
                <div className={`h-full rounded-full transition-all ${mailBarCls}`} style={{ width: `${Math.max(2, 100 - mailUsedPct)}%` }} />
              </div>
              <div className="text-[10px] text-slate-400">
                College Gmail daily quota · resets every 24h
              </div>
            </div>

            {/* 2. Database Storage Used */}
            <div className="rounded-xl bg-slate-900/80 border border-emerald-500/30 p-3 space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-200">
                  <Database className="w-3.5 h-3.5" />
                  Database Storage
                </span>
                <span className="font-mono text-[10px] text-slate-400">
                  {usageStats ? `${dbPct}% used` : usageLoading ? '...' : '—'}
                </span>
              </div>
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-lg font-extrabold text-white font-mono">
                  {usageStats ? formatBytes(dbUsed) : '—'}
                </span>
                <span className="text-[11px] text-slate-400 font-mono">
                  / {formatBytes(dbLimit)}
                </span>
              </div>
              <div className="h-1.5 rounded-full bg-slate-950 overflow-hidden">
                <div className={`h-full rounded-full transition-all ${meterBarClass(dbPct)}`} style={{ width: `${usageStats ? Math.max(2, dbPct) : 0}%` }} />
              </div>
              <div className="text-[10px] text-slate-400">
                {usageStats ? `${formatBytes(Math.max(0, dbLimit - dbUsed))} free on Supabase` : 'Loading live DB size...'}
              </div>
            </div>

            {/* 3. File Storage Used */}
            <div className="rounded-xl bg-slate-900/80 border border-purple-500/30 p-3 space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="inline-flex items-center gap-1.5 font-semibold text-purple-200">
                  <HardDrive className="w-3.5 h-3.5" />
                  File Storage
                </span>
                <span className="font-mono text-[10px] text-slate-400">
                  {usageStats ? `${usageStats.storageFiles} files` : usageLoading ? '...' : '—'}
                </span>
              </div>
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-lg font-extrabold text-white font-mono">
                  {usageStats ? formatBytes(stUsed) : '—'}
                </span>
                <span className="text-[11px] text-slate-400 font-mono">
                  / {formatBytes(stLimit)}
                </span>
              </div>
              <div className="h-1.5 rounded-full bg-slate-950 overflow-hidden">
                <div className={`h-full rounded-full transition-all ${meterBarClass(stPct)}`} style={{ width: `${usageStats ? Math.max(1, stPct) : 0}%` }} />
              </div>
              <div className="text-[10px] text-slate-400">
                Certs add <strong className="text-emerald-300">0 B</strong> (browser-generated)
              </div>
            </div>

            {/* 4. Mail Logs & Refresh */}
            <div className="rounded-xl bg-slate-900/80 border border-amber-500/30 p-3 space-y-1.5 flex flex-col justify-between">
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="inline-flex items-center gap-1.5 font-semibold text-amber-200">
                  <Send className="w-3.5 h-3.5" />
                  Dispatched Logs
                </span>
                <button
                  type="button"
                  disabled={usageLoading}
                  onClick={() => void loadUsageStats(true)}
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-950 hover:bg-slate-800 text-slate-300 border border-slate-700 text-[10px] cursor-pointer disabled:opacity-50"
                  title="Refresh live DB & storage usage"
                >
                  <RefreshCw className={`w-2.5 h-2.5 ${usageLoading ? 'animate-spin' : ''}`} />
                  Refresh
                </button>
              </div>
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-lg font-extrabold text-white font-mono">
                  {usageStats ? usageStats.emailLogsToday : '—'}
                  <span className="text-xs font-normal text-slate-400 ml-1">today</span>
                </span>
                <span className="text-[11px] text-slate-400 font-mono">
                  {usageStats ? `${usageStats.emailLogsTotal} total` : ''}
                </span>
              </div>
              <div className="text-[10px] text-slate-400">
                {usageStats
                  ? `Receipts ${formatBytes(usageStats.receiptsBytes)} · Decks ${formatBytes(usageStats.submissionsBytes)}`
                  : 'Checking storage buckets...'}
              </div>
            </div>
          </div>
        );
      })()}

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1.5">
          {(
            [
              ['all', `All (${teams.length})`],
              ['qualified', `Qualified (${qualifiedCount})`],
              ['released', `Released (${releasedCount})`],
              ['sent', `Mail Sent (${mailSentCount})`],
              ['unsent', `Mail Pending (${pendingEligibleCount})`],
              ['feedback_pending', `Feedback Pending (${teams.filter((t) => t.checkedIn && !hasSubmittedFeedback(t.teamId)).length})`],
              ['ineligible', 'Not Qualified'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setFilterMode(key)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold border ${
                filterMode === key
                  ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                  : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-white'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="relative w-full sm:w-64">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search team, leader, email..."
            className="w-full pl-9 pr-3 py-1.5 text-sm bg-slate-950/80 border border-slate-700 rounded-lg text-white placeholder-slate-500 focus:outline-none focus:border-amber-400"
          />
        </div>
      </div>

      {batchProgress && (mailingAll || batchProgress.done === batchProgress.total) && (
        <div className="bg-slate-900/80 border border-cyan-500/30 rounded-xl p-3 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-cyan-200 font-semibold">
              {mailingAll ? 'Parallel 1-Click Dispatch in Progress' : 'Dispatch Summary'}:{' '}
              {batchProgress.done} / {batchProgress.total} teams
            </span>
            <span className="text-slate-300 font-mono text-[11px]">
              Sent {batchProgress.sent} · Failed {batchProgress.failed}
              {typeof batchProgress.remainingQuota === 'number'
                ? ` · ${batchProgress.remainingQuota} left today`
                : ''}
            </span>
          </div>
          <div className="w-full h-2 rounded-full bg-slate-950 overflow-hidden">
            <div
              className="h-full bg-gradient-to-r from-cyan-400 to-emerald-400 transition-all duration-300"
              style={{
                width: `${Math.round(
                  (batchProgress.done / Math.max(1, batchProgress.total)) * 100
                )}%`,
              }}
            />
          </div>
        </div>
      )}

      {statusMsg && (
        <div className="text-xs text-emerald-300 bg-emerald-500/10 border border-emerald-500/30 rounded-lg px-3 py-2">
          {statusMsg}
        </div>
      )}

      {previewUrl && (
        <div className="bg-slate-900 border-2 border-amber-400/50 rounded-2xl p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm font-semibold text-white">Preview: {previewTitle}</span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  void downloadDataUrlCrossPlatform(previewUrl, `${previewFileBase}.png`);
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-300 text-xs font-semibold border border-cyan-500/30"
              >
                <Download className="w-3.5 h-3.5" />
                PNG (HD)
              </button>
              {previewCanvas && (
                <button
                  type="button"
                  onClick={() => {
                    const pdfBlob = canvasToPdfBlob(previewCanvas);
                    void downloadBlobCrossPlatform(pdfBlob, `${previewFileBase}.pdf`);
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 text-xs font-semibold border border-amber-500/30"
                >
                  <Download className="w-3.5 h-3.5" />
                  A4 PDF
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setPreviewUrl(null);
                  setPreviewCanvas(null);
                }}
                className="text-slate-400 hover:text-white p-1"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
          <img
            src={previewUrl}
            alt={previewTitle}
            className="w-full max-h-[420px] object-contain rounded-lg border border-slate-800 bg-slate-950"
          />
          <p className="text-[11px] text-slate-400 text-center">
            Rendered at {previewCanvas?.width || 3509} × {previewCanvas?.height || 2481} px (300 DPI A4 landscape, original quality preserved).
          </p>
        </div>
      )}

      <div className="overflow-x-auto bg-slate-900/60 border border-slate-800 rounded-xl">
        <table className="w-full text-left text-sm">
          <thead className="bg-slate-950/80 text-slate-400 text-xs uppercase">
            <tr>
              <th className="px-4 py-3">Team</th>
              <th className="px-4 py-3">Leader & Email</th>
              <th className="px-4 py-3 text-center">Qualification Pipeline</th>
              <th className="px-4 py-3 text-center">Certificate</th>
              <th className="px-4 py-3 text-center">Mail Status</th>
              <th className="px-4 py-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/80">
            {(() => {
              const localReleased = getLocalReleasedMap();
              return filteredTeams.slice(0, visibleRowLimit).map((team) => {
              const hasAtt = Boolean(team.checkedIn);
              const hasPS = Boolean(team.problemStatementLocked);
              const evalScore = scoresMap[team.teamId];
              const hasEval = Boolean(evalScore || topRankMap[team.teamId]);
              const hasFb = hasSubmittedFeedback(team.teamId);
              const qualified = isTeamQualified(team);
              const isIssued =
                qualified &&
                (team.certificateStatus === 'issued' ||
                  Boolean(localReleased[String(team?.teamId || '').toUpperCase()]) ||
                  releasedAllFlag);
              const sentAt = getMailSentAt(team);
              const failReason = failedMsgMap[String(team?.teamId || '').toUpperCase()];

              return (
                <tr key={team.teamId} className="hover:bg-slate-800/40">
                  <td className="px-4 py-3">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-medium text-white">{team.teamName}</span>
                      {!isStandardCompleted(team) && isExternalPaidEligible(team) && (
                        <span
                          className="inline-flex items-center px-1.5 py-0.5 rounded text-[9px] font-bold font-mono bg-cyan-500/15 text-cyan-300 border border-cyan-500/35"
                          title="Organizer-only: paid & verified external team eligible for participation certificate"
                        >
                          EXT · PAID
                        </span>
                      )}
                      {topRankMap[team.teamId] && (
                        <span
                          className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold border ${
                            topRankMap[team.teamId].rank === 1
                              ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                              : topRankMap[team.teamId].rank === 2
                              ? 'bg-slate-300/20 text-slate-200 border-slate-300/40'
                              : 'bg-orange-500/20 text-orange-300 border-orange-500/40'
                          }`}
                        >
                          <Trophy className="w-2.5 h-2.5" />
                          #{topRankMap[team.teamId].rank} ({topRankMap[team.teamId].avg})
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-slate-400">{team.teamId}</div>
                  </td>
                  <td className="px-4 py-3">
                    <div className="text-slate-200">{team.leaderName}</div>
                    <div className="text-xs text-slate-400">{team.leaderEmail}</div>
                  </td>
                  <td className="px-4 py-3 text-center">
                    <div className="inline-flex items-center gap-1 text-[10px] font-semibold">
                      <span
                        className={`px-1.5 py-0.5 rounded ${
                          hasAtt ? 'bg-emerald-500/20 text-emerald-300' : 'bg-slate-800 text-slate-500'
                        }`}
                      >
                        Att {hasAtt ? '✓' : '✗'}
                      </span>
                      <span
                        className={`px-1.5 py-0.5 rounded ${
                          hasPS ? 'bg-emerald-500/20 text-emerald-300' : 'bg-slate-800 text-slate-500'
                        }`}
                      >
                        PS {hasPS ? '✓' : '✗'}
                      </span>
                      <span
                        className={`px-1.5 py-0.5 rounded ${
                          hasEval ? 'bg-emerald-500/20 text-emerald-300' : 'bg-slate-800 text-slate-500'
                        }`}
                      >
                        Eval {hasEval ? `(${evalScore.totalScore})` : '✗'}
                      </span>
                      <span
                        className={`px-1.5 py-0.5 rounded ${
                          hasFb
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : feedbackRequired
                              ? 'bg-amber-500/20 text-amber-300'
                              : 'bg-slate-800 text-slate-500'
                        }`}
                      >
                        FB {hasFb ? '✓' : '✗'}
                      </span>
                    </div>
                  </td>
                  <td className="px-4 py-3 text-center">
                    {qualified ? (
                      <button
                        type="button"
                        disabled={busyId === team.teamId}
                        onClick={() => handleToggleTeamRelease(team)}
                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold border cursor-pointer ${
                          isIssued
                            ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30 hover:bg-rose-500/15 hover:text-rose-300'
                            : 'bg-slate-800 text-slate-300 border-slate-700 hover:bg-emerald-500/15 hover:text-emerald-300'
                        }`}
                      >
                        {isIssued ? (
                          <CheckCircle2 className="w-3 h-3" />
                        ) : (
                          <Lock className="w-3 h-3" />
                        )}
                        {isIssued ? 'Released' : 'Ready'}
                      </button>
                    ) : (
                      <span className="inline-block px-2 py-0.5 rounded-full text-[11px] bg-rose-500/10 text-rose-300 border border-rose-500/20">
                        Not Eligible
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-center whitespace-nowrap">
                    {sentAt ? (
                      <div className="inline-flex flex-col items-center">
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/35">
                          <MailCheck className="w-3 h-3" />
                          Sent ✓
                        </span>
                        <span className="text-[10px] text-slate-400 mt-0.5 font-mono">
                          {new Date(sentAt).toLocaleString([], {
                            day: '2-digit',
                            month: 'short',
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </span>
                      </div>
                    ) : failReason ? (
                      <span
                        className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-rose-500/15 text-rose-300 border border-rose-500/35"
                        title={failReason}
                      >
                        Failed ✗
                      </span>
                    ) : qualified ? (
                      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-amber-500/15 text-amber-300 border border-amber-500/35">
                        Not Sent
                      </span>
                    ) : (
                      <span className="text-xs text-slate-500">—</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-right space-x-1.5 whitespace-nowrap">
                    <button
                      type="button"
                      disabled={busyId === team.teamId}
                      onClick={() => handlePreview(team)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      Preview
                    </button>
                    <button
                      type="button"
                      disabled={(!qualified && !allowIneligible && !sentAt) || busyId === team.teamId}
                      onClick={() => handleDownloadZip(team)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-300 text-xs border border-cyan-500/30 disabled:opacity-40 cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      ZIP
                    </button>
                    {canBulkMail && (
                      <button
                        type="button"
                        disabled={
                          (!qualified && !allowIneligible && !sentAt) ||
                          !team.leaderEmail ||
                          busyId === team.teamId ||
                          mailingAll
                        }
                        onClick={() => void handleSendMail(team, Boolean(sentAt))}
                        className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs border disabled:opacity-40 cursor-pointer ${
                          sentAt
                            ? 'bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-200 border-emerald-500/35'
                            : !qualified && allowIneligible
                              ? 'bg-rose-500/15 hover:bg-rose-500/25 text-rose-200 border-rose-500/40'
                              : 'bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border-amber-500/30'
                        }`}
                        title={
                          sentAt
                            ? 'Resend certificate ZIP to Team Leader (bypasses cooldown)'
                            : !qualified && allowIneligible
                              ? 'Send certificate ZIP via Admin override (non-eligible team)'
                              : 'Send certificate ZIP to Team Leader'
                        }
                      >
                        <Send className="w-3.5 h-3.5" />
                        {busyId === team.teamId ? 'Sending...' : sentAt ? 'Resend' : 'Mail'}
                      </button>
                    )}
                  </td>
                </tr>
              );
            });
            })()}
            {filteredTeams.length > visibleRowLimit && (
              <tr>
                <td colSpan={6} className="px-4 py-3 text-center bg-slate-950/50">
                  <button
                    type="button"
                    onClick={() => setVisibleRowLimit((n) => n + 75)}
                    className="px-4 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-cyan-300 border border-slate-700 text-xs font-semibold cursor-pointer"
                  >
                    Show more ({filteredTeams.length - visibleRowLimit} remaining of {filteredTeams.length})
                  </button>
                </td>
              </tr>
            )}
            {filteredTeams.length === 0 && (
              <tr>
                <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                  No teams match this filter.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {confirmBulkAction && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="max-w-md w-full bg-slate-900 border border-amber-500/40 rounded-2xl p-6 space-y-4 shadow-2xl">
            <h4 className="text-lg font-bold text-white">{confirmBulkAction.title}</h4>
            <p className="text-xs text-slate-300 leading-relaxed">{confirmBulkAction.description}</p>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setConfirmBulkAction(null)}
                className="px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold border border-slate-700 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  const fn = confirmBulkAction.run;
                  setConfirmBulkAction(null);
                  void fn();
                }}
                className="px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-bold cursor-pointer"
              >
                {confirmBulkAction.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
