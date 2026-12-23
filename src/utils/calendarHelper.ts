import { EVENT_DETAILS } from '../data/hackathonData';

/**
 * Computes UTC start/end timestamps in YYYYMMDDTHHMMSSZ format from EVENT_DETAILS.eventDate.
 */
function toIcsUtcStamp(date: Date): string {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

function escapeIcsText(value: string): string {
  return String(value || '')
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

function getEventWindow() {
  const parsed = new Date(EVENT_DETAILS.eventDate);
  const start = Number.isNaN(parsed.getTime()) ? new Date('2026-12-26T03:30:00Z') : parsed;
  // Default 8-hour workshop duration (e.g. 09:00 AM IST -> 05:00 PM IST)
  const end = new Date(start.getTime() + 8 * 60 * 60 * 1000);
  return {
    start,
    end,
    startUtc: toIcsUtcStamp(start),
    endUtc: toIcsUtcStamp(end),
  };
}

/**
 * Generates a direct "Add to Google Calendar" URL pre-filled with the event & Team Pass ID.
 */
export function getGoogleCalendarUrl(teamId?: string): string {
  const { startUtc, endUtc } = getEventWindow();
  const title = encodeURIComponent(`${EVENT_DETAILS.name} — ${EVENT_DETAILS.title}`);
  const details = encodeURIComponent(
    `${EVENT_DETAILS.subtitle}\n${EVENT_DETAILS.sponsorFull}\nVenue: ${EVENT_DETAILS.venue}\nRegistration Pass ID: ${
      teamId || 'SYN26-XXXX'
    }\n\nReminders: Set an alert for 1 day before and 06:00 AM on event morning!`
  );
  const location = encodeURIComponent(EVENT_DETAILS.venue);
  return `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${title}&dates=${startUtc}/${endUtc}&details=${details}&location=${location}`;
}

/**
 * Downloads an .ICS calendar event containing 3 built-in VALARM reminders:
 *  1) 1 day before (9:00 AM day prior)
 *  2) Evening before (6:00 PM day prior: "Event is tomorrow!")
 *  3) 6:00 AM sharp on event morning (-3 hours before 9:00 AM IST start)
 */
export function downloadIcsWithReminders(teamId?: string): void {
  const { startUtc, endUtc } = getEventWindow();
  const safeId = String(teamId || '').replace(/[^A-Za-z0-9-]/g, '').slice(0, 32);
  const passLabel = safeId || `SYN26-${Date.now()}`;
  const summary = escapeIcsText(`${EVENT_DETAILS.name} — ${EVENT_DETAILS.title}`);
  const description = escapeIcsText(`${EVENT_DETAILS.department}, ${EVENT_DETAILS.institution}. Pass ID: ${passLabel}. Bring your QR pass for check-in.`);
  const location = escapeIcsText(EVENT_DETAILS.venue);

  const icsLines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//SIMATS Engineering//CRISPR Workshop 2026//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${passLabel}@saveetha.ac.in`,
    `DTSTAMP:${toIcsUtcStamp(new Date())}`,
    `DTSTART:${startUtc}`,
    `DTEND:${endUtc}`,
    `SUMMARY:${summary}`,
    `DESCRIPTION:${description}`,
    `LOCATION:${location}`,
    'STATUS:CONFIRMED',
    // Alarm 1: Day-before morning reminder (24 hours prior)
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    `DESCRIPTION:${escapeIcsText(`Tomorrow is ${EVENT_DETAILS.name}! Keep your Pass ID (${passLabel}) ready.`)}`,
    'TRIGGER:-P1D',
    'END:VALARM',
    // Alarm 2: Day-before evening reminder (6:00 PM prior = 15h before 9:00 AM)
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    `DESCRIPTION:${escapeIcsText(`Reminder: ${EVENT_DETAILS.name} starts tomorrow morning at 09:00 AM!`)}`,
    'TRIGGER:-PT15H',
    'END:VALARM',
    // Alarm 3: Event-day 6:00 AM morning reminder (3h before 9:00 AM start)
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    `DESCRIPTION:${escapeIcsText(`Good morning! ${EVENT_DETAILS.name} begins today at 09:00 AM (${EVENT_DETAILS.venue}).`)}`,
    'TRIGGER:-PT3H',
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');

  const blob = new Blob([icsLines], { type: 'text/calendar;charset=utf-8' });
  const blobUrl = window.URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = blobUrl;
  link.setAttribute('download', `CRISPR26_Reminder_${safeId || 'Event'}.ics`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => window.URL.revokeObjectURL(blobUrl), 10_000);
}
