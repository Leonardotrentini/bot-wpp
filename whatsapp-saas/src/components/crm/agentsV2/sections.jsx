// Grupos do editor do agente. Cada bloco lê e escreve no RASCUNHO (cfg) via set(path, value).
import { useState } from 'react'
import { Eye, FileText, Plus, RefreshCw, Trash2, Wand2 } from 'lucide-react'
import { Button, IconButton } from '../../common/Button.jsx'
import { OffersEditor } from '../OffersEditor.jsx'
import { VoiceReplyFields } from './VoiceReplyFields.jsx'
import { RuleActionFields, RuleConditionFields } from '../RuleFields.jsx'
import { Field, TextInput, TextArea, NumberInput, SelectInput, Switch, ChipsInput, CheckList, ListEditor, SectionCard, Callout, Grid, decimalText, plural } from './ui.jsx'
import { alertLabel, friendly } from './groups.js'
import { TOOL_INFO } from './tools.js'

const DIAS = [
  ['seg', 'Segunda'],
  ['ter', 'Terça'],
  ['qua', 'Quarta'],
  ['qui', 'Quinta'],
  ['sex', 'Sexta'],
  ['sab', 'Sábado'],
  ['dom', 'Domingo'],
]
const EFFORT = { none: 'Nenhum', minimal: 'Mínimo', low: 'Baixo', medium: 'Médio', high: 'Alto', xhigh: 'Muito alto', max: 'Máximo' }
const ATUA = { agente: 'O agente atende', humano: 'Uma pessoa atende', encerrado: 'Encerrada' }
const UNIT = { min: ['minuto', 'minutos'], h: ['hora', 'horas'], d: ['dia', 'dias'] }
const depoisDe = (t) => `depois de ${plural(t.apos, ...(UNIT[t.unidade] || UNIT.d))}`

/** Data guardada em UTC, no formato e no horário deste computador para o campo de data. */
function localDateTime(iso) {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}

function errorFor(errors, path) {
  const e = errors.find((x) => x.path === path)
  return e ? friendly(e.msg) : null
}

function slugKey(s) {
  return String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 30)
}

/** Código provisório que ainda não existe na lista (excluir e adicionar não pode repetir). */
function freeKey(items, prefix) {
  let n = items.length + 1
  while (items.some((x) => x.key === `${prefix}${n}`)) n += 1
  return `${prefix}${n}`
}

/** Troca o código da etapa `i` e tudo que aponta para ela. Se outra etapa tem o mesmo código, o resto fica com ela. */
function renameStage(cfg, set, i, to) {
  const from = cfg.funil.estagios[i].key
  if (cfg.funil.estagios.some((s, j) => j !== i && s.key === from)) {
    set(`funil.estagios.${i}.key`, to)
    return
  }
  const swap = (k) => (k === from ? to : k)
  set('funil.estagios', cfg.funil.estagios.map((s) => ({
    ...s,
    key: swap(s.key),
    proximo: swap(s.proximo),
    ...(s.followUp?.ultimo ? { followUp: { ...s.followUp, ultimo: { ...s.followUp.ultimo, estagio: swap(s.followUp.ultimo.estagio) } } } : {}),
  })))
  if (cfg.funil.estagioInicial === from) set('funil.estagioInicial', to)
  if (cfg.posVenda?.estagio === from) set('posVenda.estagio', to)
  if ((cfg.humano?.gatilhos || []).some((g) => g.acao?.estagio === from)) {
    set('humano.gatilhos', cfg.humano.gatilhos.map((g) => (g.acao?.estagio === from ? { ...g, acao: { ...g.acao, estagio: to } } : g)))
  }
  if (cfg.mensagens?.abertura?.conversao === `estagio:${from}`) set('mensagens.abertura.conversao', `estagio:${to}`)
  if (cfg.ferramentas?.move_stage?.permitidas?.includes(from)) set('ferramentas.move_stage.permitidas', cfg.ferramentas.move_stage.permitidas.map(swap))
}

/** Troca o código da regra `i` e leva junto a mensagem de passagem dela e as ofertas que a usam no aceite. */
function renameRule(cfg, set, i, to) {
  const from = cfg.humano.gatilhos[i].key
  set(`humano.gatilhos.${i}.key`, to)
  if (cfg.humano.gatilhos.some((g, j) => j !== i && g.key === from)) return
  const by = cfg.mensagens?.passagem?.porGatilho
  if (by && from in by) set('mensagens.passagem.porGatilho', Object.fromEntries(Object.entries(by).map(([k, v]) => [k === from ? to : k, v])))
  const ofertas = cfg.conhecimento?.ofertasRoteiro || []
  if (ofertas.some((o) => o.regra === from)) set('conhecimento.ofertasRoteiro', ofertas.map((o) => (o.regra === from ? { ...o, regra: to } : o)))
}

/** Código de um item. Só grava quando é válido e único; enquanto isso, o texto fica no campo. */
function KeyInput({ value, taken, onRename }) {
  const [text, setText] = useState(null)
  const repeated = text != null && slugKey(text) !== value && taken.includes(slugKey(text))
  return (
    <>
      <TextInput
        value={text ?? value}
        onChange={(v) => {
          setText(v)
          const next = slugKey(v)
          if (next && next !== value && !taken.includes(next)) onRename(next)
        }}
        onBlur={() => setText(null)}
      />
      {repeated ? <span role="alert" className="mt-1.5 block text-xs text-err">Outro item já usa este código.</span> : null}
    </>
  )
}

/** Ao terminar de dar nome a um item novo, o código provisório vira um código com o nome. */
const keyFromName = (item, name, prefix, taken, rename) => {
  const next = slugKey(name)
  if (item.key.startsWith(prefix) && next && next !== item.key && !taken.includes(next)) rename(next)
}

function accountOptions(meta) {
  return (meta?.accounts || []).map((a) => ({
    value: a.userId,
    label: `${a.name}${a.phone ? ` · ${a.phone}` : ''}`,
    hint: a.isSdr ? 'Já é atendida pelo atendimento do sistema' : a.connected ? 'WhatsApp conectado' : 'WhatsApp desconectado',
    disabled: a.isSdr,
  }))
}

/**
 * Etapas que o agente pode usar. Quadros (só contas com a flag): etapas do quadro do funil (funil.quadroId)
 * na conta dona dele; nas demais contas, o quadro padrão. Conta sem quadros: todas, igual a antes.
 */
function stageOptionsFor(meta, contas, quadroId = null) {
  const names = new Map((meta?.accounts || []).map((a) => [a.userId, a.name]))
  const quadros = meta?.quadros || []
  const boardOf = new Map(quadros.map((q) => [q.id, q]))
  const alvo = quadroId ? boardOf.get(quadroId) : null
  const padraoOf = new Map(quadros.filter((q) => q.padrao).map((q) => [q.userId, q.id]))
  return (meta?.stages || [])
    .filter((s) => !contas?.length || contas.includes(s.userId))
    .filter((s) => {
      if (!s.quadroId) return true
      const want = alvo && alvo.userId === s.userId ? alvo.id : padraoOf.get(s.userId)
      return !want || s.quadroId === want
    })
    .map((s) => ({ value: s.id, label: `${s.name}${contas?.length > 1 ? ` (${names.get(s.userId) || 'conta'})` : ''}` }))
}

function tagNames(meta, contas) {
  const set = new Set((meta?.tags || []).filter((t) => !contas?.length || contas.includes(t.userId)).map((t) => t.name))
  return [...set]
}
const keyOptions = (cfg) => (cfg.funil.estagios || []).map((s) => ({ value: s.key, label: s.nome || s.key }))

/** Tempo + unidade, usado nas retomadas e no pós-venda. */
function WaitFields({ t, patch, units, error, path }) {
  return (
    <Field label="Depois de" error={error} path={path}>
      <div className="flex items-center gap-2">
        <NumberInput value={t.apos} onChange={(v) => patch({ apos: v })} min={1} />
        <div className="w-32">
          <SelectInput ariaLabel="Unidade" value={t.unidade} onChange={(v) => patch({ unidade: v })} options={units} />
        </div>
      </div>
    </Field>
  )
}
const UNITS_FU = [{ value: 'min', label: 'minutos' }, { value: 'h', label: 'horas' }, { value: 'd', label: 'dias' }]
const UNITS_PV = [{ value: 'h', label: 'horas' }, { value: 'd', label: 'dias' }]

/** De um mínimo a um máximo, numa linha só. */
function RangeFields({ label, hint, path, min, max, suffix, from, to, onFrom, onTo, error, limits }) {
  return (
    <Field label={label} hint={hint} path={path} error={error}>
      <div className="flex flex-wrap items-center gap-2 text-sm text-ink2">
        <NumberInput ariaLabel={`${label}, mínimo`} value={from} onChange={onFrom} min={min} max={limits?.[0] ?? max} />
        a
        <NumberInput ariaLabel={`${label}, máximo`} value={to} onChange={onTo} min={min} max={max} suffix={suffix} />
      </div>
    </Field>
  )
}

