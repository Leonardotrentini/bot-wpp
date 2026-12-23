// Nome e explicação de cada coisa que o agente pode fazer no painel.
export const TOOL_INFO = {
  add_tag: ['Adicionar tag', 'Com tags na lista, só essas podem ser usadas. Vazio: qualquer uma.'],
  remove_tag: ['Tirar tag', 'Com tags na lista, só essas podem ser tiradas.'],
  move_stage: ['Mudar de etapa', 'Com etapas marcadas, só essas valem. Nenhuma marcada: qualquer uma.'],
  escalar_humano: ['Passar para uma pessoa', 'Usa as regras de Quando chama uma pessoa.'],
  alertar_responsavel: ['Avisar o responsável', 'Manda aviso pelo WhatsApp sem parar o atendimento.'],
  agendar_follow_up: ['Combinar uma data', '"Me chama sexta": o agente volta na data pedida.'],
  anotar_contato: ['Anotar no contato', 'Preenche a ficha e os campos personalizados ligados a ela.'],
  enviar_atalho: ['Enviar atalho', 'Só os atalhos marcados. Nenhum marcado: não envia.'],
  enviar_link_catalogo: ['Enviar link do catálogo', 'Usa o link do catálogo ou os links de O que sabe.'],
  transcrever_audio: ['Ouvir áudio', 'Transcreve antes de responder. Ajustes em Áudio e imagem do cliente.'],
  ler_imagem: ['Ler imagem', 'Olha a foto antes de responder. Ajustes em Áudio e imagem do cliente.'],
  consultar_produto: ['Consultar produto', 'Procura preço, faixas e cores na lista de produtos.'],
}
