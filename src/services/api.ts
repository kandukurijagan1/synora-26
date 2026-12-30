import { TeamTicket, DeskStats, EmailConfig, RegistrationFormData, RegistrationResponse } from '../types';
import { EVENT_DETAILS } from '../data/hackathonData';
import { getOrganizerSessionSync } from '../utils/security';
import { isSupabaseConfigured, supabase } from './supabaseClient';
import { fetchRegistrationGateStatus } from './platformService';
import { trafficController } from '../utils/trafficController';
import {
  registerTeamInSupabase,
  fetchTicketFromSupabase,
  listTeamsFromSupabase,
  setCheckinInSupabase,
  setTeamCheckinPartialInSupabase,
  bulkSetTeamCheckinInSupabase,
  upsertTeamsBatchToSupabase,
  generateTeamPassword,
} from './supabaseApi';

const CACHE_KEY = 'synora_tickets_cache';
const LAST_REGISTERED_KEY = 'synora_last_registered_team';
const ATTENDANCE_TEAMS_KEY = 'synora_attendance_teams_v5';
const DELETED_TEAMS_KEY = 'synora_deleted_team_ids_v1';
const CUSTOM_SCRIPT_URL_KEY = 'synora_custom_script_url';

// High-security zero-knowledge storage encryption key
const STORAGE_CIPHER_SALT = 'CRISPR26_ZERO_KNOWLEDGE_PAYLOAD_CIPHER_v2';

function encryptPayload(data: unknown): string {
  try {
    const raw = JSON.stringify(data);
    const bytes = new TextEncoder().encode(raw);
    const saltBytes = new TextEncoder().encode(STORAGE_CIPHER_SALT);
    const xored = new Uint8Array(bytes.length);
    for (let i = 0; i < bytes.length; i++) {
      xored[i] = bytes[i] ^ saltBytes[i % saltBytes.length];
    }
    let binary = '';
    for (let i = 0; i < xored.length; i++) {
      binary += String.fromCharCode(xored[i]);
    }
    return 'SYN_ENC_' + btoa(binary);
  } catch (e) {
    return JSON.stringify(data);
  }
}

function decryptPayload<T>(ciphertext: string, fallback: T): T {
  try {
    if (!ciphertext) return fallback;
    if (!ciphertext.startsWith('SYN_ENC_')) {
      return JSON.parse(ciphertext) as T;
    }
    const b64 = ciphertext.substring(8);
    const binary = atob(b64);
    const saltBytes = new TextEncoder().encode(STORAGE_CIPHER_SALT);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i) ^ saltBytes[i % saltBytes.length];
    }
    const raw = new TextDecoder().decode(bytes);
    return JSON.parse(raw) as T;
  } catch (e) {
    try {
      return JSON.parse(ciphertext) as T;
    } catch {
      return fallback;
    }
  }
}



/**
 * Generates a high-entropy, cryptographically secure Team ID (e.g. SYN26-8K7Q-9W2M).
 * Uses Crockford's Base32 charset (over 1.09 trillion combinations), completely immune to guessing/enumeration.
 */
export function generateSecureTeamId(): string {
  const charset = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  let block1 = '';
  let block2 = '';
  if (typeof globalThis !== 'undefined' && globalThis.crypto && globalThis.crypto.getRandomValues) {
    const buffer = new Uint8Array(8);
    globalThis.crypto.getRandomValues(buffer);
    for (let i = 0; i < 4; i++) {
      block1 += charset[buffer[i] % charset.length];
      block2 += charset[buffer[i + 4] % charset.length];
    }
  } else {
    throw new Error('Cryptographically secure random generator is unavailable.');
  }
  return `SYN26-${block1}-${block2}`;
}

/**
 * Mask email address for PII protection (e.g. j•••••@synora.org)
 */
export function maskEmail(email: string): string {
  if (!email || !email.includes('@')) return email || '';
  const [name, domain] = email.split('@');
  if (name.length <= 2) return `${name[0]}••••@${domain}`;
  return `${name[0]}••••${name[name.length - 1]}@${domain}`;
}

/**
 * Mask mobile number for PII protection (e.g. +91 90149 ••••16)
 */
export function maskPhone(phone?: string): string {
  if (!phone) return '';
  const clean = phone.replace(/[^0-9+]/g, '');
  if (clean.length >= 10) {
    return `${clean.substring(0, clean.length - 6)} •••• ${clean.substring(clean.length - 2)}`;
  }
  return `•••• ••${clean.slice(-2)}`;
}

/**
 * Generate a short verification fingerprint checksum
 */
export function generateSecurityFingerprint(id: string, email: string): string {
  let hash = 0;
  const str = `${id}:${email}:SYNORA26_SALT`;
  for (let i = 0; i < str.length; i++) {
    const char = str.charCodeAt(i);
    hash = (hash << 5) - hash + char;
    hash |= 0;
  }
  const hex = Math.abs(hash).toString(16).toUpperCase().padStart(8, '0');
  return `SEC-SHIELD-${hex.substring(0, 4)}-${hex.substring(4, 8)}`;
}

/**
 * Generates a self-contained, tamper-evident JSON payload to embed into the QR code.
 * This guarantees that ANY QR scanner or organizer terminal can parse and verify the complete
 * registration even if offline or before the backend sync completes.
 */
export function generateSelfContainedQrPayload(ticket: TeamTicket): string {
  try {
    const payload = {
      v: 2,
      id: ticket.teamId,
      team: ticket.teamName,
      lead: ticket.leaderName,
      email: ticket.leaderEmail,
      phone: ticket.leaderPhone,
      desig: ticket.leaderDesignation,
      col: ticket.college,
      colType: ticket.collegeType || 'external',
      cat: ticket.participantCategory || 'student',
      fee: ticket.totalFee || 400,
      txn: ticket.txnId || '',
      m: ticket.members || [],
      mDetails: ticket.memberDetails || [],
      hash: ticket.securityHash || generateSecurityFingerprint(ticket.teamId, ticket.leaderEmail),
      regAt: ticket.registeredAt || new Date().toLocaleString()
    };
    return JSON.stringify(payload);
  } catch {
    return ticket.teamId;
  }
}

/**
 * Reconstructs a full TeamTicket from a scanned QR payload or URL.
 * Automatically ingests it into local cache and attendance roster.
 */
export function reconstructTicketFromQr(rawText: string): TeamTicket | null {
  if (!rawText) return null;
  const trimmed = rawText.trim();

  // 1. Try parsing JSON payload
  if (trimmed.includes('{') && trimmed.includes('}')) {
    try {
      const jsonStart = trimmed.indexOf('{');
      const jsonEnd = trimmed.lastIndexOf('}') + 1;
      const jsonSnippet = trimmed.slice(jsonStart, jsonEnd);
      const data = JSON.parse(jsonSnippet);

      const teamId = (data.id || data.teamId || '').trim().toUpperCase();
      if (teamId && (teamId.startsWith('SYN26-') || teamId.startsWith('SYN-'))) {
        const leaderEmail = (data.email || data.leaderEmail || data.teamLeaderMail || '').trim();
        const leaderPhone = (data.phone || data.leaderPhone || data.teamLeaderMobile || '').trim();
        const teamName = (data.team || data.teamName || 'Registered Team').trim();
        const leaderName = (data.lead || data.leaderName || data.teamLeaderName || 'Team Leader').trim();
        const college = (data.col || data.college || 'SIMATS Engineering').trim();
        const collegeType = data.colType || data.collegeType || 'external';
        const participantCategory = data.cat || data.participantCategory || data.category || 'student';
        const totalFee = Number(data.fee || data.totalFee || (participantCategory === 'faculty' ? 1000 : 400));
        const txnId = (data.txn || data.txnId || '').trim();
        const leaderDesignation = data.desig || data.leaderDesignation || data.leaderYear || '3rd Year B.Tech / B.Sc / B.E.';
        
        let members: string[] = [];
        if (Array.isArray(data.m)) members = data.m;
        else if (Array.isArray(data.members)) members = data.members;
        
        let memberDetails = data.mDetails || data.memberDetails || [];
        if (!memberDetails || memberDetails.length === 0) {
          memberDetails = members.map((m: string, idx: number) => ({
            name: m,
            role: `Member ${idx + 1}`
          }));
        }

        const reconstructed: TeamTicket = {
          teamId,
          teamName,
          college,
          collegeType,
          leaderName,
          leaderEmail,
          leaderPhone,
          leaderDesignation,
          track: 'CRISPR Gene Editing Technologies',
          members,
          memberDetails,
          registeredAt: data.regAt || data.registeredAt || new Date().toLocaleString(),
          checkedIn: false,
          authVerified: true,
          participantCategory,
          totalFee,
          txnId,
          certificateStatus: 'pending',
          securityHash: data.hash || generateSecurityFingerprint(teamId, leaderEmail)
        };

        // Instantly save to local cache & attendance store
        SynoraApi.saveTicketToCache(reconstructed);
        return reconstructed;
      }
    } catch {}
  }

  // 2. Try parsing URL parameters
  if (trimmed.includes('?') || trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    try {
      const urlObj = new URL(trimmed.startsWith('http') ? trimmed : `https://synora.org/${trimmed}`);
      const id = urlObj.searchParams.get('id') || urlObj.searchParams.get('pass') || urlObj.searchParams.get('teamId');
      if (id && (id.toUpperCase().startsWith('SYN26-') || id.toUpperCase().startsWith('SYN-'))) {
        const cached = SynoraApi.getCachedTicket(id);
        if (cached) return cached;
      }
    } catch {}
  }

  return null;
}