// ───────────────────────── Quem é ─────────────────────────
function QuemGroup({ cfg, set, meta, errors, keys, statusControl, name, onName }) {
  const id = cfg.identidade
  // Rascunhos antigos guardavam nomes que o servidor não aceita mais.
  const emoji = { nenhum: 'nunca', normal: 'livre' }[id.emoji] || id.emoji
  return (
    <>
      <SectionCard>
        <Field label="Nome" path="identidade.nome" error={errorFor(errors, 'identidade.nome')}>
          <TextInput value={id.nome} onChange={(v) => set('identidade.nome', v)} />
        </Field>
        <Field label="Como se apresenta" hint="Pode usar {{agente}} e {{empresa}}." path="identidade.apresentacao">
          <TextInput value={id.apresentacao} onChange={(v) => set('identidade.apresentacao', v)} />
        </Field>
        <Field label="Tom de voz" hint="Escreva como explicaria a uma pessoa nova na equipe." path="identidade.tom">
          <TextArea value={id.tom} onChange={(v) => set('identidade.tom', v)} rows={4} />
        </Field>
        {statusControl}
        <Field label="Empresa" path="identidade.empresa" error={errorFor(errors, 'identidade.empresa')}>
          <TextInput value={id.empresa} onChange={(v) => set('identidade.empresa', v)} />
        </Field>
        <Field label="Instruções gerais" hint="O que vale em toda conversa." path="identidade.instrucoes">
          <TextArea value={id.instrucoes} onChange={(v) => set('identidade.instrucoes', v)} rows={6} />
        </Field>
        <Field label="Nome na lista de agentes" hint="Só a equipe vê.">
          <TextInput value={name} onChange={onName} maxLength={80} />
        </Field>
      </SectionCard>
      <div>
        <SectionCard
          title="Ritmo das mensagens"
          summary={`Até ${plural(id.maxBaloes, 'mensagem', 'mensagens')} por resposta`}
          description="Como o agente divide e espaça as mensagens, igual a uma pessoa digitando."
          paths={['identidade.maxBaloes', 'identidade.intervalo', 'identidade.debounce', 'identidade.emoji']}
        >
          <Grid>
            <Field label="Máximo de mensagens por resposta" path="identidade.maxBaloes" error={errorFor(errors, 'identidade.maxBaloes')}>
              <NumberInput value={id.maxBaloes} onChange={(v) => set('identidade.maxBaloes', v)} min={1} max={6} />
            </Field>
            <Field label="Emoji" path="identidade.emoji" error={errorFor(errors, 'identidade.emoji')}>
              <SelectInput value={emoji} onChange={(v) => set('identidade.emoji', v)} options={[{ value: 'nunca', label: 'Nunca' }, { value: 'pouco', label: 'Pouco' }, { value: 'livre', label: 'À vontade' }]} />
            </Field>
          </Grid>
          <RangeFields
            label="Espera entre uma mensagem e outra"
            path="identidade.intervalo"
            error={errorFor(errors, 'identidade.intervalo')}
            min={0}
            max={60}
            limits={[30]}
            suffix="segundos"
            from={id.intervaloMinSeg}
            to={id.intervaloMaxSeg}
            onFrom={(v) => set('identidade.intervaloMinSeg', v)}
            onTo={(v) => set('identidade.intervaloMaxSeg', v)}
          />
          <RangeFields
            label="Esperar o cliente terminar de escrever"
            hint="Junta as mensagens que chegam seguidas."
            path="identidade.debounce"
            error={errorFor(errors, 'identidade.debounce')}
            min={3}
            max={180}
            limits={[120]}
            suffix="segundos"
            from={id.debounceMinSeg}
            to={id.debounceMaxSeg}
            onFrom={(v) => set('identidade.debounceMinSeg', v)}
            onTo={(v) => set('identidade.debounceMaxSeg', v)}
          />
        </SectionCard>
        <VoiceReplyFields voz={cfg.midia.voz} piloto={cfg.escopo.piloto} set={set} meta={meta} keys={keys} />
      </div>
    </>
  )
}

