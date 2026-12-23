import React from 'react';
import { Lock, Calendar, MapPin, IdCard, MessageCircle, Ticket, Mail, RefreshCw, Clock, Users } from 'lucide-react';
import { EVENT_DETAILS } from '../../data/hackathonData';
import { RegistrationGateStatus } from '../../types';
import { openContactAdminModal } from '../common/ContactAdminModal';

interface RegistrationClosedProps {
  onOpenPass: () => void;
  hasPendingPayment?: boolean;
  pendingTxnId?: string;
  gateStatus?: RegistrationGateStatus | null;
  onRetryGate?: () => void;
}

export const RegistrationClosed: React.FC<RegistrationClosedProps> = ({
  onOpenPass,
  hasPendingPayment = false,
  pendingTxnId,
  gateStatus,
  onRetryGate,
}) => {
  const reason = gateStatus?.reason || 'MANUALLY_CLOSED';
  const isNetworkError = reason === 'NETWORK_ERROR' || reason === 'CONFIG_MISSING';
  const isNotYetOpen = reason === 'NOT_YET_OPEN';
  const isDeadlinePassed = reason === 'DEADLINE_PASSED';
  const isCapReached = reason === 'TEAM_CAP_REACHED' || reason === 'SEAT_CAP_REACHED';
  const isEmergencyLock = reason === 'EMERGENCY_LOCK';

  const badgeLabel = isNetworkError
    ? 'Live Verification Paused'
    : isNotYetOpen
      ? 'Opening Soon'
      : isDeadlinePassed
        ? 'Deadline Passed'
        : isCapReached
          ? 'Capacity Reached'
          : isEmergencyLock
            ? 'Emergency Hard-Lock'
            : 'Closed by Organizer';

  const headlineAccent = isNetworkError
    ? 'Temporarily Unavailable'
    : isNotYetOpen
      ? 'Not Yet Open'
      : isCapReached
        ? 'Full'
        : 'Closed';

  const formattedOpensAt = gateStatus?.opensAt
    ? new Date(gateStatus.opensAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })
    : null;
  const formattedClosesAt = gateStatus?.closesAt
    ? new Date(gateStatus.closesAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })
    : null;

  return (
    <section id="register" className="py-24 bg-gradient-to-b from-[#03000a] to-[#090514] relative z-10">
      <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="text-center max-w-2xl mx-auto mb-10">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-red-500/10 border border-red-500/30 text-red-300 text-xs font-semibold mb-3">
            {isNotYetOpen ? <Clock className="w-3.5 h-3.5" /> : <Lock className="w-3.5 h-3.5" />}
            <span>Portal Status</span>
          </div>
          <h2 className="font-display font-extrabold text-3xl sm:text-4xl text-white mb-2">
            Registrations <span className={isNotYetOpen ? 'text-amber-400' : 'text-red-400'}>{headlineAccent}</span>
          </h2>
          <p className="text-sm text-gray-400 mb-3">
            {gateStatus?.message ||
              "Online delegate registrations for CRISPR '26 Workshop are officially closed."}
          </p>
          <div className="inline-flex items-center gap-2 px-4 py-1.5 rounded-full bg-red-500/10 border border-red-500/30 text-xs font-semibold text-red-300">
            <span className={`w-2 h-2 rounded-full ${isNotYetOpen ? 'bg-amber-400' : 'bg-red-500'} animate-ping`} />
            <span>{badgeLabel}</span>
          </div>
        </div>

        {(isNetworkError && onRetryGate) && (
          <div className="mb-6 flex justify-center">
            <button
              type="button"
              onClick={onRetryGate}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-full bg-orange-500 hover:bg-orange-400 text-black font-bold text-xs cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Retry Live Status Check
            </button>
          </div>
        )}

        {(isNotYetOpen && formattedOpensAt) && (
          <div className="mb-6 p-4 rounded-2xl bg-amber-950/40 border border-amber-500/35 text-amber-100 text-xs sm:text-sm text-center">
            <Clock className="w-4 h-4 text-amber-300 inline-block mr-1.5 -mt-0.5" />
            Scheduled opening: <strong className="text-white">{formattedOpensAt}</strong>
          </div>
        )}

        {(isDeadlinePassed && formattedClosesAt) && (
          <div className="mb-6 p-4 rounded-2xl bg-red-950/30 border border-red-500/30 text-red-100 text-xs sm:text-sm text-center">
            Registration deadline closed at <strong className="text-white">{formattedClosesAt}</strong>.
          </div>
        )}

        {isCapReached && (gateStatus?.maxTeams || gateStatus?.maxDelegates) && (
          <div className="mb-6 p-4 rounded-2xl bg-red-950/30 border border-red-500/30 text-red-100 text-xs sm:text-sm text-center flex flex-wrap items-center justify-center gap-4">
            <Users className="w-4 h-4 text-red-300" />
            {gateStatus.maxTeams ? (
              <span>Teams: <strong className="text-white">{gateStatus.currentTeams} / {gateStatus.maxTeams}</strong></span>
            ) : null}
            {gateStatus.maxDelegates ? (
              <span>Delegates: <strong className="text-white">{gateStatus.currentDelegates} / {gateStatus.maxDelegates}</strong></span>
            ) : null}
          </div>
        )}

        {hasPendingPayment && (
          <div className="mb-6 p-4 rounded-2xl bg-amber-950/50 border border-amber-500/40 text-amber-100 text-xs sm:text-sm leading-relaxed text-left">
            <strong className="text-amber-300 block mb-1">
              Already paid just before registrations closed?
            </strong>
            Keep your payment screenshot and transaction ID
            {pendingTxnId ? (
              <>
                {' '}
                (<code className="text-white font-mono bg-black/40 px-1.5 py-0.5 rounded">{pendingTxnId}</code>)
              </>
            ) : null}{' '}
            safe, and message the Admin immediately using the button below (or the WhatsApp group) for manual verification.
            <div className="mt-3">
              <button
                type="button"
                onClick={() =>
                  openContactAdminModal({
                    category: 'payment',
                    urgency: 'urgent',
                    subject: 'Completed payment just before registration closed',
                    message: pendingTxnId
                      ? `I completed payment with UTR/Transaction ID ${pendingTxnId} right as registrations closed. Please verify and help complete my registration.`
                      : 'I completed payment right as registrations closed. Please verify and help complete my registration.',
                    pageContext: 'register-closed',
                  })
                }
                className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs cursor-pointer"
              >
                <Mail className="w-3.5 h-3.5" />
                Message Admin With Payment Details
              </button>
            </div>
          </div>
        )}

        {/* Central Closed Card */}
        <div className="p-5 sm:p-10 rounded-3xl glass-card border border-red-500/30 shadow-[0_15px_50px_rgba(239,68,68,0.15)] text-center relative overflow-hidden">
          <div className="w-16 h-16 rounded-full bg-red-500/10 border border-red-500/40 flex items-center justify-center text-3xl mx-auto mb-5 shadow-[0_0_25px_rgba(239,68,68,0.25)]">
            🔒
          </div>

          <h3 className="font-display font-extrabold text-xl sm:text-2xl text-white mb-4">
            Registrations for CRISPR '26 Workshop Are Officially Closed
          </h3>

          <div className="max-w-2xl mx-auto p-4 rounded-xl bg-red-950/20 border border-red-500/20 mb-6 text-xs sm:text-sm text-red-200 leading-relaxed">
            ⚠️ Due to an overwhelming response and a high volume of participant registrations, we have reached maximum venue capacity and registrations have been closed. No new submissions can be accepted.
          </div>

          <p className="text-xs sm:text-sm text-gray-300 max-w-xl mx-auto mb-8 leading-relaxed">
            We sincerely thank all delegates, faculty, and institutions across the country for the tremendous enthusiasm in CRISPR '26 National Level Workshop!
          </p>

          {/* Quick Logistics Bar */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-8">
            <div className="p-4 rounded-xl bg-white/[0.02] border border-white/5 text-center">
              <Calendar className="w-5 h-5 text-orange-400 mx-auto mb-1" />
              <div className="text-[10px] text-gray-400 uppercase font-semibold">Event Date</div>
              <div className="text-xs font-bold text-white mt-0.5">{EVENT_DETAILS.dateFormatted}</div>
            </div>

            <div className="p-4 rounded-xl bg-white/[0.02] border border-white/5 text-center">
              <MapPin className="w-5 h-5 text-red-400 mx-auto mb-1" />
              <div className="text-[10px] text-gray-400 uppercase font-semibold">Venue</div>
              <div className="text-xs font-bold text-white mt-0.5">{EVENT_DETAILS.venue}</div>
            </div>

            <div className="p-4 rounded-xl bg-white/[0.02] border border-white/5 text-center">
              <IdCard className="w-5 h-5 text-amber-400 mx-auto mb-1" />
              <div className="text-[10px] text-gray-400 uppercase font-semibold">Mandatory Entry</div>
              <div className="text-xs font-bold text-amber-300 mt-0.5">Physical College ID Card</div>
            </div>
          </div>

          {/* Already Registered? Digital Pass CTA */}
          <div className="p-5 rounded-2xl bg-orange-950/30 border border-orange-500/30 mb-8 flex flex-col sm:flex-row items-center justify-between gap-4 text-left">
            <div>
              <div className="text-xs font-bold text-orange-300 flex items-center gap-1.5 mb-1">
                <Ticket className="w-4 h-4 text-orange-400" />
                <span>Already Registered Your Team?</span>
              </div>
              <p className="text-xs text-gray-300">
                Look up your official digital pass, dynamic team roster, and download your entry ticket PDF.
              </p>
            </div>
            <button
              type="button"
              onClick={onOpenPass}
              className="w-full sm:w-auto px-5 py-2.5 min-h-[44px] rounded-full text-xs font-bold bg-orange-500 hover:bg-orange-400 text-black shadow-[0_0_15px_rgba(249,115,22,0.4)] transition cursor-pointer shrink-0"
            >
              🪪 Access Digital Pass
            </button>
          </div>

          {/* Official WhatsApp Group Box */}
          <div className="p-6 rounded-2xl bg-amber-950/20 border border-amber-500/30">
            <div className="flex items-center justify-center gap-2 text-amber-400 font-bold text-xs uppercase tracking-wider mb-2">
              <MessageCircle className="w-4 h-4" />
              <span>Official Participant WhatsApp Group</span>
            </div>
            <p className="text-xs text-gray-400 max-w-lg mx-auto mb-4">
              All registered team leaders and members should join the official broadcast group for real-time announcements, track schedules, desk allocations, and mentorship updates.
            </p>

            <div className="flex flex-col sm:flex-row items-center justify-center gap-4">
              <div className="p-1.5 bg-white rounded-xl shadow-md">
                <img
                  src="./whatsapp_qr.png"
                  alt="Synora WhatsApp QR"
                  className="w-24 h-24 rounded-lg object-contain"
                  onError={(e) => {
                    // Fallback to QR API
                    (e.target as HTMLImageElement).src = `https://api.qrserver.com/v1/create-qr-code/?size=150x150&data=${encodeURIComponent(EVENT_DETAILS.whatsappGroupUrl)}`;
                  }}
                />
              </div>
              <div className="text-center sm:text-left">
                <a
                  href={EVENT_DETAILS.whatsappGroupUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-full bg-[#25d366] hover:bg-[#20ba59] text-white text-xs font-bold shadow-[0_0_20px_rgba(37,211,102,0.4)] transition"
                >
                  <MessageCircle className="w-4 h-4" />
                  <span>Join WhatsApp Group →</span>
                </a>
                <div className="text-[11px] text-gray-400 mt-2">
                  For registered Team Leaders & Members
                </div>
              </div>
            </div>

            <div className="mt-5 pt-4 border-t border-white/10">
              <button
                type="button"
                onClick={() =>
                  openContactAdminModal({
                    category: hasPendingPayment ? 'payment' : 'registration',
                    urgency: hasPendingPayment ? 'urgent' : 'normal',
                    subject: 'Inquiry after registration closed',
                    message: pendingTxnId
                      ? `UTR / Transaction ID: ${pendingTxnId}\n`
                      : '',
                    pageContext: 'register-closed',
                  })
                }
                className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-400/40 text-cyan-200 text-xs font-bold cursor-pointer"
              >
                <Mail className="w-3.5 h-3.5" />
                <span>Need Help? Message Admin by Email</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};
