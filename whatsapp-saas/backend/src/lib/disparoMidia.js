/** Foto ou vídeo do disparo: validado e convertido uma vez só, na criação. */

const { stripMediaBase64 } = require("./crmMedia")
const { prepareWhatsAppVideo } = require("./whatsappAudio")

const MB = 1024 * 1024
const LIMITE = { image: 5 * MB, video: 16 * MB }
/** Legenda de foto e vídeo é mais curta que mensagem de texto. */
const MAX_LEGENDA = 1024

/** @returns {{ midia }|{ erro }} midia: { tipo, mime, nome, dados: Buffer } */
async function prepararMidia({ tipo, mime, nome, base64 }) {
  let dados = Buffer.from(stripMediaBase64(base64) || "", "base64")
  if (!dados.length) return { erro: "Não foi possível ler o arquivo. Escolha de novo." }
  if (dados.length > LIMITE[tipo]) return { erro: `${tipo === "image" ? "A foto" : "O vídeo"} pode ter até ${LIMITE[tipo] / MB} MB.` }
  if (tipo === "image") {
    // Confere o conteúdo, não só a extensão.
    if (dados[0] === 0xff && dados[1] === 0xd8) mime = "image/jpeg"
    else if (dados.subarray(1, 4).toString("latin1") === "PNG") mime = "image/png"
    else return { erro: "Use foto em JPG ou PNG." }
    return { midia: { tipo, mime, nome: nome || `foto.${mime === "image/png" ? "png" : "jpg"}`, dados } }
  }
  if (dados.subarray(4, 8).toString("latin1") !== "ftyp") return { erro: "Use vídeo em MP4 ou MOV." }
  const pronto = await prepareWhatsAppVideo({ media: dados.toString("base64"), mimetype: mime, fileName: nome })
  dados = Buffer.from(pronto.base64, "base64")
  if (dados.length > LIMITE.video) return { erro: `O vídeo pode ter até ${LIMITE.video / MB} MB. Use um mais curto.` }
  return { midia: { tipo, mime: pronto.mimetype, nome: pronto.fileName, dados } }
}

module.exports = { prepararMidia, MAX_LEGENDA, LIMITE }
