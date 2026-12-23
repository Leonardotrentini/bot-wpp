import { useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { resolveBackendOrigin } from '../../lib/runtimeEnv.js'
import { buildMetaLpPrompt, buildMetaLpGroupPrompt, normalizeGroupInviteUrl } from '../../lib/buildMetaLpPrompt.js'
import {
  normalizeBrazilPhone,
  isValidBrazilWhatsapp,
  formatPhoneExample,
  sellersToPayload,
  messagesToPayload,
  newDomainRow,
  newMessageRow,
  normalizeDomainInput,
} from '../../lib/lpSellers.js'
import { Button, IconButton } from '../common/Button.jsx'
import { Input } from '../common/Input.jsx'
import { Segmented } from '../common/Tabs.jsx'
import { Textarea } from '../common/Textarea.jsx'
import { savedMessageRows } from './savedMessageRows.js'
import { CopyButton, Fold, Step } from './ui.jsx'
import { UtmUrlGenerator } from './UtmUrlGenerator.jsx'

function normalizeDomainsKey(rowsOrArr) {
  const parts = Array.isArray(rowsOrArr)
    ? rowsOrArr.map((d) => (typeof d === 'string' ? d : d?.hostname))
    : String(rowsOrArr || '')
        .split(/[\n,;]+/)
        .map((line) => line.trim())
  return parts
    .map((d) => normalizeDomainInput(d))
    .filter(Boolean)
    .sort()
    .join('|')
}

function messagesKey(rows) {
  return messagesToPayload(rows)
    .map((m) => `${m.label}|${m.message}`)
    .join('||')
}

function sellersKey(rows) {
  return (rows || [])
    .filter((s) => String(s.phone || '').replace(/\D/g, ''))
    .map((s) => `${String(s.label || '').trim()}|${String(s.phone || '').replace(/\D/g, '')}`)
    .join(',')
}

function newSellerRow(index) {
  return { id: `seller-${Date.now()}-${index}`, label: '', phone: '' }
}

const VARIANTS = [
  { value: 'x1', label: 'Conversa com vendedor' },
  { value: 'group', label: 'Grupo do WhatsApp' },
]

function phoneInfo(phone, showErrors) {
  const normalized = normalizeBrazilPhone(phone)
  if (normalized && isValidBrazilWhatsapp(normalized)) return { note: formatPhoneExample(normalized) }
  if (!String(phone || '').trim()) return showErrors ? { error: 'Escreva o WhatsApp.' } : {}
  return { error: 'Confira o número: DDD e 9 dígitos.' }
}

const AddButton = ({ onClick, children }) => (
  <Button variant="secondary" onClick={onClick}><Plus size={18} strokeWidth={1.6} aria-hidden /> {children}</Button>
)
const RemoveButton = ({ label, onClick, hidden }) => (hidden ? null : <IconButton icon={Trash2} label={label} onClick={onClick} className="max-sm:col-start-2 max-sm:row-start-1 max-sm:self-end" />)

/** Página de vendas: quem recebe os contatos, em quais sites e com qual mensagem. */
export function MetaLpAttributionPanel({ form, setForm, meta, showSellerErrors = false, problem = '', onSaveLp, savingLp = false }) {
  const [promptVariant, setPromptVariant] = useState('x1')

  const backendOrigin = resolveBackendOrigin()
  const publicKey = meta?.vestoPublicKey || ''
  const pixelId = meta?.pixelId || ''
  const savedDomains = meta?.allowedOrigins || []
  const domainCount = savedDomains.length

  const savedSellers = (Array.isArray(meta?.lpSellers) ? meta.lpSellers : []).filter((s) => s?.phone)
  const savedMessages = savedMessageRows(meta)

  const savedMessage = savedMessages[0]?.message || 'Olá! Vim pelo site e quero mais informações.'
  const rotatorMode = meta?.lpRotatorMode || form.lpRotatorMode || 'sequential'
  const draftInvite = normalizeGroupInviteUrl(form.lpGroupInviteUrl)
  const savedInvite = normalizeGroupInviteUrl(meta?.lpGroupInviteUrl)

  const activePrompt =
    promptVariant === 'group'
      ? buildMetaLpGroupPrompt({ publicKey, backendOrigin, pixelId, domains: savedDomains, groupInviteUrl: savedInvite || draftInvite })
      : buildMetaLpPrompt({ publicKey, backendOrigin, pixelId, domains: savedDomains, sellers: savedSellers, message: savedMessage, messages: savedMessages, rotatorMode })

  const promptReadyX1 = Boolean(publicKey && domainCount > 0 && savedSellers.length > 0 && pixelId)
  const promptReadyGroup = Boolean(publicKey && domainCount > 0 && pixelId && savedInvite)
  const promptReady = promptVariant === 'group' ? promptReadyGroup : promptReadyX1

  const domainsChanged = normalizeDomainsKey(form.lpDomains || []) !== normalizeDomainsKey(savedDomains)
  const inviteChanged = draftInvite !== savedInvite || (!draftInvite && Boolean(String(form.lpGroupInviteUrl || '').trim()))
  const teamChanged =
    messagesKey(form.lpMessages || []) !== messagesKey(savedMessages) ||
    sellersKey(sellersToPayload(form.lpSellers || [])) !== sellersKey(savedSellers)
  const hasUnsavedLp = domainsChanged || (promptVariant === 'group' ? inviteChanged : teamChanged)

  /** Uma lista do formulário: editar, pôr e tirar linhas. */
  const listOf = (key, blank) => ({
    rows: form[key] || [],
    edit: (id, patch) => setForm((f) => ({ ...f, [key]: (f[key] || []).map((r) => (r.id === id ? { ...r, ...patch } : r)) })),
    add: () => setForm((f) => ({ ...f, [key]: [...(f[key] || []), blank((f[key] || []).length)] })),
    remove: (id) =>
      setForm((f) => {
        const rows = (f[key] || []).filter((r) => r.id !== id)
        return { ...f, [key]: rows.length ? rows : [blank(0)] }
      }),
  })
  const domains = listOf('lpDomains', newDomainRow)
  const sellers = listOf('lpSellers', newSellerRow)
  const messages = listOf('lpMessages', newMessageRow)
  const group = promptVariant === 'group'

  return (
    <div className="max-w-[760px] pt-4">
      <p className="mb-2 text-sm font-semibold">Para onde vai quem clica no botão do site</p>
      <Segmented label="Destino do botão" options={VARIANTS} value={promptVariant} onChange={setPromptVariant} />

      <div className="mt-2">
        <Step title="Endereços do site" hint="Só o endereço, sem o resto do link. Exemplo: seusite.com.br">
          {domains.rows.map((row, i) => (
            <div key={row.id} className="flex max-w-[440px] items-end gap-1">
              <Input
                aria-label={`Endereço ${i + 1}`}
                placeholder="seusite.com.br"
                value={row.hostname}
                onChange={(e) => domains.edit(row.id, { hostname: e.target.value })}
                onBlur={() => domains.edit(row.id, { hostname: normalizeDomainInput(row.hostname) })}
                autoComplete="off"
              />
              <RemoveButton label={`Tirar endereço ${i + 1}`} hidden={domains.rows.length <= 1} onClick={() => domains.remove(row.id)} />
            </div>
          ))}
          <AddButton onClick={domains.add}>Outro endereço</AddButton>
        </Step>

        {group ? (
          <Step title="Convite do grupo" hint="Guardamos de qual anúncio a pessoa veio e abrimos o convite. Qualificado, orçamento e venda entram quando ela chamar o vendedor.">
            <div className="max-w-[440px]">
              <Input label="Link do convite" placeholder="https://chat.whatsapp.com/…" value={form.lpGroupInviteUrl || ''} onChange={(e) => setForm((f) => ({ ...f, lpGroupInviteUrl: e.target.value }))} autoComplete="off" />
              {/chat\.whatsapp\.com\/\S{8}/i.test(draftInvite) ? <p className="mt-1.5 break-all text-sm text-ink2">Vai abrir {draftInvite}</p> : null}
            </div>
          </Step>
        ) : (
          <>
            <Step title="Vendedores" hint="Os contatos são divididos por igual, um para cada vendedor, em ordem.">
              {sellers.rows.map((row, i) => {
                const info = phoneInfo(row.phone, showSellerErrors)
                return (
                  <div key={row.id} className="grid grid-cols-[1fr_1fr_36px] items-start gap-2 max-sm:grid-cols-[minmax(0,1fr)_44px]">
                    <Input label={i === 0 ? 'Nome (opcional)' : undefined} aria-label={`Nome do vendedor ${i + 1}`} placeholder={`Vendedor ${i + 1}`} value={row.label} onChange={(e) => sellers.edit(row.id, { label: e.target.value })} autoComplete="off" />
                    <div className="max-sm:col-start-1">
                      <Input label={i === 0 ? 'WhatsApp' : undefined} aria-label={`WhatsApp do vendedor ${i + 1}`} inputMode="tel" placeholder="47 99674-7378" value={row.phone} onChange={(e) => sellers.edit(row.id, { phone: e.target.value })} error={info.error} autoComplete="off" />
                      {info.note ? <p className="v-num mt-1 text-xs text-ink2">{info.note}</p> : null}
                    </div>
                    <span className={i === 0 ? 'mt-[27px] max-sm:col-start-2 max-sm:row-start-1' : 'max-sm:col-start-2 max-sm:row-start-1'}>
                      <RemoveButton label={`Tirar vendedor ${i + 1}`} hidden={sellers.rows.length <= 1} onClick={() => sellers.remove(row.id)} />
                    </span>
                  </div>
                )
              })}
              <AddButton onClick={sellers.add}>Outro vendedor</AddButton>
            </Step>
            <Step title="Mensagens" hint="O texto que já vem escrito quando a pessoa abre o WhatsApp. A primeira é a padrão; use outra para cada página.">
              {messages.rows.map((row, i) => (
                <div key={row.id} className="grid grid-cols-[200px_1fr_36px] items-start gap-2 max-sm:grid-cols-[minmax(0,1fr)_44px]">
                  <Input label={i === 0 ? 'Página' : undefined} aria-label={`Página da mensagem ${i + 1}`} placeholder={i === 0 ? 'Site' : 'Instagram'} value={row.label} onChange={(e) => messages.edit(row.id, { label: e.target.value })} autoComplete="off" />
                  <div className="max-sm:col-start-1">
                    <Textarea label={i === 0 ? 'Mensagem' : undefined} aria-label={`Mensagem ${i + 1}`} rows={2} maxLength={500} placeholder="Vim do site e quero comprar no atacado!" value={row.message} onChange={(e) => messages.edit(row.id, { message: e.target.value })} />
                  </div>
                  <span className={i === 0 ? 'mt-[27px] max-sm:col-start-2 max-sm:row-start-1' : 'max-sm:col-start-2 max-sm:row-start-1'}>
                    <RemoveButton label={`Tirar mensagem ${i + 1}`} hidden={messages.rows.length <= 1} onClick={() => messages.remove(row.id)} />
                  </span>
                </div>
              ))}
              <AddButton onClick={messages.add}>Outra mensagem</AddButton>
            </Step>
          </>
        )}

        <div className="flex flex-wrap items-center gap-3 pb-7">
          <Button onClick={() => onSaveLp({ mode: promptVariant })} loading={savingLp} disabled={!hasUnsavedLp}>{savingLp ? 'Salvando' : 'Salvar página de vendas'}</Button>
          {problem ? <p role="alert" className="text-sm text-err">{problem}</p> : hasUnsavedLp ? <p role="status" className="text-sm text-ink2">Você tem mudanças sem salvar.</p> : null}
        </div>

        <UtmUrlGenerator />

        <Fold title="Avançado" hint="Prompt para montar o site e chave pública">
          <div className="space-y-4">
            <p className="max-w-[62ch] text-sm text-ink2">
              {promptReady
                ? 'Cole este prompt na ferramenta de IA que monta o seu site. Ele usa os dados já salvos.'
                : `Para liberar o prompt, salve o Pixel, um endereço do site e ${group ? 'o convite do grupo' : 'um vendedor'}.`}
            </p>
            {promptReady ? (
              <>
                {hasUnsavedLp ? <p className="text-sm text-ink2">O prompt ainda não tem as mudanças que você não salvou.</p> : null}
                <Textarea readOnly aria-label="Prompt" value={activePrompt} rows={10} className="font-mono !text-xs" />
              </>
            ) : null}
            <CopyButton text={activePrompt} disabled={!promptReady} done="Prompt copiado">Copiar prompt</CopyButton>
            <div className="max-w-[440px]">
              {publicKey ? (
                <div className="flex items-end gap-2">
                  <Input label="Chave pública do Vesto" readOnly value={publicKey} />
                  <CopyButton text={publicKey}>Copiar</CopyButton>
                </div>
              ) : (
                <p className="text-sm text-ink2">A chave pública aparece depois que você salvar a página de vendas.</p>
              )}
            </div>
          </div>
        </Fold>
      </div>
    </div>
  )
}