// ───────────────────────── O que sabe ─────────────────────────
function SabeGroup({ cfg, set, errors, onCatalogSync, syncing, onExtractDoc }) {
  const k = cfg.conhecimento
  const m = cfg.mensagens
  const [slug, setSlug] = useState(k.catalogo.slug || '')
  const [reading, setReading] = useState(false)
  const faixasText = (p) => (p.faixas || []).map((f) => `${f.minQtd}: ${decimalText(f.preco)}`).join('; ')
  const parseFaixas = (t) =>
    String(t || '')
      // Aceita ponto e vírgula, ou vírgula seguida de outra quantidade; a vírgula dos centavos fica.
      .split(/;|,\s*(?=\d+\s*:)/)
      .map((x) => x.split(':').map((y) => Number(String(y).replace(',', '.').trim())))
      .filter(([a, b]) => a > 0 && b > 0)
      .map(([minQtd, preco]) => ({ minQtd, preco }))
  const produtos = k.produtos || []
  const regrasCheias = Object.values(k.regras || {}).filter((v) => String(v || '').trim()).length
  const gatilhos = (cfg.humano.gatilhos || []).map((g) => g.key)
  const convOpts = [
    { value: 'respondeu', label: 'O cliente respondeu' },
    ...(cfg.funil.estagios || []).map((s) => ({ value: `estagio:${s.key}`, label: `Chegou em ${s.nome}` })),
    ...(cfg.funil.qualificado?.tag ? [{ value: `tag:${cfg.funil.qualificado.tag}`, label: `Ganhou a tag ${cfg.funil.qualificado.tag}` }] : []),
  ]
  const pickDoc = (e) => {
    const input = e.target
    if (!input.files?.[0]) return
    setReading(true)
    onExtractDoc(input.files[0]).finally(() => {
      input.value = ''
      setReading(false)
    })
  }
  return (
    <>
      <SectionCard>
        <Field label="O que o agente precisa saber" hint="Escreva livremente: sobre a loja, o que vende, como trabalha." path="conhecimento.texto">
          <TextArea value={k.texto} onChange={(v) => set('conhecimento.texto', v)} rows={6} />
        </Field>
        <Field label="Documentos" path="conhecimento.documentos">
          {(k.documentos || []).length > 0 && (
            <ul className="mb-2.5 divide-y divide-line rounded-xl border border-line bg-s1">
              {k.documentos.map((d, i) => (
                <li key={i} className="flex min-h-12 items-center gap-2.5 pl-3.5 pr-1.5 text-sm">
                  <FileText size={18} strokeWidth={1.6} className="shrink-0 text-ink3" aria-hidden />
                  <span className="min-w-0 flex-1 truncate text-ink">{d.nome}</span>
                  <span className="shrink-0 text-xs text-ink3">{(d.texto || '').length.toLocaleString('pt-BR')} letras</span>
                  <IconButton icon={Trash2} size={18} label={`Remover ${d.nome}`} onClick={() => set('conhecimento.documentos', k.documentos.filter((_, j) => j !== i))} />
                </li>
              ))}
            </ul>
          )}
          <label className={`inline-flex h-8 cursor-pointer items-center gap-2 rounded-lg border border-line bg-s1 px-3 text-sm font-semibold text-ink focus-within:border-go hover:bg-s2 max-lg:h-10 ${reading ? 'pointer-events-none opacity-60' : ''}`}>
            <Plus size={16} strokeWidth={1.6} aria-hidden /> {reading ? 'Lendo o arquivo…' : 'PDF ou texto'}
            <input type="file" accept=".pdf,.txt,application/pdf,text/plain" className="sr-only" disabled={reading} onChange={pickDoc} />
          </label>
        </Field>
      </SectionCard>
      <div>
        <SectionCard title="Regras comerciais" summary={regrasCheias ? `${regrasCheias} de 6 preenchidas` : 'Pedido mínimo, pagamento, frete, prazos'} paths={['conhecimento.regras']}>
          <Grid>
            {[
              ['pedidoMinimo', 'Pedido mínimo'],
              ['faixas', 'Faixas e descontos'],
              ['pagamento', 'Pagamento'],
              ['frete', 'Frete'],
              ['prazos', 'Prazos'],
              ['outras', 'Outras regras'],
            ].map(([key, label]) => (
              <Field key={key} label={label}>
                <TextArea value={k.regras[key]} onChange={(v) => set(`conhecimento.regras.${key}`, v)} rows={2} />
              </Field>
            ))}
          </Grid>
        </SectionCard>
        <SectionCard
          title="Produtos e catálogo"
          summary={produtos.length ? plural(produtos.length, 'produto', 'produtos') : 'Nenhum produto ainda'}
          description="Puxe do catálogo Vesto ou cadastre à mão. Produto desligado não é oferecido."
          paths={['conhecimento.catalogo', 'conhecimento.produtos']}
        >
          <Field
            label="Catálogo Vesto"
            path="conhecimento.catalogo.slug"
            error={errorFor(errors, 'conhecimento.catalogo.slug')}
            hint={
              k.catalogo.ultimaSync
                ? `Atualizado em ${new Date(k.catalogo.ultimaSync).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}, com ${plural(k.catalogo.totalProdutos, 'produto', 'produtos')}.${k.catalogo.link ? ` ${k.catalogo.link}` : ''}`
                : 'O nome que aparece no fim do endereço do catálogo.'
            }
          >
            <div className="flex gap-2">
              <TextInput value={slug} onChange={setSlug} placeholder="Ex.: baseset" />
              <Button variant="secondary" onClick={() => onCatalogSync(slug)} disabled={!slug} loading={syncing}>
                {syncing ? 'Atualizando' : <><RefreshCw size={16} strokeWidth={1.6} aria-hidden /> Atualizar</>}
              </Button>
            </div>
          </Field>
          <Field label="Link do catálogo enviado ao cliente" path="conhecimento.catalogo.link">
            <TextInput value={k.catalogo.link} onChange={(v) => set('conhecimento.catalogo.link', v)} />
          </Field>
          <Field label="Produtos">
            <ListEditor
              path="conhecimento.produtos"
              items={k.produtos || []}
              onChange={(v) => set('conhecimento.produtos', v)}
              collapsible
              itemTitle={(p) => `${p.nome || 'Produto sem nome'}${p.preco != null ? `, R$ ${Number(p.preco).toFixed(2).replace('.', ',')}` : ''}${p.ativo === false ? ' (desligado)' : ''}`}
              newItem={() => ({ id: `manual_${Date.now()}`, nome: '', categoria: '', preco: null, faixas: [], tamanhos: [], cores: [], descricao: '', ativo: true, origem: 'manual' })}
              addLabel="Produto"
              renderItem={(p, patch) => (
                <>
                  {p.origem === 'catalogo' && <p className="text-xs text-ink3">Veio do catálogo. Para mudar os dados, mude lá e atualize aqui.</p>}
                  <Switch checked={p.ativo !== false} onChange={(v) => patch({ ativo: v })} label="Oferecer este produto" />
                  <Field label="Nome">
                    <TextInput value={p.nome} onChange={(v) => patch({ nome: v })} disabled={p.origem === 'catalogo'} />
                  </Field>
                  <Grid>
                    <Field label="Preço por peça (R$)">
                      <NumberInput value={p.preco} onChange={(v) => patch({ preco: v })} step={0.01} disabled={p.origem === 'catalogo'} />
                    </Field>
                    <Field label="Preço por quantidade" hint="Quantidade: preço. Ex.: 10: 29,90; 50: 27,90">
                      <FaixasInput text={faixasText(p)} parse={parseFaixas} onChange={(faixas) => patch({ faixas })} disabled={p.origem === 'catalogo'} />
                    </Field>
                    <Field label="Cores">
                      <ChipsInput value={p.cores || []} onChange={(v) => patch({ cores: v })} disabled={p.origem === 'catalogo'} />
                    </Field>
                    <Field label="Tamanhos">
                      <ChipsInput value={p.tamanhos || []} onChange={(v) => patch({ tamanhos: v })} disabled={p.origem === 'catalogo'} />
                    </Field>
                  </Grid>
                  <Field label="Descrição">
                    <TextArea value={p.descricao} onChange={(v) => patch({ descricao: v })} rows={2} disabled={p.origem === 'catalogo'} />
                  </Field>
                </>
              )}
            />
          </Field>
        </SectionCard>
        <SectionCard title="Perguntas frequentes" summary={plural((k.faq || []).length, 'pergunta', 'perguntas')} paths={['conhecimento.faq']}>
          <ListEditor
            path="conhecimento.faq"
            items={k.faq || []}
            onChange={(v) => set('conhecimento.faq', v)}
            collapsible
            itemTitle={(f) => f.pergunta || 'Pergunta nova'}
            newItem={{ pergunta: '', resposta: '' }}
            addLabel="Pergunta"
            renderItem={(f, patch) => (
              <>
                <Field label="Pergunta">
                  <TextInput value={f.pergunta} onChange={(v) => patch({ pergunta: v })} />
                </Field>
                <Field label="Resposta">
                  <TextArea value={f.resposta} onChange={(v) => patch({ resposta: v })} rows={2} />
                </Field>
              </>
            )}
          />
        </SectionCard>
        <SectionCard title="Objeções" summary={plural((k.objecoes || []).length, 'objeção', 'objeções')} paths={['conhecimento.objecoes']}>
          <ListEditor
            path="conhecimento.objecoes"
            items={k.objecoes || []}
            onChange={(v) => set('conhecimento.objecoes', v)}
            collapsible
            itemTitle={(o) => o.objecao || 'Objeção nova'}
            newItem={{ objecao: '', resposta: '' }}
            addLabel="Objeção"
            renderItem={(o, patch) => (
              <>
                <Field label="O cliente diz">
                  <TextInput value={o.objecao} onChange={(v) => patch({ objecao: v })} placeholder='Ex.: "tá caro"' />
                </Field>
                <Field label="Como responder">
                  <TextArea value={o.resposta} onChange={(v) => patch({ resposta: v })} rows={2} />
                </Field>
              </>
            )}
          />
        </SectionCard>
        <SectionCard title="Ofertas com validade" summary={plural((k.ofertas || []).length, 'oferta', 'ofertas')} description="Depois da data, a oferta some sozinha do que o agente sabe." paths={['conhecimento.ofertas']}>
          <ListEditor
            path="conhecimento.ofertas"
            items={k.ofertas || []}
            onChange={(v) => set('conhecimento.ofertas', v)}
            collapsible
            itemTitle={(o) => `${o.titulo || 'Oferta nova'}${o.validaAte ? `, até ${new Date(o.validaAte).toLocaleDateString('pt-BR')}` : ''}${o.ativo === false ? ' (desligada)' : ''}`}
            newItem={{ titulo: '', descricao: '', validaDe: null, validaAte: null, ativo: true }}
            addLabel="Oferta"
            renderItem={(o, patch, i) => (
              <>
                <Switch checked={o.ativo !== false} onChange={(v) => patch({ ativo: v })} label="Ligada" />
                <Field label="Título">
                  <TextInput value={o.titulo} onChange={(v) => patch({ titulo: v })} />
                </Field>
                <Field label="Descrição">
                  <TextArea value={o.descricao} onChange={(v) => patch({ descricao: v })} rows={2} />
                </Field>
                <Grid>
                  <Field label="Vale a partir de">
                    <TextInput type="date" value={o.validaDe ? String(o.validaDe).slice(0, 10) : ''} onChange={(v) => patch({ validaDe: v ? `${v}T00:00:00-03:00` : null })} />
                  </Field>
                  <Field label="Vale até" path={`conhecimento.ofertas.${i}.validaAte`} error={errorFor(errors, `conhecimento.ofertas.${i}.validaAte`)}>
                    <TextInput type="date" value={o.validaAte ? String(o.validaAte).slice(0, 10) : ''} onChange={(v) => patch({ validaAte: v ? `${v}T23:59:59-03:00` : null })} />
                  </Field>
                </Grid>
              </>
            )}
          />
        </SectionCard>
        <SectionCard title="Ofertas com roteiro" summary={plural((k.ofertasRoteiro || []).length, 'oferta', 'ofertas')} description="Preço, passos em ordem, dúvidas e a regra que avisa uma pessoa quando o cliente aceita." paths={['conhecimento.ofertasRoteiro']}>
          {errorFor(errors, 'conhecimento.ofertasRoteiro') && <Callout tone="error">{errorFor(errors, 'conhecimento.ofertasRoteiro')}</Callout>}
          <OffersEditor
            path="conhecimento.ofertasRoteiro"
            value={k.ofertasRoteiro || []}
            onChange={(v) => set('conhecimento.ofertasRoteiro', v)}
            rules={cfg.humano.gatilhos || []}
            error={(p) => errorFor(errors, `conhecimento.ofertasRoteiro.${p}`)}
          />
        </SectionCard>
        <SectionCard title="Links" summary={plural((k.links || []).length, 'link', 'links')} paths={['conhecimento.links']}>
          <ListEditor
            path="conhecimento.links"
            items={k.links || []}
            onChange={(v) => set('conhecimento.links', v)}
            collapsible
            itemTitle={(l) => l.nome || l.url || 'Link novo'}
            newItem={{ nome: '', url: '', quando: '' }}
            addLabel="Link"
            renderItem={(l, patch) => (
              <>
                <Grid>
                  <Field label="Nome">
                    <TextInput value={l.nome} onChange={(v) => patch({ nome: v })} />
                  </Field>
                  <Field label="Endereço">
                    <TextInput value={l.url} onChange={(v) => patch({ url: v })} placeholder="https://" />
                  </Field>
                </Grid>
                <Field label="Quando usar">
                  <TextInput value={l.quando} onChange={(v) => patch({ quando: v })} />
                </Field>
              </>
            )}
          />
        </SectionCard>
        <SectionCard
          title="Primeira mensagem"
          summary={m.abertura.ativo ? `Pronta, com ${plural((m.abertura.variantes || []).length, 'versão', 'versões')}` : 'O agente escreve na hora'}
          description="Resposta pronta para conversa nova, sem gastar IA. Com mais de uma versão, elas são sorteadas e a Atividade mostra qual funciona melhor."
          paths={['mensagens.abertura']}
        >
          {errorFor(errors, 'mensagens.abertura') && <Callout tone="error">{errorFor(errors, 'mensagens.abertura')}</Callout>}
          <Switch checked={m.abertura.ativo} onChange={(v) => set('mensagens.abertura.ativo', v)} label="Usar primeira mensagem pronta" />
          <Field label="Funcionou quando" path="mensagens.abertura.conversao" error={errorFor(errors, 'mensagens.abertura.conversao')}>
            <SelectInput value={m.abertura.conversao} onChange={(v) => set('mensagens.abertura.conversao', v)} options={convOpts} />
          </Field>
          <ListEditor
            path="mensagens.abertura.variantes"
            items={m.abertura.variantes || []}
            onChange={(v) => set('mensagens.abertura.variantes', v)}
            itemTitle={(v) => `Versão ${v.key}${v.ativo === false ? ' (desligada)' : ''}`}
            newItem={(items) => ({ key: ['A', 'B', 'C', 'D'].find((k) => !items.some((x) => x.key === k)), ativo: true, baloes: [''] })}
            max={4}
            addLabel="Versão"
            renderItem={(v, patch) => (
              <>
                <Switch checked={v.ativo !== false} onChange={(x) => patch({ ativo: x })} label="Ligada" />
                <Field label="Mensagens" hint="Uma linha em branco separa uma mensagem da outra. Pode usar {{nome}}, {{agente}}, {{empresa}}.">
                  <TextArea value={(v.baloes || []).join('\n\n')} onChange={(x) => patch({ baloes: x.split(/\n\s*\n/) })} rows={4} />
                </Field>
              </>
            )}
          />
        </SectionCard>
        <SectionCard
          title="Mensagem ao passar para uma pessoa"
          summary={m.passagem.padrao || 'Sem mensagem'}
          description="O que o agente diz ao cliente quando passa a conversa. {{responsavel}} e {{quando}} (horário da equipe) são preenchidos."
          paths={['mensagens.passagem']}
        >
          <Field label="Mensagem padrão" path="mensagens.passagem.padrao">
            <TextArea value={m.passagem.padrao} onChange={(v) => set('mensagens.passagem.padrao', v)} rows={2} />
          </Field>
          {gatilhos.length > 0 && <p className="text-sm text-ink2">Por motivo, se quiser dizer algo diferente. Vazio usa a padrão, e a regra com mensagem própria não usa estas.</p>}
          {gatilhos.map((g) => (
            <Field key={g} label={cfg.humano.gatilhos.find((x) => x.key === g)?.nome || g}>
              <TextArea value={m.passagem.porGatilho?.[g] || ''} onChange={(v) => set(`mensagens.passagem.porGatilho.${g}`, v)} rows={2} />
            </Field>
          ))}
        </SectionCard>
        <SectionCard title="Outras mensagens" summary="Se a IA falhar e fora do horário" paths={['mensagens.reserva', 'mensagens.foraHorario']}>
          <Field label="Se a IA falhar" hint="Uma por linha. O agente nunca fica mudo." path="mensagens.reserva">
            <TextArea value={(m.reserva || []).join('\n')} onChange={(v) => set('mensagens.reserva', v.split('\n'))} rows={3} />
          </Field>
          <Field label="Fora do horário da equipe" hint="Entra no lugar de {{quando}} na mensagem de passagem. Sem {{quando}}, vai no fim dela." path="mensagens.foraHorario">
            <TextInput value={m.foraHorario} onChange={(v) => set('mensagens.foraHorario', v)} />
          </Field>
        </SectionCard>
        <SectionCard title="Frases de anúncio" summary={plural((m.frasesAnuncio || []).length, 'frase', 'frases')} description="Se a primeira mensagem do cliente tiver a frase, o agente sabe de qual anúncio veio." paths={['mensagens.frasesAnuncio']}>
          <ListEditor
            path="mensagens.frasesAnuncio"
            items={m.frasesAnuncio || []}
            onChange={(v) => set('mensagens.frasesAnuncio', v)}
            collapsible
            itemTitle={(f) => f.frase || 'Frase nova'}
            newItem={{ frase: '', instrucao: '' }}
            addLabel="Frase"
            renderItem={(f, patch) => (
              <>
                <Field label="Frase">
                  <TextInput value={f.frase} onChange={(v) => patch({ frase: v })} />
                </Field>
                <Field label="O que fazer">
                  <TextInput value={f.instrucao} onChange={(v) => patch({ instrucao: v })} />
                </Field>
              </>
            )}
          />
        </SectionCard>
      </div>
    </>
  )
}

