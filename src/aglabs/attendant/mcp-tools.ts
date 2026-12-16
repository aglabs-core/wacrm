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
    description: 'Lista os agendamentos do cliente desta conversa, de hoje em diante, com os códigos e o status (Marcado, Confirmou, Presente ou Ausente).',
    inputSchema: {
      type: 'object',
      properties: { conversa },
      required: ['conversa'],
      additionalProperties: false,
    },
  },
  {
    name: 'agenda_localizar',
    description:
      'Acha e liga a este cliente um agendamento que a empresa já tinha, pelo nome completo e pelo dia. Use só quando o cliente fala de um agendamento que não aparece na lista dele. Aproveite o nome e o dia que já estão na conversa.',
    inputSchema: {
      type: 'object',
      properties: {
        conversa,
        nome: {
          type: 'string',
          maxLength: 120,
          description: 'Nome e sobrenome da pessoa que será atendida (pode ser um filho ou familiar do cliente).',
        },
        data: { ...data, description: 'Dia do agendamento (AAAA-MM-DD). Se o cliente avisou que chegou, é hoje.' },
      },
      required: ['conversa', 'nome', 'data'],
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
    name: 'agenda_chegou',
    description:
      'Registra que o cliente chegou para o agendamento de hoje (status Presente). Use quando ele avisar que chegou ou que já está no local, não quando disser que está a caminho.',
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
