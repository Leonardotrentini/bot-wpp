import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, ArrowLeft, Check, Clock, FileSpreadsheet, Loader2, Plus, Search, ShieldCheck, Sparkles, Trash2, Users } from 'lucide-react'
import { Card } from '../../common/Card.jsx'
import { Button } from '../../common/Button.jsx'
import { useAuth } from '../../../contexts/AuthContext.jsx'
import { useToast } from '../../../contexts/ToastContext.jsx'
import { criarDisparo, getDisparoOpcoes, previaDisparo, sugerirVariacoes } from '../../../services/api.js'
import { DIAS, RISCO, erroDe, quando } from '../../../lib/disparo.js'
import { ImportContactsModal } from '../ImportContactsModal.jsx'
import { Campo, inputClass } from './campos.jsx'
import { MidiaDisparo, VerMidia, useMidiaDoDisparo } from './MidiaDisparo.jsx'

const PASSOS = ['Público', 'Mensagem', 'Ritmo', 'Revisão']
const FRASE_SAIDA = 'Responda SAIR para não receber mais.'
const JANELA = { horaInicio: 9, horaFim: 18, dias: [1, 2, 3, 4, 5] }
const PRESETS = [
  { id: 'seguro', nome: 'Seguro', dica: 'Recomendado. Use em número novo ou lista que fala pouco com você.' },
  { id: 'moderado', nome: 'Moderado', dica: 'Número com meses de uso e clientes que já conversam com você.' },
  { id: 'rapido', nome: 'Rápido', dica: 'Só para clientes ativos. Aumenta o risco de bloqueio.' },
]
const PUBLICO_VAZIO = { tagIds: [], tagsModo: 'qualquer', listaIds: [], etapaIds: [], excluirTagIds: [], diasSemDisparo: 7, horasSemConversa: 24, compra: 'todos', diasCompra: 60, orcamento: 'todos' }

const alternar = (lista, id) => (lista.includes(id) ? lista.filter((x) => x !== id) : [...lista, id])

function Selecao({ titulo, itens, marcados, onToggle, vazio, extra }) {
  const [busca, setBusca] = useState('')
  const termo = busca.trim().toLowerCase()
  const visiveis = termo ? itens.filter((i) => `${i.nome} ${i.quadro || ''}`.toLowerCase().includes(termo)) : itens
  return (
    <fieldset className="min-w-0">
      <div className="mb-2 flex min-h-8 flex-wrap items-center justify-between gap-2">
        <legend className="float-left text-sm font-medium text-stone-200">
          {titulo}
          {marcados.length ? <span className="ml-2 text-xs text-accent-400">{marcados.length} selecionada(s)</span> : null}
        </legend>
        {extra}
      </div>
      {itens.length > 12 ? (
        <div className="relative mb-2">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-stone-500" />
          <input className={`${inputClass} !py-1.5 pl-8`} placeholder="Buscar" aria-label={`Buscar em ${titulo}`} value={busca} onChange={(e) => setBusca(e.target.value)} />
        </div>
      ) : null}
      <div className="flex max-h-44 flex-wrap gap-2 overflow-y-auto">
        {visiveis.map((i) => {
          const on = marcados.includes(i.id)
          return (
            <button
              key={i.id}
              type="button"
              aria-pressed={on}
              onClick={() => onToggle(i.id)}
              className={`inline-flex max-w-full items-center gap-2 rounded-lg border px-3 py-1.5 text-sm transition ${
                on ? 'border-accent-500/60 bg-accent-500/15 text-accent-200' : 'border-brand-700 text-stone-300 hover:border-brand-500'
              }`}
            >
              {on ? <Check className="h-3.5 w-3.5 shrink-0" /> : i.cor ? <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: i.cor }} /> : null}
              <span className="truncate">{i.quadro ? `${i.quadro}: ${i.nome}` : i.nome}</span>
              <span className="text-xs text-stone-500">{i.total}</span>
            </button>
          )
        })}
        {!visiveis.length ? <p className="text-sm text-stone-500">{termo ? 'Nada com esse nome.' : vazio}</p> : null}
      </div>
    </fieldset>
  )
}

