// Seções do editor do agente v2. Cada seção lê/escreve no RASCUNHO (cfg) via set(path, value).
import { useMemo, useState } from 'react'
import { RefreshCw, Wand2, FileText, Eye } from 'lucide-react'
import { Button } from '../../common/Button.jsx'
import { OffersEditor } from '../OffersEditor.jsx'
import { VoiceReplyFields } from './VoiceReplyFields.jsx'
import { RuleActionFields, RuleConditionFields } from '../RuleFields.jsx'
import {
  Field,
  TextInput,
  TextArea,
  NumberInput,
  SelectInput,
  Switch,
  ChipsInput,
  CheckList,
  ListEditor,
  SectionCard,
  Callout,
  Grid,
  getPath,
} from './ui.jsx'

export const SECTIONS = [
  { key: 'escopo', n: 1, label: 'Status e onde atua' },
  { key: 'cerebro', n: 2, label: 'Cérebro (modelos)' },
  { key: 'identidade', n: 3, label: 'Identidade e tom' },
  { key: 'funil', n: 4, label: 'Funil e estágios' },
  { key: 'conhecimento', n: 5, label: 'Conhecimento' },
  { key: 'mensagens', n: 6, label: 'Mensagens fixas' },
  { key: 'followUp', n: 7, label: 'Follow-up' },
  { key: 'humano', n: 8, label: 'Quando chamar humano' },
  { key: 'alertas', n: 9, label: 'Alertas' },
  { key: 'ferramentas', n: 10, label: 'Ferramentas' },
  { key: 'convivencia', n: 11, label: 'Convivência' },
  { key: 'midia', n: 12, label: 'Áudio e imagem' },
  { key: 'extras', n: 16, label: 'Extras' },
]

const TOOL_INFO = {
  add_tag: ['Adicionar tag', 'Lista = só estas tags podem ser aplicadas (vazio = qualquer uma).'],
  remove_tag: ['Remover tag', 'Lista = só estas tags podem ser removidas.'],
  move_stage: ['Mudar estágio', 'Lista = só estes estágios (chaves). Vazio = qualquer um.'],
  escalar_humano: ['Passar para humano', 'Usa os gatilhos da seção 8.'],
  alertar_responsavel: ['Alertar responsável', 'Manda alerta pelo WhatsApp sem parar o atendimento.'],
  agendar_follow_up: ['Agendar follow-up combinado', '"Me chama sexta": vira marco na data pedida.'],
  anotar_contato: ['Anotar no contato / ficha', 'Preenche a ficha do lead e os campos personalizados mapeados.'],
  enviar_atalho: ['Enviar atalho (mídia)', 'Lista = atalhos permitidos (vazio = nenhum).'],
  enviar_link_catalogo: ['Enviar link do catálogo', 'Usa o link do catálogo ou os links da seção 5.'],
  transcrever_audio: ['Transcrever áudio', 'Automático antes de responder (seção 12).'],
  ler_imagem: ['Ler imagem', 'Automático antes de responder (seção 12).'],
  consultar_produto: ['Consultar produto', 'Busca na tabela de produtos (preço, faixas, cores).'],
}

const DIAS = [
  ['seg', 'Segunda'],
  ['ter', 'Terça'],
  ['qua', 'Quarta'],
  ['qui', 'Quinta'],
  ['sex', 'Sexta'],
  ['sab', 'Sábado'],
  ['dom', 'Domingo'],
]

function errorFor(errors, path) {
  const e = errors.find((x) => x.path === path)
  return e?.msg || null
}

function slugKey(s) {
  return String(s || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 30)
}

