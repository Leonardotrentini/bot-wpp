import { useCallback, useEffect, useRef, useState } from 'react'
import { Check, Copy, ImageOff, ImageUp, MailOpen, Plus, UserRoundMinus } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../../contexts/AuthContext.jsx'
import { useToast } from '../../contexts/ToastContext.jsx'
import { fetchOrgMembers, inviteOrgMember, removeOrgMember, updateOrgMemberAvatar } from '../../services/api.js'
import { Button } from '../common/Button.jsx'
import { Input } from '../common/Input.jsx'
import { Menu } from '../common/Menu.jsx'
import { ConfirmModal, Modal } from '../common/Modal.jsx'
import { ListSkeleton } from '../common/Skeleton.jsx'
import { EmptyState, ErrorState } from '../common/States.jsx'
import { UserAvatar } from '../common/UserAvatar.jsx'
import { SectionTitle } from '../layout/Page.jsx'
import { copyText, errorText, firstName } from './helpers.js'
import { Row, RowList, SectionHead } from './parts.jsx'
import { PHOTO_ACCEPT, readPhoto } from './pickPhoto.js'

/** O servidor pode devolver o endereço errado, então o link usa o endereço em que o painel está aberto. */
function inviteLink(invite) {
  let token = ''
  try {
    token = new URL(invite?.inviteUrl, window.location.origin).searchParams.get('token') || ''
  } catch {
    /* sem link utilizável */
  }
  return token ? `${window.location.origin}/accept-invite?token=${encodeURIComponent(token)}` : ''
}
/** Outro link cria outro convite; a lista mostra só o mais novo de cada pessoa. */
function newestByEmail(invites) {
  const seen = new Map()
  invites.forEach((i) => {
    const key = String(i.email || i.id).toLowerCase()
    if (!seen.has(key) || new Date(i.expiresAt) > new Date(seen.get(key).expiresAt)) seen.set(key, i)
  })
  return [...seen.values()]
}
function dueText(iso) {
  const days = Math.ceil((new Date(iso).getTime() - Date.now()) / 86_400_000)
  if (!Number.isFinite(days)) return ''
  return days <= 1 ? 'vence hoje' : `vence em ${days} dias`
}

function InviteModal({ open, onClose, result, onResult, members }) {
  const [form, setForm] = useState({ name: '', email: '' })
  const [errors, setErrors] = useState({})
  const [saving, setSaving] = useState(false)
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (open) return
    setForm({ name: '', email: '' })
    setErrors({})
    setCopied(false)
  }, [open])

  const submit = async (e) => {
    e.preventDefault()
    const name = form.name.trim()
    const email = form.email.trim().toLowerCase()
    if (name.length < 2) return setErrors({ name: 'Escreva o nome.' })
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return setErrors({ email: 'Confira o e-mail.' })
    if (members.some((m) => m.email?.toLowerCase() === email)) return setErrors({ email: 'Esta pessoa já está na sua equipe.' })
    setErrors({})
    setSaving(true)
    try {
      const { invite } = await inviteOrgMember({ name, email })
      onResult(invite)
    } catch (err) {
      if (err?.response?.data?.error === 'ALREADY_MEMBER') setErrors({ email: 'Este e-mail já usa o Vesto em outra empresa. Use outro e-mail.' })
      else setErrors({ form: errorText(err, 'Não deu para criar o convite. Tente de novo.') })
    } finally {
      setSaving(false)
    }
    return undefined
  }
  const link = result ? inviteLink(result) : ''
  const copy = async () => {
    const ok = await copyText(link)
    setCopied(ok)
    if (!ok) document.getElementById('link-convite')?.select()
  }

  if (result) {
    return (
      <Modal isOpen={open} onClose={onClose} title="Convite criado" footer={<>
        <Button variant="ghost" onClick={onClose}>Fechar</Button>
        <Button onClick={copy} disabled={!link}>{copied ? <Check size={18} /> : <Copy size={18} strokeWidth={1.6} />}{copied ? 'Link copiado' : 'Copiar link'}</Button>
      </>}>
        <p className="mb-4 text-sm leading-[21px] text-ink2 max-lg:text-base max-lg:leading-6">
          <b className="font-semibold text-ink">O Vesto não envia e-mail.</b> Copie o link e mande para {firstName(result.name)}. Ele aparece só agora e vale 7 dias.
        </p>
        <Input id="link-convite" label="Link do convite" readOnly value={link || 'O servidor não devolveu o link. Gere outro.'} onFocus={(e) => e.target.select()} />
      </Modal>
    )
  }
  return (
    <Modal isOpen={open} onClose={onClose} title="Convidar vendedor" footer={<>
      <Button variant="ghost" onClick={onClose} disabled={saving}>Cancelar</Button>
      <Button type="submit" form="convite" loading={saving}>{saving ? 'Criando' : 'Criar convite'}</Button>
    </>}>
      <form id="convite" onSubmit={submit} className="space-y-4" noValidate>
        <Input label="Nome" value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} error={errors.name} autoComplete="off" data-autofocus />
        <Input label="E-mail" type="email" value={form.email} onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))} error={errors.email} autoComplete="off" />
        <p className="text-sm text-ink2">A pessoa entra como vendedor: vê só as próprias conversas, contatos e vendas.</p>
        {errors.form ? <p role="alert" className="text-sm text-err">{errors.form}</p> : null}
      </form>
    </Modal>
  )
}

