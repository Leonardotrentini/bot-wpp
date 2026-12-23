/**
 * Confere o painel v2 inteiro num navegador de verdade, só com dados inventados.
 *   npm run dev:v2        (em outro terminal)
 *   npm run test:v2                     tudo
 *   npm run test:v2 -- chat,crm d,m     só algumas telas e tamanhos
 *   npm run test:v2 -- novas            só Metas, Checklist, Disparos e Administração
 *
 * Em cada tela mede: erro no console, vazamento lateral, contraste, texto menor que 12px,
 * alvo de toque pequeno, botão sem nome, e palavra proibida no texto. Depois repete com conta vazia,
 * servidor com erro, WhatsApp fora do ar e conta de vendedor.
 */
import { spawn } from 'node:child_process'
import { chromium } from 'playwright-core'

const BASE = process.env.BASE || `http://localhost:${process.env.PORT || 5180}`
const [only, sizes = 'd,t,m,s'] = process.argv.slice(2)
const SCREENS = {
  site: '/', entrar: '/login', cadastro: '/register', convite: '/accept-invite?token=x', termos: '/termos', privacidade: '/privacidade',
  inicio: '/dashboard', relatorio: '/dashboard?relatorio=1', personalizar: '/dashboard?relatorio=1&editar=1',
  mais: '/dashboard/mais', precisa: '/dashboard/precisa-de-voce', whatsapp: '/dashboard/connect',
  grupos: '/dashboard/groups', grupo: '/dashboard/groups/g1',
  conversas: '/dashboard/chat', conversa: '/dashboard/chat?c=mock-c1', esperando: '/dashboard/chat?filtro=esperando',
  funil: '/dashboard/crm', etapas: '/dashboard/crm?abrir=etapas', fluxos: '/dashboard/crm?tab=fluxos', agentes: '/dashboard/crm?tab=agentes', agendadas: '/dashboard/crm?tab=agendados',
  vendas: '/dashboard/sales', contatos: '/dashboard/members', envios: '/dashboard/automations', modelos: '/dashboard/automations/library', sequencias: '/dashboard/automations/cadences',
  anuncios: '/dashboard/integrations', analise: '/dashboard/analysis', ajustes: '/dashboard/settings',
  roteiros: '/dashboard/roteiros', roteirosprontos: '/dashboard/roteiros?aba=prontos&nicho=fitness', roteirofeito: '/dashboard/roteiros?id=rt1', mensagemfeita: '/dashboard/roteiros?id=rt2', mensagensprontas: '/dashboard/roteiros?aba=prontos&nicho=bones&formato=mensagem', meusroteiros: '/dashboard/roteiros?aba=meus',
  metas: '/dashboard/metas', metasVendedores: '/dashboard/metas', metasRanking: '/dashboard/metas', metasConfigurar: '/dashboard/metas', metasAvisos: '/dashboard/metas',
  checklist: '/dashboard/checklist', checklistLista: '/dashboard/checklist', checklistVendedor: '/dashboard/checklist', checklistRanking: '/dashboard/checklist', checklistPontos: '/dashboard/checklist',
  disparos: '/dashboard/disparos', disparosSairam: '/dashboard/disparos', disparoDetalhe: '/dashboard/disparos', disparoNovo: '/dashboard/disparos', disparoMensagem: '/dashboard/disparos', disparoRitmo: '/dashboard/disparos', disparoRevisao: '/dashboard/disparos',
  admin: '/dashboard/admin', adminEmpresas: '/dashboard/admin?aba=empresas', adminEmpresa: '/dashboard/admin?aba=empresas&empresa=ox5', adminUsuarios: '/dashboard/admin?aba=usuarios', adminEquipe: '/dashboard/admin?aba=equipe', adminAuditoria: '/dashboard/admin?aba=auditoria', adminServidores: '/dashboard/admin?aba=servidores',
}
/** Partes que não têm endereço próprio: o que tocar depois de abrir a tela. [papel, nome] ou uma função. */
const botao = (name) => ['button', name]
const aba = (name) => ['tab', name]
const NOVO = [botao('Novo disparo'), botao(/^Lojista \d/), botao(/^Feira de julho\s*45$/)]
const MENSAGEM = [...NOVO, botao('Continuar'), async (p) => { for (const [i, t] of ['{Oi|Olá} {primeiro_nome}, chegou reposição! Quer ver as fotos?', 'Oi, {primeiro_nome}. Separei novidades para a sua loja. Responda SAIR para não receber mais.'].entries()) await p.fill(`#variacao-${i}`, t) }]
const PASSOS = {
  checklistLista: [aba('Minha lista')], checklistVendedor: [aba('Equipe'), botao(/^Juliana/)], checklistRanking: [aba('Ranking')], checklistPontos: [aba('Pontos')],
  metasVendedores: [aba('Vendedores')], metasRanking: [aba('Ranking')], metasConfigurar: [aba('Configurar meta')], metasAvisos: [aba('Avisos')],
  disparosSairam: [botao('Não enviar')], disparoDetalhe: [botao('Black Friday do atacado')],
  disparoNovo: NOVO, disparoMensagem: MENSAGEM, disparoRitmo: [...MENSAGEM, botao('Continuar')], disparoRevisao: [...MENSAGEM, botao('Continuar'), botao('Revisar')],
}
const NOVAS = Object.keys(SCREENS).filter((n) => /^(metas|checklist|disparo|admin)/.test(n))
const VP = {
  d: { viewport: { width: 1440, height: 900 } },
  t: { viewport: { width: 768, height: 1024 }, hasTouch: true },
  m: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
  s: { viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true },
}
const PUBLIC = /^\/(login|register|accept|termos|privacidade|$)/
const MP = Number(process.env.MODE_PORT || 5011) // outra base permite duas baterias ao mesmo tempo
const MODES = { normal: [MP + 3, {}], vazio: [MP, { MOCK_EMPTY: '1' }], erro: [MP + 1, { MOCK_ERROR: '1' }], semwa: [MP + 2, { MOCK_OFFLINE_WA: '1' }] }

