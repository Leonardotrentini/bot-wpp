// Textos de tela dos agentes antigos. Os valores gravados não mudam.
export const MODES = {
  manual: 'Só quando alguém ligar na conversa',
  auto_new: 'Na primeira mensagem do cliente',
  auto_keyword: 'Quando o cliente usar uma palavra',
  auto_tag: 'Quando o contato tiver uma tag',
  auto_stage: 'Quando o contato estiver numa etapa do Funil',
}
export const TOOLS = {
  add_tag: 'Adicionar tag',
  remove_tag: 'Tirar tag',
  move_stage: 'Mudar de etapa no Funil',
  handoff: 'Passar para uma pessoa',
}

export function audienceText(agent, members = []) {
  const nameOf = (id) => members.find((m) => m.userId === id)?.name || 'uma pessoa da equipe'
  const number = agent?.numberScope === 'member' && agent?.numberUserId ? `No número de ${nameOf(agent.numberUserId)}` : 'Em todos os números'
  const board = agent?.boardScope === 'member' && agent?.boardUserId ? `, no quadro de ${nameOf(agent.boardUserId)}` : ''
  return `${number}${board}. ${MODES[agent?.activationMode] || MODES.manual}`
}