export function TeamSection({ applyUser }) {
  const toast = useToast()
  const navigate = useNavigate()
  const { user } = useAuth()
  const [data, setData] = useState(null)
  const [failed, setFailed] = useState(false)
  const [inviting, setInviting] = useState(false)
  const [result, setResult] = useState(null)
  const [renewing, setRenewing] = useState(null)
  const [removing, setRemoving] = useState(null)
  const [removeBusy, setRemoveBusy] = useState(false)
  const [photoBusy, setPhotoBusy] = useState(null)
  const fileRef = useRef(null)
  const targetRef = useRef(null)

  const load = useCallback(async () => {
    setFailed(false)
    try {
      const d = await fetchOrgMembers()
      setData({ members: d?.members || [], pending: newestByEmail(d?.pendingInvites || []) })
    } catch {
      setFailed(true)
    }
  }, [])
  useEffect(() => {
    load()
  }, [load])

  const members = data?.members || []
  const owners = members.filter((m) => m.role === 'OWNER').length

  const onResult = (invite) => {
    setResult(invite)
    load()
  }
  const renew = async (inv) => {
    setRenewing(inv.id)
    try {
      const { invite } = await inviteOrgMember({ name: inv.name || inv.email, email: inv.email })
      onResult(invite)
      setInviting(true)
    } catch (err) {
      toast.error(errorText(err, 'Não deu para gerar outro link. Tente de novo.'))
    } finally {
      setRenewing(null)
    }
  }
  const savePhoto = async (m, avatar) => {
    setPhotoBusy(m.userId)
    try {
      const d = await updateOrgMemberAvatar(m.userId, { avatar })
      const avatarUrl = avatar ? d?.member?.avatarUrl || avatar : null
      setData((s) => ({ ...s, members: s.members.map((x) => (x.userId === m.userId ? { ...x, avatarUrl } : x)) }))
      if (m.userId === user?.id) applyUser({ avatar: avatarUrl })
      toast.success(avatar ? 'Foto trocada.' : 'Foto removida.')
    } catch (err) {
      toast.error(errorText(err, 'Não deu para salvar a foto. Tente de novo.'))
    } finally {
      setPhotoBusy(null)
    }
  }
  const onFile = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    const m = targetRef.current
    if (!file || !m) return
    try {
      await savePhoto(m, await readPhoto(file))
    } catch (err) {
      toast.error(err.message)
    }
  }
  const remove = async () => {
    setRemoveBusy(true)
    try {
      await removeOrgMember(removing.userId)
      toast.success(`${firstName(removing.name)} saiu da equipe.`)
      setRemoving(null)
      await load()
    } catch (err) {
      toast.error(errorText(err, 'Não deu para remover. Tente de novo.'))
    } finally {
      setRemoveBusy(false)
    }
  }

  const inviteButton = (
    <Button onClick={() => { setResult(null); setInviting(true) }}>
      <Plus size={18} strokeWidth={1.6} /> Convidar vendedor
    </Button>
  )
  const alone = data && members.length <= 1 && !data.pending.length
  const name = firstName(removing?.name)

  return (
    <div className="space-y-8">
      <section>
        <SectionHead action={data && !alone ? inviteButton : null}>Equipe</SectionHead>
        <input ref={fileRef} type="file" accept={PHOTO_ACCEPT} className="hidden" onChange={onFile} aria-label="Escolher foto da pessoa" />
        {failed && !data ? (
          <ErrorState onRetry={load} />
        ) : !data ? (
          <ListSkeleton rows={3} />
        ) : alone ? (
          <EmptyState title="Só você por aqui" action={inviteButton}>Convide quem atende com você.</EmptyState>
        ) : (
          <RowList aria-label="Equipe">
            {members.map((m) => {
              const canRemove = m.userId !== user?.id && (m.role !== 'OWNER' || owners > 1)
              return (
                <Row
                  key={m.userId}
                  lead={<UserAvatar name={m.name || m.email} src={m.avatarUrl} size="sm" autoFetch={false} className="!h-9 !w-9" />}
                  title={m.name || m.email}
                  detail={<span className="block truncate" title={m.email}>{m.email}</span>}
                >
                  <span className="text-sm text-ink2">{m.role === 'OWNER' ? 'Dono' : 'Vendedor'}</span>
                  {canRemove ? (
                    <Menu
                      label={`Mais opções de ${m.name || m.email}`}
                      title={m.name || m.email}
                      disabled={photoBusy === m.userId}
                      items={[
                        { label: m.avatarUrl ? 'Trocar foto' : 'Pôr foto', icon: ImageUp, onSelect: () => { targetRef.current = m; fileRef.current?.click() } },
                        m.avatarUrl && { label: 'Remover foto', icon: ImageOff, onSelect: () => savePhoto(m, null) },
                        { divider: true },
                        { label: 'Remover da equipe', icon: UserRoundMinus, danger: true, onSelect: () => setRemoving(m) },
                      ]}
                    />
                  ) : (
                    <span className="w-9 max-lg:hidden" />
                  )}
                </Row>
              )
            })}
          </RowList>
        )}
      </section>

      {data?.pending.length ? (
        <section>
          <SectionTitle>Convites pendentes</SectionTitle>
          <RowList aria-label="Convites pendentes">
            {data.pending.map((inv) => (
              <Row
                key={inv.id}
                lead={<MailOpen size={20} strokeWidth={1.6} className="shrink-0 text-ink2" aria-hidden />}
                title={inv.name || inv.email}
                detail={[inv.name ? inv.email : '', dueText(inv.expiresAt)].filter(Boolean).join(', ')}
                className="max-sm:flex-wrap max-sm:[&>button]:ml-8 max-sm:[&>div]:basis-3/5"
              >
                <Button variant="secondary" loading={renewing === inv.id} disabled={Boolean(renewing)} onClick={() => renew(inv)}>Gerar novo link</Button>
              </Row>
            ))}
          </RowList>
          <p className="mt-2.5 text-xs text-ink3">O Vesto não envia e-mail. Copie o link e mande para a pessoa.</p>
        </section>
      ) : null}

      <InviteModal open={inviting} onClose={() => setInviting(false)} result={result} onResult={onResult} members={members} />
      <ConfirmModal
        isOpen={Boolean(removing)}
        onClose={() => !removeBusy && setRemoving(null)}
        onConfirm={remove}
        loading={removeBusy}
        title={`Remover ${name} da equipe?`}
        message={<>
          {name} sai da sua equipe. As conversas, os contatos e as vendas de {name} ficam na conta de {name} e <b className="font-semibold text-ink">somem da sua visão</b>. {name} continua conseguindo entrar no Vesto. Passe as conversas para outra pessoa antes.
        </>}
        confirmLabel={`Remover ${name}`}
        loadingLabel="Removendo"
        extraAction={<Button variant="secondary" disabled={removeBusy} onClick={() => navigate(`/dashboard/chat?vendedor=${encodeURIComponent(removing.userId)}`)}>Passar conversas</Button>}
      />
    </div>
  )
}
