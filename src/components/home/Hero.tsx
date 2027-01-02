import React, { useState, useEffect } from 'react';
import { Award, Zap, MapPin, Calendar, Ticket, CalendarDays, Sparkles } from 'lucide-react';
import { EVENT_DETAILS } from '../../data/hackathonData';

interface HeroProps {
  onOpenPass: () => void;
  onViewSchedule: () => void;
}

export const Hero: React.FC<HeroProps> = ({ onOpenPass, onViewSchedule }) => {
  // Typewriter effect phrases for CRISPR workshop
  const phrases = [
    'CRISPR-Cas9 Genome Editing',
    'In Silico Guide RNA (gRNA) Design',
    'Base Editing & Prime Editing',
    'Therapeutic Gene Correction',
    'Bioinformatics & Off-Target Screening'
  ];
  const [phraseIdx, setPhraseIdx] = useState(0);
  const [displayText, setDisplayText] = useState('');
  const [isDeleting, setIsDeleting] = useState(false);

  useEffect(() => {
    const currentPhrase = phrases[phraseIdx];
    let timer: ReturnType<typeof setTimeout>;

    if (!isDeleting && displayText === currentPhrase) {
      timer = setTimeout(() => setIsDeleting(true), 2000);
    } else if (isDeleting && displayText === '') {
      setIsDeleting(false);
      setPhraseIdx((prev) => (prev + 1) % phrases.length);
    } else {
      const speed = isDeleting ? 40 : 80;
      timer = setTimeout(() => {
        setDisplayText((prev) =>
          isDeleting ? currentPhrase.substring(0, prev.length - 1) : currentPhrase.substring(0, prev.length + 1)
        );
      }, speed);
    }

    return () => clearTimeout(timer);
  }, [displayText, isDeleting, phraseIdx]);

  // Live countdown to October 3, 2026 09:00:00 IST
  const [timeLeft, setTimeLeft] = useState({ days: 0, hours: 0, mins: 0, secs: 0 });

  useEffect(() => {
    const targetDate = new Date(EVENT_DETAILS.eventDate).getTime();

    const updateTimer = () => {
      const now = new Date().getTime();
      const diff = Math.max(0, targetDate - now);

      const days = Math.floor(diff / (1000 * 60 * 60 * 24));
      const hours = Math.floor((diff % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60));
      const mins = Math.floor((diff % (1000 * 60 * 60)) / (1000 * 60));
      const secs = Math.floor((diff % (1000 * 60)) / 1000);

      setTimeLeft({ days, hours, mins, secs });
    };

    updateTimer();
    const interval = setInterval(updateTimer, 1000);
    return () => clearInterval(interval);
  }, []);

  return (
    <section className="relative min-h-[100svh] pt-24 sm:pt-32 pb-16 sm:pb-20 flex items-center justify-center overflow-hidden">
      {/* Glow Orbs in Background */}
      <div className="absolute top-1/4 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[320px] h-[320px] sm:w-[600px] sm:h-[600px] bg-gradient-to-tr from-red-600/20 to-orange-500/15 rounded-full blur-[90px] sm:blur-[120px] pointer-events-none" />
      <div className="absolute top-1/3 left-1/4 w-[220px] h-[220px] sm:w-[350px] sm:h-[350px] bg-amber-600/15 rounded-full blur-[80px] sm:blur-[100px] pointer-events-none" />

      <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 text-center relative z-10 w-full">
        {/* Floating CRISPR Emblem with Dual Glow Rings */}
        <div className="relative inline-flex items-center justify-center mb-6">
          <div className="absolute -inset-2.5 sm:-inset-4 rounded-full border border-red-500/40 animate-[spin_12s_linear_infinite]" />
          <div className="absolute -inset-5 sm:-inset-8 rounded-full border border-dashed border-orange-400/30 animate-[spin_18s_linear_infinite_reverse]" />
          <div className="relative w-20 h-20 sm:w-28 sm:h-28 rounded-full overflow-hidden p-1 bg-gradient-to-br from-red-600 via-orange-500 to-amber-400 shadow-[0_0_35px_rgba(124,58,237,0.5)]">
            <img
              src="./logo.jpg"
              alt="SYNORA Emblem"
              className="w-full h-full object-cover rounded-full"
              onError={(e) => {
                const parent = (e.target as HTMLElement).parentElement;
                if (!parent) return;
                const fallback = document.createElement('div');
                fallback.className = 'w-full h-full flex items-center justify-center font-display font-extrabold text-white text-2xl bg-[#090514]';
                fallback.textContent = '🧬';
                parent.replaceChildren(fallback);
              }}
            />
          </div>
        </div>

        {/* Institution & Department Badge */}
        <div className="inline-flex items-center gap-2 max-w-full px-3 sm:px-4 py-1.5 rounded-full bg-white/5 border border-white/10 text-[11px] sm:text-sm text-gray-300 font-medium mb-3 backdrop-blur-md">
          <span className="w-2 h-2 rounded-full bg-orange-400 animate-pulse shrink-0" />
          <span className="leading-snug">{EVENT_DETAILS.department} · {EVENT_DETAILS.institution}</span>
        </div>

        {/* IET Sponsorship Pill */}
        <div className="block mb-5 sm:mb-6">
          <div className="inline-flex items-center gap-2 max-w-full px-3.5 sm:px-5 py-2 rounded-full bg-orange-500/10 border border-orange-400/40 text-[11px] sm:text-sm font-semibold text-white shadow-[0_0_25px_rgba(249,115,22,0.25)] backdrop-blur-md">
            <Sparkles className="w-4 h-4 text-amber-400 animate-bounce shrink-0" />
            <span className="leading-snug">
              <strong className="text-orange-300 tracking-wide">{EVENT_DETAILS.sponsorFull}</strong>
            </span>
          </div>
        </div>

        {/* Main Cinematic Title */}
        <h1 className="font-display font-black text-[2rem] leading-[1.08] sm:text-6xl lg:text-7xl tracking-tight text-white uppercase mb-4 drop-shadow-[0_0_40px_rgba(249,115,22,0.35)] break-words">
          CRISPR GENE <span className="grad-text">EDITING</span> TECHNOLOGIES
        </h1>

        {/* Dynamic Typewriter Subtitle */}
        <h2 className="text-base sm:text-2xl font-semibold text-gray-200 mb-4 min-h-[58px] sm:min-h-[44px]">
          Hands-on National Workshop on{' '}
          <span className="grad-text underline decoration-cyan-400/40 underline-offset-4">
            {displayText}
          </span>
          <span className="animate-pulse text-orange-400">|</span>
        </h2>

        {/* Paragraph description */}
        <p className="text-sm sm:text-base text-gray-400 max-w-2xl mx-auto mb-8 leading-relaxed">
          An intensive one-day national hands-on workshop covering fundamental and next-generation CRISPR-Cas genome engineering, in silico gRNA bioinformatics, vector delivery, and medical therapeutic breakthroughs.
        </p>

        {/* Key Event Highlights Chips */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 sm:gap-3 max-w-3xl mx-auto mb-8 sm:mb-10">
          <div className="glass-card rounded-xl p-2.5 sm:p-3 flex items-center justify-center gap-1.5 sm:gap-2 border border-white/10 hover:border-amber-500/40 transition min-w-0">
            <Award className="w-4 h-4 text-amber-400 shrink-0" />
            <span className="text-[11px] sm:text-sm font-bold text-gray-200 leading-tight">Students & Scholars</span>
          </div>

          <div className="glass-card rounded-xl p-2.5 sm:p-3 flex items-center justify-center gap-1.5 sm:gap-2 border border-white/10 hover:border-red-500/40 transition min-w-0">
            <Zap className="w-4 h-4 text-red-400 shrink-0" />
            <span className="text-[11px] sm:text-sm font-bold text-gray-200 leading-tight">Faculty & Researchers</span>
          </div>

          <div className="glass-card rounded-xl p-2.5 sm:p-3 flex items-center justify-center gap-1.5 sm:gap-2 border border-white/10 hover:border-orange-500/40 transition min-w-0">
            <MapPin className="w-4 h-4 text-orange-400 shrink-0" />
            <span className="text-[11px] sm:text-sm font-bold text-gray-200 leading-tight">RB Seminar Hall</span>
          </div>

          <div className="glass-card rounded-xl p-2.5 sm:p-3 flex items-center justify-center gap-1.5 sm:gap-2 border border-white/10 hover:border-pink-500/40 transition min-w-0">
            <Calendar className="w-4 h-4 text-pink-400 shrink-0" />
            <span className="text-[11px] sm:text-sm font-bold text-gray-200 leading-tight">January 10, 2027</span>
          </div>
        </div>

        {/* Countdown HUD Module */}
        <div className="max-w-xl mx-auto mb-8 sm:mb-10">
          <div className="text-[11px] sm:text-xs uppercase tracking-widest text-orange-400 font-semibold mb-3">
            ⏳ Workshop Kickoff Countdown (IST)
          </div>
          <div className="grid grid-cols-4 gap-1.5 sm:gap-4">
            {[
              { label: 'Days', value: timeLeft.days },
              { label: 'Hours', value: timeLeft.hours },
              { label: 'Mins', value: timeLeft.mins },
              { label: 'Secs', value: timeLeft.secs },
            ].map((item) => (
              <div
                key={item.label}
                className="glass-card rounded-xl sm:rounded-2xl py-2.5 px-1.5 sm:p-4 border border-orange-500/20 bg-gradient-to-b from-white/[0.04] to-transparent shadow-[0_4px_20px_rgba(0,0,0,0.5)]"
              >
                <div className="font-mono font-extrabold text-xl sm:text-4xl text-white tracking-tight">
                  {String(item.value).padStart(2, '0')}
                </div>
                <div className="text-[9px] sm:text-xs text-gray-400 uppercase font-medium tracking-wider mt-1">
                  {item.label}
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Hero CTA Buttons */}
        <div className="flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center justify-center gap-2.5 sm:gap-4 max-w-sm sm:max-w-none mx-auto">
          <a
            href="#register"
            onClick={(e) => {
              e.preventDefault();
              const el = document.getElementById('register');
              if (el) el.scrollIntoView({ behavior: 'smooth' });
            }}
            className="px-6 py-3 min-h-[46px] rounded-full font-bold text-sm bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-400 hover:to-orange-400 text-black shadow-[0_0_25px_rgba(245,158,11,0.4)] border border-amber-400/50 transition-all duration-200 flex items-center justify-center gap-2 cursor-pointer"
          >
            <span>✍️ Register for Workshop</span>
          </a>

          <button
            type="button"
            onClick={onOpenPass}
            className="px-6 py-3 min-h-[46px] rounded-full font-bold text-sm bg-gradient-to-r from-red-600 to-orange-600 hover:from-red-500 hover:to-orange-500 text-white shadow-[0_0_25px_rgba(124,58,237,0.4)] border border-orange-400/50 transition-all duration-200 flex items-center justify-center gap-2 cursor-pointer"
          >
            <Ticket className="w-4 h-4 text-orange-300" />
            <span>🪪 Digital Entry Pass</span>
          </button>

          <button
            type="button"
            onClick={onViewSchedule}
            className="px-6 py-3 min-h-[46px] rounded-full font-bold text-sm bg-white/5 hover:bg-white/10 text-gray-200 border border-white/20 hover:border-orange-400/50 transition-all duration-200 flex items-center justify-center gap-2 cursor-pointer"
          >
            <CalendarDays className="w-4 h-4 text-orange-400" />
            <span>📅 Workshop Schedule</span>
          </button>
        </div>
      </div>
    </section>
  );
};
