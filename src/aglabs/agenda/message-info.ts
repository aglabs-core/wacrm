// AG LABS: the Agenda automatic messages' names and default texts. Kept free
// of server code so the Configurações panel can show them before loading.
export const MESSAGE_KINDS = [
  'reminder',
  'birthday',
  'miss_you',
  'feedback',
] as const;
export type MessageKind = (typeof MESSAGE_KINDS)[number];

export function isMessageKind(value: unknown): value is MessageKind {
  return (
    typeof value === 'string' &&
    (MESSAGE_KINDS as readonly string[]).includes(value)
  );
}

export const MESSAGE_INFO: Record<
  MessageKind,
  { label: string; description: string; body: string }
> = {
  reminder: {
    label: 'Lembrete da consulta',
    description: 'No dia útil anterior à consulta, a partir das 10h.',
    body: 'Olá {nome}. Você tem uma consulta com {profissional} no dia {data} ({dia_semana}) às {hora}.',
  },
  birthday: {
    label: 'Feliz aniversário',
    description:
      'No dia do aniversário, a partir das 10h. Usa a data de nascimento do agendamento.',
    body: 'Olá, {primeiro_nome}! Hoje é o seu dia e não podíamos deixar passar: feliz aniversário! 🎉 Desejamos muita saúde e alegria. Um abraço de {profissional}.',
  },
  miss_you: {
    label: 'Saudades',
    description:
      '60 dias depois da última consulta, se não houver outra marcada.',
    body: 'Oi, {primeiro_nome}! Faz um tempinho desde a sua última consulta com {profissional} e sentimos sua falta. Que tal marcar um retorno? É só responder por aqui. 😊',
  },
  feedback: {
    label: 'Como foi a consulta',
    description: '5 dias depois de uma consulta com status Presente.',
    body: 'Oi, {primeiro_nome}! Como você está desde a consulta com {profissional}? Conta pra gente como foi a sua experiência, sua opinião nos ajuda muito. 😊',
  },
};

export const MESSAGE_VARIABLES = [
  '{nome}',
  '{primeiro_nome}',
  '{profissional}',
  '{data}',
  '{dia_semana}',
  '{hora}',
];
