export interface Track {
  id: string;
  category: 'all' | 'ai' | 'biotech' | 'web' | 'iot' | 'cyber';
  emoji: string;
  title: string;
  description: string;
  badges: string[];
}

export interface TimelineEvent {
  id: string;
  time: string;
  title: string;
  description: string;
  icon?: string;
  phase?: string;
}

export interface FaqItem {
  id: string;
  question: string;
  answer: string;
  hasWhatsApp?: boolean;
}

export interface Coordinator {
  name: string;
  role: string;
  department: string;
  phone?: string;
  avatarEmoji: string;
  highlight?: boolean;
}

export interface FacultyLeader {
  name: string;
  role: string;
  avatarEmoji: string;
}

export interface TeamTicketMember {
  name: string;
  email?: string;
  phone?: string;
  designation?: string;
  role?: string;
}

export interface TeamTicket {
  teamId: string;
  teamName: string;
  college: string;
  collegeType?: 'internal' | 'external';
  leaderName: string;
  leaderEmail: string;
  leaderPhone?: string;
  leaderDesignation?: string;
  track?: string;
  members: string[] | string;
  memberDetails?: TeamTicketMember[];
  checkedIn?: boolean;
  checkinTime?: string;
  registeredAt?: string;
  authVerified?: boolean;
  isMasked?: boolean;
  securityHash?: string;
  participantCategory?: 'student' | 'faculty';
  totalFee?: number;
  txnId?: string;
  internalRegNo?: string;
  paymentScreenshotBase64?: string;
  paymentScreenshotUrl?: string;
  collegeIdCardBase64?: string;
  collegeIdCardUrl?: string;
  collegeIdCardName?: string;
  verifiedBy?: string;
  certificateStatus?: 'pending' | 'eligible' | 'issued';
  certificateEmailedAt?: string;
  problemStatement?: string;
  problemStatementCode?: string;
  problemStatementLocked?: boolean;
  teamPassword?: string;
  submissionRepoUrl?: string;
  submissionDemoUrl?: string;
  submissionDeckUrl?: string;
  submissionSummary?: string;
  submissionTechStack?: string;
  submittedAt?: string;
  submissionEditUnlocked?: boolean;
  registrationEditUnlocked?: boolean;
  paymentStatus?: 'pending' | 'verified' | 'rejected';
  paymentNote?: string;
  paymentVerifiedBy?: string;
  paymentVerifiedAt?: string;
  addonFeeAmount?: number;
  addonTxnId?: string;
  addonPaymentScreenshotUrl?: string;
  paymentHistory?: Array<{
    recordedAt: string;
    kind: string;
    prevMembers?: number;
    newMembers?: number;
    prevFee?: number;
    newFee?: number;
    extraFee: number;
    txnId?: string;
    receiptUrl?: string;
  }>;
}

export type RegistrationLockMode = 'normal' | 'grace' | 'emergency_lock';

export type RegistrationGateReason =
  | 'OPEN'
  | 'MANUALLY_CLOSED'
  | 'EMERGENCY_LOCK'
  | 'NOT_YET_OPEN'
  | 'DEADLINE_PASSED'
  | 'TEAM_CAP_REACHED'
  | 'SEAT_CAP_REACHED'
  | 'CONFIG_MISSING'
  | 'NETWORK_ERROR';

export interface RegistrationGateStatus {
  open: boolean;
  reason: RegistrationGateReason;
  lockMode: RegistrationLockMode;
  opensAt?: string | null;
  closesAt?: string | null;
  maxTeams?: number | null;
  currentTeams: number;
  teamsRemaining?: number | null;
  maxDelegates?: number | null;
  currentDelegates: number;
  seatsRemaining?: number | null;
  message: string;
  serverTime?: string;
}

export type EvaluationRoundId = `round${number}`;

export interface EvaluationRoundConfig {
  id: EvaluationRoundId;
  label: string;
  subtitle: string;
  weight: number;
  active: boolean;
  shortlistedTeamIds: string[];
}