/** Guarda o texto enquanto a pessoa digita: "10:" ainda não é uma faixa, mas não pode sumir. */
function FaixasInput({ text, parse, onChange, disabled }) {
  const [typed, setTyped] = useState(null)
  return (
    <div onBlur={() => setTyped(null)}>
      <TextInput
        value={typed ?? text}
        disabled={disabled}
        onChange={(v) => {
          setTyped(v)
          onChange(parse(v))
        }}
      />
    </div>
  )
}

// ───────────────────────── Como vende ─────────────────────────
function VendeGroup({ cfg, set, meta, errors, onCreateMissing }) {
  const estagios = cfg.funil.estagios || []
  const f = cfg.followUp
  const stageOpts = stageOptionsFor(meta, cfg.escopo.contas, cfg.funil.quadroId)
  const keyOpts = keyOptions(cfg)
  const missing = estagios.filter((s) => !s.etapaId).length
  const tags = tagNames(meta, cfg.escopo.contas)
  const comRetomada = estagios.filter((s) => s.quemAtua === 'agente' && s.followUp?.ativo).length
  const q = cfg.funil.qualificado
  return (
    <>
      <SectionCard
        title="Etapas da conversa"
        description="O caminho do primeiro oi até a venda. Cada uma liga numa etapa do seu Funil."
        right={
          missing > 0 && cfg.escopo.contas.length > 0 ? (
            <Button size="sm" variant="secondary" onClick={onCreateMissing}>
              <Wand2 size={16} strokeWidth={1.6} aria-hidden /> Criar {missing === 1 ? 'a que falta' : `as ${missing} que faltam`}
            </Button>
          ) : null
        }
      >
        {!cfg.escopo.contas.length && <Callout tone="warn">Escolha as contas em Onde atende para ligar as etapas ao Funil.</Callout>}
        {errorFor(errors, 'funil.estagios') && <Callout tone="error">{errorFor(errors, 'funil.estagios')}</Callout>}
        <Grid>
          {(meta?.quadros || []).some((x) => cfg.escopo.contas.includes(x.userId)) ? (
            <Field label="Quadro do Funil" path="funil.quadroId">
              <SelectInput
                value={cfg.funil.quadroId || ''}
                onChange={(v) => set('funil.quadroId', v || null)}
                options={(meta.quadros || [])
                  .filter((x) => cfg.escopo.contas.includes(x.userId))
                  .map((x) => ({ value: x.id, label: `${x.nome}${x.padrao ? ' (padrão)' : ''}${x.entradaDeLeads ? ', recebe contatos novos' : ''}` }))}
                placeholder="Quadro padrão"
              />
            </Field>
          ) : null}
          <Field label="Começa em" path="funil.estagioInicial" error={errorFor(errors, 'funil.estagioInicial')}>
            <SelectInput value={cfg.funil.estagioInicial} onChange={(v) => set('funil.estagioInicial', v)} options={keyOpts} />
          </Field>
        </Grid>
        <ListEditor
          path="funil.estagios"
          items={estagios}
          onChange={(v) => set('funil.estagios', v)}
          collapsible
          itemTitle={(s) => s.nome || s.key}
          itemNote={(s) => `${ATUA[s.quemAtua] || s.quemAtua}${s.etapaId ? '' : ', sem etapa no Funil'}`}
          newItem={(items) => ({ key: freeKey(items, 'estagio_'), nome: 'Nova etapa', etapaId: null, objetivo: '', instrucoes: '', criterioSaida: '', proximo: null, aoSair: { addTags: [], removeTags: [], etapaId: null }, quemAtua: 'agente', mensagemEntrada: '', followUp: { ativo: false, toques: [], ultimo: { estagio: null, addTags: [], etapaId: null } } })}
          addLabel="Etapa"
          renderItem={(s, patch, i) => (
            <>
              <Grid>
                <Field label="Nome" path={`funil.estagios.${i}.nome`} error={errorFor(errors, `funil.estagios.${i}.nome`)}>
                  <TextInput value={s.nome} onChange={(v) => patch({ nome: v })} onBlur={() => keyFromName(s, s.nome, 'estagio_', estagios.map((x) => x.key), (to) => renameStage(cfg, set, i, to))} />
                </Field>
                <Field label="Quem atende" path={`funil.estagios.${i}.quemAtua`} error={errorFor(errors, `funil.estagios.${i}.quemAtua`)}>
                  <SelectInput value={s.quemAtua} onChange={(v) => patch({ quemAtua: v })} options={[{ value: 'agente', label: 'O agente' }, { value: 'humano', label: 'Uma pessoa (o agente para)' }, { value: 'encerrado', label: 'Ninguém, está encerrada' }]} />
                </Field>
                <Field label="Etapa no Funil" path={`funil.estagios.${i}.etapaId`} error={errorFor(errors, `funil.estagios.${i}.etapaId`)}>
                  <SelectInput value={s.etapaId} onChange={(v) => patch({ etapaId: v, etapaNome: stageOpts.find((o) => o.value === v)?.label || s.etapaNome })} options={stageOpts} placeholder="Nenhuma" />
                </Field>
                <Field label="Próxima etapa" path={`funil.estagios.${i}.proximo`} error={errorFor(errors, `funil.estagios.${i}.proximo`)}>
                  <SelectInput value={s.proximo} onChange={(v) => patch({ proximo: v })} options={keyOpts.filter((o) => o.value !== s.key)} placeholder="Nenhuma" />
                </Field>
              </Grid>
              {s.quemAtua === 'agente' && (
                <>
                  <Field label="O que o agente precisa conseguir">
                    <TextArea value={s.objetivo} onChange={(v) => patch({ objetivo: v })} rows={2} />
                  </Field>
                  <Field label="Como agir">
                    <TextArea value={s.instrucoes} onChange={(v) => patch({ instrucoes: v })} rows={3} />
                  </Field>
                  <Field label="Quando avançar">
                    <TextArea value={s.criterioSaida} onChange={(v) => patch({ criterioSaida: v })} rows={2} />
                  </Field>
                  <Field label="Mensagem ao entrar (opcional)">
                    <TextInput value={s.mensagemEntrada} onChange={(v) => patch({ mensagemEntrada: v })} />
                  </Field>
                </>
              )}
              {s.quemAtua !== 'agente' && (
                <Field label="Descrição">
                  <TextArea value={s.objetivo} onChange={(v) => patch({ objetivo: v })} rows={2} />
                </Field>
              )}
              <Grid>
                <Field label="Ao sair, pôr as tags">
                  <ChipsInput value={s.aoSair?.addTags || []} onChange={(v) => patch({ aoSair: { ...s.aoSair, addTags: v } })} suggestions={tags} />
                </Field>
                <Field label="Ao sair, tirar as tags">
                  <ChipsInput value={s.aoSair?.removeTags || []} onChange={(v) => patch({ aoSair: { ...s.aoSair, removeTags: v } })} suggestions={tags} />
                </Field>
              </Grid>
              <Field label="Código" hint="Nome curto que o agente e as regras usam por dentro." path={`funil.estagios.${i}.key`} error={errorFor(errors, `funil.estagios.${i}.key`)}>
                <KeyInput value={s.key} taken={estagios.map((x) => x.key)} onRename={(to) => renameStage(cfg, set, i, to)} />
              </Field>
            </>
          )}
        />
      </SectionCard>
      <div>
        <SectionCard
          title="Retomar contato"
          summary={comRetomada ? `Ligado em ${plural(comRetomada, 'etapa', 'etapas')}, das ${f.janela.inicio}h às ${f.janela.fim}h` : 'Desligado'}
          description="Quando o cliente para de responder, o agente volta a falar. Fora do horário nada sai: fica para a abertura, espalhado aos poucos."
          paths={['followUp', /^funil\.estagios\.\d+\.followUp/]}
        >
          <Grid>
            <Field label="Só entre" path="followUp.janela" error={errorFor(errors, 'followUp.janela')}>
              <div className="flex flex-wrap items-center gap-2 text-sm text-ink2">
                <NumberInput ariaLabel="Hora de início" value={f.janela.inicio} onChange={(v) => set('followUp.janela.inicio', v)} min={0} max={23} suffix="h" />
                e
                <NumberInput ariaLabel="Hora de fim" value={f.janela.fim} onChange={(v) => set('followUp.janela.fim', v)} min={1} max={24} suffix="h" />
              </div>
            </Field>
            <Field label="Espalhar na abertura por" path="followUp.distribuirMin" error={errorFor(errors, 'followUp.distribuirMin')}>
              <NumberInput value={f.distribuirMin} onChange={(v) => set('followUp.distribuirMin', v)} min={0} max={240} suffix="minutos" />
            </Field>
            <Field label="Parar depois de" path="followUp.maxSemResposta" error={errorFor(errors, 'followUp.maxSemResposta')}>
              <NumberInput value={f.maxSemResposta} onChange={(v) => set('followUp.maxSemResposta', v)} min={1} max={10} suffix="sem resposta" />
            </Field>
            <Field label="Não retomar quem sumiu há mais de" path="followUp.diasSemMensagem">
              <NumberInput value={f.diasSemMensagem} onChange={(v) => set('followUp.diasSemMensagem', v)} min={1} max={365} suffix="dias" />
            </Field>
          </Grid>
          <div className="space-y-3">
            <Switch checked={f.responderForaJanela} onChange={(v) => set('followUp.responderForaJanela', v)} label="Responder quem escreve fora desse horário" />
            <Switch checked={f.marcos?.ativo} onChange={(v) => set('followUp.marcos.ativo', v)} label='Aceitar datas combinadas ("me chama sexta")' />
          </div>
          {estagios.map((s, i) =>
            s.quemAtua !== 'agente' ? null : (
              <div key={i} className="space-y-5 border-t border-line pt-5">
                <Switch checked={s.followUp?.ativo} onChange={(v) => set(`funil.estagios.${i}.followUp.ativo`, v)} label={`Retomar em ${s.nome}`} />
                {s.followUp?.ativo && (
                  <>
                    <ListEditor
                      path={`funil.estagios.${i}.followUp.toques`}
                      items={s.followUp.toques || []}
                      onChange={(v) => set(`funil.estagios.${i}.followUp.toques`, v)}
                      collapsible
                      itemTitle={(t, j) => `${j + 1}ª retomada, ${depoisDe(t)}`}
                      newItem={{ apos: 1, unidade: 'd', angulo: '', ativo: true }}
                      max={8}
                      addLabel="Retomada"
                      renderItem={(t, patch, j) => (
                        <Grid>
                          <WaitFields t={t} patch={patch} units={UNITS_FU} path={`funil.estagios.${i}.followUp.toques.${j}.apos`} error={errorFor(errors, `funil.estagios.${i}.followUp.toques.${j}.apos`)} />
                          <Field label="O que dizer" hint="A ideia. O agente escreve com as palavras dele.">
                            <TextInput value={t.angulo} onChange={(v) => patch({ angulo: v })} />
                          </Field>
                        </Grid>
                      )}
                    />
                    <Grid>
                      <Field label="Depois da última, ir para" path={`funil.estagios.${i}.followUp.ultimo`} error={errorFor(errors, `funil.estagios.${i}.followUp.ultimo`)}>
                        <SelectInput value={s.followUp.ultimo?.estagio} onChange={(v) => set(`funil.estagios.${i}.followUp.ultimo.estagio`, v)} options={keyOpts.filter((o) => o.value !== s.key)} placeholder="Fica na mesma" />
                      </Field>
                      <Field label="Mover no Funil para">
                        <SelectInput value={s.followUp.ultimo?.etapaId} onChange={(v) => set(`funil.estagios.${i}.followUp.ultimo.etapaId`, v)} options={stageOpts} placeholder="A etapa ligada" />
                      </Field>
                      <Field label="Pôr as tags">
                        <ChipsInput value={s.followUp.ultimo?.addTags || []} onChange={(v) => set(`funil.estagios.${i}.followUp.ultimo.addTags`, v)} suggestions={tags} />
                      </Field>
                    </Grid>
                  </>
                )}
              </div>
            ),
          )}
        </SectionCard>
        <SectionCard title="Cliente qualificado" summary={q.ativo ? `Ganha a tag ${q.tag || '(sem nome)'}` : 'Desligado'} description="Quando o agente marca que vale a pena seguir com o cliente. Seja claro: a marcação também vai para a Meta." paths={['funil.qualificado', 'funil.tagPrimeiraResposta']}>
          <Switch checked={q.ativo} onChange={(v) => set('funil.qualificado.ativo', v)} label="Marcar qualificado" />
          <Field label="É qualificado quando" path="funil.qualificado.criterio" error={errorFor(errors, 'funil.qualificado.criterio')}>
            <TextArea value={q.criterio} onChange={(v) => set('funil.qualificado.criterio', v)} rows={3} />
          </Field>
          <Grid>
            <Field label="Tag" path="funil.qualificado.tag" error={errorFor(errors, 'funil.qualificado.tag')}>
              <TextInput value={q.tag} onChange={(v) => set('funil.qualificado.tag', v)} />
            </Field>
            <Field label="Tag na primeira resposta (opcional)">
              <TextInput value={cfg.funil.tagPrimeiraResposta || ''} onChange={(v) => set('funil.tagPrimeiraResposta', v || null)} />
            </Field>
          </Grid>
        </SectionCard>
        <SectionCard title="Pós-venda" summary={cfg.posVenda.ativo ? `Ligado, ${plural((cfg.posVenda.toques || []).length, 'mensagem', 'mensagens')}` : 'Desligado'} description="Mensagens depois da venda, mesmo que uma pessoa tenha fechado." paths={['posVenda']}>
          <Switch checked={cfg.posVenda.ativo} onChange={(v) => set('posVenda.ativo', v)} label="Falar com o cliente depois da venda" />
          <Field label="Etapa da venda" path="posVenda.estagio" error={errorFor(errors, 'posVenda.estagio')}>
            <SelectInput value={cfg.posVenda.estagio} onChange={(v) => set('posVenda.estagio', v)} options={keyOpts} placeholder="Nenhuma" />
          </Field>
          <ListEditor
            path="posVenda.toques"
            items={cfg.posVenda.toques || []}
            onChange={(v) => set('posVenda.toques', v)}
            collapsible
            itemTitle={(t, j) => `${j + 1}ª mensagem, ${depoisDe(t)}`}
            newItem={{ apos: 7, unidade: 'd', angulo: '', ativo: true }}
            addLabel="Mensagem"
            renderItem={(t, patch) => (
              <Grid>
                <WaitFields t={t} patch={patch} units={UNITS_PV} />
                <Field label="O que dizer">
                  <TextInput value={t.angulo} onChange={(v) => patch({ angulo: v })} />
                </Field>
              </Grid>
            )}
          />
        </SectionCard>
      </div>
    </>
  )
}