/** Roda dentro da página. */
function audit() {
  // No celular emulado, conteúdo largo demais estica innerWidth e esconderia o próprio vazamento: vale a largura do aparelho.
  const W = Math.min(innerWidth, screen.width)
  const els = [...document.querySelectorAll('body *')].filter((e) => e.offsetParent && !e.closest('[aria-hidden=true]') && getComputedStyle(e).visibility !== 'hidden')
  const name = (e) => (e.getAttribute('aria-label') || e.textContent || e.tagName).trim().slice(0, 28)
  const clipped = (e) => { for (let a = e.parentElement; a; a = a.parentElement) if (/auto|scroll|hidden|clip/.test(getComputedStyle(a).overflowX)) return true; return false }
  const lum = (c) => { const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }); return 0.2126 * r + 0.7152 * g + 0.0722 * b }
  const cv = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
  const rgb = (s) => { cv.clearRect(0, 0, 1, 1); cv.fillStyle = s; cv.fillRect(0, 0, 1, 1); const d = cv.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255] }
  const back = (e) => {
    const st = []
    for (let a = e; a; a = a.parentElement) { const s = getComputedStyle(a); if (s.backgroundImage !== 'none' && a !== document.body) return null; const c = rgb(s.backgroundColor); if (c[3] > 0) { st.push(c); if (c[3] > 0.99) break } }
    let r = [11, 13, 12]
    for (const c of st.reverse()) r = r.map((v, i) => v * (1 - c[3]) + c[i] * c[3])
    return r
  }
  const contraste = new Set(), miudo = new Set()
  for (const e of els.filter((x) => [...x.childNodes].some((n) => n.nodeType === 3 && n.data.trim()))) {
    const s = getComputedStyle(e), box = e.getBoundingClientRect(), size = parseFloat(s.fontSize)
    if (box.width < 2 || box.height < 2) continue
    if (size < 12 && !/^[A-Z0-9?+]{1,3}$/.test(e.textContent.trim())) miudo.add(`${name(e)} ${size}px`)
    if (e.closest(':disabled,[aria-disabled=true],.opacity-45,.opacity-50')) continue
    const B = back(e)
    if (!B) continue
    const c = rgb(s.color), x = lum(c.slice(0, 3).map((v, i) => v * c[3] + B[i] * (1 - c[3]))), y = lum(B)
    const k = (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
    if (k < (size >= 24 ? 3 : 4.5) - 0.05) contraste.add(`${name(e)} ${k.toFixed(1)}`)
  }
  const toque = W >= 1024 ? [] : els.filter((e) => e.matches('button,a[href],[role=tab],select') && !e.closest('p,li')).map((e) => [e, e.getBoundingClientRect()])
    .filter(([e, r]) => r.width > 1 && r.height > 1 && (r.height < 36 || r.width < 28) && getComputedStyle(e, '::after').position !== 'absolute').map(([e, r]) => `${name(e)} ${Math.round(r.width)}x${Math.round(r.height)}`)
  // Em Metas, 'lead' é o termo da conta de anúncios (custo por lead) e fica.
  const text = document.body.innerText.replace(location.pathname.endsWith('/metas') ? /leads?/gi : /novo lead|lead novo|lead vip/gi, '') // nomes que o usuário deu
  const out = {
    vazaLado: document.documentElement.scrollWidth > W ? [`${document.documentElement.scrollWidth}px`] : [],
    fora: els.filter((e) => e.getBoundingClientRect().right > W + 1 && !clipped(e)).map(name),
    contraste: [...contraste], miudo: [...miudo], toque,
    semNome: els.filter((e) => e.matches('button,a[href]') && !e.textContent.trim() && !e.getAttribute('aria-label') && !e.title && !e.closest('label')?.textContent.trim()).map((e) => e.outerHTML.slice(0, 80)),
    texto: text.match(/\b(undefined|NaN|null|\[object Object\]|Invalid Date|Kanban|leads?|JID|webhook|payload)\b/gi) || [],
    vazia: text.trim().length < 20 ? ['tela em branco'] : [],
  }
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v.length).map(([k, v]) => [k, [...new Set(v)].slice(0, 6)]))
}