function Numero({ label, value, onChange, min, max, sufixo }) {
  return (
    <Campo label={label}>
      <div className="flex items-center gap-2">
        <input type="number" className={inputClass} min={min} max={max} value={value} onChange={(e) => onChange(e.target.value === '' ? '' : Number(e.target.value))} />
        {sufixo ? <span className="shrink-0 text-xs text-stone-500">{sufixo}</span> : null}
      </div>
    </Campo>
  )
}

export function NovoDisparo({ inicial, onVoltar, onCriado }) {
  const toast = useToast()
  const { user } = useAuth()
  const [passo, setPasso] = useState(0)
  const [opcoes, setOpcoes] = useState(null)
  const [userId, setUserId] = useState(inicial?.userId || '')
  const [nome, setNome] = useState(inicial ? `${inicial.nome} (cópia)`.slice(0, 80) : '')
  const [publico, setPublico] = useState({ ...PUBLICO_VAZIO, ...inicial?.publico })
  const [mensagens, setMensagens] = useState(inicial?.mensagens || ['', '', ''])
  const [preset, setPreset] = useState(inicial ? '' : 'seguro')
  const [ritmo, setRitmo] = useState(inicial?.ritmo || null)
  const [agendar, setAgendar] = useState('')
  /** Arquivo novo ({ tipo, base64, url }) ou { tipo, de } quando vem do disparo repetido. */
  const [midia, setMidia] = useState(inicial?.midiaTipo ? { tipo: inicial.midiaTipo, de: inicial.id } : null)
  const midiaAntiga = useMidiaDoDisparo(midia?.de)
  const midiaUrl = midia?.url || midiaAntiga
  const [sugerindo, setSugerindo] = useState(false)
  const [estimativa, setEstimativa] = useState(null)
  const [contagem, setContagem] = useState(null)
  const [contando, setContando] = useState(false)
  const [revisao, setRevisao] = useState(null)
  const [revisando, setRevisando] = useState(false)
  const [aceito, setAceito] = useState(false)
  const [enviando, setEnviando] = useState(false)
  const [importar, setImportar] = useState(false)

  const carregarOpcoes = useCallback(
    async (id) => {
      try {
        const { data } = await getDisparoOpcoes(id || undefined)
        setOpcoes(data)
        setUserId(data.userId)
        setRitmo((r) => r || { ...data.ritmos.seguro, ...JANELA })
        // Ao repetir um disparo antigo, some com o que não existe mais.
        const so = (ids, itens) => ids.filter((x) => itens.some((i) => i.id === x))
        setPublico((p) => ({
          ...p,
          tagIds: so(p.tagIds, data.tags),
          excluirTagIds: so(p.excluirTagIds, data.tags),
          listaIds: so(p.listaIds, data.listas),
          etapaIds: so(p.etapaIds, data.etapas),
        }))
      } catch (err) {
        toast.error(erroDe(err, 'Falha ao carregar tags e listas.'))
      }
    },
    [toast],
  )
  useEffect(() => {
    carregarOpcoes(inicial?.userId)
  }, [carregarOpcoes, inicial])

  const midiaRef = useRef(null)
  useEffect(() => {
    const anterior = midiaRef.current
    midiaRef.current = midia?.url || null
    if (anterior && anterior !== midiaRef.current) URL.revokeObjectURL(anterior)
  }, [midia])
  useEffect(() => () => midiaRef.current && URL.revokeObjectURL(midiaRef.current), [])

  const temPublico = Boolean(publico.tagIds.length || publico.listaIds.length || publico.etapaIds.length || publico.compra !== 'todos' || publico.orcamento !== 'todos')

  // Contagem ao vivo do público.
  useEffect(() => {
    if (!opcoes || !temPublico) {
      setContagem(null)
      return undefined
    }
    let fora = false
    setContando(true)
    const t = setTimeout(() => {
      previaDisparo({ userId, publico })
        .then(({ data }) => !fora && setContagem(data))
        .catch((err) => {
          if (fora) return
          setContagem(null)
          toast.error(erroDe(err, 'Falha ao contar o público.'))
        })
        .finally(() => !fora && setContando(false))
    }, 350)
    return () => {
      fora = true
      clearTimeout(t)
    }
  }, [opcoes, publico, temPublico, toast, userId])

  const maxTexto = midia ? opcoes?.limites.legenda || 1024 : 2000
  const textos = useMemo(() => mensagens.map((m) => m.trim()).filter(Boolean), [mensagens])
  const conta = opcoes?.contas.find((c) => c.id === userId)
  const mudarPublico = (campo, valor) => setPublico((p) => ({ ...p, [campo]: valor }))
  const mudarRitmo = (campo, valor) => {
    setPreset('')
    setRitmo((r) => ({ ...r, [campo]: valor }))
  }
  const payload = () => ({
    userId,
    nome: nome.trim() || `Disparo de ${new Date().toLocaleDateString('pt-BR')}`,
    publico,
    mensagens: textos,
    ritmo,
    agendadoPara: agendar ? new Date(agendar).toISOString() : null,
  })

  const podeSeguir = [Boolean(contagem?.total) && !contando, textos.length > 0 && textos.every((t) => t.length <= maxTexto), Boolean(ritmo)][passo]

  // Previsão de término enquanto o ritmo é ajustado.
  useEffect(() => {
    if (passo !== 2 || !ritmo) return undefined
    let fora = false
    const t = setTimeout(() => {
      previaDisparo({ userId, publico, mensagens: textos, ritmo, comMidia: Boolean(midia), agendadoPara: agendar ? new Date(agendar).toISOString() : null })
        .then(({ data }) => !fora && setEstimativa(data))
        .catch(() => !fora && setEstimativa(null))
    }, 400)
    return () => {
      fora = true
      clearTimeout(t)
    }
  }, [agendar, midia, passo, publico, ritmo, textos, userId])

  const sugerir = async () => {
    const vagas = Math.min(3, 10 - textos.length)
    setSugerindo(true)
    try {
      const { data } = await sugerirVariacoes({ userId, texto: textos[0], quantas: vagas, existentes: textos })
      setMensagens([...textos, ...data.variacoes])
      toast.success('Sugestões prontas. Leia antes de enviar.')
    } catch (err) {
      toast.error(erroDe(err, 'Falha ao criar as sugestões.'))
    } finally {
      setSugerindo(false)
    }
  }

  const seguir = async () => {
    if (passo < 2) return setPasso(passo + 1)
    setRevisando(true)
    try {
      const { data } = await previaDisparo({ ...payload(), comMidia: Boolean(midia) })
      setRevisao(data)
      setAceito(false)
      setPasso(3)
    } catch (err) {
      toast.error(erroDe(err, 'Falha ao revisar o disparo.'))
    } finally {
      setRevisando(false)
    }
    return undefined
  }

  const iniciar = async () => {
    setEnviando(true)
    try {
      const { data } = await criarDisparo({
        ...payload(),
        midia: midia?.base64 ? { tipo: midia.tipo, mime: midia.mime, nome: midia.nome, base64: midia.base64 } : null,
        midiaDe: midia?.de || null,
      })
      toast.success(agendar ? 'Disparo agendado.' : 'Disparo criado.')
      onCriado(data.disparo)
    } catch (err) {
      toast.error(erroDe(err, 'Falha ao iniciar o disparo.'))
      setEnviando(false)
    }
  }

  if (!opcoes || !ritmo) {
    return (
      <div className="flex justify-center py-20">
        <Loader2 className="h-6 w-6 animate-spin text-accent-400" />
      </div>
    )
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" onClick={onVoltar} aria-label="Voltar" className="rounded-lg p-2 text-stone-400 hover:bg-white/5 hover:text-stone-100">
          <ArrowLeft className="h-5 w-5" />
        </button>
        <ol className="flex flex-1 flex-wrap gap-x-5 gap-y-1 text-sm">
          {PASSOS.map((p, i) => (
            <li key={p}>
              <button
                type="button"
                disabled={i >= passo}
                onClick={() => setPasso(i)}
                aria-current={i === passo ? 'step' : undefined}
                className={i === passo ? 'font-semibold text-accent-300' : i < passo ? 'text-stone-300 hover:text-accent-300' : 'text-stone-600'}
              >
                {i + 1}. {p}
              </button>
            </li>
          ))}
        </ol>
      </div>

      {passo === 0 ? (
        <div className="grid gap-5 lg:grid-cols-[1fr_18rem]">
          <Card className="space-y-6">
            <div className="grid gap-4 sm:grid-cols-2">
              <Campo label="Nome do disparo (só você vê)">
                <input className={inputClass} maxLength={80} placeholder="Ex.: Coleção de verão" value={nome} onChange={(e) => setNome(e.target.value)} />
              </Campo>
              <Campo label="Enviar pelo número de">
                <select
                  className={inputClass}
                  value={userId}
                  onChange={(e) => {
                    setPublico(PUBLICO_VAZIO)
                    carregarOpcoes(e.target.value)
                  }}
                >
                  {opcoes.contas.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.nome} {c.conectado ? '' : '(desconectado)'}
                    </option>
                  ))}
                </select>
              </Campo>
            </div>
            {conta && !conta.conectado ? <p className="text-sm text-amber-300">Este WhatsApp está desconectado. Conecte antes de iniciar, ou o disparo será pausado.</p> : null}
            <Selecao
              titulo="Tags"
              itens={opcoes.tags}
              marcados={publico.tagIds}
              onToggle={(id) => mudarPublico('tagIds', alternar(publico.tagIds, id))}
              vazio="Este número ainda não tem tags."
              extra={
                publico.tagIds.length > 1 ? (
                  <select className={`${inputClass} !w-auto !py-1 text-xs`} aria-label="Como combinar as tags" value={publico.tagsModo} onChange={(e) => mudarPublico('tagsModo', e.target.value)}>
                    <option value="qualquer">Tem qualquer uma</option>
                    <option value="todas">Tem todas</option>
                  </select>
                ) : null
              }
            />
            <Selecao
              titulo="Listas importadas"
              itens={opcoes.listas}
              marcados={publico.listaIds}
              onToggle={(id) => mudarPublico('listaIds', alternar(publico.listaIds, id))}
              vazio="Nenhuma lista importada."
              extra={
                userId === user?.id ? (
                  <Button size="sm" variant="ghost" onClick={() => setImportar(true)}>
                    <FileSpreadsheet className="h-4 w-4" /> Importar planilha
                  </Button>
                ) : null
              }
            />
            <Selecao titulo="Etapas do funil" itens={opcoes.etapas} marcados={publico.etapaIds} onToggle={(id) => mudarPublico('etapaIds', alternar(publico.etapaIds, id))} vazio="Nenhuma etapa." />
            <div className="border-t border-brand-800 pt-5">
              <p className="mb-3 text-sm font-medium text-stone-200">Compras e orçamentos</p>
              <div className="grid items-end gap-4 sm:grid-cols-2">
                <Campo label="Compras">
                  <select className={inputClass} value={publico.compra} onChange={(e) => mudarPublico('compra', e.target.value)}>
                    <option value="todos">Tanto faz</option>
                    <option value="sumiu">Já comprou, mas parou</option>
                    <option value="recente">Comprou há pouco tempo</option>
                    <option value="nunca">Nunca comprou</option>
                  </select>
                </Campo>
                {['sumiu', 'recente'].includes(publico.compra) ? (
                  <Numero
                    label={publico.compra === 'sumiu' ? 'Sem comprar há mais de' : 'Comprou nos últimos'}
                    min={1}
                    max={730}
                    sufixo="dias"
                    value={publico.diasCompra}
                    onChange={(v) => mudarPublico('diasCompra', Math.max(1, Number(v)))}
                  />
                ) : null}
                <Campo label="Orçamento" className="sm:col-start-1">
                  <select className={inputClass} value={publico.orcamento} onChange={(e) => mudarPublico('orcamento', e.target.value)}>
                    <option value="todos">Tanto faz</option>
                    <option value="aberto">Recebeu orçamento e não fechou</option>
                  </select>
                </Campo>
              </div>
              <p className="mt-2 text-xs text-stone-500">Refina a seleção acima. Sem tag, lista ou etapa, vale para todos os contatos deste número.</p>
            </div>
            <div className="space-y-4 border-t border-brand-800 pt-5">
              <Selecao titulo="Não enviar para quem tem a tag" itens={opcoes.tags} marcados={publico.excluirTagIds} onToggle={(id) => mudarPublico('excluirTagIds', alternar(publico.excluirTagIds, id))} vazio="Este número ainda não tem tags." />
              <div className="grid gap-4 sm:grid-cols-2">
                <Numero label="Pular quem recebeu disparo nos últimos" min={0} max={90} sufixo="dias" value={publico.diasSemDisparo} onChange={(v) => mudarPublico('diasSemDisparo', Number(v))} />
                <Numero label="Pular conversa com mensagem nas últimas" min={0} max={720} sufixo="horas" value={publico.horasSemConversa} onChange={(v) => mudarPublico('horasSemConversa', Number(v))} />
              </div>
            </div>
          </Card>
          <Card className="h-fit lg:sticky lg:top-20">
            <p className="flex items-center gap-2 text-sm text-stone-400">
              <Users className="h-4 w-4" /> Vão receber
              {contando ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
            </p>
            <p className="mt-1 font-heading text-4xl font-semibold text-stone-100" aria-live="polite">
              {contagem ? contagem.total : temPublico ? '…' : 0}
            </p>
            {contagem ? (
              <div className="mt-3 space-y-1 text-sm text-stone-400">
                <p>{contagem.encontrados} encontrados na seleção</p>
                {contagem.excluidos.map((e) => (
                  <p key={e.id} className="flex justify-between gap-3">
                    <span>{e.motivo}</span>
                    <span>-{e.total}</span>
                  </p>
                ))}
                {contagem.semConversa ? <p className="pt-2 text-amber-300">{contagem.semConversa} nunca conversaram com este número.</p> : null}
              </div>
            ) : (
              <p className="mt-2 text-sm text-stone-500">Escolha tags, listas ou etapas, que se somam sem repetir ninguém, ou um filtro de compra.</p>
            )}
          </Card>
        </div>
      ) : null}

      {passo === 1 ? (
        <Card className="space-y-4">
          <div className="text-sm text-stone-400">
            <p>Escreva o mesmo recado de jeitos diferentes. Cada pessoa recebe uma variação, em rodízio.</p>
            <p className="mt-1">
              <code className="text-accent-300">{'{nome}'}</code> e <code className="text-accent-300">{'{primeiro_nome}'}</code> viram o nome do cliente.{' '}
              <code className="text-accent-300">{'{oi|olá|e aí}'}</code> sorteia uma das opções.
            </p>
          </div>
          <MidiaDisparo midia={midia} url={midiaUrl} onMudar={setMidia} limites={opcoes.limites} toast={toast} />
          <div className="grid gap-4 lg:grid-cols-2">
            {mensagens.map((m, i) => (
              <div key={i}>
                <div className="mb-1 flex items-center justify-between text-xs text-stone-400">
                  <label htmlFor={`variacao-${i}`}>Variação {i + 1}</label>
                  <span className="flex items-center gap-2">
                    <span className={m.trim().length > maxTexto ? 'text-red-300' : ''}>{m.length}/{maxTexto}</span>
                    {mensagens.length > 1 ? (
                      <button type="button" aria-label={`Remover variação ${i + 1}`} className="rounded p-1 hover:text-red-300" onClick={() => setMensagens(mensagens.filter((_, x) => x !== i))}>
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    ) : null}
                  </span>
                </div>
                <textarea
                  id={`variacao-${i}`}
                  rows={6}
                  maxLength={2000}
                  className={`${inputClass} resize-y`}
                  placeholder={i === 0 ? '{Oi|Olá} {primeiro_nome}, chegou a coleção nova! Quer que eu te mande as fotos?' : 'Outro jeito de dizer o mesmo'}
                  value={m}
                  onChange={(e) => setMensagens(mensagens.map((x, y) => (y === i ? e.target.value : x)))}
                />
              </div>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            {mensagens.length < 10 ? (
              <Button variant="outline" size="sm" onClick={() => setMensagens([...mensagens, ''])}>
                <Plus className="h-4 w-4" /> Adicionar variação
              </Button>
            ) : null}
            <Button variant="outline" size="sm" disabled={!textos.length || textos.length >= 10 || sugerindo} onClick={sugerir}>
              {sugerindo ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
              {sugerindo ? 'Escrevendo…' : 'Sugerir com IA'}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={!textos.length || textos.every((t) => /\bsair\b/i.test(t))}
              onClick={() => setMensagens(mensagens.map((m) => (m.trim() && !/\bsair\b/i.test(m) ? `${m.trimEnd()}\n\n${FRASE_SAIDA}` : m)))}
            >
              Incluir “{FRASE_SAIDA}”
            </Button>
          </div>
          {textos.length < 3 ? <p className="text-sm text-amber-300">Escreva a primeira e peça as outras à IA, ou escreva pelo menos 3. Vazias são ignoradas.</p> : null}
        </Card>
      ) : null}

      {passo === 2 ? (
        <Card className="space-y-6">
          <div className="grid gap-3 md:grid-cols-3" role="radiogroup" aria-label="Ritmo de envio">
            {PRESETS.map((p) => {
              const r = opcoes.ritmos[p.id]
              const on = preset === p.id
              return (
                <button
                  key={p.id}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  onClick={() => {
                    setPreset(p.id)
                    setRitmo((atual) => ({ ...atual, ...r }))
                  }}
                  className={`flex flex-col items-start rounded-xl border p-4 text-left transition ${on ? 'border-accent-500/60 bg-accent-500/10' : 'border-brand-700 hover:border-brand-500'}`}
                >
                  <span className="flex items-center gap-2 font-semibold text-stone-100">
                    {p.id === 'seguro' ? <ShieldCheck className="h-4 w-4 text-emerald-300" /> : null}
                    {p.nome}
                  </span>
                  <span className="mt-1 block text-sm text-stone-300">
                    1 a cada {r.intervaloMin} a {r.intervaloMax} s, até {r.limiteDiario} por dia
                  </span>
                  <span className="mt-1 block text-xs text-stone-500">{p.dica}</span>
                </button>
              )
            })}
          </div>
          <label className="flex cursor-pointer gap-3 rounded-xl border border-brand-700 p-4 text-sm">
            <input type="checkbox" className="mt-0.5 h-4 w-4 accent-accent-500" checked={Boolean(ritmo.aquecer)} onChange={(e) => setRitmo({ ...ritmo, aquecer: e.target.checked })} />
            <span>
              <span className="font-medium text-stone-100">Aquecer o número{opcoes.diasUsados < 3 ? ' (recomendado para este número)' : ''}</span>
              <span className="mt-1 block text-stone-400">Começa com {opcoes.aquecimento[0]} por dia e sobe a cada dia de uso: {opcoes.aquecimento.slice(0, 5).join(', ')}, até o seu limite.</span>
            </span>
          </label>
          <details className="group" open={!preset}>
            <summary className="mb-4 cursor-pointer text-sm text-accent-300">Ajustar intervalos e pausas</summary>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Numero label="Intervalo mínimo" min={20} max={3600} sufixo="s" value={ritmo.intervaloMin} onChange={(v) => mudarRitmo('intervaloMin', v)} />
            <Numero label="Intervalo máximo" min={20} max={3600} sufixo="s" value={ritmo.intervaloMax} onChange={(v) => mudarRitmo('intervaloMax', v)} />
            <Numero label="Limite por dia neste número" min={1} max={opcoes.limites.porDia} value={ritmo.limiteDiario} onChange={(v) => mudarRitmo('limiteDiario', v)} />
            <Numero label="Pausa longa a cada" min={0} max={200} sufixo="envios" value={ritmo.pausaCada} onChange={(v) => mudarRitmo('pausaCada', v)} />
            <Numero label="Pausa longa mínima" min={0} max={240} sufixo="min" value={ritmo.pausaMin} onChange={(v) => mudarRitmo('pausaMin', v)} />
            <Numero label="Pausa longa máxima" min={0} max={240} sufixo="min" value={ritmo.pausaMax} onChange={(v) => mudarRitmo('pausaMax', v)} />
          </div>
          </details>
          <div className="grid gap-4 border-t border-brand-800 pt-5 sm:grid-cols-2 lg:grid-cols-4">
            <Campo label="Enviar das">
              <select className={inputClass} value={ritmo.horaInicio} onChange={(e) => setRitmo({ ...ritmo, horaInicio: Number(e.target.value) })}>
                {Array.from({ length: 15 }, (_, i) => i + 7).map((h) => (
                  <option key={h} value={h}>{h}h</option>
                ))}
              </select>
            </Campo>
            <Campo label="Até as">
              <select className={inputClass} value={ritmo.horaFim} onChange={(e) => setRitmo({ ...ritmo, horaFim: Number(e.target.value) })}>
                {Array.from({ length: 15 }, (_, i) => i + 8).map((h) => (
                  <option key={h} value={h}>{h}h</option>
                ))}
              </select>
            </Campo>
            <Campo label="Começar em (vazio = agora)" className="sm:col-span-2">
              <input type="datetime-local" className={`${inputClass} [color-scheme:dark]`} value={agendar} onChange={(e) => setAgendar(e.target.value)} />
            </Campo>
            <div className="flex flex-wrap gap-2 sm:col-span-2 lg:col-span-4" role="group" aria-label="Dias da semana">
              {DIAS.map((d, i) => (
                <button
                  key={d}
                  type="button"
                  aria-pressed={ritmo.dias.includes(i)}
                  onClick={() => setRitmo({ ...ritmo, dias: alternar(ritmo.dias, i).sort() })}
                  className={`rounded-lg border px-3 py-1.5 text-sm ${ritmo.dias.includes(i) ? 'border-accent-500/60 bg-accent-500/15 text-accent-200' : 'border-brand-700 text-stone-400'}`}
                >
                  {d}
                </button>
              ))}
            </div>
          </div>
          {estimativa?.termina ? (
            <p className="text-sm text-stone-300">
              Para {estimativa.total} contatos, começa {quando(estimativa.comeca)} e termina por volta de <span className="font-medium text-stone-100">{quando(estimativa.termina)}</span>.
            </p>
          ) : null}
          <p className="text-xs text-stone-500">
            São regras práticas: o WhatsApp não publica limites para este tipo de conexão. Ritmo e variações reduzem o risco de bloqueio, mas não o eliminam.
          </p>
        </Card>
      ) : null}

      {passo === 3 && revisao ? (
        <div className="grid gap-5 lg:grid-cols-2">
          <Card className="space-y-5">
            <dl className="space-y-2 text-sm">
              {[
                ['Vão receber', `${revisao.total} contatos`],
                ['Número', conta?.nome],
                ['Começa', quando(revisao.comeca)],
                ['Termina por volta de', quando(revisao.termina)],
                ['Combinações de texto', revisao.risco.combinacoes],
                ...(ritmo.aquecer ? [['Aquecimento', 'Ligado']] : []),
              ].map(([t, v]) => (
                <div key={t} className="flex justify-between gap-4">
                  <dt className="text-stone-400">{t}</dt>
                  <dd className="text-right font-medium text-stone-100">{v}</dd>
                </div>
              ))}
            </dl>
            <div className={`rounded-xl border p-4 ${RISCO[revisao.risco.nivel].classe}`}>
              <p className="flex items-center gap-2 font-semibold">
                {revisao.risco.nivel === 'baixo' ? <ShieldCheck className="h-4 w-4" /> : <AlertTriangle className="h-4 w-4" />}
                {RISCO[revisao.risco.nivel].label}
              </p>
              {revisao.risco.pontos.length ? (
                <ul className="mt-2 list-disc space-y-1 pl-5 text-sm">
                  {revisao.risco.pontos.map((p) => (
                    <li key={p.texto}>{p.texto}</li>
                  ))}
                </ul>
              ) : (
                <p className="mt-1 text-sm">Nenhum ponto de atenção.</p>
              )}
            </div>
            <p className="flex gap-2 text-sm text-stone-400">
              <Clock className="mt-0.5 h-4 w-4 shrink-0" />
              Quem responder segue o atendimento normal, inclusive fluxos e agente de IA ligados neste número.
            </p>
            <label className="flex cursor-pointer gap-3 text-sm text-stone-200">
              <input type="checkbox" className="mt-0.5 h-4 w-4 accent-accent-500" checked={aceito} onChange={(e) => setAceito(e.target.checked)} />
              Estas pessoas aceitaram receber mensagens da minha loja.
            </label>
          </Card>
          <Card>
            <p className="mb-3 text-sm font-medium text-stone-200">Como vai chegar</p>
            <ul className="max-h-[28rem] space-y-3 overflow-y-auto">
              {revisao.amostras.map((a, i) => (
                <li key={i}>
                  <p className="mb-1 text-xs text-stone-500">{a.nome}</p>
                  <div className="w-fit max-w-full rounded-xl rounded-tl-sm bg-emerald-900/50 px-3 py-2 text-sm text-stone-100">
                    {midia && i === 0 ? <VerMidia tipo={midia.tipo} url={midiaUrl} className="mb-2 max-h-52 max-w-full" /> : null}
                    {midia && i > 0 ? <p className="mb-1 text-xs text-stone-400">{midia.tipo === 'video' ? 'Com o mesmo vídeo' : 'Com a mesma foto'}</p> : null}
                    <p className="whitespace-pre-wrap break-words">{a.texto}</p>
                  </div>
                </li>
              ))}
            </ul>
          </Card>
        </div>
      ) : null}

      <div className="flex justify-end gap-2">
        {passo > 0 ? (
          <Button variant="ghost" onClick={() => setPasso(passo - 1)} disabled={enviando}>
            Voltar
          </Button>
        ) : null}
        {passo < 3 ? (
          <Button onClick={seguir} disabled={!podeSeguir || revisando}>
            {revisando ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            {passo === 2 ? 'Revisar' : 'Continuar'}
          </Button>
        ) : (
          <Button onClick={iniciar} disabled={!aceito || enviando || !revisao?.total}>
            {enviando ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            {agendar ? 'Agendar' : 'Iniciar'} para {revisao?.total} contatos
          </Button>
        )}
      </div>

      <ImportContactsModal
        isOpen={importar}
        onClose={() => setImportar(false)}
        stages={opcoes.etapas.map((e) => ({ id: e.id, name: e.nome }))}
        onDone={() => carregarOpcoes(userId)}
      />
    </div>
  )
}