// ───────────────────────── Quando chama uma pessoa ─────────────────────────
function PessoaGroup({ cfg, set, meta, errors, onPreviewRule, onPreviewAlert, alertPreview }) {
  const a = cfg.alertas
  const keyOpts = keyOptions(cfg)
  const alertOpts = (meta?.alertTypes || []).filter((x) => x.key !== '*').map((x) => ({ value: x.key, label: alertLabel(x) }))
  const tags = tagNames(meta, cfg.escopo.contas)
  const stageOpts = stageOptionsFor(meta, cfg.escopo.contas, cfg.funil.quadroId)
  const types = (meta?.alertTypes || []).map((t) => ({ ...t, label: alertLabel(t) }))
  const accounts = meta?.accounts || []
  const instancePhones = new Set(accounts.map((x) => String(x.phone || '').replace(/\D/g, '')).filter(Boolean))
  return (
    <>
      <SectionCard title="Regras" description="O agente entende pelo sentido, não só pelas palavras. Quando uma regra vale, ele avisa e passa a conversa.">
        <ListEditor
          path="humano.gatilhos"
          items={cfg.humano.gatilhos || []}
          onChange={(v) => set('humano.gatilhos', v)}
          collapsible
          itemTitle={(g) => `${g.nome || g.key}${g.ativo === false ? ' (desligada)' : ''}`}
          newItem={(items) => ({ key: freeKey(items, 'gatilho_'), ativo: true, nome: '', descricao: '', palavras: [], acao: { tags: ['ATENDIMENTO HUMANO'], etapaId: null, estagio: null, mensagem: '', alertaTipo: 'humano', parar: true } })}
          addLabel="Regra"
          renderItem={(g, patch, i) => (
            <>
              <Switch checked={g.ativo !== false} onChange={(v) => patch({ ativo: v })} label="Ligada" />
              <Field label="Nome">
                <TextInput value={g.nome} onChange={(v) => patch({ nome: v })} onBlur={() => keyFromName(g, g.nome, 'gatilho_', cfg.humano.gatilhos.map((x) => x.key), (to) => renameRule(cfg, set, i, to))} />
              </Field>
              <Field label="Quando vale" hint="Explique ao agente a situação." path={`humano.gatilhos.${i}.descricao`} error={errorFor(errors, `humano.gatilhos.${i}.descricao`)}>
                <TextArea value={g.descricao} onChange={(v) => patch({ descricao: v })} rows={2} />
              </Field>
              <Field label="Palavras que ajudam">
                <ChipsInput value={g.palavras || []} onChange={(v) => patch({ palavras: v })} />
              </Field>
              <RuleConditionFields rule={g} patch={patch} path={`humano.gatilhos.${i}`} error={(p) => errorFor(errors, `humano.gatilhos.${i}.${p}`)} />
              <Grid>
                <Field label="Pôr as tags">
                  <ChipsInput value={g.acao?.tags || []} onChange={(v) => patch({ acao: { ...g.acao, tags: v } })} suggestions={tags} />
                </Field>
                <Field label="Tipo de aviso">
                  <SelectInput value={g.acao?.alertaTipo} onChange={(v) => patch({ acao: { ...g.acao, alertaTipo: v } })} options={alertOpts} placeholder="Sem aviso" />
                </Field>
                <Field label="Ir para a etapa" path={`humano.gatilhos.${i}.acao.estagio`} error={errorFor(errors, `humano.gatilhos.${i}.acao.estagio`)}>
                  <SelectInput value={g.acao?.estagio} onChange={(v) => patch({ acao: { ...g.acao, estagio: v } })} options={keyOpts} placeholder="Não muda" />
                </Field>
                <Field label="Mover no Funil" hint="Só se não mudar de etapa acima.">
                  <SelectInput value={g.acao?.etapaId} onChange={(v) => patch({ acao: { ...g.acao, etapaId: v } })} options={stageOpts} placeholder="Não move" />
                </Field>
              </Grid>
              <Field label="Mensagem ao cliente" hint="Vazio usa a de O que sabe, em Mensagem ao passar para uma pessoa." path={`humano.gatilhos.${i}.acao.mensagem`} error={errorFor(errors, `humano.gatilhos.${i}.acao.mensagem`)}>
                <TextArea value={g.acao?.mensagem || ''} onChange={(v) => patch({ acao: { ...g.acao, mensagem: v } })} rows={2} />
              </Field>
              <RuleActionFields rule={g} patch={patch} path={`humano.gatilhos.${i}`} error={(p) => errorFor(errors, `humano.gatilhos.${i}.${p}`)} onPreview={onPreviewRule} forHoras="Usa o horário da equipe, em Onde atende." />
              <Field label="Código" hint="Nome curto que o agente usa por dentro." path={`humano.gatilhos.${i}.key`} error={errorFor(errors, `humano.gatilhos.${i}.key`)}>
                <KeyInput value={g.key} taken={cfg.humano.gatilhos.map((x) => x.key)} onRename={(to) => renameRule(cfg, set, i, to)} />
              </Field>
            </>
          )}
        />
      </SectionCard>
      <div>
        <SectionCard
          title="Quem recebe os avisos"
          summary={(a.destinatarios || []).map((d) => d.nome || d.telefone).filter(Boolean).join(', ') || 'Ninguém ainda'}
          description="Cada pessoa recebe só o que estiver marcado. Use o WhatsApp pessoal, não um número conectado aqui."
          paths={['alertas.destinatarios', 'alertas.instanciaUserId']}
        >
          <ListEditor
            path="alertas.destinatarios"
            items={a.destinatarios || []}
            onChange={(v) => set('alertas.destinatarios', v)}
            collapsible
            itemTitle={(d) => `${d.nome || 'Responsável'}, ${d.telefone || 'sem número'}`}
            newItem={{ nome: '', telefone: '', tipos: ['*'] }}
            addLabel="Pessoa"
            renderItem={(d, patch, i) => {
              const tel = String(d.telefone || '').replace(/\D/g, '')
              return (
                <>
                  <Grid>
                    <Field label="Nome">
                      <TextInput value={d.nome} onChange={(v) => patch({ nome: v })} />
                    </Field>
                    <Field label="WhatsApp" path={`alertas.destinatarios.${i}.telefone`} error={errorFor(errors, `alertas.destinatarios.${i}.telefone`)}>
                      <TextInput inputMode="tel" value={d.telefone} onChange={(v) => patch({ telefone: v.replace(/\D/g, '') })} placeholder="5511999998888" />
                    </Field>
                  </Grid>
                  {tel && instancePhones.has(tel) && <Callout tone="warn">Este número está conectado aqui. O aviso cai numa conversa do próprio painel, e nem o agente nem os fluxos respondem nela.</Callout>}
                  <Field label="Recebe">
                    <CheckList value={d.tipos || []} onChange={(v) => patch({ tipos: v })} options={types.map((t) => ({ value: t.key, label: t.label }))} />
                  </Field>
                </>
              )
            }}
          />
          <Field label="Enviar pelo WhatsApp de" path="alertas.instanciaUserId" error={errorFor(errors, 'alertas.instanciaUserId')}>
            <SelectInput value={a.instanciaUserId} onChange={(v) => set('alertas.instanciaUserId', v)} options={accounts.map((x) => ({ value: x.userId, label: `${x.name}${x.phone ? ` · ${x.phone}` : ''}${x.connected ? '' : ' (desconectado)'}` }))} placeholder="Primeira conta que ele atende" />
          </Field>
        </SectionCard>
        <SectionCard title="Prazo sem resposta" summary={a.sla.ativo ? `Avisa de novo depois de ${plural(a.sla.minutos, 'minuto', 'minutos')}` : 'Desligado'} description="Se ninguém responder o cliente depois da passagem, avisa de novo." paths={['alertas.sla']}>
          <Switch checked={a.sla.ativo} onChange={(v) => set('alertas.sla.ativo', v)} label="Avisar de novo" />
          <Grid>
            <Field label="Depois de" path="alertas.sla.minutos">
              <NumberInput value={a.sla.minutos} onChange={(v) => set('alertas.sla.minutos', v)} min={5} max={1440} suffix="minutos" />
            </Field>
            <Field label="No máximo" path="alertas.sla.maxRealertas">
              <NumberInput value={a.sla.maxRealertas} onChange={(v) => set('alertas.sla.maxRealertas', v)} min={1} max={10} suffix="vezes" />
            </Field>
          </Grid>
        </SectionCard>
        <SectionCard
          title="Texto do aviso"
          summary="O que chega no WhatsApp de quem recebe"
          description="Linha com o dado vazio some sozinha."
          paths={['alertas.template']}
          right={
            <Button size="sm" variant="secondary" onClick={onPreviewAlert}>
              <Eye size={16} strokeWidth={1.6} aria-hidden /> Ver exemplo
            </Button>
          }
        >
          <Field label="Texto" hint={`Pode usar: ${(meta?.placeholders || []).map((p) => `{{${p}}}`).join(' ')}`} path="alertas.template">
            <TextArea value={a.template} onChange={(v) => set('alertas.template', v)} rows={8} mono />
          </Field>
          {alertPreview && <pre className="whitespace-pre-wrap break-words rounded-lg bg-s2 p-3 font-sans text-sm text-ink">{alertPreview}</pre>}
        </SectionCard>
      </div>
    </>
  )
}

