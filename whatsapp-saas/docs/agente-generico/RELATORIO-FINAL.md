# Construtor de Agentes IA: relatório final

**Data:** 13/12/2026 · **Branch:** `feat/agentes-ia-configuraveis` · **Status:** pronto no código, **nada commitado, nada publicado, nada em produção.**

## 1. Resumo

Agora o painel do CRM cria agentes de IA para qualquer empresa cliente, com o mesmo nível do SDR Vesto v2. Tudo é configurado pela tela, sem código e sem variável no Railway.

| Pedido | Como ficou |
|---|---|
| SDR Vesto v2 intocado | Nenhum arquivo do SDR foi alterado (`git diff` vazio em `crmAiSdr*`, `crmAiAnthropic`, `mcpScheduledSend`, `config/`, painéis do SDR). As 228 verificações do SDR passam iguais. |
| Cada empresa com seus agentes | Agente, versões, estado por conversa, eventos, sugestões e auditoria têm `organizationId`. O motor confere o escopo antes de tocar em qualquer conversa. Há teste de isolamento. |
| Cada empresa usa a própria API | Chaves Anthropic e OpenAI guardadas por empresa e criptografadas. **Não existe fallback** para `ANTHROPIC_API_KEY`/`OPENAI_API_KEY`. Sem chave, o agente não liga, e o painel e o log mostram o motivo. Custo e tokens são gravados por empresa. |
| Configuração versionada | Rascunho → publicar. Histórico de versões, diff e volta em 1 clique. Nada muda no atendimento até publicar. |
| MCP só em rascunho | 11 ferramentas: criam e editam rascunho, testam e mostram o diff. **Não publicam, não ligam, não enviam mensagem e não mexem em contato.** Toda chamada é auditada. |
| Regras da Vesto fora do genérico | Instagram, faturamento, downsell/consultoria, proposta por tier, pacote e comandos do Raul e agenda de call ficaram só no SDR. Os equivalentes genéricos estão na seção 4. |

## 2. Verificação

| Suíte | Resultado |
|---|---|
| `test-agents-fase1` (dados, chaves, escopo) | 44 ok / 0 falha |
| `test-agents-motor` (motor, funil, gatilhos, alertas, follow-up, isolamento, teto de gasto) | 82 ok / 0 falha |
| `test-agents-simulador` (simulador, replay, atividade, ficha validada) | 30 ok / 0 falha |
| `test-agents-mcp` (MCP só rascunho) | 23 ok / 0 falha |
| SDR: settings 42, concorrência 30, config-total 50, fallback-fu 61, fixes-abcd 29, panel 16 | **228 ok / 0 falha**, iguais a antes |
| Outras: flowrun-merge 3/0, kanban-stages ok, send-queue ok (4), noreply-batch ok, pack-import 4/0, webhook-crm-priority ok | ok |
| `prisma validate` | ok |
| `vite build` (frontend) | ok |
| Lint dos arquivos novos do front | 0 erros |

**Já falhavam antes deste trabalho:**
- `test-x1-flow-mock` falha igual com as mudanças guardadas no `git stash`.
- `test-media-delivery` precisa de banco.
- `test-crm-ai` é do agente antigo, que já estava quebrado.
- Os 17 erros de lint de `Chat.jsx`/`Crm.jsx` são os mesmos com e sem as mudanças.

**Não verificado aqui:**
- Banco real: não há Postgres local. Os testes usam um Prisma falso em memória, e a migração só roda no deploy.
- Chamada real à Anthropic com chave de empresa.
- Envio real de WhatsApp.
- A tela aberta no navegador: o build passa, mas não naveguei no painel.

A busca real do catálogo `baseset` funcionou: 11 produtos.

## 3. O que foi feito, fase por fase

### Fase 0: inventário
`docs/agente-generico/FASE-0-INVENTARIO-SDR.md` lista 128 capacidades do SDR, classificadas em genérica, melhorar ou só Vesto. Foi aprovado com "Aprovado, seguir", que fechou três decisões:
1. Motor novo à parte.
2. Equivalentes genéricos de abertura, pacote ao responsável e ficha validada.
3. Agentes antigos migram desligados.

### Fase 1: dados, chaves por empresa, escopo

