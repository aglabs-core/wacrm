// AG LABS: status of an appointment. Generic on purpose (consultas,
// reuniões, aulas…), so the labels speak of the person, not "paciente".
export const ATTENDANCE = [
  'scheduled',
  'confirmed',
  'present',
  'absent',
  'cancelled',
] as const;
export type Attendance = (typeof ATTENDANCE)[number];

export function isAttendance(value: unknown): value is Attendance {
  return (
    typeof value === 'string' &&
    (ATTENDANCE as readonly string[]).includes(value)
  );
}

/** Labels shown on the card menu and to the agents. */
export const ATTENDANCE_LABEL: Record<Attendance, string> = {
  scheduled: 'Marcado',
  confirmed: 'Confirmou',
  present: 'Presente',
  absent: 'Ausente',
  cancelled: 'Cancelou',
};

/**
 * Optional birth date (AAAA-MM-DD). Returns null to clear it and
 * undefined when invalid (bad format, before 1900 or in the future).
 */
export function birthDate(
  value: unknown,
  today = new Date()
): string | null | undefined {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    return undefined;
  const d = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value)
    return undefined;
  if (value < '1900-01-01' || d.getTime() > today.getTime()) return undefined;
  return value;
}

/** Whole years between the birth date and `on` (both AAAA-MM-DD). */
export function ageOn(birth: string, on: string) {
  const [by, bm, bd] = birth.split('-').map(Number);
  const [y, m, d] = on.split('-').map(Number);
  return y - by - (m < bm || (m === bm && d < bd) ? 1 : 0);
}
