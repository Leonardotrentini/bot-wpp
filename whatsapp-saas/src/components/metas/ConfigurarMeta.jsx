import { useEffect, useMemo, useState } from 'react'
import { Loader2, Wand2 } from 'lucide-react'
import { Card } from '../common/Card.jsx'
import { Button } from '../common/Button.jsx'
import { Input } from '../common/Input.jsx'
import { useToast } from '../../contexts/ToastContext.jsx'
import { metasApi } from '../../services/metasApi.js'
import { centavosParaCampo, lerCentavos, lerNumero, numero, numeroParaCampo, porcento, reais } from '../../lib/metas.js'

const DINHEIRO = ['faturamento', 'ticketNovo', 'ticketRecorrente', 'cpaNovo', 'investimentoDisponivel', 'investimentoManual']
const TAXAS = ['pctRecorrente', 'taxaQualificacao', 'taxaOrcamento', 'taxaFechamento']
const OBRIGATORIOS = ['faturamento', 'ticketNovo', 'cpaNovo', 'taxaQualificacao', 'taxaFechamento']

function paraCampos(meta) {
  return {
    ...Object.fromEntries(DINHEIRO.map((c) => [c, centavosParaCampo(meta?.[c])])),
    ...Object.fromEntries(TAXAS.map((c) => [c, numeroParaCampo(meta?.[c])])),
  }
}

/** Campos digitados → corpo da API, ou null se faltar algo. */
function paraCorpo(campos) {
  const corpo = {}
  for (const c of DINHEIRO) corpo[c] = lerCentavos(campos[c])
  for (const c of TAXAS) corpo[c] = lerNumero(campos[c])
  corpo.pctRecorrente ??= 0
  const invalido = Object.values(corpo).some((v) => Number.isNaN(v))
  const falta = OBRIGATORIOS.some((c) => !corpo[c])
  const taxaRuim = TAXAS.some((c) => corpo[c] > 100 || (c !== 'pctRecorrente' && corpo[c] != null && corpo[c] < 0.1))
  return invalido || falta || taxaRuim ? null : corpo
}

function dividirIgual(total, qtd) {
  const base = Math.floor(total / qtd)
  return Array.from({ length: qtd }, (_, i) => base + (i < total - base * qtd ? 1 : 0))
}

function vendedoresIniciais(membros, vendedores) {
  const salvos = new Map((vendedores || []).map((v) => [v.userId, v]))
  const temVendedor = membros.some((m) => !m.dono)
  return membros.map((m) => {
    const v = salvos.get(m.userId)
    return {
      ...m,
      incluido: vendedores ? Boolean(v) : !m.dono || !temVendedor,
      participa: v?.participa ?? true,
      valor: v ? centavosParaCampo(v.alvos.faturamento) : '',
    }
  })
}