**`prisma/schema.prisma`**, só aditivo:
- `CrmAiAgent` ganhou:
  - `engine` (`legacy`/`v2`);
  - `status` (`desligado`/`rascunho`/`auto`);
  - `publishedVersion` e `draftConfig`;
  - `scopeUserIds` e `templateKey`.
- Modelos novos:
  - `CrmAiAgentConfigVersion`: versões publicadas, com nota, autor e "restaurou a vN".
  - `OrganizationAgentKeys`: chaves Anthropic/OpenAI criptografadas, últimos 4 dígitos, status da verificação e teto mensal com a ação no teto.
  - `CrmAiAgentConvState`: estado por conversa, com:
    - estágio, pausa, humano e SLA;
    - A/B e abertura;
    - ficha e marcos;
    - toques de follow-up, contadores de mídia e `answeredUntil`.
  - `CrmAiAgentEvent`: cada ação com tokens de entrada, saída e cache, custo e modelo.
  - `CrmAiAgentDraftReply`: sugestões do modo rascunho.
  - `CrmAiAgentTemplate`: templates globais.
  - `CrmAiAgentAudit`: quem mudou o quê, por painel ou MCP.
- Migração `20261213120000_agentes_v2`, só aditiva. O Railway roda `prisma db push`.

**Agente antigo:** `crmAiAgent.js` e `routes/crm.js` agora filtram `engine:"legacy"`, para os agentes novos não entrarem no fluxo antigo.

**Módulos novos em `backend/src/lib/agents/`:**

| Módulo | O que faz |
|---|---|
| `pricing.js` | Preço por modelo, incluindo Haiku 5.5, Sonnet 5.5, Opus 5.5 e OpenAI. |
| `credentials.js` | Chaves da empresa: salva e verifica com o provedor, remove e controla o teto de gasto. Diz quais chaves uma config precisa. |
| `llm.js` | Claude por `fetch` com `output_config.effort`, fallback no servidor e cache no bloco da base de conhecimento. OpenAI. Loop de ferramentas de até 5 rodadas. Modelo reserva quando o principal falha. |
| `config.js` | Config padrão, normalização e validação cruzada (erros e avisos por caminho). Templates "Atacado de moda" e "Em branco". `stripForCopy` para exportar e copiar. Diff. |
| `store.js` | Rascunho, publicar, versões, restaurar, status, prontidão ("por que não liga") e auditoria. |
| `timeutil.js` | Fuso, janela de horário, distribuição aleatória na abertura da janela. |
| `knowledge.js` | Base estruturada (produtos, regras, ofertas com validade, links, FAQ, objeções, texto, documentos) e integração com o Vesto Catálogo. |
| `prompt.js` | Monta o prompt (identidade, estágio, ficha, segurança e proteção contra o lead mudar instruções, horário da equipe). |
| `tools.js` | Ferramentas do modelo, com listas do que é permitido. Executor real ou simulado. |
| `alerts.js` | Alertas por tipo de caso, template com variáveis e "resumo do caso" gerado. Envia pela instância escolhida. |
| `crmOps.js` | Operações no CRM: tag, Kanban, estágio, nota, eventos, estado e socket. |
| `compose.js` | Histórico (com áudio e imagem usando a chave da empresa e limite por dia), frases de anúncio, chamada do modelo e balões. |

**Rotas:** `routes/crmAgentsV2.js`, montado em `/api/agents`.

### Fases 2 a 4: motor, funil, gatilhos, alertas, follow-up

**`lib/agents/engine.js`**

Antes de responder, o agente confere, nesta ordem:
1. grupo ou lista;
2. fora do escopo;
3. telefone bloqueado;
4. destinatário de alerta;
5. piloto;
6. cutover;
7. tag que desliga;
8. desligado na conversa;
9. humano atendendo;
10. pausa;
11. estágio de humano;
12. no follow-up: tag ou etapa que bloqueia, **contato arquivado** e **automações paradas**;
13. teto de gasto.

**Quando o lead escreve:**
- Cancela os toques pendentes. Os combinados com o lead ficam.
- Zera o contador de toques e marca a conversão do A/B.
- Aplica a **tag da 1ª resposta**, se configurada.
- Arma a resposta com debounce.
- O agente antigo não roda nessa conta.

