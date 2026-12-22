-- Agenda: mensagens automáticas (aniversário, lembrete, saudades, feedback).
-- Desligadas por padrão; o texto padrão vive no código até a empresa editar.
CREATE TABLE public.aglabs_agenda_messages (
  account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE RESTRICT,
  kind text NOT NULL
    CONSTRAINT aglabs_agenda_message_kind CHECK (kind IN ('birthday', 'reminder', 'miss_you', 'feedback')),
  enabled boolean NOT NULL DEFAULT false,
  -- Só envia o que acontece a partir de quando foi ligada (nada retroativo).
  enabled_at timestamptz,
  body text CONSTRAINT aglabs_agenda_message_body CHECK (body IS NULL OR length(btrim(body)) BETWEEN 1 AND 1000),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  PRIMARY KEY (account_id, kind)
);

-- Um envio por alvo: reservado antes de enviar (no máximo uma vez).
CREATE TABLE public.aglabs_agenda_message_sends (
  account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE RESTRICT,
  kind text NOT NULL,
  target_key text NOT NULL CHECK (length(target_key) BETWEEN 1 AND 120),
  contact_id uuid,
  reservation_id uuid,
  status text NOT NULL DEFAULT 'pending'
    CONSTRAINT aglabs_agenda_message_send_status CHECK (status IN ('pending', 'sent', 'failed', 'skipped')),
  detail text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, kind, target_key)
);

CREATE INDEX aglabs_agenda_message_sends_recent_idx
  ON public.aglabs_agenda_message_sends (account_id, created_at DESC);

ALTER TABLE public.aglabs_agenda_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.aglabs_agenda_message_sends ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.aglabs_agenda_messages, public.aglabs_agenda_message_sends
  FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.aglabs_agenda_messages TO service_role;
GRANT SELECT, INSERT, UPDATE ON public.aglabs_agenda_message_sends TO service_role;
