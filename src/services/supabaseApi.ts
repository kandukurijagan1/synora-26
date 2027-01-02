import { supabase, isSupabaseConfigured } from './supabaseClient';
import { trafficController } from '../utils/trafficController';
import { TeamTicket, RegistrationFormData, RegistrationResponse } from '../types';

const OFFLINE_QUEUE_KEY = 'synora_supabase_offline_queue_v1';

interface OfflineCheckinOp {
  operationId: string;
  teamId: string;
  checkedIn: boolean;
  verifiedBy?: string;
  queuedAt: string;
  retries: number;
}

function createOperationId(): string {
  if (typeof globalThis !== 'undefined' && globalThis.crypto && globalThis.crypto.randomUUID) {
    return globalThis.crypto.randomUUID();
  }
  const bytes = new Uint8Array(8);
  globalThis.crypto.getRandomValues(bytes);
  return `op_${Date.now()}_${Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}

function getOfflineQueue(): OfflineCheckinOp[] {
  try {
    const raw = localStorage.getItem(OFFLINE_QUEUE_KEY);
    return raw ? (JSON.parse(raw) as OfflineCheckinOp[]) : [];
  } catch {
    return [];
  }
}

function saveOfflineQueue(queue: OfflineCheckinOp[]): void {
  try {
    localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(queue));
  } catch {
    // Ignore storage quota errors
  }
}

function enqueueOfflineCheckin(op: Omit<OfflineCheckinOp, 'operationId' | 'retries'>): void {
  const queue = getOfflineQueue().filter((item) => item.teamId !== op.teamId);
  queue.push({
    ...op,
    operationId: createOperationId(),
    retries: 0,
  });
  saveOfflineQueue(queue);
}

/**
 * SEC-011: Plaintext team passwords are NO LONGER persisted in localStorage.
 * Existing imports stay compatible by returning an empty map and performing a no-op write
 * (clearing any legacy cached password store immediately).
 */
const LEGACY_TEAM_PASSWORDS_STORAGE_KEY = 'synora_team_passwords_v1';

export function getLocalTeamPasswordsMap(): Record<string, string> {
  try {
    localStorage.removeItem(LEGACY_TEAM_PASSWORDS_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
  return {};
}

export function setLocalTeamPassword(_teamId: string, _password: string): void {
  try {
    localStorage.removeItem(LEGACY_TEAM_PASSWORDS_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
}

export function generateTeamPassword(): string {
  const charset = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  let code = '';
  const buf = new Uint8Array(6);
  globalThis.crypto.getRandomValues(buf);
  for (let i = 0; i < 6; i++) code += charset[buf[i] % charset.length];
  return `CR26-${code}`;
}

export function mapRowToTeamTicket(row: any): TeamTicket {
  return {
    teamId: row.team_id,
    teamName: row.team_name,
    track: row.track ?? undefined,
    college: row.college,
    collegeType: row.college_type ?? 'external',
    participantCategory: row.participant_category ?? 'student',
    leaderName: row.leader_name,
    leaderEmail: row.leader_email,
    leaderPhone: row.leader_phone ?? undefined,
    leaderDesignation: row.leader_designation ?? undefined,
    members: Array.isArray(row.members) ? row.members : [],
    memberDetails: Array.isArray(row.member_details) ? row.member_details : [],
    checkedIn: Boolean(row.checked_in),
    checkinTime: row.checkin_time ?? undefined,
    registeredAt: row.registered_at ?? undefined,
    totalFee: row.total_fee ?? undefined,
    txnId: row.txn_id ?? undefined,
    internalRegNo: row.internal_reg_no ?? undefined,
    paymentScreenshotBase64: row.payment_screenshot_base64 ?? undefined,
    paymentScreenshotUrl: row.payment_screenshot_url ?? undefined,
    collegeIdCardBase64: row.college_id_card_base64 ?? undefined,
    collegeIdCardUrl: row.college_id_card_url ?? undefined,
    collegeIdCardName: row.college_id_card_name ?? undefined,
    verifiedBy: row.verified_by ?? undefined,
    certificateStatus: row.certificate_status ?? 'pending',
    certificateEmailedAt: row.certificate_emailed_at ?? undefined,
    problemStatement: row.problem_statement ?? undefined,
    problemStatementCode: row.problem_statement_code ?? undefined,
    problemStatementLocked: Boolean(row.problem_statement_locked),
    teamPassword: row.team_password ?? getLocalTeamPasswordsMap()[String(row.team_id || '').toUpperCase()] ?? undefined,
    submissionRepoUrl: row.submission_repo_url ?? undefined,
    submissionDemoUrl: row.submission_demo_url ?? undefined,
    submissionDeckUrl: row.submission_deck_url ?? undefined,
    submissionSummary: row.submission_summary ?? undefined,
    submissionTechStack: row.submission_tech_stack ?? undefined,
    submittedAt: row.submitted_at ?? undefined,
    submissionEditUnlocked: Boolean(row.submission_edit_unlocked),
    registrationEditUnlocked: Boolean(row.registration_edit_unlocked),
    paymentStatus:
      row.payment_status === 'verified' || row.payment_status === 'rejected'
        ? row.payment_status
        : row.college_type === 'internal'
          ? 'verified'
          : 'pending',
    paymentNote: row.payment_note ?? undefined,
    paymentVerifiedBy: row.payment_verified_by ?? undefined,
    paymentVerifiedAt: row.payment_verified_at ?? undefined,
    addonFeeAmount: row.addon_fee_amount != null ? Number(row.addon_fee_amount) : 0,
    addonTxnId: row.addon_txn_id ?? undefined,
    addonPaymentScreenshotUrl: row.addon_payment_screenshot_url ?? undefined,
    paymentHistory: Array.isArray(row.payment_history) ? row.payment_history : [],
  };
}

export async function registerTeamInSupabase(
  teamId: string,
  form: RegistrationFormData,
  teamPassword?: string
): Promise<RegistrationResponse> {
  const generatedPwd = teamPassword || generateTeamPassword();
  setLocalTeamPassword(teamId, generatedPwd);

  if (!isSupabaseConfigured || !supabase) {
    return { success: false, teamId, teamPassword: generatedPwd, message: 'Supabase is not configured.' };
  }

  const members = [form.member1Name, form.member2Name, form.member3Name].filter(
    (m): m is string => Boolean(m && m.trim())
  );

  const memberDetails = [
    { name: form.member1Name, email: form.member1Email, phone: form.member1Phone, designation: form.member1Year },
    { name: form.member2Name, email: form.member2Email, phone: form.member2Phone, designation: form.member2Year },
    { name: form.member3Name, email: form.member3Email, phone: form.member3Phone, designation: form.member3Year },
  ].filter((m) => Boolean(m.name && m.name.trim()));

  // Skip guaranteed-failing direct `receipts` bucket upload for non-staff registrants;
  // staff accounts still upload directly to private Storage when authorized.
  let receiptUrl: string | null = null;
  let idCardUrl: string | null = null;
  const pendingUploads: Array<{ docType: 'receipt' | 'id_card'; name: string; dataUrl: string }> = [];
  let canDirectUpload = false;
  try {
    const { data: sessionRes } = await supabase.auth.getSession();
    const sessionEmail = sessionRes?.session?.user?.email?.trim().toLowerCase() || '';
    if (sessionEmail) {
      const access = accessListCacheData || [];
      canDirectUpload = isPrimaryAdmin(sessionEmail) || access.some((a) => a.email === sessionEmail && (a.role === 'admin' || a.role === 'coordinator'));
    }
  } catch {}

  if (canDirectUpload) {
    try {
      const { uploadDataUrlToStorage } = await import('./storageService');
      if (form.paymentScreenshotBase64) {
        const up = await uploadDataUrlToStorage(
          'receipts',
          `receipts/${teamId}`,
          form.paymentScreenshotName || 'receipt.jpg',
          form.paymentScreenshotBase64
        );
        if (up.ok && up.path) receiptUrl = up.path;
        else pendingUploads.push({ docType: 'receipt', name: form.paymentScreenshotName || 'receipt.jpg', dataUrl: form.paymentScreenshotBase64 });
      }
      if (form.collegeIdCardBase64) {
        const up = await uploadDataUrlToStorage(
          'receipts',
          `id-cards/${teamId}`,
          form.collegeIdCardName || 'id_card.jpg',
          form.collegeIdCardBase64
        );
        if (up.ok && up.path) idCardUrl = up.path;
        else pendingUploads.push({ docType: 'id_card', name: form.collegeIdCardName || 'id_card.jpg', dataUrl: form.collegeIdCardBase64 });
      }
    } catch {
      if (form.paymentScreenshotBase64 && !receiptUrl) {
        pendingUploads.push({ docType: 'receipt', name: form.paymentScreenshotName || 'receipt.jpg', dataUrl: form.paymentScreenshotBase64 });
      }
      if (form.collegeIdCardBase64 && !idCardUrl) {
        pendingUploads.push({ docType: 'id_card', name: form.collegeIdCardName || 'id_card.jpg', dataUrl: form.collegeIdCardBase64 });
      }
    }
  } else {
    if (form.paymentScreenshotBase64) {
      pendingUploads.push({ docType: 'receipt', name: form.paymentScreenshotName || 'receipt.jpg', dataUrl: form.paymentScreenshotBase64 });
    }
    if (form.collegeIdCardBase64) {
      pendingUploads.push({ docType: 'id_card', name: form.collegeIdCardName || 'id_card.jpg', dataUrl: form.collegeIdCardBase64 });
    }
  }

  const baseRow = {
    team_id: teamId,
    team_name: form.teamName,
    track: form.track,
    college: form.college,
    college_type: form.collegeType,
    participant_category: form.participantCategory ?? 'student',
    leader_name: form.leaderName,
    leader_email: form.leaderEmail,
    leader_phone: form.leaderPhone,
    leader_designation: form.leaderYear,
    members,
    member_details: memberDetails,
    total_fee: form.totalFee,
    txn_id: form.txnId ?? null,
    internal_reg_no: form.internalRegNo ?? null,
    // Keep public.teams ultra-slim: never write inline Base64 on initial INSERT.
    // Docs upload directly to private Storage (or Edge Function) right after commit;
    // Base64 is only persisted as a last-resort fallback if Storage upload fails.
    payment_screenshot_base64: null,
    college_id_card_base64: null,
    college_id_card_name: form.collegeIdCardName ?? null,
  };

  const extendedRow = {
    ...baseRow,
    team_password: generatedPwd,
    payment_screenshot_url: receiptUrl,
    college_id_card_url: idCardUrl,
    ...(form.idempotencyKey ? { idempotency_key: form.idempotencyKey } : {}),
  };

  let { error } = await supabase.from('teams').insert(extendedRow);
  if (error && (error.code === '42703' || error.message.toLowerCase().includes('idempotency_key'))) {
    const { idempotency_key: _omit, ...withoutIdem } = extendedRow as Record<string, unknown>;
    const retryIdem = await supabase.from('teams').insert(withoutIdem);
    error = retryIdem.error;
  }
  if (error && (error.message.toLowerCase().includes('team_password') || error.message.toLowerCase().includes('_url'))) {
    const retry = await supabase.from('teams').insert(baseRow);
    error = retry.error;
  }

  if (error) {
    const rawMsg = error.message || '';
    if (rawMsg.includes('DUPLICATE_UTR')) {
      return {
        success: false,
        message:
          'DUPLICATE_UTR: This UPI Transaction / UTR ID has already been submitted by another team. Please enter your own unique transaction ID.',
      };
    }
    if (rawMsg.includes('DUPLICATE_LEADER')) {
      return {
        success: false,
        message:
          'DUPLICATE_LEADER: A team is already registered with this Google account. Open your Digital Pass or sign in to view your team.',
      };
    }
    if (rawMsg.includes('RATE_LIMITED')) {
      return {
        success: false,
        message:
          'RATE_LIMITED: Too many registration attempts from this account. Please wait a few minutes and try again.',
      };
    }
    if (
      rawMsg.includes('INVALID_FEE') ||
      rawMsg.includes('INVALID_UTR') ||
      rawMsg.includes('INVALID_TEAM_SIZE') ||
      rawMsg.includes('LEADER_EMAIL_MISMATCH') ||
      rawMsg.includes('INVALID_TEAM_ID') ||
      rawMsg.includes('UNAUTHENTICATED')
    ) {
      return { success: false, message: rawMsg };
    }
    if (
      rawMsg.includes('REGISTRATIONS_CLOSED') ||
      rawMsg.toLowerCase().includes('row-level security policy')
    ) {
      return {
        success: false,
        message: rawMsg.includes('REGISTRATIONS_CLOSED')
          ? rawMsg
          : 'REGISTRATIONS_CLOSED: Registrations are officially closed by the organizer. No new submissions can be accepted. If you already completed payment while registration was closing, please contact the organizers with your UTR/transaction ID and screenshot.',
      };
    }
    return { success: false, message: rawMsg };
  }

  // Upload pending documents in parallel via Edge Function with 1 jittered transient retry.
  // Avoid dead non-staff `teams.update()` Base64 fallback (blocked by RLS) and report failures honestly.
  let receiptUploadFailed = false;
  let idCardUploadFailed = false;
  if (pendingUploads.length > 0) {
    const uploadResults = await Promise.allSettled(
      pendingUploads.map(async (pending) => {
        const mimeMatch = pending.dataUrl.match(/^data:(.*?);/);
        const mimeType = mimeMatch?.[1] || 'image/jpeg';
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            const upRes = await supabase!.functions.invoke('upload-registration-doc', {
              body: {
                teamId,
                teamPassword: generatedPwd,
                docType: pending.docType,
                fileName: pending.name,
                mimeType,
                base64Data: pending.dataUrl,
              },
            });
            if (!upRes.error && Boolean((upRes.data as { ok?: boolean } | null)?.ok)) {
              return { docType: pending.docType, ok: true };
            }
          } catch {}
          if (attempt === 0) {
            await new Promise((r) => setTimeout(r, 350 + Math.floor(Math.random() * 400)));
          }
        }
        return { docType: pending.docType, ok: false };
      })
    );
    uploadResults.forEach((res, idx) => {
      const docType = pendingUploads[idx].docType;
      const ok = res.status === 'fulfilled' && res.value.ok;
      if (!ok) {
        if (docType === 'receipt') receiptUploadFailed = true;
        if (docType === 'id_card') idCardUploadFailed = true;
      }
    });
  }

  invalidateTeamsCache();
  invalidateMyRegisteredTeamCache();
  void import('./platformService')
    .then((m) => m.invalidateProblemStatementUsageCache())
    .catch(() => {});
  return {
    success: true,
    teamId,
    teamPassword: generatedPwd,
    message: 'Registered in Supabase.',
    receiptUploadFailed,
    idCardUploadFailed,
  };
}

/**
 * Normalize a Pass ID when someone types spaces or drops hyphens (e.g. "syn26 9ycx nr6c").
 */
function normalizePassIdCandidate(raw: string): string {
  const compact = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (compact.startsWith('SYN26') && compact.length === 13) {
    return `SYN26-${compact.slice(5, 9)}-${compact.slice(9, 13)}`;
  }
  return raw.trim().toUpperCase();
}

/**
 * Multi-field fast lookup against Supabase with automatic single retry on transient failure.
 * Uses slim status columns (~300 bytes) instead of Base64 blobs (~40 KB) so lookups stay <200ms
 * under 500+ concurrent users. Never exposes team_password or team_password_hash.
 */
async function runWithTimeoutAndRetry<T>(
  fn: () => Promise<T>,
  timeoutMs = 4500,
  retries = 1
): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([
        fn(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Supabase lookup timed out')), timeoutMs);
        }),
      ]);
      return result;
    } catch (err) {
      lastErr = err;
      if (attempt < retries) {
        // Jittered backoff prevents synchronized retry storms under burst load
        await new Promise((r) => setTimeout(r, 150 + Math.floor(Math.random() * 250)));
      }
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  throw lastErr;
}

const TEAM_TICKET_LOOKUP_COLUMNS = [
  'team_id',
  'team_name',
  'track',
  'college',
  'college_type',
  'participant_category',
  'leader_name',
  'leader_email',
  'leader_phone',
  'leader_designation',
  'members',
  'member_details',
  'checked_in',
  'checkin_time',
  'registered_at',
  'total_fee',
  'txn_id',
  'internal_reg_no',
  'payment_screenshot_url',
  'college_id_card_url',
  'college_id_card_name',
  'verified_by',
  'certificate_status',
  'certificate_emailed_at',
  'problem_statement',
  'problem_statement_code',
  'problem_statement_locked',
  'submission_repo_url',
  'submission_demo_url',
  'submission_deck_url',
  'submission_summary',
  'submission_tech_stack',
  'submitted_at',
  'submission_edit_unlocked',
].join(',');

export async function fetchTicketFromSupabase(
  query: string
): Promise<TeamTicket | null> {
  if (!isSupabaseConfigured || !supabase) return null;
  const clean = query.trim();
  if (!clean) return null;
  const client = supabase;

  return runWithTimeoutAndRetry(async () => {
    const normalizedId = normalizePassIdCandidate(clean);
    const digits = clean.replace(/\D/g, '');
    const isEmail = clean.includes('@');
    const isPassId = normalizedId.startsWith('SYN26-') || clean.toUpperCase().startsWith('SYN-');

    const tryQuery = async (builder: PromiseLike<{ data: any; error: any }>) => {
      const { data, error } = await builder;
      if (error) throw new Error(error.message);
      return Array.isArray(data) ? data[0] ?? null : data ?? null;
    };

    const runMulti = async (cols: string) => {
      let row: any = null;

      // 1. Primary-key exact lookup (fastest, hits B-tree PK index in O(log N))
      if (isPassId) {
        row = await tryQuery(
          client.from('teams').select(cols).eq('team_id', normalizedId).limit(1)
        );
        if (!row) {
          row = await tryQuery(
            client.from('teams').select(cols).ilike('team_id', normalizedId).limit(1)
          );
        }
      }

      // 2. Leader email lookup (hits idx_teams_leader_email)
      if (!row && isEmail) {
        row = await tryQuery(
          client
            .from('teams')
            .select(cols)
            .ilike('leader_email', clean)
            .order('checked_in', { ascending: false })
            .order('registered_at', { ascending: false })
            .limit(1)
        );
      }

      // 3. Exact team name lookup
      if (!row && !isEmail) {
        row = await tryQuery(
          client
            .from('teams')
            .select(cols)
            .ilike('team_name', clean)
            .order('checked_in', { ascending: false })
            .order('registered_at', { ascending: false })
            .limit(1)
        );
      }

      // 4. Phone number lookup (last 10 digits, prevents empty-string false matches)
      if (!row && digits.length >= 8) {
        const tail = digits.slice(-10);
        row = await tryQuery(
          client
            .from('teams')
            .select(cols)
            .ilike('leader_phone', `%${tail}`)
            .order('checked_in', { ascending: false })
            .order('registered_at', { ascending: false })
            .limit(1)
        );
      }

      // 5. Fallback partial team_id check (if user omitted SYN26- prefix, e.g. "9YCX-NR6C")
      if (!row && !isEmail && clean.length >= 4 && !clean.includes(' ')) {
        row = await tryQuery(
          client
            .from('teams')
            .select(cols)
            .ilike('team_id', `%${clean}%`)
            .limit(1)
        );
      }

      return row;
    };

    // Anonymous / public visitors always use the data-minimized Digital Pass RPC directly
    // (avoids unnecessary 401/403 queries and never exposes private team fields).
    let hasSession = false;
    try {
      const { data: sessData } = await client.auth.getSession();
      hasSession = Boolean(sessData?.session?.access_token);
    } catch {}

    if (!hasSession) {
      return fetchPublicPassFromSupabase(normalizedId || clean);
    }

    let matchedRow: any = null;
    try {
      matchedRow = await runMulti(TEAM_TICKET_LOOKUP_COLUMNS);
    } catch {
      try {
        matchedRow = await runMulti(TEAM_LIST_COLUMNS);
      } catch {
        // Under strict RLS, non-staff authenticated users fall through to minimized RPC
      }
    }

    if (matchedRow) return mapRowToTeamTicket(matchedRow);

    // Data-minimized Digital Pass RPC (works safely under strict RLS)
    const publicPass = await fetchPublicPassFromSupabase(normalizedId || clean);
    return publicPass;
  });
}

export async function fetchPublicPassFromSupabase(query: string): Promise<TeamTicket | null> {
  if (!isSupabaseConfigured || !supabase) return null;
  const clean = query.trim();
  if (!clean) return null;
  try {
    const { data, error } = await supabase.rpc('get_public_pass', { p_query: clean });
    if (!error && data?.ok && data?.pass) {
      return mapRowToTeamTicket(data.pass);
    }
  } catch {}
  return null;
}

/**
 * Direct live search against Supabase for Organizer Desk fallback when local cache misses.
 * Safely escapes PostgREST filter characters and returns slim columns only.
 */
export async function searchTeamsInSupabase(query: string, limit = 25): Promise<TeamTicket[]> {
  if (!isSupabaseConfigured || !supabase) return [];
  const raw = query.trim();
  if (!raw) return [];
  const safe = raw.replace(/[,()%*\\]/g, '').trim();
  if (!safe) return [];
  const client = supabase;

  return runWithTimeoutAndRetry(async () => {
    const normalizedId = normalizePassIdCandidate(safe);
    const digits = safe.replace(/\D/g, '');
    const clauses = [
      `team_id.ilike.%${normalizedId}%`,
      `team_name.ilike.%${safe}%`,
      `leader_name.ilike.%${safe}%`,
      `leader_email.ilike.%${safe}%`,
      `college.ilike.%${safe}%`,
    ];
    if (digits.length >= 4) {
      clauses.push(`leader_phone.ilike.%${digits.slice(-10)}%`);
    }

    const { data, error } = await client
      .from('teams')
      .select(TEAM_LIST_COLUMNS_FULL)
      .or(clauses.join(','))
      .order('registered_at', { ascending: false })
      .limit(limit);

    if (error || !data) {
      const fallback = await client
        .from('teams')
        .select(TEAM_STATUS_COLUMNS)
        .or(clauses.join(','))
        .limit(limit);
      if (fallback.error || !fallback.data) return [];
      return fallback.data.map(mapRowToTeamTicket);
    }
    return data.map(mapRowToTeamTicket);
  });
}

/**
 * Lightweight team status fetch for high-concurrency Team Portal polling.
 * Excludes inline Base64 payment/ID images and team_password (~300 bytes vs ~40 KB).
 */
const TEAM_STATUS_COLUMNS = [
  'team_id',
  'team_name',
  'track',
  'college',
  'college_type',
  'participant_category',
  'leader_name',
  'leader_email',
  'leader_phone',
  'members',
  'checked_in',
  'checkin_time',
  'certificate_status',
  'certificate_emailed_at',
  'problem_statement',
  'problem_statement_code',
  'problem_statement_locked',
  'submission_repo_url',
  'submission_demo_url',
  'submission_deck_url',
  'submission_summary',
  'submission_tech_stack',
  'submitted_at',
  'submission_edit_unlocked',
  'registration_edit_unlocked',
].join(',');

export async function fetchTeamStatusFromSupabase(
  teamId: string
): Promise<TeamTicket | null> {
  if (!isSupabaseConfigured || !supabase) return null;

  let res = await supabase
    .from('teams')
    .select(TEAM_STATUS_COLUMNS)
    .eq('team_id', teamId)
    .maybeSingle();

  if (res.error) {
    // Graceful fallback if optional migration columns aren't present
    res = await supabase
      .from('teams')
      .select(TEAM_LIST_COLUMNS)
      .eq('team_id', teamId)
      .maybeSingle();
  }

  if (res.error || !res.data) return null;
  return mapRowToTeamTicket(res.data);
}

const TEAM_LIST_COLUMNS = [
  'team_id',
  'team_name',
  'track',
  'college',
  'college_type',
  'participant_category',
  'leader_name',
  'leader_email',
  'leader_phone',
  'leader_designation',
  'members',
  'checked_in',
  'checkin_time',
  'registered_at',
  'total_fee',
  'txn_id',
  'internal_reg_no',
  'verified_by',
  'certificate_status',
  'problem_statement',
  'problem_statement_locked',
].join(',');

const TEAM_LIST_COLUMNS_WITH_PWD = [
  'team_id',
  'team_name',
  'track',
  'college',
  'college_type',
  'participant_category',
  'leader_name',
  'leader_email',
  'leader_phone',
  'leader_designation',
  'members',
  'checked_in',
  'checkin_time',
  'registered_at',
  'total_fee',
  'txn_id',
  'internal_reg_no',
  'verified_by',
  'certificate_status',
  'problem_statement',
  'problem_statement_locked',
].join(',');

const TEAM_LIST_COLUMNS_FULL = [
  'team_id',
  'team_name',
  'track',
  'college',
  'college_type',
  'participant_category',
  'leader_name',
  'leader_email',
  'leader_phone',
  'leader_designation',
  'members',
  'checked_in',
  'checkin_time',
  'registered_at',
  'total_fee',
  'txn_id',
  'internal_reg_no',
  'verified_by',
  'certificate_status',
  'certificate_emailed_at',
  'problem_statement',
  'problem_statement_code',
  'problem_statement_locked',
  'payment_screenshot_url',
  'college_id_card_url',
  'submission_repo_url',
  'submission_demo_url',
  'submission_deck_url',
  'submission_summary',
  'submission_tech_stack',
  'submitted_at',
  'submission_edit_unlocked',
  'registration_edit_unlocked',
  'payment_status',
  'payment_note',
  'payment_verified_by',
  'payment_verified_at',
].join(',');

const TEAM_LIST_COLUMNS_WITH_ADDON = [
  TEAM_LIST_COLUMNS_FULL,
  'addon_fee_amount',
  'addon_txn_id',
  'addon_payment_screenshot_url',
].join(',');

const TEAM_DETAIL_COLUMNS_NO_BLOBS = [
  TEAM_LIST_COLUMNS_WITH_ADDON,
  'payment_history',
  'member_details',
].join(',');

// High-speed 30s SWR micro-cache + in-flight request deduplication for ultra-low teams egress
let teamsCacheData: TeamTicket[] | null = null;
let teamsCacheTs = 0;
let teamsInFlight: Promise<TeamTicket[]> | null = null;
const TEAMS_CACHE_TTL_MS = 60_000;

export function invalidateTeamsCache(): void {
  teamsCacheData = null;
  teamsCacheTs = 0;
}

export async function listTeamsFromSupabase(limit = 1000, forceRefresh = false): Promise<TeamTicket[]> {
  if (!isSupabaseConfigured || !supabase) return [];
  const now = Date.now();
  if (!forceRefresh && teamsCacheData && now - teamsCacheTs < TEAMS_CACHE_TTL_MS) {
    return teamsCacheData;
  }
  if (!forceRefresh && teamsInFlight) {
    return teamsInFlight;
  }

  const run = async (): Promise<TeamTicket[]> => {
    const PAGE_SIZE = 500;
    const maxRows = Math.max(1, limit);
    const selectOrder = [
      TEAM_LIST_COLUMNS_WITH_ADDON,
      TEAM_LIST_COLUMNS_FULL,
      TEAM_LIST_COLUMNS_WITH_PWD,
      TEAM_LIST_COLUMNS,
    ];
    let activeSelect = selectOrder[0];
    const allRows: any[] = [];

    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    for (let offset = 0; offset < maxRows; offset += PAGE_SIZE) {
      const end = Math.min(maxRows - 1, offset + PAGE_SIZE - 1);
      let res = await supabase!
        .from('teams')
        .select(activeSelect)
        .order('registered_at', { ascending: false })
        .range(offset, end);

      if (offset === 0 && res.error) {
        for (let i = 1; i < selectOrder.length; i++) {
          const msg = res.error.message.toLowerCase();
          if (res.error.code === '42703' || msg.includes('does not exist') || msg.includes('addon_') || msg.includes('payment_history') || msg.includes('team_password')) {
            activeSelect = selectOrder[i];
            res = await supabase!
              .from('teams')
              .select(activeSelect)
              .order('registered_at', { ascending: false })
              .range(offset, end);
            if (!res.error) break;
          } else {
            break;
          }
        }
      }

      if (res.error || !res.data) {
        trafficController.recordSample({
          op: 'teams_list_page',
          priority: 2,
          durationMs: (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0,
          ok: false,
        });
        if (offset === 0) return [];
        break;
      }
      allRows.push(...res.data);
      if (res.data.length < end - offset + 1) break;
    }

    trafficController.recordSample({
      op: 'teams_list_page',
      priority: 2,
      durationMs: (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0,
      ok: true,
    });
    const mapped = allRows.map(mapRowToTeamTicket);
    teamsCacheData = mapped;
    teamsCacheTs = Date.now();
    return mapped;
  };

  teamsInFlight = run().finally(() => {
    teamsInFlight = null;
  });
  return teamsInFlight;
}

/**
 * Lazy-load payment proof, college ID card, and full member details for a single team
 * when opening the Team Details modal (keeps the main roster query lightweight).
 */
export async function fetchTeamProofsFromSupabase(teamId: string): Promise<{
  paymentScreenshotUrl?: string;
  paymentScreenshotBase64?: string;
  addonFeeAmount?: number;
  addonTxnId?: string;
  addonPaymentScreenshotUrl?: string;
  paymentHistory?: TeamTicket['paymentHistory'];
  collegeIdCardUrl?: string;
  collegeIdCardBase64?: string;
  memberDetails?: TeamTicket['memberDetails'];
} | null> {
  if (!isSupabaseConfigured || !supabase || !teamId) return null;
  let { data, error } = await supabase
    .from('teams')
    .select(
      'payment_screenshot_url, payment_screenshot_base64, addon_fee_amount, addon_txn_id, addon_payment_screenshot_url, payment_history, college_id_card_url, college_id_card_base64, member_details'
    )
    .eq('team_id', teamId)
    .maybeSingle();
  if (error && (error.code === '42703' || error.message.toLowerCase().includes('addon_') || error.message.toLowerCase().includes('payment_history'))) {
    const fallback = await supabase
      .from('teams')
      .select(
        'payment_screenshot_url, payment_screenshot_base64, college_id_card_url, college_id_card_base64, member_details'
      )
      .eq('team_id', teamId)
      .maybeSingle();
    data = fallback.data as any;
    error = fallback.error;
  }
  if (error || !data) return null;
  return {
    paymentScreenshotUrl: data.payment_screenshot_url ?? undefined,
    paymentScreenshotBase64: data.payment_screenshot_base64 ?? undefined,
    addonFeeAmount: (data as any).addon_fee_amount != null ? Number((data as any).addon_fee_amount) : undefined,
    addonTxnId: (data as any).addon_txn_id ?? undefined,
    addonPaymentScreenshotUrl: (data as any).addon_payment_screenshot_url ?? undefined,
    paymentHistory: Array.isArray((data as any).payment_history) ? (data as any).payment_history : undefined,
    collegeIdCardUrl: data.college_id_card_url ?? undefined,
    collegeIdCardBase64: data.college_id_card_base64 ?? undefined,
    memberDetails: Array.isArray(data.member_details) ? data.member_details : undefined,
  };
}

function isAuthOrPolicyError(err: { code?: string; message?: string } | null | undefined): boolean {
  const code = String(err?.code || '').trim();
  const msg = String(err?.message || '').toUpperCase();
  return (
    code === '42501' ||
    code === 'PGRST301' ||
    code === '401' ||
    code === '403' ||
    msg.includes('JWT') ||
    msg.includes('UNAUTHORIZED') ||
    msg.includes('FORBIDDEN') ||
    msg.includes('ROW-LEVEL SECURITY') ||
    msg.includes('SECURITY_LOCKDOWN') ||
    msg.includes('COLUMN_FORBIDDEN') ||
    msg.includes('SOFT_DELETED') ||
    msg.includes('INVALID_SIGNATURE') ||
    msg.includes('PASS_REVOKED') ||
    msg.includes('SIGNATURE_REQUIRED')
  );
}

export async function issueSignedQrPassInSupabase(teamId: string): Promise<{
  ok: boolean;
  payload?: string;
  keyId?: string;
  issuedAt?: number;
  code?: string;
  message?: string;
}> {
  if (!isSupabaseConfigured || !supabase) {
    return { ok: false, code: 'UNCONFIGURED', message: 'Supabase is not configured.' };
  }
  const cleanId = String(teamId || '').trim().toUpperCase();
  if (!cleanId) return { ok: false, code: 'INVALID_TEAM', message: 'Valid team ID required.' };
  const { data, error } = await supabase.rpc('issue_signed_qr_pass', { p_team_id: cleanId });
  if (error) {
    return { ok: false, code: error.code || 'RPC_ERROR', message: error.message };
  }
  if (!data || typeof data !== 'object' || (data as any).ok !== true) {
    return {
      ok: false,
      code: (data as any)?.code || 'ISSUE_FAILED',
      message: (data as any)?.message || 'Unable to issue signed QR pass.',
    };
  }
  return {
    ok: true,
    payload: String((data as any).payload || ''),
    keyId: String((data as any).keyId || ''),
    issuedAt: Number((data as any).issuedAt || 0),
  };
}

export async function recordAttendanceAtomicInSupabase(
  qrOrTeamId: string,
  requireSignature = false
): Promise<{
  ok: boolean;
  alreadyCheckedIn?: boolean;
  verificationMethod?: string;
  team?: TeamTicket;
  code?: string;
  message?: string;
}> {
  if (!isSupabaseConfigured || !supabase) {
    return { ok: false, code: 'UNCONFIGURED', message: 'Supabase is not configured.' };
  }
  const raw = String(qrOrTeamId || '').trim();
  if (!raw) return { ok: false, code: 'INVALID_PASS', message: 'QR payload or Team ID is required.' };
  const isSignedV3 = raw.startsWith('SYN26Q3.');
  const { data, error } = await supabase.rpc('record_attendance_atomic', {
    p_qr_or_team_id: raw,
    p_require_signature: requireSignature,
  });
  if (error) {
    const missingRpc =
      error.code === 'PGRST202' ||
      error.message.toLowerCase().includes('could not find the function') ||
      error.message.toLowerCase().includes('does not exist');
    if (missingRpc && !isSignedV3 && !requireSignature) {
      const legacy = await setTeamCheckinPartialInSupabase(raw, true, 'verified_staff');
      return {
        ok: legacy.ok,
        verificationMethod: 'legacy_team_id_fallback',
        message: legacy.message,
      };
    }
    return { ok: false, code: error.code || 'RPC_ERROR', message: error.message };
  }
  if (!data || typeof data !== 'object' || (data as any).ok !== true) {
    return {
      ok: false,
      code: (data as any)?.code || 'REJECTED',
      message: (data as any)?.message || 'Attendance verification rejected.',
    };
  }
  invalidateTeamsCache();
  return {
    ok: true,
    alreadyCheckedIn: Boolean((data as any).alreadyCheckedIn),
    verificationMethod: String((data as any).verificationMethod || 'hmac_sha256_v3'),
    team: (data as any).team ? mapRowToTeamTicket((data as any).team) : undefined,
  };
}

export async function unmarkAttendanceAtomicInSupabase(
  teamId: string
): Promise<{ ok: boolean; team?: TeamTicket; code?: string; message?: string }> {
  if (!isSupabaseConfigured || !supabase) {
    return { ok: false, code: 'UNCONFIGURED', message: 'Supabase is not configured.' };
  }
  const cleanId = String(teamId || '').trim().toUpperCase();
  const { data, error } = await supabase.rpc('unmark_attendance_atomic', { p_team_id: cleanId });
  if (error) {
    const missingRpc =
      error.code === 'PGRST202' ||
      error.message.toLowerCase().includes('could not find the function') ||
      error.message.toLowerCase().includes('does not exist');
    if (missingRpc) {
      const legacy = await setTeamCheckinPartialInSupabase(cleanId, false, '');
      return { ok: legacy.ok, message: legacy.message };
    }
    return { ok: false, code: error.code || 'RPC_ERROR', message: error.message };
  }
  if (!data || typeof data !== 'object' || (data as any).ok !== true) {
    return {
      ok: false,
      code: (data as any)?.code || 'REJECTED',
      message: (data as any)?.message || 'Unable to revert attendance.',
    };
  }
  invalidateTeamsCache();
  return {
    ok: true,
    team: (data as any).team ? mapRowToTeamTicket((data as any).team) : undefined,
  };
}

export async function setCheckinInSupabase(
  teamId: string,
  checkedIn: boolean,
  verifiedBy?: string
): Promise<{ ok: boolean; queued?: boolean; message?: string }> {
  if (!isSupabaseConfigured || !supabase) {
    return { ok: false, message: 'Supabase is not configured.' };
  }

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    enqueueOfflineCheckin({
      teamId,
      checkedIn,
      verifiedBy,
      queuedAt: new Date().toISOString(),
    });
    return { ok: false, queued: true, message: 'Offline: attendance queued for sync (NOT confirmed yet).' };
  }

  const { error } = await supabase
    .from('teams')
    .update({
      checked_in: checkedIn,
      checkin_time: checkedIn ? new Date().toISOString() : null,
      verified_by: verifiedBy ?? null,
    })
    .eq('team_id', teamId);

  if (error) {
    if (isAuthOrPolicyError(error)) {
      return { ok: false, queued: false, message: error.message };
    }
    enqueueOfflineCheckin({
      teamId,
      checkedIn,
      verifiedBy,
      queuedAt: new Date().toISOString(),
    });
    return { ok: false, queued: true, message: error.message };
  }

  invalidateTeamsCache();
  return { ok: true };
}

/**
 * Flushes any queued offline check-in/uncheck operations to Supabase.
 */
export async function flushOfflineCheckinQueue(): Promise<{ synced: number; remaining: number; conflicts: number }> {
  if (!isSupabaseConfigured || !supabase) {
    return { synced: 0, remaining: getOfflineQueue().length, conflicts: 0 };
  }
  const queue = getOfflineQueue();
  if (queue.length === 0) return { synced: 0, remaining: 0, conflicts: 0 };

  const failed: OfflineCheckinOp[] = [];
  let synced = 0;
  let conflicts = 0;
  const MAX_RETRIES = 5;

  for (const op of queue) {
    // Conflict check: avoid overwriting a newer server check-in timestamp with a stale queued op
    const { data: currentRow } = await supabase
      .from('teams')
      .select('checked_in, checkin_time')
      .eq('team_id', op.teamId)
      .maybeSingle();

    if (currentRow?.checkin_time && op.queuedAt) {
      const serverMs = new Date(currentRow.checkin_time).getTime();
      const queuedMs = new Date(op.queuedAt).getTime();
      if (!Number.isNaN(serverMs) && !Number.isNaN(queuedMs) && serverMs > queuedMs) {
        conflicts++;
        continue; // Server state is newer; drop stale queued op
      }
    }

    const { error } = await supabase
      .from('teams')
      .update({
        checked_in: op.checkedIn,
        checkin_time: op.checkedIn ? op.queuedAt : null,
        verified_by: op.verifiedBy ?? null,
      })
      .eq('team_id', op.teamId);

    if (error) {
      const nextRetries = (op.retries || 0) + 1;
      if (nextRetries < MAX_RETRIES) {
        failed.push({ ...op, retries: nextRetries });
      } else {
        conflicts++;
      }
    } else {
      synced++;
    }
  }

  saveOfflineQueue(failed);
  return { synced, remaining: failed.length, conflicts };
}

let realtimeChannelSeq = 0;

function createResilientChannel(
  channelName: string,
  table: string,
  onPayload: (payload: any) => void,
  onStatusChange?: (status: 'SUBSCRIBED' | 'DISCONNECTED') => void,
  filter?: string
): () => void {
  if (!isSupabaseConfigured || !supabase) return () => {};

  const uniqueName = `${channelName}-${++realtimeChannelSeq}`;
  let disposed = false;
  let retryAttempt = 0;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let activeChannel: ReturnType<typeof supabase.channel> | null = null;

  const attach = () => {
    if (disposed || !supabase) return;
    if (activeChannel) {
      supabase.removeChannel(activeChannel);
      activeChannel = null;
    }
    const cfg: { event: '*'; schema: 'public'; table: string; filter?: string } = {
      event: '*',
      schema: 'public',
      table,
    };
    if (filter) cfg.filter = filter;

    activeChannel = supabase
      .channel(uniqueName)
      .on('postgres_changes', cfg, (payload) => {
        if (!disposed) onPayload(payload);
      })
      .subscribe((status) => {
        if (disposed) return;
        if (status === 'SUBSCRIBED') {
          retryAttempt = 0;
          trafficController.setRealtimeHealth('SUBSCRIBED');
          onStatusChange?.('SUBSCRIBED');
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          trafficController.setRealtimeHealth('DISCONNECTED');
          onStatusChange?.('DISCONNECTED');
          if (retryTimer) clearTimeout(retryTimer);
          const backoffMs = Math.min(30_000, 1_500 * Math.pow(2, retryAttempt)) + Math.floor(Math.random() * 1_000);
          retryAttempt = Math.min(retryAttempt + 1, 5);
          retryTimer = setTimeout(() => {
            if (!disposed) attach();
          }, backoffMs);
        }
      });
  };

  attach();

  return () => {
    disposed = true;
    if (retryTimer) clearTimeout(retryTimer);
    if (activeChannel && supabase) {
      supabase.removeChannel(activeChannel);
      activeChannel = null;
    }
    if (channelName === 'teams-realtime-sync') {
      trafficController.setRealtimeHealth('UNUSED');
    }
  };
}

/**
 * Subscribes to real-time INSERT/UPDATE events on the `teams` table with
 * exponential reconnect backoff and status reporting.
 */
export function subscribeToTeamsRealtime(
  onTeamChange: (ticket: TeamTicket, eventType: 'INSERT' | 'UPDATE') => void,
  onStatusChange?: (status: 'SUBSCRIBED' | 'DISCONNECTED') => void
): () => void {
  return createResilientChannel(
    'teams-realtime-sync',
    'teams',
    (payload) => {
      if ((payload.eventType === 'INSERT' || payload.eventType === 'UPDATE') && payload.new) {
        invalidateTeamsCache();
        onTeamChange(mapRowToTeamTicket(payload.new), payload.eventType);
      }
    },
    onStatusChange
  );
}


// ============================================================================
// ACCESS CONTROL (Primary Admin: kandukurijagan99@gmail.com)
// ============================================================================
export const PRIMARY_ADMIN_EMAIL = 'kandukurijagan99@gmail.com';

export type AccessRole = 'admin' | 'organizer' | 'coordinator' | 'reception' | 'verifier' | 'judge';

export interface AccessEntry {
  email: string;
  role: AccessRole;
  grantedBy: string;
  createdAt: string;
}

export function isPrimaryAdmin(email?: string | null): boolean {
  return (email || '').trim().toLowerCase() === PRIMARY_ADMIN_EMAIL;
}

let accessListCacheData: AccessEntry[] | null = null;
let accessListCacheTs = 0;
let accessListInFlight: Promise<AccessEntry[]> | null = null;
const ACCESS_LIST_CACHE_TTL_MS = 15_000;

export function invalidateAccessListCache(): void {
  accessListCacheData = null;
  accessListCacheTs = 0;
}

export async function fetchAccessList(forceRefresh = false): Promise<AccessEntry[]> {
  if (!isSupabaseConfigured || !supabase) return [];
  const now = Date.now();
  if (!forceRefresh && accessListCacheData && now - accessListCacheTs < ACCESS_LIST_CACHE_TTL_MS) {
    return accessListCacheData;
  }
  if (!forceRefresh && accessListInFlight) {
    return accessListInFlight;
  }

  const run = async (): Promise<AccessEntry[]> => {
    const { data: sessionData } = await supabase!.auth.getSession();
    if (!sessionData?.session) return [];

    const { data, error } = await supabase!
      .from('organizer_access')
      .select('email, role, granted_by, created_at')
      .order('created_at', { ascending: true });

    if (error || !data) return [];
    const mapped = data.map((row: any) => {
      const grantedRaw = String(row.granted_by || PRIMARY_ADMIN_EMAIL);
      const parts = grantedRaw.split(':');
      const explicitSubRole = parts[1] as AccessRole | undefined;
      const resolvedRole = explicitSubRole || (row.role as AccessRole);
      return {
        email: row.email,
        role: resolvedRole,
        grantedBy: parts[0] || PRIMARY_ADMIN_EMAIL,
        createdAt: row.created_at,
      };
    });
    accessListCacheData = mapped;
    accessListCacheTs = Date.now();
    return mapped;
  };

  accessListInFlight = run().finally(() => {
    accessListInFlight = null;
  });
  return accessListInFlight;
}

export async function grantAccess(
  actorEmail: string,
  targetEmail: string,
  role: AccessRole
): Promise<{ ok: boolean; message: string }> {
  if (!isPrimaryAdmin(actorEmail)) {
    return { ok: false, message: `Only ${PRIMARY_ADMIN_EMAIL} can grant access.` };
  }
  if (!isSupabaseConfigured || !supabase) {
    return { ok: false, message: 'Supabase is not configured.' };
  }

  const cleanTarget = targetEmail.trim().toLowerCase();
  if (!cleanTarget || !cleanTarget.includes('@')) {
    return { ok: false, message: 'Enter a valid email address.' };
  }

  const { error } = await supabase.from('organizer_access').upsert({
    email: cleanTarget,
    role,
    granted_by: PRIMARY_ADMIN_EMAIL,
  });

  if (error) {
    // Fallback if Supabase table still uses original ('admin','organizer','judge') check constraint
    const dbRole =
      role === 'coordinator' || role === 'reception' || role === 'verifier' ? 'organizer' : role;
    const { error: retryError } = await supabase.from('organizer_access').upsert({
      email: cleanTarget,
      role: dbRole,
      granted_by: `${PRIMARY_ADMIN_EMAIL}:${role}`,
    });
    if (retryError) {
      return { ok: false, message: retryError.message };
    }
  }
  invalidateAccessListCache();
  return { ok: true, message: `Granted ${role} access to ${cleanTarget} in Supabase!` };
}

export async function revokeAccess(
  actorEmail: string,
  targetEmail: string
): Promise<{ ok: boolean; message: string }> {
  if (!isPrimaryAdmin(actorEmail)) {
    return { ok: false, message: `Only ${PRIMARY_ADMIN_EMAIL} can revoke access.` };
  }
  const cleanTarget = targetEmail.trim().toLowerCase();
  if (cleanTarget === PRIMARY_ADMIN_EMAIL) {
    return { ok: false, message: 'Cannot revoke primary admin access.' };
  }
  if (!isSupabaseConfigured || !supabase) {
    return { ok: false, message: 'Supabase is not configured.' };
  }

  const { error } = await supabase
    .from('organizer_access')
    .delete()
    .eq('email', cleanTarget);

  if (error) return { ok: false, message: error.message };
  invalidateAccessListCache();
  return { ok: true, message: `Revoked access for ${cleanTarget}.` };
}

// ============================================================================
// JUDGING & LIVE LEADERBOARD (ONE-TIME LOCK + MAIN ADMIN UNLOCK)
// ============================================================================
const SCORE_LOCK_OVERRIDE_KEY = 'synora_score_lock_overrides_v1';

function getScoreLockOverrides(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(SCORE_LOCK_OVERRIDE_KEY);
    return raw ? (JSON.parse(raw) as Record<string, boolean>) : {};
  } catch {
    return {};
  }
}

function setScoreLockOverride(teamId: string, locked: boolean): void {
  try {
    const map = getScoreLockOverrides();
    map[teamId.toUpperCase()] = locked;
    localStorage.setItem(SCORE_LOCK_OVERRIDE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage errors
  }
}

export interface JudgeScore {
  teamId: string;
  innovation: number;
  execution: number;
  presentation: number;
  impact: number;
  totalScore: number;
  judgeEmail: string;
  remarks?: string;
  locked: boolean;
  updatedAt?: string;
}

function mapRowToJudgeScore(row: any): JudgeScore {
  const innovation = Number(row.innovation ?? 0);
  const execution = Number(row.execution ?? 0);
  const presentation = Number(row.presentation ?? 0);
  const impact = Number(row.impact ?? 0);
  const override = getScoreLockOverrides()[String(row.team_id || '').toUpperCase()];
  const locked =
    typeof row.locked === 'boolean'
      ? row.locked
      : typeof override === 'boolean'
      ? override
      : true;

  return {
    teamId: row.team_id,
    innovation,
    execution,
    presentation,
    impact,
    totalScore: Number(row.total_score ?? innovation + execution + presentation + impact),
    judgeEmail: row.judge_email ?? '',
    remarks: row.remarks ?? undefined,
    locked,
    updatedAt: row.updated_at ?? undefined,
  };
}

export async function checkTeamEvaluated(teamId: string): Promise<boolean> {
  if (!isSupabaseConfigured || !supabase) return false;
  const [singleRes, multiRes] = await Promise.all([
    supabase
      .from('judge_scores')
      .select('team_id', { count: 'exact', head: true })
      .eq('team_id', teamId),
    supabase
      .from('multi_judge_scores')
      .select('team_id', { count: 'exact', head: true })
      .eq('team_id', teamId),
  ]);
  return (
    (!singleRes.error && (singleRes.count ?? 0) > 0) ||
    (!multiRes.error && (multiRes.count ?? 0) > 0)
  );
}

export async function fetchTeamJudgeScore(teamId: string): Promise<JudgeScore | null> {
  if (!isSupabaseConfigured || !supabase) return null;
  const { data, error } = await supabase
    .from('judge_scores')
    .select('*')
    .eq('team_id', teamId)
    .maybeSingle();

  if (error || !data) return null;
  return mapRowToJudgeScore(data);
}

export async function fetchJudgeScores(): Promise<JudgeScore[]> {
  if (!isSupabaseConfigured || !supabase) return [];
  const { data, error } = await supabase
    .from('judge_scores')
    .select('*')
    .order('total_score', { ascending: false });

  if (error || !data) return [];
  return data.map(mapRowToJudgeScore);
}

export async function upsertJudgeScore(
  score: Omit<JudgeScore, 'totalScore' | 'updatedAt' | 'locked'>
): Promise<{ ok: boolean; score?: JudgeScore; message?: string }> {
  if (!isSupabaseConfigured || !supabase) {
    return { ok: false, message: 'Supabase is not configured.' };
  }

  // Enforce one-time marks entry per judge unless Main Admin unlocked this team
  const existing = await fetchTeamJudgeScore(score.teamId);
  const sameJudge =
    existing &&
    (existing.judgeEmail || '').trim().toLowerCase() === score.judgeEmail.trim().toLowerCase();
  if (existing && existing.locked && sameJudge) {
    return {
      ok: false,
      message: `Marks for ${score.teamId} are locked. Only ${PRIMARY_ADMIN_EMAIL} can grant permission to change marks.`,
    };
  }

  const basePayload = {
    team_id: score.teamId,
    innovation: score.innovation,
    execution: score.execution,
    presentation: score.presentation,
    impact: score.impact,
    judge_email: score.judgeEmail,
    remarks: score.remarks ?? null,
    updated_at: new Date().toISOString(),
  };

  let res = await supabase
    .from('judge_scores')
    .upsert({ ...basePayload, locked: true })
    .select('*')
    .maybeSingle();

  // Graceful fallback if 'locked' column wasn't added in SQL yet
  if (res.error && res.error.message.toLowerCase().includes('locked')) {
    res = await supabase
      .from('judge_scores')
      .upsert(basePayload)
      .select('*')
      .maybeSingle();
  }

  if (res.error) return { ok: false, message: res.error.message };

  setScoreLockOverride(score.teamId, true);

  const saved: JudgeScore = res.data
    ? mapRowToJudgeScore(res.data)
    : {
        ...score,
        totalScore: score.innovation + score.execution + score.presentation + score.impact,
        locked: true,
        updatedAt: basePayload.updated_at,
      };

  return { ok: true, score: saved };
}

export async function unlockJudgeScore(
  actorEmail: string,
  teamId: string
): Promise<{ ok: boolean; message: string }> {
  if (!isPrimaryAdmin(actorEmail)) {
    return {
      ok: false,
      message: `Only ${PRIMARY_ADMIN_EMAIL} can grant permission to change marks.`,
    };
  }
  if (!isSupabaseConfigured || !supabase) {
    return { ok: false, message: 'Supabase is not configured.' };
  }

  setScoreLockOverride(teamId, false);
  const { error } = await supabase
    .from('judge_scores')
    .update({ locked: false })
    .eq('team_id', teamId);

  if (error && !error.message.toLowerCase().includes('locked')) {
    return { ok: false, message: error.message };
  }

  return {
    ok: true,
    message: `Marks unlocked for ${teamId}. Judge can now submit one updated score.`,
  };
}

export function subscribeToScoresRealtime(
  onScoreChange: (score: JudgeScore) => void,
  onStatusChange?: (status: 'SUBSCRIBED' | 'DISCONNECTED') => void
): () => void {
  return createResilientChannel(
    'judge-scores-realtime',
    'judge_scores',
    (payload) => {
      if ((payload.eventType === 'INSERT' || payload.eventType === 'UPDATE') && payload.new) {
        onScoreChange(mapRowToJudgeScore(payload.new));
      }
    },
    onStatusChange
  );
}


// ============================================================================
// TEAM PORTAL (LOGIN, ONE-TIME PROBLEM STATEMENT LOCK, CERTIFICATES)
// ============================================================================
function toIsoTimestampOrNull(value?: string): string | null {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? new Date().toISOString() : parsed.toISOString();
}

function toSupabaseTeamRow(ticket: TeamTicket) {
  const row: Record<string, any> = {
    team_id: ticket.teamId,
    team_name: ticket.teamName,
    track: ticket.track ?? null,
    college: ticket.college,
    college_type: ticket.collegeType ?? 'external',
    participant_category: ticket.participantCategory ?? 'student',
    leader_name: ticket.leaderName,
    leader_email: ticket.leaderEmail,
    leader_phone: ticket.leaderPhone ?? null,
    leader_designation: ticket.leaderDesignation ?? null,
    members: Array.isArray(ticket.members) ? ticket.members : [],
    checked_in: Boolean(ticket.checkedIn),
    checkin_time: ticket.checkedIn ? toIsoTimestampOrNull(ticket.checkinTime) ?? new Date().toISOString() : null,
    total_fee: ticket.totalFee ?? 0,
    txn_id: ticket.txnId ?? null,
    internal_reg_no: ticket.internalRegNo ?? null,
    verified_by: ticket.verifiedBy ?? null,
    certificate_status: ticket.certificateStatus ?? 'pending',
    problem_statement: ticket.problemStatement ?? null,
    problem_statement_locked: Boolean(ticket.problemStatementLocked),
  };
  if (ticket.problemStatementCode) {
    row.problem_statement_code = ticket.problemStatementCode;
  }
  if (Array.isArray(ticket.memberDetails) && ticket.memberDetails.length > 0) {
    row.member_details = ticket.memberDetails;
  }
  return row;
}

export async function setTeamCheckinPartialInSupabase(
  teamId: string,
  checkedIn: boolean,
  verifiedBy: string,
  checkinTime?: string,
  existingCertStatus?: string
): Promise<{ ok: boolean; message?: string }> {
  if (!isSupabaseConfigured || !supabase) return { ok: false, message: 'Supabase is not configured.' };
  const cleanId = String(teamId || '').trim().toUpperCase();
  if (!cleanId) return { ok: false, message: 'Invalid team ID.' };
  const payload: Record<string, any> = {
    checked_in: checkedIn,
    checkin_time: checkedIn ? (toIsoTimestampOrNull(checkinTime) ?? new Date().toISOString()) : null,
    verified_by: checkedIn ? (verifiedBy || null) : null,
  };
  if (checkedIn && existingCertStatus !== 'issued') {
    payload.certificate_status = 'eligible';
  } else if (!checkedIn && existingCertStatus !== 'issued') {
    payload.certificate_status = 'pending';
  }
  const { error } = await supabase.from('teams').update(payload).eq('team_id', cleanId);
  if (error) return { ok: false, message: error.message };
  invalidateTeamsCache();
  return { ok: true };
}

export async function bulkSetTeamCheckinInSupabase(
  teamIds: string[],
  checkedIn: boolean,
  verifiedBy: string
): Promise<{ ok: boolean; count: number; message?: string }> {
  if (!isSupabaseConfigured || !supabase) return { ok: false, count: 0, message: 'Supabase is not configured.' };
  const cleanIds = Array.from(new Set(teamIds.map((id) => String(id || '').trim().toUpperCase()).filter(Boolean)));
  if (cleanIds.length === 0) return { ok: true, count: 0 };
  const nowIso = new Date().toISOString();
  const payload: Record<string, any> = {
    checked_in: checkedIn,
    checkin_time: checkedIn ? nowIso : null,
    verified_by: checkedIn ? (verifiedBy || null) : null,
  };
  // Chunk to <= 50 rows per statement to comply with Migration 044/049 atomic batch cap
  const CHUNK_SIZE = 50;
  for (let i = 0; i < cleanIds.length; i += CHUNK_SIZE) {
    const batch = cleanIds.slice(i, i + CHUNK_SIZE);
    const { data, error: rpcErr } = await supabase.rpc('bulk_set_attendance_atomic', {
      p_team_ids: batch,
      p_checked_in: checkedIn,
    });
    if (!rpcErr && data && typeof data === 'object') {
      if ((data as any).ok !== true) {
        return { ok: false, count: i, message: (data as any).message || 'Atomic batch rejected.' };
      }
      continue;
    }
    const missingRpc =
      rpcErr &&
      (rpcErr.code === 'PGRST202' ||
        rpcErr.message.toLowerCase().includes('could not find the function') ||
        rpcErr.message.toLowerCase().includes('does not exist'));
    if (!missingRpc) {
      return { ok: false, count: i, message: rpcErr?.message || 'Atomic batch failed.' };
    }
    const { error } = await supabase.from('teams').update(payload).in('team_id', batch);
    if (error) return { ok: false, count: i, message: error.message };
    await supabase
      .from('teams')
      .update({ certificate_status: checkedIn ? 'eligible' : 'pending' })
      .in('team_id', batch)
      .neq('certificate_status', 'issued');
  }
  invalidateTeamsCache();
  return { ok: true, count: cleanIds.length };
}

export async function upsertTeamToSupabase(ticket: TeamTicket): Promise<void> {
  if (!isSupabaseConfigured || !supabase) return;
  try {
    await supabase.from('teams').upsert(toSupabaseTeamRow(ticket), { onConflict: 'team_id' });
  } catch {
    // ignore background sync errors
  }
}

export async function upsertTeamsBatchToSupabase(tickets: TeamTicket[]): Promise<void> {
  if (!isSupabaseConfigured || !supabase || tickets.length === 0) return;
  try {
    const rows = tickets.map(toSupabaseTeamRow);
    await supabase.from('teams').upsert(rows, { onConflict: 'team_id', ignoreDuplicates: true });
  } catch {
    // ignore background batch backfill errors
  }
}

export async function loginTeamPortal(
  passId: string,
  teamName: string,
  leaderEmail: string,
  leaderPhone: string
): Promise<{ ok: boolean; ticket?: TeamTicket; message: string }> {
  if (!isSupabaseConfigured || !supabase) {
    return { ok: false, message: 'Supabase is not configured.' };
  }

  const cleanPassId = passId.trim().toUpperCase();
  const cleanTeam = teamName.trim().toLowerCase();
  const cleanEmail = leaderEmail.trim().toLowerCase();
  const cleanPhone = leaderPhone.replace(/\D/g, '').slice(-10);

  if (!cleanPassId || !cleanTeam || !cleanEmail || cleanPhone.length < 6) {
    return {
      ok: false,
      message: 'Enter your Secret Pass ID (SYN26-...), Team Name, Leader Email, and Leader Phone.',
    };
  }

  let matchedTicket: TeamTicket | null = null;

  const { data, error } = await supabase
    .from('teams')
    .select(TEAM_DETAIL_COLUMNS_NO_BLOBS)
    .eq('team_id', cleanPassId)
    .maybeSingle();

  const row = data as Record<string, any> | null;
  if (!error && row) {
    const dbTeam = String(row.team_name || '').trim().toLowerCase();
    const dbEmail = String(row.leader_email || '').trim().toLowerCase();
    const dbPhone = String(row.leader_phone || '').replace(/\D/g, '').slice(-10);
    if (dbTeam === cleanTeam && dbEmail === cleanEmail && dbPhone === cleanPhone) {
      matchedTicket = mapRowToTeamTicket(row);
    } else {
      return {
        ok: false,
        message: 'Verification failed: Team Name, Leader Email, or Phone does not match this Pass ID.',
      };
    }
  }

  // Fallback: check local/Apps Script teams cache if team was registered before Supabase
  if (!matchedTicket) {
    try {
      const { SynoraApi } = await import('./api');
      const localTeams = SynoraApi.getAllTeams();
      const localMatch = localTeams.find((t) => {
        const tId = (t.teamId || '').trim().toUpperCase();
        const tName = (t.teamName || '').trim().toLowerCase();
        const tEmail = (t.leaderEmail || '').trim().toLowerCase();
        const tPhone = (t.leaderPhone || '').replace(/\D/g, '').slice(-10);
        return (
          tId === cleanPassId &&
          tName === cleanTeam &&
          tEmail === cleanEmail &&
          tPhone === cleanPhone
        );
      });
      if (localMatch) {
        matchedTicket = localMatch;
        await upsertTeamToSupabase(localMatch);
        const refreshed = await fetchTicketFromSupabase(localMatch.teamId);
        if (refreshed) {
          matchedTicket = {
            ...localMatch,
            ...refreshed,
            checkedIn: Boolean(refreshed.checkedIn || localMatch.checkedIn),
          };
        }
      }
    } catch {
      // ignore fallback errors
    }
  }

  if (!matchedTicket) {
    return {
      ok: false,
      message: 'Invalid Pass ID or team credentials. Check your official Digital Pass.',
    };
  }

  // Require venue check-in before allowing Team Portal login
  if (!matchedTicket.checkedIn) {
    return {
      ok: false,
      message:
        'Check-in required: Your team must complete QR attendance check-in at the Organizer Desk before logging into the Team Portal.',
    };
  }

  return { ok: true, ticket: matchedTicket, message: 'Login successful.' };
}

export async function fetchMyLeaderTeamFromSupabase(): Promise<{
  ok: boolean;
  code?: string;
  ticket?: TeamTicket;
  message: string;
}> {
  if (!isSupabaseConfigured || !supabase) {
    return { ok: false, message: 'Supabase is not configured.' };
  }
  const { data: sessData } = await supabase.auth.getSession();
  const sessionEmail = sessData?.session?.user?.email?.trim().toLowerCase() || '';
  if (!sessionEmail) {
    return { ok: false, code: 'UNAUTHENTICATED', message: 'Please sign in with Google first.' };
  }
  const { data, error } = await supabase.rpc('get_my_leader_team');
  if (error) {
    return { ok: false, message: error.message };
  }
  if (!data?.ok || !data?.team) {
    return {
      ok: false,
      code: data?.code,
      message: data?.message || 'Could not locate a team for this Google account.',
    };
  }
  // Defense-in-depth: reject if returned leader_email ever differs from active session
  const returnedLeader = String(data.team.leader_email || '').trim().toLowerCase();
  if (!returnedLeader || returnedLeader !== sessionEmail) {
    invalidateMyRegisteredTeamCache();
    return {
      ok: false,
      code: 'IDENTITY_MISMATCH',
      message: 'Session identity mismatch detected. Please sign in again.',
    };
  }
  return {
    ok: true,
    ticket: mapRowToTeamTicket(data.team),
    message: 'Signed in as Team Leader.',
  };
}

type MyRegisteredTeamResult = {
  ok: boolean;
  code?: string;
  ticket?: TeamTicket;
  teamId?: string;
  teamName?: string;
  maskedLeaderEmail?: string;
  message?: string;
};

// Strictly key cache & in-flight promises by immutable Supabase user.id + email + generation epoch
// so Team A's cached or delayed response can NEVER leak to Team B on logout/account switch or email reuse!
const myRegisteredTeamCacheByKey = new Map<string, { result: MyRegisteredTeamResult; ts: number }>();
const myRegisteredTeamInFlightByKey = new Map<string, Promise<MyRegisteredTeamResult>>();
let myRegisteredTeamEpoch = 0;
const MY_REGISTERED_TEAM_TTL_MS = 4_000;

export type TeamPortalBootstrapResult = {
  ok: boolean;
  code?: string;
  status?: number;
  message?: string;
  identity?: { uid: string; email: string };
  eventConfig?: {
    teamPortalEnabled: boolean;
    projectSubmissionEnabled: boolean;
    submissionDeadline: string;
    certificateTemplateUrl: string;
    feedbackRequiredForCertificates: boolean;
  };
  ticket?: TeamTicket;
  evaluated?: boolean;
  feedback?: {
    required: boolean;
    submitted: boolean;
    record: Record<string, any> | null;
  };
  problemStatements?: Array<{
    code: string;
    title: string;
    description: string;
    track: string;
    maxTeams: number;
    active: boolean;
    sortOrder: number;
  }>;
  psUsage?: Record<string, number>;
};

const teamPortalBootstrapCacheByKey = new Map<string, { result: TeamPortalBootstrapResult; ts: number }>();
const teamPortalBootstrapInFlightByKey = new Map<string, Promise<TeamPortalBootstrapResult>>();
const TEAM_PORTAL_BOOTSTRAP_TTL_MS = 4_000;

export function invalidateMyRegisteredTeamCache(): void {
  myRegisteredTeamEpoch++;
  myRegisteredTeamCacheByKey.clear();
  myRegisteredTeamInFlightByKey.clear();
  teamPortalBootstrapCacheByKey.clear();
  teamPortalBootstrapInFlightByKey.clear();
}

/**
 * Single-RPC Team Portal bootstrap (`get_team_portal_bootstrap`, Migration 033).
 * Replaces 5-6 post-login round-trips with 1 read-only SECURITY DEFINER RPC.
 * Strictly keyed by immutable user.id + email + epoch; refuses mismatched identities.
 */
export async function fetchTeamPortalBootstrapFromSupabase(
  forceRefresh = false
): Promise<TeamPortalBootstrapResult> {
  if (!isSupabaseConfigured || !supabase) {
    return { ok: false, code: 'UNAUTHENTICATED', message: 'Supabase is not configured.' };
  }
  const { data: sessData } = await supabase.auth.getSession();
  const sessionUserId = sessData?.session?.user?.id?.trim() || '';
  const sessionEmail = sessData?.session?.user?.email?.trim().toLowerCase() || '';
  if (!sessionUserId || !sessionEmail) {
    return { ok: false, code: 'UNAUTHENTICATED', message: 'Please sign in with Google first.' };
  }
  const cacheKey = `${sessionUserId}:${sessionEmail}`;
  const now = Date.now();
  const cached = teamPortalBootstrapCacheByKey.get(cacheKey);
  if (!forceRefresh && cached && now - cached.ts < TEAM_PORTAL_BOOTSTRAP_TTL_MS) {
    return cached.result;
  }
  const existingFlight = teamPortalBootstrapInFlightByKey.get(cacheKey);
  if (!forceRefresh && existingFlight) {
    return existingFlight;
  }

  const epoch = myRegisteredTeamEpoch;
  const run = async (): Promise<TeamPortalBootstrapResult> => {
    const { data, error } = await supabase!.rpc('get_team_portal_bootstrap');
    if (error) {
      const msg = String(error.message || '');
      const lower = msg.toLowerCase();
      const errAny = error as { status?: number; code?: string };
      const errCode = String(errAny.code || '').toUpperCase();
      const errStatus = Number(errAny.status || 0);
      const isAuthOrPermError =
        errStatus === 401 ||
        errStatus === 403 ||
        errCode === '42501' ||
        errCode.startsWith('PGRST3') ||
        lower.includes('permission denied') ||
        lower.includes('jwt') ||
        lower.includes('unauthorized') ||
        lower.includes('forbidden') ||
        lower.includes('not allowed');
      const isMissingRpc =
        !isAuthOrPermError &&
        (errCode === 'PGRST202' ||
          errCode === '42883' ||
          lower.includes('could not find the function public.get_team_portal_bootstrap') ||
          lower.includes('function public.get_team_portal_bootstrap() does not exist'));
      if (isMissingRpc) {
        return { ok: false, code: 'RPC_MISSING', message: msg };
      }
      return { ok: false, code: errCode || undefined, status: errStatus || undefined, message: msg };
    }
    if (!data || typeof data !== 'object') {
      return { ok: false, message: 'Unexpected bootstrap response.' };
    }
    const d = data as Record<string, any>;
    if (d.identity) {
      const retRawSub = String(d.identity.rawSub || '').trim();
      const retUid = String(d.identity.uid || '').trim();
      const retEmail = String(d.identity.email || '').trim().toLowerCase();
      // Compare against immutable raw JWT `sub` when provided (handles non-UUID Firebase UIDs cleanly)
      const expectedUid = retRawSub || retUid;
      if ((expectedUid && expectedUid !== sessionUserId) || (retEmail && retEmail !== sessionEmail)) {
        invalidateMyRegisteredTeamCache();
        return {
          ok: false,
          code: 'IDENTITY_MISMATCH',
          message: 'Session identity mismatch detected. Please sign in again.',
        };
      }
    }
    if (d.ok && d.team) {
      const returnedLeader = String(d.team.leader_email || '').trim().toLowerCase();
      if (!returnedLeader || returnedLeader !== sessionEmail) {
        invalidateMyRegisteredTeamCache();
        return {
          ok: false,
          code: 'IDENTITY_MISMATCH',
          message: 'Session identity mismatch detected. Please sign in again.',
        };
      }
    }

    const result: TeamPortalBootstrapResult = {
      ok: Boolean(d.ok),
      code: d.code ? String(d.code) : undefined,
      message: d.message ? String(d.message) : undefined,
      identity: d.identity ? { uid: String(d.identity.uid || ''), email: String(d.identity.email || '').toLowerCase() } : undefined,
      eventConfig: d.eventConfig
        ? {
            teamPortalEnabled: Boolean(d.eventConfig.teamPortalEnabled),
            projectSubmissionEnabled: Boolean(d.eventConfig.projectSubmissionEnabled),
            submissionDeadline: String(d.eventConfig.submissionDeadline || ''),
            certificateTemplateUrl: String(d.eventConfig.certificateTemplateUrl || './certificate-template.png'),
            feedbackRequiredForCertificates: Boolean(d.eventConfig.feedbackRequiredForCertificates),
          }
        : undefined,
      ticket: d.ok && d.team ? mapRowToTeamTicket(d.team) : undefined,
      evaluated: Boolean(d.evaluated),
      feedback: d.feedback
        ? {
            required: Boolean(d.feedback.required),
            submitted: Boolean(d.feedback.submitted),
            record: d.feedback.record && typeof d.feedback.record === 'object' ? d.feedback.record : null,
          }
        : undefined,
      problemStatements: Array.isArray(d.problemStatements) ? d.problemStatements : undefined,
      psUsage: d.psUsage && typeof d.psUsage === 'object' ? d.psUsage : undefined,
    };

    if (epoch === myRegisteredTeamEpoch) {
      teamPortalBootstrapCacheByKey.set(cacheKey, { result, ts: Date.now() });
    }
    return result;
  };

  const flight = run().finally(() => {
    if (teamPortalBootstrapInFlightByKey.get(cacheKey) === flight) {
      teamPortalBootstrapInFlightByKey.delete(cacheKey);
    }
  });
  teamPortalBootstrapInFlightByKey.set(cacheKey, flight);
  return flight;
}

export async function fetchMyRegisteredTeamFromSupabase(
  forceRefresh = false
): Promise<MyRegisteredTeamResult> {
  if (!isSupabaseConfigured || !supabase) {
    return { ok: false, message: 'Supabase is not configured.' };
  }
  const { data: sessData } = await supabase.auth.getSession();
  const sessionUserId = sessData?.session?.user?.id?.trim() || '';
  const sessionEmail = sessData?.session?.user?.email?.trim().toLowerCase() || '';
  if (!sessionUserId || !sessionEmail) {
    return { ok: false, code: 'UNAUTHENTICATED', message: 'Google sign-in required.' };
  }
  const cacheKey = `${sessionUserId}:${sessionEmail}`;

  const now = Date.now();
  const cached = myRegisteredTeamCacheByKey.get(cacheKey);
  if (!forceRefresh && cached && now - cached.ts < MY_REGISTERED_TEAM_TTL_MS) {
    return cached.result;
  }
  const existingFlight = myRegisteredTeamInFlightByKey.get(cacheKey);
  if (!forceRefresh && existingFlight) {
    return existingFlight;
  }

  const epoch = myRegisteredTeamEpoch;
  const run = async (): Promise<MyRegisteredTeamResult> => {
    const { data, error } = await supabase!.rpc('get_my_registered_team');
    if (error) {
      return { ok: false, message: error.message };
    }
    if (data?.ok && data?.team) {
      const returnedLeader = String(data.team.leader_email || '').trim().toLowerCase();
      if (!returnedLeader || returnedLeader !== sessionEmail) {
        invalidateMyRegisteredTeamCache();
        return {
          ok: false,
          code: 'IDENTITY_MISMATCH',
          message: 'Session identity mismatch detected. Please sign in again.',
        };
      }
    }
    const result: MyRegisteredTeamResult =
      !data?.ok || !data?.team
        ? {
            ok: false,
            code: data?.code,
            teamId: data?.teamId,
            teamName: data?.teamName,
            maskedLeaderEmail: data?.maskedLeaderEmail,
            message: data?.message,
          }
        : { ok: true, ticket: mapRowToTeamTicket(data.team) };
    // Never write back into cache if logout/account-switch happened while request was in flight
    if (epoch === myRegisteredTeamEpoch) {
      myRegisteredTeamCacheByKey.set(cacheKey, { result, ts: Date.now() });
    }
    return result;
  };

  const flight = run().finally(() => {
    if (myRegisteredTeamInFlightByKey.get(cacheKey) === flight) {
      myRegisteredTeamInFlightByKey.delete(cacheKey);
    }
  });
  myRegisteredTeamInFlightByKey.set(cacheKey, flight);
  return flight;
}

export async function uploadEditModeDocViaEdge(params: {
  teamId: string;
  docType: 'addon_receipt' | 'id_card_update';
  fileName: string;
  mimeType: string;
  base64Data: string;
}): Promise<{ ok: boolean; path?: string; message: string }> {
  if (!isSupabaseConfigured || !supabase) {
    return { ok: false, message: 'Supabase is not configured.' };
  }
  const { data: sessionData } = await supabase.auth.getSession();
  const accessToken = sessionData?.session?.access_token;
  if (!accessToken) {
    return { ok: false, message: 'Please sign in with your Team Leader Google account first.' };
  }
  try {
    const { data, error } = await supabase.functions.invoke('upload-registration-doc', {
      body: {
        teamId: params.teamId,
        docType: params.docType,
        fileName: params.fileName,
        mimeType: params.mimeType,
        base64Data: params.base64Data,
      },
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (error) {
      let detail = error.message || 'Upload failed.';
      try {
        if (error.context && typeof error.context.json === 'function') {
          const parsed = await error.context.json();
          if (parsed?.message) detail = String(parsed.message);
        }
      } catch {}
      return { ok: false, message: detail };
    }
    if (!data?.ok || !data?.path) {
      return { ok: false, message: String(data?.message || 'Upload rejected by server.') };
    }
    return { ok: true, path: String(data.path), message: 'Proof uploaded securely.' };
  } catch (err: any) {
    return { ok: false, message: err?.message || 'Network error uploading proof.' };
  }
}

export async function updateMyRegisteredTeamInSupabase(payload: {
  teamId: string;
  teamName: string;
  college: string;
  collegeType: 'internal' | 'external';
  participantCategory: 'student' | 'faculty';
  leaderName: string;
  leaderPhone: string;
  leaderDesignation: string;
  members: string[];
  memberDetails: Array<{ name: string; email?: string; phone?: string; designation?: string; role?: string }>;
  txnId?: string;
  internalRegNo?: string;
  addonTxnId?: string;
  addonPaymentScreenshotUrl?: string;
  collegeIdCardUrl?: string;
}): Promise<{
  ok: boolean;
  ticket?: TeamTicket;
  extraFee?: number;
  prevFee?: number;
  newTotalFee?: number;
  paymentVerificationRequired?: boolean;
  message: string;
}> {
  if (!isSupabaseConfigured || !supabase) {
    return { ok: false, message: 'Supabase is not configured.' };
  }
  const { data, error } = await supabase.rpc('update_my_registered_team', {
    p_team_id: payload.teamId,
    p_team_name: payload.teamName,
    p_college: payload.college,
    p_college_type: payload.collegeType,
    p_participant_category: payload.participantCategory,
    p_leader_name: payload.leaderName,
    p_leader_phone: payload.leaderPhone,
    p_leader_designation: payload.leaderDesignation,
    p_members: payload.members,
    p_member_details: payload.memberDetails,
    p_txn_id: payload.txnId || null,
    p_internal_reg_no: payload.internalRegNo || null,
    p_addon_txn_id: payload.addonTxnId || null,
    p_addon_payment_screenshot_url: payload.addonPaymentScreenshotUrl || null,
    p_college_id_card_url: payload.collegeIdCardUrl || null,
  });
  if (error) {
    return { ok: false, message: error.message };
  }
  if (!data?.ok || !data?.team) {
    return { ok: false, message: data?.message || 'Unable to save registration changes.' };
  }
  invalidateMyRegisteredTeamCache();
  invalidateTeamsCache();
  return {
    ok: true,
    ticket: mapRowToTeamTicket(data.team),
    extraFee: Number(data.extraFee || 0),
    prevFee: Number(data.prevFee || 0),
    newTotalFee: Number(data.newTotalFee || 0),
    paymentVerificationRequired: Boolean(data.paymentVerificationRequired),
    message: data.message || 'Team details updated and registration re-locked.',
  };
}

export async function setTeamRegistrationEditAccess(
  teamId: string,
  unlocked: boolean
): Promise<{ ok: boolean; unlocked?: boolean; message: string }> {
  if (!isSupabaseConfigured || !supabase) {
    return { ok: false, message: 'Supabase is not configured.' };
  }
  const { data, error } = await supabase.rpc('set_registration_edit_access', {
    p_team_id: teamId,
    p_unlocked: unlocked,
  });
  if (error) {
    return { ok: false, message: error.message };
  }
  if (!data?.ok) {
    return { ok: false, message: data?.message || 'Permission denied.' };
  }
  return {
    ok: true,
    unlocked: Boolean(data.unlocked),
    message: data.message || (unlocked ? 'One-time edit access granted.' : 'Registration edit locked.'),
  };
}

export async function fetchMyLeaderTeamStatusFromSupabase(): Promise<{
  ok: boolean;
  ticket?: TeamTicket;
  evaluated?: boolean;
  mentorRequests?: Array<{
    id: string;
    teamId: string;
    teamName: string;
    tableOrLocation: string;
    category: 'technical' | 'pitch' | 'hardware' | 'general';
    note: string;
    status: 'open' | 'claimed' | 'resolved';
    claimedBy?: string;
    createdAt: string;
  }>;
}> {
  if (!isSupabaseConfigured || !supabase) return { ok: false };
  try {
    const { data: sessData } = await supabase.auth.getSession();
    const sessionEmail = sessData?.session?.user?.email?.trim().toLowerCase() || '';
    if (!sessionEmail) return { ok: false };
    const { data, error } = await supabase.rpc('get_my_leader_team_status');
    if (error || !data?.ok || !data?.team) return { ok: false };
    const returnedLeader = String(data.team.leader_email || '').trim().toLowerCase();
    if (!returnedLeader || returnedLeader !== sessionEmail) {
      invalidateMyRegisteredTeamCache();
      return { ok: false };
    }
    const mentorRequests = Array.isArray(data.mentorRequests)
      ? data.mentorRequests.map((row: any) => ({
          id: String(row.id || ''),
          teamId: String(row.team_id || ''),
          teamName: String(row.team_name || ''),
          tableOrLocation: String(row.table_or_location || 'Main Hall'),
          category: (row.category || 'technical') as 'technical' | 'pitch' | 'hardware' | 'general',
          note: String(row.note || ''),
          status: (row.status || 'open') as 'open' | 'claimed' | 'resolved',
          claimedBy: row.claimed_by ?? undefined,
          createdAt: String(row.created_at || new Date().toISOString()),
        }))
      : [];
    return {
      ok: true,
      ticket: mapRowToTeamTicket(data.team),
      evaluated: Boolean(data.evaluated),
      mentorRequests,
    };
  } catch {
    return { ok: false };
  }
}

export async function lockProblemStatement(
  ticket: TeamTicket,
  problemStatement: string,
  problemStatementCode?: string,
  teamPassword?: string
): Promise<{ ok: boolean; ticket?: TeamTicket; message: string }> {
  if (!isSupabaseConfigured || !supabase) {
    return { ok: false, message: 'Supabase is not configured.' };
  }

  const cleanPS = problemStatement.trim();
  const cleanCode = (problemStatementCode || cleanPS.split(':')[0] || '').trim().toUpperCase();
  if (!cleanPS) {
    return { ok: false, message: 'Please select a problem statement.' };
  }

  // Prefer verified Team Leader Google OAuth RPC when signed in (no shared password!)
  try {
    const { data: sessionData } = await supabase.auth.getSession();
    if (sessionData?.session?.access_token) {
      const gRes = await supabase.rpc('lock_team_problem_statement_google', {
        p_team_id: ticket.teamId,
        p_ps_code: cleanCode,
        p_ps_label: cleanPS,
      });
      if (gRes.error) {
        const msg = gRes.error.message.toLowerCase();
        if (!msg.includes('could not find the function') && !msg.includes('lock_team_problem_statement_google')) {
          return { ok: false, message: gRes.error.message };
        }
      } else if (gRes.data) {
        if (!gRes.data.ok) {
          return { ok: false, message: gRes.data.message || 'Could not lock problem statement.' };
        }
        // Migration 033 returns sanitized `team` inline (zero extra post-lock refetch RPC).
        // Merge with existing ticket so payment/fee/certificateEmail metadata aren't wiped.
        let nextTicket: TeamTicket;
        if (gRes.data.team && typeof gRes.data.team === 'object') {
          nextTicket = {
            ...ticket,
            ...mapRowToTeamTicket(gRes.data.team),
          };
          invalidateMyRegisteredTeamCache();
        } else {
          const refreshed = await fetchMyLeaderTeamFromSupabase();
          nextTicket = refreshed.ok && refreshed.ticket
            ? refreshed.ticket
            : { ...ticket, problemStatement: cleanPS, problemStatementCode: cleanCode, problemStatementLocked: true };
        }
        try {
          const { SynoraApi } = await import('./api');
          SynoraApi.saveTicketToCache(nextTicket);
        } catch {}
        return { ok: true, ticket: nextTicket, message: gRes.data.message || 'Problem statement locked!' };
      } else {
        return { ok: false, message: 'No response from server while locking problem statement.' };
      }
    } else {
      return {
        ok: false,
        message: 'Your Google sign-in session expired. Please sign in again to lock your problem statement.',
      };
    }
  } catch {}

  // Prefer verified, concurrency-locked password RPC from migration 002 (SEC-006)
  try {
    const rpcRes = await supabase.rpc('lock_team_problem_statement_verified', {
      p_team_id: ticket.teamId,
      p_ps_code: cleanCode,
      p_ps_label: cleanPS,
      p_team_password: teamPassword || null,
    });
    if (!rpcRes.error && rpcRes.data) {
      if (!rpcRes.data.ok) {
        return { ok: false, message: rpcRes.data.message || 'Could not lock problem statement.' };
      }
      const latest = await fetchTicketFromSupabase(ticket.teamId);
      if (latest) {
        try {
          const { SynoraApi } = await import('./api');
          SynoraApi.saveTicketToCache(latest);
        } catch {}
        return { ok: true, ticket: latest, message: rpcRes.data.message || 'Problem statement locked!' };
      }
      return { ok: true, ticket: { ...ticket, problemStatement: cleanPS, problemStatementCode: cleanCode, problemStatementLocked: true }, message: rpcRes.data.message || 'Problem statement locked!' };
    }
    if (rpcRes.error && !rpcRes.error.message.toLowerCase().includes('lock_team_problem_statement_verified')) {
      return { ok: false, message: rpcRes.error.message };
    }
  } catch {}

  // Legacy fallback only when migration 002 RPC is not yet installed in DB
  const existing = await fetchTicketFromSupabase(ticket.teamId);
  if (!existing) {
    await upsertTeamToSupabase(ticket);
  } else if (existing.problemStatementLocked) {
    return {
      ok: true,
      ticket: existing,
      message: 'Your problem statement is already locked.',
    };
  }

  try {
    const rpcRes = await supabase.rpc('lock_team_problem_statement', {
      p_team_id: ticket.teamId,
      p_ps_code: cleanCode,
      p_ps_label: cleanPS,
    });
    if (!rpcRes.error && rpcRes.data) {
      if (!rpcRes.data.ok) {
        return { ok: false, message: rpcRes.data.message || 'Could not lock problem statement.' };
      }
      const latest = await fetchTicketFromSupabase(ticket.teamId);
      if (latest) {
        try {
          const { SynoraApi } = await import('./api');
          SynoraApi.saveTicketToCache(latest);
        } catch {}
        return { ok: true, ticket: latest, message: rpcRes.data.message || 'Problem statement locked!' };
      }
    }
  } catch {}

  const { data, error } = await supabase
    .from('teams')
    .update({
      problem_statement: cleanPS,
      problem_statement_locked: true,
      problem_statement_locked_at: new Date().toISOString(),
    })
    .eq('team_id', ticket.teamId)
    .eq('problem_statement_locked', false)
    .select(TEAM_DETAIL_COLUMNS_NO_BLOBS)
    .maybeSingle();

  if (error) {
    return { ok: false, message: error.message };
  }

  if (!data) {
    const latest = await fetchTicketFromSupabase(ticket.teamId);
    if (latest) {
      return {
        ok: true,
        ticket: latest,
        message: 'Your problem statement is already locked.',
      };
    }
    return { ok: false, message: 'Problem statement is already locked and cannot be changed.' };
  }

  const updatedTicket = mapRowToTeamTicket(data);
  try {
    const { SynoraApi } = await import('./api');
    SynoraApi.saveTicketToCache(updatedTicket);
  } catch {
    // ignore cache errors
  }

  return {
    ok: true,
    ticket: updatedTicket,
    message: 'Problem statement locked successfully!',
  };
}

export const RELEASED_TEAMS_STORAGE_KEY = 'synora_released_teams_v1';

export function getLocalReleasedMap(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(RELEASED_TEAMS_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as Record<string, boolean>) : {};
  } catch {
    return {};
  }
}

export function setLocalTeamCertificateReleased(teamId: string, issued: boolean): void {
  try {
    const map = getLocalReleasedMap();
    map[teamId.toUpperCase()] = issued;
    localStorage.setItem(RELEASED_TEAMS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage errors
  }
}

export async function issueCertificateInSupabase(
  teamOrId: string | TeamTicket,
  issued: boolean,
  allowIneligible = false
): Promise<{ ok: boolean; message?: string }> {
  const teamId = typeof teamOrId === 'string' ? teamOrId : teamOrId.teamId;
  const cleanId = String(teamId || '').trim().toUpperCase();
  setLocalTeamCertificateReleased(teamId, issued);

  if (!isSupabaseConfigured || !supabase) {
    return { ok: false, message: 'Supabase is not configured.' };
  }

  // Prefer audited server-side RPC (Migration 048) when issuing certificates
  if (issued) {
    const { data, error: rpcErr } = await supabase.rpc('issue_team_certificate', {
      p_team_id: cleanId,
      p_allow_ineligible: allowIneligible,
    });
    if (!rpcErr) {
      const res = (data || {}) as { ok?: boolean; message?: string };
      if (!res.ok) return { ok: false, message: res.message || 'Certificate issuance denied.' };
      invalidateTeamsCache();
      return { ok: true };
    }
    const missingRpc = rpcErr.code === 'PGRST202' || /could not find the function/i.test(rpcErr.message || '');
    if (!missingRpc) {
      return { ok: false, message: rpcErr.message };
    }
  }

  // Update only certificate_status on existing row (reverting to pending or pre-048 fallback)
  const { error } = await supabase
    .from('teams')
    .update({ certificate_status: issued ? 'issued' : 'pending' })
    .eq('team_id', cleanId);

  if (error) return { ok: false, message: error.message };
  invalidateTeamsCache();
  return { ok: true };
}

export async function batchIssueCertificatesInSupabase(
  teamIds: string[],
  issued: boolean
): Promise<{ ok: boolean; count: number; message?: string }> {
  if (!isSupabaseConfigured || !supabase) {
    return { ok: false, count: 0, message: 'Supabase is not configured.' };
  }
  const cleanIds = Array.from(new Set(teamIds.map((id) => String(id || '').trim().toUpperCase()).filter(Boolean)));
  if (cleanIds.length === 0) return { ok: true, count: 0 };
  const { error } = await supabase
    .from('teams')
    .update({ certificate_status: issued ? 'issued' : 'pending' })
    .in('team_id', cleanIds);
  if (error) return { ok: false, count: 0, message: error.message };
  for (const id of cleanIds) setLocalTeamCertificateReleased(id, issued);
  invalidateTeamsCache();
  return { ok: true, count: cleanIds.length };
}


export async function syncAccessListToLocalSecurity(prefetchedEntries?: AccessEntry[]): Promise<void> {
  if (!isSupabaseConfigured || !supabase) return;
  try {
    const entries = prefetchedEntries ?? (await fetchAccessList());
    const roleMap: Record<AccessRole, 'superadmin' | 'coordinator' | 'reception' | 'verifier' | 'judge'> = {
      admin: 'superadmin',
      organizer: 'coordinator',
      coordinator: 'coordinator',
      reception: 'reception',
      verifier: 'verifier',
      judge: 'judge',
    };

    const nextMap: Record<string, any> = {};
    for (const entry of entries) {
      const cleanEmail = entry.email.trim().toLowerCase();
      if (!cleanEmail) continue;
      nextMap[cleanEmail] = {
        email: cleanEmail,
        name: cleanEmail === PRIMARY_ADMIN_EMAIL ? 'Kandukuri Jagan' : cleanEmail.split('@')[0],
        role: roleMap[entry.role] || 'coordinator',
        roleTitle:
          entry.role === 'judge'
            ? 'Event Jury & Evaluator'
            : entry.role === 'verifier'
            ? 'Certificate Verifier'
            : entry.role === 'reception'
            ? 'Reception & QR Desk'
            : entry.role === 'admin'
            ? 'Faculty Admin & SuperAdmin'
            : 'Student Event Coordinator',
        department: 'SIMATS Engineering',
        isSuperAdmin: entry.role === 'admin',
      };
    }

    // Ensure primary admin is always present
    if (!nextMap[PRIMARY_ADMIN_EMAIL]) {
      nextMap[PRIMARY_ADMIN_EMAIL] = {
        email: PRIMARY_ADMIN_EMAIL,
        name: 'Kandukuri Jagan',
        role: 'superadmin',
        roleTitle: 'Chief Organizer & SuperAdmin',
        department: 'SIMATS Engineering',
        isSuperAdmin: true,
      };
    }

    // Authoritatively replace local organizer directory with Supabase organizer_access
    localStorage.setItem('synora_custom_authorized_organizers_v1', JSON.stringify(nextMap));
    localStorage.setItem('synora_removed_authorized_organizers_v1', JSON.stringify([]));
  } catch {
    // ignore sync errors
  }
}


// ============================================================================
// LIVE EVENT ANNOUNCEMENTS (REALTIME BROADCAST)
// ============================================================================
export type AnnouncementLevel = 'info' | 'warning' | 'urgent';

export interface EventAnnouncement {
  id: string;
  title: string;
  message: string;
  level: AnnouncementLevel;
  createdBy: string;
  active: boolean;
  createdAt: string;
}

function mapRowToAnnouncement(row: any): EventAnnouncement {
  return {
    id: row.id,
    title: row.title,
    message: row.message,
    level: (row.level || 'info') as AnnouncementLevel,
    createdBy: row.created_by || 'Organizer',
    active: Boolean(row.active),
    createdAt: row.created_at,
  };
}

const ANNOUNCEMENTS_CACHE_KEY = 'synora_announcements_cache_v1';
const ANNOUNCEMENTS_TTL_MS = 45_000;
let announcementsMemCache: { data: EventAnnouncement[]; expiresAt: number } | null = null;
let announcementsInFlight: Promise<EventAnnouncement[]> | null = null;

export function invalidateAnnouncementsCache(): void {
  announcementsMemCache = null;
  try {
    localStorage.removeItem(ANNOUNCEMENTS_CACHE_KEY);
  } catch {}
}

export async function fetchActiveAnnouncements(
  forceRefresh = false
): Promise<EventAnnouncement[]> {
  if (!isSupabaseConfigured || !supabase) return [];
  const now = Date.now();

  if (!forceRefresh && announcementsMemCache && announcementsMemCache.expiresAt > now) {
    return announcementsMemCache.data;
  }

  if (!forceRefresh) {
    try {
      const raw = localStorage.getItem(ANNOUNCEMENTS_CACHE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as { data: EventAnnouncement[]; expiresAt: number };
        if (parsed.expiresAt > now && Array.isArray(parsed.data)) {
          announcementsMemCache = parsed;
          return parsed.data;
        }
      }
    } catch {}
  }

  if (announcementsInFlight) return announcementsInFlight;

  const client = supabase;
  announcementsInFlight = (async () => {
    try {
      const { data, error } = await client
        .from('announcements')
        .select('id, title, message, level, created_by, active, created_at')
        .eq('active', true)
        .order('created_at', { ascending: false })
        .limit(5);

      if (error || !data) return announcementsMemCache?.data || [];
      const mapped = data.map(mapRowToAnnouncement);
      const entry = { data: mapped, expiresAt: Date.now() + ANNOUNCEMENTS_TTL_MS };
      announcementsMemCache = entry;
      try {
        localStorage.setItem(ANNOUNCEMENTS_CACHE_KEY, JSON.stringify(entry));
      } catch {}
      return mapped;
    } finally {
      announcementsInFlight = null;
    }
  })();

  return announcementsInFlight;
}

export async function publishAnnouncement(
  title: string,
  message: string,
  level: AnnouncementLevel,
  createdBy: string
): Promise<{ ok: boolean; announcement?: EventAnnouncement; message?: string }> {
  if (!isSupabaseConfigured || !supabase) {
    return { ok: false, message: 'Supabase is not configured.' };
  }
  const { data, error } = await supabase
    .from('announcements')
    .insert({
      title: title.trim(),
      message: message.trim(),
      level,
      created_by: createdBy || PRIMARY_ADMIN_EMAIL,
      active: true,
    })
    .select('*')
    .single();

  if (error) return { ok: false, message: error.message };
  invalidateAnnouncementsCache();
  return { ok: true, announcement: mapRowToAnnouncement(data) };
}

export async function dismissAnnouncement(id: string): Promise<{ ok: boolean }> {
  if (!isSupabaseConfigured || !supabase) return { ok: false };
  const { error } = await supabase
    .from('announcements')
    .update({ active: false })
    .eq('id', id);
  if (!error) invalidateAnnouncementsCache();
  return { ok: !error };
}

export function subscribeToAnnouncementsRealtime(
  onUpdate: () => void,
  onStatusChange?: (status: 'SUBSCRIBED' | 'DISCONNECTED') => void
): () => void {
  return createResilientChannel(
    'announcements-realtime',
    'announcements',
    () => onUpdate(),
    onStatusChange
  );
}


export async function unlockProblemStatement(
  actorEmail: string,
  teamId: string
): Promise<{ ok: boolean; message: string }> {
  if (!isPrimaryAdmin(actorEmail)) {
    return {
      ok: false,
      message: `Only primary admin (${PRIMARY_ADMIN_EMAIL}) can unlock problem statement changes.`,
    };
  }
  if (!isSupabaseConfigured || !supabase) {
    return { ok: false, message: 'Supabase is not configured.' };
  }

  const cleanTeamId = String(teamId || '').trim().toUpperCase();
  if (!cleanTeamId) {
    return { ok: false, message: 'Valid team ID is required.' };
  }

  const { error } = await supabase
    .from('teams')
    .update({
      problem_statement_locked: false,
      problem_statement_locked_at: null,
      problem_statement: null,
      problem_statement_code: null,
    })
    .eq('team_id', cleanTeamId);

  if (error) return { ok: false, message: error.message };

  invalidateTeamsCache();
  invalidateMyRegisteredTeamCache();
  void import('./platformService')
    .then((m) => m.invalidateProblemStatementUsageCache())
    .catch(() => {});

  try {
    const { SynoraApi } = await import('./api');
    const cached = SynoraApi.getAllTeams().find((t) => t.teamId === cleanTeamId);
    if (cached) {
      SynoraApi.saveTicketToCache({
        ...cached,
        problemStatementLocked: false,
        problemStatement: undefined,
        problemStatementCode: undefined,
      });
    }
  } catch {
    // ignore cache errors
  }

  return {
    ok: true,
    message: `Unlocked Problem Statement for ${cleanTeamId}. Team can now select a new one in /#team.`,
  };
}


