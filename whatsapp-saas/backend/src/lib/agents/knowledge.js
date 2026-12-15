/**
 * Base de conhecimento estruturada do agente v2 + sincronização com o Vesto Catálogo.
 *
 * O catálogo é lido pela API pública (chave "publishable", pública por design) do Supabase do Vesto Catálogo.
 * A sincronização grava os produtos no RASCUNHO do agente (vira parte da versão quando publicar).
 */

const { promptOfertas } = require("../offers")

const CATALOG_URL = process.env.VESTO_CATALOG_SUPABASE_URL || "https://olzgxpzhtipugyovivwv.supabase.co"
const CATALOG_KEY = process.env.VESTO_CATALOG_SUPABASE_KEY || "sb_publishable_CdiNjU6Cfc0Pf9G5nPG7kw_8RwaykoH" // chave publishable do Vesto Catálogo (pública por design, só leitura)
const CATALOG_SITE = process.env.VESTO_CATALOG_SITE_URL || "https://catalogovesto.vercel.app"

const NAMED_COLORS = [
  ["preto", "#000000"],
  ["preto", "#1a1a1a"],
  ["branco", "#ffffff"],
  ["off-white", "#fffff0"],
  ["off-white", "#f5f5f5"],
  ["cinza", "#808080"],
  ["chumbo", "#5d5a56"],
  ["mescla", "#b8b8b8"],
  ["azul royal", "#2563eb"],
  ["azul marinho", "#1a2744"],
  ["azul claro", "#93c5fd"],
  ["vermelho", "#dc2626"],
  ["vinho", "#7f1d1d"],
  ["rosa", "#f9a8d4"],
  ["pink", "#ec4899"],
  ["marrom", "#78350f"],
  ["caramelo", "#b45309"],
  ["bege", "#d6c7a1"],
  ["areia", "#b2ac88"],
  ["verde militar", "#2c5f34"],
  ["verde", "#16a34a"],
  ["amarelo", "#facc15"],
  ["laranja", "#f97316"],
  ["lilás", "#c4b5fd"],
  ["roxo", "#7c3aed"],
]