export interface EventConfig {
  id: string;
  eventName: string;
  eventTitle: string;
  eventSubtitle: string;
  institution: string;
  department: string;
  sponsorFull: string;
  venue: string;
  eventDate: string;
  dateFormatted: string;
  studentFee: number;
  facultyFee: number;
  registrationOpen: boolean;
  registrationOpensAt?: string | null;
  registrationClosesAt?: string | null;
  maxTeams?: number | null;
  maxDelegates?: number | null;
  registrationLockMode?: RegistrationLockMode;
  registrationClosedMessage?: string | null;
  leaderboardFrozen: boolean;
  certificateTemplateUrl: string;
  whatsappGroupUrl: string;
  activeRound: string;
  evaluationRounds?: EvaluationRoundConfig[];
  submissionDeadline?: string;
  projectSubmissionEnabled?: boolean;
  teamPortalEnabled?: boolean;
  feedbackRequiredForCertificates?: boolean;
  updatedAt?: string;
}

export interface TeamFeedbackPayload {
  eventOverallRating: number;
  contentQualityRating: number;
  handsOnRating: number;
  mentorshipRating: number;
  organizationRating: number;
  websiteOverallRating: number;
  registrationEaseRating: number;
  digitalPassRating: number;
  portalSpeedRating: number;
  npsScore: number;
  wouldRecommend: boolean;
  favoritePart: string;
  websiteIssues?: string;
  eventSuggestions?: string;
  futureTopics: string[];
  testimonialConsent: boolean;
}

