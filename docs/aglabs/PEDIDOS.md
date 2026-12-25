# Pedidos no Tom CRM

## O que este módulo entrega

Fila de pedidos por etapa, histórico de hoje, detalhe e navegação pedido ↔ conversa, no tema do CRM.

Os pedidos têm duas origens, que não se misturam (migração 9038, coluna `origin`):

| Origem | Quem grava | No painel |
|---|---|---|
| **Tom CRM** (`crm`, padrão para clientes novos) | A equipe, em **Novo pedido**, e o atendente da AG LABS pela ferramenta `pedidos_registrar`. Referências `P-0001`, `P-0002`… por empresa. | Editar, mudar de etapa e **Avançar** para a etapa seguinte (Novo → Em produção → Pronto → Saiu para entrega → Concluído; retirada pula Saiu para entrega). |
| **Sistema externo** (`external`) | Um conector interno, pelas RPCs de projeção (contrato abaixo). | Consulta apenas. |

- Pedido registrado pelo atendente entra como **Novo**, marcado "Registrado pelo atendimento com IA", e avisa a equipe no sino (aviso `order_created`).
- O atendente também consulta a etapa dos pedidos do cliente da conversa (`pedidos_do_cliente`). Ele não muda etapa nem cancela: isso fica com a equipe.

### Dados do pedido (migração 9040)

Genérico para qualquer comércio (padaria, restaurante, floricultura, loja, serviços):

- **Itens**: quantidade, descrição, valor unitário (opcional) e observação do item. Com todos os itens com preço, o total é a soma mais a taxa de entrega; senão, a equipe ou o agente informa o total.
- **Entrega ou retirada**, com **data** e **horário** (texto livre: "14:00", "manhã", "14h às 16h"), **endereço** e **taxa** na entrega.
- **Pagamento**: Pix, cartão, dinheiro ou outro, e se já foi pago. É informação opcional, não é etapa e não bloqueia o fluxo; integração de pagamento depende do agente contratado.
- **Observações** e **motivo do cancelamento**.
- **Histórico** (`aglabs_order_events`): criado, cada etapa, edições e alterações, com quem fez.

### Fila

- O card inteiro abre o pedido; embaixo ficam só a ação da etapa e a impressão. Cards da mesma altura, nome e resumo cortados com reticências.
- **Uma cor por etapa**, a mesma na faixa do card, no selo e no botão: Novo violeta, Em produção laranja, Pronto verde, Saiu para entrega ciano, Concluído cinza, Cancelado vermelho. Alteração pendente é âmbar e vem antes da etapa. Testadas nos temas claro e escuro.
- O botão diz o que fazer: Aceitar pedido (já manda para produção), Marcar como pronto, Saiu para entrega / Confirmar retirada, Confirmar entrega. Mudar a etapa nunca reescreve os outros dados.
- Pedidos agendados para depois de hoje vão para o fim da fila. Busca por nome ou número (`p12` = `P-0012`) em todas as etapas.

### Alteração pedida pelo cliente

1. O cliente pede ao atendente para mudar um pedido aberto. O agente usa `pedidos_solicitar_alteracao` com a descrição e, quando houver, os novos dados (entrega ou retirada, data, horário, endereço, observações). Mudanças de itens ficam só na descrição.
2. A equipe recebe o aviso `order_change_requested`; o card fica âmbar com **Conferir alteração**.
3. No pedido, a equipe vê o que muda (antes → depois) e decide:
   - **Aprovar alteração**: os novos dados entram no pedido.
   - **Não aprovar**: o agente pausa na conversa, ela fica com quem decidiu, e a pessoa combina outra opção com o cliente. A retomada automática das Transferências devolve a conversa ao agente depois.
4. Uma alteração pendente por pedido; um novo pedido de alteração substitui o anterior. Pedido concluído ou cancelado não aceita alteração (o agente passa para a equipe).

### Folha do pedido

