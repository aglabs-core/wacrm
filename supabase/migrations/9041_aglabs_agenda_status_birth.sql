-- Agenda: status do agendamento e data de nascimento opcional.
--
-- Status genérico (consulta, reunião, aula…):
--   scheduled  Marcado (padrão)        confirmed  Confirmou
--   present    Presente                absent     Ausente
--   cancelled  Cancelou
-- "Cancelou" também libera o horário (cancelled_at) e remove o evento do
-- Google, mas o card continua visível na Agenda, riscado. Desfazer volta o
-- agendamento se o horário ainda estiver livre.
ALTER TABLE public.aglabs_agenda_reservations
  ADD COLUMN attendance_status text NOT NULL DEFAULT 'scheduled'
    CONSTRAINT aglabs_agenda_attendance_status CHECK (
      attendance_status IN ('scheduled', 'confirmed', 'present', 'absent', 'cancelled')),
  ADD COLUMN birth_date date
    CONSTRAINT aglabs_agenda_birth_date CHECK (birth_date >= DATE '1900-01-01'),
  ADD COLUMN status_changed_at timestamptz;

GRANT INSERT (birth_date) ON public.aglabs_agenda_reservations TO service_role;
GRANT UPDATE (attendance_status, birth_date, status_changed_at)
  ON public.aglabs_agenda_reservations TO service_role;

CREATE FUNCTION public.aglabs_agenda_set_status_internal(
  p_account_id uuid,
  p_reservation uuid,
  p_status text
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  r public.aglabs_agenda_reservations%ROWTYPE;
  v_linked boolean;
BEGIN
  IF p_status IS NULL OR p_status NOT IN ('scheduled', 'confirmed', 'present', 'absent', 'cancelled') THEN
    RETURN jsonb_build_object('status', 'invalid_status');
  END IF;
  SELECT * INTO r FROM public.aglabs_agenda_reservations
   WHERE id = p_reservation AND account_id = p_account_id FOR UPDATE;
  IF NOT FOUND OR r.kind <> 'booking' THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;
  -- Removido pela lixeira ou pelo Google (sem o status Cancelou): não volta.
  IF r.cancelled_at IS NOT NULL AND r.attendance_status <> 'cancelled' THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;
  IF r.attendance_status = p_status THEN
    RETURN jsonb_build_object('status', 'updated', 'id', r.id, 'attendance', p_status);
  END IF;
  SELECT EXISTS (
    SELECT 1 FROM public.aglabs_agenda_google_connections c
     WHERE c.account_id = r.account_id AND c.professional_id = r.professional_id
       AND c.status IN ('active', 'reconnect_required')
  ) INTO v_linked;

  IF p_status = 'cancelled' THEN
    UPDATE public.aglabs_agenda_reservations
       SET attendance_status = 'cancelled', status_changed_at = now(),
           cancelled_at = now(), updated_at = now(),
           sync_state = CASE WHEN v_linked AND google_event_id IS NOT NULL THEN 'pending' ELSE 'local' END,
           next_sync_at = CASE WHEN v_linked AND google_event_id IS NOT NULL THEN now() END,
           sync_attempts = 0, sync_error = NULL
     WHERE id = r.id;
  ELSIF r.attendance_status = 'cancelled' THEN
    -- Desfazer o cancelamento: só se o horário continuar livre.
    BEGIN
      UPDATE public.aglabs_agenda_reservations
         SET attendance_status = p_status, status_changed_at = now(),
             cancelled_at = NULL, conflict = false, updated_at = now(),
             sync_state = CASE WHEN v_linked THEN 'pending' ELSE 'local' END,
             next_sync_at = CASE WHEN v_linked THEN now() END,
             sync_attempts = 0, sync_error = NULL
       WHERE id = r.id;
    EXCEPTION WHEN exclusion_violation THEN
      RETURN jsonb_build_object('status', 'slot_unavailable');
    END;
  ELSE
    -- Só o status: nada muda no Google.
    UPDATE public.aglabs_agenda_reservations
       SET attendance_status = p_status, status_changed_at = now()
     WHERE id = r.id;
  END IF;
  RETURN jsonb_build_object('status', 'updated', 'id', r.id, 'attendance', p_status);
END;
$$;

REVOKE ALL ON FUNCTION public.aglabs_agenda_set_status_internal(uuid, uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.aglabs_agenda_set_status_internal(uuid, uuid, text)
  TO service_role;
