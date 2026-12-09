/** Fila por usuário: evita disparos simultâneos no mesmo WhatsApp (50 grupos = minutos de envio). */
const chains = new Map()

function enqueueUserSend(userId, task) {
  // Uma falha anterior não pode contaminar os próximos envios: só esperamos ela terminar.
  const prev = (chains.get(userId) || Promise.resolve()).catch(() => {})
  const result = prev
    .then(() => task())
    .catch((err) => {
      console.error("[send-queue]", userId, err?.message || err)
      throw err
    })
  // Elo interno nunca rejeita (sem "promessa sem tratamento") e sai do mapa quando é o último.
  const tail = result.then(
    () => {},
    () => {},
  )
  chains.set(userId, tail)
  tail.then(() => {
    if (chains.get(userId) === tail) chains.delete(userId)
  })
  return result
}

module.exports = { enqueueUserSend, _chains: chains }