`/imprimir/pedido/<id>`, pelo ícone de impressora no card e no pedido. A4 (com comprovante de recebimento para assinatura) ou cupom de 80 mm para impressora térmica. Sempre em tema claro. Alteração pendente aparece em destaque para não produzir o pedido antigo.
- Duas pessoas editando o mesmo pedido: a segunda recebe "alterado por outra pessoa, recarregue" (revisão do pedido).
- Os stickers amarelo e verde (equipe chamada / atendendo) vêm da projeção externa. Para pedidos do Tom CRM, a transferência é a do atendimento (sino e botão Assumir/Retomar da conversa).

O Tom consulta os pedidos sem enviá-los ao provedor de IA e sem criar ações. Exemplos: `Quantos pedidos tivemos hoje?`, `Pedidos desta semana`, `O pedido da Aline é para entrega?`, `Quais pedidos estão em produção?`, `/pedido P-0001` e `Pedidos desta conversa` (com uma conversa aberta). Na resposta entram a etapa, a data combinada e se há alteração para conferir. As contagens verificam o total de registros no banco; se a resposta estiver limitada, o Tom avisa que a consulta está incompleta.

## Habilitar e desabilitar

- `TOMCRM_ORDERS_ENABLED=1` é um interruptor de servidor, lido no runtime, desligado por padrão. Não é `NEXT_PUBLIC_` e não provisiona ninguém. Propague à configuração do processo web e reinicie o processo ao mudar a variável.
- `aglabs_account_modules(account_id, module_key='orders')` é a concessão da empresa. Deve ser alterada apenas pela operação interna, por ID da empresa validado. Cadastro, plano de IA e administradores do cliente não concedem esse acesso automaticamente. A concessão também é exigida pelo banco em leituras diretas.
- A partir de `agent`, após login no CRM. `viewer`, empresas sem concessão e visitantes não têm acesso. A tela e o detalhe não têm cache compartilhado. A fila em primeiro plano atualiza a cada 30–35 s e também tem Atualizar. Telas já abertas podem manter o último conteúdo até a próxima requisição; revogação não apaga dados já visualizados.
- O interruptor de app sozinho apenas retira a UI e a consulta no Tom. Para suspender uma empresa no banco, pare a importação dela e revogue a sua concessão. Isso fecha tanto a Data API quanto os avisos de transferência para a empresa sem apagar o histórico. Uma reativação deve vir depois de reconciliar o estado no integrador.

```sql
-- Operação interna após validar o ID e a janela do cliente.
INSERT INTO public.aglabs_account_modules (account_id, module_key)
VALUES ('<uuid-da-empresa>'::uuid, 'orders') ON CONFLICT DO NOTHING;

-- Rollback pontual; não apagar tabelas nem dados.
DELETE FROM public.aglabs_account_modules
WHERE account_id = '<uuid-da-empresa>'::uuid AND module_key = 'orders';
```

## Contrato de um sistema externo

Só para empresas que já têm um sistema de pedidos próprio. Nesse caso o CRM guarda uma projeção, não o sistema oficial de pedidos, e os pedidos importados não podem ser alterados no painel. **Não há webhook público de ingestão**. O próximo conector deve autenticar a fonte usando credencial própria, com empresa e canal fixados na configuração do lado servidor, sem dar a serviço externo a chave global do Supabase. O componente interno é que chama as RPCs de ingestão. Nunca confiar em `account_id`, destinatário ou conversa informados por um chamador público.

| RPC interna | Identidade / ordenação | Comportamento |
| --- | --- | --- |
| `aglabs_apply_order_snapshot` | `account_id` + `reference`; revisão crescente por pedido | Recebe o estado completo. `true` aplicou; `false` duplicado/atrasado. Referência estável: 3–64 caracteres `A–Z`, `0–9`, `_`, `-`. Uma empresa não herda referências de outra. |
| `aglabs_apply_order_handoff` | `account_id` + `conversation_id`; revisão crescente **por conversa, inclusive entre chamados**; UUID `request_id` estável e não reutilizável | `called` exige o operador elegível e produz o aviso na mesma transação. `claimed` fica verde; `closed` retira o sticker da fila, preserva o aviso e não pode voltar a `called` para o mesmo chamado. Um novo chamado usa outro UUID. Duplicatas e eventos atrasados não sobrescrevem revisões novas. |