export interface TeamFeedbackRecord extends TeamFeedbackPayload {
  teamId: string;
  teamName?: string;
  college?: string;
  leaderName?: string;
  submittedByEmail?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface FeedbackAnalyticsSummary {
  totalResponses: number;
  checkedInTeams: number;
  responseRatePct: number;
  npsScore: number;
  promoters: number;
  detractors: number;
  recommendPct: number;
  avgEventOverall: number;
  avgContentQuality: number;
  avgHandsOn: number;
  avgMentorship: number;
  avgOrganization: number;
  avgWebsiteOverall: number;
  avgRegistrationEase: number;
  avgDigitalPass: number;
  avgPortalSpeed: number;
}

export interface FeedbackAnalyticsSnapshot {
  ok: boolean;
  summary: FeedbackAnalyticsSummary;
  topTopics: Array<{ topic: string; count: number }>;
  items: TeamFeedbackRecord[];
  message?: string;
}

export interface ProblemStatementItem {
  code: string;
  title: string;
  description: string;
  track: string;
  maxTeams: number;
  active: boolean;
  sortOrder: number;
}

export interface JudgingRubricItem {
  id: string;
  key: string;
  label: string;
  description: string;
  maxScore: number;
  weight: number;
  sortOrder: number;
  active: boolean;
}

export interface MentorRequestItem {
  id: string;
  teamId: string;
  teamName: string;
  tableOrLocation: string;
  category: 'technical' | 'pitch' | 'hardware' | 'general';
  note: string;
  status: 'open' | 'claimed' | 'resolved';
  claimedBy?: string;
  createdAt: string;
}

export interface RegistrationFormData {
  teamName: string;
  track: string;
  college: string;
  collegeType: 'internal' | 'external';
  participantCategory?: 'student' | 'faculty';
  leaderName: string;
  leaderEmail: string;
  leaderPhone: string;
  leaderYear: string;
  member1Name: string;
  member1Email?: string;
  member1Phone?: string;
  member1Year?: string;
  member2Name?: string;
  member2Email?: string;
  member2Phone?: string;
  member2Year?: string;
  member3Name?: string;
  member3Email?: string;
  member3Phone?: string;
  member3Year?: string;
  internalRegNo?: string;
  txnId?: string;
  totalFee: number;
  paymentScreenshotBase64?: string;
  paymentScreenshotName?: string;
  collegeIdCardBase64?: string;
  collegeIdCardName?: string;
  idempotencyKey?: string;
  skipGateRecheck?: boolean;
}

export interface RegistrationResponse {
  success: boolean;
  teamId?: string;
  teamPassword?: string;
  message?: string;
  ticket?: TeamTicket;
  receiptUploadFailed?: boolean;
  idCardUploadFailed?: boolean;
  recoveredExisting?: boolean;
}

export interface DeskStats {
  totalRegistered: number;
  totalCheckedIn: number;
  totalPending: number;
}

export interface EmailConfig {
  autoSendEmails: boolean;
  pendingEmailsCount: number;
  remainingDailyQuota: number | string;
}

export interface LiveStageMeta {
  collegeType?: 'internal' | 'external';
  category?: 'student' | 'faculty';
  memberCount?: number;
  hasTeamName?: boolean;
  hasCollege?: boolean;
  hasLeaderPhone?: boolean;
  hasMember1?: boolean;
  hasIdCard?: boolean;
  hasTxnId?: boolean;
  hasScreenshot?: boolean;
  utrDuplicate?: boolean;
  termsAccepted?: boolean;
  lastError?: string;
  device?: 'Mobile' | 'Desktop';
}

export interface ActiveUserSession {
  userId: string;
  email: string;
  fullName?: string;
  currentView: 'home' | 'register' | 'team' | 'pass' | 'organizer' | 'stage' | string;
  registrationStep?: number | null;
  activeSection?: string | null;
  stageMeta?: LiveStageMeta | null;
  stageEnteredAt?: string | null;
  stageSeconds?: number | null;
  lastSeenAt: string;
  secondsAgo: number;
  isRegistered: boolean;
  teamId?: string | null;
  teamName?: string | null;
  totalFee?: number | null;
  txnId?: string | null;
  collegeType?: 'internal' | 'external' | string | null;
}

export interface ActiveSessionsSnapshot {
  ok: boolean;
  missingMigration?: boolean;
  message?: string;
  windowSeconds: number;
  checkedAt?: string;
  summary: {
    totalActive: number;
    inRegistration: number;
    onPaymentStep: number;
    unregisteredActive: number;
    alreadyRegistered: number;
  };
  sessions: ActiveUserSession[];
}

export interface UserPing {
  id: string;
  targetEmail?: string | null;
  targetAudience?: 'all' | 'unregistered' | 'payment_step' | 'email';
  title: string;
  message: string;
  level: 'info' | 'warning' | 'urgent';
  expiresAt: string;
  createdAt: string;
}

export type SupportTicketCategory =
  | 'registration'
  | 'payment'
  | 'pass'
  | 'technical'
  | 'change_request'
  | 'other';

export type SupportTicketUrgency = 'low' | 'normal' | 'high' | 'urgent';

export type SupportTicketStatus =
  | 'open'
  | 'in_progress'
  | 'answered'
  | 'resolved'
  | 'closed';

export interface SupportTicket {
  id: string;
  ticketCode: string;
  reporterEmail: string;
  reporterName: string;
  teamId?: string | null;
  category: SupportTicketCategory;
  urgency: SupportTicketUrgency;
  subject: string;
  message: string;
  pageContext: string;
  status: SupportTicketStatus;
  adminReply?: string | null;
  repliedBy?: string | null;
  repliedAt?: string | null;
  adminEmailSent?: boolean;
  adminEmailError?: string | null;
  createdAt: string;
  updatedAt: string;
}

export type AuthOnboardingStatus = 'pending' | 'completed' | 'failed';

export interface AuthOnboardingSummary {
  totalTeams: number;
  completedCount: number;
  pendingCount: number;
  failedCount: number;
  firebaseCompletedCount: number;
  checkedInCount: number;
  completionRatePct: number;
}

export interface AuthOnboardingTeamRow {
  teamId: string;
  teamName: string;
  leaderName: string;
  leaderEmail: string;
  checkedIn: boolean;
  status: AuthOnboardingStatus;
  provider?: string | null;
  attemptCount: number;
  lastError?: string | null;
  lastAttemptAt?: string | null;
  onboardedAt?: string | null;
}

export interface AuthOnboardingReadinessSnapshot {
  ok: boolean;
  code?: string;
  message?: string;
  checkedAt?: string;
  missingMigration?: boolean;
  summary: AuthOnboardingSummary;
  problemStatements: {
    activeCount: number;
    activeSlots: number;
  };
  totalFiltered: number;
  teams: AuthOnboardingTeamRow[];
}


