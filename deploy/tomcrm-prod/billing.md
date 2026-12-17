# Tom CRM em instância única

O proprietário inicia ou cancela a assinatura pública de R$ 149 por mês por empresa em /plano. O plano inclui um número e até três pessoas. A empresa conecta seu provedor de IA e paga as tarifas da Meta. A autorização do cartão sozinha não libera IA. O servidor busca a assinatura, a fatura e o pagamento no Mercado Pago e verifica a moeda, o valor e o vínculo da empresa. O CRM básico continua disponível após o fim do ciclo.

## Contratos diretos

Somente a operação AG LABS define as modalidades em billing.env (root, 0600). Cada variável aceita uma lista de UUIDs de accounts.id separados por vírgula. Use apenas uma modalidade por empresa.

- TOM_BILLING_LEGACY preserva empresas anteriores ao lançamento até confirmação do responsável.
- TOM_BILLING_INTERNAL identifica contas internas de teste.
- TOM_BILLING_CUSTOM identifica agentes personalizados gerenciados pela AG LABS.
- TOM_BILLING_RAG identifica a implantação assistida com base de conhecimento, configuração e suporte da AG LABS.

Nos dois contratos gerenciados, implantação e mensalidade são negociadas individualmente e cobradas pela AG LABS fora da assinatura pública. Não há criação de cobrança ao classificar a empresa. A classificação também não configura o agente nem cancela uma assinatura anterior.

Após indicação explícita, confira o UUID da empresa e a ausência de contrato público aberto na tabela contracts. Se houver, primeiro coordene o cancelamento e confirme o encerramento da recorrência no provedor para evitar cobrança dupla. Faça backup protegido, mova o UUID entre as listas, valide com docker compose config -q e recrie apenas app com docker compose up -d --no-deps app. Confira o acesso e a ausência de checkout em /plano. Para reverter, restaure a classificação anterior.

## Operação

Build com NEXT_PUBLIC_TOM_BILLING=1. O arquivo billing.env contém TOM_BILLING_DB=/billing/tom.sqlite, TOM_MP_APP_ID, TOM_MP_TOKEN, TOM_MP_SECRET e TOM_BILLING_JOB aleatório. Use volume persistente billing com proprietário igual ao usuário do contêiner e modo 0700. Não compartilhar entre réplicas. Fazer backup SQLite online diário incluindo os registros do WAL e testar restauração antes de migrar. Não apagar os dados ao reverter uma release.

Configure Planos e assinaturas e Pagamentos em https://crm.aglabs.ia.br/api/aglabs/billing/webhook. A cada cinco minutos execute billing-job.sh no host. Verifique falhas no cron e reconcilie eventos ausentes antes de liberar acesso manual. Se a criação ficar em starting por 24 h, conferir a referência externa no Mercado Pago antes de qualquer nova tentativa.