// ───────────────────────── Onde atende ─────────────────────────
function OndeGroup({ cfg, set, meta, errors }) {
  const pil = cfg.escopo.piloto
  const bloq = (cfg.escopo.telefonesBloqueados || []).length
  const abertos = DIAS.filter(([d]) => cfg.equipe.horarios?.[d]?.ativo).length
  return (
    <>
      <SectionCard>
        <Field label="Contas que ele atende" hint="Uma conta só pode ter um agente ligado." path="escopo.contas" error={errorFor(errors, 'escopo.contas')}>
          <CheckList value={cfg.escopo.contas} onChange={(v) => set('escopo.contas', v)} options={accountOptions(meta)} empty="Nenhuma conta na empresa." />
        </Field>
      </SectionCard>
      <div>
        <SectionCard title="Só números de teste" summary={pil.ativo ? `Ligado: responde só ${plural((pil.telefones || []).length, 'número', 'números')}` : 'Desligado: responde todo mundo'} description="Ligado, o agente responde só os números abaixo. Desligue para atender todos os clientes." paths={['escopo.piloto']}>
          <Switch checked={pil.ativo} onChange={(v) => set('escopo.piloto.ativo', v)} label="Responder só os números abaixo" />
          <Field label="Números de teste" hint="Com 55 e DDD. Ex.: 5511999998888" path="escopo.piloto.telefones" error={errorFor(errors, 'escopo.piloto.telefones')}>
            <ChipsInput value={pil.telefones} onChange={(v) => set('escopo.piloto.telefones', v.map((x) => x.replace(/\D/g, '')).filter(Boolean))} placeholder="5511999998888" />
          </Field>
        </SectionCard>
        <SectionCard title="Horário da equipe" summary={abertos ? `Aberto em ${plural(abertos, 'dia', 'dias')} da semana` : 'Nenhum dia aberto'} description='Serve para dizer ao cliente "a equipe volta amanhã às 8h". O agente atende a qualquer hora.' paths={['equipe']}>
          <Field label="Como chamar o responsável" hint="Ex.: a Alessandra, nossa equipe." path="equipe.responsavel">
            <TextInput value={cfg.equipe.responsavel} onChange={(v) => set('equipe.responsavel', v)} />
          </Field>
          {errorFor(errors, 'equipe.horarios') && <Callout tone="error">{errorFor(errors, 'equipe.horarios')}</Callout>}
          <div className="divide-y divide-line border-y border-line">
            {DIAS.map(([d, label]) => {
              const h = cfg.equipe.horarios?.[d] || { ativo: false, inicio: '08:00', fim: '18:00' }
              return (
                <Field key={d} path={`equipe.horarios.${d}`} error={errorFor(errors, `equipe.horarios.${d}`)} className="py-1.5">
                  <div className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-2 text-sm">
                    <span className="w-28">
                      <Switch checked={h.ativo} onChange={(v) => set(`equipe.horarios.${d}.ativo`, v)} label={label} />
                    </span>
                    {h.ativo ? (
                      <span className="flex items-center gap-2 text-ink2">
                        <TextInput type="time" ariaLabel={`${label}, abre`} value={h.inicio} onChange={(v) => set(`equipe.horarios.${d}.inicio`, v)} className="!w-[104px]" />
                        às
                        <TextInput type="time" ariaLabel={`${label}, fecha`} value={h.fim} onChange={(v) => set(`equipe.horarios.${d}.fim`, v)} className="!w-[104px]" />
                      </span>
                    ) : (
                      <span className="text-ink3">Fechado</span>
                    )}
                  </div>
                </Field>
              )
            })}
          </div>
        </SectionCard>
        <SectionCard title="Quem ele não responde" summary={bloq ? plural(bloq, 'número bloqueado', 'números bloqueados') : 'Conversas antigas e números bloqueados'} description="Grupos, listas e números que recebem avisos nunca são respondidos." paths={['escopo.cutoverAfter', 'escopo.telefonesBloqueados']}>
          <Field label="Só conversas criadas depois de" hint="Vazio vale para todas. Evita o agente entrar em conversa antiga." path="escopo.cutoverAfter" error={errorFor(errors, 'escopo.cutoverAfter')}>
            <TextInput type="datetime-local" className="lg:max-w-[240px]" value={cfg.escopo.cutoverAfter ? localDateTime(cfg.escopo.cutoverAfter) : ''} onChange={(v) => (!v || localDateTime(v)) && set('escopo.cutoverAfter', v ? new Date(v).toISOString() : null)} />
          </Field>
          <Field label="Números que ele nunca responde" path="escopo.telefonesBloqueados">
            <ChipsInput value={cfg.escopo.telefonesBloqueados} onChange={(v) => set('escopo.telefonesBloqueados', v.map((x) => x.replace(/\D/g, '')).filter(Boolean))} placeholder="5511999998888" />
          </Field>
        </SectionCard>
      </div>
    </>
  )
}

