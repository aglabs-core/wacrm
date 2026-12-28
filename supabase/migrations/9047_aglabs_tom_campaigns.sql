-- AG LABS: Tom creates a campaign after the person confirms it. The card is
-- recorded like a message send, so confirming twice never sends twice.
ALTER TABLE public.aglabs_assistant_actions DROP CONSTRAINT IF EXISTS aglabs_assistant_actions_kind_check;
ALTER TABLE public.aglabs_assistant_actions ADD CONSTRAINT aglabs_assistant_actions_kind_check
  CHECK (kind IN ('quick_reply', 'automation', 'note', 'flow', 'stage', 'contact', 'contact_edit', 'deal', 'tag', 'send', 'deal_close', 'campaign'));
