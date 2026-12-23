import { useEffect, useState } from 'react'
import { Loader2, Search, UserPlus } from 'lucide-react'
import { Button } from '../../common/Button.jsx'
import { UserAvatar } from '../../common/UserAvatar.jsx'
import { createCrmContact, getOrcamentoContatos } from '../../../services/api.js'
import { formatarTelefone } from '../../../lib/orcamento.js'
import { inputClass } from './campos.jsx'

const soTelefone = (s) => /^[\d\s()+.-]+$/.test(s)

/** Acha o cliente no CRM (recentes, nome ou telefone) ou cadastra um novo sem sair do orçamento. */
export function BuscaContato({ onSelect }) {
  const [q, setQ] = useState('')
  const [res, setRes] = useState({ termo: null, contatos: [], erro: false })
  const [novo, setNovo] = useState(null) // { nome, telefone }
  const [salvando, setSalvando] = useState(false)
  const [erroNovo, setErroNovo] = useState('')
  const termo = q.trim()
  const buscando = res.termo !== termo

  useEffect(() => {
    let cancelado = false
    const t = setTimeout(
      async () => {
        try {
          const { data } = await getOrcamentoContatos({ q: termo })
          if (!cancelado) setRes({ termo, contatos: data.contatos || [], erro: false })
        } catch {
          if (!cancelado) setRes({ termo, contatos: [], erro: true })
        }
      },
      termo ? 250 : 0,
    )
    return () => {
      cancelado = true
      clearTimeout(t)
    }
  }, [termo])

  const cadastrar = async () => {
    setSalvando(true)
    setErroNovo('')
    try {
      const { data } = await createCrmContact({ phone: novo.telefone, name: novo.nome.trim() || undefined })
      onSelect({ ...data.contact, conversationId: data.conversation?.id || null })
    } catch (err) {
      setErroNovo(err?.response?.data?.message || 'Não foi possível cadastrar o contato.')
      setSalvando(false)
    }
  }

  if (novo) {
    return (
      <div className="space-y-3 rounded-xl border border-line bg-s1 p-3">
        <p className="text-xs font-medium text-ink2">Novo contato no CRM</p>
        <div className="grid gap-2 sm:grid-cols-2">
          <input
            className={inputClass}
            placeholder="Nome"
            aria-label="Nome do novo contato"
            maxLength={120}
            value={novo.nome}
            onChange={(e) => setNovo((n) => ({ ...n, nome: e.target.value }))}
          />
          <input
            className={inputClass}
            type="tel"
            placeholder="WhatsApp com DDD"
            aria-label="WhatsApp do novo contato"
            maxLength={32}
            value={novo.telefone}
            onChange={(e) => setNovo((n) => ({ ...n, telefone: e.target.value }))}
          />
        </div>
        {erroNovo ? (
          <p role="alert" className="text-xs text-err">
            {erroNovo}
          </p>
        ) : null}
        <div className="flex gap-2">
          <Button size="sm" onClick={cadastrar} loading={salvando} disabled={ novo.telefone.replace(/\D/g, '').length < 10}>
            {salvando ? 'Conferindo o WhatsApp' : 'Cadastrar e usar'}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setNovo(null)} disabled={salvando}>
            Voltar
          </Button>
        </div>
      </div>
    )
  }

  return (
    <div>
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink3" />
        <input
          autoFocus
          className={`${inputClass} pl-9`}
          placeholder="Nome ou telefone do cliente"
          aria-label="Buscar contato do CRM"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !buscando && res.contatos[0]) onSelect(res.contatos[0])
          }}
        />
        {buscando ? (
          <Loader2 className="absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 animate-spin text-ink3" />
        ) : null}
      </div>
      <div className="mt-1 max-h-64 overflow-y-auto rounded-xl border border-line bg-s1">
        {!termo && res.contatos.length ? (
          <p className="px-3 pt-2 text-xs text-ink3">Conversas recentes</p>
        ) : null}
        {res.contatos.map((c) => (
          <button
            key={c.id}
            type="button"
            onClick={() => onSelect(c)}
            className="flex min-h-11 w-full items-center gap-3 px-3 py-2 text-left hover:bg-s2"
          >
            <UserAvatar name={c.name} src={c.avatarUrl} size="sm" autoFetch={false} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm text-ink">{c.name || 'Sem nome'}</span>
              <span className="block truncate text-xs text-ink3">
                {[formatarTelefone(c.phone), c.vendedor, c.archived ? 'arquivado' : ''].filter(Boolean).join(' · ')}
              </span>
            </span>
          </button>
        ))}
        {!buscando && !res.contatos.length ? (
          <p className="px-3 py-2.5 text-xs text-ink3">
            {res.erro ? 'Não foi possível buscar agora.' : 'Nenhum contato encontrado.'}
          </p>
        ) : null}
        <button
          type="button"
          onClick={() => setNovo(soTelefone(termo) ? { nome: '', telefone: termo } : { nome: termo, telefone: '' })}
          className="flex w-full items-center gap-2 border-t border-line px-3 py-2.5 text-left text-sm text-go hover:bg-s2"
        >
          <UserPlus className="h-4 w-4 shrink-0" />
          <span className="truncate">{termo ? `Cadastrar "${termo}" no CRM` : 'Cadastrar cliente novo'}</span>
        </button>
      </div>
    </div>
  )
}
