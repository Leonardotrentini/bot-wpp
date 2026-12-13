# Fase 0: inventário de capacidades do SDR Vesto v2

**Data:** 13/12/2026 · **Branch lida:** `feat/scanner-escrita-todas-contas` (HEAD `80ab253`)
**Status:** aguardando aprovação. Nenhum código foi alterado.

Esta tabela é o **checklist de paridade** do projeto "Construtor de Agentes IA". A coluna "Seção do editor" é a **proposta** de onde cada item vai ser configurado no painel do agente genérico (numeração das 18 seções do pedido). Ela será confirmada na entrega final como "onde configurar no painel".

Caminhos relativos a `whatsapp-saas/backend/src/lib/`, salvo indicação.

## Legenda

**Hoje**
- **Painel**: chave editável no painel do SDR (`crmAiSdrSettings`, versionada em `CrmAiSdrConfigVersion`).
- **Env**: variável de ambiente no Railway.
- **Fixo**: constante ou regra no código.
- **Banco/conversa**: estado por conversa (`CrmAiSdrState`).

**Destino**
- **G (capacidade genérica)**: vira configuração do agente genérico.
- **M (melhorar no genérico)**: existe no SDR, mas o genérico deve fazer melhor (ou não existe e é pedido).
- **V (específico da Vesto)**: fica só no SDR e não é replicado.

---

## A. Ativação, escopo e modo