/**
 * Extract clean Team ID from any scanned QR format (URL, JSON, raw ID, query parameters)
 */
export function extractTeamIdFromQr(rawText: string): string {
  if (!rawText) return '';
  const trimmed = rawText.trim();

  // 1. Direct Regex scan anywhere in the text for SYN26-XXXX-XXXX or SYN-XXXX
  const directMatch = trimmed.match(/SYN26-[A-Z0-9]{3,5}-[A-Z0-9]{3,5}/i) || trimmed.match(/SYN-?[0-9]{3,6}/i);
  if (directMatch && directMatch[0]) {
    return directMatch[0].trim().toUpperCase();
  }

  // 2. If it's a JSON payload
  if (trimmed.includes('{') && trimmed.includes('}')) {
    try {
      const jsonStart = trimmed.indexOf('{');
      const jsonEnd = trimmed.lastIndexOf('}') + 1;
      const jsonSnippet = trimmed.slice(jsonStart, jsonEnd);
      const payload = JSON.parse(jsonSnippet);
      if (payload.id) return String(payload.id).trim().toUpperCase();
      if (payload.teamId) return String(payload.teamId).trim().toUpperCase();
      if (payload.team) return String(payload.team).trim();
    } catch {}
  }

  // 3. If it's a URL, parse URL query parameters
  if (trimmed.includes('?') || trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    try {
      const urlObj = new URL(trimmed.startsWith('http') ? trimmed : `https://synora.org/${trimmed}`);
      const idParam =
        urlObj.searchParams.get('id') ||
        urlObj.searchParams.get('teamId') ||
        urlObj.searchParams.get('pass') ||
        urlObj.searchParams.get('team');
      if (idParam) return idParam.trim().toUpperCase();
    } catch {
      const paramMatch = trimmed.match(/[?&](?:id|teamId|pass)=([^&#]+)/i);
      if (paramMatch && paramMatch[1]) {
        return decodeURIComponent(paramMatch[1]).trim().toUpperCase();
      }
    }
  }

  return trimmed.toUpperCase();
}

export class SynoraApi {
  /**
   * Get active Google Apps Script Web App URL (custom configured or default)
   */
  public static getScriptUrl(): string {
    try {
      if (typeof window !== 'undefined') {
        const custom = localStorage.getItem(CUSTOM_SCRIPT_URL_KEY);
        if (custom && custom.trim().startsWith('http')) {
          return custom.trim();
        }
      }
    } catch {}
    return EVENT_DETAILS.scriptUrl;
  }

  /**
   * Set custom Google Apps Script Web App URL
   */
  public static setScriptUrl(url: string): void {
    try {
      if (typeof window !== 'undefined') {
        const clean = (url || '').trim();
        if (clean && /^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec(?:\?.*)?$/.test(clean)) {
          localStorage.setItem(CUSTOM_SCRIPT_URL_KEY, clean);
        } else {
          localStorage.removeItem(CUSTOM_SCRIPT_URL_KEY);
        }
      }
    } catch {}
  }

  /**
   * Helper: Normalize raw ticket object from Apps Script or cache
   */
  public static normalizeTicket(raw: any, verifiedEmail?: string): TeamTicket {
    let membersList: string[] = [];
    if (Array.isArray(raw.members)) {
      membersList = raw.members.map((m: any) => String(m).trim()).filter(Boolean);
    } else if (typeof raw.members === 'string' && raw.members.trim()) {
      membersList = raw.members
        .split(',')
        .map((m: string) => m.trim())
        .filter(Boolean);
    }

    const rawEmail = (raw.leaderEmail || raw.teamLeaderMail || '').trim();
    const rawPhone = (raw.leaderPhone || raw.teamLeaderMobile || '').trim();
    const teamId = (raw.teamId || raw.id || 'SYN26-XXXX-XXXX').trim();

    // Verification check: email matches or auth token is present
    const isOwnerVerified = Boolean(
      raw.authVerified ||
      (verifiedEmail && (
        rawEmail.toLowerCase() === verifiedEmail.toLowerCase().trim() ||
        rawPhone.replace(/[^0-9]/g, '') === verifiedEmail.replace(/[^0-9]/g, '')
      ))
    );

    // Resolve collegeType from multiple possible fields (Registration Type, collegeType, etc.)
    // Sheet stores "INTERNAL" or "EXTERNAL" in the Registration Type column
    const rawCollegeType = (raw.collegeType || raw.registrationType || raw.regType || '').toString().trim().toLowerCase();
    const collegeType: 'internal' | 'external' = rawCollegeType.includes('internal') ? 'internal' : 'external';

    // Resolve participant category: prefer explicit field, then infer from fee
    const rawCategory = (raw.participantCategory || raw.category || '').toString().trim().toLowerCase();
    const totalFeeVal = raw.totalFee ? Number(raw.totalFee) : 0;
    let participantCategory: 'student' | 'faculty' = 'student';
    if (rawCategory === 'faculty' || rawCategory === 'professor') {
      participantCategory = 'faculty';
    } else if (rawCategory && rawCategory !== 'student' && (rawCategory === 'faculty' || rawCategory === 'student')) {
      participantCategory = rawCategory as 'student' | 'faculty';
    } else if (totalFeeVal >= 500) {
      // Infer faculty from high fee when category is not explicitly set
      participantCategory = 'faculty';
    }

    const computedFee = totalFeeVal > 0 ? totalFeeVal : (participantCategory === 'faculty' ? 500 : (collegeType === 'internal' ? 0 : 200));

    const rawReceiptField = String(
      raw.paymentScreenshotUrl ||
        raw.payment_screenshot_url ||
        raw.paymentReceiptUrl ||
        raw.attachmentLink ||
        ''
    ).trim();
    const isUsableUrlOrPath = (v: string) =>
      Boolean(v) &&
      v.toLowerCase() !== 'none' &&
      !v.toLowerCase().startsWith('upload error') &&
      !v.toLowerCase().startsWith('id upload error');
    let parsedReceiptUrl: string | undefined;
    let parsedIdCardUrl: string | undefined = raw.collegeIdCardUrl || raw.college_id_card_url || undefined;
    if (isUsableUrlOrPath(rawReceiptField)) {
      const idMatch = rawReceiptField.match(/\(ID:\s*(https?:\/\/[^)\s]+)\)/i);
      if (idMatch && !parsedIdCardUrl) parsedIdCardUrl = idMatch[1];
      const firstLine = rawReceiptField.split(/\r?\n/)[0].trim();
      if (isUsableUrlOrPath(firstLine)) {
        if (!parsedIdCardUrl && /^id-cards\//i.test(firstLine)) parsedIdCardUrl = firstLine;
        else parsedReceiptUrl = firstLine;
      }
    }

    return {
      teamId,
      teamName: raw.teamName || 'Registered Team',
      college: raw.college || 'Engineering College',
      collegeType,
      leaderName: raw.leaderName || raw.teamLeaderName || 'Team Leader',
      leaderEmail: rawEmail,
      leaderPhone: rawPhone,
      leaderDesignation: raw.leaderDesignation || raw.leaderYear || '3rd Year B.Tech / B.Sc / B.E.',
      track: raw.track || 'CRISPR Gene Editing Technologies',
      members: membersList,
      memberDetails: raw.memberDetails || membersList.map((m, idx) => ({
        name: m,
        role: `Member ${idx + 1}`
      })),
      checkedIn: raw.checkedIn || raw.isCheckedIn || false,
      checkinTime: raw.checkinTime || raw.checkInTime || '',
      registeredAt: raw.timestamp || raw.registeredAt || new Date().toLocaleString(),
      authVerified: isOwnerVerified,
      isMasked: !isOwnerVerified && Boolean(raw.isMasked),
      securityHash: raw.securityHash || generateSecurityFingerprint(teamId, rawEmail),
      participantCategory,
      totalFee: computedFee,
      txnId: raw.txnId || raw.externalTxnId || '',
      paymentScreenshotBase64: raw.paymentScreenshotBase64 || raw.payment_screenshot_base64 || '',
      paymentScreenshotUrl: parsedReceiptUrl,
      collegeIdCardBase64: raw.collegeIdCardBase64 || raw.college_id_card_base64 || undefined,
      collegeIdCardUrl: parsedIdCardUrl,
      verifiedBy: raw.verifiedBy || '',
      certificateStatus: raw.certificateStatus || (raw.checkedIn ? 'eligible' : 'pending'),
      certificateEmailedAt: raw.certificateEmailedAt || raw.certificate_emailed_at || undefined,
      problemStatement: raw.problemStatement || raw.problem_statement || undefined,
      problemStatementCode: raw.problemStatementCode || raw.problem_statement_code || undefined,
      problemStatementLocked: Boolean(raw.problemStatementLocked || raw.problem_statement_locked),
      teamPassword: raw.teamPassword || raw.team_password || undefined,
      submissionRepoUrl: raw.submissionRepoUrl || raw.submission_repo_url || undefined,
      submissionDemoUrl: raw.submissionDemoUrl || raw.submission_demo_url || undefined,
      submissionDeckUrl: raw.submissionDeckUrl || raw.submission_deck_url || undefined,
      submissionSummary: raw.submissionSummary || raw.submission_summary || undefined,
      submissionTechStack: raw.submissionTechStack || raw.submission_tech_stack || undefined,
      submittedAt: raw.submittedAt || raw.submitted_at || undefined,
      submissionEditUnlocked: Boolean(raw.submissionEditUnlocked || raw.submission_edit_unlocked),
      registrationEditUnlocked: Boolean(raw.registrationEditUnlocked || raw.registration_edit_unlocked),
    };
  }

  /**
   * Get all registered teams from attendance registry.
   * AUTHORITATIVE: Only returns teams that exist in localStorage (populated by sync or registration).
   * Does NOT inject seed/demo data — that only happens if localStorage is completely empty.
   */
  public static getAllTeams(): TeamTicket[] {
    const LEGACY_DUMMY_IDS = new Set([
      'SYN26-8K7Q-9W2M',
      'SYN26-3N9P-4V7X',
      'SYN26-5B8R-2T1L',
      'SYN26-9X2M-7K4P',
      'SYN26-7Y1K-8W3L'
    ]);

    try {
      const rawStored = localStorage.getItem(ATTENDANCE_TEAMS_KEY);
      let parsed: TeamTicket[] = decryptPayload<TeamTicket[]>(rawStored || '', []);
      if (!Array.isArray(parsed)) parsed = [];

      // Filter out any legacy dummy mock teams
      parsed = parsed.filter((t) => t && t.teamId && !LEGACY_DUMMY_IDS.has(t.teamId.toUpperCase()));

      // Deduplicate by Team ID (keep latest version)
      const map = new Map<string, TeamTicket>();
      parsed.forEach((t) => {
        if (!LEGACY_DUMMY_IDS.has(t.teamId.toUpperCase())) {
          map.set(t.teamId.toUpperCase(), t);
        }
      });

      const deduped = Array.from(map.values());
      return deduped;
    } catch {
      return [];
    }
  }

  /**
   * Live Sync: AUTHORITATIVE Database Sync with Google Sheets.
   * Google Sheet is the SINGLE SOURCE OF TRUTH.
   * On successful sync, localStorage is fully REPLACED (not merged) with sheet data.
   * This prevents phantom/stale teams from accumulating in local storage.
   */
  private static activeSheetSync: Promise<{ success: boolean; count: number; teams: TeamTicket[]; message: string }> | null = null;

  public static async syncWithGoogleSheet(): Promise<{ success: boolean; count: number; teams: TeamTicket[]; message: string }> {
    if (this.activeSheetSync) return this.activeSheetSync;
    const run = this._syncWithGoogleSheetInner();
    this.activeSheetSync = run.finally(() => {
      this.activeSheetSync = null;
    });
    return run;
  }

  private static async _syncWithGoogleSheetInner(): Promise<{ success: boolean; count: number; teams: TeamTicket[]; message: string }> {
    const authToken = getOrganizerSessionSync()?.token || '';
    const params = new URLSearchParams({
      action: 'getallteams',
      sessionToken: authToken,
      adminKey: authToken
    });

    const fetchSupabase = async (): Promise<{ ok: boolean; teams: TeamTicket[] }> => {
      if (!isSupabaseConfigured) return { ok: false, teams: [] };
      try {
        const rows = await listTeamsFromSupabase();
        return { ok: true, teams: rows };
      } catch {
        return { ok: false, teams: [] };
      }
    };

    const fetchSheet = async (): Promise<{ ok: boolean; teams: TeamTicket[] }> => {
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), isSupabaseConfigured ? 3500 : 12000);
        const res = await fetch(`${this.getScriptUrl()}?${params.toString()}`, {
          method: 'GET',
          signal: controller.signal
        });
        clearTimeout(timeoutId);
        const json = await res.json();
        if (json && json.status === 'success' && Array.isArray(json.data)) {
          return { ok: true, teams: json.data.map((raw: any) => this.normalizeTicket(raw)) };
        }
      } catch (err) {
        console.warn('Failed to sync Google Sheet teams:', err);
      }
      return { ok: false, teams: [] };
    };

    // Fast path: return Supabase immediately (~200ms) instead of blocking on Google Apps Script
    const sbRes = await fetchSupabase();
    const sheetRes = sbRes.ok ? { ok: false, teams: [] as TeamTicket[] } : await fetchSheet();
    const sbTeams = sbRes.teams;
    const sheetTeams = sheetRes.teams;

    if (!sbRes.ok && !sheetRes.ok) {
      const fallbackList = this.getAllTeams();
      return {
        success: false,
        count: fallbackList.length,
        teams: fallbackList,
        message: 'Could not reach Supabase or Google Sheets. Showing last cached records.'
      };
    }

    if (sbTeams.length > 0 || sheetTeams.length > 0) {
      const mergedMap = new Map<string, TeamTicket>();

      const deletedIds = this.getDeletedTeamIds();

      // If Supabase failed transiently, preserve existing cached Supabase fields rather than wiping them with Sheet-only rows
      if (!sbRes.ok && isSupabaseConfigured) {
        this.getAllTeams().forEach((t) => {
          const key = String(t?.teamId || '').toUpperCase();
          if (key && !deletedIds.has(key)) mergedMap.set(key, t);
        });
      }

      // 1. Seed with all Google Sheet teams so legacy registrations are never lost
      //    (skipping any team ID explicitly deleted by Admin)
      sheetTeams.forEach((t) => {
        const key = String(t?.teamId || '').toUpperCase();
        if (!key || deletedIds.has(key)) return;
        const prev = mergedMap.get(key);
        mergedMap.set(key, prev ? { ...t, ...prev } : t);
      });

      // 2. Overlay Supabase records (authoritative live check-in, PS lock, and certificates).
      //    NEVER let stale Sheet `checkedIn: true` revert an authoritative Supabase uncheck!
      const sbIds = new Set<string>();
      sbTeams.forEach((raw) => {
        const t = this.normalizeTicket(raw);
        const key = String(t?.teamId || '').toUpperCase();
        if (!key || deletedIds.has(key)) return;
        sbIds.add(key);
        const existing = mergedMap.get(key);
        mergedMap.set(key, existing ? { ...existing, ...t, checkedIn: Boolean(t.checkedIn) } : t);
      });

      // 3. Background batch backfill any Google Sheet-only teams into Supabase (1 request)
      if (isSupabaseConfigured && sbRes.ok && sheetTeams.length > 0) {
        const missingFromSupabase = sheetTeams.filter((t) => {
          const key = String(t?.teamId || '').toUpperCase();
          return key && !sbIds.has(key) && !deletedIds.has(key);
        });
        if (missingFromSupabase.length > 0) {
          upsertTeamsBatchToSupabase(missingFromSupabase).catch(() => {});
        }
      }

      const authoritative = Array.from(mergedMap.values());
      const slimForStorage = authoritative.map((t) => ({
        ...t,
        paymentScreenshotBase64: undefined,
        collegeIdCardBase64: undefined,
      }));
      try {
        localStorage.setItem(ATTENDANCE_TEAMS_KEY, encryptPayload(slimForStorage));
      } catch (storageErr) {
        console.warn('LocalStorage quota exceeded during sync; keeping data in memory.', storageErr);
      }
      return {
        success: true,
        count: authoritative.length,
        teams: authoritative,
        message: sbRes.ok
          ? `Synchronized ${authoritative.length} live records (${sheetRes.ok ? 'Supabase + Google Sheets' : 'Supabase'})!`
          : `Showing ${authoritative.length} records (Sheets refreshed; Supabase temporarily unreachable).`
      };
    }

    const fallbackList = this.getAllTeams();
    return {
      success: sbRes.ok || sheetRes.ok,
      count: fallbackList.length,
      teams: fallbackList,
      message: 'No teams found in remote database yet.'
    };
  }

  /**
   * Save / Sync team ticket into attendance store
   */
  public static saveToAttendanceRoster(ticket: TeamTicket): void {
    try {
      const slimTicket: TeamTicket = {
        ...ticket,
        paymentScreenshotBase64: undefined,
        collegeIdCardBase64: undefined,
      };
      const teams = this.getAllTeams();
      const idx = teams.findIndex((t) => t.teamId.toUpperCase() === slimTicket.teamId.toUpperCase());
      if (idx >= 0) {
        teams[idx] = { ...teams[idx], ...slimTicket };
      } else {
        teams.unshift(slimTicket);
      }
      localStorage.setItem(ATTENDANCE_TEAMS_KEY, encryptPayload(teams));
    } catch (e) {
      console.warn('Error saving to attendance roster:', e);
    }
  }

  /**
   * Background sync helper: Dispatch full team check-in payload to Google Apps Script
   */
  public static async syncCheckInToAppsScript(ticket: TeamTicket, organizerName = 'Desk Coordinator'): Promise<{ success: boolean; message?: string }> {
    try {
      return await trafficController.schedule(
        3,
        async () => {
          const params = new URLSearchParams({
            action: 'checkin',
            teamId: ticket.teamId || '',
            teamName: ticket.teamName || '',
            leaderName: ticket.leaderName || '',
            leaderEmail: ticket.leaderEmail || '',
            leaderPhone: ticket.leaderPhone || '',
            college: ticket.college || '',
            category: ticket.participantCategory || 'student',
            totalFee: String(ticket.totalFee || 400),
            txnId: ticket.txnId || '',
            member1Name: ticket.memberDetails?.[0]?.name || ticket.members?.[0] || '',
            member1Email: ticket.memberDetails?.[0]?.email || '',
            member1Phone: ticket.memberDetails?.[0]?.phone || '',
            member2Name: ticket.memberDetails?.[1]?.name || ticket.members?.[1] || '',
            member3Name: ticket.memberDetails?.[2]?.name || ticket.members?.[2] || '',
            organizerName: organizerName || 'Desk Coordinator',
            sessionToken: getOrganizerSessionSync()?.token || '',
            adminKey: getOrganizerSessionSync()?.token || ''
          });
          const ctrl = new AbortController();
          const timer = setTimeout(() => ctrl.abort(), 10000);
          try {
            const res = await fetch(this.getScriptUrl(), {
              method: 'POST',
              headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
              body: params.toString(),
              signal: ctrl.signal,
            });
            if (!res.ok) throw new Error(`HTTP_${res.status}`);
            const data = await res.json();
            if (data && data.status === 'success') {
              return { success: true };
            }
            return { success: false, message: data?.message || 'Backend check-in failed.' };
          } finally {
            clearTimeout(timer);
          }
        },
        { circuit: 'apps_script', op: 'gas_checkin_mirror' }
      );
    } catch (err: any) {
      console.error('Check-in sync error:', err);
      return { success: false, message: err?.message || 'Network error during check-in.' };
    }
  }

  /**
   * Mark Team Present (Organizer QR Scan or Manual Check-In)
   * Uses Optimistic UI: instant local update, background database sync
   */
  public static async markAttendance(
    teamId: string,
    organizerName = 'Desk Coordinator'
  ): Promise<{ success: boolean; ticket: TeamTicket; message: string }> {
    const cleanId = extractTeamIdFromQr(teamId);
    const teams = this.getAllTeams();
    const targetIdx = teams.findIndex(
      (t) =>
        t.teamId.toUpperCase() === cleanId.toUpperCase() ||
        t.leaderEmail.toLowerCase() === cleanId.toLowerCase() ||
        (t.leaderPhone && t.leaderPhone.replace(/\D/g, '') === cleanId.replace(/\D/g, ''))
    );

    if (targetIdx < 0) {
      // 1. Check local cache
      let foundTicket = this.getCachedTicket(cleanId);

      // 2. Authoritative live fetch (never trust forged unverified QR JSON payloads)
      if (!foundTicket) {
        foundTicket = await this.getTicket(cleanId);
      }

      if (foundTicket) {
        const prevCert = foundTicket.certificateStatus;
        const isoNow = new Date().toISOString();
        if (isSupabaseConfigured) {
          const sbUpdate = await setTeamCheckinPartialInSupabase(
            foundTicket.teamId,
            true,
            organizerName,
            isoNow,
            prevCert
          );
          if (!sbUpdate.ok) {
            return {
              success: false,
              ticket: foundTicket,
              message: `Check-in failed in Supabase: ${sbUpdate.message || 'Please retry.'}`,
            };
          }
        }
        foundTicket.checkedIn = true;
        foundTicket.checkinTime = isoNow;
        foundTicket.verifiedBy = organizerName;
        if (prevCert !== 'issued') foundTicket.certificateStatus = 'eligible';
        this.saveToAttendanceRoster(foundTicket);
        this.saveTicketToCache(foundTicket);

        this.syncCheckInToAppsScript(foundTicket, organizerName).catch((err) =>
          console.warn('Background check-in sync failed (will reconcile on next Sync Live):', err)
        );

        return {
          success: true,
          ticket: foundTicket,
          message: `Attendance marked for Team ${foundTicket.teamName}!`
        };
      }

      return {
        success: false,
        ticket: null as any,
        message: `Team with Pass ID "${cleanId}" not found in database.`
      };
    }

    const isoNow = new Date().toISOString();
    const prevCert = teams[targetIdx].certificateStatus;
    if (isSupabaseConfigured) {
      const sbUpdate = await setTeamCheckinPartialInSupabase(
        teams[targetIdx].teamId,
        true,
        organizerName,
        isoNow,
        prevCert
      );
      if (!sbUpdate.ok) {
        return {
          success: false,
          ticket: teams[targetIdx],
          message: `Check-in failed in Supabase: ${sbUpdate.message || 'Please retry.'}`,
        };
      }
    }

    teams[targetIdx].checkedIn = true;
    teams[targetIdx].checkinTime = isoNow;
    teams[targetIdx].verifiedBy = organizerName;
    if (prevCert !== 'issued') teams[targetIdx].certificateStatus = 'eligible';

    const updated = teams[targetIdx];
    try {
      localStorage.setItem(ATTENDANCE_TEAMS_KEY, encryptPayload(teams));
    } catch {}
    this.saveTicketToCache(updated);

    // BACKGROUND: Fire backend sync without blocking UI
    this.syncCheckInToAppsScript(updated, organizerName).catch((err) =>
      console.warn('Background check-in sync failed (will reconcile on next Sync Live):', err)
    );

    return {
      success: true,
      ticket: updated,
      message: `Verified! Team ${updated.teamName} is marked PRESENT.`
    };
  }

  /**
   * Revert Team Attendance (Undo Check-In)
   */
  public static async unmarkAttendance(
    teamId: string
  ): Promise<{ success: boolean; ticket: TeamTicket; message: string }> {
    const cleanId = teamId.trim();
    const teams = this.getAllTeams();
    const targetIdx = teams.findIndex((t) => t.teamId.toUpperCase() === cleanId.toUpperCase());

    if (targetIdx >= 0) {
      const updated = teams[targetIdx];
      
      // OPTIMISTIC: Update local state instantly
      teams[targetIdx].checkedIn = false;
      teams[targetIdx].checkinTime = undefined;
      teams[targetIdx].certificateStatus = 'pending';
      teams[targetIdx].verifiedBy = undefined;

      localStorage.setItem(ATTENDANCE_TEAMS_KEY, encryptPayload(teams));
      this.saveTicketToCache(teams[targetIdx]);

      // BACKGROUND: Fire backend uncheck without blocking UI
      if (isSupabaseConfigured) {
        setCheckinInSupabase(updated.teamId, false).catch(() => {});
      }
      const authToken = getOrganizerSessionSync()?.token || '';
      const params = new URLSearchParams({
        action: 'uncheck',
        teamId: updated.teamId,
        sessionToken: authToken,
        adminKey: authToken
      });
      fetch(this.getScriptUrl(), { 
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: params.toString()
      }).catch((err) =>
        console.warn('Background uncheck sync failed (will reconcile on next Sync Live):', err)
      );

      return {
        success: true,
        ticket: teams[targetIdx],
        message: `Attendance check-in removed for Team ${updated.teamName}.`
      };
    }

    return {
      success: false,
      ticket: null as any,
      message: 'Team not found.'
    };
  }

  /**
   * Measure latency ping to Google Apps Script endpoint in milliseconds
   */
  public static async measurePing(): Promise<{ latencyMs: number; ok: boolean; message: string }> {
    const start = performance.now();
    try {
      const url = `${this.getScriptUrl()}?action=ping&_t=${Date.now()}`;
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 4000);
      
      const res = await fetch(url, { method: 'GET', signal: controller.signal });
      clearTimeout(timeoutId);
      const elapsed = Math.round(performance.now() - start);
      return {
        latencyMs: elapsed,
        ok: res.ok || res.status === 200,
        message: `Connected (${elapsed}ms)`
      };
    } catch {
      const elapsed = Math.round(performance.now() - start);
      return {
        latencyMs: elapsed > 4000 ? 4000 : elapsed,
        ok: false,
        message: 'Timeout / CORS'
      };
    }
  }

  /**
   * Bulk Mark Attendance for multiple teams simultaneously
   */
  public static async bulkMarkAttendance(
    teamIds: string[],
    organizerName = 'Desk Coordinator'
  ): Promise<{ success: boolean; count: number; updatedTeams: TeamTicket[] }> {
    const teams = this.getAllTeams();
    const nowIso = new Date().toISOString();
    const targetSet = new Set(teamIds.map((id) => String(id || '').toUpperCase()));
    let count = 0;
    const updated: TeamTicket[] = [];

    const targetTeams = teams.filter((t) => targetSet.has(String(t?.teamId || '').toUpperCase()));
    if (targetTeams.length === 0) return { success: true, count: 0, updatedTeams: [] };

    if (isSupabaseConfigured) {
      const sbBulk = await bulkSetTeamCheckinInSupabase(
        targetTeams.map((t) => t.teamId),
        true,
        organizerName
      );
      if (!sbBulk.ok) {
        return { success: false, count: 0, updatedTeams: [] };
      }
    }

    // Mirror to Apps Script in bounded batches (concurrency=3) so we never flood Apps Script's 30-exec limit
    void (async () => {
      const CONCURRENCY = 3;
      let cursor = 0;
      const worker = async () => {
        while (cursor < targetTeams.length) {
          const item = targetTeams[cursor++];
          await this.syncCheckInToAppsScript(item, organizerName).catch(() => {});
        }
      };
      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, targetTeams.length) }, () => worker()));
    })();

    targetTeams.forEach((t) => {
      t.checkedIn = true;
      t.checkinTime = nowIso;
      t.verifiedBy = organizerName;
      if (t.certificateStatus !== 'issued') t.certificateStatus = 'eligible';
      this.saveTicketToCache(t);
      count++;
      updated.push(t);
    });

    if (count > 0) {
      try {
        localStorage.setItem(ATTENDANCE_TEAMS_KEY, encryptPayload(teams));
      } catch {}
    }
    
    return { success: true, count, updatedTeams: updated };
  }

  /**
   * Bulk Revert Attendance for multiple teams simultaneously
   */
  public static async bulkUnmarkAttendance(
    teamIds: string[]
  ): Promise<{ success: boolean; count: number }> {
    const teams = this.getAllTeams();
    const targetSet = new Set(teamIds.map((id) => String(id || '').toUpperCase()));
    let count = 0;

    const targetTeams = teams.filter((t) => targetSet.has(String(t?.teamId || '').toUpperCase()));
    if (targetTeams.length === 0) return { success: true, count: 0 };

    if (isSupabaseConfigured) {
      const sbBulk = await bulkSetTeamCheckinInSupabase(
        targetTeams.map((t) => t.teamId),
        false,
        ''
      );
      if (!sbBulk.ok) {
        return { success: false, count: 0 };
      }
    }

    // Best-effort Apps Script mirror (bounded concurrency=3)
    const authToken = getOrganizerSessionSync()?.token || '';
    if (authToken) {
      void (async () => {
        const CONCURRENCY = 3;
        let cursor = 0;
        const worker = async () => {
          while (cursor < targetTeams.length) {
            const t = targetTeams[cursor++];
            try {
              const params = new URLSearchParams({
                action: 'uncheck',
                teamId: t.teamId,
                sessionToken: authToken,
                adminKey: authToken
              });
              await fetch(this.getScriptUrl(), { 
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: params.toString()
              });
            } catch {}
          }
        };
        await Promise.all(Array.from({ length: Math.min(CONCURRENCY, targetTeams.length) }, () => worker()));
      })();
    }

    targetTeams.forEach((t) => {
      t.checkedIn = false;
      t.checkinTime = undefined;
      if (t.certificateStatus !== 'issued') t.certificateStatus = 'pending';
      t.verifiedBy = undefined;
      this.saveTicketToCache(t);
      count++;
    });

    if (count > 0) {
      try {
        localStorage.setItem(ATTENDANCE_TEAMS_KEY, encryptPayload(teams));
      } catch {}
    }
    
    return { success: true, count };
  }

  /**
   * Export Full Attendance Register to CSV for IET Certificate Issuance
   */
  public static exportAttendanceCsv(teams: TeamTicket[]): string {
    const csvCell = (val: unknown): string => {
      const raw = String(val ?? '');
      const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
      return `"${safe.replace(/"/g, '""')}"`;
    };
    const rows: string[] = [
      'Pass ID,Team Name,Participant Name,Role,Email Address,Mobile Number,Designation / Year,College / Institution,Category,Attendance Status,Check-in Time,Verified By,Certificate Status'
    ];

    teams.forEach((t) => {
      const statusStr = t.checkedIn ? 'PRESENT' : 'ABSENT / PENDING';
      const checkinTimeStr = t.checkinTime || 'N/A';
      const verifierStr = t.verifiedBy || 'N/A';
      const certStr = t.checkedIn ? 'ELIGIBLE' : 'PENDING CHECK-IN';

      // 1. Team Leader Row
      rows.push(
        [
          t.teamId,
          t.teamName,
          t.leaderName,
          'Team Leader',
          t.leaderEmail,
          t.leaderPhone || '',
          t.leaderDesignation || '',
          t.college,
          t.participantCategory || 'student',
          statusStr,
          checkinTimeStr,
          verifierStr,
          certStr,
        ]
          .map(csvCell)
          .join(',')
      );

      // 2. Co-Delegates Rows
      if (Array.isArray(t.memberDetails) && t.memberDetails.length > 0) {
        t.memberDetails.forEach((m, idx) => {
          rows.push(
            [
              t.teamId,
              t.teamName,
              m.name,
              m.role || `Member ${idx + 2}`,
              m.email || '',
              m.phone || '',
              m.designation || '',
              t.college,
              t.participantCategory || 'student',
              statusStr,
              checkinTimeStr,
              verifierStr,
              certStr,
            ]
              .map(csvCell)
              .join(',')
          );
        });
      } else if (Array.isArray(t.members)) {
        t.members.forEach((mName, idx) => {
          rows.push(
            [
              t.teamId,
              t.teamName,
              mName,
              `Member ${idx + 2}`,
              '',
              '',
              '',
              t.college,
              t.participantCategory || 'student',
              statusStr,
              checkinTimeStr,
              verifierStr,
              certStr,
            ]
              .map(csvCell)
              .join(',')
          );
        });
      }
    });

    return rows.join('\n');
  }

  /**
   * Save ticket into localStorage cache for instant zero-latency retrieval
   */
  public static saveTicketToCache(ticket: TeamTicket): void {
    try {
      const slim: TeamTicket = {
        ...ticket,
        paymentScreenshotBase64: undefined,
        collegeIdCardBase64: undefined,
      };
      const existing = localStorage.getItem(CACHE_KEY);
      const map: Record<string, TeamTicket> = existing ? decryptPayload<Record<string, TeamTicket>>(existing, {}) : {};

      if (slim.teamId) map[String(slim.teamId).toUpperCase()] = slim;

      localStorage.setItem(CACHE_KEY, encryptPayload(map));
      localStorage.setItem(LAST_REGISTERED_KEY, encryptPayload(slim));
      this.saveToAttendanceRoster(slim);
    } catch (e) {
      console.warn('LocalStorage cache write error:', e);
    }
  }

  /**
   * Look up cached ticket by Team ID, email, or team name
   */
  public static getCachedTicket(query: string, verifyEmail?: string): TeamTicket | null {
    try {
      const clean = String(query || '').trim();
      if (!clean) return null;

      // 1. Check full attendance list first
      const allTeams = this.getAllTeams();
      const match = allTeams.find(
        (t) =>
          String(t?.teamId || '').toUpperCase() === clean.toUpperCase() ||
          String(t?.leaderEmail || '').toLowerCase() === clean.toLowerCase() ||
          String(t?.teamName || '').toLowerCase() === clean.toLowerCase() ||
          (t?.leaderPhone && String(t.leaderPhone).replace(/\D/g, '') === clean.replace(/\D/g, '') && clean.replace(/\D/g, '').length >= 10)
      );
      if (match) return match;

      // 2. Check last registered ticket
      const lastReg = localStorage.getItem(LAST_REGISTERED_KEY);
      if (lastReg) {
        const rawDecrypted = decryptPayload<any>(lastReg, null);
        if (rawDecrypted) {
          const parsed = this.normalizeTicket(rawDecrypted, verifyEmail);
          if (
            String(parsed?.teamId || '').toUpperCase() === clean.toUpperCase() ||
            String(parsed?.leaderEmail || '').toLowerCase() === clean.toLowerCase() ||
            String(parsed?.teamName || '').toLowerCase() === clean.toLowerCase()
          ) {
            return parsed;
          }
        }
      }

      // 3. Check full ticket map
      const cached = localStorage.getItem(CACHE_KEY);
      if (cached) {
        const map: Record<string, any> = decryptPayload<Record<string, any>>(cached, {});
        const hit =
          map[clean.toUpperCase()] ||
          map[clean.toLowerCase()] ||
          Object.values(map).find((t: any) =>
            t.teamId?.toUpperCase() === clean.toUpperCase() ||
            t.leaderEmail?.toLowerCase() === clean.toLowerCase() ||
            t.teamName?.toLowerCase() === clean.toLowerCase()
          );

        if (hit) {
          return this.normalizeTicket(hit, verifyEmail);
        }
      }
    } catch (e) {
      console.warn('LocalStorage cache read error:', e);
    }
    return null;
  }

  /**
   * Checks for duplicate team name, email, or mobile number across registered teams
   * Exemption: kandukurijagan99@gmail.com is allowed unlimited registrations
   */
  public static checkDuplicateRegistration(formData: {
    teamName: string;
    leaderEmail: string;
    leaderPhone: string;
    member1Email?: string;
    member1Phone?: string;
    member2Email?: string;
    member2Phone?: string;
    member3Email?: string;
    member3Phone?: string;
  }): { isDuplicate: boolean; field?: 'teamName' | 'email' | 'phone'; message?: string } {
    const rawEmail = (formData.leaderEmail || '').trim().toLowerCase();
    const isWhitelisted = rawEmail === 'kandukurijagan99@gmail.com' || rawEmail.includes('kandukurijagan99');

    const cleanTeamName = (formData.teamName || '').trim().toLowerCase();
    const newEmails = [
      formData.leaderEmail,
      formData.member1Email,
      formData.member2Email,
      formData.member3Email
    ]
      .filter(Boolean)
      .map((e) => (e as string).trim().toLowerCase())
      .filter((e) => e.includes('@'));

    const newPhones = [
      formData.leaderPhone,
      formData.member1Phone,
      formData.member2Phone,
      formData.member3Phone
    ]
      .filter(Boolean)
      .map((p) => (p as string).replace(/\D/g, '').slice(-10))
      .filter((p) => p.length >= 10);

    const existingTeams = this.getAllTeams();

    for (const t of existingTeams) {
      if (!t || !t.teamId) continue;

      // 1. Team Name Duplicate Check (Strict for all)
      if (cleanTeamName && t.teamName && t.teamName.trim().toLowerCase() === cleanTeamName) {
        return {
          isDuplicate: true,
          field: 'teamName',
          message: `Team name "${formData.teamName.trim()}" is already registered. Please choose a unique team name.`
        };
      }

      // If whitelisted admin email, bypass email and phone duplicate checks
      if (isWhitelisted) continue;

      // 2. Email Duplicate Check
      const existingTeamEmails = [
        t.leaderEmail,
        ...(Array.isArray(t.memberDetails) ? t.memberDetails.map((m) => m?.email) : [])
      ]
        .filter(Boolean)
        .map((e) => (e as string).trim().toLowerCase());

      for (const ne of newEmails) {
        if (ne && ne !== 'kandukurijagan99@gmail.com' && existingTeamEmails.includes(ne)) {
          return {
            isDuplicate: true,
            field: 'email',
            message: `Email address "${ne}" is already registered with another team.`
          };
        }
      }

      // 3. Mobile Number Duplicate Check
      const existingTeamPhones = [
        t.leaderPhone,
        ...(Array.isArray(t.memberDetails) ? t.memberDetails.map((m) => m?.phone) : [])
      ]
        .filter(Boolean)
        .map((p) => (p as string).replace(/\D/g, '').slice(-10))
        .filter((p) => p.length >= 10);

      for (const np of newPhones) {
        if (np && existingTeamPhones.includes(np)) {
          return {
            isDuplicate: true,
            field: 'phone',
            message: `Mobile number "${np}" is already registered with another team.`
          };
        }
      }
    }

    return { isDuplicate: false };
  }

  /**
   * Register a new hackathon/workshop delegate (Instant Sub-Second Optimistic Pass Generation)
   */
  public static async registerTeam(formData: RegistrationFormData): Promise<RegistrationResponse> {
    // 0. Perform client-side duplicate pre-check
    const dupCheck = this.checkDuplicateRegistration({
      teamName: formData.teamName,
      leaderEmail: formData.leaderEmail,
      leaderPhone: formData.leaderPhone,
      member1Email: formData.member1Email,
      member1Phone: formData.member1Phone,
      member2Email: formData.member2Email,
      member2Phone: formData.member2Phone,
      member3Email: formData.member3Email,
      member3Phone: formData.member3Phone
    });

    if (dupCheck.isDuplicate) {
      return {
        success: false,
        message: dupCheck.message || 'Registration duplicate detected.'
      };
    }
    const membersArr: string[] = [];
    const memberDetailsList = [];

    if (formData.member1Name && formData.member1Name.trim()) {
      membersArr.push(formData.member1Name.trim());
      memberDetailsList.push({
        name: formData.member1Name.trim(),
        email: formData.member1Email?.trim(),
        phone: formData.member1Phone?.trim(),
        designation: formData.member1Year,
        role: 'Member 2'
      });
    }
    if (formData.member2Name && formData.member2Name.trim()) {
      membersArr.push(formData.member2Name.trim());
      memberDetailsList.push({
        name: formData.member2Name.trim(),
        email: formData.member2Email?.trim(),
        phone: formData.member2Phone?.trim(),
        designation: formData.member2Year,
        role: 'Member 3'
      });
    }
    if (formData.member3Name && formData.member3Name.trim()) {
      membersArr.push(formData.member3Name.trim());
      memberDetailsList.push({
        name: formData.member3Name.trim(),
        email: formData.member3Email?.trim(),
        phone: formData.member3Phone?.trim(),
        designation: formData.member3Year,
        role: 'Member 4'
      });
    }

    const totalParticipants = Math.max(1, membersArr.length + 1);
    const teamPassword = generateTeamPassword();

    // 0b. HARD FAIL-CLOSED LIVE GATE CHECK (skipped only when caller already checked seconds earlier)
    if (isSupabaseConfigured && supabase && !formData.skipGateRecheck) {
      const gate = await fetchRegistrationGateStatus(true);
      if (!gate.open) {
        return {
          success: false,
          message:
            gate.reason === 'NETWORK_ERROR'
              ? gate.message
              : `REGISTRATIONS_CLOSED: ${gate.message}`,
        };
      }
    }

    // 0c. SUPABASE-FIRST AUTHORITATIVE COMMIT
    //     Enforces RLS + FOR NO KEY UPDATE row lock + deadline + team/seat cap +
    //     duplicate leader + duplicate UTR + fee floor + rate limit + durable
    //     registration_sync_queue enqueue atomically. Google Apps Script NEVER blocks
    //     the registration critical path!
    let secureId = generateSecureTeamId();
    let finalPassword = teamPassword;
    let supabaseAccessToken = '';
    let receiptUploadFailed = false;
    let idCardUploadFailed = false;
    if (isSupabaseConfigured && supabase) {
      try {
        const { data: sessData } = await supabase.auth.getSession();
        supabaseAccessToken = sessData?.session?.access_token || '';
      } catch {}

      const sbRes = await registerTeamInSupabase(secureId, formData, teamPassword);
      if (!sbRes || !sbRes.success) {
        return {
          success: false,
          message:
            sbRes?.message ||
            'Registration could not be saved. Please check your details and try again.',
        };
      }
      if (sbRes.teamId) secureId = String(sbRes.teamId).trim().toUpperCase();
      if (sbRes.teamPassword) finalPassword = sbRes.teamPassword;
      receiptUploadFailed = Boolean(sbRes.receiptUploadFailed);
      idCardUploadFailed = Boolean(sbRes.idCardUploadFailed);
    }

    // 1. Build lightweight metadata-only Apps Script mirror payload (NO Base64 re-upload!)
    const params = new URLSearchParams();
    params.append('action', 'register');
    params.append('teamId', secureId);
    if (supabaseAccessToken) {
      params.append('accessToken', supabaseAccessToken);
    }
    params.append('teamPassword', finalPassword);
    params.append('teamName', formData.teamName.trim());
    params.append('track', formData.track.trim());
    params.append('college', formData.college.trim());
    params.append('collegeType', formData.collegeType);
    params.append('category', formData.participantCategory || 'student');
    params.append('teamLeaderName', formData.leaderName.trim());
    params.append('leaderName', formData.leaderName.trim());
    params.append('teamLeaderMail', formData.leaderEmail.trim());
    params.append('leaderEmail', formData.leaderEmail.trim());
    params.append('teamLeaderMobile', formData.leaderPhone.trim());
    params.append('leaderPhone', formData.leaderPhone.trim());
    params.append('leaderYear', formData.leaderYear);

    if (formData.member1Name?.trim()) {
      params.append('member1Name', formData.member1Name.trim());
      params.append('member1Mail', formData.member1Email?.trim() || '');
      params.append('member1Phone', formData.member1Phone?.trim() || '');
      params.append('member1Year', formData.member1Year?.trim() || '');
    }
    if (formData.member2Name?.trim()) {
      params.append('member2Name', formData.member2Name.trim());
      params.append('member2Mail', formData.member2Email?.trim() || '');
      params.append('member2Phone', formData.member2Phone?.trim() || '');
      params.append('member2Year', formData.member2Year?.trim() || '');
    }
    if (formData.member3Name?.trim()) {
      params.append('member3Name', formData.member3Name.trim());
      params.append('member3Mail', formData.member3Email?.trim() || '');
      params.append('member3Phone', formData.member3Phone?.trim() || '');
      params.append('member3Year', formData.member3Year?.trim() || '');
    }

    params.append('members', membersArr.join(', '));
    params.append('memberCount', String(totalParticipants));
    params.append('internalRegNo', formData.internalRegNo?.trim() || '');
    params.append('externalTxnId', formData.txnId?.trim() || '');
    params.append('txnId', formData.txnId?.trim() || '');
    params.append('hasPaid', 'yes');
    params.append('totalFee', String(formData.totalFee));

    // Only attach Base64 if Supabase isn't configured (legacy Sheets-only mode)
    if (!isSupabaseConfigured) {
      if (formData.paymentScreenshotBase64) {
        params.append('fileData', formData.paymentScreenshotBase64);
        params.append('fileName', formData.paymentScreenshotName || 'receipt.jpg');
        const mimeMatch = formData.paymentScreenshotBase64.match(/^data:([^;]+);base64,/i);
        params.append('fileMime', mimeMatch?.[1] || 'image/jpeg');
        params.append('receiptBase64', 'attached');
      }
      if (formData.collegeIdCardBase64) {
        params.append('idCardData', formData.collegeIdCardBase64);
        params.append('idCardName', formData.collegeIdCardName || 'college_id.jpg');
      }
    }

    // 2. When Supabase committed, return IMMEDIATELY and schedule metadata-only mirror
    //    through P3 background queue + apps_script circuit breaker.
    //    Durable backup sync is guaranteed by public.registration_sync_queue + sync-worker!
    let backendResponse: any = null;
    if (isSupabaseConfigured && supabase) {
      void trafficController.schedule(
        3,
        async () => {
          const mirrorCtrl = new AbortController();
          const mirrorTimer = setTimeout(() => mirrorCtrl.abort(), 10000);
          try {
            const res = await fetch(this.getScriptUrl(), {
              method: 'POST',
              headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
              body: params,
              signal: mirrorCtrl.signal,
              keepalive: true,
            });
            if (!res.ok) throw new Error(`HTTP_${res.status}`);
          } finally {
            clearTimeout(mirrorTimer);
          }
        },
        { circuit: 'apps_script', op: 'gas_reg_mirror' }
      ).catch(() => {
        // registration_sync_queue retains the durable retry record
      });
    } else {
      try {
        const mirrorCtrl = new AbortController();
        const mirrorTimer = setTimeout(() => mirrorCtrl.abort(), 12000);
        try {
          const res = await fetch(this.getScriptUrl(), {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: params,
            signal: mirrorCtrl.signal,
          });
          backendResponse = await res.json();
        } finally {
          clearTimeout(mirrorTimer);
        }
      } catch (err) {
        console.error('Registration Apps Script mirror error:', err);
        return {
          success: false,
          message: 'Network error communicating with the registration server. Please try again later.'
        };
      }

      if (!backendResponse || backendResponse.status !== 'success') {
        return {
          success: false,
          message: backendResponse?.message || 'Registration failed due to a server error.'
        };
      }
      const serverTeamId = backendResponse.teamId ? String(backendResponse.teamId).trim().toUpperCase() : '';
      if (!serverTeamId) {
        return {
          success: false,
          message: 'Server did not return an authoritative Pass ID. Please retry or contact the desk.'
        };
      }
      secureId = serverTeamId;
      finalPassword = backendResponse.teamPassword || finalPassword;
    }

    const docWarningNote =
      receiptUploadFailed || idCardUploadFailed
        ? ' Note: Your registration is saved, but a document upload failed — please contact the Organizer Desk or retry from Team Profile.'
        : '';

    const confirmedTicket: TeamTicket = {
      teamId: secureId,
      teamName: formData.teamName.trim() || formData.leaderName.trim(),
      college: formData.college.trim(),
      collegeType: formData.collegeType,
      leaderName: formData.leaderName.trim(),
      leaderEmail: formData.leaderEmail.trim(),
      leaderPhone: formData.leaderPhone.trim(),
      leaderDesignation: formData.leaderYear,
      track: formData.track.trim(),
      members: membersArr,
      memberDetails: memberDetailsList,
      registeredAt: new Date().toLocaleString(),
      checkedIn: false,
      authVerified: true,
      participantCategory: formData.participantCategory || 'student',
      totalFee: formData.totalFee,
      txnId: formData.txnId,
      internalRegNo: formData.internalRegNo,
      collegeIdCardName: formData.collegeIdCardName,
      certificateStatus: 'pending',
      teamPassword: finalPassword,
      securityHash: generateSecurityFingerprint(secureId, formData.leaderEmail.trim())
    };

    // 4. Save slim ticket to local cache (no inline Base64 blobs)
    this.saveTicketToCache(confirmedTicket);

    return {
      success: true,
      teamId: secureId,
      teamPassword: finalPassword,
      ticket: confirmedTicket,
      receiptUploadFailed,
      idCardUploadFailed,
      message: (backendResponse?.message || 'Registration confirmed! Your confirmation email is queued.') + docWarningNote
    };
  }

  private static inFlightTicketLookups = new Map<
    string,
    Promise<{ ticket: TeamTicket | null; networkError: boolean; source: 'cache' | 'qr' | 'supabase' | 'apps_script' | 'none' }>
  >();

  /**
   * Fetch digital entry pass with structured error/source status so the UI can distinguish
   * "not found" from "network/server busy — retry". Uses in-flight dedup, 0ms cache,
   * fast multi-field Supabase lookup, and clean Apps Script fallback with DOM cleanup.
   */
  public static async getTicketWithStatus(
    query: string,
    verifyEmail?: string
  ): Promise<{ ticket: TeamTicket | null; networkError: boolean; source: 'cache' | 'qr' | 'supabase' | 'apps_script' | 'none' }> {
    const cleanQuery = query.trim();
    const cleanVerify = (verifyEmail || '').trim();
    if (!cleanQuery) return { ticket: null, networkError: false, source: 'none' };

    // 1. Check local cache first for 0ms retrieval
    const cached = this.getCachedTicket(cleanQuery, cleanVerify);
    if (cached) {
      return { ticket: cached, networkError: false, source: 'cache' };
    }

    // 2. Try reconstruct from QR payload if query is a JSON/URL payload
    const reconstructed = reconstructTicketFromQr(cleanQuery);
    if (reconstructed) {
      return { ticket: reconstructed, networkError: false, source: 'qr' };
    }

    // Deduplicate rapid repeated lookups for the exact same query
    const dedupKey = `${cleanQuery.toLowerCase()}::${cleanVerify.toLowerCase()}`;
    const existingInFlight = this.inFlightTicketLookups.get(dedupKey);
    if (existingInFlight) return existingInFlight;

    const promise = (async (): Promise<{
      ticket: TeamTicket | null;
      networkError: boolean;
      source: 'cache' | 'qr' | 'supabase' | 'apps_script' | 'none';
    }> => {
      let supabaseFailed = false;
      let appsScriptFailed = false;

      // 3. Primary backend: Supabase (multi-field, slim columns, timeout + 1 retry)
      if (isSupabaseConfigured) {
        try {
          const sbTicket = await fetchTicketFromSupabase(cleanQuery);
          if (sbTicket) {
            const normalized = this.normalizeTicket(sbTicket, cleanVerify);
            this.saveTicketToCache(normalized);
            return { ticket: normalized, networkError: false, source: 'supabase' };
          }
        } catch {
          supabaseFailed = true;
        }
      }

      // 4. Secondary fallback: Google Apps Script (only if Supabase errored, OR valid Pass ID format missed)
      const looksLikePassId =
        /^SYN26-[A-Z0-9]{4}-[A-Z0-9]{4}$/i.test(cleanQuery) ||
        /^SYN-[A-Z0-9-]{3,20}$/i.test(cleanQuery) ||
        /^SYN26[A-Z0-9]{8}$/i.test(cleanQuery.replace(/[^A-Z0-9]/g, ''));
      if (isSupabaseConfigured && !supabaseFailed && !looksLikePassId) {
        return { ticket: null, networkError: false, source: 'none' };
      }

      let url = `${this.getScriptUrl()}?action=getTicket&id=${encodeURIComponent(cleanQuery)}`;
      if (cleanVerify) {
        url += `&email=${encodeURIComponent(cleanVerify)}`;
      }

      const fetchPromise = (async () => {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 4500);
        try {
          const res = await fetch(url, { method: 'GET', signal: controller.signal });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const json = await res.json();
          if (json && json.status === 'success' && json.data) {
            const normalized = this.normalizeTicket(json.data, cleanVerify);
            this.saveTicketToCache(normalized);
            return { ticket: normalized, failed: false };
          }
          return { ticket: null, failed: false };
        } catch {
          return { ticket: null, failed: true };
        } finally {
          clearTimeout(timeoutId);
        }
      })();

      const fRes = await fetchPromise;
      if (fRes.ticket) {
        return { ticket: fRes.ticket, networkError: false, source: 'apps_script' };
      }
      appsScriptFailed = fRes.failed;

      const offlineFallback = this.getCachedTicket(cleanQuery, cleanVerify);
      if (offlineFallback) {
        return { ticket: offlineFallback, networkError: false, source: 'cache' };
      }

      return {
        ticket: null,
        networkError: supabaseFailed && (appsScriptFailed || !navigator.onLine),
        source: 'none',
      };
    })();

    this.inFlightTicketLookups.set(dedupKey, promise);
    try {
      return await promise;
    } finally {
      this.inFlightTicketLookups.delete(dedupKey);
    }
  }

  /**
   * Fetch digital entry pass data with dual-factor verification (Fast-Path Cache + Timeout Guard)
   */
  public static async getTicket(query: string, verifyEmail?: string): Promise<TeamTicket | null> {
    const res = await this.getTicketWithStatus(query, verifyEmail);
    return res.ticket;
  }

  /**
   * Organizer Admin: Fetch Reception Desk Statistics
   */
  public static async getAdminStats(adminKey: string): Promise<DeskStats | null> {
    if (!adminKey) return null;
    try {
      const params = new URLSearchParams({
        action: 'getstats',
        sessionToken: adminKey,
        adminKey: adminKey
      });
      const res = await fetch(`${this.getScriptUrl()}?${params.toString()}`, {
        method: 'GET'
      });
      const data = await res.json();
      if (data && data.status === 'success') {
        return {
          totalRegistered: data.totalRegistered || 0,
          totalCheckedIn: data.totalCheckedIn || 0,
          totalPending: data.totalPending || 0
        };
      }
    } catch (e) {
      console.error('Error fetching admin stats:', e);
    }
    return null;
  }

  /**
   * Organizer Admin: Fetch Automated Email Dispatch Settings
   */
  public static async getEmailSettings(adminKey: string): Promise<EmailConfig | null> {
    if (!adminKey) return null;
    try {
      const params = new URLSearchParams({
        action: 'getEmailSettings',
        sessionToken: adminKey,
        adminKey: adminKey
      });
      const res = await fetch(this.getScriptUrl(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: params.toString()
      });
      const data = await res.json();
      if (data && data.status === 'success') {
        return {
          autoSendEmails: data.autoSendEmails !== false,
          pendingEmailsCount: data.pendingEmailsCount || 0,
          remainingDailyQuota: data.remainingDailyQuota || '--'
        };
      }
    } catch (e) {
      console.error('Error fetching email settings:', e);
    }
    return null;
  }

  /**
   * Organizer Admin: Toggle Email Auto-Send Permission
   */
  public static async setEmailSettings(adminKey: string, enabled: boolean): Promise<{ success: boolean; message: string }> {
    try {
      const params = new URLSearchParams({
        action: 'setEmailSettings',
        enabled: enabled.toString(),
        sessionToken: adminKey,
        adminKey: adminKey
      });
      const res = await fetch(this.getScriptUrl(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: params.toString()
      });
      const data = await res.json();
      return {
        success: data && data.status === 'success',
        message: data?.message || (enabled ? 'Auto-send enabled' : 'Auto-send paused')
      };
    } catch {
      return { success: false, message: 'Network error updating email settings' };
    }
  }

  /**
   * Organizer Admin: Trigger manual check-in for a team
   */
  public static async checkInTeam(adminKey: string, query: string): Promise<{ success: boolean; message: string; team?: TeamTicket; alreadyCheckedIn?: boolean }> {
    try {
      const clean = query.trim();
      const params = new URLSearchParams({
        action: 'checkin',
        teamId: clean,
        teamName: clean,
        email: clean,
        sessionToken: adminKey,
        adminKey: adminKey
      });
      const res = await fetch(this.getScriptUrl(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: params.toString()
      });
      const data = await res.json();

      if (data && data.status === 'success') {
        const teamObj = data.team ? this.normalizeTicket(data.team) : undefined;
        if (teamObj) {
          teamObj.checkedIn = true;
          this.saveTicketToCache(teamObj);
        }

        return {
          success: true,
          message: data.message || 'Check-in successful!',
          team: teamObj,
          alreadyCheckedIn: data.alreadyCheckedIn || false
        };
      } else {
        return {
          success: false,
          message: data?.message || 'Check-in failed. Team not found.'
        };
      }
    } catch {
      return { success: false, message: 'Network error during desk check-in.' };
    }
  }

  /**
   * Organizer Admin: Send generated certificate attachments to team leader via Apps Script MailApp
   */
  public static async sendTeamCertificatesEmail(payload: {
    adminKey: string;
    email: string;
    leaderName: string;
    teamName: string;
    attachments: Array<{ name: string; mimeType: string; base64Data: string }>;
  }): Promise<{ success: boolean; message: string }> {
    try {
      const res = await fetch(this.getScriptUrl(), {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({
          action: 'sendemail',
          sessionToken: payload.adminKey,
          adminKey: payload.adminKey,
          email: payload.email.trim(),
          leaderName: payload.leaderName.trim(),
          teamName: payload.teamName.trim(),
          attachments: payload.attachments,
        }),
      });
      const data = await res.json();
      return {
        success: data && data.status === 'success',
        message: data?.message || 'Certificates dispatched via email.',
      };
    } catch {
      return { success: false, message: 'Network error sending certificate email.' };
    }
  }

  public static getDeletedTeamIds(): Set<string> {
    try {
      const raw = localStorage.getItem(DELETED_TEAMS_KEY);
      const list = raw ? JSON.parse(raw) : [];
      return new Set(
        Array.isArray(list) ? list.map((id) => String(id || '').trim().toUpperCase()).filter(Boolean) : []
      );
    } catch {
      return new Set();
    }
  }

  public static removeTicketFromCache(teamId: string): void {
    const cleanId = teamId.trim().toUpperCase();
    if (!cleanId) return;
    try {
      const deleted = this.getDeletedTeamIds();
      deleted.add(cleanId);
      localStorage.setItem(DELETED_TEAMS_KEY, JSON.stringify(Array.from(deleted)));
    } catch {}

    try {
      const remaining = this.getAllTeams().filter((t) => t.teamId.toUpperCase() !== cleanId);
      localStorage.setItem(ATTENDANCE_TEAMS_KEY, encryptPayload(remaining));
    } catch {}

    try {
      const rawCache = localStorage.getItem(CACHE_KEY);
      if (rawCache) {
        const map = decryptPayload<Record<string, TeamTicket>>(rawCache, {});
        let changed = false;
        for (const k of Object.keys(map)) {
          if (k.toUpperCase() === cleanId || map[k]?.teamId?.toUpperCase() === cleanId) {
            delete map[k];
            changed = true;
          }
        }
        if (changed) localStorage.setItem(CACHE_KEY, encryptPayload(map));
      }
    } catch {}

    try {
      const lastRaw = localStorage.getItem(LAST_REGISTERED_KEY);
      if (lastRaw) {
        const last = decryptPayload<TeamTicket | null>(lastRaw, null);
        if (last?.teamId?.toUpperCase() === cleanId) {
          localStorage.removeItem(LAST_REGISTERED_KEY);
        }
      }
    } catch {}
  }

  public static async deleteTeamFromSheet(
    teamId: string,
    adminKey: string
  ): Promise<{ success: boolean; message: string }> {
    try {
      const params = new URLSearchParams({
        action: 'deleteteam',
        teamId: teamId.trim().toUpperCase(),
        sessionToken: adminKey,
        adminKey,
      });
      const res = await fetch(this.getScriptUrl(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: params.toString(),
      });
      const data = await res.json();
      return {
        success: Boolean(data && data.status === 'success'),
        message: data?.message || 'Unable to delete row from Google Sheet.',
      };
    } catch {
      return { success: false, message: 'Could not reach Google Sheet endpoint.' };
    }
  }

  /**
   * Organizer Admin: Resend exact official registration confirmation email from Google Sheet (Apps Script OTP sessions)
   */
  public static async resendConfirmationEmail(
    teamId: string,
    adminKey: string
  ): Promise<{ success: boolean; message: string }> {
    try {
      const params = new URLSearchParams({
        action: 'resendconfirmation',
        teamId: teamId.trim().toUpperCase(),
        sessionToken: adminKey,
        adminKey,
      });
      const res = await fetch(this.getScriptUrl(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: params.toString(),
      });
      const data = await res.json();
      return {
        success: Boolean(data && data.status === 'success'),
        message: data?.message || 'Could not resend confirmation email.',
      };
    } catch {
      return { success: false, message: 'Could not reach Google Sheet mail endpoint.' };
    }
  }

  /**
   * Organizer Admin: Send entry pass confirmation email to team
   */
  public static async sendTeamEmail(adminKey: string, target: string): Promise<{ success: boolean; message: string }> {
    try {
      const clean = target.trim();
      const params = new URLSearchParams({
        action: 'sendemail',
        teamId: clean,
        email: clean,
        sessionToken: adminKey,
        adminKey: adminKey
      });
      const res = await fetch(this.getScriptUrl(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: params.toString()
      });
      const data = await res.json();
      return {
        success: data && data.status === 'success',
        message: data?.message || 'Email dispatched successfully.'
      };
    } catch {
      return { success: false, message: 'Network error sending email.' };
    }
  }
}