// ============================================================================
// MULTI-JUDGE EVALUATIONS & AGGREGATED LEADERBOARD (DYNAMIC N-ROUND SUPPORT)
// ============================================================================
export type JudgeRoundId = `round${number}`;

function normalizeJudgeRound(raw?: string | null): JudgeRoundId {
  const clean = String(raw || '').trim().toLowerCase();
  const match = clean.match(/^(?:round|r)[-_]?([1-9]\d*)$/);
  return `round${match ? Number(match[1]) : 1}` as JudgeRoundId;
}

export interface JudgeScoreEntry {
  teamId: string;
  judgeEmail: string;
  judgeName?: string;
  round: JudgeRoundId;
  innovation: number;
  execution: number;
  presentation: number;
  impact: number;
  totalScore: number;
  remarks?: string;
  locked: boolean;
  updatedAt?: string;
}

function mapMultiJudgeRow(row: any): JudgeScoreEntry {
  const innovation = Number(row.innovation ?? 0);
  const execution = Number(row.execution ?? 0);
  const presentation = Number(row.presentation ?? 0);
  const impact = Number(row.impact ?? 0);
  const round = normalizeJudgeRound(row.round);
  const key = `${String(row.team_id || '').toUpperCase()}::${String(row.judge_email || '').toLowerCase()}::${round}`;
  const legacyKey = `${String(row.team_id || '').toUpperCase()}::${String(row.judge_email || '').toLowerCase()}`;
  const overrides = getScoreLockOverrides();
  const override = overrides[key] ?? (round === 'round1' ? overrides[legacyKey] : undefined);
  const locked =
    typeof row.locked === 'boolean'
      ? row.locked
      : typeof override === 'boolean'
      ? override
      : true;

  return {
    teamId: row.team_id,
    judgeEmail: (row.judge_email || '').toLowerCase(),
    judgeName: row.judge_name ?? undefined,
    round,
    innovation,
    execution,
    presentation,
    impact,
    totalScore: Number(row.total_score ?? innovation + execution + presentation + impact),
    remarks: row.remarks ?? undefined,
    locked,
    updatedAt: row.updated_at ?? undefined,
  };
}

