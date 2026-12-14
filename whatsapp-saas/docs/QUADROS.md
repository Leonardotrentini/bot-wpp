# Quadros (vários Kanbans por conta)

Regras decididas na auditoria de 13/12/2026. O código que implementa cada uma está indicado entre parênteses.

## Flag

- Tudo fica atrás de `User.quadrosHabilitado`, desligada por padrão.
- Conta com a flag desligada funciona exatamente como antes: o Kanban, as etapas, os fluxos, a entrada de lead, os eventos da Meta e o MCP não mudam.

## Quadro por empresa x por conta

- **O quadro é da empresa.** Só o dono cria, renomeia, arquiva e escolhe a equipe (`crmQuadrosEmpresa.js`). O quadro do dono é a fonte da verdade.
- **No banco, cada membro da equipe tem uma cópia (espelho)** do quadro na própria conta: `CrmQuadro.chave` = id do quadro do dono. As etapas são por conta, com ids próprios, como sempre foram no CRM. Por isso fluxos, contatos e relatórios continuam por conta.
  - Na tela, o Luis e a Alessandra veem o mesmo "Agente IA". No banco são duas linhas com ids diferentes, ligadas pela `chave`.
- **Só quem está na equipe ganha etapas.** Quem está fora tem apenas uma linha de controle: espelho arquivado, `naEquipe=false`, sem nenhuma etapa.
  - Não aparece no Kanban, em `quadroId=all`, nem em `listar_quadros`, e não recebe leads.
  - As etapas são criadas quando a pessoa entra na equipe.
- **Ninguém entra sozinho na equipe.**
  - No "Novo quadro", os vendedores vêm desmarcados.
  - Vendedor que entra na empresa depois também não entra nos quadros existentes.
  - A exceção é a chamada antiga, sem `equipe` (API ou MCP `criar_quadro`): ela continua valendo para todos, como antes.
- **O Principal é de cada conta.** Não tem equipe e não é propagado.

## Etapas

- Digitar o nome de uma etapa no "Novo quadro" sempre cria uma etapa nova.
- Clicar no chip de uma etapa existente **copia** o nome e a cor. A original nunca é movida: continua no quadro dela, com os contatos.
- Fora do Principal, etapa sempre tem `quadroId`. Os caminhos que criam etapa "no quadro padrão" usam `crmQuadros.principalQuadroData`: se a conta tem Principal, a etapa vai para ele; se não tem, fica sem quadro, como antes.
- Gatilhos de fluxo, agentes e CAPI usam o **id** da etapa. O nome só é usado para mapear entre contas da mesma empresa: no Principal (como sempre foi) e entre o quadro do dono e os espelhos dele.

## Tags

- Tag continua sendo **por conta**: cada conta tem a sua, com id próprio.
- A `QUALIFICADO` de cada conta continua disparando LeadQualified como sempre.
- **Tag criada pelo dono** de uma empresa com quadros ligados passa a existir, com o mesmo nome e cor, em todas as contas da empresa que ainda não têm uma tag com esse nome (`crmDefaults.propagarTagEmpresa`, chamada em `POST /api/crm/tags`).
  - Nunca renomeia, recolore ou apaga tag de membro.
- O agente v2 já procura a tag pelo nome na conta do contato e a cria se faltar (`agents/crmOps.ensureTag`). A regra acima serve para a tag já aparecer nos seletores de fluxos e filtros de cada conta.

## Permissões no espelho

- **Apenas mover e adicionar tags** (`usar`): move os próprios contatos, põe tags e atende. Não cria, renomeia nem exclui etapas.
- **Controle total** (`editar_etapas`): também cria, renomeia, reordena e exclui etapas. A edição é feita no quadro do dono e propagada para a equipe.
- Criar quadro e mexer na equipe é sempre só do dono.

## MCP

- Scanner (`mcp/scanner/createScannerServer.js`): `listar_quadros`, `criar_quadro`, `criar_etapa`, `listar_recursos_crm_agente`.
  - Se o cliente continua mostrando a lista antiga, reconecte o conector: a lista de ferramentas fica em cache no cliente.
- crm vesto (`mcp/createServer.js`): `listar_quadros`, e `quadro` opcional em `resumo_funil`, `criar_etapa` e outras ferramentas. Sem `quadro`, a resposta é a mesma de antes (quadro padrão).

## Limpeza de produção (13/12/2026)

`backend/scripts/_quadros-limpeza-prod.js`: simula por padrão, salva backup em JSON antes de gravar e é idempotente. Veja o cabeçalho do script.
