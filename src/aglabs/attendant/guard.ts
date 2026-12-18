// AG LABS: last check before a managed agent's reply reaches a customer.
//
// Agents like Bia and Jasmim run on Hermes, which can leak its own plumbing
// into a reply: error notices, tool calls, slash commands, raw JSON. Hermes
// filters most of it; this is the CRM's safety net. A reply that looks like
// plumbing is never sent: the turn ends in a human handoff instead.

const LEAKS: RegExp[] = [
  // Slash commands (/reset, /model…) at the start of the reply.
  /^\s*\/[a-z][\w-]*(\s|$)/i,
  // A line that opens with an error label, with or without an alert emoji.
  /(^|\n)\s*(?:⚠️|❌|🚨|🛑)?\s*(?:error|erro|falha|exception)\s*(?:\d{3}\s*)?:/i,
  // Python/JS traces and HTTP failures.
  /\btraceback\b|\bstack ?trace\b|\b(?:errno|econnrefused|etimedout)\b/i,
  /\bhttp\s*(?:status\s*)?[45]\d\d\b/i,
  // Tool and function call markup.
  /<\/?(?:tool|tool_call|function|function_call|thinking|invoke)\b[^>]*>/i,
  /\b(?:tool|function)[ _-]?(?:call|calls|use|result)s?\b/i,
  // Provider failures.
  /\b(?:rate[ _-]?limit|context[ _-]?length|max(?:imum)?[ _-]?tokens|invalid[ _-]?api[ _-]?key|model[ _-]?not[ _-]?found|insufficient[ _-]?quota)\b/i,
  // Hermes' own notice when a turn is dropped.
  /\byour request was not processed\b|\bplease (?:try|send it) again\b/i,
  // A reply that is raw JSON.
  /^\s*[[{]\s*"/,
];

/** True when the text looks like agent plumbing rather than a reply. */
export function looksLikeLeak(text: string): boolean {
  return LEAKS.some((re) => re.test(text));
}

/** The reply to send, or null when it must not reach the customer. */
export function safeAttendantReply(text: string | null | undefined): string | null {
  const t = (text ?? '').trim();
  if (!t || looksLikeLeak(t)) return null;
  return t;
}