export async function fetchAllMultiJudgeScores(): Promise<JudgeScoreEntry[]> {
  if (!isSupabaseConfigured || !supabase) return [];
  const { data, error } = await supabase
    .from('multi_judge_scores')
    .select('*')
    .order('updated_at', { ascending: false });

  const multiRows = !error && data ? data.map(mapMultiJudgeRow) : [];
  const multiTeamIds = new Set(multiRows.map((m) => m.teamId));

  // Merge any legacy single-row judge_scores that haven't been backfilled into multi_judge_scores yet
  const legacy = await fetchJudgeScores();
  const missingLegacy: JudgeScoreEntry[] = legacy
    .filter(
      (s) =>
        !multiTeamIds.has(s.teamId) &&
        !(s.judgeEmail || '').toLowerCase().includes('judge(s)')
    )
    .map((s) => ({
      teamId: s.teamId,
      judgeEmail: (s.judgeEmail || 'judge@synora.org').toLowerCase(),
      round: 'round1' as JudgeRoundId,
      innovation: s.innovation,
      execution: s.execution,
      presentation: s.presentation,
      impact: s.impact,
      totalScore: s.totalScore,
      remarks: s.remarks,
      locked: s.locked,
      updatedAt: s.updatedAt,
    }));

  return [...multiRows, ...missingLegacy];
}

