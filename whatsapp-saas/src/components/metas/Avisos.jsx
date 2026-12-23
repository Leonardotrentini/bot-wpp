import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Card } from '../common/Card.jsx'
import { Button } from '../common/Button.jsx'
import { useToast } from '../../contexts/ToastContext.jsx'
import { metasApi } from '../../services/metasApi.js'
import { definirSom, somLigado, tocarSomVenda } from '../../lib/metas.js'

function Chave({ titulo, texto, ligado, aoMudar, desativado }) {
  return (
    <label className={`flex items-start justify-between gap-4 py-2 ${desativado ? 'opacity-50' : 'cursor-pointer'}`}>
      <span>
        <span className="block text-sm font-medium text-stone-100">{titulo}</span>
        {texto && <span className="block text-xs text-stone-500">{texto}</span>}
      </span>
      <input
        type="checkbox"
        role="switch"
        className="mt-1 h-5 w-5 shrink-0 accent-accent-500"
        checked={ligado}
        disabled={desativado}
        onChange={(e) => aoMudar(e.target.checked)}
      />
    </label>
  )
}

function Frases({ titulo, ajuda, valor, aoSalvar }) {
  const [texto, setTexto] = useState(valor.join('\n'))
  const linhas = texto.split('\n').map((l) => l.trim()).filter(Boolean)
  const erro = linhas.length > 20 ? 'Use até 20 frases.' : linhas.some((l) => l.length < 3 || l.length > 120) ? 'Cada frase deve ter de 3 a 120 letras.' : ''
  return (
    <div>
      <label className="block text-sm font-medium text-stone-300">
        {titulo}
        <textarea
          rows={4}
          value={texto}
          onChange={(e) => setTexto(e.target.value)}
          className="mt-1.5 w-full rounded-xl border border-brand-700 bg-brand-900/50 px-4 py-2.5 text-sm font-normal text-stone-100 outline-none focus:border-accent-500/60 max-lg:text-base"
        />
      </label>
      <p className={`mb-2 text-xs ${erro ? 'text-red-400' : 'text-stone-500'}`}>{erro || ajuda}</p>
      <Button size="sm" variant="secondary" disabled={Boolean(erro) || linhas.join('\n') === valor.join('\n')} onClick={() => aoSalvar(linhas)}>
        Salvar frases
      </Button>
    </div>
  )
}

export function Avisos({ dados, aoMudar }) {
  const toast = useToast()
  const { dono, config, prefs } = dados
  const [som, setSom] = useState(somLigado)

  const salvar = async (acao, chave) => {
    try {
      const { data } = await acao()
      aoMudar({ [chave]: data[chave] })
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Não foi possível salvar.')
    }
  }
  const mudarConfig = (novo) => salvar(() => metasApi.salvarConfig(novo), 'config')
  const mudarPref = (novo) => salvar(() => metasApi.salvarPrefs(novo), 'prefs')

  const testar = async (tipo) => {
    try {
      await metasApi.testar(tipo)
      toast.info('Teste enviado para os seus aparelhos.')
    } catch {
      toast.error('Não foi possível enviar o teste.')
    }
  }

  return (
    <div className="grid gap-5 lg:grid-cols-2">
      {dono && (
        <Card className="space-y-3">
          <h3 className="font-semibold text-stone-50">Gamificação da empresa</h3>
          <div className="divide-y divide-brand-800">
            <Chave titulo="Ligar a gamificação" texto="Desligada, a equipe não recebe nenhum destes avisos." ligado={config.ativo} aoMudar={(v) => mudarConfig({ ativo: v })} />
            <Chave titulo="Corrida entre vendedores" texto="Avisa quando a liderança muda. No máximo um aviso por dia para cada pessoa, das 8h às 20h." ligado={config.corrida} desativado={!config.ativo} aoMudar={(v) => mudarConfig({ corrida: v })} />
            <Chave titulo="Me avisar de cada venda da equipe" ligado={config.avisarDono} desativado={!config.ativo} aoMudar={(v) => mudarConfig({ avisarDono: v })} />
          </div>
          <Frases
            titulo="Suas frases de incentivo"
            ajuda="Uma por linha, usadas junto com as nossas a partir da 3ª venda do dia. Use {nome} e {vendas}."
            valor={config.frasesIncentivo}
            aoSalvar={(l) => mudarConfig({ frasesIncentivo: l })}
          />
          <Frases
            titulo="Suas frases de corrida"
            ajuda="Uma por linha. Use {lider} para quem está na frente e {nome} para quem recebe."
            valor={config.frasesCorrida}
            aoSalvar={(l) => mudarConfig({ frasesCorrida: l })}
          />
        </Card>
      )}
      <Card className="h-fit space-y-3">
        <h3 className="font-semibold text-stone-50">O que eu quero receber</h3>
        {!config.ativo && !dono && <p className="text-sm text-stone-400">A empresa ainda não ligou a gamificação.</p>}
        <div className="divide-y divide-brand-800">
          <Chave titulo="Venda realizada" texto="Valor, tipo de cliente e nome." ligado={prefs.venda} aoMudar={(v) => mudarPref({ venda: v })} />
          <Chave titulo="Incentivo" texto="Quando você embala, assume a liderança ou bate parte da meta." ligado={prefs.incentivo} aoMudar={(v) => mudarPref({ incentivo: v })} />
          <Chave titulo="Corrida" texto="Quando outra pessoa assume a liderança." ligado={prefs.corrida} aoMudar={(v) => mudarPref({ corrida: v })} />
          <Chave
            titulo="Som de venda neste aparelho"
            texto="Toca com o painel aberto. Na notificação do celular, o som é o do aparelho."
            ligado={som}
            aoMudar={(v) => {
              definirSom(v)
              setSom(v)
              if (v) tocarSomVenda()
            }}
          />
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" onClick={() => testar('venda')}>Testar venda</Button>
          <Button size="sm" variant="secondary" onClick={() => testar('incentivo')}>Testar incentivo</Button>
          <Button size="sm" variant="secondary" onClick={() => testar('corrida')}>Testar corrida</Button>
        </div>
        <p className="text-xs text-stone-500">
          Para receber com o app fechado, ative as notificações em{' '}
          <Link to="/dashboard/settings" className="text-accent-400 hover:underline">Configurações</Link>.
        </p>
      </Card>
    </div>
  )
}