**Na hora de enviar:**
- Trava por conversa e reconfere o debounce.
- Se a mensagem já foi respondida, cancela. Mas a mensagem que chegou enquanto os balões saíam ganha resposta própria (`answeredUntil`).
- **Não responde com mais de 30 min de atraso.**
- Respeita o "responder fora do horário".
- Abertura fixa com A/B só em conversa nova.
- Trava anti-loop.

**Modos:**
- **Automático:** envia balões com "digitando", aplica as ações, alerta, move o funil e agenda o próximo toque.
- **Só sugere:** cria uma sugestão que o humano aprova, edita ou descarta. Ao aprovar, as ações registradas são executadas.

**Humano e funil:**
- Humano respondeu pelo celular: pausa por N horas e cancela a fila. Ecos do próprio agente não contam.
- Mudou a etapa no Kanban: sincroniza o estágio do agente.
- Fluxos marcados são silenciados nas conversas do agente. A conversa com o dono (destinatário de alerta) nunca roda fluxo.

**Varredura a cada minuto:**
- Entregas presas.
- Re-alerta de SLA.
- Relatório diário por WhatsApp.
- Alerta de 80% e de 100% do teto, uma vez por mês.

**Follow-up** (`lib/agents/followup.js`):
- Cadência por estágio.
- Pós-venda.
- Combinados com data dita pelo lead (`agendar_follow_up`).
- Ação no último toque (tags, Kanban, estágio).
- Cancelar e adiar.

**Ligações em arquivos existentes** (pequenas, com o agente antigo e o SDR iguais):
- `crmFlows.js`:
  - mensagem recebida chama `engine.onInbound`, e o agente antigo só roda se a conta não for v2;
  - mensagem manual chama `onHumanOutbound`;
  - fluxo silenciado chama `shouldSuppressFlow`;
  - mudança de etapa chama `onKanbanStageChanged`.
- `crmDelivery.js`:
  - novos tipos `agent`/`agent_fu` vão para o motor;
  - a regra "resposta não espera follow-up" na fila;
  - `engine.sweep`;
  - `agent_media` gravado como "agente_ia".
- `server.js`: monta `/api/agents`.
- `mcp/createServer.js`: registra as ferramentas do MCP de agentes.

### Fases 5 e 6: catálogo, documentos, simulador, replay, atividade

**`lib/agents/simulate.js`**
- **Simulador:** conversa de teste com rascunho ou publicado, estado e ficha iniciais e "avançar o tempo". Mostra balões, ações simuladas, custo e previsão de follow-up. Sem envio e sem mexer no CRM.
- **Replay:** pega uma conversa real (até 5 falas do lead) e compara a resposta real com a do agente.

**`lib/agents/activity.js`:** custo e tokens por dia e por modelo, A/B, funil atual, conversas com humano e pausadas, motivos de "ignorou", gasto do mês contra o teto, eventos e conversas com o próximo toque.

**`routes/crmAgentsV2Ops.js`:**
- Simular, replay e prévias (prompt, alerta, follow-up, catálogo).
- **Sincronizar catálogo** (grava no rascunho).
- Extrair PDF/texto.
- Atividade e eventos.
- Sugestões pendentes, aprovar e descartar.
- Painel e controles do Chat.
- Templates e auditoria.

### Fase 7: versões, exportar e importar, templates, extras
- Versões com diff contra a versão no ar e "voltar para esta", que cria uma nova versão.
- Exportar e importar JSON (`kind:"vesto-agente"`): não leva contas, piloto, alertas nem ids do Kanban.
- Duplicar.
- Template a partir de um agente (só admin da plataforma).
- Migrar agente antigo: entra desligado e o antigo é pausado.
- Extras:
  - segurança editável;
  - equipe e horários;
  - ficha do lead;
  - relatório diário;
  - pós-venda;
  - teto de gasto.

### Fase 8: MCP só em rascunho
`src/mcp/agentsTools.js` tem 11 ferramentas:
`listar_agentes`, `ver_agente`, `criar_agente_rascunho`, `atualizar_rascunho`, `diff_rascunho`, `testar_agente`, `ver_atividade_agente`, `listar_templates_agente`, `listar_modelos_agente`, `listar_versoes_agente`, `listar_recursos_crm_agente`.