export async function upsertSingleJudgeScore(
  entry: Omit<JudgeScoreEntry, 'totalScore' | 'updatedAt' | 'locked' | 'round'> & {
    round?: JudgeRoundId;
  }
): Promise<{ ok: boolean; entry?: JudgeScoreEntry; message?: string }> {
  if (!isSupabaseConfigured || !supabase) {
    return { ok: false, message: 'Supabase is not configured.' };
  }

  const cleanTeamId = entry.teamId.trim().toUpperCase();
  const cleanEmail = entry.judgeEmail.trim().toLowerCase();
  const round = normalizeJudgeRound(entry.round);
  if (!cleanTeamId || !cleanEmail || !cleanEmail.includes('@')) {
    return {
      ok: false,
      message: 'Please sign in with a valid authorized judge Google account before saving marks.',
    };
  }
  const lockKey = `${cleanTeamId}::${cleanEmail}::${round}`;

  // Check if this judge already submitted & locked marks for this team in this round
  const existingRes = await supabase
    .from('multi_judge_scores')
    .select('*')
    .eq('team_id', cleanTeamId)
    .eq('judge_email', cleanEmail)
    .eq('round', round)
    .maybeSingle();

  if (existingRes.error && existingRes.error.message.toLowerCase().includes('multi_judge_scores')) {
    // Table not created yet — fall back to legacy single-judge table
    const legacyRes = await upsertJudgeScore({
      teamId: cleanTeamId,
      innovation: entry.innovation,
      execution: entry.execution,
      presentation: entry.presentation,
      impact: entry.impact,
      judgeEmail: cleanEmail,
      remarks: entry.remarks,
    });
    if (!legacyRes.ok || !legacyRes.score) {
      return { ok: false, message: legacyRes.message };
    }
    return {
      ok: true,
      entry: {
        ...legacyRes.score,
        judgeName: entry.judgeName,
        round,
      },
    };
  }

  if (existingRes.data) {
    const mapped = mapMultiJudgeRow(existingRes.data);
    if (mapped.locked) {
      return {
        ok: false,
        message: `Your ${round.toUpperCase()} evaluation for ${cleanTeamId} is already locked. Only ${PRIMARY_ADMIN_EMAIL} can grant edit permission.`,
      };
    }
  }

  const clamp25 = (n: number) => Math.min(25, Math.max(0, Math.round((Number(n) || 0) * 100) / 100));
  const now = new Date().toISOString();
  const payload = {
    team_id: cleanTeamId,
    judge_email: cleanEmail,
    judge_name: entry.judgeName ?? cleanEmail.split('@')[0],
    round,
    innovation: clamp25(entry.innovation),
    execution: clamp25(entry.execution),
    presentation: clamp25(entry.presentation),
    impact: clamp25(entry.impact),
    remarks: entry.remarks ?? null,
    locked: true,
    updated_at: now,
  };

  let { data, error } = await supabase
    .from('multi_judge_scores')
    .upsert(payload, { onConflict: 'team_id,judge_email,round' })
    .select('*')
    .maybeSingle();

  // Safe fallback before Migration 025 replaces unique(team_id,judge_email)
  if (
    error &&
    /no unique or exclusion constraint|42p10|on conflict/i.test(error.message)
  ) {
    if (round !== 'round1') {
      return {
        ok: false,
        message:
          'Multi-round database upgrade (Migration 025) must be applied before saving Round 2 or Round 3 scores separately.',
      };
    }
    const retry = await supabase
      .from('multi_judge_scores')
      .upsert(payload, { onConflict: 'team_id,judge_email' })
      .select('*')
      .maybeSingle();
    data = retry.data;
    error = retry.error;
  }

  if (error) {
    const isRlsDenied =
      error.code === '42501' || /row-level security/i.test(error.message || '');
    return {
      ok: false,
      message: isRlsDenied
        ? `Could not save ${round.toUpperCase()} marks for ${cleanTeamId}: either this evaluation is already locked or your account lacks judge/admin permission.`
        : error.message,
    };
  }

  setScoreLockOverride(lockKey, true);
  // Note: Migration 027 Postgres AFTER trigger automatically syncs the true
  // cross-judge aggregate to public.judge_scores atomically (zero client 403s).

  const saved: JudgeScoreEntry = data
    ? mapMultiJudgeRow(data)
    : {
        ...entry,
        teamId: cleanTeamId,
        judgeEmail: cleanEmail,
        round,
        innovation: payload.innovation,
        execution: payload.execution,
        presentation: payload.presentation,
        impact: payload.impact,
        totalScore: payload.innovation + payload.execution + payload.presentation + payload.impact,
        locked: true,
        updatedAt: now,
      };

  return { ok: true, entry: saved };
}

