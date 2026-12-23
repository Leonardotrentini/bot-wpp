# Disparo em massa: plano de ação

Status: APROVADO COM AJUSTES pelo supervisor (10 ajustes, todos aplicados). Implementado só em local, sem commit e sem produção. O texto abaixo já descreve o que foi feito.

Segunda rodada, também só em local: foto e vídeo, variações por IA, filtros de compra e orçamento, vendas por disparo e aquecimento do número.

## Objetivo

Uma aba **Disparos** no CRM: escolher o público por tags, listas importadas ou etapas do funil, escrever variações da mensagem, definir o ritmo e acompanhar o resultado (enviadas, entregues, lidas, responderam, saíram).

Limite honesto: o envio usa a Evolution (WhatsApp não oficial). Ritmo e variações reduzem o risco de bloqueio, mas não o eliminam. A tela não promete o contrário.

## Decisões

1. **Um disparo = um número.** O remetente é uma conta da empresa; o público são só os contatos dela. Vendedor usa a própria conta; o dono escolhe entre as contas do escopo. Só um disparo roda por número; os outros esperam.
2. **Público**: tags (qualquer/todas) + listas (`ImportBatch` não desfeita, via `ImportBatchItem`) + etapas do Kanban, somados; e tags a excluir. Sem duplicar telefone.
3. **Sempre fora do público**: arquivados, descadastrados (vale para a empresa toda, por telefone), grupos, números internos, contato sem telefone nem JID válido. **Fora por padrão, configurável**: quem recebeu disparo nos últimos N dias (7) e conversa com mensagem nas últimas N horas (24). Tudo é conferido de novo na hora de cada envio.
4. **Mensagem**: 1 a 10 variações, com `{nome}`, `{primeiro_nome}` e sorteio `{oi|olá}`. As variações são distribuídas em rodízio embaralhado. Pode levar uma foto (até 5 MB) ou um vídeo (até 16 MB); o texto vira legenda, com até 1024 caracteres.
5. **Ritmo**: intervalo sorteado entre mínimo e máximo, pausa longa a cada X mensagens, limite diário por número, horário e dias da semana (America/Sao_Paulo).
   - Seguro (padrão): 60 a 180 s, pausa de 10 a 20 min a cada 20, 50 por dia
   - Moderado: 40 a 120 s, pausa de 8 a 15 min a cada 25, 120 por dia
   - Rápido: 25 a 60 s, pausa de 5 a 10 min a cada 30, 200 por dia
   - Travas no servidor: mínimo de 20 s e máximo de 300 por dia por número. O limite soma todos os disparos do número no dia.
   - São regras práticas, não números publicados pelo WhatsApp.
6. **Indicador de risco** na tela, com o motivo de cada ponto: % de contatos que nunca falaram com a loja, poucas variações, intervalo curto, volume diário, link no texto, falta de instrução de saída.
7. **Descadastro**: resposta que seja só SAIR, PARAR, STOP, DESCADASTRAR ou "não quero receber" (texto inteiro, normalizado), de quem já recebeu um disparo, sem prazo. Grava em `CrmDisparoDescadastro` (vale para a empresa toda), cancela envios automáticos pendentes da conversa e não aciona fluxo nem IA. Pode ser incluído à mão e desfeito na tela, em "Não enviar".

8. **Compras e orçamentos no público**: comprou nos últimos N dias, comprou e parou há mais de N dias, nunca comprou, recebeu orçamento e não fechou. Refinam a seleção; sozinhos, valem para todos os contatos do número. São conferidos de novo na hora do envio.
9. **Vendas por disparo**: venda ou orçamento registrado no CRM até 7 dias depois do envio conta para o último disparo que a pessoa recebeu. Cada um conta uma vez só. É uma associação por data, não prova de que a venda veio do disparo.
10. **Aquecimento** (opcional): limite do dia de 20, 30, 45, 70, 100, 150 e 220 conforme os dias de uso do número nas últimas duas semanas, sem passar do limite escolhido.
11. **Variações por IA**: usa a chave da própria empresa (Agentes, "Chaves de IA desta empresa") e respeita o teto mensal. Sugestão que muda números, links, nome ou a saída é descartada. A pessoa revisa antes de usar.

12. **Liberação por empresa**: em teste, só a Vesto vê e usa a aba. `DISPAROS_ORG_IDS` no backend aceita ids separados por vírgula, ou `todas`.

## Alinhamento com o gerador de orçamento

O orçamento em PDF e o registrado à mão gravam no mesmo histórico (`saveContactQuote`, atividade `quote_saved`), e a venda em `purchase_confirmed`. O disparo só lê esses registros, então as duas funções não dependem uma da outra e podem ser publicadas em qualquer ordem. Nos arquivos em comum, cada uma mexe em pontos diferentes.