- Escrever exige dono da empresa.
- O MCP **não pode** mudar contas, piloto, telefones bloqueados, destinatários de alerta nem a instância de alerta.
- Telefones aparecem mascarados.
- Toda chamada, inclusive erro, fica na auditoria com canal `mcp`.
- Não existe ferramenta de publicar, ligar ou enviar.

### Painel (frontend)

| Arquivo | O que é |
|---|---|
| `src/services/agentsV2Api.js` | Cliente de todas as rotas. |
| `components/crm/agentsV2/ui.jsx` | Campos do editor. |
| `components/crm/agentsV2/sections.jsx` | Seções 1 a 12 e 16 do editor. |
| `components/crm/agentsV2/AgentV2Editor.jsx` | Editor em tela cheia, descrito abaixo. |
| `components/crm/agentsV2/AgentV2Simulator.jsx` | Seção 13: simulador, avançar o tempo, previsão de toques e replay com comparação. |
| `components/crm/agentsV2/AgentV2Activity.jsx` | Seção 14 (atividade) e 15 (versões, diff, voltar em 1 clique, exportar). |
| `components/crm/agentsV2/AgentsV2Panel.jsx` | Aba Agentes IA: chaves da empresa, teto de gasto, lista, novo a partir de template, importar JSON, duplicar, excluir e migrar antigos. |
| `components/crm/agentsV2/AgentV2ChatPanel.jsx` | Seção 18: o agente dentro da conversa. Mostra modo, estágio editável, situação, próximo envio, sugestão para enviar ou descartar, pausar 24 h, assumir, devolver, desligar, modo por conversa, toques com "+1 dia"/"cancelar", ficha e "o que o agente fez". Atualiza por socket. |
| `pages/dashboard/Crm.jsx` | Painel novo no topo da aba Agentes. O antigo e o card do SDR seguem abaixo, iguais. |
| `pages/dashboard/Chat.jsx` | Painel do agente acima do campo de mensagem. |

**O editor em tela cheia** tem:
- Status com os botões Desligado / Só sugere / Automático e os motivos que impedem ligar.
- Salvar rascunho, descartar e publicar com diff e nota.
- Erros por seção, com contador no menu.
- Abas Configurar, Testar, Atividade e Versões.
- Prévia do prompt, criar etapas que faltam no Kanban, sincronizar catálogo, ler PDF e prévia do alerta.

### Ajustes da revisão final
Achados ao montar a tabela de paridade, corrigidos e com teste:
1. **Mensagem do lead no meio do envio dos balões era tida como respondida.** O último balão ficava mais novo que a mensagem, e a resposta nova era cancelada. Agora cada resposta grava até que mensagem cobriu (`answeredUntil`), e a mensagem do meio ganha resposta própria.
2. **Tag da 1ª resposta** (ex.: RESPONDEU): existia no editor, mas o motor não aplicava.
3. **Contato arquivado ou com automações paradas** recebia follow-up. Agora não recebe.
4. **Resposta muito atrasada** (mais de 30 min na fila, ex.: servidor parado) é cancelada em vez de sair fora de contexto.
5. **Ficha validada:** para anotar um campo, o agente precisa citar a frase do lead, e o sistema confere que ela existe na conversa. Isso pode ser desligado em Extras › Ficha.
6. Chave de config sem uso (`intervaloProativoSeg`) removida.

## 4. Tabela de paridade: SDR Vesto v2 → agente genérico

**Legenda:**
- ✅ = tem no genérico
- ◐ = tem em parte (ver observação)
- ✗ = ainda não tem
- V = regra da Vesto, fica só no SDR

"Onde configurar" usa o editor do agente, aberto em **CRM › Agentes IA › Abrir**.