export async function unlockSingleJudgeScore(
  actorEmail: string,
  teamId: string,
  targetJudgeEmail: string,
  round: JudgeRoundId = 'round1'
): Promise<{ ok: boolean; message: string }> {
  if (!isPrimaryAdmin(actorEmail)) {
    return {
      ok: false,
      message: `Only ${PRIMARY_ADMIN_EMAIL} can grant permission to change marks.`,
    };
  }
  if (!isSupabaseConfigured || !supabase) {
    return { ok: false, message: 'Supabase is not configured.' };
  }

  const cleanJudge = targetJudgeEmail.trim().toLowerCase();
  const cleanRound = normalizeJudgeRound(round);
  const lockKey = `${teamId.toUpperCase()}::${cleanJudge}::${cleanRound}`;
  setScoreLockOverride(lockKey, false);

  const { error } = await supabase
    .from('multi_judge_scores')
    .update({ locked: false })
    .eq('team_id', teamId)
    .eq('judge_email', cleanJudge)
    .in('round', cleanRound === 'round1' ? ['round1', 'finals'] : [cleanRound]);

  if (error && error.message.toLowerCase().includes('multi_judge_scores')) {
    return await unlockJudgeScore(actorEmail, teamId);
  }
  if (error) return { ok: false, message: error.message };

  return {
    ok: true,
    message: `Unlocked ${cleanRound.toUpperCase()} marks for ${cleanJudge} on team ${teamId}.`,
  };
}

