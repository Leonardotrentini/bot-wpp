import { useEffect, useState } from 'react'
import { Button } from '../common/Button.jsx'
import { Card } from '../common/Card.jsx'
import { ListSkeleton } from '../common/Skeleton.jsx'
import { ErrorState } from '../common/States.jsx'
import { useToast } from '../../contexts/ToastContext.jsx'
import { checklistApi } from '../../services/checklistApi.js'

const valido = (t) => /^\d{1,4}$/.test(t) && Number(t) <= 1000
const emCampos = (d) => Object.fromEntries([...d.tarefas, ...d.resultados].map((l) => [l.chave, String(l.pontos)]))

/** Quanto vale cada coisa. O dono edita; o vendedor só consulta. */
export function TabelaPontos({ dono }) {
  const toast = useToast()
  const [dados, setDados] = useState(null)
  const [campos, setCampos] = useState({})
  const [erro, setErro] = useState(false)
  const [salvando, setSalvando] = useState(false)
  const [tentativa, setTentativa] = useState(0)

  useEffect(() => {
    let vivo = true
    checklistApi
      .pontos()
      .then(({ data }) => {
        if (!vivo) return
        setDados(data)
        setCampos(emCampos(data))
        setErro(false)
      })
      .catch(() => vivo && setErro(true))
    return () => {
      vivo = false
    }
  }, [tentativa])

  if (erro) return <ErrorState title="Não foi possível carregar os pontos." onRetry={() => setTentativa((n) => n + 1)} />
  if (!dados) return <ListSkeleton avatar={false} />

  const atuais = emCampos(dados)
  const mudou = Object.keys(campos).some((k) => campos[k] !== atuais[k])
  const invalido = Object.values(campos).some((v) => !valido(v))
  const salvar = async () => {
    setSalvando(true)
    try {
      const { data } = await checklistApi.salvarPontos(Object.fromEntries(Object.entries(campos).map(([k, v]) => [k, Number(v)])))
      setDados(data)
      setCampos(emCampos(data))
      toast.success('Pontos salvos.')
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Não foi possível salvar.')
    }
    setSalvando(false)
  }

  const bloco = (titulo, texto, linhas) => (
    <Card className="h-fit">
      <h3 className="font-semibold text-ink">{titulo}</h3>
      <p className="mb-2 text-xs text-ink3">{texto}</p>
      <ul className="divide-y divide-line">
        {linhas.map((l) => (
          <li key={l.chave} className="flex min-h-12 items-center gap-4 py-2">
            <label htmlFor={`pontos-${l.chave}`} className="min-w-0 flex-1">
              <span className="block text-sm font-medium text-ink">{l.titulo}</span>
              {l.ajuda ? <span className="block text-xs text-ink3">{l.ajuda}</span> : null}
            </label>
            {dono ? (
              <input
                id={`pontos-${l.chave}`}
                inputMode="numeric"
                maxLength={4}
                value={campos[l.chave]}
                aria-invalid={!valido(campos[l.chave])}
                onChange={(e) => setCampos((c) => ({ ...c, [l.chave]: e.target.value.trim() }))}
                className={`v-num h-9 w-16 shrink-0 rounded-lg border bg-s1 text-center text-sm text-ink outline-none focus:border-go max-lg:h-11 max-lg:text-base ${valido(campos[l.chave]) ? 'border-line' : 'border-err'}`}
              />
            ) : (
              <span className="v-num font-semibold text-ink">+{l.pontos}</span>
            )}
          </li>
        ))}
      </ul>
    </Card>
  )

  return (
    <div className="space-y-5">
      <div className="grid gap-5 lg:grid-cols-2">
        {bloco('Tarefas do checklist', 'Já em ordem de prioridade.', dados.tarefas)}
        {bloco('Resultados', 'Contam sozinhos, pelo que está registrado no CRM.', dados.resultados)}
      </div>
      {dono ? (
        <div className="flex flex-wrap items-center gap-3">
          <Button onClick={salvar} loading={salvando} disabled={!mudou || invalido}>Salvar pontos</Button>
          <p className={`text-xs ${invalido ? 'text-err' : 'text-ink3'}`}>
            {invalido ? 'Use números inteiros de 0 a 1.000.' : 'Tarefas usam o novo valor a partir da próxima lista. Vendas, orçamentos e qualificados recalculam o mês inteiro.'}
          </p>
        </div>
      ) : null}
    </div>
  )
}