const mocks = Object.values(MODES).map(([port, env]) => spawn(process.execPath, ['scripts/mock-api.mjs'], { env: { ...process.env, ...env, MOCK_PORT: String(port) }, stdio: 'ignore' }))
const stop = () => mocks.forEach((m) => m.kill())
process.on('exit', stop)
await new Promise((r) => setTimeout(r, 1200))
const browser = await chromium.launch({ channel: 'chrome' })
let failed = 0, total = 0

async function context(vp, { theme = 'dark', seller = false, mode = 'normal' } = {}) {
  const c = await browser.newContext({ ...VP[vp], locale: 'pt-BR', timezoneId: 'America/Sao_Paulo' })
  const outside = []
  await c.route((u) => /^https?:$/.test(u.protocol) && u.hostname !== 'localhost', (r) => { outside.push(r.request().url().slice(0, 80)); return r.abort() })
  await c.route((u) => u.hostname === 'localhost' && u.pathname.startsWith('/api/'), async (r) => {
    const u = new URL(r.request().url())
    try { await r.fulfill({ response: await r.fetch({ url: `http://localhost:${MODES[mode][0]}${u.pathname}${u.search}` }) }) } catch { await r.abort().catch(() => {}) }
  })
  await c.addInitScript(([t, s, pub]) => {
    const WS = window.WebSocket
    window.WebSocket = new Proxy(WS, { construct: (T, a) => (String(a[1]).includes('vite') ? Object.assign(new EventTarget(), { send() {}, close() {}, readyState: 0 }) : new T(...a)) })
    localStorage.setItem('vesto_theme', t)
    if (new RegExp(pub).test(location.pathname)) return
    localStorage.setItem('vg_auth_token', s ? 'mock-seller' : 'mock')
    if (!localStorage.getItem('vg_auth')) localStorage.setItem('vg_auth', JSON.stringify(s ? { id: 'u2', name: 'Juliana Prado', role: 'USER', orgRole: 'SELLER', orgId: 'o1' } : { id: 'u1', name: 'Carlos Mendes', role: 'ADMIN', orgRole: 'OWNER', orgId: 'o1' }))
  }, [theme, seller, PUBLIC.source])
  return { c, outside }
}