export function subscribeToMultiJudgeRealtime(
  onUpdate: () => void,
  options?: { judgeEmail?: string; onStatusChange?: (status: 'SUBSCRIBED' | 'DISCONNECTED') => void }
): () => void {
  const cleanEmail = options?.judgeEmail?.trim().toLowerCase();
  const filter = cleanEmail ? `judge_email=eq.${cleanEmail}` : undefined;
  return createResilientChannel(
    cleanEmail ? `multi-judge-realtime-${cleanEmail}` : 'multi-judge-realtime',
    'multi_judge_scores',
    () => onUpdate(),
    options?.onStatusChange,
    filter
  );
}


export async function fetchMyJudgeScores(judgeEmail: string): Promise<JudgeScoreEntry[]> {
  if (!isSupabaseConfigured || !supabase) return [];
  const cleanEmail = judgeEmail.trim().toLowerCase();
  if (!cleanEmail) return [];

  const { data, error } = await supabase
    .from('multi_judge_scores')
    .select('*')
    .eq('judge_email', cleanEmail)
    .order('updated_at', { ascending: false });

  if (!error && data) {
    return data.map(mapMultiJudgeRow);
  }

  // Fallback to legacy table filtered strictly by this judge's email
  const legacy = await fetchJudgeScores();
  return legacy
    .filter((s) => (s.judgeEmail || '').trim().toLowerCase() === cleanEmail)
    .map((s) => ({
      teamId: s.teamId,
      judgeEmail: cleanEmail,
      round: 'round1' as JudgeRoundId,
      innovation: s.innovation,
      execution: s.execution,
      presentation: s.presentation,
      impact: s.impact,
      totalScore: s.totalScore,
      remarks: s.remarks,
      locked: s.locked,
      updatedAt: s.updatedAt,
    }));
}