### A. Ativação, escopo e modo
| # | Capacidade | Genérico | Onde configurar no painel |
|---|---|---|---|
| 1 | Liga/desliga geral | ✅ | Topo do editor: **Desligado** |
| 2 | Modo rascunho/automático | ✅ | Topo do editor: **Só sugere / Automático** |
| 3 | Escopo (que contas) | ✅ | 1. Status e onde atua › Contas |
| 4 | Só liga com chave | ✅ chave **da empresa**, sem fallback | Aba Agentes IA › Chaves de IA desta empresa; motivo em "Para ligar" |
| 5 | Cutover por data | ✅ | 1. Status e onde atua › Só conversas criadas depois de |
| 6 | Telefones bloqueados | ✅ | 1. Status e onde atua |
| 7 | Ignora grupo e lista | ✅ | Sempre ligado |
| 8 | Modo piloto (só estes números) | ✅ | 1. Status e onde atua › Piloto |
| 9 | Modo por conversa / "aceitar e continuar" | ◐ modo por conversa sim; "aceitar e continuar" com prazo não | Chat › painel do agente › Modo do agente |
| 10 | Liga/desliga na conversa | ✅ | Chat › Desligar nesta conversa |
| 11 | Voltar para o agente | ◐ tira as tags que desligam e reagenda o follow-up; não responde sozinho a última mensagem pendente | Chat › Devolver ao agente |
| 12 | Assumir | ✅ | Chat › Assumir |
| 13 | Situação na conversa | ✅ | Chat › painel do agente |

### B. Recepção, debounce e fila
| # | Capacidade | Genérico | Onde configurar |
|---|---|---|---|
| 14 | Ignora mensagens nossas, de fluxo e de IA | ✅ | Motor |
| 15 | Debounce | ✅ | 3. Identidade e tom › Espera o lead terminar |
| 16 | 1 resposta pendente e 1 execução por conversa | ✅ | Motor |
| 17 | Lead escreveu durante a geração | ◐ a mensagem nova ganha resposta própria; não descarta e refaz como o SDR | Motor |
| 18 | Mensagem durante o envio dos balões ganha resposta | ✅ (corrigido na revisão) | Motor |
| 19 | Nunca responde atrasado (30 min) | ✅ | Motor |
| 20 | Responder fora do horário | ✅ | 7. Follow-up › Responder o lead mesmo fora da janela |
| 21 | Espera unificar @lid | ✗ | — |
| 22 | Tag na 1ª resposta | ✅ | 4. Funil › Tag na 1ª resposta |
| 23 | Sugestão velha superada por mensagem nova | ✅ | Motor |
| 24 | Recuperação após reconexão do WhatsApp | ✗ | — |

### C. Contexto e prompt
| # | Capacidade | Genérico | Onde configurar |
|---|---|---|---|
| 25 | Prompt em blocos com cache | ✅ | 3. Identidade › Ver prompt final |
| 26 | Variáveis (etapa, tags, ficha, horário) | ✅ | 3 e 4 |
| 27 | Ficha no prompt ("não pergunte o que já sabe") | ✅ | 16. Extras › Ficha |
| 28 | Histórico das últimas N mensagens | ✅ | 2. Cérebro › Mensagens de contexto |
| 29 | Frase do anúncio não conta como fala do lead | ✅ | 6. Mensagens fixas › Frases de anúncio |
| 30 | Transcrever áudio | ✅ chave OpenAI da empresa, limite por conversa e dia | 12. Áudio e imagem |
| 31 | Ler imagem | ✅ idem, com custo registrado | 12. Áudio e imagem |
| 32 | Print do Instagram | V | — |
| 33 | Base de conhecimento | ✅ estruturada + texto + PDF | 5. Conhecimento |
| 34 | Tom | ✅ | 3. Identidade e tom |

### D. Cérebro
| # | Capacidade | Genérico | Onde configurar |
|---|---|---|---|
| 35 | Modelo principal e reserva | ✅ | 2. Cérebro |
| 36 | Esforço e tokens (resposta e follow-up) | ✅ | 2. Cérebro |
| 37 | Timeout | ✅ | 2. Cérebro |
| 38 | Resposta vazia | ◐ empurrão "escreva a mensagem final" no loop; sem a 2ª tentativa com esforço baixo do SDR | Motor |
| 39 | Loop de ferramentas (5 rodadas) | ✅ | Motor |
| 40 | Custo com tabela completa e tokens por empresa | ✅ | 14. Atividade |
| 41 | Modelo barato para tarefas internas | ✅ | 2. Cérebro › Modelo interno |