/** Espera o conteúdo chegar (até 12 s) e mais um instante para assentar. */
async function pronta(p) {
  await p.waitForFunction(() => document.body.innerText.trim().length > 60 && !document.querySelector('.v-skeleton, [aria-busy=true], main .animate-spin'), null, { timeout: 12000 }).catch(() => {})
  await p.waitForTimeout(900)
}

async function run(label, vp, names, opts = {}) {
  const { c, outside } = await context(vp, opts)
  const queue = [...names]
  await Promise.all([1, 2, 3, 4].map(async () => {
    for (let n = queue.shift(); n; n = queue.shift()) {
      total += 1
      const p = await c.newPage(), errors = new Set()
      p.on('pageerror', (e) => errors.add(`ERRO ${e.message.slice(0, 160)}`))
      p.on('console', (m) => m.type() === 'error' && !/socket|WebSocket|ERR_FAILED/i.test(m.text()) && !(opts.mode === 'erro' && /500/.test(m.text())) && !(opts.mode === 'vazio' && /404/.test(m.text())) && errors.add(`${m.text().slice(0, 140)} ${m.location().url?.slice(-60) || ''}`))
      let found
      try {
        await p.goto(BASE + SCREENS[n], { waitUntil: 'load' })
        await pronta(p)
        for (const passo of PASSOS[n] || []) {
          if (typeof passo === 'function') await passo(p)
          else {
            const alvo = p.getByRole(passo[0], { name: passo[1], exact: true }).first()
            // Conta vazia, com erro ou de vendedor não tem todas as partes: mede até onde dá. Na conta normal, faltar é erro.
            if ((opts.seller || ['vazio', 'erro'].includes(opts.mode)) && !(await alvo.isEnabled({ timeout: 1500 }).catch(() => false))) break
            await alvo.click({ timeout: 8000 })
          }
          await pronta(p)
        }
        found = await p.evaluate(audit)
      } catch (e) { found = { falhou: [e.message.slice(0, 140)] } }
      if (errors.size) found.console = [...errors].slice(0, 3)
      if (process.env.SHOTS) await p.screenshot({ path: `${process.env.SHOTS}/${label}-${vp}-${n}.png` }).catch(() => {})
      if (Object.keys(found).length) { failed += 1; console.log(`✗ ${label} ${vp} ${n}`, JSON.stringify(found)) }
      await p.close()
    }
  }))
  if (outside.length) console.log(`! ${label} ${vp} tentou sair para a internet:`, [...new Set(outside.map((u) => new URL(u).hostname))].join(', '))
  await c.close()
}