// ============================================================================
// INSTANT SECRET TEAM PASSWORD AUTH + ADMIN PASSWORD VAULT
// ============================================================================
export async function loginTeamWithPassword(
  teamNameOrPassId: string,
  teamPassword: string,
  leaderPhone: string
): Promise<{ ok: boolean; ticket?: TeamTicket; message: string }> {
  if (!isSupabaseConfigured || !supabase) {
    return { ok: false, message: 'Supabase is not configured.' };
  }

  const cleanQuery = teamNameOrPassId.trim();
  const cleanPwd = teamPassword.trim().toUpperCase();
  const cleanPhone = leaderPhone.replace(/\D/g, '').slice(-10);

  if (!cleanQuery || !cleanPwd || cleanPhone.length < 6) {
    return {
      ok: false,
      message: 'Enter your Team Name (or Pass ID), Unique Team Password, and Leader Phone.',
    };
  }

  // 1. Try server-side SECURITY DEFINER RPC first (supports bcrypt hashes cleanly)
  try {
    const rpcRes = await supabase.rpc('verify_team_login', {
      p_query: cleanQuery,
      p_password: cleanPwd,
      p_phone: cleanPhone,
    });
    if (!rpcRes.error && rpcRes.data) {
      if (rpcRes.data.ok && rpcRes.data.team) {
        return {
          ok: true,
          ticket: mapRowToTeamTicket(rpcRes.data.team),
          message: 'Login successful.',
        };
      }
      if (!rpcRes.data.ok && rpcRes.data.message) {
        return { ok: false, message: rpcRes.data.message };
      }
    }
  } catch {
    // Fallback cleanly if RPC isn't installed yet
  }

  let matchedTicket: TeamTicket | null = null;

  const isPassIdFormat = cleanQuery.toUpperCase().startsWith('SYN26-');
  const isEmailFormat = cleanQuery.includes('@');
  const queryBuilder = isPassIdFormat
    ? supabase.from('teams').select(TEAM_DETAIL_COLUMNS_NO_BLOBS).eq('team_id', cleanQuery.toUpperCase())
    : isEmailFormat
    ? supabase.from('teams').select(TEAM_DETAIL_COLUMNS_NO_BLOBS).ilike('leader_email', cleanQuery)
    : supabase.from('teams').select(TEAM_DETAIL_COLUMNS_NO_BLOBS).ilike('team_name', cleanQuery);

  const { data, error } = await queryBuilder;
  if (!error && data && data.length > 0) {
    const phoneMatches = data.filter((r: any) => {
      const dbPhone = (r.leader_phone || '').replace(/\D/g, '').slice(-10);
      return dbPhone === cleanPhone;
    });
    const exactMatch = phoneMatches.find(
      (r: any) => (r.team_password || '').trim().toUpperCase() === cleanPwd
    );
    const row = exactMatch || phoneMatches[0];
    if (row) {
      matchedTicket = mapRowToTeamTicket(row);
    }
  }

  if (!matchedTicket) {
    try {
      const { SynoraApi } = await import('./api');
      const localMatch = SynoraApi.getAllTeams().find((t) => {
        const tId = (t.teamId || '').trim().toUpperCase();
        const tName = (t.teamName || '').trim().toLowerCase();
        const tEmail = (t.leaderEmail || '').trim().toLowerCase();
        const tPhone = (t.leaderPhone || '').replace(/\D/g, '').slice(-10);
        return (
          tPhone === cleanPhone &&
          (tId === cleanQuery.toUpperCase() ||
            tName === cleanQuery.toLowerCase() ||
            tEmail === cleanQuery.toLowerCase())
        );
      });
      if (localMatch) {
        matchedTicket = localMatch;
      }
    } catch {
      // ignore fallback errors
    }
  }

  if (!matchedTicket) {
    return {
      ok: false,
      message: 'Team not found or Leader Phone does not match.',
    };
  }

  const expectedPwd = (
    matchedTicket.teamPassword ||
    getLocalTeamPasswordsMap()[matchedTicket.teamId.toUpperCase()] ||
    ''
  )
    .trim()
    .toUpperCase();

  if (!expectedPwd) {
    return {
      ok: false,
      message:
        'Your team password has not been issued yet. Ask the Main Admin at the helpdesk to generate/view it.',
    };
  }

  if (expectedPwd !== cleanPwd) {
    return {
      ok: false,
      message: 'Incorrect Unique Team Password. Check your registration confirmation or ask the Main Admin.',
    };
  }

  if (!matchedTicket.checkedIn) {
    return {
      ok: false,
      message:
        'Check-in required: QR attendance must be marked at the Organizer Desk before logging into the Team Portal.',
    };
  }

  return { ok: true, ticket: matchedTicket, message: 'Login successful.' };
}

