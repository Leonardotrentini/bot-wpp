import { Card } from '../common/Card.jsx'
import { Barra, Progresso, Semanas } from './Pecas.jsx'
import { numero, porcento, reais } from '../../lib/metas.js'

function LinhaCusto({ nome, meta, real, formato, menorMelhor }) {
  const bom = real == null || meta == null ? null : menorMelhor ? real <= meta : real >= meta
  return (
    <tr className="border-t border-brand-800">
      <td className="py-2.5 pr-3 text-stone-300">{nome}</td>
      <td className="py-2.5 pr-3 text-right tabular-nums text-stone-400">{formato(meta)}</td>
      <td className={`py-2.5 text-right font-medium tabular-nums ${bom == null ? 'text-stone-400' : bom ? 'text-emerald-400' : 'text-amber-300'}`}>
        {formato(real)}
      </td>
    </tr>
  )
}

export function PainelEmpresa({ dados }) {
  const { plano, realizado: r, semanas, diasMes, decorridos } = dados
  const pct = (r.faturamento / plano.faturamento) * 100
  const esperado = (decorridos / diasMes) * 100
  const restam = diasMes - decorridos
  const falta = Math.max(0, plano.faturamento - r.faturamento)

  return (
    <div className="space-y-5">
      <Card>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-sm text-stone-400">Faturamento do mês</p>
            <p className="text-3xl font-semibold tabular-nums text-stone-50">
              {reais(r.faturamento)} <span className="text-lg font-normal text-stone-500">de {reais(plano.faturamento)}</span>
            </p>
          </div>
          <p className="text-3xl font-semibold tabular-nums text-accent-400">{Math.floor(pct)}%</p>
        </div>
        <div className="relative mt-3">
          <Barra valor={pct} className="!h-4" />
          {decorridos > 0 && restam > 0 && (
            <span className="absolute -top-1 h-6 w-0.5 bg-stone-100" style={{ left: `${esperado}%` }} title="Onde deveria estar hoje" />
          )}
        </div>
        <p className="mt-3 text-sm text-stone-400">
          {falta === 0
            ? 'Meta batida! 🏆'
            : restam > 0
              ? `Pelo calendário, hoje seria ${Math.round(esperado)}%. Faltam ${reais(falta)}, cerca de ${reais(Math.round(falta / (restam + (decorridos ? 1 : 0))))} por dia contando hoje.`
              : `Mês encerrado. Faltaram ${reais(falta)}.`}
        </p>
      </Card>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        <Progresso chave="leads" realizado={r.leads} meta={plano.leads} />
        <Progresso chave="qualificados" realizado={r.qualificados} meta={plano.qualificados} />
        <Progresso chave="orcamentos" realizado={r.orcamentos} meta={plano.orcamentos} />
        <Progresso chave="vendasNovas" realizado={r.vendasNovas} meta={plano.vendasNovas} />
        <Progresso chave="vendas" realizado={r.vendas} meta={plano.vendas} />
      </div>
      {r.vendasSemTipo > 0 && (
        <p className="text-xs text-amber-300">
          {r.vendasSemTipo} {r.vendasSemTipo === 1 ? 'venda está' : 'vendas estão'} sem indicação de cliente novo ou antigo. Ajuste em Vendas para a conta de novos ficar certa.
        </p>
      )}

      <div className="grid gap-5 lg:grid-cols-2">
        <Card>
          <h3 className="font-semibold text-stone-50">Custos e conversão</h3>
          <table className="mt-3 w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-stone-500">
                <th className="pb-2 font-medium">Indicador</th>
                <th className="pb-2 pr-3 text-right font-medium">Meta</th>
                <th className="pb-2 text-right font-medium">Atual</th>
              </tr>
            </thead>
            <tbody>
              <LinhaCusto nome="Custo por lead" meta={plano.custoLead} real={r.custoLead} formato={reais} menorMelhor />
              <LinhaCusto nome="Custo por lead qualificado" meta={plano.custoQualificado} real={r.custoQualificado} formato={reais} menorMelhor />
              <LinhaCusto nome="CPA de clientes novos" meta={plano.cpaNovo} real={r.cpaNovo} formato={reais} menorMelhor />
              <LinhaCusto nome="Conversão de novos (vendas novas ÷ leads)" meta={plano.conversaoNovos} real={r.conversaoNovos} formato={porcento} />
              <LinhaCusto nome="Conversão total (todas as vendas ÷ leads)" meta={plano.conversaoTotal} real={r.conversaoTotal} formato={porcento} />
            </tbody>
          </table>
        </Card>
        <Card>
          <h3 className="font-semibold text-stone-50">Investimento</h3>
          <dl className="mt-3 space-y-2 text-sm">
            <div className="flex justify-between gap-3">
              <dt className="text-stone-400">Sugerido para bater a meta</dt>
              <dd className="font-semibold tabular-nums text-stone-50">{reais(plano.investimento)}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-stone-400">
                Investido até agora
                {r.investimentoOrigem === 'meta_ads' && ' (Meta Ads)'}
                {r.investimentoOrigem === 'manual' && ' (informado)'}
              </dt>
              <dd className="tabular-nums text-stone-100">{reais(r.investimento)}</dd>
            </div>
            {plano.roas != null && (
              <div className="flex justify-between gap-3">
                <dt className="text-stone-400">Retorno esperado (faturamento ÷ investimento)</dt>
                <dd className="tabular-nums text-stone-100">{numero(plano.roas)}x</dd>
              </div>
            )}
          </dl>
          {r.investimentoErro && <p className="mt-3 text-xs text-amber-300">{r.investimentoErro}</p>}
          {!r.investimentoOrigem && !r.investimentoErro && decorridos > 0 && (
            <p className="mt-3 text-xs text-stone-500">
              Conecte o Meta Ads em Integrações ou informe o valor investido em Configurar meta para ver os custos atuais.
            </p>
          )}
          {plano.cenario && (
            <p className={`mt-4 rounded-xl border px-3 py-2.5 text-sm ${plano.cenario.falta ? 'border-amber-500/30 bg-amber-500/10 text-amber-100' : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-100'}`}>
              {plano.cenario.falta
                ? `Com ${reais(plano.cenario.investimento)} a conta chega a ${reais(plano.cenario.faturamento)} (${porcento(plano.cenario.pctMeta)} da meta). Faltam ${reais(plano.cenario.falta)} de investimento, ou um CPA menor.`
                : `Os ${reais(plano.cenario.investimento)} disponíveis cobrem a meta com este CPA.`}
            </p>
          )}
        </Card>
      </div>

      <section>
        <h3 className="mb-3 font-semibold text-stone-50">O mês em 4 semanas</h3>
        <Semanas semanas={semanas} />
      </section>
    </div>
  )
}
