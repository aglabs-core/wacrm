// Tool definitions the managed agent sees (MCP tools/list).

/** API key scope for AG LABS agents; not grantable from the settings screen. */
export const ATTENDANT_SCOPE = 'aglabs:attendant';

const conversa = {
  type: 'string',
  description: 'Referência da conversa enviada no contexto do Tom CRM (começa com "c.").',
};
const profissional = {
  type: 'string',
  description: 'Id do profissional. Só é necessário quando a empresa tem mais de um.',
};
const data = { type: 'string', description: 'Data no formato AAAA-MM-DD (fuso da empresa).' };
const hora = { type: 'string', description: 'Hora de início no formato HH:MM (fuso da empresa).' };
const agendamento = { type: 'string', description: 'Código do agendamento.' };

export const AGENDA_TOOLS = [
  {
    name: 'agenda_horarios_livres',
    description:
      'Lista os horários livres para agendar, dentro do expediente e respeitando a antecedência mínima. Use antes de oferecer horários.',
    inputSchema: {
      type: 'object',
      properties: {
        conversa,
        data: { ...data, description: 'Primeiro dia da busca (AAAA-MM-DD). Padrão: hoje.' },
        dias: { type: 'integer', minimum: 1, maximum: 7, description: 'Quantos dias consultar (1 a 7). Padrão: 3.' },
        profissional,
      },
      required: ['conversa'],
      additionalProperties: false,
    },
  },
  {
    name: 'agenda_marcar',
    description:
      'Marca um horário livre para o cliente desta conversa. Só chame depois que o cliente escolher o horário.',
    inputSchema: {
      type: 'object',
      properties: {
        conversa,
        data,
        hora,
        nome: {
          type: 'string',
          maxLength: 120,
          description: 'Nome completo do cliente, como ele informou na conversa.',
        },
        observacao: {
          type: 'string',
          maxLength: 500,
          description: 'Resumo para a equipe: modalidade (presencial ou online), objetivo e outros dados combinados.',
        },
        nascimento: {
          type: 'string',
          description: 'Data de nascimento do cliente (AAAA-MM-DD), só se ele informou. Opcional.',
        },
        profissional,
      },
      required: ['conversa', 'data', 'hora'],
      additionalProperties: false,
    },
  },
  {
    name: 'agenda_meus_agendamentos',
    description: 'Lista os agendamentos futuros do cliente desta conversa, com os códigos e o status (Marcado ou Confirmou).',
    inputSchema: {
      type: 'object',
      properties: { conversa },
      required: ['conversa'],
      additionalProperties: false,
    },
  },
  {
    name: 'agenda_remarcar',
    description: 'Muda um agendamento do cliente desta conversa para outro horário livre.',
    inputSchema: {
      type: 'object',
      properties: { conversa, agendamento, data, hora },
      required: ['conversa', 'agendamento', 'data', 'hora'],
      additionalProperties: false,
    },
  },
  {
    name: 'agenda_confirmar',
    description:
      'Registra que o cliente confirmou que vai comparecer ao agendamento (status Confirmou). Use quando ele confirmar presença, por exemplo ao responder um lembrete.',
    inputSchema: {
      type: 'object',
      properties: { conversa, agendamento },
      required: ['conversa', 'agendamento'],
      additionalProperties: false,
    },
  },
  {
    name: 'agenda_desmarcar',
    description:
      'Desmarca um agendamento do cliente desta conversa: fica com o status Cancelou na Agenda e o horário volta a ficar livre.',
    inputSchema: {
      type: 'object',
      properties: { conversa, agendamento },
      required: ['conversa', 'agendamento'],
      additionalProperties: false,
    },
  },
] as const;