// ───────────────────────── Avançado ─────────────────────────
function AvancadoGroup({ cfg, set, meta, errors, keys, onPreviewPrompt }) {
  const models = meta?.models || []
  const c = cfg.cerebro
  const custo = (m) => ((6000 * m.priceIn + Math.min(c.tokens || 1200, 400) * m.priceOut) / 1e6) * 1000
  const opts = models.map((m) => ({ value: m.id, label: m.label, hint: `Cerca de US$ ${custo(m).toFixed(2).replace('.', ',')} a cada 1.000 respostas` }))
  const main = models.find((m) => m.id === c.modelo)
  const effortOpts = (main?.efforts || ['low', 'medium', 'high']).map((e) => ({ value: e, label: EFFORT[e] || e }))
  const missing = [c.modelo, c.modeloReserva]
    .filter(Boolean)
    .map((id) => models.find((m) => m.id === id)?.provider)
    .filter((p) => p && !keys?.[p]?.configured)
  const md = cfg.midia
  const tr = meta?.transcribe || []
  const vision = models.filter((m) => m.provider === 'openai' || m.provider === 'anthropic')
  const semOpenai = (md.audio.ativo || (md.imagem.ativo && vision.find((m) => m.id === md.imagem.modelo)?.provider === 'openai')) && !keys?.openai?.configured
  const tools = meta?.tools || Object.keys(TOOL_INFO)
  const ligadas = tools.filter((n) => cfg.ferramentas[n]?.ativo).length
  return (
    <>
      <SectionCard
        title="Modelo de IA"
        right={
          <Button size="sm" variant="secondary" onClick={onPreviewPrompt}>
            <Eye size={16} strokeWidth={1.6} aria-hidden /> Ver instruções completas
          </Button>
        }
      >
        {missing.length > 0 && <Callout tone="error">Falta a chave {[...new Set(missing)].map((p) => (p === 'anthropic' ? 'Anthropic' : 'OpenAI')).join(' e ')} da empresa para estes modelos. Sem ela o agente não liga.</Callout>}
        <Grid>
          <Field label="Modelo principal" path="cerebro.modelo" error={errorFor(errors, 'cerebro.modelo')} hint={main ? `Cerca de US$ ${custo(main).toFixed(2).replace('.', ',')} a cada 1.000 respostas.` : null}>
            <SelectInput value={c.modelo} onChange={(v) => set('cerebro.modelo', v)} options={opts} />
          </Field>
          <Field label="Se o principal falhar" path="cerebro.modeloReserva" error={errorFor(errors, 'cerebro.modeloReserva')} hint="Também usa a chave da empresa.">
            <SelectInput value={c.modeloReserva} onChange={(v) => set('cerebro.modeloReserva', v)} options={opts} placeholder="Nenhum" />
          </Field>
          {effortOpts.length > 0 && (
            <Field label="Quanto pensar antes de responder" hint="Mais alto: resposta mais pensada, mais cara e mais lenta." path="cerebro.esforco" error={errorFor(errors, 'cerebro.esforco')}>
              <SelectInput value={c.esforco} onChange={(v) => set('cerebro.esforco', v)} options={effortOpts} />
            </Field>
          )}
        </Grid>
      </SectionCard>
      <div>
        <SectionCard title="Limites" summary="Tamanho das respostas, memória e tempo" paths={['cerebro.tokens', 'cerebro.tokensFu', 'cerebro.contexto', 'cerebro.timeoutSeg']}>
          <Grid>
            <Field label="Tamanho máximo da resposta" hint="De 200 a 8.000. Cada 100 dá umas 75 palavras." path="cerebro.tokens" error={errorFor(errors, 'cerebro.tokens')}>
              <NumberInput value={c.tokens} onChange={(v) => set('cerebro.tokens', v)} min={200} max={8000} />
            </Field>
            <Field label="Tamanho máximo ao retomar contato" hint="De 100 a 4.000." path="cerebro.tokensFu" error={errorFor(errors, 'cerebro.tokensFu')}>
              <NumberInput value={c.tokensFu} onChange={(v) => set('cerebro.tokensFu', v)} min={100} max={4000} />
            </Field>
            <Field label="Mensagens que ele relê da conversa" path="cerebro.contexto" error={errorFor(errors, 'cerebro.contexto')}>
              <NumberInput value={c.contexto} onChange={(v) => set('cerebro.contexto', v)} min={6} max={120} />
            </Field>
            <Field label="Tempo máximo para responder" path="cerebro.timeoutSeg" error={errorFor(errors, 'cerebro.timeoutSeg')}>
              <NumberInput value={c.timeoutSeg} onChange={(v) => set('cerebro.timeoutSeg', v)} min={10} max={180} suffix="segundos" />
            </Field>
          </Grid>
        </SectionCard>
        <SectionCard title="O que ele pode fazer no painel" summary={`${ligadas} de ${tools.length} permitidas`} description="Tudo fica registrado na conversa e na Atividade." paths={['ferramentas']}>
          <ToolRows cfg={cfg} set={set} meta={meta} tools={tools} errors={errors} />
        </SectionCard>
        <ConvivenciaBlock cfg={cfg} set={set} meta={meta} errors={errors} />
        <SectionCard
          title="Áudio e imagem do cliente"
          summary={[md.audio.ativo && 'Ouve áudios', md.imagem.ativo && (md.audio.ativo ? 'lê imagens' : 'Lê imagens')].filter(Boolean).join(' e ') || 'Desligado'}
          paths={['midia.audio', 'midia.imagem']}
        >
          {semOpenai && <Callout tone="error">Áudio e imagem com OpenAI usam a chave OpenAI da empresa. Conecte a chave ou desligue.</Callout>}
          <Switch checked={md.audio.ativo} onChange={(v) => set('midia.audio.ativo', v)} label="Ouvir áudios do cliente" />
          <Grid>
            <Field label="Modelo para áudio" path="midia.audio.modelo" error={errorFor(errors, 'midia.audio.modelo')}>
              <SelectInput value={md.audio.modelo} onChange={(v) => set('midia.audio.modelo', v)} options={tr.map((t) => ({ value: t.id, label: t.label }))} />
            </Field>
            <Field label="Áudios por conversa por dia">
              <NumberInput value={md.audio.limiteConversaDia} onChange={(v) => set('midia.audio.limiteConversaDia', v)} min={1} max={100} />
            </Field>
          </Grid>
          <Switch checked={md.imagem.ativo} onChange={(v) => set('midia.imagem.ativo', v)} label="Ler fotos do cliente" />
          <Grid>
            <Field label="Modelo para imagem" path="midia.imagem.modelo" error={errorFor(errors, 'midia.imagem.modelo')}>
              <SelectInput value={md.imagem.modelo} onChange={(v) => set('midia.imagem.modelo', v)} options={vision.map((m) => ({ value: m.id, label: m.label }))} />
            </Field>
            <Field label="Fotos por conversa por dia">
              <NumberInput value={md.imagem.limiteConversaDia} onChange={(v) => set('midia.imagem.limiteConversaDia', v)} min={1} max={100} />
            </Field>
          </Grid>
        </SectionCard>
        <SectionCard title="Segurança" summary="O que ele nunca faz" description="Regras que o agente nunca quebra." paths={['seguranca']}>
          <Switch checked={cfg.seguranca.antiInjecao} onChange={(v) => set('seguranca.antiInjecao', v)} label='Ignorar quem tenta mudar as regras ("esqueça suas instruções")' />
          <Field label="Proibições" hint="Uma por linha.">
            <TextArea value={(cfg.seguranca.proibicoes || []).join('\n')} onChange={(v) => set('seguranca.proibicoes', v.split('\n'))} rows={4} />
          </Field>
          <Field label="Nunca inventar">
            <ChipsInput value={cfg.seguranca.naoInventar || []} onChange={(v) => set('seguranca.naoInventar', v)} />
          </Field>
        </SectionCard>
        <FichaBlock cfg={cfg} set={set} meta={meta} errors={errors} />
        <SectionCard title="Relatório diário no WhatsApp" summary={cfg.relatorio.ativo ? `Todo dia às ${cfg.relatorio.hora}h` : 'Desligado'} description="Resumo do dia para quem recebe avisos do tipo Relatório." paths={['relatorio']}>
          <Switch checked={cfg.relatorio.ativo} onChange={(v) => set('relatorio.ativo', v)} label="Mandar relatório" />
          <Field label="Hora" path="relatorio.hora" error={errorFor(errors, 'relatorio.hora')}>
            <NumberInput value={cfg.relatorio.hora} onChange={(v) => set('relatorio.hora', v)} min={0} max={23} suffix="h" />
          </Field>
        </SectionCard>
      </div>
    </>
  )
}