export async function resetTeamPassword(
  actorEmail: string,
  teamOrId: string | TeamTicket
): Promise<{ ok: boolean; password?: string; message: string }> {
  if (!isPrimaryAdmin(actorEmail)) {
    return {
      ok: false,
      message: `Only ${PRIMARY_ADMIN_EMAIL} can view or reset team passwords.`,
    };
  }

  const teamId = typeof teamOrId === 'string' ? teamOrId : teamOrId.teamId;
  const newPwd = generateTeamPassword();
  setLocalTeamPassword(teamId, newPwd);

  if (isSupabaseConfigured && supabase) {
    let { error } = await supabase
      .from('teams')
      .update({ team_password: newPwd, team_password_hash: null })
      .eq('team_id', String(teamId || '').trim().toUpperCase());
    if (error && error.message.toLowerCase().includes('team_password_hash')) {
      const fallback = await supabase
        .from('teams')
        .update({ team_password: newPwd })
        .eq('team_id', teamId);
      error = fallback.error;
    }

    if (error && !error.message.toLowerCase().includes('team_password')) {
      return { ok: false, message: error.message };
    }
  }

  return {
    ok: true,
    password: newPwd,
    message: `Password for ${teamId} set to ${newPwd}`,
  };
}

export async function generateMissingTeamPasswords(
  actorEmail: string,
  teams: TeamTicket[]
): Promise<{ ok: boolean; count: number; updatedMap: Record<string, string>; message: string }> {
  if (!isPrimaryAdmin(actorEmail)) {
    return {
      ok: false,
      count: 0,
      updatedMap: {},
      message: `Only ${PRIMARY_ADMIN_EMAIL} can generate team passwords.`,
    };
  }

  const localMap = getLocalTeamPasswordsMap();
  const updatedMap: Record<string, string> = {};
  let count = 0;

  for (const team of teams) {
    const existingPwd = team.teamPassword || localMap[team.teamId.toUpperCase()];
    if (!existingPwd) {
      const res = await resetTeamPassword(actorEmail, team);
      if (res.ok && res.password) {
        updatedMap[team.teamId.toUpperCase()] = res.password;
        count++;
      }
    }
  }

  return {
    ok: true,
    count,
    updatedMap,
    message:
      count > 0
        ? `Generated unique passwords for ${count} team(s)!`
        : 'All teams already have unique passwords.',
  };
}

export async function softDeleteTeamRegistrationInSupabase(
  teamId: string,
  reason?: string
): Promise<{ ok: boolean; message: string; missingMigration?: boolean }> {
  if (!isSupabaseConfigured || !supabase) {
    return { ok: false, message: 'Supabase is not configured.' };
  }
  const cleanId = teamId.trim().toUpperCase();
  if (!cleanId) return { ok: false, message: 'Invalid Team ID.' };
  const { data, error } = await supabase.rpc('soft_delete_team_registration', {
    p_team_id: cleanId,
    p_reason: reason ? reason.slice(0, 240) : null,
  });
  if (error) {
    const missing = error.code === 'PGRST202' || /could not find the function/i.test(error.message || '');
    return { ok: false, missingMigration: missing, message: missing ? 'Migration 044 is not applied yet.' : error.message };
  }
  invalidateTeamsCache();
  return { ok: Boolean(data?.ok), message: String(data?.message || (data?.ok ? 'Moved to trash.' : 'Denied.')) };
}

export async function restoreTeamRegistrationInSupabase(
  teamId: string
): Promise<{ ok: boolean; message: string }> {
  if (!isSupabaseConfigured || !supabase) {
    return { ok: false, message: 'Supabase is not configured.' };
  }
  const cleanId = teamId.trim().toUpperCase();
  if (!cleanId) return { ok: false, message: 'Invalid Team ID.' };
  const { data, error } = await supabase.rpc('restore_team_registration', { p_team_id: cleanId });
  if (error) return { ok: false, message: error.message };
  invalidateTeamsCache();
  return { ok: Boolean(data?.ok), message: String(data?.message || (data?.ok ? 'Restored.' : 'Denied.')) };
}

/**
 * Permanently deletes a team registration and dependent records (Admin only).
 * Prefers the atomic `delete_team_registration` RPC (Migration 008) and falls back
 * cleanly to existing RLS-enforced Admin DELETE policies if the RPC is not yet deployed.
 * Also removes private Storage receipt/ID/submission files best-effort.
 */
export async function deleteTeamRegistrationInSupabase(team: {
  teamId: string;
  teamName?: string;
  paymentScreenshotUrl?: string;
  collegeIdCardUrl?: string;
}): Promise<{ ok: boolean; message: string; usedRpc?: boolean }> {
  if (!isSupabaseConfigured || !supabase) {
    return { ok: false, message: 'Supabase is not configured.' };
  }
  const cleanId = team.teamId.trim().toUpperCase();
  if (!cleanId) return { ok: false, message: 'Invalid Team ID.' };

  let deletedViaRpc = false;
  let paymentPath: string | null = team.paymentScreenshotUrl || null;
  let idCardPath: string | null = team.collegeIdCardUrl || null;

  const rpcRes = await supabase.rpc('delete_team_registration', { p_team_id: cleanId });
  if (!rpcRes.error) {
    if (!rpcRes.data?.ok) {
      return {
        ok: false,
        message: rpcRes.data?.message || 'Permission denied or registration not found.',
      };
    }
    deletedViaRpc = true;
    paymentPath = rpcRes.data.paymentUrl || paymentPath;
    idCardPath = rpcRes.data.idCardUrl || idCardPath;
  } else {
    // Fallback for environments where Migration 008 has not been run yet:
    // Uses existing live RLS policies ("Admin delete teams", etc.).
    const msg = String(rpcRes.error.message || '');
    const isMissingFn =
      rpcRes.error.code === 'PGRST202' ||
      msg.toLowerCase().includes('delete_team_registration') ||
      msg.toLowerCase().includes('could not find the function');
    if (!isMissingFn) {
      return { ok: false, message: msg || 'Failed to delete registration.' };
    }

    await supabase.from('multi_judge_scores').delete().eq('team_id', cleanId);
    await supabase.from('judge_scores').delete().eq('team_id', cleanId);
    await supabase.from('mentor_requests').delete().eq('team_id', cleanId);
    const { data: deletedRows, error: delErr } = await supabase
      .from('teams')
      .delete()
      .eq('team_id', cleanId)
      .select('team_id');

    if (delErr) {
      return { ok: false, message: delErr.message || 'Permission denied deleting registration.' };
    }
    if (!deletedRows || deletedRows.length === 0) {
      return {
        ok: false,
        message: 'Could not delete registration (not found or Admin session required).',
      };
    }
  }

  // Best-effort private Storage cleanup (never fails the deletion itself)
  const extractStoragePath = (raw: string | null): string | null => {
    if (!raw) return null;
    if (!raw.startsWith('http://') && !raw.startsWith('https://')) return raw;
    try {
      const u = new URL(raw);
      const match = u.pathname.match(/\/(?:object\/(?:public|sign|authenticated)\/)?(?:receipts|submissions)\/(.+)$/);
      return match ? decodeURIComponent(match[1]) : null;
    } catch {
      return null;
    }
  };
  const receiptPaths = [extractStoragePath(paymentPath), extractStoragePath(idCardPath)].filter(
    (p): p is string => Boolean(p)
  );
  if (receiptPaths.length > 0) {
    try {
      await supabase.storage.from('receipts').remove(receiptPaths);
    } catch {}
  }

  invalidateTeamsCache();
  invalidateMyRegisteredTeamCache();
  void import('./platformService')
    .then((m) => m.invalidateProblemStatementUsageCache())
    .catch(() => {});
  return {
    ok: true,
    usedRpc: deletedViaRpc,
    message: `Permanently deleted "${team.teamName || cleanId}" (${cleanId}) from Supabase.`,
  };
}

// ============================================================================
// PAYMENT VERIFICATION & DUPLICATE-UTR PRE-CHECK (MIGRATION 013)
// ============================================================================
export async function checkUtrAvailable(
  txnId: string
): Promise<{ available: boolean; reason?: string }> {
  const clean = txnId.trim();
  if (!clean) return { available: false, reason: 'Please enter a UTR / Transaction ID.' };
  if (!isSupabaseConfigured || !supabase) return { available: true };
  try {
    const { data, error } = await supabase.rpc('check_utr_available', {
      p_txn_id: clean,
    });
    if (error || !data || typeof data !== 'object') {
      // Gracefully fall back to DB trigger enforcement on submit
      return { available: true };
    }
    return {
      available: Boolean((data as any).available),
      reason: (data as any).reason ? String((data as any).reason) : undefined,
    };
  } catch {
    return { available: true };
  }
}

export async function setTeamPaymentStatus(
  teamId: string,
  status: 'pending' | 'verified' | 'rejected',
  note?: string
): Promise<{
  ok: boolean;
  message: string;
  paymentStatus?: 'pending' | 'verified' | 'rejected';
  paymentNote?: string;
  paymentVerifiedBy?: string;
  paymentVerifiedAt?: string;
}> {
  if (!isSupabaseConfigured || !supabase) {
    return { ok: false, message: 'Supabase is not configured.' };
  }
  try {
    const { data, error } = await supabase.rpc('set_team_payment_status', {
      p_team_id: teamId,
      p_status: status,
      p_note: note?.trim() || null,
    });
    if (error) {
      return { ok: false, message: error.message || 'Could not update payment status.' };
    }
    if (!data || !(data as any).ok) {
      return { ok: false, message: (data as any)?.message || 'Payment update failed.' };
    }
    invalidateTeamsCache();
    return {
      ok: true,
      message:
        status === 'verified'
          ? `Marked ${teamId} payment as Verified.`
          : status === 'rejected'
            ? `Marked ${teamId} payment as Rejected (Pass placed on hold).`
            : `Reset ${teamId} payment to Pending.`,
      paymentStatus: (data as any).paymentStatus,
      paymentNote: (data as any).paymentNote ?? undefined,
      paymentVerifiedBy: (data as any).paymentVerifiedBy ?? undefined,
      paymentVerifiedAt: (data as any).paymentVerifiedAt ?? undefined,
    };
  } catch (err: any) {
    return { ok: false, message: err?.message || 'Network error updating payment status.' };
  }
}