const names = only === 'medidas' ? [] : only === 'novas' ? NOVAS : only && only !== 'tudo' ? only.split(',') : Object.keys(SCREENS)
const inside = names.filter((n) => SCREENS[n].startsWith('/dashboard'))
for (const vp of sizes.split(',')) {
  await run('escuro', vp, names)
  await run('claro', vp, names, { theme: 'light' })
}
for (const vp of sizes.split(',').filter((v) => 'dm'.includes(v))) {
  for (const mode of ['vazio', 'erro', 'semwa']) await run(mode, vp, inside, { mode })
  await run('vendedor', vp, inside, { seller: true })
}
/** Medidas que o chefe de design pediu: o que a foto de uma largura só não mostra. */
async function medidas() {
  const conferir = (nome, ok, valor) => { total += 1; if (!ok) { failed += 1; console.log(`✗ medida ${nome}`, JSON.stringify(valor)) } }
  const abrir = async (p, url, sel) => { await p.goto(BASE + url, { waitUntil: 'load' }); await p.waitForSelector(sel, { timeout: 15000 }); await p.waitForTimeout(500) }
  const pc = await context('d'), p = await pc.c.newPage()
  try {
    // Em toda tabela, o nome aparece inteiro ou com 140 px à vista.
    const grupo = SCREENS.grupo.split('?')[0]
    const ADMIN = 'td:first-child .truncate' // as tabelas da administração não marcam o nome com data-nome
    const TABELAS = { vendas: '/dashboard/sales', contatos: '/dashboard/members', grupos: '/dashboard/groups', participantes: `${grupo}?tab=participantes`, usuarios: '/dashboard/admin?aba=usuarios', empresas: '/dashboard/admin?aba=empresas' }
    for (const [tela, url] of Object.entries(TABELAS)) {
      for (const width of [1024, 1100, 1280, 1366, 1440, 1920]) {
        await p.setViewportSize({ width, height: 900 })
        const nome = url.includes('/admin') ? ADMIN : 'td [data-nome]'
        await abrir(p, url, nome)
        const curtos = await p.$$eval(nome, (e) => e.filter((x) => x.clientWidth < 140 && (x.scrollWidth > x.clientWidth || x.clientWidth < 8)).map((x) => [x.textContent, x.clientWidth]))
        conferir(`nome em ${tela}, ${width}`, !curtos.length, curtos.slice(0, 3))
        const espremidas = await p.$$eval('th', (e) => e.filter((x) => x.offsetParent && x.textContent.trim() && !x.querySelector('.sr-only') && x.clientWidth < 56).map((x) => [x.textContent, x.clientWidth]))
        conferir(`colunas em ${tela}, ${width}`, !espremidas.length, espremidas)
      }
    }
    for (const width of [1024, 1279, 1280, 1440]) {
      await p.setViewportSize({ width, height: 800 })
      await abrir(p, '/dashboard/chat', '[data-conversation]')
      await p.click('[data-conversation]')
      await p.waitForSelector('[aria-label="Conversa aberta"]')
      const larga = await p.$eval('[aria-label="Conversa aberta"]', (e) => e.clientWidth)
      conferir(`largura da conversa, ${width}`, larga >= 360, larga)
    }
    // Início e Relatório contam os mesmos dias.
    const lido = async (url) => { await p.goto('about:blank'); const espera = p.waitForRequest((r) => /reports\/dashboard/.test(r.url())); await p.goto(BASE + url); const u = new URL((await espera).url()).searchParams; return [u.get('startDate'), u.get('endDate')].join() }
    const datas = [await lido('/dashboard'), await lido('/dashboard?relatorio=1')]
    conferir('datas de Início e Relatório', datas[0].length === 21 && datas[0] === datas[1], datas)
  } catch (e) { conferir('computador', false, e.message.slice(0, 160)) }
  await pc.c.close()
  const cel = await context('m'), m = await cel.c.newPage()
  try {
    await abrir(m, '/dashboard/chat', '[data-conversation]')
    await m.click('[data-conversation]')
    await m.click('[aria-label="Registrar venda"]')
    const fonte = await m.$eval('[data-grande]', (e) => getComputedStyle(e).fontSize)
    conferir('valor da venda no celular', fonte === '40px', fonte)
    await abrir(m, '/dashboard/crm?tab=fluxos', '[aria-label^="Mais opções de"]')
    await m.click('[aria-label^="Mais opções de"]')
    await m.waitForTimeout(500)
    const andou = () => m.evaluate(() => Math.max(...[...document.querySelectorAll('main, main *')].filter((e) => e.scrollWidth > e.clientWidth && getComputedStyle(e).overflowX !== 'auto').map((e) => e.scrollLeft), 0))
    conferir('lista de fluxos parada ao abrir as opções', (await andou()) === 0, 'andou')
    await m.keyboard.press('Escape')
    await m.waitForTimeout(500)
    conferir('lista de fluxos parada ao fechar as opções', (await andou()) === 0, 'andou')
  } catch (e) { conferir('celular', false, e.message.slice(0, 160)) }
  await cel.c.close()
}
if (!only || only === 'tudo' || only === 'medidas') await medidas()

await browser.close()
stop()
console.log(failed ? `\n${failed} de ${total} telas com algo a corrigir.` : `\nTudo certo: ${total} telas conferidas.`)
process.exit(failed ? 1 : 0)
