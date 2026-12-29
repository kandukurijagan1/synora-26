import React from 'react';
import {
  Home,
  Users,
  Ticket,
  LayoutGrid,
  X,
  ShieldCheck,
  FileText,
  Trophy,
  CalendarDays,
  HelpCircle,
  MessageSquare,
  RefreshCw,
  ClipboardCheck,
  UserPlus,
} from 'lucide-react';
import { soundFX } from '../../utils/audio';

type AppView = 'home' | 'pass' | 'organizer' | 'team' | 'onboard' | 'stage';

interface AppBottomNavProps {
  activeView: AppView;
  teamPortalEnabled: boolean;
  moreOpen: boolean;
  onToggleMore: (open: boolean) => void;
  onNavigate: (view: AppView) => void;
  onScrollHomeSection: (sectionId: string) => void;
  onOpenTerms: () => void;
  onOpenSupport: () => void;
  appModeLabel: string;
}

/**
 * Mobile bottom tab bar + "More" sheet rendered strictly in app shell mode
 * (TWA, Capacitor APK, or standalone PWA). Gives one-tap access to every
 * feature without website navigation menus, footer clutter, or APK download prompts.
 */
export const AppBottomNav: React.FC<AppBottomNavProps> = ({
  activeView,
  teamPortalEnabled,
  moreOpen,
  onToggleMore,
  onNavigate,
  onScrollHomeSection,
  onOpenTerms,
  onOpenSupport,
  appModeLabel,
}) => {
  const teamTarget: AppView = teamPortalEnabled ? 'team' : 'onboard';
  const teamActive = activeView === 'team' || activeView === 'onboard';

  const handleCheckUpdates = async () => {
    soundFX.playClick();
    onToggleMore(false);
    try {
      if ('serviceWorker' in navigator) {
        const reg = await navigator.serviceWorker.getRegistration();
        await reg?.update();
      }
    } catch {}
    window.location.reload();
  };

  const tabClass = (active: boolean) =>
    `flex-1 min-h-[54px] flex flex-col items-center justify-center gap-0.5 text-[10px] font-semibold transition cursor-pointer select-none active:scale-95 ${
      active ? 'text-cyan-300' : 'text-slate-400 hover:text-slate-200'
    }`;

  return (
    <>
      {moreOpen && (
        <div
          className="fixed inset-0 z-[90] bg-black/65 backdrop-blur-sm flex items-end"
          onClick={() => onToggleMore(false)}
          role="dialog"
          aria-modal="true"
          aria-label="More app sections"
        >
          <div
            className="w-full rounded-t-3xl bg-[#0d081f] border-t border-white/15 px-4 pt-4 pb-[calc(5.25rem+env(safe-area-inset-bottom))] max-h-[82dvh] overflow-y-auto shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-base font-bold text-white">More Sections</h2>
                <p className="text-[11px] text-slate-400">
                  All features synced live with CRISPR &apos;26
                </p>
              </div>
              <button
                type="button"
                onClick={() => onToggleMore(false)}
                aria-label="Close menu"
                className="w-9 h-9 rounded-full bg-white/5 hover:bg-white/10 flex items-center justify-center text-slate-300 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => {
                  onToggleMore(false);
                  onScrollHomeSection('register');
                }}
                className="p-3.5 rounded-2xl bg-gradient-to-br from-amber-500/20 to-orange-500/10 border border-amber-400/35 text-left space-y-1 cursor-pointer active:scale-[0.98]"
              >
                <UserPlus className="w-5 h-5 text-amber-300" />
                <div className="text-xs font-bold text-white">Register Team</div>
                <div className="text-[10px] text-slate-400">Workshop sign-up</div>
              </button>

              <button
                type="button"
                onClick={() => {
                  onToggleMore(false);
                  onNavigate('onboard');
                }}
                className="p-3.5 rounded-2xl bg-gradient-to-br from-cyan-500/20 to-emerald-500/10 border border-cyan-400/35 text-left space-y-1 cursor-pointer active:scale-[0.98]"
              >
                <ClipboardCheck className="w-5 h-5 text-cyan-300" />
                <div className="text-xs font-bold text-white">Login Check</div>
                <div className="text-[10px] text-slate-400">Pre-event Google verify</div>
              </button>

              <button
                type="button"
                onClick={() => {
                  onToggleMore(false);
                  onNavigate('organizer');
                }}
                className="p-3.5 rounded-2xl bg-red-950/45 border border-red-500/35 text-left space-y-1 cursor-pointer active:scale-[0.98]"
              >
                <ShieldCheck className="w-5 h-5 text-red-400" />
                <div className="text-xs font-bold text-white">Organizer Desk</div>
                <div className="text-[10px] text-slate-400">Check-in &amp; admin</div>
              </button>

              <button
                type="button"
                onClick={() => {
                  onToggleMore(false);
                  onNavigate('stage');
                }}
                className="p-3.5 rounded-2xl bg-white/[0.04] border border-white/10 text-left space-y-1 cursor-pointer active:scale-[0.98]"
              >
                <Trophy className="w-5 h-5 text-amber-400" />
                <div className="text-xs font-bold text-white">Leaderboard</div>
                <div className="text-[10px] text-slate-400">Live stage standings</div>
              </button>
            </div>

            <div className="rounded-2xl bg-white/[0.03] border border-white/10 divide-y divide-white/5 overflow-hidden text-xs">
              <button
                type="button"
                onClick={() => {
                  onToggleMore(false);
                  onScrollHomeSection('timeline');
                }}
                className="w-full px-4 py-3 flex items-center gap-3 text-slate-200 hover:bg-white/5 cursor-pointer"
              >
                <CalendarDays className="w-4 h-4 text-orange-400" />
                <span>Workshop Schedule &amp; Tracks</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  onToggleMore(false);
                  onScrollHomeSection('faq');
                }}
                className="w-full px-4 py-3 flex items-center gap-3 text-slate-200 hover:bg-white/5 cursor-pointer"
              >
                <HelpCircle className="w-4 h-4 text-cyan-400" />
                <span>FAQ &amp; Help</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  onToggleMore(false);
                  onOpenSupport();
                }}
                className="w-full px-4 py-3 flex items-center gap-3 text-slate-200 hover:bg-white/5 cursor-pointer"
              >
                <MessageSquare className="w-4 h-4 text-emerald-400" />
                <span>Contact Support</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  onToggleMore(false);
                  onOpenTerms();
                }}
                className="w-full px-4 py-3 flex items-center gap-3 text-slate-200 hover:bg-white/5 cursor-pointer"
              >
                <FileText className="w-4 h-4 text-slate-400" />
                <span>Terms &amp; Guidelines</span>
              </button>
              <button
                type="button"
                onClick={() => void handleCheckUpdates()}
                className="w-full px-4 py-3 flex items-center justify-between text-cyan-200 hover:bg-white/5 cursor-pointer"
              >
                <span className="flex items-center gap-3">
                  <RefreshCw className="w-4 h-4 text-cyan-300" />
                  <span>Sync Latest Live Content</span>
                </span>
                <span className="text-[10px] font-mono text-slate-400 uppercase">{appModeLabel}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      <nav
        aria-label="Primary app navigation"
        className="fixed bottom-0 left-0 right-0 z-[95] bg-[#090514]/95 backdrop-blur-xl border-t border-white/10 pb-[env(safe-area-inset-bottom)] shadow-[0_-8px_30px_rgba(0,0,0,0.45)]"
      >
        <div className="flex items-stretch max-w-lg mx-auto">
          <button
            type="button"
            onClick={() => {
              soundFX.playClick();
              onToggleMore(false);
              onNavigate('home');
            }}
            className={tabClass(activeView === 'home' && !moreOpen)}
          >
            <Home className={`w-5 h-5 ${activeView === 'home' && !moreOpen ? 'text-cyan-300' : ''}`} />
            <span>Home</span>
          </button>

          <button
            type="button"
            onClick={() => {
              soundFX.playClick();
              onToggleMore(false);
              onNavigate(teamTarget);
            }}
            className={tabClass(teamActive && !moreOpen)}
          >
            <Users className={`w-5 h-5 ${teamActive && !moreOpen ? 'text-cyan-300' : ''}`} />
            <span>{teamPortalEnabled ? 'Team' : 'Login Check'}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              soundFX.playClick();
              onToggleMore(false);
              onNavigate('pass');
            }}
            className={tabClass(activeView === 'pass' && !moreOpen)}
          >
            <Ticket className={`w-5 h-5 ${activeView === 'pass' && !moreOpen ? 'text-orange-300' : ''}`} />
            <span>Pass</span>
          </button>

          <button
            type="button"
            onClick={() => {
              soundFX.playClick();
              onToggleMore(!moreOpen);
            }}
            className={tabClass(moreOpen || activeView === 'organizer' || activeView === 'stage')}
          >
            <LayoutGrid className="w-5 h-5" />
            <span>More</span>
          </button>
        </div>
      </nav>
    </>
  );
};