export function ConfigurarMeta({ mes, dados, aoSalvar }) {
  const toast = useToast()
  const [campos, setCampos] = useState(() => paraCampos(dados.meta))
  const [equipe, setEquipe] = useState(() => vendedoresIniciais(dados.membros, dados.vendedores))
  const [plano, setPlano] = useState(dados.plano || null)
  const [buscando, setBuscando] = useState(false)
  const [salvando, setSalvando] = useState(false)

  const corpo = useMemo(() => paraCorpo(campos), [campos])

  useEffect(() => {
    let vivo = true
    const t = setTimeout(() => {
      if (!corpo) {
        setPlano(null)
        return
      }
      metasApi
        .simular(corpo)
        .then(({ data }) => vivo && setPlano(data.plano))
        .catch(() => vivo && setPlano(null))
    }, 350)
    return () => {
      vivo = false
      clearTimeout(t)
    }
  }, [corpo])

  const mudar = (campo) => (e) => setCampos((a) => ({ ...a, [campo]: e.target.value }))
  const mudarVendedor = (userId, novo) => setEquipe((a) => a.map((v) => (v.userId === userId ? { ...v, ...novo } : v)))

  const incluidos = equipe.filter((v) => v.incluido)
  const valores = incluidos.map((v) => lerCentavos(v.valor))
  const semValores = valores.every((v) => v == null)
  const somaEquipe = valores.reduce((a, v) => a + (v || 0), 0)
  const diferenca = corpo && !semValores ? corpo.faturamento - somaEquipe : 0

  const usarHistorico = async () => {
    setBuscando(true)
    try {
      const { data } = await metasApi.sugestao()
      const novos = {}
      for (const c of ['ticketNovo', 'ticketRecorrente', 'cpaNovo']) if (data[c] != null) novos[c] = centavosParaCampo(data[c])
      for (const c of TAXAS) if (data[c] != null) novos[c] = numeroParaCampo(data[c])
      if (!Object.keys(novos).length) {
        toast.info('Ainda não há vendas e leads suficientes nos últimos 90 dias.')
        return
      }
      setCampos((a) => ({ ...a, ...novos }))
      toast.success('Preenchi com a média dos últimos 90 dias. Confira e ajuste.')
    } catch {
      toast.error('Não consegui ler o histórico agora.')
    } finally {
      setBuscando(false)
    }
  }

  const dividir = () => {
    const partes = dividirIgual(corpo.faturamento, incluidos.length)
    const porId = new Map(incluidos.map((v, i) => [v.userId, centavosParaCampo(partes[i])]))
    setEquipe((a) => a.map((v) => (porId.has(v.userId) ? { ...v, valor: porId.get(v.userId) } : v)))
  }

  const salvar = async () => {
    if (valores.some((v) => Number.isNaN(v))) {
      toast.error('Confira os valores das metas dos vendedores.')
      return
    }
    // Ninguém preenchido = divide por igual, para a meta da equipe nunca ficar zerada sem querer.
    const finais = semValores && incluidos.length ? dividirIgual(corpo.faturamento, incluidos.length) : valores.map((v) => v || 0)
    setSalvando(true)
    try {
      const { data } = await metasApi.salvar(mes, {
        ...corpo,
        vendedores: incluidos.map((v, i) => ({ userId: v.userId, faturamento: finais[i], participa: v.participa })),
      })
      toast.success('Meta salva.')
      aoSalvar(data)
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Não foi possível salvar a meta.')
    } finally {
      setSalvando(false)
    }
  }

  const campo = (nome, label, exemplo, dinheiro = true) => (
    <Input
      name={nome}
      label={`${label} ${dinheiro ? '(R$)' : '(%)'}`}
      inputMode="decimal"
      placeholder={exemplo}
      value={campos[nome]}
      onChange={mudar(nome)}
      error={Number.isNaN(lerNumero(campos[nome])) ? 'Digite só números.' : undefined}
    />
  )

  return (
    <div className="grid gap-5 xl:grid-cols-[1fr_360px]">
      <div className="space-y-5">
        <Card className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="font-semibold text-stone-50">Meta e premissas</h3>
            <Button size="sm" variant="secondary" onClick={usarHistorico} disabled={buscando}>
              {buscando ? <Loader2 className="h-4 w-4 animate-spin" /> : <Wand2 className="h-4 w-4" />}
              Usar meu histórico
            </Button>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            {campo('faturamento', 'Meta de faturamento', '100.000')}
            {campo('investimentoDisponivel', 'Investimento disponível, opcional', '8.000')}
            {campo('ticketNovo', 'Ticket médio de cliente novo', '1.000')}
            {campo('cpaNovo', 'Meta de CPA de clientes novos', '100')}
            {campo('pctRecorrente', 'Faturamento que vem de clientes antigos', '20', false)}
            {campo('ticketRecorrente', 'Ticket médio de cliente antigo, opcional', 'igual ao novo')}
            {campo('taxaQualificacao', 'Leads que viram qualificados', '40', false)}
            {campo('taxaOrcamento', 'Qualificados que recebem orçamento, opcional', '60', false)}
            {campo('taxaFechamento', 'Qualificados que compram', '25', false)}
            {campo('investimentoManual', 'Já investido no mês, se não usar Meta Ads', 'automático')}
          </div>
        </Card>

        <Card className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="font-semibold text-stone-50">Meta de cada vendedor</h3>
            <Button size="sm" variant="secondary" onClick={dividir} disabled={!corpo || !incluidos.length}>
              Dividir por igual
            </Button>
          </div>
          <ul className="space-y-2">
            {equipe.map((v) => (
              <li key={v.userId} className="flex flex-wrap items-center gap-3 rounded-xl border border-brand-800 bg-brand-950/40 px-3 py-2.5">
                <label className="flex min-w-40 flex-1 items-center gap-2 text-sm text-stone-100">
                  <input
                    type="checkbox"
                    className="h-4 w-4 accent-accent-500"
                    checked={v.incluido}
                    onChange={(e) => mudarVendedor(v.userId, { incluido: e.target.checked })}
                  />
                  {v.nome}
                  {v.dono && <span className="text-xs text-stone-500">dono</span>}
                </label>
                {v.incluido && (
                  <>
                    <label className="flex items-center gap-2 text-xs text-stone-400">
                      <input
                        type="checkbox"
                        className="h-4 w-4 accent-accent-500"
                        checked={v.participa}
                        onChange={(e) => mudarVendedor(v.userId, { participa: e.target.checked })}
                      />
                      No ranking
                    </label>
                    <div className="w-36">
                      <Input
                        aria-label={`Meta de ${v.nome} em reais`}
                        inputMode="decimal"
                        placeholder="R$"
                        value={v.valor}
                        onChange={(e) => mudarVendedor(v.userId, { valor: e.target.value })}
                      />
                    </div>
                  </>
                )}
              </li>
            ))}
          </ul>
          {semValores && incluidos.length > 0 && (
            <p className="text-xs text-stone-500">Sem valores preenchidos, a meta é dividida por igual ao salvar.</p>
          )}
          {diferenca !== 0 && (
            <p className="text-xs text-amber-300">
              A soma da equipe está {reais(Math.abs(diferenca))} {diferenca > 0 ? 'abaixo' : 'acima'} da meta da empresa.
            </p>
          )}
        </Card>
      </div>

      <Card className="h-fit space-y-3 xl:sticky xl:top-20">
        <h3 className="font-semibold text-stone-50">O que precisa acontecer</h3>
        {plano ? (
          <dl className="space-y-2 text-sm">
            {[
              ['Mensagens de novos leads', numero(plano.leads)],
              ['Custo por lead, no máximo', reais(plano.custoLead)],
              ['Leads qualificados', numero(plano.qualificados)],
              ['Custo por qualificado, no máximo', reais(plano.custoQualificado)],
              plano.orcamentos != null && ['Orçamentos', numero(plano.orcamentos)],
              ['Vendas para clientes novos', numero(plano.vendasNovas)],
              ['Vendas para clientes antigos', numero(plano.vendasRecorrentes)],
              ['Conversão de novos', porcento(plano.conversaoNovos)],
              ['Conversão total', porcento(plano.conversaoTotal)],
            ]
              .filter(Boolean)
              .map(([nome, valor]) => (
                <div key={nome} className="flex justify-between gap-3">
                  <dt className="text-stone-400">{nome}</dt>
                  <dd className="font-medium tabular-nums text-stone-100">{valor}</dd>
                </div>
              ))}
            <div className="mt-3 rounded-xl border border-accent-500/30 bg-accent-500/10 px-3 py-3">
              <dt className="text-xs text-stone-400">Investimento sugerido</dt>
              <dd className="text-2xl font-semibold tabular-nums text-accent-400">{reais(plano.investimento)}</dd>
            </div>
            {plano.cenario?.falta > 0 && (
              <p className="text-xs text-amber-300">
                Com {reais(plano.cenario.investimento)} disponíveis, a conta chega a {porcento(plano.cenario.pctMeta)} da meta.
              </p>
            )}
          </dl>
        ) : (
          <p className="text-sm text-stone-400">
            Preencha faturamento, ticket, CPA e as taxas de qualificação e de compra para ver a conta.
          </p>
        )}
        <Button className="w-full" onClick={salvar} disabled={!corpo || salvando}>
          {salvando ? 'Salvando…' : 'Salvar meta'}
        </Button>
      </Card>
    </div>
  )
}
