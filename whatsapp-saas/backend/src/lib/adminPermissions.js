/**
 * Níveis de acesso da equipe da plataforma (painel de administração).
 * Quem é da equipe tem User.role = ADMIN + User.staffLevel. O servidor decide sempre por permissão,
 * nunca pelo nível direto: para mudar o que um nível pode fazer, edite só este arquivo.
 */

const PERMISSIONS = {
  "overview.view": { label: "Ver a visão geral", group: "Dados" },
  "companies.view": { label: "Ver empresas e indicadores", group: "Dados" },
  "users.view": { label: "Ver usuários", group: "Dados" },
  "revenue.view": { label: "Ver faturamento dos clientes", group: "Dados" },
  "analysis.view": { label: "Usar a Análise IA", group: "Dados" },
  "impersonate.view": { label: "Entrar na conta do cliente só para ver", group: "Contas dos clientes" },
  "impersonate.full": { label: "Entrar na conta do cliente com controle total", group: "Contas dos clientes" },
  "companies.manage": { label: "Criar e editar empresas e membros", group: "Contas dos clientes" },
  "users.manage": { label: "Criar e editar usuários, trocar senha", group: "Contas dos clientes" },
  "accounts.suspend": { label: "Suspender e reativar acesso", group: "Contas dos clientes" },
  "accounts.delete": { label: "Excluir empresas e usuários", group: "Contas dos clientes" },
  "plans.manage": { label: "Trocar plano", group: "Configuração" },
  "features.manage": { label: "Ligar recursos (Quadros, Scanner)", group: "Configuração" },
  "templates.manage": { label: "Salvar templates de agentes", group: "Configuração" },
  "infra.view": { label: "Ver servidores e conexões", group: "Infraestrutura" },
  "infra.manage": { label: "Criar servidor e rodar manutenção", group: "Infraestrutura" },
  "audit.view": { label: "Ver a auditoria", group: "Controle" },
  "team.manage": { label: "Gerenciar a equipe e os níveis", group: "Controle" },
}

const ALL = Object.keys(PERMISSIONS)
const BASE = ["overview.view", "companies.view", "users.view"]

const LEVELS = {
  SUPER: {
    label: "Dono da plataforma",
    description: "Acesso total, inclusive equipe e exclusões.",
    permissions: ALL,
  },
  GESTOR: {
    label: "Gestor",
    description: "Toca a operação do dia a dia. Não exclui contas nem mexe na equipe.",
    permissions: ALL.filter((p) => !["team.manage", "accounts.delete", "infra.manage"].includes(p)),
  },
  SUPORTE: {
    label: "Suporte",
    description: "Atende clientes: entra nas contas e corrige acessos. Não vê o faturamento geral, só as vendas da conta em que entrar.",
    permissions: [...BASE, "impersonate.view", "impersonate.full", "users.manage", "analysis.view", "infra.view"],
  },
  TECNICO: {
    label: "Técnico",
    description: "Cuida de servidores, conexões e recursos. Abre contas só para ver, inclusive as vendas delas.",
    permissions: [...BASE, "infra.view", "infra.manage", "features.manage", "impersonate.view"],
  },
  FINANCEIRO: {
    label: "Financeiro",
    description: "Vê faturamento e troca planos. Não entra nas contas.",
    permissions: [...BASE, "revenue.view", "plans.manage"],
  },
  ANALISTA: {
    label: "Analista",
    description: "Só consulta: vê indicadores e contas sem poder alterar. Dentro de uma conta, vê as vendas dela.",
    permissions: [...BASE, "impersonate.view", "analysis.view"],
  },
}

const LEVEL_KEYS = Object.keys(LEVELS)

/**
 * Nível efetivo. ADMIN sem nível = admin criado antes deste recurso → SUPER, para ninguém perder acesso
 * no deploy. O painel nunca cria ADMIN sem nível. Nível desconhecido = nenhuma permissão.
 */
function levelOf(user) {
  if (!user || user.role !== "ADMIN") return null
  if (user.staffLevel == null) return "SUPER"
  return LEVELS[user.staffLevel] ? user.staffLevel : null
}

function permissionsOf(user) {
  const level = levelOf(user)
  return level ? [...LEVELS[level].permissions] : []
}

function can(user, permission) {
  return permissionsOf(user).includes(permission)
}

/** Campos de equipe para as respostas de login/sessão (vazio para clientes). */
function staffSessionFields(user) {
  if (user?.role !== "ADMIN") return {}
  const level = levelOf(user)
  return { staffLevel: level, staffLabel: level ? LEVELS[level].label : null, permissions: permissionsOf(user) }
}

function catalog() {
  return {
    levels: LEVEL_KEYS.map((key) => ({ key, ...LEVELS[key] })),
    permissions: ALL.map((key) => ({ key, ...PERMISSIONS[key] })),
  }
}

module.exports = { PERMISSIONS, LEVELS, LEVEL_KEYS, levelOf, permissionsOf, can, staffSessionFields, catalog }