- O conector é responsável por verificar a empresa e o canal selecionados e resolver a associação a uma conversa exata no CRM. Não adivinhar pelo nome do cliente ou pela última conversa. Pedido sem vínculo chega com `conversation_id = NULL`; vincule numa nova revisão quando a associação for conhecida. O banco não aceita vínculo entre empresas. Excluir uma conversa desvincula o pedido e remove os estados de atendimento do fio.
- Enviar somente o resumo operacional. Não copiar histórico de mensagens, cartão, endereço, telefone, documento, credenciais ou conteúdo integral de notas. Nome de exibição, resumo, entrega/retirada e valor são opcionais. Nesta versão, valor é em centavos de BRL, `amount_cents` e `currency` vêm juntos. Se nenhum valor confiável estiver disponível, deixe ambos nulos. Defina a política de retenção e descarte com o cliente antes de importar dados pessoais.
- Etapas: `recebido`, `pagamento_pendente`, `confirmado`, `em_producao`, `pronto`, `saiu_para_entrega`, `concluido`, `cancelado`. Ordem sem etapa mapeada é erro do conector, não deve aparecer como pedido novo. `placed_at`, `source_updated_at` e `finalized_at` são instantes com fuso; `finalized_at` é obrigatório apenas para estados terminais e define a entrada no histórico São Paulo. Revisões são inteiros de 1 a `9007199254740991`, não são relógio da máquina. Não recomputar a revisão nem o UUID numa retentativa.
- Envie um evento por transação; retentativas do mesmo chamado são serializadas no banco. Um evento `called` notifica um único destinatário. A lista de pessoal elegível e a regra de encaminhamento são do conector interno. Se a origem ou a resolução estiver indisponível, não mandar para outra empresa nem inventar um verde: reter o evento, repetir com o mesmo identificador, e alertar a operação. Monitorar atraso da última importação, erros por código e fila de reprocessamento sem colocar PII nos logs. A tela não acompanha o estado da Jasmim por conta própria.

## Checklist de publicação

1. Validar a versão completa do app, incluindo as correções já implantadas que ainda aguardam merge. Gate: CI do GitHub verde; replay limpo das migrações e pgTAP. Conferir o plano da migração e se nenhuma das versões dessa entrega está registrada por aplicação fora do fluxo.
2. Conferir a versão do Postgres no destino e a política de backup/restauração. A migração 9025 cria uma restrição de unicidade em `conversations`; ela precisa de lock breve e tem `lock_timeout`. Não aumentar o timeout nem repetir durante tráfego se houver disputa: verificar sessão/volume, testar em réplica adequada e programar janela. As migrações não fazem backfill de empresas nem importam dados.
3. Aplicar as migrações primeiro, com o app atual e o módulo desligado, conforme `FLUXO.md` (`--include-all` apenas depois de conferir a lista esperada). Publicar a imagem validada ainda com a flag desligada. Conferir login, caixa de entrada, atribuição normal, ausência de Pedidos, aprovação de convites e saúde do worker; não reconectar WhatsApp.
4. Só em rodada separada: homologar o adaptador específico, concessão de uma empresa de teste e os sinais de atraso/replay. No primeiro cliente, alinhar janela e validar com contato autorizado. Não misturar liberação da UI com integração ou mudança de agente.
5. Se algo falhar, parar importação, revogar a concessão das empresas afetadas, desligar a flag e, se necessário, reverter só a imagem do app. Manter migrações/tabelas até definir recuperação; nunca descartar a projeção como parte do rollback de imagem.

Para repetir o banco em uma instalação descartável: `supabase db reset --local --no-seed` e `supabase test db --local supabase/tests`. A suíte usa somente empresas fictícias.