function hexToRgb(h) {
  const m = String(h || "").replace("#", "").match(/^([0-9a-f]{6})$/i)
  if (!m) return null
  const n = parseInt(m[1], 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

function colorName(hex) {
  const rgb = hexToRgb(hex)
  if (!rgb) return String(hex || "")
  let best = null
  for (const [name, h] of NAMED_COLORS) {
    const c = hexToRgb(h)
    const d = (c[0] - rgb[0]) ** 2 + (c[1] - rgb[1]) ** 2 + (c[2] - rgb[2]) ** 2
    if (!best || d < best.d) best = { name, d }
  }
  return best.name
}

function brl(v) {
  const n = Number(String(v ?? "").replace(",", "."))
  if (!Number.isFinite(n)) return String(v ?? "")
  return n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" })
}

/** Produto do catálogo → produto da base. */
function mapCatalogProduct(p) {
  const faixas = Array.isArray(p.volume_discounts)
    ? p.volume_discounts
        .filter((f) => f && f.minQty != null)
        .map((f) => ({ minQtd: Number(f.minQty), preco: Number(String(f.unitPrice).replace(",", ".")) }))
        .sort((a, b) => a.minQtd - b.minQtd)
    : []
  const cores = [...new Set((p.colors || []).map(colorName))]
  return {
    id: String(p.id || p.name),
    nome: String(p.name || "").trim(),
    categoria: p.category || "",
    preco: p.price != null ? Number(String(p.price).replace(",", ".")) : null,
    faixas,
    tamanhos: Array.isArray(p.sizes) ? p.sizes : [],
    cores,
    descricao: String(p.description || "").slice(0, 600),
    estoque: p.qty != null ? Number(p.qty) : null,
    ativo: true,
    origem: "catalogo",
  }
}

async function fetchCatalog(slug, { fetchImpl = fetch, url = CATALOG_URL, key = CATALOG_KEY } = {}) {
  const headers = { apikey: key, Authorization: `Bearer ${key}` }
  const cRes = await fetchImpl(`${url}/rest/v1/catalogs?slug=eq.${encodeURIComponent(slug)}&select=id,slug,is_published,brand`, { headers, signal: AbortSignal.timeout(20000) })
  if (!cRes.ok) throw Object.assign(new Error(`Catálogo indisponível (HTTP ${cRes.status}).`), { status: 502 })
  const cats = await cRes.json()
  const cat = Array.isArray(cats) ? cats[0] : null
  if (!cat) throw Object.assign(new Error(`Catálogo "${slug}" não encontrado.`), { status: 404, code: "CATALOG_NOT_FOUND" })
  if (cat.is_published === false) throw Object.assign(new Error(`Catálogo "${slug}" não está publicado.`), { status: 400, code: "CATALOG_UNPUBLISHED" })
  const pRes = await fetchImpl(
    `${url}/rest/v1/products?catalog_id=eq.${cat.id}&select=id,name,category,sizes,price,colors,description,volume_discounts,qty&order=sort_order`,
    { headers, signal: AbortSignal.timeout(20000) },
  )
  if (!pRes.ok) throw Object.assign(new Error(`Produtos indisponíveis (HTTP ${pRes.status}).`), { status: 502 })
  const prods = await pRes.json()
  return { catalog: cat, products: (Array.isArray(prods) ? prods : []).map(mapCatalogProduct), link: `${CATALOG_SITE}/catalog/${cat.slug}` }
}

/**
 * Mescla produtos do catálogo na base: substitui os de origem "catalogo", mantém os manuais.
 * Devolve a config nova e um resumo (novos, removidos, preço mudou).
 */
function mergeCatalog(config, fetched) {
  const prev = (config.conhecimento.produtos || []).filter((p) => p.origem === "catalogo")
  const manual = (config.conhecimento.produtos || []).filter((p) => p.origem !== "catalogo")
  const prevBy = new Map(prev.map((p) => [p.id, p]))
  const nextBy = new Map(fetched.products.map((p) => [p.id, p]))
  const resumo = {
    total: fetched.products.length,
    novos: fetched.products.filter((p) => !prevBy.has(p.id)).map((p) => p.nome),
    removidos: prev.filter((p) => !nextBy.has(p.id)).map((p) => p.nome),
    precoMudou: fetched.products.filter((p) => prevBy.has(p.id) && JSON.stringify([prevBy.get(p.id).preco, prevBy.get(p.id).faixas]) !== JSON.stringify([p.preco, p.faixas])).map((p) => p.nome),
  }
  // Preserva o "ativo" que o humano desligou no painel.
  const products = fetched.products.map((p) => (prevBy.has(p.id) ? { ...p, ativo: prevBy.get(p.id).ativo !== false } : p))
  const next = JSON.parse(JSON.stringify(config))
  next.conhecimento.produtos = [...products, ...manual]
  next.conhecimento.catalogo = {
    ...next.conhecimento.catalogo,
    slug: fetched.catalog.slug,
    ativo: true,
    ultimaSync: new Date().toISOString(),
    totalProdutos: products.length,
    link: next.conhecimento.catalogo.link || fetched.link,
  }
  return { config: next, resumo }
}

function ofertaValida(o, now = new Date()) {
  if (o.ativo === false) return false
  if (o.validaDe && new Date(o.validaDe) > now) return false
  if (o.validaAte && new Date(o.validaAte) < now) return false
  return true
}

function renderProduto(p) {
  const linhas = [`• ${p.nome}${p.categoria ? ` (${p.categoria})` : ""}${p.preco != null ? ` — ${brl(p.preco)} a unidade` : ""}`]
  if (p.faixas?.length) linhas.push(`  Por quantidade: ${p.faixas.map((f) => `a partir de ${f.minQtd} peças ${brl(f.preco)}`).join("; ")}`)
  if (p.tamanhos?.length) linhas.push(`  Tamanhos: ${p.tamanhos.join(", ")}`)
  if (p.cores?.length) linhas.push(`  Cores: ${p.cores.join(", ")}`)
  if (p.descricao) linhas.push(`  ${p.descricao.replace(/\s+/g, " ")}`)
  return linhas.join("\n")
}

/** Texto da base para o prompt (só o que vale agora: ofertas vencidas e produtos desligados ficam de fora). */
function renderKnowledge(config, now = new Date()) {
  const k = config.conhecimento || {}
  const out = []
  const prods = (k.produtos || []).filter((p) => p.ativo !== false)
  if (prods.length) out.push(`## Produtos e preços (fonte oficial — não invente outros)\n${prods.map(renderProduto).join("\n")}`)
  const r = k.regras || {}
  const regras = [
    ["Pedido mínimo", r.pedidoMinimo],
    ["Faixas / descontos", r.faixas],
    ["Pagamento", r.pagamento],
    ["Frete", r.frete],
    ["Prazos", r.prazos],
    ["Outras regras", r.outras],
  ].filter(([, v]) => String(v || "").trim())
  if (regras.length) out.push(`## Regras comerciais\n${regras.map(([a, b]) => `- ${a}: ${b}`).join("\n")}`)
  const roteiro = promptOfertas(k.ofertasRoteiro, { titulo: "## Ofertas com roteiro", acao: (g) => `use escalar_humano com o gatilho ${g}` })
  const ofertas = (k.ofertas || []).filter((o) => ofertaValida(o, now))
  if (ofertas.length) {
    out.push(`## Ofertas vigentes (${roteiro ? "só estas e as ofertas com roteiro" : "só estas"}; não ofereça nenhuma outra)\n${ofertas.map((o) => `- ${o.titulo}: ${o.descricao || ""}${o.validaAte ? ` (válida até ${new Date(o.validaAte).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" })})` : ""}`).join("\n")}`)
  }
  if (roteiro) out.push(roteiro)
  const links = [...(k.catalogo?.link ? [{ nome: "Catálogo", url: k.catalogo.link }] : []), ...(k.links || [])].filter((l) => l.url)
  if (links.length) out.push(`## Links\n${links.map((l) => `- ${l.nome}: ${l.url}${l.quando ? ` (usar quando: ${l.quando})` : ""}`).join("\n")}`)
  if ((k.faq || []).length) out.push(`## Perguntas frequentes\n${k.faq.filter((f) => f.pergunta).map((f) => `P: ${f.pergunta}\nR: ${f.resposta}`).join("\n\n")}`)
  if ((k.objecoes || []).length) out.push(`## Objeções e como responder\n${k.objecoes.filter((o) => o.objecao).map((o) => `- "${o.objecao}" → ${o.resposta}`).join("\n")}`)
  if (String(k.texto || "").trim()) out.push(`## Informações gerais\n${String(k.texto).trim()}`)
  for (const d of k.documentos || []) {
    if (d.texto) out.push(`## Documento: ${d.nome}\n${String(d.texto).slice(0, 30000)}`)
  }
  return out.join("\n\n")
}

function norm(s) {
  return String(s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
}

/** Ferramenta consultar_produto: busca por nome/categoria/cor/tamanho. */
function searchProducts(config, query, limit = 5) {
  const q = norm(query).split(/\s+/).filter((w) => w.length > 1)
  const prods = (config.conhecimento.produtos || []).filter((p) => p.ativo !== false)
  const scored = prods
    .map((p) => {
      const hay = norm([p.nome, p.categoria, (p.cores || []).join(" "), (p.tamanhos || []).join(" "), p.descricao].join(" "))
      const score = q.reduce((a, w) => a + (hay.includes(w) ? (norm(p.nome).includes(w) ? 3 : 1) : 0), 0)
      return { p, score }
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
  return scored.map(({ p }) => ({ nome: p.nome, preco: p.preco, faixas: p.faixas, tamanhos: p.tamanhos, cores: p.cores, estoque: p.estoque, descricao: p.descricao }))
}

module.exports = { fetchCatalog, mergeCatalog, renderKnowledge, searchProducts, mapCatalogProduct, colorName, ofertaValida, brl, CATALOG_SITE }
