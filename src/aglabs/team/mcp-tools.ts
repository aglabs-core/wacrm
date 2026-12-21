// AG LABS: tools for a company's own assistant (the one that talks to the
// team, e.g. Bia assistente for the nutri Gabi on Telegram), served by
// /api/aglabs/mcp to keys with the 'aglabs:team' scope. Unlike the customer
// attendant, it may look across the company's Agenda and conversations, and
// send one message to one customer through the attendant after the person
// confirms. A key carries one scope only: the customer attendant never gets
// these tools.

export const TEAM_SCOPE = 'aglabs:team';

const conversa = {
  type: 'string',
  description:
    'Referência da conversa do paciente, devolvida por equipe_pacientes.',
};

export const TEAM_AGENDA_TOOLS = [
  {
    name: 'equipe_agenda',
    description:
      'Lista os agendamentos da Agenda a partir de uma data (horário, nome, status). Use para responder sobre o dia, a semana ou um paciente.',
    inputSchema: {
      type: 'object',
      properties: {
        data: {
          type: 'string',
          description: 'Primeiro dia, AAAA-MM-DD. Padrão: hoje.',
        },
        dias: {
          type: 'integer',
          minimum: 1,
          maximum: 14,
          description: 'Quantos dias (1 a 14). Padrão: 1.',
        },
        incluir_cancelados: {
          type: 'boolean',
          description: 'Também mostra os desmarcados. Padrão: não.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'equipe_horarios_livres',
    description:
      'Horários livres da Agenda a partir de uma data, respeitando expediente, duração e antecedência. Para achar a vaga mais próxima, comece hoje e avance as datas até encontrar.',
    inputSchema: {
      type: 'object',
      properties: {
        data: {
          type: 'string',
          description: 'Primeiro dia, AAAA-MM-DD. Padrão: hoje.',
        },
        dias: {
          type: 'integer',
          minimum: 1,
          maximum: 14,
          description: 'Quantos dias (1 a 14). Padrão: 7.',
        },
        profissional: {
          type: 'string',
          description: 'Id do profissional, só quando houver mais de um.',
        },
      },
      additionalProperties: false,
    },
  },
] as const;

export const TEAM_TOOLS = [
  ...TEAM_AGENDA_TOOLS,
  {
    name: 'equipe_pacientes',
    description:
      'Procura pacientes/clientes pelo nome ou telefone. Devolve a referência da conversa, quem está atendendo (a IA ou a equipe), a última mensagem e os próximos agendamentos.',
    inputSchema: {
      type: 'object',
      properties: {
        busca: {
          type: 'string',
          description:
            'Nome (ou parte) ou telefone, com pelo menos 3 caracteres.',
        },
      },
      required: ['busca'],
      additionalProperties: false,
    },
  },
  {
    name: 'equipe_conversa',
    description:
      'Mostra as últimas mensagens da conversa de um paciente, da mais antiga para a mais recente.',
    inputSchema: {
      type: 'object',
      properties: {
        conversa,
        limite: {
          type: 'integer',
          minimum: 1,
          maximum: 30,
          description: 'Quantas mensagens (padrão 15).',
        },
      },
      required: ['conversa'],
      additionalProperties: false,
    },
  },
  {
    name: 'equipe_enviar_pelo_atendimento',
    description:
      'Envia UMA mensagem ao paciente pelo WhatsApp em nome do atendimento (a IA que conversa com os pacientes) e, por padrão, devolve a conversa para a IA, que continua quando o paciente responder (por exemplo, marca o horário oferecido). Só use depois que a pessoa da equipe aprovou o texto exato.',
    inputSchema: {
      type: 'object',
      properties: {
        conversa,
        texto: {
          type: 'string',
          description:
            'O texto exato aprovado, como o paciente vai ler (até 1000 caracteres).',
        },
        retomar_ia: {
          type: 'boolean',
          description:
            'Devolve a conversa para a IA continuar (padrão: sim). Não: a conversa fica com a equipe.',
        },
      },
      required: ['conversa', 'texto'],
      additionalProperties: false,
    },
  },
] as const;

export type TeamToolName = (typeof TEAM_TOOLS)[number]['name'];
