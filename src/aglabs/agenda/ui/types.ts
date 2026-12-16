import type { Attendance } from '@/aglabs/agenda/attendance';

export type Booking = {
  id: string;
  starts_at: string;
  ends_at: string;
  title: string | null;
  note: string | null;
  source: 'crm' | 'google';
  kind: 'booking' | 'block';
  conflict: boolean;
  sync_state: 'local' | 'pending' | 'synced' | 'error';
  sync_error: string | null;
  attendance_status?: Attendance;
  birth_date?: string | null;
  contact: { id: string; name: string | null; phone: string | null } | null;
};

export type GoogleSummary = {
  status:
    'disconnected' | 'calendar_required' | 'active' | 'reconnect_required';
  calendarName?: string | null;
};

export type Week = {
  professionals: { id: string; name: string }[];
  selected: string;
  policy: import('@/aglabs/agenda/policy').SchedulingPolicy | null;
  timeZone: string;
  week: string;
  today: string;
  canEdit: boolean;
  reservations: Booking[];
  google: GoogleSummary;
};
