import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Card } from '../common/Card.jsx'
import { Button } from '../common/Button.jsx'
import { Toggle } from '../common/Toggle.jsx'
import { useAuth } from '../../contexts/AuthContext.jsx'
import { useToast } from '../../contexts/ToastContext.jsx'
import { metasApi } from '../../services/metasApi.js'
import { definirSom, somLigado, tocarSomVenda } from '../../lib/metas.js'

function Chave({ titulo, texto, ligado, aoMudar, desativado }) {
  return (
    <label className={`flex min-h-11 items-center justify-between gap-4 py-2 ${desativado ? 'opacity-50' : 'cursor-pointer'}`}>
      <span>
        <span className="block text-sm font-medium text-ink">{titulo}</span>
        {texto && <span className="block text-xs text-ink3">{texto}</span>}
      </span>
      <Toggle ariaLabel={titulo} checked={ligado} disabled={desativado} onChange={aoMudar} />
    </label>
  )
}

function Frases({ titulo, ajuda, valor, aoSalvar }) {
  const [texto, setTexto] = useState(valor.join('\n'))
  const linhas = texto.split('\n').map((l) => l.trim()).filter(Boolean)
  const erro = linhas.length > 20 ? 'Use até 20 frases.' : linhas.some((l) => l.length < 3 || l.length > 120) ? 'Cada frase deve ter de 3 a 120 letras.' : ''
  return (
    <div>
      <label className="block text-sm font-medium text-ink2">
        {titulo}
        <textarea
          rows={4}
          value={texto}
          onChange={(e) => setTexto(e.target.value)}
          className="mt-1.5 w-full rounded-xl border border-line bg-s1 px-4 py-2.5 text-sm font-normal text-ink outline-none focus:border-go max-lg:text-base"
        />
      </label>
      <p className={`mb-2 text-xs ${erro ? 'text-err' : 'text-ink3'}`}>{erro || ajuda}</p>
      <Button size="sm" variant="secondary" disabled={Boolean(erro) || linhas.join('\n') === valor.join('\n')} onClick={() => aoSalvar(linhas)}>
        Salvar frases
      </Button>
    </div>
  )
}

export function Avisos({ dados, aoMudar }) {
  const toast = useToast()
  const { temChecklist } = useAuth()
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
          <h3 className="font-semibold text-ink">Gamificação da empresa</h3>
          <div className="divide-y divide-line">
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
        <h3 className="font-semibold text-ink">O que eu quero receber</h3>
        {!config.ativo && !dono && <p className="text-sm text-ink2">A empresa ainda não ligou a gamificação.</p>}
        <div className="divide-y divide-line">
          <Chave titulo="Venda realizada" texto="Valor, tipo de cliente e nome." ligado={prefs.venda} aoMudar={(v) => mudarPref({ venda: v })} />
          <Chave titulo="Incentivo" texto="Quando você embala, assume a liderança ou bate parte da meta." ligado={prefs.incentivo} aoMudar={(v) => mudarPref({ incentivo: v })} />
          <Chave titulo="Corrida" texto="Quando outra pessoa assume a liderança." ligado={prefs.corrida} aoMudar={(v) => mudarPref({ corrida: v })} />
          {temChecklist ? <Chave titulo="Checklist" texto="Às 7h, quando a sua lista sai, e quando você fecha a lista do dia." ligado={prefs.checklist} aoMudar={(v) => mudarPref({ checklist: v })} /> : null}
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
        <p className="text-xs text-ink3">
          Para receber com o app fechado, ative as notificações em{' '}
          <Link to="/dashboard/settings" className="text-go hover:underline">Ajustes</Link>.
        </p>
      </Card>
    </div>
  )
}