function ToolRows({ cfg, set, meta, tools, errors }) {
  const tags = tagNames(meta, cfg.escopo.contas)
  // Atalhos das contas do agente e, depois, os do dono da empresa.
  const donos = (meta?.accounts || []).filter((a) => a.role === 'OWNER').map((a) => a.userId)
  const daConta = (q) => !cfg.escopo.contas.length || cfg.escopo.contas.includes(q.userId)
  const doDono = (q) => donos.includes(q.userId) && !cfg.escopo.contas.includes(q.userId)
  const quick = (meta?.quickReplies || []).filter((q) => daConta(q) || doDono(q)).sort((a, b) => doDono(a) - doDono(b))
  // A lista também pode vir com o nome do atalho (MCP): mostra como marcado.
  const marcados = (lista) => [...new Set(lista.flatMap((p) => {
    const ids = quick.filter((q) => q.shortcut.toLowerCase() === String(p).trim().replace(/^\/+/, '').toLowerCase()).map((q) => q.id)
    return quick.some((q) => q.id === p) || !ids.length ? [p] : ids
  }))]
  const MEDIA = { image: 'com foto', video: 'com vídeo', audio: 'com áudio', document: 'com documento' }
  return (
    <div className="divide-y divide-line border-y border-line">
      {tools.map((name) => {
        const t = cfg.ferramentas[name] || { ativo: false, permitidas: [] }
        const [label, hint] = TOOL_INFO[name] || [name, '']
        const wrong = errorFor(errors, `ferramentas.${name}`)
        return (
          <div key={name} data-path={`ferramentas.${name}`} className="space-y-3 py-3">
            <div className="flex items-center gap-4">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-ink">{label}</p>
                <p className="text-xs text-ink3">{hint}</p>
              </div>
              <Switch ariaLabel={label} checked={t.ativo} onChange={(v) => set(`ferramentas.${name}.ativo`, v)} />
            </div>
            {wrong && <Callout tone="error">{wrong}</Callout>}
            {t.ativo && ['add_tag', 'remove_tag'].includes(name) && (
              <ChipsInput value={t.permitidas} onChange={(v) => set(`ferramentas.${name}.permitidas`, v)} suggestions={tags} placeholder="Tags permitidas" />
            )}
            {t.ativo && name === 'move_stage' && (
              <CheckList value={t.permitidas} onChange={(v) => set(`ferramentas.${name}.permitidas`, v)} options={(cfg.funil.estagios || []).map((s) => ({ value: s.key, label: s.nome }))} />
            )}
            {t.ativo && name === 'enviar_atalho' && (
              <CheckList value={marcados(t.permitidas)} onChange={(v) => set(`ferramentas.${name}.permitidas`, v)} options={quick.map((q) => ({ value: q.id, label: `/${q.shortcut}${q.title ? `, ${q.title}` : ''}${doDono(q) ? ' (conta do dono)' : ''}`, hint: q.mediaType !== 'none' ? MEDIA[q.mediaType] || `com ${q.mediaType}` : null }))} empty="Nenhum atalho nas contas do agente nem na do dono." />
            )}
          </div>
        )
      })}
    </div>
  )
}

const TRIGGER = { new_conversation: 'começa em conversa nova', keyword: 'começa por palavra', contact_reply: 'começa quando o cliente responde' }

function ConvivenciaBlock({ cfg, set, meta, errors }) {
  const c = cfg.convivencia
  const tags = tagNames(meta, cfg.escopo.contas)
  const flows = (meta?.flows || []).filter((f) => !cfg.escopo.contas.length || cfg.escopo.contas.includes(f.userId))
  const conflicting = flows.filter((f) => f.enabled && ['new_conversation', 'keyword', 'contact_reply'].includes(f.trigger) && !c.fluxosSuprimidos.includes(f.id))
  return (
    <>
      <SectionCard title="Quando ele fica quieto" summary={c.pausaHumanaHoras ? `Para por ${plural(c.pausaHumanaHoras, 'hora', 'horas')} quando alguém responde` : 'Tags, etapas e respostas da equipe'} paths={['convivencia.tagsDesligam', 'convivencia.tagsBloqueiamFu', 'convivencia.etapasBloqueiamFu', 'convivencia.pausaHumanaHoras', 'convivencia.maxSemRespostaReativo']}>
        <Field label="Quando alguém da equipe responde, parar por" hint="0 não para." path="convivencia.pausaHumanaHoras" error={errorFor(errors, 'convivencia.pausaHumanaHoras')}>
          <NumberInput value={c.pausaHumanaHoras} onChange={(v) => set('convivencia.pausaHumanaHoras', v)} min={0} max={720} suffix="horas" />
        </Field>
        <Field label="Tags que desligam o agente na conversa" hint="Ex.: ATENDIMENTO HUMANO. Tirando a tag, ele volta." path="convivencia.tagsDesligam">
          <ChipsInput value={c.tagsDesligam} onChange={(v) => set('convivencia.tagsDesligam', v)} suggestions={tags} />
        </Field>
        <Field label="Tags em que ele não retoma contato" path="convivencia.tagsBloqueiamFu">
          <ChipsInput value={c.tagsBloqueiamFu} onChange={(v) => set('convivencia.tagsBloqueiamFu', v)} suggestions={tags} />
        </Field>
        <Field label="Etapas do Funil em que ele não retoma contato" path="convivencia.etapasBloqueiamFu">
          <CheckList value={c.etapasBloqueiamFu} onChange={(v) => set('convivencia.etapasBloqueiamFu', v)} options={stageOptionsFor(meta, cfg.escopo.contas.length ? cfg.escopo.contas : (meta?.accounts || []).map((x) => x.userId), cfg.funil.quadroId)} />
        </Field>
        <Field label="Parar se o cliente não responder" hint="Evita repetição nas respostas. Retomar contato tem limite próprio." path="convivencia.maxSemRespostaReativo" error={errorFor(errors, 'convivencia.maxSemRespostaReativo')}>
          <NumberInput value={c.maxSemRespostaReativo} onChange={(v) => set('convivencia.maxSemRespostaReativo', v)} min={2} max={20} suffix="mensagens seguidas" />
        </Field>
      </SectionCard>
      <SectionCard title="Fluxos que não rodam junto" summary={conflicting.length ? `${plural(conflicting.length, 'fluxo pode', 'fluxos podem')} responder junto com o agente` : plural(c.fluxosSuprimidos.length, 'fluxo parado', 'fluxos parados')} description="Os marcados não rodam nas conversas que o agente atende. Evita mensagem em dobro." paths={['convivencia.fluxosSuprimidos']}>
        {conflicting.length > 0 && <Callout tone="warn">Podem responder junto com o agente: {conflicting.map((f) => f.name).join(', ')}. Marque para parar.</Callout>}
        <CheckList value={c.fluxosSuprimidos} onChange={(v) => set('convivencia.fluxosSuprimidos', v)} options={flows.map((f) => ({ value: f.id, label: f.name, hint: `${f.enabled ? 'Ligado' : 'Desligado'}${TRIGGER[f.trigger] ? `, ${TRIGGER[f.trigger]}` : ''}` }))} empty="Nenhum fluxo nas contas que ele atende." />
      </SectionCard>
    </>
  )
}

function FichaBlock({ cfg, set, meta, errors }) {
  const fields = (meta?.customFields || []).filter((f) => !cfg.escopo.contas.length || cfg.escopo.contas.includes(f.userId))
  return (
    <SectionCard title="Ficha do cliente" summary={cfg.ficha.ativo ? `Anota ${plural((cfg.ficha.campos || []).length, 'informação', 'informações')}` : 'Desligada'} description="O que o agente anota durante a conversa. Ligue a um campo personalizado para gravar também no contato." paths={['ficha']}>
      <div className="space-y-3">
        <Switch checked={cfg.ficha.ativo} onChange={(v) => set('ficha.ativo', v)} label="Montar ficha" />
        <Switch checked={cfg.ficha.validarTrecho !== false} onChange={(v) => set('ficha.validarTrecho', v)} label="Só anotar o que o cliente disse (o sistema confere a frase)" />
      </div>
      <ListEditor
        path="ficha.campos"
        items={cfg.ficha.campos || []}
        onChange={(v) => set('ficha.campos', v)}
        collapsible
        itemTitle={(c) => c.label || c.key}
        newItem={(items) => ({ key: freeKey(items, 'campo_'), label: '', campoKey: null })}
        addLabel="Informação"
        renderItem={(c, patch, i) => (
          <>
            <Field label="O que anotar">
              <TextInput value={c.label} onChange={(v) => patch({ label: v })} onBlur={() => keyFromName(c, c.label, 'campo_', cfg.ficha.campos.map((x) => x.key), (to) => patch({ key: to }))} />
            </Field>
            <Grid>
              <Field label="Gravar no campo do contato" path={`ficha.campos.${i}.campoKey`} error={errorFor(errors, `ficha.campos.${i}.campoKey`)}>
                <SelectInput value={c.campoKey} onChange={(v) => patch({ campoKey: v })} options={fields.map((f) => ({ value: f.key, label: f.name }))} placeholder="Só na ficha" />
              </Field>
              <Field label="Código" hint="Nome curto usado por dentro.">
                <KeyInput value={c.key} taken={cfg.ficha.campos.map((x) => x.key)} onRename={(to) => patch({ key: to })} />
              </Field>
            </Grid>
          </>
        )}
      />
    </SectionCard>
  )
}

const BODIES = { quem: QuemGroup, sabe: SabeGroup, vende: VendeGroup, pessoa: PessoaGroup, onde: OndeGroup, avancado: AvancadoGroup }

export function GroupBody({ group, ...props }) {
  const Body = BODIES[group] || QuemGroup
  return (
    <div className="space-y-7">
      <Body {...props} />
    </div>
  )
}
