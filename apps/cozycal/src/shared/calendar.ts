import type { PlannedBlock } from './reminders.ts';

const escapeText = (text: string) =>
  text
    .replaceAll('\\', '\\\\')
    .replaceAll(';', String.raw`\;`)
    .replaceAll(',', String.raw`\,`)
    .replaceAll(/\r?\n/g, String.raw`\n`);

/** Calendar lines may not be longer than 75 bytes; longer ones continue on a line starting with a space. */
function fold(line: string): string {
  const encoder = new TextEncoder();
  const pieces: string[] = [];
  let piece = '';
  let size = 0;
  for (const character of line) {
    const bytes = encoder.encode(character).length;
    if (size + bytes > (pieces.length === 0 ? 75 : 74)) {
      pieces.push(piece);
      piece = '';
      size = 0;
    }
    piece += character;
    size += bytes;
  }
  pieces.push(piece);
  return pieces.join('\r\n ');
}

const pad = (value: number) => String(value).padStart(2, '0');

/** A "floating" time: no zone, so the calendar shows the same hour that was planned. */
function floating(date: string, minutes: number): string {
  return `${date.replaceAll('-', '')}T${pad(Math.floor(minutes / 60))}${pad(minutes % 60)}00`;
}

function stamp(instant: number): string {
  return `${new Date(instant).toISOString().replaceAll(/[-:]/g, '').slice(0, 15)}Z`;
}

/** The planned blocks as an iCalendar file, for a read-only subscription in Apple Calendar. */
export function buildCalendar(
  blocks: PlannedBlock[],
  subjectNames: Map<string, string>,
  now: number,
): string {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Cozycal//Agenda//FR',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'X-WR-CALNAME:Cozycal',
    'REFRESH-INTERVAL;VALUE=DURATION:PT1H',
    'X-PUBLISHED-TTL:PT1H',
  ];
  const sorted = blocks.toSorted((a, b) => a.date.localeCompare(b.date) || a.start - b.start);
  for (const block of sorted) {
    const subject = block.subjectId ? subjectNames.get(block.subjectId) : undefined;
    const summary = [subject, block.title].filter(Boolean).join(' · ') || 'Créneau';
    lines.push(
      'BEGIN:VEVENT',
      `UID:${block.id}@cozycal`,
      `DTSTAMP:${stamp(now)}`,
      `DTSTART:${floating(block.date, block.start)}`,
      `DTEND:${floating(block.date, block.end)}`,
      `SUMMARY:${escapeText(summary)}`,
      ...(block.room ? [`LOCATION:${escapeText(block.room)}`] : []),
      'END:VEVENT',
    );
  }
  lines.push('END:VCALENDAR');
  return `${lines.map(fold).join('\r\n')}\r\n`;
}