### E. Saída e balões
| # | Capacidade | Genérico | Onde configurar |
|---|---|---|---|
| 42 | Balões e máximo | ✅ | 3. Identidade › Máximo de balões |
| 43 | Limite próprio do follow-up | ◐ usa o mesmo máximo de balões e tokens próprios; sem "máx. linhas" | 2 e 3 |
| 44 | Intervalo de "digitando" | ✅ | 3. Identidade |
| 45 | Envio em burst atômico | ◐ balões saem em sequência pelo envio comum; se um falha, os seguintes não saem | Motor |
| 46 | Abertura só em conversa nova | ✅ | 6. Mensagens fixas |
| 47 | Emoji | ✅ | 3. Identidade › Emoji |

### F. Abertura
| # | Capacidade | Genérico | Onde configurar |
|---|---|---|---|
| 48 | Abertura fixa sem modelo | ✅ (1..N balões) | 6. Mensagens fixas › Abertura |
| 49 | Resposta rápida quando a 1ª mensagem é pergunta | ✗ (o modelo responde a pergunta normalmente) | — |
| 50, 51 | Só nome, atacado/varejo, Instagram na msg 03 | V | — |
| 52 | A/B da abertura | ◐ A/B por agente com conversão configurável e taxa na Atividade; não trava o vencedor sozinho | 6. Mensagens fixas › Variantes; 14. Atividade |
| 53 | Abertura de reserva | ◐ mensagem de reserva quando o modelo falha + alerta de erro; sem o gatilho de "3 min sem resposta" | 6. Mensagens fixas › Reserva; 9. Alertas › Erros |

### G. Modo rascunho
| # | Capacidade | Genérico | Onde configurar |
|---|---|---|---|
| 54 | Sugestão em vez de enviar | ✅ (sem notificação push) | Topo: Só sugere; Chat: Modo |
| 55 | Relembrar sugestão parada | ✗ | — |
| 56 | Aprovar com edição guarda o texto editado | ✅ | Chat › sugestão |
| 57 | Motivo do bloqueio ao enviar | ✅ | Chat (aviso) |
| 58 | Números de teste | V, substituído pelo piloto | 1 |

### H. Travas e anti-spam
| # | Capacidade | Genérico | Onde configurar |
|---|---|---|---|
| 59 | Máximo de mensagens nossas seguidas (resposta) | ✅ | 11. Convivência |
| 60 | Anti-loop | ✅ | 7. Follow-up › Máx. toques sem resposta |
| 61 | Limite das primeiras 24 h | ◐ coberto pelo "máx. sem resposta"; sem regra própria de 24 h | 7 |
| 62 | Distribuir os envios na abertura da janela | ✅ (melhorado) | 7. Follow-up › Espalhar na abertura |
| 63 | Não ecoar a mensagem do lead | ◐ trava do envio comum; não testada no caminho do agente | Motor |
| 64 | Sem follow-up após N dias de silêncio | ✅ | 7. Follow-up |
| 65 | Arquivado, automações paradas, tag de exclusão | ✅ (arquivado e paradas adicionados na revisão) | 11. Convivência |

### I. Pausa humana e fluxos
| # | Capacidade | Genérico | Onde configurar |
|---|---|---|---|
| 66 | Humano respondeu → pausa | ✅ horas configuráveis | 11. Convivência › Pausa |
| 67 | Tags que desligam | ✅ | 11. Convivência |
| 68 | Tags e etapas que bloqueiam follow-up | ✅ | 11. Convivência |
| 69 | Silenciar fluxos antigos | ✅ escolhe da lista + aviso de conflito | 11. Convivência › Fluxos silenciados |
| 70, 71 | Cutover dos fluxos | ✅ por silenciamento (não pausa o fluxo para a conta toda) | 11 e 1 |

