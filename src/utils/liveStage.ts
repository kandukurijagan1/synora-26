import { ActiveUserSession, LiveStageMeta } from '../types';

export const LIVE_STAGE_EVENT = 'synora-live-stage-update';

export interface LiveStageUpdate {
  section?: string | null;
  meta?: LiveStageMeta | null;
}

export function detectDeviceType(): 'Mobile' | 'Desktop' {
  if (typeof window === 'undefined') return 'Desktop';
  return window.innerWidth < 768 ? 'Mobile' : 'Desktop';
}

export function emitLiveStage(section: string | null, meta?: LiveStageMeta | null): void {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(
      new CustomEvent<LiveStageUpdate>(LIVE_STAGE_EVENT, {
        detail: {
          section,
          meta: meta ? { ...meta, device: meta.device || detectDeviceType() } : { device: detectDeviceType() },
        },
      })
    );
  } catch {}
}

export function formatDwellTime(seconds?: number | null): string {
  const s = Math.max(0, Math.floor(Number(seconds || 0)));
  if (s < 10) return `${s}s`;
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  if (m < 60) return rem > 0 ? `${m}m ${rem}s` : `${m}m`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

export const STAGE_LABELS: Record<string, string> = {
  hero: 'Hero / Landing Top',
  stats: 'Event Highlights',
  about: 'About Workshop',
  timeline: 'Schedule & Timeline',
  prizes: 'Prizes & Fees',
  faq: 'FAQ Section',
  coordinators: 'Faculty Coordinators',
  contact: 'Contact Section',
  'register-auth': 'Google Sign-In Gate',
  'register-teammate': 'Blocked (Teammate Account)',
  'register-locked': 'Viewing Locked Team Details',
  'register-closed': 'Registration Closed Screen',
  'register-success': 'Registration Completed!',
  'reg-step-1': 'Step 1 · Team & College',
  'reg-step-2': 'Step 2 · Team Leader Info',
  'reg-step-3': 'Step 3 · Co-Delegates',
  'reg-step-4-internal': 'Step 4 · SIMATS ID Card Upload',
  'reg-step-4-external': 'Step 4 · UPI Payment QR & UTR',
  'reg-step-5': 'Step 5 · Final Review & Submit',
  'pass-search': 'Digital Pass Lookup',
  'pass-view': 'Viewing Digital Pass',
  'pass-back': 'Viewing Venue & Wi-Fi Info',
  'pass-hold': 'Pass On Hold (Payment Rejected)',
  'team-login': 'Team Portal Login',
  'team-ps': 'Choosing Problem Statement',
  'team-submit': 'Project Submission Form',
  'team-cert': 'Viewing Team Certificate',
  'stage-leaderboard': 'Stage Leaderboard Projector',
};

export function formatStageLabel(s: ActiveUserSession): string {
  const sec = (s.activeSection || '').trim().toLowerCase();
  if (sec && STAGE_LABELS[sec]) return STAGE_LABELS[sec];
  if (s.currentView === 'register' && s.registrationStep) {
    if (s.registrationStep === 4) {
      return s.stageMeta?.collegeType === 'internal'
        ? STAGE_LABELS['reg-step-4-internal']
        : STAGE_LABELS['reg-step-4-external'];
    }
    return STAGE_LABELS[`reg-step-${s.registrationStep}`] || `Registration Step ${s.registrationStep}`;
  }
  if (s.currentView === 'organizer') return 'Organizer Desk';
  if (s.currentView === 'pass') return 'Digital Pass';
  if (s.currentView === 'team') return 'Team Portal';
  if (s.currentView === 'stage') return 'Stage Leaderboard';
  return 'Home Page';
}

export function getContextualGuidance(s: ActiveUserSession): {
  title: string;
  tip: string;
  suggestedMessage: string;
  urgency: 'info' | 'warning' | 'urgent';
} {
  const sec = (s.activeSection || '').toLowerCase();
  const m = s.stageMeta || {};
  const dwell = Number(s.stageSeconds || 0);

  if (m.utrDuplicate || m.lastError === 'DUPLICATE_UTR') {
    return {
      title: 'Blocked by Duplicate UTR',
      tip: 'This user entered a UTR/Transaction ID that is already registered by another team.',
      suggestedMessage:
        'Hi! The UPI Transaction / UTR ID you entered appears to be already used. Please double-check the 12-digit UTR number from your payment receipt and try again.',
      urgency: 'urgent',
    };
  }

  if (sec === 'reg-step-4-external' || (s.currentView === 'register' && s.registrationStep === 4 && m.collegeType !== 'internal')) {
    if (m.hasTxnId && !m.hasScreenshot) {
      return {
        title: 'Missing Payment Screenshot',
        tip: 'They already typed their UTR but have not uploaded the payment receipt screenshot yet.',
        suggestedMessage:
          'Hi! We see you entered your UTR — please remember to upload your UPI payment screenshot right below it so you can proceed to Step 5 and finish registering.',
        urgency: 'warning',
      };
    }
    if (!m.hasTxnId && m.hasScreenshot) {
      return {
        title: 'Missing UTR Number',
        tip: 'They uploaded a screenshot but left the UTR / Transaction ID field empty.',
        suggestedMessage:
          'Hi! Please enter your 12-digit UPI Transaction / UTR number in the box above your screenshot to continue.',
        urgency: 'warning',
      };
    }
    return {
      title: dwell >= 120 ? `On Payment Screen for ${formatDwellTime(dwell)}` : 'Viewing UPI Payment QR',
      tip: 'User is currently on the Payment QR step. Avoid closing registration while they may be completing the transfer.',
      suggestedMessage:
        'Hi! We see you are on the Payment step — take a couple of minutes to finish your UPI transfer and upload your UTR & screenshot. Contact us if you face any issue!',
      urgency: dwell >= 120 ? 'urgent' : 'warning',
    };
  }

  if (sec === 'reg-step-4-internal') {
    if (m.hasIdCard) {
      return {
        title: 'SIMATS ID Uploaded',
        tip: 'Internal student already attached their College ID card — ready to proceed.',
        suggestedMessage:
          'Hi! Your SIMATS ID card is uploaded — click Next to review and submit your registration pass.',
        urgency: 'info',
      };
    }
    return {
      title: 'Waiting for SIMATS ID Card Upload',
      tip: 'Internal SIMATS students must attach a clear photo of their college ID card on Step 4.',
      suggestedMessage:
        'Hi! To complete your free SIMATS registration, enter your Registration Number and attach a clear photo of your SIMATS College ID card.',
      urgency: 'warning',
    };
  }

  if (sec === 'reg-step-5' || (s.currentView === 'register' && s.registrationStep === 5)) {
    return {
      title: m.termsAccepted ? 'Ready to Click Submit' : 'Reviewing Final Step',
      tip: m.termsAccepted
        ? 'All fields & terms are ready — they are about to complete registration.'
        : 'They need to check the Terms & Conditions box before clicking Submit.',
      suggestedMessage:
        'Hi! You are on the final Review step — tick the Terms & Conditions box and click Submit to generate your Digital Pass immediately.',
      urgency: 'warning',
    };
  }

  if (sec === 'register-auth') {
    return {
      title: 'At Google Sign-In Gate',
      tip: 'They are viewing the registration sign-in card and haven’t signed in yet.',
      suggestedMessage:
        'Hi! Click "Continue with Google to Register" using your Team Leader email to unlock the form.',
      urgency: 'info',
    };
  }

  if (sec === 'register-teammate') {
    return {
      title: 'Signed In as Teammate (Blocked)',
      tip: 'They are logged into a co-delegate email instead of the Team Leader Google account.',
      suggestedMessage:
        'Hi! Only your Team Leader’s Google account can open Team details or submit edits. Please ask your Team Leader to sign in.',
      urgency: 'info',
    };
  }

  if (sec === 'pass-hold') {
    return {
      title: 'Viewing Rejected Pass (On Hold)',
      tip: 'This user sees the Payment Rejected notice and may need help verifying their receipt.',
      suggestedMessage:
        'Hi! Please share your payment screenshot and 12-digit UTR with our organizer desk so we can re-verify and release your pass.',
      urgency: 'urgent',
    };
  }

  if (s.currentView === 'register' && (s.registrationStep || 0) >= 1 && (s.registrationStep || 0) <= 3) {
    return {
      title: `Filling ${STAGE_LABELS[`reg-step-${s.registrationStep}`] || 'Registration'}`,
      tip: 'User is progressing through form details before reaching payment.',
      suggestedMessage:
        'Hi! Let us know in our WhatsApp group if you need any help filling out your team details before registrations close.',
      urgency: 'info',
    };
  }

  return {
    title: formatStageLabel(s),
    tip: 'User is currently browsing this section of the site.',
    suggestedMessage:
      'Hi! Let us know if you need any help with CRISPR ’26 registration or your Digital Pass.',
    urgency: 'info',
  };
}