## Dados (migração só com acréscimos)

- `CrmDisparo`: organizationId, userId (número), criadoPorId, nome, travaUserId (único: garante um disparo por número), status (agendado | rodando | pausado | concluido | cancelado), motivoPausa, publico Json, mensagens Json, ritmo Json, agendadoPara, proximoEnvioEm, enviadosNoBloco, falhasSeguidas, datas.
- `CrmDisparoDestino`: disparoId, userId, contactId (SetNull), nome, telefone, ordem, variante, corpo, status (pendente | enviando | enviado | falhou | pulado), motivo, providerMessageId, conversationId, enviadoEm, respondidoEm, saiuEm. Único por (disparoId, chave), em que `chave` identifica a pessoa.
- `CrmDisparoDescadastro`: organizationId, chave, lidJid, nome, origem. Único por (organizationId, chave).
- `CrmDisparoMidia`: a foto ou o vídeo, guardado uma vez por disparo e não por conversa.
- `CrmConversation.disparoEm`.
- Migração: `20261223180000_disparos`. Precisa ser aplicada antes de publicar o backend.

## Motor de envio (`lib/disparos.js`)

- Tick próprio de 5 s, com trava de reentrância, fora da cadeia de 30 s do agendador.
- **Reserva atômica**: `updateMany` no disparo com `proximoEnvioEm <= agora` já grava o próximo horário; depois `pendente → enviando` no destino. Dois processos durante um deploy não enviam em dobro.
- **Queda no meio**: `enviando` há mais de 5 min vira `falhou` com motivo "envio incerto". Nunca reenvia sozinho.
- Envio pela mesma fila por conta (`enqueueUserSend`), com `sendText` e `confirmEvolutionDelivery`.
- Contato sem conversa: confere antes se o número tem WhatsApp. Sem WhatsApp = pulado, não conta como falha.
- WhatsApp desconectado ou 3 falhas seguidas: pausa sozinho e mostra o motivo.

## Efeitos colaterais que precisam ser evitados

1. **Fluxos "sem resposta"**: `noReplyCandidateWhere` aceita `noReplySinceAt = null` com `lastMessageAt` antigo; um disparo acionaria follow-up para a lista toda. Solução: não mexer em `noReplySinceAt`, marcar `disparoEm` e excluir essas conversas do fallback; resposta do lead limpa a marca.
2. **Eco do WhatsApp lido como humano**: `server.js` chamaria `onHumanOutboundMessage` (pausa agente, põe tag ATENDIMENTO HUMANO). Solução: mensagem gravada com `source = "flow"` e `sentBySource = "campanha"`, mais registro em memória dos envios recentes para o eco que chega antes da gravação.
3. **Conversa resolvida** continua resolvida; só a resposta do lead reabre.
4. **Mesclagem e troca de vendedor**: mesclar preserva o descadastro e reaponta os destinos; trocar de vendedor faz os pendentes serem pulados.

Mantido de propósito: quem responde segue o atendimento normal (fluxos, agente, SDR).

## API (`routes/crmDisparos.js`, em `/api/crm/disparos`)

`GET /opcoes`, `POST /previa` (contagem, exclusões por motivo, amostras, risco, duração), `GET /`, `POST /`, `GET /:id`, `GET /:id/destinos`, `GET /:id/midia`, `POST /variacoes`, `POST /:id/pausar|retomar|cancelar`, `GET /descadastros`, `POST /descadastros`, `DELETE /descadastros/:id`.
Escopo igual ao dos orçamentos (`scopeWhere`, `canMutate`).

## Tela (`pages/dashboard/Disparos.jsx`)

- Painel: disparos com progresso, taxa de resposta, próximo envio e botões de pausar, retomar e cancelar.
- Novo disparo em 4 passos: público, mensagem, ritmo, revisão. Revisão mostra total, exclusões, risco, prévia e previsão de término, com confirmação antes de iniciar.
- Detalhe: funil do disparo, resultado por variação, lista de destinos com link para a conversa.

## Testes (nenhuma mensagem real)

- Banco Postgres descartável e uma Evolution falsa em localhost.
- `scripts/_test-disparos.js`: público e exclusões, escopo entre empresas, sorteio, janela e limite diário, reserva dupla, queda no meio, pausa automática, descadastro, resposta, fluxo "sem resposta" não dispara, eco não pausa agente, mesclagem.
- Conferência visual da aba, desktop e celular.

## Fora desta versão

Vários números no mesmo disparo, API oficial da Meta, publicação em produção.