### J. Follow-up
| # | Capacidade | Genérico | Onde configurar |
|---|---|---|---|
| 72 | Cadência de toques | ✅ **por estágio** | 4. Funil › estágio › Follow-up |
| 73 | Ângulo por toque | ✅ | idem |
| 74 | Cadência própria para quem só mandou a frase do anúncio | ✗ (vale a cadência do estágio inicial) | — |
| 75 | Janela de horário | ✅ configurável, com espalhamento | 7. Follow-up › Janela |
| 76 | Lead respondeu → cancela toques | ✅ (os combinados ficam) | Motor |
| 77 | Cancela toques após ação que bloqueia | ✅ | Motor |
| 78 | Ação no último toque | ✅ por estágio | 4. Funil › estágio › Último toque |
| 79–81 | Lead quente (critérios, extensão, alerta de parado) | ✗ (o "lead quente" do SDR é regra Vesto; o genérico não tem extensão nem alerta de quente parado) | — |
| 82 | Nota no contato a cada toque | ◐ cada toque vira evento na Atividade e no Chat; não grava nota no contato | 14 / Chat |
| 83 | Texto do toque gerado na hora | ✅ | Motor |
| 84 | Combinados com data (marcos) | ✅ novo | 7. Follow-up › Aceitar datas combinadas; 10. Ferramentas › agendar_follow_up |
| 85 | Lista de toques com cancelar/adiar | ✅ novo | Chat › Agendado |
| 86 | 1º contato em massa no pipeline | V | — |

### K. Ferramentas
| # | Capacidade | Genérico | Onde configurar |
|---|---|---|---|
| 87, 88 | Pôr e tirar tag (só as permitidas) | ✅ | 10. Ferramentas |
| 89 | Mover etapa (só as permitidas; não cria etapa) | ✅ | 10; criar etapas: 4. Funil › Criar etapas que faltam |
| 90 | Anotar no contato / ficha | ✅ + validação do trecho | 10; 16. Extras › Ficha |
| 91, 92 | Ver conversa / transcrever áudio | ◐ o histórico e os áudios entram sozinhos no contexto; não há ferramenta separada | 2 e 12 |
| 93, 94 | Passar para humano, com mensagem única ao lead | ✅ gatilhos configuráveis | 8. Quando chamar humano |
| 95 | Alertar o responsável | ✅ | 9. Alertas; 10 |
| 96, 97, 99–101 | Instagram, agenda de call, downsell, comandos Raul/Leo | V | — |
| 98, 102 | Pacote ao responsável | ✅ "resumo do caso" no alerta (`{{resumo}}`) | 9. Alertas › Template + Prévia |
| 103 | enviar_atalho, enviar_link_catalogo, consultar_produto, agendar_follow_up | ✅ novos | 10. Ferramentas |

### L. Regras da Vesto
| # | Capacidade | Genérico | Onde configurar |
|---|---|---|---|
| 104 | Extração validada | ✅ como **ficha validada** | 16. Extras › Ficha |
| 105, 107, 109 | Preço por tier, força do Instagram, persona | V | — |
| 106 | Perguntas de qualificação | ✅ como "o que o agente faz" por estágio | 4. Funil |
| 108 | Horário da equipe na passagem | ✅ | 16. Extras › Equipe e horários; 6. Fora do horário |

### M. Configuração, teste e observabilidade
| # | Capacidade | Genérico | Onde configurar |
|---|---|---|---|
| 110 | Versões, diff, restaurar | ✅ + **rascunho → publicar** | Publicar; 15. Versões |
| 111 | Origem de cada valor | ◐ diff contra a versão no ar; não marca campo a campo | Publicar (diff) |
| 112 | Validação cruzada | ✅ erros por seção | Todas |
| 113 | Cache da config / teste isolado | ✅ | Motor |
| 114 | Testar | ✅ + replay de conversa real + avançar o tempo | 13. Testar |
| 115 | Eventos com tokens e custo | ✅ | 14. Atividade |
| 116 | Métricas de sugestões | ◐ sugestões aprovadas aparecem nos eventos; sem painel de latência e taxa | 14 |
| 117 | Relatório | ✅ diário por WhatsApp | 16. Extras › Relatório |
| 118, 119 | Log na conversa / tempo real | ✅ | Chat › O que o agente fez |

### N. Pedidos novos
| # | Capacidade | Genérico | Onde configurar |
|---|---|---|---|
| 120 | Funil próprio (etapa, objetivo, critério, ação ao sair, quem atua) | ✅ | 4. Funil |
| 121 | SLA com re-alerta | ✅ | 9. Alertas › SLA |
| 122 | Responsável por tipo de caso + aviso de número conectado | ✅ | 9. Alertas |
| 123 | Segurança editável + anti-injeção | ✅ | 16. Extras › Segurança |
| 124 | Teto de gasto mensal | ✅ | Aba Agentes IA › Limite de gasto |
| 125 | Pós-venda | ✅ | 16. Extras › Pós-venda |
| 126 | Ofertas com validade + Vesto Catálogo | ✅ | 5. Conhecimento › Ofertas / Catálogo |
| 127 | Exportar/importar + template (cópia) | ✅ | 15. Versões; Aba › Importar JSON / Novo agente |
| 128 | MCP só em rascunho, auditado | ✅ | MCP do CRM (ferramentas `*_agente*`) |

