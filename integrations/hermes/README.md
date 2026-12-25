# Plugins do Tom CRM para o Hermes

Cada módulo do CRM tem um plugin que o perfil de atendimento do Hermes (Bia,
Jasmim…) instala para chamar as ferramentas daquele módulo:

| Plugin | Módulo | Toolset | Ferramentas |
|---|---|---|---|
| `tomcrm-agenda/` | Agenda | `tomcrm_agenda` | horários livres, marcar, remarcar, desmarcar, agendamentos do cliente |
| `tomcrm-pedidos/` | Pedidos | `tomcrm_pedidos` | registrar o pedido confirmado (itens, entrega, data, pagamento), pedidos do cliente, pedir alteração para a equipe conferir |

São clientes finos do servidor MCP do CRM (`/api/aglabs/mcp`): regras,
expediente, o cliente da conversa e o aviso à equipe ficam no CRM; o agente
nunca recebe chave do Google nem acesso ao banco. O CRM só serve as
ferramentas dos módulos ligados na empresa.

- Configuração no `.env` do perfil: `TOMCRM_MCP_URL` e `TOMCRM_MCP_KEY`
  (chave emitida por `scripts/aglabs/attendant-connect.mjs --new-tools-key`),
  a mesma para todos os plugins.
- No `config.yaml` do perfil: `plugins.enabled` inclui o plugin de cada
  módulo contratado e `platform_toolsets.api_server` os toolsets
  correspondentes (ex.: `[tomcrm_agenda, tomcrm_pedidos]`).
- `tools.json` e `plugin.yaml` precisam listar as mesmas ferramentas que o CRM
  serve; o teste `src/aglabs/attendant/hermes-plugin.test.ts` falha quando
  divergem.
- Falhas de rede não viram "indisponível" de primeira: a chamada é repetida
  até 3 vezes quando o pedido nem saiu da máquina (DNS, conexão recusada) e,
  nas ferramentas só de leitura, também em timeout e erro 5xx. Ferramentas que
  gravam (marcar, registrar pedido…) não repetem depois que a chamada pode ter
  chegado ao CRM, para não duplicar. Cada falha fica no log do perfil.
- Testes: `python3 -m unittest discover -s integrations/hermes/<plugin>`.

Instalação: copiar a pasta do plugin para `profiles/<perfil>/plugins/` e
reiniciar o gateway do perfil. Um módulo novo ganha o próprio plugin, no
mesmo formato (docs/aglabs/MODULOS.md).

- Na agenda, ferramentas que só leem ou repetem o mesmo status (confirmar,
  chegou) também repetem em timeout e erro 5xx. Marcar, remarcar e desmarcar
  não repetem depois que o pedido pode ter chegado ao CRM. Cada falha fica no
  log do perfil (`tomcrm_agenda ... attempt n/3 failed`).
- Datas sem agenda: `instrucoes/agenda-bloqueios.json` no perfil tira esses dias
  dos horários livres e recusa marcar neles. Sem o arquivo, nada muda.
- Testes do plugin: `python3 -m unittest discover -s integrations/hermes/tomcrm-agenda`.

## Assistente da equipe (`tomcrm-equipe/`)

Plugin para o perfil que conversa com a equipe da empresa (ex.: Bia
assistente da nutri Gabi, no Telegram), nunca com clientes. Usa uma chave
própria, de escopo `aglabs:team`, emitida por
`scripts/aglabs/team-assistant-key.mjs` (a do atendimento não serve, e uma
chave com os dois escopos é recusada).

- Lê a Agenda (`equipe_agenda`, `equipe_horarios_livres`) e as conversas
  (`equipe_pacientes`, `equipe_conversa`).
- `equipe_mensagem_paciente` envia uma mensagem a um paciente em nome do
  atendimento, em dois passos: `propor` e, só num turno seguinte (depois da
  confirmação da pessoa), `enviar`. O código vale 30 min e uma vez. Por padrão
  a conversa volta para o agente de atendimento, que continua quando o paciente
  responder. O CRM limita a 20 envios por hora por empresa e não repete o
  mesmo texto à mesma conversa em 10 min.
- `.env` do perfil: `TOMCRM_MCP_URL`, `TOMCRM_TEAM_KEY` e, opcional,
  `TOMCRM_BLOCKS_FILE` (o `agenda-bloqueios.json` do atendimento).
- Testes: `python3 -m unittest discover -s integrations/hermes/tomcrm-equipe`.