| # | O que faz | Onde está (arquivo · função) | Hoje | Destino | Seção do editor |
|---|---|---|---|---|---|
| 1 | Kill switch global do SDR (padrão desligado) | `crmAiSdrConfig` · `isSdrGloballyEnabled` | Env `AI_SDR_ENABLED` | **G**: status Desligado/Rascunho/Auto no banco, sem env | 1 |
| 2 | Modo global rascunho/auto (padrão rascunho) | `crmAiSdrConfig` · `getSdrMode` | Env `AI_SDR_MODE` | **G** | 1 |
| 3 | Só atua no `userId` da Vesto e confere se o WhatsApp da conta termina no número da instância | `crmAiSdrVesto` · `isSdrCandidate`, `crmAiSdrConfig` · `isVestoOfficialUser` | Env `AI_SDR_USER_ID`, `AI_SDR_INSTANCE_PHONE` + id fixo | **M**: escopo por agente (contas/instâncias da empresa escolhidas no painel), sempre dentro da própria empresa | 1 |
| 4 | Só liga se houver `ANTHROPIC_API_KEY` no ambiente | `crmAiAnthropic` · `anthropicConfigured` | Env | **M**: chave Anthropic e OpenAI **da empresa**, sem fallback para o ambiente; sem chave o agente não liga e o painel mostra o motivo | 1 / 2 |
| 5 | Cutover: só atua em conversas criadas depois de uma data | `crmAiSdrConfig` · `getSdrCutoverAfter`, `conversationIsPostCutover` | Env `AI_SDR_CUTOVER_AFTER` | **G** | 1 |
| 6 | Telefones bloqueados (nunca atuar) = lista do env + lista do painel | `crmAiSdrConfig` · `blockedPhones`, `phoneMatchesBlocked` | Env `AI_SDR_BLOCKED_PHONES` + Painel `onde.telefonesBloqueados` | **G** | 1 |
| 7 | Ignora grupos, broadcast e newsletter | `crmAiSdrConfig` · `isGroupOrBroadcast` | Fixo | **G** (sempre ligado) | 11 |
| 8 | Modo piloto: "só responder estes números" | Não existe no SDR (só os números de teste do fallback, #58) | — | **M** (novo): allowlist de teste | 1 |
| 9 | Modo por conversa: `modeOverride` auto/rascunho, "Aceitar e continuar", IA ativa permanente (`autoContinueUntil`) | `crmAiSdrConfig` · `resolveEffectiveSdrMode`; `crmAiSdrVesto` · `enableAutoContinue`, `extendAutoContinueIfActive`, `clearAutoContinue`, `setConversationSdrMode` | Banco/conversa + Env `AI_SDR_AUTO_CONTINUE_MS` (0 = permanente) | **G** | 18 |
| 10 | Liga/desliga o agente na conversa e espelha no botão "IA ativa" (`aiEnabled`, `assignedTo`) | `crmAiSdrVesto` · `setConversationSdrEnabled`, `syncConversationAiFlag` | Banco/conversa | **G** | 18 |
| 11 | "Voltar para o agente": tira ATENDIMENTO HUMANO, reativa e responde a última mensagem do lead se estiver pendente (só naquela conversa, nunca em lote) | `crmAiSdrVesto` · `releaseSdrForConversation` | Fixo | **G** | 18 |
| 12 | "Assumir": aplica ATENDIMENTO HUMANO, desliga e cancela follow-ups | `crmAiSdrVesto` · `holdSdrForConversation` | Fixo | **G** | 18 |
| 13 | Badge de estado na conversa (ligado / FU bloqueado / motivo) | `crmAiSdrFollowUp` · `sdrBlockInfo` | Fixo | **G** | 18 |

## B. Recepção, debounce e fila

| # | O que faz | Onde está | Hoje | Destino | Seção |
|---|---|---|---|---|---|
| 14 | Ignora mensagens nossas, de fluxo, de IA e de importação | `crmAiSdrVesto` · `maybeReplyWithSdr` | Fixo | **G** | — (sempre) |
| 15 | Debounce de 15–20 s (aleatório) para juntar mensagens picadas; reconfere antes de gerar | `crmAiSdrConfig` · `debounceMs`; `crmAiSdrVesto` · `armBurst`, `materializeSdrDelivery` | Painel `formato.debounceMinSeg/MaxSeg` (padrão env `AI_SDR_DEBOUNCE_MIN/MAX_MS`) | **G** | 3 |
| 16 | No máximo 1 resposta reativa pendente por conversa + 1 execução por vez (travas em memória) | `crmAiSdrVesto` · `withQueueLock`, `runningExec` | Fixo | **G** | — (motor) |
| 17 | Se o lead escreveu durante a geração, descarta a resposta e gera de novo com o histórico atual | `crmAiSdrVesto` · `materializeSdrDelivery` (`descartada_msg_nova`) | Fixo | **G** | — (motor) |
| 18 | Mensagem que chega durante o envio dos balões ganha resposta própria (`coveredUntil`) | `crmAiSdrVesto` · `lastInboundAlreadyAnswered`, `ensurePendingReactive` | Fixo | **G** | — (motor) |
| 19 | Nunca envia resposta velha: mais de 30 min na fila é cancelada | `crmAiSdrVesto` · `REACTIVE_MAX_LATE_MS` | Fixo | **G** | — (motor) |
| 20 | Resposta a lead sai 24 h por dia (a janela de silêncio vale só para proativo) | `crmAiSdrConfig` · `isWithinActiveSendWindow` | Env `AI_SDR_ACTIVE_WINDOW_START/END` (0–24) | **G** (opção "responder fora do horário: sim/não") | 7 |
| 21 | Unificação @lid: espera até 90 s, junta com a conversa do número; se parecer a mesma pessoa e não unificar, não responde e avisa o Leo (1 vez) | `crmAiSdrIdentity` · `resolveSdrConversation`, `findProbableTwin`; `crmAiSdrVesto` · `notifyLidTwin`, `LID_TWIN_HOLD_MS` | Fixo | **G** (aviso vai para o responsável configurado) | — (motor) / 9 |
| 22 | Aplica tag RESPONDEU na 1ª resposta do lead | `crmAiSdrVesto` · `maybeReplyWithSdr` | Fixo | **G** (opcional: "tag na 1ª resposta") | 4 |
| 23 | Rascunho pendente é marcado como superado quando chega mensagem nova | `crmAiSdrVesto` · `maybeReplyWithSdr` | Fixo | **G** | — (motor) |
| 24 | Recuperação após reconexão do WhatsApp: responde até 5 conversas novas com mensagens de até 6 h e avisa o Leo com a lista | `crmAiSdrRecovery` · `postProcessRecoveredMessages`, `runVestoBootRecovery` | Env `AI_SDR_RECOVERY_ENABLED/MAX_AUTO/MAX_AGE_MS` | **G** | 11 |

## C. Contexto e prompt

| # | O que faz | Onde está | Hoje | Destino | Seção |
|---|---|---|---|---|---|
| 25 | System prompt em 2 blocos com cache (instruções fixas + base de conhecimento) | `crmAiSdrVesto` · `composeSdrReply` | Painel `prompt.instrucoes`, `prompt.conhecimento` | **G** (blocos: fixas + base gerada + blocos das seções; prévia do prompt final) | 3 |
| 26 | Variáveis preenchidas a cada resposta (etapa, tags, ficha, faturamento, horários, variante, follow-up) | `crmAiSdrSettings` · `renderInstructions`, `promptVars` | Painel + fixo | **G** (variáveis genéricas: etapa, estágio do agente, tags, ficha, ofertas, horário da equipe) | 3 |
| 27 | Ficha do lead no prompt: nome do WhatsApp (só se for nome de pessoa), campos salvos, últimas notas e a regra "nunca pergunte o que já está aqui" | `crmAiSdrVesto` · `composeSdrReply` (`leadSheet`) | Fixo | **G** | 16 (ficha) |
| 28 | Histórico das últimas N mensagens (40), cada uma cortada em 2000 caracteres; junta papéis repetidos | `crmAiSdrVesto` · `buildSdrMessages` | Painel `cerebro.contexto` | **G** | 2 |
| 29 | Frases prontas de anúncio entram como "mensagem automática, o lead não escreveu" e não contam como resposta | `crmAiSdrSettings` · `isAdPhrase`; usado em `buildSdrMessages`, `fuHoldFor24hLimit`, `leadHasRealReply`, `detectOpeningPhase` | Painel `cadencia.frasesAnuncio` | **G** | 6 |
| 30 | Transcreve até 4 áudios por resposta no histórico | `crmAiSdrVesto` · `buildSdrMessages` → `crmAiAudio` · `textForAgentMessage` | Env `OPENAI_API_KEY`, `OPENAI_TRANSCRIBE_MODEL` (padrão `whisper-1` aqui e `gpt-4o-mini-transcribe` na ferramenta) | **M**: chave OpenAI da empresa, modelo padrão `gpt-4o-mini-transcribe`, limite por conversa/dia | 12 |
| 31 | Lê as 3 últimas imagens do lead (cache por mensagem, até 5 MB, até 50/dia) | `crmAiSdrVesto` · `ensureVisionOnRecentImages` → `leadImageVision` · `analyzeLeadImage` | Env `OPENAI_VISION_MODEL` (gpt-4o-mini), chave da org ou env; só org Vesto | **M**: genérico (descrever imagem/produto/comprovante), chave da empresa, limite configurável, custo registrado (hoje não registra) | 12 |
| 32 | Detecta print do Instagram na imagem, salva o @ e roda a avaliação do perfil | `leadImageVision`, `mcpInstagramEval` | Env `META_IG_TOKEN`, `IG_TOOL_ALLOWED_ORG_ID` | **V** | — |
| 33 | Base de conhecimento em markdown com versões próprias (`CrmAiSdrKbVersion`) | `crmAiSdrSettings` · `knowledgeText`; rota `PUT /sdr/knowledge` | Painel + arquivo `config/sdr-vesto.md` | **G** (base estruturada: produtos, regras, ofertas, FAQ, objeções, texto, PDF) | 5 |
| 34 | Bloco de TOM | `crmAiSdrSettings` · `DEFAULT_TOM` | Painel `prompt.tom` | **G** | 3 |

## D. Cérebro (modelo)

| # | O que faz | Onde está | Hoje | Destino | Seção |
|---|---|---|---|---|---|
| 35 | Modelo principal e modelo reserva (troca em erro 404/529/overloaded); reserva não pode ser igual ao principal | `crmAiAnthropic` · `callSdrModel` | Painel `cerebro.modelo/modeloReserva` (padrão env `AI_SDR_MODEL`/`AI_SDR_FALLBACK_MODEL`) | **G** (lista: Opus 5.5, Sonnet 5.5, Haiku 5.5, gpt-4o-mini…; provedor Anthropic/OpenAI) | 2 |
| 36 | Esforço e máximo de tokens da resposta e do follow-up | `crmAiSdrVesto` · `composeSdrReply` | Painel `cerebro.esforco/tokens/esforcoFu/tokensFu` | **G** | 2 |
| 37 | Timeout de 90 s por chamada | `crmAiAnthropic` · `TIMEOUT_MS` | Env `AI_SDR_TIMEOUT_MS` | **G** | 2 |
| 38 | Resposta vazia: 1 nova tentativa com esforço baixo e mais tokens | `crmAiSdrVesto` · `composeSdrReply` | Fixo | **G** | — (motor) |
| 39 | Loop de ferramentas: até 5 rodadas, empurrão "escreva a mensagem final", última rodada sem ferramentas, 2 tentativas só-texto | `crmAiSdrVesto` · `composeSdrReply` (`MAX_TOOL_ROUNDS`) | Fixo | **G** | — (motor) |
| 40 | Custo estimado por chamada (inclui cache) | `crmAiAnthropic` · `estimateCostUsd` | Fixo (tabela só com Opus e Sonnet; outros modelos custam como Sonnet) | **M**: tabela completa (Haiku, Fable, OpenAI), tokens de entrada/saída/cache registrados por evento e por empresa | 2 / 14 |
| 41 | Modelo barato para tarefas internas | Não existe (extração de faturamento e pacote manual usam o modelo reserva do env, sem reserva própria) | — | **M** (novo) | 2 |

## E. Saída e balões

| # | O que faz | Onde está | Hoje | Destino | Seção |
|---|---|---|---|---|---|
| 42 | Divide a resposta em balões (linha em branco, `---`, `\|\|\|`), máximo de balões | `crmAiSdrVesto` · `splitBalloons` | Painel `formato.maxBaloes` (3) | **G** | 3 |
| 43 | No follow-up: máximo de balões e de linhas sem cortar texto (excedente é juntado) | `crmAiSdrVesto` · `splitBalloons` | Painel `formato.maxBaloesFu` (1), `formato.maxLinhasFu` (2) | **G** | 7 |
| 44 | Intervalo de "digitação" entre balões (2–4 s) | `crmAiSdrConfig` · `randomActiveTypingGapMs` | Painel `formato.intervaloMinSeg/MaxSeg` | **G** | 3 |
| 45 | Envio em burst atômico (todos os balões ou nenhum) | `mcpScheduledSend` · `sendCrmTextBurst`, `assessOutboundBurstGate` | Fixo | **G** | — (motor) |
| 46 | Trava final antes do envio: abertura nunca sai em conversa com histórico; reforço no máximo 1 vez | `crmAiSdrIdentity` · `openingGuard` | Fixo + textos do painel | **G** (abertura só em conversa nova) | 6 |
| 47 | Máximo de 1 emoji por bloco | Prompt (`DEFAULT_TOM`) | Painel | **G** (opção de uso de emoji) | 3 |

## F. Abertura

| # | O que faz | Onde está | Hoje | Destino | Seção |
|---|---|---|---|---|---|
| 48 | Abertura fixa em fases, sem LLM: 01+02 → reforço do @ → 03 + pergunta 1 → LLM assume | `crmAiSdrOpening` · `detectOpeningPhase`, `buildOpeningReply` | Painel `mensagens.msg01/msg02/msg03/pergunta1/reforco*` | **V** (o roteiro) / **G**: abertura fixa configurável (1..N balões) antes do modelo assumir | 6 |
| 49 | Balão de resposta rápida quando a 1ª mensagem do lead é uma pergunta | `crmAiSdrOpening` · `firstMessageHasQuestion` | Painel `mensagens.respostaPergunta` | **G** | 6 |
| 50 | Detecta "só nome", resposta atacado/varejo, opt-out de Instagram | `crmAiSdrOpening` · `looksLikeNameOnly`, `answeredQ1`, `extractInstagramHandle` | Fixo | **V** | — |
| 51 | Msg 03 cita algo real do perfil do Instagram | `crmAiSdrOpening` · `buildMsg03` | Fixo | **V** | — |
| 52 | Teste A/B 50/50 de variante; trava o vencedor com ≥30 exibições por lado e diferença ≥5 pontos | `crmAiSdrLearning` · `pickVariant`, `bumpAbShown`; tabela `CrmAiSdrAbStat` (global, sem dono) | Fixo | **M**: A/B por agente/empresa, com definição de conversão configurável (ex.: lead respondeu, chegou ao estágio X) | 6 |
| 53 | Fallback de abertura: se o agente não respondeu em 3 min uma conversa nova, manda a abertura fixa e avisa o Leo (rechecagem 60 s ×3 se ainda gerando) | `crmAiSdrFallback` · `maybeScheduleOpeningFallback`, `runOpeningFallback` | Env `AI_SDR_FALLBACK_ENABLED/DELAY_MS` | **G**: mensagem de reserva + alerta | 6 / 9 |

## G. Modo rascunho (humano aprova)

| # | O que faz | Onde está | Hoje | Destino | Seção |
|---|---|---|---|---|---|
| 54 | Gera rascunho (`CrmAiSdrDraft`) em vez de enviar; notificação push com "Aceitar", "Aceitar e continuar", "Abrir" | `crmAiSdrVesto` · `materializeSdrDelivery`, `notifyDraftCreated` | Fixo | **G** | 1 / 18 |
| 55 | Relembra rascunho pendente há mais de 5 min com lead ativo (1 vez) | `crmAiSdrVesto` · `remindStaleSdrDrafts` | Env `AI_SDR_DRAFT_REMIND_MS` | **G** | 1 |
| 56 | Aprovar com edição guarda o diff (aprendizado); descartar também | `crmAiSdrVesto` · `sendDraft`, `discardDraft`; `crmAiSdrLearning` · `saveEditDiff` | Fixo | **G** | 18 |
| 57 | Envio bloqueado mostra o motivo no card do rascunho | `crmAiSdrVesto` · `sendDraft` | Fixo | **G** | 18 |
| 58 | Números de teste que forçam o fallback | `crmAiSdrFallback` · `testPhones` | Env `AI_SDR_FALLBACK_TEST_PHONES` + lista fixa | **V** (substituído pelo modo piloto #8) | — |

## H. Travas e anti-spam

| # | O que faz | Onde está | Hoje | Destino | Seção |
|---|---|---|---|---|---|
| 59 | Reativo: não responde se já houver 5 mensagens nossas seguidas sem resposta | `crmAiSdrVesto` · `shouldSkipSdr` (`MAX_OUTBOUND_WITHOUT_REPLY`) | Fixo | **G** | 7 |
| 60 | Anti-loop no envio: no máximo 6 nossas seguidas sem o lead; teto de 24 envios em 15 min | `mcpScheduledSend` · `assessOutboundBurstGate` | Env `AI_SDR_ACTIVE_STREAK_MAX`, `AI_SDR_ACTIVE_LOOP_MAX/WINDOW_MS` | **G** | 7 |
| 61 | Primeiras 24 h: no máximo 3 mensagens nossas sem resposta (a abertura conta, a frase do anúncio não); o toque é adiado | `crmAiSdrVesto` · `fuHoldFor24hLimit` | Painel `cadencia.limite24h` | **G** | 7 |
| 62 | Proativo: cooldown de 2 h desde a nossa última mensagem, 30 envios proativos/hora por conta, intervalo aleatório entre proativos (`GAP_WAIT`) | `mcpScheduledSend` · `recentOutboundCooldown`, `countSentLastHour`, `nextEligibleAtByUser` | Fixo | **M**: na abertura da janela os toques acumulados batem no `GAP_WAIT`/`COOLDOWN_2H` às 08h00; o genérico distribui os envios aleatoriamente numa faixa após a abertura | 7 |
| 63 | Não repete o texto idêntico ao que o lead acabou de mandar (eco) | `mcpScheduledSend` · `wouldEchoLastInbound` | Fixo | **G** | — (motor) |
| 64 | Lead sem mensagem há mais de 30 dias: sem follow-up/proativo | `crmAiSdrConfig` · `proactiveMaxSilenceMs` | Painel `onde.diasSemMensagem` | **G** | 7 |
| 65 | Contato arquivado, com fluxos parados (`flowsStoppedAt`) ou com tag de exclusão do SDR: sem proativo | `crmAiSdrVesto` · `shouldSkipSdr` | Fixo | **G** | 11 |

## I. Pausa humana e convivência com fluxos

| # | O que faz | Onde está | Hoje | Destino | Seção |
|---|---|---|---|---|---|
| 66 | Humano respondeu manualmente → pausa de **24 h**, volta para rascunho, cancela fila e descarta rascunhos | `crmAiSdrVesto` · `pauseSdrForManualReply` | Fixo (24 h) | **G** (horas configuráveis) | 11 |
| 67 | Tags que desligam o agente na conversa (ATENDIMENTO HUMANO, DESQUALIFICADO, PASSADO/ENVIAR PRO RAUL) | `crmAiSdrVesto` · `onSdrTagAdded`; `crmAiSdrConfig` · `tagTriggersAutoOff` | Painel `onde.tagsDesligam` | **G** | 11 |
| 68 | Tags e etapas que bloqueiam follow-up | `crmAiSdrConfig` · `isProactiveExcludedTagName/StageName` | Painel `onde.tagsBloqueiamFu`, `onde.etapasBloqueiamFu` | **G** | 11 |
| 69 | Silencia fluxos antigos (BOAS VINDAS, QUALIFICANDO, FU RECEPÇÃO/QUALIFICANDO/AGENDANDO…) nas conversas em que o SDR está ativo | `crmAiSdrConfig` · `shouldSuppressFlowForSdr` | Fixo (lista por nome) | **G**: select dos fluxos da conta + aviso de conflito | 11 |
| 70 | Cutover: pausa fluxos na virada para auto, com rollback dos mesmos fluxos | `crmAiSdrFlows` · `cutoverToSdrAuto`, `rollbackSdrCutover` | Fixo + env manual no Railway | **G** (sem env: ao publicar/ligar) | 11 |
| 71 | Suprime fluxos de recepção em conversas pós-cutover | `crmAiSdrConfig` · `shouldSuppressFlowForCutover` | Fixo | **G** | 11 |

## J. Follow-up

| # | O que faz | Onde está | Hoje | Destino | Seção |
|---|---|---|---|---|---|
| 72 | Cadência de 7 toques após a nossa última mensagem: 10–15 min, 3,5 h, 24 h, 2 d, 4 d, 7 d, 12 d; cada toque liga/desliga | `crmAiSdrFollowUp` · `scheduleFollowUpCadence`, `fuSchedule` | Painel `cadencia.fu1Min/MaxMinutos`, `cadencia.toqueNHoras`, `cadencia.toqueNAtivo` | **G** (cadência **por estágio**) | 7 |
| 73 | Ângulo/instrução por toque (nunca repetir ângulo) | `crmAiSdrFollowUp` · `FU_ANGLES_DEFAULT` | Painel `cadencia.anguloN`, `anguloQuente` | **G** | 7 |
| 74 | Cadência "nova" para quem só mandou a frase do anúncio (1º toque em 2 h) | `crmAiSdrFollowUp` · `leadHasRealReply`, `fuScheduleNew` | Painel `cadenciaNova.toques` | **G** | 7 |
| 75 | Toque que cairia fora da janela 08–23 (São Paulo) é empurrado para as 08h00 | `crmAiSdrConfig` · `clampProactiveAt`, `nextSendWindowAt` | Painel `horarios.proativoInicio/Fim` | **M**: janela configurável (ex.: 22h–8h) + distribuição aleatória na abertura | 7 |
| 76 | Lead respondeu → cancela todos os follow-ups pendentes na hora | `crmAiSdrFollowUp` · `cancelPendingFollowUps` | Fixo | **G** | 7 |
| 77 | Depois de cada ferramenta (tag/etapa), cancela follow-ups se a conversa ficou bloqueada | `crmAiSdrFollowUp` · `cancelFollowUpsIfBlocked` | Fixo | **G** | — (motor) |
| 78 | Último toque sem lead quente: tags SEM RESPOSTA SDR + MOTIVO: SUMIU e etapa "Recuperar" (ou "Não agora") | `crmAiSdrVesto` · `materializeSdrDelivery` | Painel `onde.etapaEncerramento` | **G** (ação no último toque por estágio) | 7 |
| 79 | Critérios de lead quente: etapa, faturamento ≥ corte, seguidores ≥ 10 mil, já viu preço/convite de ligação | `crmAiSdrFollowUp` · `isHotLead` | Painel `quente.*` | **V** (critérios) / **G**: "lead quente" por regras simples (etapa, tag, campo da ficha) | 7 |
| 80 | Extensão para lead quente: toque a cada 3,5 dias por 30 dias, depois 8 semanais | `crmAiSdrFollowUp` · `scheduleFollowUpCadence` | Painel `cadencia.quente*` | **G** | 7 |
| 81 | Alerta de lead quente parado (2 toques sem resposta depois do preço; no máximo 1 a cada 7 dias) | `crmAiSdrFollowUp` · `maybeAlertHotLeadStalled`, `resetHotSilentStreak` | Painel `quente.alertaTexto/alertaToques/alertaIntervaloDias` | **G** | 9 |
| 82 | Nota no contato a cada toque (hora, ângulo, trecho) | `crmAiSdrFollowUp` · `recordFollowUpTouch` | Fixo | **G** | 14 |
| 83 | Texto do follow-up é gerado na hora do envio, com instrução própria e sem ferramentas | `crmAiSdrVesto` · `composeSdrReply` (`followUpTouch`) | Fixo | **G** | — (motor) |
| 84 | Marcos do lead: agendar retorno na data que o lead disse | Não existe | — | **M** (novo): ferramenta `agendar_follow_up(data, motivo)`; o marco substitui a cadência | 7 / 10 |
| 85 | Lista de follow-ups agendados por conversa com cancelar/adiar | Não existe na UI | — | **M** (novo) | 7 / 18 |
| 86 | 1º contato proativo em massa no pipeline (09–20 h, 20/dia, 45 s) e o dry-run de reativação | `crmAiSdrPipelineDryRun` · `runPipelineDryRun`, `decideAction` | Env `AI_SDR_PIPELINE_*` | **V** | — |

## K. Ferramentas do modelo

| # | O que faz | Onde está | Hoje | Destino | Seção |
|---|---|---|---|---|---|
| 87 | `add_tag`: cria a tag se faltar, dispara evento Meta (CAPI), evento `qualified` para QUALIFICADO | `crmAiSdrTools` · `executeSdrTool` | Fixo | **G** (lista de tags permitidas; critério da tag QUALIFICADO explícito) | 10 / 4 |
| 88 | `remove_tag` | `crmAiSdrTools` | Fixo | **G** | 10 |
| 89 | `move_stage`: cria a etapa se faltar | `crmAiSdrTools` · `ensureStage` | Fixo | **G** (etapas permitidas; no genérico **não** cria etapa sozinho, o painel cria) | 10 |
| 90 | `anotar_contato` (nota [SDR] + atividade) | `crmAiSdrTools` | Fixo | **G** | 10 |
| 91 | `ver_conversa` (últimas ≤40) | `crmAiSdrTools` | Fixo | **G** | 10 |
| 92 | `transcrever_audio` (falha → escalar) | `crmAiSdrTools` → `mcpAudioTranscript` | Env + chave da org | **G** (chave da empresa) | 10 / 12 |
| 93 | `escalar_humano`: tag ATENDIMENTO HUMANO, desliga o agente, status pendente, alerta, evento de socket `crm:handoff` | `crmAiSdrTools` | Fixo; alerta vai para env `LEAD_ALERT_TO` | **G** (gatilhos configuráveis, alerta ao responsável do tipo de caso) | 8 / 10 |
| 94 | Ferramenta que devolve "mensagem ao lead" substitui o texto do modelo (passagem com 1 mensagem) | `crmAiSdrVesto` · `composeSdrReply` (`leadMessage`) | Fixo | **G** | 8 |
| 95 | `avisar_leo` (alerta livre ao dono) | `crmAiSdrTools` | Fixo | **G** → `alertar_responsavel` | 9 / 10 |
| 96 | `avaliar_instagram` | `crmAiSdrTools` → `mcpInstagramEval` | Env | **V** | — |
| 97 | Agenda de call: `horarios_livres`, `criar_evento_call`, `remarcar_evento_call`, `pedir_agendamento_manual`, link do Meet determinístico, reservas de horário | `crmAiSdrTools`, `crmAiGoogleCalendar` | Painel `agenda.*`, env Google | **V** | — |
| 98 | `enviar_pacote_raul` (pacote com resumo ao closer) | `crmAiSdrTools`, `crmAiSdrRaul` · `formatRaulPackage` | Painel `raul.*` | **V** / **G**: "pacote de resumo para o responsável" com template e `{{resumo}}` gerado | 9 |
| 99 | `interesse_consultoria` (downsell) | `crmAiSdrTools` | Painel `downsell.*` | **V** | — |
| 100 | Comandos do Raul por WhatsApp (AGENDADO / RETORNAR / NÃO ATENDEU / PERDIDO) | `crmAiSdrRaul` · `handleRaulInbound` | Fixo | **V** | — |
| 101 | Leo responde OK/NÃO para horário fora da agenda | `crmAiSdrLeo` · `handleLeoInbound` | Fixo | **V** | — |
| 102 | Tag manual ENVIAR PRO RAUL: o modelo monta o pacote a partir da conversa, sem avisar o lead | `crmAiSdrEnviarProRaul` | Env + painel | **V** / **G**: "gerar resumo do caso sob demanda" (mesmo pacote do #98) | 9 / 18 |
| 103 | `enviar_atalho`, `enviar_link_catalogo`, `consultar_produto`, `agendar_follow_up` | Não existem | — | **M** (novos) | 10 |

## L. Regras de negócio da Vesto (ficam só no SDR)

| # | O que faz | Onde está | Hoje | Destino | Seção |
|---|---|---|---|---|---|
| 104 | Extração do faturamento das falas do lead, com validação anti-invenção (o trecho citado tem que existir literalmente) | `crmAiSdrRevenue` · `extractRevenueFromLead`, `validateExtraction` | Env (modelo) + fixo | **V** / **G**: mecanismo reaproveitado na **ficha do lead** (campos extraídos e validados) | 16 |
| 105 | Preço/plano, tier 2, VIP, corte de downsell | `crmAiSdrSettings` (`preco.*`) | Painel + env | **V** | — |
| 106 | Perguntas de qualificação fixas (atacado/varejo, peças, tráfego, time, estrutura) | `crmAiSdrSettings` (`qualificacao.perguntas`) | Painel | **V** (conteúdo) / **G**: "o que o agente faz" por estágio | 4 |
| 107 | Critérios de força do Instagram | `crmAiSdrSettings` (`ig.*`) | Painel | **V** | — |
| 108 | Horário de ligação do Raul e cabeçalho "urgência / ligar amanhã" | `crmAiSdrConfig` · `isWithinRaulCallHours` | Painel `horarios.raul*` | **V** / **G**: horário da equipe humana usado na mensagem de passagem | 16 |
| 109 | Persona "Leonardo, fundador", provas "+150 marcas / desde 2021" | `config/sdr-vesto.md`, `mensagens.msg01` | Painel | **V** | — |

## M. Configuração, teste e observabilidade

| # | O que faz | Onde está | Hoje | Destino | Seção |
|---|---|---|---|---|---|
| 110 | Config versionada: só guarda o que difere do padrão, diff por chave, autor, nota; restaurar cria versão nova | `crmAiSdrSettings` · `saveVersion`, `restoreVersion` | Banco `CrmAiSdrConfigVersion` | **G** + **M**: **rascunho → publicar** (no SDR salvar já vale na hora) | 15 |
| 111 | Mostra a origem de cada valor (banco vN / env / código) e "voltar ao padrão" | `crmAiSdrPanel` · `fieldItem` | Fixo | **G** (origem: template / editado / padrão) | todas |
| 112 | Validação cruzada (início < fim, toques crescentes, reserva ≠ principal, variáveis obrigatórias no texto) | `crmAiSdrSettings` · `validateOverrides` | Fixo | **G** | todas |
| 113 | Cache da config com validade de 20 s; "Testar" usa o rascunho isolado (AsyncLocalStorage) | `crmAiSdrSettings` · `ensureFresh`, `runWith` | Fixo | **G** | — (motor) |
| 114 | Testar: simula a resposta com banco em memória e ferramentas simuladas, mostra balões, ações e custo | `crmAiSdrSimulate` · `simulateSdrReply`, `createToolSimulator` | Fixo | **G** + **M**: replay de conversa real e simular passagem de tempo | 13 |
| 115 | Eventos (`CrmAiSdrEvent`) com tipo, payload, custo, modelo, variante | `crmAiSdrLearning` · `trackEvent` | Fixo | **G** + **M**: tokens de entrada/saída/cache, por agente e empresa | 14 |
| 116 | Métricas de rascunho (aprovados, descartados, latência, bloqueios por motivo) | `crmAiSdrVesto` · `getSdrMetrics` | Fixo | **G** | 14 |
| 117 | Relatório semanal (funil, objeções, custo médio, recomendações) | `crmAiSdrLearning` · `buildWeeklyReport` | Fixo | **G** → relatório diário por WhatsApp para o dono | 16 |
| 118 | Atividade no contato (`sdr_auto_sent`, `sdr_draft_sent`, `ai_tool`) | `crmContactActivity` · `logContactActivity` | Fixo | **G** (log de ações na conversa com motivo) | 18 |
| 119 | Eventos em tempo real (`crm:sdr_draft`, `crm:sdr_state`, `crm:handoff`) | `crmAiSdrVesto` · `emitDraftSocket`, `emitSdrStateSocket` | Fixo | **G** | 18 |

## N. Pedidos que não existem no SDR (entram como "melhorar no genérico")

| # | O que faz | Destino | Seção |
|---|---|---|---|
| 120 | Funil próprio do agente: estágios com etapa do Kanban, objetivo, critério de saída, ação ao sair e "quem atua" (agente/humano) | **M** | 4 |
| 121 | SLA: re-alertar se nenhum humano responder X min depois do alerta | **M** | 9 |
| 122 | Responsáveis por tipo de caso; aviso se o destinatário for um número conectado como instância | **M** | 9 / 16 |
| 123 | Regras de segurança editáveis e proteção contra o lead tentar mudar as instruções | **M** | 16 |
| 124 | Limite de gasto mensal por empresa (alerta em 80%, pausar ou só responder em 100%) | **M** | 16 |
| 125 | Pós-venda e recompra | **M** | 16 / 7 |
| 126 | Ofertas com validade (somem do prompt ao vencer), sincronização com o Vesto Catálogo | **M** | 5 |
| 127 | Export/import do agente em JSON e criação a partir de template (sempre cópia independente) | **M** | 15 |
| 128 | API/MCP de configuração só em rascunho, sem publicar, com auditoria | **M** | 17 |

---

## Achados importantes (não alterei nada)

### 1. O agente genérico atual está quebrado no código desta branch (e na `main`)
- `routes/crm.js:73` importa `generateSystemPrompt` e `lib/crmDelivery.js:287` importa `materializeAiDelivery` de `crmAiAgent.js`, mas **nenhum dos dois é exportado** (o arquivo atual tem 295 linhas e exporta 9 funções).
- Efeito:
  - toda entrega `kind:"ai"` do agente genérico falha com TypeError;
  - "Gerar prompt" devolve 502;
  - "Testar" do agente devolve texto puro, que a UI não lê (aparece "(sem resposta)").
- Uma versão mais nova (~840 linhas, com chave por empresa, `findAgentForConversation` por empresa, debounce, `generateSystemPrompt` e `materializeAiDelivery`) existe **só** no commit `7fd0c1a`, na branch `backup/scanner-escrita-com-chore`.
- Também no código atual:
  - as respostas usam `OPENAI_API_KEY` do ambiente, não a chave da empresa;
  - o agente é escolhido por `userId`, ignorando empresa e escopo.
- **Proposta:** como o motor genérico vai ser reescrito (Fase 2), não recupero o `7fd0c1a`; uso ele só como referência.

### 2. Multi-empresa hoje
- A "conta" é o `User`: cada um tem 1 WhatsApp, e contatos, tags, etapas, fluxos e atalhos são todos por `userId`.
- A `Organization` agrupa Users (OWNER/SELLER). "Baseset › Alessandra" = empresa Baseset › usuária Alessandra.
- O agente genérico já tem `organizationId`, e a chave de IA por empresa já existe (`OrganizationAiConfig`), mas ela guarda **uma** chave só (OpenAI-compatível). Na Fase 1 ela vira duas: Anthropic e OpenAI, separadas.
- **Não existe** modelo de produto/catálogo no banco; a sincronização com o Vesto Catálogo vai precisar de integração externa (Fase 5).

### 3. Bugs encontrados no SDR (não corrigidos: a regra é não tocar no SDR)
| Bug | Onde | Efeito |
|---|---|---|
| Regex `/atendimentos*humano/` sem `\` | `crmAiSdrFollowUp.js:152` | O badge "IA ativa" não reconhece a tag pelo regex; outra checagem (`tagTriggersAutoOff`) compensa |
| `avisar_leo` lê `args.startAt` que não está no schema da ferramenta | `crmAiSdrTools.js:795` | O OK do Leo para horário fora da agenda pode criar evento em 01/01/1970 |
| Aceite do `enviar_pacote_raul` aceita "sim", "ok", "pode" soltos | `crmAiSdrTools.js` | O pacote pode ir ao Raul sem aceite claro da ligação |
| Modelo de transcrição padrão diferente para a mesma env | `crmAiAudio.js:13` (`whisper-1`) × `mcpAudioTranscript.js:24` (`gpt-4o-mini-transcribe`) | Áudio no histórico usa um modelo, a ferramenta usa outro |
| Tabela de preço só com Opus e Sonnet | `crmAiAnthropic.js:12` | Custo errado se o painel trocar para Haiku/Fable |
| Extração de faturamento e pacote manual sem modelo reserva | `crmAiSdrRevenue.js`, `crmAiSdrEnviarProRaul.js` | Sem retry quando o modelo está sobrecarregado |
| Número do Leo do painel não recebe alertas | `leadAlert.js` · `sendAlertToLeo` | Alertas vão sempre para `LEAD_ALERT_TO` |

Se quiser, corrijo esses bugs numa tarefa separada, com testes do SDR, fora deste projeto.

---

## Decisões que preciso de você junto com a aprovação

1. **Motor novo à parte (recomendado):** escrevo o motor genérico em módulos novos (`crmAgent*`) e **não** extraio código do SDR. Algumas peças neutras podem ser reaproveitadas só por import, sem mudar o SDR: o envio em burst (`mcpScheduledSend`), a transcrição e a fila `CrmDelivery` com um `kind` novo. Assim o SDR fica 100% intocado.
2. **Itens V que você quer como genéricos:** confirme se concorda com:
   - #48 vira "abertura fixa configurável";
   - #98/#102 viram "pacote de resumo ao responsável";
   - #104 vira "ficha do lead com extração validada".
3. **Agente genérico antigo:** os agentes existentes ("Novo agente") passam a usar o motor novo (migrados como rascunho), ou ficam como estão e o novo editor só vale para agentes novos?
