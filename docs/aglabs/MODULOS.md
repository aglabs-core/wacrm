# Módulos por empresa

Agenda, Pedidos e os próximos módulos seguem um único padrão. Um módulo
**ligado** numa empresa aparece no menu e nas consultas do Tom. As ferramentas
do atendente são expostas conforme a integração de cada módulo:

| Onde | O que o módulo entrega |
|---|---|
| **Menu do CRM** (modo Assistente) | A aba do módulo (Agenda, Pedidos), a partir do papel **Agente**. |
| **Atendente da AG LABS** (Bia, Jasmim…) | As ferramentas já implementadas do módulo no servidor MCP do CRM (`/api/aglabs/mcp`). |
| **Tom** | Consultas diretas sobre o módulo ("agenda de hoje", "pedidos em produção"), respondidas pelo CRM, sem enviar os dados ao provedor de IA. |

O MCP oferece as ferramentas da Agenda e de Pedidos. No Hermes, cada módulo
tem o próprio plugin (`integrations/hermes/tomcrm-<módulo>`): instale os dos
módulos contratados no perfil do agente.

## O que liga um módulo

Duas chaves, as duas obrigatórias:

1. **Interruptor do servidor** (`TOMCRM_AGENDA_ENABLED=1`, `TOMCRM_ORDERS_ENABLED=1`), desligado por padrão. Tira o módulo de uma versão inteira sem mexer em concessões.
2. **Concessão da empresa** em `aglabs_account_modules` (migração 9022). Só a operação da AG LABS grava; o cliente (mesmo o dono) só lê. O cadastro público e o plano não concedem nada.

O código usa sempre `src/aglabs/modules/account-modules.ts`:

- `canUseModule(conta, módulo)`: telas e rotas com sessão (papel Agente ou acima, RLS).
- `accountModules(db, empresa)`: caminhos de servidor sem sessão (ferramentas do atendente, prompt), com a empresa já resolvida por fonte confiável (chave de API).

```sh
# Ligar, desligar ou listar (onde o CRM roda; não imprime segredos)
docker exec -i <app> node - < scripts/aglabs/modules.mjs --account <uuid> --enable agenda
docker exec -i <app> node - < scripts/aglabs/modules.mjs --account <uuid> --disable orders
```

## Criar um módulo novo

1. Acrescente a chave em `ACCOUNT_MODULES` e no `CHECK` de `aglabs_account_modules` (nova migração `9xxx_aglabs_`; nunca editar uma migração aplicada).
2. Tabelas do módulo: `account_id` com `ON DELETE CASCADE`, RLS por `is_account_member`, gravação só pelo servidor. Se guardar dado do cliente, inclua a tabela na checagem de `redeem_invitation` (o teste `redeem-invitation-migration.test.ts` acusa quando falta).
3. Tela: pasta própria em `src/aglabs/<módulo>/` e rota em `src/app/(dashboard)/`; o item do menu aparece só com `canUseModule`.
4. Atendente: ferramentas em `src/aglabs/attendant/` listadas pelo MCP só quando `accountModules` inclui o módulo. A empresa da chamada vem da chave; o cliente, da referência assinada da conversa. Nunca aceite `account_id` ou contato vindos do agente.
5. Tom: consultas fixas em `src/aglabs/<módulo>/tom.ts`, respondidas pelo CRM.
6. Documente em `docs/aglabs/<MÓDULO>.md` e atualize a tabela abaixo.

| Módulo | Chave | Interruptor | Documento |
|---|---|---|---|
| Agenda | `agenda` | `TOMCRM_AGENDA_ENABLED` | [AGENDA.md](./AGENDA.md) |
| Pedidos | `orders` | `TOMCRM_ORDERS_ENABLED` | [PEDIDOS.md](./PEDIDOS.md) |

## Implantar um cliente

1. **Agente** (se houver): montado e testado no Hermes a partir do template de atendimento.
2. **Empresa no CRM**: o contratante cria a conta (cadastro ou Google) ou a AG LABS cria e transfere a propriedade depois.
3. **Módulos**: `modules.mjs --enable …` e, para a Agenda, as profissionais e o expediente.
4. **Atendente**: `attendant-connect.mjs` liga o agente à empresa e emite a chave das ferramentas (`--new-tools-key`) para o perfil do Hermes ([ATENDENTE.md](./ATENDENTE.md)); no perfil, instale o plugin de cada módulo contratado ([integrations/hermes](../../integrations/hermes/README.md)).
5. **Equipe**: convites por link em Configurações → Equipe. **Administrador** gerencia equipe e configurações; **Agente** atende e usa os módulos; **Visualizador** só consulta.
6. **Validação** com contato autorizado antes de ligar o atendente para clientes reais.
