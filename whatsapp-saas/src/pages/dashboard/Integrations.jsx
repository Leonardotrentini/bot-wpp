import { useCallback, useEffect, useRef, useState } from 'react'
import { BookOpen, Check, ExternalLink, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { Button, IconButton } from '../../components/common/Button.jsx'
import { Input } from '../../components/common/Input.jsx'
import { Menu } from '../../components/common/Menu.jsx'
import { ConfirmModal } from '../../components/common/Modal.jsx'
import { Select } from '../../components/common/Select.jsx'
import { ListSkeleton } from '../../components/common/Skeleton.jsx'
import { EmptyState, ErrorState, Notice } from '../../components/common/States.jsx'
import { Tabs } from '../../components/common/Tabs.jsx'
import { Toggle } from '../../components/common/Toggle.jsx'
import { MetaAdsPanel } from '../../components/integrations/MetaAdsPanel.jsx'
import { MetaIntegrationGuide } from '../../components/integrations/MetaIntegrationGuide.jsx'
import { MetaLpAttributionPanel } from '../../components/integrations/MetaLpAttributionPanel.jsx'
import { CheckLine, eventLabel, Fold, Step } from '../../components/integrations/ui.jsx'
import { savedMessageRows } from '../../components/integrations/savedMessageRows.js'
import { Page, SectionTitle } from '../../components/layout/Page.jsx'
import { errorText } from '../../components/settings/helpers.js'
import { Dot, Row, RowList } from '../../components/settings/parts.jsx'
import { useToast } from '../../contexts/ToastContext.jsx'
import { useMediaQuery } from '../../hooks/useMediaQuery.js'
import { normalizeGroupInviteUrl } from '../../lib/buildMetaLpPrompt.js'
import {
  domainsToPayload,
  messagesToPayload,
  parseDomainsFromIntegration,
  parseMessagesFromIntegration,
  parseSellersFromIntegration,
  sellersToPayload,
  validateMessages,
  validateSellers,
} from '../../lib/lpSellers.js'
import { initMetaPixel } from '../../lib/metaPixel.js'
import { ago, fullDate } from '../../lib/relativeTime.js'
import { getMetaIntegration, saveMetaIntegration, saveMetaLpSettings, testMetaIntegration, validateMetaCtwa } from '../../services/api.js'

const EVENTS_MANAGER = 'https://business.facebook.com/events_manager'
const SEND_MODES = {
  pixel_site: ['Tudo pelo Pixel do site', 'O modo clássico. Contatos do site e do WhatsApp vão para o Pixel.'],
  dataset_whatsapp: ['Tudo pela conta do WhatsApp', 'Todos os avisos vão para o conjunto de dados do WhatsApp.'],
  automatico_por_origem: ['Automático, pela origem do contato', 'Quem veio de anúncio do WhatsApp vai pela conta do WhatsApp. O resto vai pelo Pixel.'],
}

function formOf(m) {
  const wabaIds = Array.isArray(m?.wabaIds) && m.wabaIds.length ? m.wabaIds.map(String) : m?.facebookPageId ? [String(m.facebookPageId)] : ['']
  return {
    pixelId: m?.pixelId || '',
    wabaIds,
    accessToken: '',
    enabled: m?.enabled !== false,
    sendQuotes: m?.sendQuotes !== false,
    sendPurchases: m?.sendPurchases !== false,
    testEventCode: m?.testEventCode || '',
    adAccountId: m?.adAccountId || '',
    adsAccessToken: '',
    adsEnabled: m?.adsEnabled === true,
    lpDomains: parseDomainsFromIntegration(m),
    lpSellers: parseSellersFromIntegration(m),
    lpRotatorMode: m?.lpRotatorMode || 'sequential',
    lpMessages: parseMessagesFromIntegration({ ...m, lpMessages: savedMessageRows(m) }),
    lpGroupInviteUrl: m?.lpGroupInviteUrl || '',
  }
}
const digits = (list) => (list || []).map((id) => String(id || '').replace(/\D/g, '')).filter(Boolean)
/** Só o que é gravado junto com a conexão. A página de vendas tem o próprio botão de salvar. */
const mainKey = (f) => JSON.stringify([f.pixelId.trim(), digits(f.wabaIds), f.testEventCode.trim(), f.adAccountId.trim().replace(/^act_/, ''), f.adsEnabled, f.accessToken.trim(), f.adsAccessToken.trim()])
const looksLikeKeyProblem = (text) => /token|oauth|chave|permiss|expir|session|(^|\D)(190|401|403)(\D|$)/i.test(String(text || ''))

function Problem({ title, detail, className }) {
  const [open, setOpen] = useState(false)
  return (
    <Notice tone="err" title={title} className={className} action={detail ? <Button variant="ghost" size="sm" aria-expanded={open} onClick={() => setOpen((v) => !v)}>{open ? 'Esconder' : 'Ver detalhes'}</Button> : null}>
      {open ? <span className="block break-words">{detail}</span> : null}
    </Notice>
  )
}

export function Integrations() {
  const toast = useToast()
  const phone = useMediaQuery('(max-width: 767px)')
  const [meta, setMeta] = useState(null)
  const [form, setForm] = useState(() => formOf(null))
  const [phase, setPhase] = useState('loading')
  const [started, setStarted] = useState(false)
  const [tab, setTab] = useState('configurar')
  const [guide, setGuide] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [saving, setSaving] = useState('')
  const [saveError, setSaveError] = useState('')
  const [nextMode, setNextMode] = useState(null)
  const [testing, setTesting] = useState(false)
  const [test, setTest] = useState(null)
  const [checking, setChecking] = useState(false)
  const [check, setCheck] = useState(null)
  const [showLpErrors, setShowLpErrors] = useState(false)
  const [lpProblem, setLpProblem] = useState('')
  const [savingLp, setSavingLp] = useState(false)
  const adsRef = useRef(null)
  const pixelRef = useRef(null)

  const load = useCallback(async () => {
    setPhase((p) => (p === 'ready' ? p : 'loading'))
    try {
      const { data } = await getMetaIntegration()
      const m = data.integration || null
      setMeta(m)
      setForm(formOf(m))
      setPhase('ready')
      if (m?.enabled && m.pixelId) initMetaPixel(m.pixelId)
    } catch {
      setPhase((p) => (p === 'ready' ? p : 'failed'))
      return
    }
    // Complemento buscado na Meta. Se falhar, a tela segue com o que já tem.
    getMetaIntegration({ enrich: true })
      .then(({ data }) => data.integration && setMeta((prev) => ({ ...(prev || {}), ...data.integration })))
      .catch(() => {})
  }, [])
  useEffect(() => {
    load()
  }, [load])

  const saved = formOf(meta)
  const dirty = mainKey(form) !== mainKey(saved)
  const set = (key) => (e) => {
    setSaveError('')
    setForm((f) => ({ ...f, [key]: e.target.value }))
  }

  /** Grava a conexão. `patch` troca só o que foi pedido; o modo de envio só vai quando a pessoa escolhe. */
  const save = async (source, patch = {}, done = 'Salvo.', key = 'main') => {
    setSaving(key)
    setSaveError('')
    const f = { ...source, ...patch }
    const wabaIds = digits(f.wabaIds)
    const payload = {
      pixelId: f.pixelId.trim(),
      wabaIds,
      facebookPageId: wabaIds[0] || null,
      enabled: f.enabled,
      sendQuotes: f.sendQuotes,
      sendPurchases: f.sendPurchases,
      testEventCode: f.testEventCode.trim() || null,
      adAccountId: f.adAccountId.trim() || null,
      adsEnabled: f.adsEnabled,
    }
    if (patch.sendMode) payload.sendMode = patch.sendMode
    if (f.accessToken.trim()) payload.accessToken = f.accessToken.trim()
    if (f.adsAccessToken.trim()) payload.adsAccessToken = f.adsAccessToken.trim()
    try {
      const { data } = await saveMetaIntegration(payload)
      const m = data.integration
      setMeta((prev) => ({ ...(prev || {}), ...m }))
      if (key === 'main') {
        const next = formOf(m)
        setForm((cur) => ({ ...next, lpDomains: cur.lpDomains, lpSellers: cur.lpSellers, lpRotatorMode: cur.lpRotatorMode, lpMessages: cur.lpMessages, lpGroupInviteUrl: cur.lpGroupInviteUrl }))
      }
      if (m?.pixelId) initMetaPixel(m.pixelId)
      toast.success(done)
      getMetaIntegration({ enrich: true })
        .then(({ data: d }) => d.integration && setMeta((prev) => ({ ...(prev || {}), ...d.integration })))
        .catch(() => {})
      return true
    } catch (err) {
      const text = errorText(err, 'Não deu para salvar. Tente de novo.')
      if (key === 'main') setSaveError(text)
      else toast.error(text)
      return false
    } finally {
      setSaving('')
    }
  }
  const saveMain = (done) => {
    if (form.pixelId.trim().length < 5) {
      setSaveError('Escreva o número do Pixel.')
      return false
    }
    if (!meta?.hasAccessToken && !form.accessToken.trim()) {
      setSaveError('Cole a chave da Meta.')
      return false
    }
    // As chaves de cima gravam na hora: vale o que está salvo, não o que o formulário tinha ao abrir.
    const { enabled, sendQuotes, sendPurchases } = saved
    return save(form, { enabled, sendQuotes, sendPurchases }, typeof done === 'string' ? done : 'Conexão salva.')
  }
  const flip = (key, on, done) => save(saved, { [key]: on }, done, key)

  const saveLp = async ({ mode }) => {
    setLpProblem('')
    const domains = domainsToPayload(form.lpDomains)
    if (!domains.length) return setLpProblem('Escreva pelo menos um endereço do site.')
    const payload = { allowedOrigins: domains }
    if (mode === 'group') {
      const invite = normalizeGroupInviteUrl(form.lpGroupInviteUrl)
      if (!/^https?:\/\/chat\.whatsapp\.com\/\S{8,}/i.test(invite)) return setLpProblem('Cole o convite do grupo (chat.whatsapp.com/…).')
      payload.lpGroupInviteUrl = invite
    } else {
      setShowLpErrors(true)
      if (validateSellers(form.lpSellers).length) return setLpProblem('Confira o WhatsApp dos vendedores.')
      if (validateMessages(form.lpMessages).length) return setLpProblem('Escreva pelo menos uma mensagem.')
      payload.lpSellers = sellersToPayload(form.lpSellers)
      payload.lpRotatorMode = form.lpRotatorMode || 'sequential'
      payload.lpMessages = messagesToPayload(form.lpMessages)
      payload.lpWhatsappMsg = payload.lpMessages[0]?.message || null
    }
    setSavingLp(true)
    try {
      const { data } = await saveMetaLpSettings(payload)
      const m = data.integration
      setMeta((prev) => ({ ...prev, ...m }))
      setForm((f) => ({
        ...f,
        lpDomains: parseDomainsFromIntegration(m),
        ...(mode === 'group'
          ? { lpGroupInviteUrl: m?.lpGroupInviteUrl ?? f.lpGroupInviteUrl }
          : { lpSellers: parseSellersFromIntegration(m), lpMessages: parseMessagesFromIntegration({ ...m, lpMessages: savedMessageRows(m) }) }),
      }))
      setShowLpErrors(false)
      toast.success('Página de vendas salva.')
    } catch (err) {
      const first = err?.response?.status === 400 && err?.response?.data?.error === 'NOT_CONFIGURED'
      setLpProblem(first ? 'Salve o Pixel e a chave em Configurar antes.' : errorText(err, 'Não deu para salvar. Tente de novo.'))
    } finally {
      setSavingLp(false)
    }
    return undefined
  }

  const runTest = async () => {
    setTesting(true)
    setTest(null)
    try {
      const { data } = await testMetaIntegration()
      const results = data.results || []
      const bad = results.filter((r) => !r.ok && !r.optional)
      setTest({ results, bad: bad.length > 0 || data.ok === false, detail: bad.map((r) => r.error).filter(Boolean).join(' ') || (data.ok === false ? data.message : '') })
      getMetaIntegration().then(({ data: d }) => d.integration && setMeta((prev) => ({ ...(prev || {}), ...d.integration }))).catch(() => {})
    } catch (err) {
      setTest({ results: [], bad: true, detail: errorText(err, 'A Meta não respondeu.') })
    } finally {
      setTesting(false)
    }
  }
  const runCheck = async () => {
    setChecking(true)
    setCheck(null)
    try {
      const token = form.accessToken.trim()
      const { data } = await validateMetaCtwa({
        wabaIds: form.wabaIds.map((id) => String(id || '').trim()).filter(Boolean),
        pixelId: form.pixelId.trim() || undefined,
        runBmProbe: true,
        ...(token ? { accessToken: token } : {}),
      })
      setCheck(data)
    } catch (err) {
      setCheck({ overall: 'fail', summary: errorText(err, 'A Meta não respondeu. Tente de novo.'), checks: [], nextSteps: [] })
    } finally {
      setChecking(false)
    }
  }
  const refresh = async () => {
    setRefreshing(true)
    try {
      const { data } = await getMetaIntegration({ enrich: true })
      if (data.integration) setMeta((prev) => ({ ...(prev || {}), ...data.integration }))
      await adsRef.current?.reload()
      toast.success('Dados atualizados.')
    } catch (err) {
      toast.error(errorText(err, 'Não deu para atualizar. Tente de novo.'))
    } finally {
      setRefreshing(false)
    }
  }

  const configured = Boolean(meta?.pixelId && meta?.hasAccessToken)
  const connected = Boolean(meta?.connected)
  const showSetup = configured || started
  const mode = meta?.sendMode || ''
  const pickMode = (e) => {
    if (e.target.value !== mode) setNextMode(e.target.value)
  }

  const situation = configured ? (
    <div className="space-y-3">
      <RowList>
        <Row
          lead={<Dot className={!connected ? 'bg-ink3' : meta.lastError ? 'bg-err' : 'bg-go'} />}
          title={connected ? 'Conectado à Meta' : 'Avisos desligados'}
          detail={
            <span title={fullDate(meta.lastEventAt)}>
              {meta.lastEventAt ? `Último aviso: ${eventLabel(meta.lastEventName)}, ${ago(meta.lastEventAt)}` : connected ? 'Nenhum aviso enviado ainda' : 'A Meta não recebe os seus contatos nem as vendas'}
            </span>
          }
        >
          <Toggle checked={saved.enabled} disabled={Boolean(saving)} onChange={(v) => flip('enabled', v, v ? 'Avisos ligados.' : 'Avisos desligados.')} ariaLabel="Avisar a Meta" />
        </Row>
        {phone ? <Row title="Chaves" detail={<>Pixel {meta.pixelId}<br />Chave {meta.accessTokenHint}{meta.adAccountId ? <><br />Anúncios {meta.adAccountId}</> : null}</>} /> : null}
      </RowList>
      {meta.lastError ? <Problem title={looksLikeKeyProblem(meta.lastError) ? 'A Meta recusou a chave. Gere outra e cole aqui.' : 'O último aviso não chegou à Meta.'} detail={meta.lastError} /> : null}
    </div>
  ) : null

  const notices = configured ? (
    <section>
      <SectionTitle>O que é avisado à Meta</SectionTitle>
      <RowList>
        <Row title="Contato novo" detail="Na primeira mensagem"><Always /></Row>
        <Row title="Contato qualificado" detail="Ao pôr a tag QUALIFICADO"><Always /></Row>
        <Row title="Orçamento" detail="Ao salvar o primeiro orçamento do contato"><Toggle checked={saved.sendQuotes} disabled={Boolean(saving)} onChange={(v) => flip('sendQuotes', v, v ? 'Orçamentos são avisados.' : 'Orçamentos não são mais avisados.')} ariaLabel="Avisar orçamento" /></Row>
        <Row title="Venda" detail="Ao registrar a venda, com o valor"><Toggle checked={saved.sendPurchases} disabled={Boolean(saving)} onChange={(v) => flip('sendPurchases', v, v ? 'Vendas são avisadas.' : 'Vendas não são mais avisadas.')} ariaLabel="Avisar venda" /></Row>
      </RowList>
    </section>
  ) : null

  const saveBar = (label = 'Salvar') => (
    <div className="flex flex-wrap items-center gap-3">
      <Button loading={saving === 'main'} disabled={!dirty} onClick={() => saveMain()}>{saving === 'main' ? 'Salvando' : label}</Button>
      {dirty ? <Button variant="ghost" disabled={Boolean(saving)} onClick={() => { setSaveError(''); setForm((f) => ({ ...saved, lpDomains: f.lpDomains, lpSellers: f.lpSellers, lpRotatorMode: f.lpRotatorMode, lpMessages: f.lpMessages, lpGroupInviteUrl: f.lpGroupInviteUrl })) }}>Descartar</Button> : null}
      {saveError ? <p role="alert" className="text-sm text-err">{saveError}</p> : dirty ? <p role="status" className="text-sm text-ink2">Você tem mudanças sem salvar.</p> : null}
    </div>
  )

  const setup = (
    <div className="max-w-[640px]">
      <Step n={1} title="Pixel e chave" hint={<a href={EVENTS_MANAGER} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium text-go hover:underline max-lg:min-h-11">Abrir o Gerenciador de Eventos<ExternalLink size={14} aria-hidden /></a>}>
        <div ref={pixelRef}><Input label="Número do Pixel" inputMode="numeric" placeholder="123456789012345" value={form.pixelId} onChange={set('pixelId')} autoComplete="off" /></div>
        <Input
          label="Chave da Meta"
          type="password"
          autoComplete="off"
          placeholder={meta?.hasAccessToken ? `Salva, ${meta.accessTokenHint}. Deixe vazio para manter` : 'Cole a chave gerada no Gerenciador de Eventos'}
          value={form.accessToken}
          onChange={set('accessToken')}
        />
      </Step>
      <Step n={2} title="Anúncio que abre o WhatsApp" hint="Só para anúncio que abre a conversa direto. Em Contas do WhatsApp, na Meta, copie o ID da conta. Não é o da Página nem o do Pixel.">
        <div className="space-y-2">
          {form.wabaIds.map((id, i) => (
            <div key={i} className="flex items-end gap-1">
              <Input
                label={i === 0 ? 'Conta do WhatsApp (ID)' : undefined}
                aria-label={`Conta do WhatsApp ${i + 1}`}
                inputMode="numeric"
                placeholder="538521692670287"
                value={id}
                autoComplete="off"
                onChange={(e) => {
                  setCheck(null)
                  setForm((f) => ({ ...f, wabaIds: f.wabaIds.map((x, j) => (j === i ? e.target.value : x)) }))
                }}
              />
              {form.wabaIds.length > 1 ? <IconButton icon={Trash2} label={`Tirar conta ${i + 1}`} onClick={() => { setCheck(null); setForm((f) => ({ ...f, wabaIds: f.wabaIds.filter((_, j) => j !== i) })) }} /> : null}
            </div>
          ))}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" loading={checking} disabled={!digits(form.wabaIds).length} onClick={runCheck}>{checking ? 'Conferindo' : 'Conferir conta'}</Button>
          <Button variant="ghost" onClick={() => setForm((f) => ({ ...f, wabaIds: [...f.wabaIds, ''] }))}><Plus size={18} strokeWidth={1.6} aria-hidden /> Outra conta</Button>
        </div>
        {check ? (
          <div role="status" className="rounded-xl border border-line bg-s1 px-4 py-3">
            <p className="font-semibold">{check.readyForMessagingCampaigns || check.overall === 'ok' ? 'Pronta para campanha de mensagem' : check.overall === 'warn' ? 'Falta pouco para a campanha de mensagem' : 'Esta conta ainda não serve para campanha de mensagem'}</p>
            {check.summary ? <p className="mt-0.5 text-sm text-ink2">{check.summary}</p> : null}
            {check.checks?.length ? <ul className="mt-2 divide-y divide-line">{check.checks.map((c) => <CheckLine key={c.id} state={c.status} title={c.label}>{c.detail}</CheckLine>)}</ul> : null}
            {check.nextSteps?.length ? <><p className="mt-3 text-sm font-semibold">O que fazer</p><ol className="mt-1 list-decimal space-y-1 pl-5 text-sm text-ink2">{check.nextSteps.map((s) => <li key={s}>{s}</li>)}</ol></> : null}
          </div>
        ) : null}
        {saveBar(configured ? 'Salvar' : 'Conectar')}
      </Step>
      <Step n={3} title="Testar" hint="Manda avisos de mentira para a Meta. Eles não contam nas campanhas se houver código de teste em Avançado.">
        <Button variant="secondary" loading={testing} disabled={!meta?.hasAccessToken || dirty} onClick={runTest}>{testing ? 'Enviando' : 'Enviar teste'}</Button>
        {dirty && meta?.hasAccessToken ? <p className="text-sm text-ink2">Salve antes de testar.</p> : null}
        {test?.bad ? <Problem title={looksLikeKeyProblem(test.detail) ? 'A Meta recusou a chave. Gere outra e cole aqui.' : 'A Meta não aceitou todos os avisos.'} detail={test.detail} /> : null}
        {test?.results.length ? (
          <div>
            {!test.bad ? <p role="status" className="flex items-center gap-2 text-sm font-semibold"><Check size={18} className="text-go" aria-hidden /> A Meta recebeu o teste.</p> : null}
            <ul className="mt-1 divide-y divide-line">
              {test.results.map((r) => <CheckLine key={r.name} state={r.ok ? 'ok' : r.optional ? 'skip' : 'fail'} title={eventLabel(r.name)}>{r.ok ? null : [r.optional ? 'Opcional.' : '', r.error].filter(Boolean).join(' ')}</CheckLine>)}
            </ul>
          </div>
        ) : null}
      </Step>
      <Fold title="Avançado" hint="Modo de envio, código de teste e conjunto de dados">
        <div className="space-y-5">
          {configured ? (
            <div>
              <Select label="Modo de envio" value={mode} onChange={pickMode} disabled={Boolean(saving)}>
                {mode ? null : <option value="">Padrão</option>}
                {Object.entries(SEND_MODES).map(([id, [label]]) => <option key={id} value={id}>{label}</option>)}
              </Select>
              {SEND_MODES[mode] ? <p className="mt-1.5 text-sm text-ink2">{SEND_MODES[mode][1]}</p> : null}
            </div>
          ) : null}
          <div>
            <Input label="Código de teste" placeholder="TEST12345" value={form.testEventCode} onChange={set('testEventCode')} autoComplete="off" />
            <p className="mt-1.5 text-sm text-ink2">Vale só para o botão Enviar teste. No Gerenciador de Eventos: Testar eventos, canal Offline.</p>
          </div>
          {configured ? (
            <div className="text-sm">
              <p className="font-semibold">Conjunto de dados do WhatsApp</p>
              <p className="mt-0.5 break-words text-ink2">{meta.wabaDatasetId || meta.wabaDatasetError || 'Ainda não encontrado. Salve a conta do WhatsApp e a chave.'}</p>
            </div>
          ) : null}
          {dirty ? saveBar(configured ? 'Salvar' : 'Conectar') : null}
        </div>
      </Fold>
    </div>
  )

  let body
  if (phase === 'failed') body = <ErrorState onRetry={load} />
  else if (phase === 'loading') body = <ListSkeleton rows={6} avatar={false} />
  else if (!showSetup) {
    body = (
      <EmptyState title="Conecte a Meta para saber quais anúncios trazem vendas." action={<Button onClick={() => { setStarted(true); window.setTimeout(() => pixelRef.current?.querySelector('input')?.focus(), 50) }}>Conectar</Button>}>
        Você vai precisar do Pixel e de uma chave do Gerenciador de Eventos.
      </EmptyState>
    )
  } else {
    const hideSetup = phone && !started
    body = (
      <div className="space-y-9">
        {configured ? <div className="max-w-[760px] space-y-9">{situation}{notices}</div> : null}
        {hideSetup ? (
          <div>
            <p className="text-[15px] text-ink2">Para configurar, prefira o computador.</p>
            <Button variant="ghost" className="-ml-3.5 mt-1" onClick={() => setStarted(true)}>Configurar mesmo assim</Button>
          </div>
        ) : (
          <section>
            {configured ? (
              <Tabs
                label="Partes de Anúncios"
                tabs={[{ id: 'configurar', label: 'Configurar' }, { id: 'conta', label: 'Conta de anúncios' }, { id: 'pagina', label: 'Página de vendas' }]}
                active={tab}
                onChange={setTab}
                className="mb-3"
              />
            ) : null}
            {!configured || tab === 'configurar' ? setup : null}
            {configured && tab === 'conta' ? (
              <>
                <MetaAdsPanel ref={adsRef} form={form} setForm={setForm} meta={meta} onSave={saveMain} saving={saving === 'main'} />
                {dirty || saveError ? <div className="mt-6">{saveBar()}</div> : null}
              </>
            ) : null}
            {configured && tab === 'pagina' ? (
              <MetaLpAttributionPanel form={form} setForm={setForm} meta={meta} showSellerErrors={showLpErrors} problem={lpProblem} onSaveLp={saveLp} savingLp={savingLp} />
            ) : null}
          </section>
        )}
      </div>
    )
  }

  return (
    <Page
      title="Anúncios"
      actions={
        <Menu
          items={[
            { label: 'Como configurar', icon: BookOpen, onSelect: () => setGuide(true) },
            configured && { label: 'Atualizar dados', icon: RefreshCw, disabled: refreshing, onSelect: refresh },
            { label: 'Gerenciador de Eventos', icon: ExternalLink, onSelect: () => window.open(EVENTS_MANAGER, '_blank', 'noopener') },
          ]}
        />
      }
    >
      {body}
      <MetaIntegrationGuide
        isOpen={guide}
        onClose={() => setGuide(false)}
        pixelId={form.pixelId || meta?.pixelId}
        wabaId={digits(form.wabaIds)[0] || meta?.facebookPageId}
        wabaDatasetId={meta?.wabaDatasetId}
        wabaDatasetError={meta?.wabaDatasetError}
      />
      <ConfirmModal
        isOpen={Boolean(nextMode)}
        onClose={() => !saving && setNextMode(null)}
        onConfirm={async () => {
          await save(saved, { sendMode: nextMode }, 'Modo de envio trocado.', 'mode')
          setNextMode(null)
        }}
        loading={saving === 'mode'}
        variant="primary"
        title="Trocar o modo de envio?"
        message={<>Muda como a Meta conta suas conversões. Campanhas ativas podem perder o histórico.<span className="mt-2 block">De <b className="font-semibold text-ink">{SEND_MODES[mode]?.[0] || 'Padrão'}</b> para <b className="font-semibold text-ink">{SEND_MODES[nextMode]?.[0]}</b>.</span></>}
        confirmLabel="Trocar"
        loadingLabel="Trocando"
      />
    </Page>
  )
}

function Always() {
  return <span className="inline-flex items-center gap-1.5 text-sm text-ink2"><Check size={16} strokeWidth={1.8} className="text-go" aria-hidden /> Sempre</span>
}