function accountOptions(meta) {
  return (meta?.accounts || []).map((a) => ({
    value: a.userId,
    label: `${a.name}${a.phone ? ` · ${a.phone}` : ''}`,
    hint: a.isSdr ? 'Atendida pelo SDR Vesto — não pode' : a.connected ? 'WhatsApp conectado' : 'WhatsApp desconectado',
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

// ───────────────────────── 1. Escopo ─────────────────────────
function EscopoSection({ cfg, set, meta, errors }) {
  return (
    <div className="space-y-4">
      <SectionCard title="Contas atendidas" description="Em quais WhatsApps da empresa este agente responde. Uma conta só pode ter um agente ligado.">
        <CheckList value={cfg.escopo.contas} onChange={(v) => set('escopo.contas', v)} options={accountOptions(meta)} empty="Nenhuma conta na empresa." />
        {errorFor(errors, 'escopo.contas') && <Callout tone="error">{errorFor(errors, 'escopo.contas')}</Callout>}
      </SectionCard>
      <SectionCard title="Piloto" description="Ligado: o agente só responde estes números (teste seguro). Desligue para atender todo mundo.">
        <Switch checked={cfg.escopo.piloto.ativo} onChange={(v) => set('escopo.piloto.ativo', v)} label="Piloto ligado (só os números abaixo)" />
        <Field label="Números do piloto" hint="Com DDI e DDD, ex.: 5511999998888." error={errorFor(errors, 'escopo.piloto.telefones')}>
          <ChipsInput value={cfg.escopo.piloto.telefones} onChange={(v) => set('escopo.piloto.telefones', v.map((x) => x.replace(/\D/g, '')).filter(Boolean))} placeholder="5511..." />
        </Field>
      </SectionCard>
      <SectionCard title="Corte e bloqueios">
        <Grid>
          <Field label="Só conversas criadas depois de" hint="Vazio = todas. Evita o agente pegar conversas antigas." error={errorFor(errors, 'escopo.cutoverAfter')}>
            <TextInput type="datetime-local" value={cfg.escopo.cutoverAfter ? String(cfg.escopo.cutoverAfter).slice(0, 16) : ''} onChange={(v) => set('escopo.cutoverAfter', v ? new Date(v).toISOString() : null)} />
          </Field>
          <Field label="Números que o agente nunca responde">
            <ChipsInput value={cfg.escopo.telefonesBloqueados} onChange={(v) => set('escopo.telefonesBloqueados', v.map((x) => x.replace(/\D/g, '')).filter(Boolean))} placeholder="5511..." />
          </Field>
        </Grid>
        <Callout>Grupos, listas e números que recebem alertas nunca são respondidos.</Callout>
      </SectionCard>
    </div>
  )
}

// ───────────────────────── 2. Cérebro ─────────────────────────
function CerebroSection({ cfg, set, meta, errors, keys }) {
  const models = meta?.models || []
  const opts = models.map((m) => ({ value: m.id, label: `${m.label} — US$ ${m.priceIn}/${m.priceOut} por 1M tokens` }))
  const main = models.find((m) => m.id === cfg.cerebro.modelo)
  const effortOpts = (main?.efforts || ['low', 'medium', 'high']).map((e) => ({ value: e, label: e }))
  const est = useMemo(() => {
    if (!main) return null
    const inTok = 6000
    const outTok = Math.min(cfg.cerebro.tokens || 1200, 400)
    return ((inTok * main.priceIn + outTok * main.priceOut) / 1e6) * 1000
  }, [main, cfg.cerebro.tokens])
  const needs = (id) => models.find((m) => m.id === id)?.provider
  const missing = [cfg.cerebro.modelo, cfg.cerebro.modeloReserva]
    .filter(Boolean)
    .map(needs)
    .filter((p) => p && !keys?.[p]?.configured)
  return (
    <div className="space-y-4">
      {missing.length > 0 && <Callout tone="error">Falta a chave {[...new Set(missing)].map((p) => (p === 'anthropic' ? 'Anthropic' : 'OpenAI')).join(' e ')} da empresa para estes modelos. Sem ela o agente não liga.</Callout>}
      <SectionCard title="Modelos">
        <Grid>
          <Field label="Modelo principal" error={errorFor(errors, 'cerebro.modelo')}>
            <SelectInput value={cfg.cerebro.modelo} onChange={(v) => set('cerebro.modelo', v)} options={opts} />
          </Field>
          <Field label="Modelo reserva (se o principal falhar)" hint="Também usa a chave da empresa.">
            <SelectInput value={cfg.cerebro.modeloReserva} onChange={(v) => set('cerebro.modeloReserva', v)} options={opts} placeholder="Nenhum" />
          </Field>
          <Field label="Esforço (raciocínio)" hint="Mais esforço = respostas mais pensadas, mais caras e lentas." error={errorFor(errors, 'cerebro.esforco')}>
            <SelectInput value={cfg.cerebro.esforco} onChange={(v) => set('cerebro.esforco', v)} options={effortOpts} />
          </Field>
        </Grid>
      </SectionCard>
      <SectionCard title="Limites">
        <Grid cols={3}>
          <Field label="Tokens por resposta">
            <NumberInput value={cfg.cerebro.tokens} onChange={(v) => set('cerebro.tokens', v)} min={200} max={8000} />
          </Field>
          <Field label="Tokens por follow-up">
            <NumberInput value={cfg.cerebro.tokensFu} onChange={(v) => set('cerebro.tokensFu', v)} min={100} max={4000} />
          </Field>
          <Field label="Mensagens de histórico">
            <NumberInput value={cfg.cerebro.contexto} onChange={(v) => set('cerebro.contexto', v)} min={4} max={120} />
          </Field>
          <Field label="Tempo máximo">
            <NumberInput value={cfg.cerebro.timeoutSeg} onChange={(v) => set('cerebro.timeoutSeg', v)} min={10} max={180} suffix="seg" />
          </Field>
        </Grid>
        {est != null && <p className="text-xs text-stone-400">Estimativa: ~US$ {est.toFixed(2)} a cada 1.000 respostas (6 mil tokens de entrada, sem contar cache, que barateia a base de conhecimento).</p>}
      </SectionCard>
    </div>
  )
}

// ───────────────────────── 3. Identidade ─────────────────────────
function IdentidadeSection({ cfg, set, errors, onPreviewPrompt }) {
  return (
    <div className="space-y-4">
      <SectionCard title="Quem é o agente" right={<Button size="sm" variant="outline" onClick={onPreviewPrompt}><Eye className="h-4 w-4" /> Ver prompt</Button>}>
        <Grid>
          <Field label="Nome do agente" error={errorFor(errors, 'identidade.nome')}>
            <TextInput value={cfg.identidade.nome} onChange={(v) => set('identidade.nome', v)} />
          </Field>
          <Field label="Empresa" error={errorFor(errors, 'identidade.empresa')}>
            <TextInput value={cfg.identidade.empresa} onChange={(v) => set('identidade.empresa', v)} />
          </Field>
        </Grid>
        <Field label="Como se apresenta" hint="Pode usar {{agente}} e {{empresa}}.">
          <TextInput value={cfg.identidade.apresentacao} onChange={(v) => set('identidade.apresentacao', v)} />
        </Field>
        <Field label="Tom de voz">
          <TextArea value={cfg.identidade.tom} onChange={(v) => set('identidade.tom', v)} rows={4} />
        </Field>
        <Field label="Instruções gerais">
          <TextArea value={cfg.identidade.instrucoes} onChange={(v) => set('identidade.instrucoes', v)} rows={6} />
        </Field>
      </SectionCard>
      <SectionCard title="Ritmo das mensagens" description="Como o agente quebra e espaça as mensagens, igual a uma pessoa digitando.">
        <Grid cols={3}>
          <Field label="Máximo de balões">
            <NumberInput value={cfg.identidade.maxBaloes} onChange={(v) => set('identidade.maxBaloes', v)} min={1} max={6} />
          </Field>
          <Field label="Intervalo entre balões (mín.)">
            <NumberInput value={cfg.identidade.intervaloMinSeg} onChange={(v) => set('identidade.intervaloMinSeg', v)} min={0} max={30} suffix="seg" />
          </Field>
          <Field label="Intervalo entre balões (máx.)">
            <NumberInput value={cfg.identidade.intervaloMaxSeg} onChange={(v) => set('identidade.intervaloMaxSeg', v)} min={0} max={60} suffix="seg" />
          </Field>
          <Field label="Espera o lead terminar (mín.)" hint="Debounce: junta mensagens seguidas.">
            <NumberInput value={cfg.identidade.debounceMinSeg} onChange={(v) => set('identidade.debounceMinSeg', v)} min={3} max={120} suffix="seg" />
          </Field>
          <Field label="Espera o lead terminar (máx.)">
            <NumberInput value={cfg.identidade.debounceMaxSeg} onChange={(v) => set('identidade.debounceMaxSeg', v)} min={3} max={180} suffix="seg" />
          </Field>
          <Field label="Emoji">
            <SelectInput value={cfg.identidade.emoji} onChange={(v) => set('identidade.emoji', v)} options={[{ value: 'nenhum', label: 'Nenhum' }, { value: 'pouco', label: 'Pouco' }, { value: 'normal', label: 'Normal' }]} />
          </Field>
        </Grid>
      </SectionCard>
    </div>
  )
}

// ───────────────────────── 4. Funil ─────────────────────────
function FunilSection({ cfg, set, meta, errors, onCreateMissing }) {
  const estagios = cfg.funil.estagios || []
  const stageOpts = stageOptionsFor(meta, cfg.escopo.contas, cfg.funil.quadroId)
  const keyOpts = estagios.map((s) => ({ value: s.key, label: s.nome || s.key }))
  const missing = estagios.filter((s) => !s.etapaId).length
  const tags = tagNames(meta, cfg.escopo.contas)
  return (
    <div className="space-y-4">
      <SectionCard
        title="Estágios do funil"
        description="Cada estágio liga numa etapa do Kanban. 'Quem atua' = agente, humano (o agente para) ou encerrado."
        right={
          missing > 0 && cfg.escopo.contas.length > 0 ? (
            <Button size="sm" variant="outline" onClick={onCreateMissing}>
              <Wand2 className="h-4 w-4" /> Criar {missing} etapa(s) que faltam
            </Button>
          ) : null
        }
      >
        {!cfg.escopo.contas.length && <Callout tone="warn">Escolha as contas na seção 1 para mapear as etapas do Kanban.</Callout>}
        {(meta?.quadros || []).some((q) => cfg.escopo.contas.includes(q.userId)) ? (
          <Field label="Quadro do funil">
            <SelectInput
              value={cfg.funil.quadroId || ''}
              onChange={(v) => set('funil.quadroId', v || null)}
              options={(meta.quadros || [])
                .filter((q) => cfg.escopo.contas.includes(q.userId))
                .map((q) => ({ value: q.id, label: `${q.nome}${q.padrao ? ' (padrão)' : ''}${q.entradaDeLeads ? ' · recebe leads' : ''}` }))}
              placeholder="Quadro padrão"
            />
          </Field>
        ) : null}
        <Field label="Estágio inicial">
          <SelectInput value={cfg.funil.estagioInicial} onChange={(v) => set('funil.estagioInicial', v)} options={keyOpts} />
        </Field>
        <ListEditor
          items={estagios}
          onChange={(v) => set('funil.estagios', v)}
          collapsible
          itemTitle={(s) => `${s.nome || s.key} · ${s.quemAtua}${s.etapaId ? '' : ' · sem etapa'}`}
          newItem={(items) => ({ key: `estagio_${items.length + 1}`, nome: 'Novo estágio', etapaId: null, objetivo: '', instrucoes: '', criterioSaida: '', proximo: null, aoSair: { addTags: [], removeTags: [], etapaId: null }, quemAtua: 'agente', mensagemEntrada: '', followUp: { ativo: false, toques: [], ultimo: { estagio: null, addTags: [], etapaId: null } } })}
          addLabel="Adicionar estágio"
          renderItem={(s, patch, i) => (
            <>
              <Grid cols={3}>
                <Field label="Nome">
                  <TextInput value={s.nome} onChange={(v) => patch({ nome: v, ...(s.key.startsWith('estagio_') ? { key: slugKey(v) || s.key } : {}) })} />
                </Field>
                <Field label="Chave" hint="Usada pelo agente e nos gatilhos." error={errorFor(errors, `funil.estagios.${i}.key`)}>
                  <TextInput value={s.key} onChange={(v) => patch({ key: slugKey(v) })} />
                </Field>
                <Field label="Quem atua">
                  <SelectInput value={s.quemAtua} onChange={(v) => patch({ quemAtua: v })} options={[{ value: 'agente', label: 'Agente' }, { value: 'humano', label: 'Humano (agente para)' }, { value: 'encerrado', label: 'Encerrado' }]} />
                </Field>
              </Grid>
              <Grid>
                <Field label="Etapa do Kanban" error={errorFor(errors, `funil.estagios.${i}.etapaId`)}>
                  <SelectInput value={s.etapaId} onChange={(v) => patch({ etapaId: v, etapaNome: stageOpts.find((o) => o.value === v)?.label || s.etapaNome })} options={stageOpts} placeholder="— sem etapa —" />
                </Field>
                <Field label="Próximo estágio" error={errorFor(errors, `funil.estagios.${i}.proximo`)}>
                  <SelectInput value={s.proximo} onChange={(v) => patch({ proximo: v })} options={keyOpts.filter((o) => o.value !== s.key)} placeholder="—" />
                </Field>
              </Grid>
              {s.quemAtua === 'agente' && (
                <>
                  <Field label="Objetivo do agente neste estágio">
                    <TextArea value={s.objetivo} onChange={(v) => patch({ objetivo: v })} rows={2} />
                  </Field>
                  <Field label="Como agir">
                    <TextArea value={s.instrucoes} onChange={(v) => patch({ instrucoes: v })} rows={3} />
                  </Field>
                  <Field label="Quando avançar (critério de saída)">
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
                <Field label="Ao sair: adicionar tags">
                  <ChipsInput value={s.aoSair?.addTags || []} onChange={(v) => patch({ aoSair: { ...s.aoSair, addTags: v } })} suggestions={tags} />
                </Field>
                <Field label="Ao sair: remover tags">
                  <ChipsInput value={s.aoSair?.removeTags || []} onChange={(v) => patch({ aoSair: { ...s.aoSair, removeTags: v } })} suggestions={tags} />
                </Field>
              </Grid>
            </>
          )}
        />
      </SectionCard>
      <SectionCard title="Critério de QUALIFICADO" description="Quando o agente aplica a tag de qualificado. Seja explícito.">
        <Switch checked={cfg.funil.qualificado.ativo} onChange={(v) => set('funil.qualificado.ativo', v)} label="Marcar qualificado" />
        <Grid>
          <Field label="Tag">
            <TextInput value={cfg.funil.qualificado.tag} onChange={(v) => set('funil.qualificado.tag', v)} />
          </Field>
          <Field label="Tag na primeira resposta (opcional)">
            <TextInput value={cfg.funil.tagPrimeiraResposta || ''} onChange={(v) => set('funil.tagPrimeiraResposta', v || null)} />
          </Field>
        </Grid>
        <Field label="Critério" error={errorFor(errors, 'funil.qualificado.criterio')}>
          <TextArea value={cfg.funil.qualificado.criterio} onChange={(v) => set('funil.qualificado.criterio', v)} rows={3} />
        </Field>
      </SectionCard>
    </div>
  )
}

// ───────────────────────── 5. Conhecimento ─────────────────────────
function ConhecimentoSection({ cfg, set, errors, onCatalogSync, syncing, onExtractDoc }) {
  const k = cfg.conhecimento
  const [slug, setSlug] = useState(k.catalogo.slug || '')
  const faixasText = (p) => (p.faixas || []).map((f) => `${f.minQtd}:${f.preco}`).join(', ')
  const parseFaixas = (t) =>
    String(t || '')
      .split(',')
      .map((x) => x.split(':').map((y) => Number(String(y).replace(',', '.').trim())))
      .filter(([a, b]) => a > 0 && b > 0)
      .map(([minQtd, preco]) => ({ minQtd, preco }))
  return (
    <div className="space-y-4">
      <SectionCard title="Catálogo Vesto" description="Puxa produtos, preços por faixa, cores e tamanhos do catálogo. Atualiza só o rascunho.">
        <div className="flex flex-col gap-2 sm:flex-row">
          <TextInput value={slug} onChange={setSlug} placeholder="slug do catálogo (ex.: baseset)" />
          <Button onClick={() => onCatalogSync(slug)} disabled={!slug || syncing}>
            <RefreshCw className={`h-4 w-4 ${syncing ? 'animate-spin' : ''}`} /> Sincronizar
          </Button>
        </div>
        {k.catalogo.ultimaSync && (
          <p className="text-xs text-stone-500">
            Última sincronização: {new Date(k.catalogo.ultimaSync).toLocaleString('pt-BR')} · {k.catalogo.totalProdutos} produtos{k.catalogo.link ? ` · ${k.catalogo.link}` : ''}
          </p>
        )}
        {errorFor(errors, 'conhecimento.catalogo.slug') && <Callout tone="error">{errorFor(errors, 'conhecimento.catalogo.slug')}</Callout>}
        <Field label="Link do catálogo enviado ao lead">
          <TextInput value={k.catalogo.link} onChange={(v) => set('conhecimento.catalogo.link', v)} />
        </Field>
      </SectionCard>
      <SectionCard title={`Produtos (${(k.produtos || []).length})`} description="Desligue um produto para o agente não oferecer. Os do catálogo são atualizados na sincronização; os manuais ficam.">
        <ListEditor
          items={k.produtos || []}
          onChange={(v) => set('conhecimento.produtos', v)}
          collapsible
          itemTitle={(p) => `${p.ativo === false ? '⏸ ' : ''}${p.nome || 'Produto'}${p.preco != null ? ` — R$ ${Number(p.preco).toFixed(2)}` : ''}${p.origem === 'catalogo' ? ' · catálogo' : ''}`}
          newItem={() => ({ id: `manual_${Date.now()}`, nome: '', categoria: '', preco: null, faixas: [], tamanhos: [], cores: [], descricao: '', ativo: true, origem: 'manual' })}
          addLabel="Produto manual"
          renderItem={(p, patch) => (
            <>
              <Switch checked={p.ativo !== false} onChange={(v) => patch({ ativo: v })} label="Oferecer este produto" />
              <Grid cols={3}>
                <Field label="Nome">
                  <TextInput value={p.nome} onChange={(v) => patch({ nome: v })} disabled={p.origem === 'catalogo'} />
                </Field>
                <Field label="Preço unitário (R$)">
                  <NumberInput value={p.preco} onChange={(v) => patch({ preco: v })} step={0.01} disabled={p.origem === 'catalogo'} />
                </Field>
                <Field label="Faixas (qtd:preço)" hint="Ex.: 10:29.9, 50:27.9">
                  <TextInput value={faixasText(p)} onChange={(v) => patch({ faixas: parseFaixas(v) })} disabled={p.origem === 'catalogo'} />
                </Field>
              </Grid>
              <Grid>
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
      </SectionCard>
      <SectionCard title="Regras comerciais">
        <Grid>
          {[
            ['pedidoMinimo', 'Pedido mínimo'],
            ['faixas', 'Faixas / descontos'],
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
      <SectionCard title="Ofertas com validade" description="Depois da data, a oferta some sozinha do que o agente sabe.">
        <ListEditor
          items={k.ofertas || []}
          onChange={(v) => set('conhecimento.ofertas', v)}
          itemTitle={(o) => `${o.ativo === false ? '⏸ ' : ''}${o.titulo || 'Oferta'}${o.validaAte ? ` · até ${new Date(o.validaAte).toLocaleDateString('pt-BR')}` : ''}`}
          newItem={{ titulo: '', descricao: '', validaDe: null, validaAte: null, ativo: true }}
          addLabel="Oferta"
          renderItem={(o, patch, i) => (
            <>
              <Grid>
                <Field label="Título">
                  <TextInput value={o.titulo} onChange={(v) => patch({ titulo: v })} />
                </Field>
                <Switch checked={o.ativo !== false} onChange={(v) => patch({ ativo: v })} label="Ativa" />
              </Grid>
              <Field label="Descrição">
                <TextArea value={o.descricao} onChange={(v) => patch({ descricao: v })} rows={2} />
              </Field>
              <Grid>
                <Field label="Vale a partir de">
                  <TextInput type="date" value={o.validaDe ? String(o.validaDe).slice(0, 10) : ''} onChange={(v) => patch({ validaDe: v ? `${v}T00:00:00-03:00` : null })} />
                </Field>
                <Field label="Vale até" error={errorFor(errors, `conhecimento.ofertas.${i}.validaAte`)}>
                  <TextInput type="date" value={o.validaAte ? String(o.validaAte).slice(0, 10) : ''} onChange={(v) => patch({ validaAte: v ? `${v}T23:59:59-03:00` : null })} />
                </Field>
              </Grid>
            </>
          )}
        />
      </SectionCard>
      <SectionCard title="Ofertas com roteiro" description="Preço, etapas em ordem, dúvidas e a regra que avisa uma pessoa quando o lead aceita.">
        <OffersEditor
          value={k.ofertasRoteiro || []}
          onChange={(v) => set('conhecimento.ofertasRoteiro', v)}
          rules={cfg.humano.gatilhos || []}
          error={(p) => errorFor(errors, `conhecimento.ofertasRoteiro.${p}`)}
        />
      </SectionCard>
      <SectionCard title="Links">
        <ListEditor
          items={k.links || []}
          onChange={(v) => set('conhecimento.links', v)}
          itemTitle={(l) => l.nome || l.url || 'Link'}
          newItem={{ nome: '', url: '', quando: '' }}
          addLabel="Link"
          renderItem={(l, patch) => (
            <Grid cols={3}>
              <Field label="Nome">
                <TextInput value={l.nome} onChange={(v) => patch({ nome: v })} />
              </Field>
              <Field label="URL">
                <TextInput value={l.url} onChange={(v) => patch({ url: v })} />
              </Field>
              <Field label="Quando usar">
                <TextInput value={l.quando} onChange={(v) => patch({ quando: v })} />
              </Field>
            </Grid>
          )}
        />
      </SectionCard>
      <SectionCard title="Perguntas frequentes">
        <ListEditor
          items={k.faq || []}
          onChange={(v) => set('conhecimento.faq', v)}
          itemTitle={(f) => f.pergunta || 'Pergunta'}
          newItem={{ pergunta: '', resposta: '' }}
          addLabel="Pergunta"
          renderItem={(f, patch) => (
            <>
              <TextInput value={f.pergunta} onChange={(v) => patch({ pergunta: v })} placeholder="Pergunta" />
              <TextArea value={f.resposta} onChange={(v) => patch({ resposta: v })} rows={2} placeholder="Resposta" />
            </>
          )}
        />
      </SectionCard>
      <SectionCard title="Objeções">
        <ListEditor
          items={k.objecoes || []}
          onChange={(v) => set('conhecimento.objecoes', v)}
          itemTitle={(o) => o.objecao || 'Objeção'}
          newItem={{ objecao: '', resposta: '' }}
          addLabel="Objeção"
          renderItem={(o, patch) => (
            <>
              <TextInput value={o.objecao} onChange={(v) => patch({ objecao: v })} placeholder='Ex.: "tá caro"' />
              <TextArea value={o.resposta} onChange={(v) => patch({ resposta: v })} rows={2} placeholder="Como responder" />
            </>
          )}
        />
      </SectionCard>
      <SectionCard title="Texto livre e documentos">
        <Field label="Informações gerais">
          <TextArea value={k.texto} onChange={(v) => set('conhecimento.texto', v)} rows={6} />
        </Field>
        <div className="space-y-2">
          {(k.documentos || []).map((d, i) => (
            <div key={i} className="flex items-center gap-2 rounded-lg border border-brand-700 px-3 py-2 text-xs text-stone-300">
              <FileText className="h-4 w-4 text-stone-500" />
              <span className="min-w-0 flex-1 truncate">{d.nome}</span>
              <span className="text-stone-500">{(d.texto || '').length.toLocaleString('pt-BR')} caracteres</span>
              <button type="button" className="text-stone-500 hover:text-red-400" onClick={() => set('conhecimento.documentos', k.documentos.filter((_, j) => j !== i))}>
                Remover
              </button>
            </div>
          ))}
          <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-dashed border-brand-600 px-3 py-1.5 text-xs text-stone-300 hover:border-accent-500/50">
            <FileText className="h-3.5 w-3.5" /> Adicionar PDF ou TXT
            <input type="file" accept=".pdf,.txt,application/pdf,text/plain" className="hidden" onChange={(e) => e.target.files?.[0] && onExtractDoc(e.target.files[0]).finally(() => (e.target.value = ''))} />
          </label>
        </div>
      </SectionCard>
    </div>
  )
}

// ───────────────────────── 6. Mensagens ─────────────────────────
function MensagensSection({ cfg, set, errors }) {
  const m = cfg.mensagens
  const keys = (cfg.humano.gatilhos || []).map((g) => g.key)
  const convOpts = [
    { value: 'respondeu', label: 'Lead respondeu' },
    ...(cfg.funil.estagios || []).map((s) => ({ value: `estagio:${s.key}`, label: `Chegou em ${s.nome}` })),
    ...(cfg.funil.qualificado?.tag ? [{ value: `tag:${cfg.funil.qualificado.tag}`, label: `Ganhou a tag ${cfg.funil.qualificado.tag}` }] : []),
  ]
  return (
    <div className="space-y-4">
      <SectionCard title="Abertura fixa (teste A/B)" description="Primeira resposta numa conversa nova, sem gastar IA. As variantes são sorteadas e a conversão aparece na Atividade.">
        <Switch checked={m.abertura.ativo} onChange={(v) => set('mensagens.abertura.ativo', v)} label="Usar abertura fixa" />
        <Field label="Conta como conversão quando" error={errorFor(errors, 'mensagens.abertura.conversao')}>
          <SelectInput value={m.abertura.conversao} onChange={(v) => set('mensagens.abertura.conversao', v)} options={convOpts} />
        </Field>
        <ListEditor
          items={m.abertura.variantes || []}
          onChange={(v) => set('mensagens.abertura.variantes', v)}
          itemTitle={(v) => `Variante ${v.key}${v.ativo === false ? ' (pausada)' : ''}`}
          newItem={(items) => ({ key: String.fromCharCode(65 + items.length), ativo: true, baloes: [''] })}
          max={4}
          addLabel="Variante"
          renderItem={(v, patch) => (
            <>
              <Switch checked={v.ativo !== false} onChange={(x) => patch({ ativo: x })} label="Ativa" />
              <Field label="Balões (um por linha em branco)" hint="Pode usar {{nome}}, {{agente}}, {{empresa}}.">
                <TextArea value={(v.baloes || []).join('\n\n')} onChange={(x) => patch({ baloes: x.split(/\n\s*\n/) })} rows={4} />
              </Field>
            </>
          )}
        />
      </SectionCard>
      <SectionCard title="Passagem para humano" description="O que o agente diz ao lead quando passa a conversa. {{responsavel}} e {{quando}} (horário do time) são preenchidos.">
        <Field label="Mensagem padrão">
          <TextArea value={m.passagem.padrao} onChange={(v) => set('mensagens.passagem.padrao', v)} rows={2} />
        </Field>
        {keys.map((k) => (
          <Field key={k} label={`Por motivo: ${cfg.humano.gatilhos.find((g) => g.key === k)?.nome || k}`} hint="Vazio = usa a padrão. Não é usada se o gatilho tiver mensagem própria (Quando chamar humano).">
            <TextArea value={m.passagem.porGatilho?.[k] || ''} onChange={(v) => set(`mensagens.passagem.porGatilho.${k}`, v)} rows={2} />
          </Field>
        ))}
      </SectionCard>
      <SectionCard title="Outras mensagens">
        <Field label="Reserva (se a IA falhar)" hint="Uma por linha. O agente nunca fica mudo.">
          <TextArea value={(m.reserva || []).join('\n')} onChange={(v) => set('mensagens.reserva', v.split('\n'))} rows={3} />
        </Field>
        <Field label="Fora do horário do time" hint="Sai no lugar de {{quando}} na mensagem de passagem; sem {{quando}}, entra no fim dela. Só com o time fechado.">
          <TextInput value={m.foraHorario} onChange={(v) => set('mensagens.foraHorario', v)} />
        </Field>
      </SectionCard>
      <SectionCard title="Frases de anúncio" description="Se a primeira mensagem do lead tiver a frase, o agente sabe de qual anúncio veio.">
        <ListEditor
          items={m.frasesAnuncio || []}
          onChange={(v) => set('mensagens.frasesAnuncio', v)}
          itemTitle={(f) => f.frase || 'Frase'}
          newItem={{ frase: '', instrucao: '' }}
          addLabel="Frase"
          renderItem={(f, patch) => (
            <Grid>
              <Field label="Frase">
                <TextInput value={f.frase} onChange={(v) => patch({ frase: v })} />
              </Field>
              <Field label="O que fazer">
                <TextInput value={f.instrucao} onChange={(v) => patch({ instrucao: v })} />
              </Field>
            </Grid>
          )}
        />
      </SectionCard>
    </div>
  )
}

// ───────────────────────── 7. Follow-up ─────────────────────────
function FollowUpSection({ cfg, set, meta, errors }) {
  const f = cfg.followUp
  const keyOpts = (cfg.funil.estagios || []).map((s) => ({ value: s.key, label: s.nome }))
  const stageOpts = stageOptionsFor(meta, cfg.escopo.contas, cfg.funil.quadroId)
  const tags = tagNames(meta, cfg.escopo.contas)
  return (
    <div className="space-y-4">
      <SectionCard title="Janela e limites" description="Nada sai fora da janela: o que cairia de madrugada sai na abertura, espalhado aleatoriamente.">
        <Grid cols={4}>
          <Field label="Início" error={errorFor(errors, 'followUp.janela')}>
            <NumberInput value={f.janela.inicio} onChange={(v) => set('followUp.janela.inicio', v)} min={0} max={23} suffix="h" />
          </Field>
          <Field label="Fim">
            <NumberInput value={f.janela.fim} onChange={(v) => set('followUp.janela.fim', v)} min={1} max={24} suffix="h" />
          </Field>
          <Field label="Espalhar na abertura">
            <NumberInput value={f.distribuirMin} onChange={(v) => set('followUp.distribuirMin', v)} min={0} max={240} suffix="min" />
          </Field>
          <Field label="Máx. sem resposta">
            <NumberInput value={f.maxSemResposta} onChange={(v) => set('followUp.maxSemResposta', v)} min={1} max={10} />
          </Field>
          <Field label="Parar se lead sumiu há">
            <NumberInput value={f.diasSemMensagem} onChange={(v) => set('followUp.diasSemMensagem', v)} min={1} max={365} suffix="dias" />
          </Field>
        </Grid>
        <Switch checked={f.responderForaJanela} onChange={(v) => set('followUp.responderForaJanela', v)} label="Responder o lead mesmo fora da janela (só follow-up respeita a janela)" />
        <Switch checked={f.marcos?.ativo} onChange={(v) => set('followUp.marcos.ativo', v)} label='Aceitar datas combinadas ("me chama sexta")' />
      </SectionCard>
      {(cfg.funil.estagios || []).map((s, i) =>
        s.quemAtua !== 'agente' ? null : (
          <SectionCard key={s.key} title={`Estágio: ${s.nome}`} description="Toques quando o lead para de responder. O tempo conta a partir da última mensagem do agente.">
            <Switch checked={s.followUp?.ativo} onChange={(v) => set(`funil.estagios.${i}.followUp.ativo`, v)} label="Follow-up neste estágio" />
            {s.followUp?.ativo && (
              <>
                <ListEditor
                  items={s.followUp.toques || []}
                  onChange={(v) => set(`funil.estagios.${i}.followUp.toques`, v)}
                  itemTitle={(t, j) => `${j + 1}º toque · ${t.apos} ${t.unidade}`}
                  newItem={{ apos: 1, unidade: 'd', angulo: '', ativo: true }}
                  max={8}
                  addLabel="Toque"
                  renderItem={(t, patch, j) => (
                    <Grid cols={3}>
                      <Field label="Depois de" error={errorFor(errors, `funil.estagios.${i}.followUp.toques.${j}.apos`)}>
                        <NumberInput value={t.apos} onChange={(v) => patch({ apos: v })} min={1} />
                      </Field>
                      <Field label="Unidade">
                        <SelectInput value={t.unidade} onChange={(v) => patch({ unidade: v })} options={[{ value: 'min', label: 'minutos' }, { value: 'h', label: 'horas' }, { value: 'd', label: 'dias' }]} />
                      </Field>
                      <Field label="Ângulo do toque">
                        <TextInput value={t.angulo} onChange={(v) => patch({ angulo: v })} />
                      </Field>
                    </Grid>
                  )}
                />
                <Grid cols={3}>
                  <Field label="Depois do último: ir para estágio" error={errorFor(errors, `funil.estagios.${i}.followUp.ultimo`)}>
                    <SelectInput value={s.followUp.ultimo?.estagio} onChange={(v) => set(`funil.estagios.${i}.followUp.ultimo.estagio`, v)} options={keyOpts.filter((o) => o.value !== s.key)} placeholder="— fica —" />
                  </Field>
                  <Field label="…e mover no Kanban">
                    <SelectInput value={s.followUp.ultimo?.etapaId} onChange={(v) => set(`funil.estagios.${i}.followUp.ultimo.etapaId`, v)} options={stageOpts} placeholder="— igual ao estágio —" />
                  </Field>
                  <Field label="…e aplicar tags">
                    <ChipsInput value={s.followUp.ultimo?.addTags || []} onChange={(v) => set(`funil.estagios.${i}.followUp.ultimo.addTags`, v)} suggestions={tags} />
                  </Field>
                </Grid>
              </>
            )}
          </SectionCard>
        ),
      )}
    </div>
  )
}

// ───────────────────────── 8. Gatilhos humanos ─────────────────────────
function HumanoSection({ cfg, set, meta, errors, onPreviewRule }) {
  const keyOpts = (cfg.funil.estagios || []).map((s) => ({ value: s.key, label: s.nome }))
  const alertOpts = (meta?.alertTypes || []).filter((a) => a.key !== '*').map((a) => ({ value: a.key, label: a.label }))
  const tags = tagNames(meta, cfg.escopo.contas)
  const stageOpts = stageOptionsFor(meta, cfg.escopo.contas, cfg.funil.quadroId)
  return (
    <SectionCard title="Quando chamar humano" description="O agente decide pelo sentido (descrição), não só pelas palavras. Ao disparar: tags, estágio/etapa, mensagem de passagem e alerta.">
      <ListEditor
        items={cfg.humano.gatilhos || []}
        onChange={(v) => set('humano.gatilhos', v)}
        collapsible
        itemTitle={(g) => `${g.ativo === false ? '⏸ ' : ''}${g.nome || g.key}`}
        newItem={(items) => ({ key: `gatilho_${items.length + 1}`, ativo: true, nome: '', descricao: '', palavras: [], acao: { tags: ['ATENDIMENTO HUMANO'], etapaId: null, estagio: null, mensagem: '', alertaTipo: 'humano', parar: true } })}
        addLabel="Gatilho"
        renderItem={(g, patch, i) => (
          <>
            <Switch checked={g.ativo !== false} onChange={(v) => patch({ ativo: v })} label="Ativo" />
            <Grid>
              <Field label="Nome">
                <TextInput value={g.nome} onChange={(v) => patch({ nome: v, ...(g.key.startsWith('gatilho_') ? { key: slugKey(v) || g.key } : {}) })} />
              </Field>
              <Field label="Chave" error={errorFor(errors, `humano.gatilhos.${i}.key`)}>
                <TextInput value={g.key} onChange={(v) => patch({ key: slugKey(v) })} />
              </Field>
            </Grid>
            <Field label="Quando disparar (descrição para o agente)">
              <TextArea value={g.descricao} onChange={(v) => patch({ descricao: v })} rows={2} />
            </Field>
            <Field label="Palavras de apoio">
              <ChipsInput value={g.palavras || []} onChange={(v) => patch({ palavras: v })} />
            </Field>
            <RuleConditionFields rule={g} patch={patch} error={(p) => errorFor(errors, `humano.gatilhos.${i}.${p}`)} />
            <Grid>
              <Field label="Aplicar tags">
                <ChipsInput value={g.acao?.tags || []} onChange={(v) => patch({ acao: { ...g.acao, tags: v } })} suggestions={tags} />
              </Field>
              <Field label="Ir para estágio">
                <SelectInput value={g.acao?.estagio} onChange={(v) => patch({ acao: { ...g.acao, estagio: v } })} options={keyOpts} placeholder="— não muda —" />
              </Field>
              <Field label="Mover no Kanban (se não mudar estágio)">
                <SelectInput value={g.acao?.etapaId} onChange={(v) => patch({ acao: { ...g.acao, etapaId: v } })} options={stageOpts} placeholder="—" />
              </Field>
              <Field label="Tipo de alerta">
                <SelectInput value={g.acao?.alertaTipo} onChange={(v) => patch({ acao: { ...g.acao, alertaTipo: v } })} options={alertOpts} placeholder="Sem alerta" />
              </Field>
            </Grid>
            <Field label="Mensagem ao lead (própria deste gatilho)" hint="Vazio = usa a mensagem por motivo ou a padrão, em Mensagens." error={errorFor(errors, `humano.gatilhos.${i}.acao.mensagem`)}>
              <TextArea value={g.acao?.mensagem || ''} onChange={(v) => patch({ acao: { ...g.acao, mensagem: v } })} rows={2} />
            </Field>
            <RuleActionFields rule={g} patch={patch} error={(p) => errorFor(errors, `humano.gatilhos.${i}.${p}`)} onPreview={onPreviewRule} forHoras="Usa o horário do time (Identidade)." />
          </>
        )}
      />
    </SectionCard>
  )
}

// ───────────────────────── 9. Alertas ─────────────────────────
function AlertasSection({ cfg, set, meta, errors, onPreviewAlert, alertPreview }) {
  const a = cfg.alertas
  const types = meta?.alertTypes || []
  const accounts = (meta?.accounts || []).filter((x) => cfg.escopo.contas.length === 0 || cfg.escopo.contas.includes(x.userId) || true)
  const instancePhones = new Set((meta?.accounts || []).map((x) => String(x.phone || '').replace(/\D/g, '')).filter(Boolean))
  return (
    <div className="space-y-4">
      <SectionCard title="Quem recebe" description="Cada responsável recebe só os tipos marcados. Use o WhatsApp pessoal do dono, não um número conectado no CRM.">
        <ListEditor
          items={a.destinatarios || []}
          onChange={(v) => set('alertas.destinatarios', v)}
          itemTitle={(d) => `${d.nome || 'Responsável'} · ${d.telefone || 'sem número'}`}
          newItem={{ nome: '', telefone: '', tipos: ['*'] }}
          addLabel="Responsável"
          renderItem={(d, patch, i) => {
            const tel = String(d.telefone || '').replace(/\D/g, '')
            return (
              <>
                <Grid>
                  <Field label="Nome">
                    <TextInput value={d.nome} onChange={(v) => patch({ nome: v })} />
                  </Field>
                  <Field label="WhatsApp" error={errorFor(errors, `alertas.destinatarios.${i}.telefone`)}>
                    <TextInput value={d.telefone} onChange={(v) => patch({ telefone: v.replace(/\D/g, '') })} placeholder="5511..." />
                  </Field>
                </Grid>
                {tel && instancePhones.has(tel) && <Callout tone="warn">Este número está conectado no CRM. O alerta cai numa conversa do próprio CRM, e o agente e os fluxos não respondem nela.</Callout>}
                <Field label="Recebe">
                  <CheckList value={d.tipos || []} onChange={(v) => patch({ tipos: v })} options={types.map((t) => ({ value: t.key, label: t.label }))} />
                </Field>
              </>
            )
          }}
        />
        <Field label="Enviar pelo WhatsApp da conta" hint="Vazio = primeira conta do escopo.">
          <SelectInput value={a.instanciaUserId} onChange={(v) => set('alertas.instanciaUserId', v)} options={accounts.map((x) => ({ value: x.userId, label: `${x.name}${x.phone ? ` · ${x.phone}` : ''}${x.connected ? '' : ' (desconectado)'}` }))} placeholder="— automático —" />
        </Field>
      </SectionCard>
      <SectionCard title="Texto do alerta" description="Linhas com variável vazia somem sozinhas." right={<Button size="sm" variant="outline" onClick={onPreviewAlert}><Eye className="h-4 w-4" /> Prévia</Button>}>
        <TextArea value={a.template} onChange={(v) => set('alertas.template', v)} rows={8} mono />
        <p className="text-[11px] text-stone-500">Variáveis: {(meta?.placeholders || []).map((p) => `{{${p}}}`).join(' ')}</p>
        {alertPreview && <pre className="whitespace-pre-wrap rounded-xl border border-brand-700 bg-brand-950/60 p-3 text-xs text-stone-200">{alertPreview}</pre>}
      </SectionCard>
      <SectionCard title="SLA" description="Se ninguém responder o lead depois da passagem, alerta de novo.">
        <Switch checked={a.sla.ativo} onChange={(v) => set('alertas.sla.ativo', v)} label="Re-alertar" />
        <Grid>
          <Field label="Depois de">
            <NumberInput value={a.sla.minutos} onChange={(v) => set('alertas.sla.minutos', v)} min={5} max={1440} suffix="min" />
          </Field>
          <Field label="Máximo de re-alertas">
            <NumberInput value={a.sla.maxRealertas} onChange={(v) => set('alertas.sla.maxRealertas', v)} min={1} max={10} />
          </Field>
        </Grid>
      </SectionCard>
    </div>
  )
}

// ───────────────────────── 10. Ferramentas ─────────────────────────
function FerramentasSection({ cfg, set, meta }) {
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
  return (
    <SectionCard title="O que o agente pode fazer no CRM" description="Tudo fica registrado no log da conversa e na Atividade.">
      <div className="space-y-3">
        {(meta?.tools || Object.keys(TOOL_INFO)).map((name) => {
          const t = cfg.ferramentas[name] || { ativo: false, permitidas: [] }
          const [label, hint] = TOOL_INFO[name] || [name, '']
          return (
            <div key={name} className="rounded-xl border border-brand-700 p-3">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="text-sm text-stone-100">{label}</p>
                  <p className="text-[11px] text-stone-500">{hint}</p>
                </div>
                <Switch checked={t.ativo} onChange={(v) => set(`ferramentas.${name}.ativo`, v)} />
              </div>
              {t.ativo && ['add_tag', 'remove_tag'].includes(name) && (
                <div className="mt-2">
                  <ChipsInput value={t.permitidas} onChange={(v) => set(`ferramentas.${name}.permitidas`, v)} suggestions={tags} placeholder="Tags permitidas" />
                </div>
              )}
              {t.ativo && name === 'move_stage' && (
                <div className="mt-2">
                  <CheckList value={t.permitidas} onChange={(v) => set(`ferramentas.${name}.permitidas`, v)} options={(cfg.funil.estagios || []).map((s) => ({ value: s.key, label: s.nome }))} />
                </div>
              )}
              {t.ativo && name === 'enviar_atalho' && (
                <div className="mt-2">
                  <CheckList value={marcados(t.permitidas)} onChange={(v) => set(`ferramentas.${name}.permitidas`, v)} options={quick.map((q) => ({ value: q.id, label: `/${q.shortcut}${q.title ? ` — ${q.title}` : ''}${doDono(q) ? ' (conta do dono)' : ''}`, hint: q.mediaType !== 'none' ? `com ${q.mediaType}` : null }))} empty="Nenhum atalho nas contas do agente nem na do dono." />
                </div>
              )}
            </div>
          )
        })}
      </div>
    </SectionCard>
  )
}

// ───────────────────────── 11. Convivência ─────────────────────────
function ConvivenciaSection({ cfg, set, meta, errors }) {
  const c = cfg.convivencia
  const tags = tagNames(meta, cfg.escopo.contas)
  const flows = (meta?.flows || []).filter((f) => !cfg.escopo.contas.length || cfg.escopo.contas.includes(f.userId))
  const conflicting = flows.filter((f) => f.enabled && ['new_conversation', 'keyword', 'contact_reply'].includes(f.trigger) && !c.fluxosSuprimidos.includes(f.id))
  return (
    <div className="space-y-4">
      <SectionCard title="Tags e etapas">
        <Field label="Tags que desligam o agente na conversa" hint="Ex.: ATENDIMENTO HUMANO. Tirando a tag, ele volta.">
          <ChipsInput value={c.tagsDesligam} onChange={(v) => set('convivencia.tagsDesligam', v)} suggestions={tags} />
        </Field>
        <Field label="Tags que bloqueiam só o follow-up">
          <ChipsInput value={c.tagsBloqueiamFu} onChange={(v) => set('convivencia.tagsBloqueiamFu', v)} suggestions={tags} />
        </Field>
        <Field label="Etapas do Kanban que bloqueiam o follow-up">
          <CheckList value={c.etapasBloqueiamFu} onChange={(v) => set('convivencia.etapasBloqueiamFu', v)} options={stageOptionsFor(meta, cfg.escopo.contas, cfg.funil.quadroId)} />
        </Field>
        <Field label="Quando um humano responde pelo celular/painel, o agente pausa por">
          <NumberInput value={c.pausaHumanaHoras} onChange={(v) => set('convivencia.pausaHumanaHoras', v)} min={0} max={720} suffix="horas (0 = não pausa)" />
        </Field>
        <Field label="Parar depois de quantas mensagens seguidas sem resposta do lead" hint="Proteção contra repetição nas respostas. Os follow-ups têm limite próprio." error={errorFor(errors, 'convivencia.maxSemRespostaReativo')}>
          <NumberInput value={c.maxSemRespostaReativo} onChange={(v) => set('convivencia.maxSemRespostaReativo', v)} min={2} max={20} suffix="mensagens" />
        </Field>
      </SectionCard>
      <SectionCard title="Fluxos" description="Fluxos marcados não rodam nas conversas que o agente atende (evita mensagem dupla).">
        {conflicting.length > 0 && <Callout tone="warn">Possível conflito: {conflicting.map((f) => f.name).join(', ')} responde(m) mensagens e não está(ão) silenciado(s).</Callout>}
        <CheckList value={c.fluxosSuprimidos} onChange={(v) => set('convivencia.fluxosSuprimidos', v)} options={flows.map((f) => ({ value: f.id, label: f.name, hint: `${f.enabled ? 'ligado' : 'desligado'}${f.trigger ? ` · gatilho ${f.trigger}` : ''}` }))} empty="Nenhum fluxo nas contas do escopo." />
      </SectionCard>
    </div>
  )
}

// ───────────────────────── 12. Mídia ─────────────────────────
function MidiaSection({ cfg, set, meta, keys }) {
  const md = cfg.midia
  const tr = meta?.transcribe || []
  const vision = (meta?.models || []).filter((m) => m.provider === 'openai' || m.provider === 'anthropic')
  return (
    <div className="space-y-4">
      {(md.audio.ativo || (md.imagem.ativo && vision.find((m) => m.id === md.imagem.modelo)?.provider === 'openai')) && !keys?.openai?.configured && (
        <Callout tone="error">Áudio e imagem com OpenAI usam a chave OpenAI da empresa. Conecte a chave ou desligue.</Callout>
      )}
      <SectionCard title="Ouvir áudios do cliente" description="Transcreve o áudio do lead antes de responder.">
        <Switch checked={md.audio.ativo} onChange={(v) => set('midia.audio.ativo', v)} label="Transcrever áudios" />
        <Grid>
          <Field label="Modelo">
            <SelectInput value={md.audio.modelo} onChange={(v) => set('midia.audio.modelo', v)} options={tr.map((t) => ({ value: t.id, label: t.label }))} />
          </Field>
          <Field label="Limite por conversa por dia">
            <NumberInput value={md.audio.limiteConversaDia} onChange={(v) => set('midia.audio.limiteConversaDia', v)} min={1} max={100} />
          </Field>
        </Grid>
      </SectionCard>
      <SectionCard title="Imagem" description="Descreve fotos que o lead manda (print de produto, modelo que quer).">
        <Switch checked={md.imagem.ativo} onChange={(v) => set('midia.imagem.ativo', v)} label="Ler imagens" />
        <Grid>
          <Field label="Modelo">
            <SelectInput value={md.imagem.modelo} onChange={(v) => set('midia.imagem.modelo', v)} options={vision.map((m) => ({ value: m.id, label: m.label }))} />
          </Field>
          <Field label="Limite por conversa por dia">
            <NumberInput value={md.imagem.limiteConversaDia} onChange={(v) => set('midia.imagem.limiteConversaDia', v)} min={1} max={100} />
          </Field>
        </Grid>
      </SectionCard>
      <VoiceReplyFields voz={md.voz} piloto={cfg.escopo.piloto} set={set} meta={meta} keys={keys} />
    </div>
  )
}

// ───────────────────────── 16. Extras ─────────────────────────
function ExtrasSection({ cfg, set, meta, errors }) {
  const fields = (meta?.customFields || []).filter((f) => !cfg.escopo.contas.length || cfg.escopo.contas.includes(f.userId))
  const keyOpts = (cfg.funil.estagios || []).map((s) => ({ value: s.key, label: s.nome }))
  return (
    <div className="space-y-4">
      <SectionCard title="Segurança" description="Regras que o agente nunca quebra.">
        <Switch checked={cfg.seguranca.antiInjecao} onChange={(v) => set('seguranca.antiInjecao', v)} label='Proteção contra "ignore suas instruções" (prompt injection)' />
        <Field label="Proibições (uma por linha)">
          <TextArea value={(cfg.seguranca.proibicoes || []).join('\n')} onChange={(v) => set('seguranca.proibicoes', v.split('\n'))} rows={4} />
        </Field>
        <Field label="Nunca inventar">
          <ChipsInput value={cfg.seguranca.naoInventar || []} onChange={(v) => set('seguranca.naoInventar', v)} />
        </Field>
      </SectionCard>
      <SectionCard title="Equipe e horário" description='Usado para dizer ao lead "o time volta amanhã às 8h".'>
        <Field label="Como chamar o responsável" hint="Ex.: a Alessandra, nosso time.">
          <TextInput value={cfg.equipe.responsavel} onChange={(v) => set('equipe.responsavel', v)} />
        </Field>
        <div className="space-y-1.5">
          {DIAS.map(([d, label]) => {
            const h = cfg.equipe.horarios?.[d] || { ativo: false, inicio: '08:00', fim: '18:00' }
            return (
              <div key={d} className="flex flex-wrap items-center gap-2 text-sm">
                <span className="w-20 text-stone-300">{label}</span>
                <Switch checked={h.ativo} onChange={(v) => set(`equipe.horarios.${d}.ativo`, v)} />
                <input type="time" value={h.inicio} disabled={!h.ativo} onChange={(e) => set(`equipe.horarios.${d}.inicio`, e.target.value)} className="rounded-lg border border-brand-700 bg-brand-900/60 px-2 py-1 text-stone-100 disabled:opacity-40" />
                <span className="text-stone-500">às</span>
                <input type="time" value={h.fim} disabled={!h.ativo} onChange={(e) => set(`equipe.horarios.${d}.fim`, e.target.value)} className="rounded-lg border border-brand-700 bg-brand-900/60 px-2 py-1 text-stone-100 disabled:opacity-40" />
              </div>
            )
          })}
          {errorFor(errors, 'equipe.horarios') && <Callout tone="error">{errorFor(errors, 'equipe.horarios')}</Callout>}
        </div>
      </SectionCard>
      <SectionCard title="Ficha do lead" description="O que o agente anota durante a conversa. Ligue um campo personalizado para gravar também no contato.">
        <Switch checked={cfg.ficha.ativo} onChange={(v) => set('ficha.ativo', v)} label="Montar ficha" />
        <Switch checked={cfg.ficha.validarTrecho !== false} onChange={(v) => set('ficha.validarTrecho', v)} label="Só anotar o que o lead disse (o agente cita a frase e o sistema confere)" />
        <ListEditor
          items={cfg.ficha.campos || []}
          onChange={(v) => set('ficha.campos', v)}
          itemTitle={(c) => c.label || c.key}
          newItem={(items) => ({ key: `campo_${items.length + 1}`, label: '', campoKey: null })}
          addLabel="Campo"
          renderItem={(c, patch) => (
            <Grid cols={3}>
              <Field label="O que anotar">
                <TextInput value={c.label} onChange={(v) => patch({ label: v, ...(c.key.startsWith('campo_') ? { key: slugKey(v) || c.key } : {}) })} />
              </Field>
              <Field label="Chave">
                <TextInput value={c.key} onChange={(v) => patch({ key: slugKey(v) })} />
              </Field>
              <Field label="Campo personalizado do contato">
                <SelectInput value={c.campoKey} onChange={(v) => patch({ campoKey: v })} options={fields.map((f) => ({ value: f.key, label: f.name }))} placeholder="— só na ficha —" />
              </Field>
            </Grid>
          )}
        />
      </SectionCard>
      <SectionCard title="Relatório diário no WhatsApp" description="Resumo do dia para quem recebe alertas do tipo Relatório.">
        <Switch checked={cfg.relatorio.ativo} onChange={(v) => set('relatorio.ativo', v)} label="Mandar relatório" />
        <Field label="Hora">
          <NumberInput value={cfg.relatorio.hora} onChange={(v) => set('relatorio.hora', v)} min={0} max={23} suffix="h" />
        </Field>
      </SectionCard>
      <SectionCard title="Pós-venda e recompra" description="Toques depois da venda, mesmo com o humano tendo fechado.">
        <Switch checked={cfg.posVenda.ativo} onChange={(v) => set('posVenda.ativo', v)} label="Ativar pós-venda" />
        <Field label="Estágio da venda">
          <SelectInput value={cfg.posVenda.estagio} onChange={(v) => set('posVenda.estagio', v)} options={keyOpts} placeholder="—" />
        </Field>
        <ListEditor
          items={cfg.posVenda.toques || []}
          onChange={(v) => set('posVenda.toques', v)}
          itemTitle={(t, j) => `${j + 1}º · ${t.apos} ${t.unidade}`}
          newItem={{ apos: 7, unidade: 'd', angulo: '', ativo: true }}
          addLabel="Toque"
          renderItem={(t, patch) => (
            <Grid cols={3}>
              <Field label="Depois de">
                <NumberInput value={t.apos} onChange={(v) => patch({ apos: v })} min={1} />
              </Field>
              <Field label="Unidade">
                <SelectInput value={t.unidade} onChange={(v) => patch({ unidade: v })} options={[{ value: 'h', label: 'horas' }, { value: 'd', label: 'dias' }]} />
              </Field>
              <Field label="Ângulo">
                <TextInput value={t.angulo} onChange={(v) => patch({ angulo: v })} />
              </Field>
            </Grid>
          )}
        />
      </SectionCard>
      <Callout>O limite de gasto mensal da empresa fica no cartão "Chaves de IA", na lista de agentes.</Callout>
    </div>
  )
}

export function SectionBody(props) {
  const { section } = props
  switch (section) {
    case 'escopo':
      return <EscopoSection {...props} />
    case 'cerebro':
      return <CerebroSection {...props} />
    case 'identidade':
      return <IdentidadeSection {...props} />
    case 'funil':
      return <FunilSection {...props} />
    case 'conhecimento':
      return <ConhecimentoSection {...props} />
    case 'mensagens':
      return <MensagensSection {...props} />
    case 'followUp':
      return <FollowUpSection {...props} />
    case 'humano':
      return <HumanoSection {...props} />
    case 'alertas':
      return <AlertasSection {...props} />
    case 'ferramentas':
      return <FerramentasSection {...props} />
    case 'convivencia':
      return <ConvivenciaSection {...props} />
    case 'midia':
      return <MidiaSection {...props} />
    case 'extras':
      return <ExtrasSection {...props} />
    default:
      return null
  }
}

export function errorsInSection(errors, section) {
  const map = { extras: ['seguranca', 'equipe', 'ficha', 'relatorio', 'posVenda'], followUp: ['followUp'] }
  const prefixes = map[section] || [section]
  return errors.filter((e) => prefixes.some((p) => e.path === p || e.path.startsWith(`${p}.`)) || (section === 'followUp' && /\.followUp\./.test(e.path)))
}

export { getPath }