**O que ainda falta (✗) no genérico:**
- @lid (#21)
- recuperação após reconexão (#24)
- resposta rápida a pergunta na 1ª mensagem (#49)
- relembrar sugestão parada (#55)
- cadência própria para frase de anúncio (#74)
- lead quente (#79–81)

Nenhum desses é necessário para o piloto da Baseset. Os itens ◐ estão explicados em cada linha.

## 5. Piloto Baseset: passo a passo no painel

Tudo depende do deploy. Ver a seção 7.

1. **CRM › Agentes IA** (logado como dono da Baseset) › **Chaves de IA desta empresa**:
   - colar a chave Anthropic da Baseset;
   - colar a OpenAI, se for usar áudio e imagem;
   - definir o **limite de gasto por mês**.
2. **Novo agente** › começar de **Atacado de moda**. Ele nasce desligado.
3. **1. Status e onde atua**:
   - conta: **só a Alessandra**;
   - **Piloto ligado** com os **2 números** de teste.
4. **2. Cérebro**: principal **Claude Sonnet 5.5**, reserva **Claude Haiku 5.5**, interno Haiku 5.5.
5. **4. Funil**: os 8 estágios do template (Novo, Qualificação, Negociação, Orçamento, Venda realizada, Descarte, Não agora, Personalizado). Usar **Criar etapas que faltam** ou mapear cada um na etapa do Kanban da Alessandra.
6. **5. Conhecimento**:
   - **Catálogo** › slug `baseset` › **Sincronizar** (11 produtos na busca de hoje);
   - **Ofertas**: criar uma com data de validade (some do prompt quando vence).
7. **7. Follow-up**:
   - janela **08–22** (silêncio das 22h às 8h);
   - **Combinados** ligado;
   - ajustar os toques por estágio.
8. **8 e 9**:
   - gatilhos de humano;
   - destinatário de alerta = **WhatsApp do dono**, tipos "Todos";
   - instância = Alessandra;
   - conferir com **Prévia do alerta**.
9. **13. Testar**:
   - simular conversas;
   - **Replay** de 3 conversas reais da Alessandra.
10. **Publicar** (ver o diff e escrever uma nota) › no topo, **Automático** (ou **Só sugere** para começar).
11. Acompanhar em **14. Atividade** e no Chat (painel do agente).
12. Se algo der errado: **15. Versões › Voltar para esta**, em 1 clique, ou **Desligado** no topo.

## 6. Bugs encontrados no SDR (relatados, não corrigidos)

Pela regra de não tocar no SDR, estes ficaram como estão:
- `crmAiSdrFollowUp.js:152`: regex sem `\`.
- `crmAiSdrTools.js:795`: `startAt` fora do schema da ferramenta.
- `crmAiAnthropic.js:12`: tabela de preço só com Opus e Sonnet.
- Transcrição: `whisper-1` no histórico × `gpt-4o-mini-transcribe` na ferramenta.
- O agente antigo já estava quebrado: `materializeAiDelivery`/`generateSystemPrompt` não são exportados.

Detalhes em `FASE-0-INVENTARIO-SDR.md`. Posso corrigir numa tarefa à parte, com os testes do SDR.

## 7. O que falta e precisa de você

- **Nada foi commitado, enviado nem publicado.**
- Para o piloto, é preciso:
  1. commit nesta branch;
  2. PR e merge;
  3. deploy no Railway.
- O `prisma db push` do deploy cria as tabelas e colunas novas. É só aditivo e não apaga dados.
- Depois do deploy, conferir no painel real:
  - a aba Agentes IA abre;
  - salvar a chave da Baseset mostra "ok";
  - o simulador responde com a chave da Baseset;
  - o primeiro envio real ao número de piloto.
