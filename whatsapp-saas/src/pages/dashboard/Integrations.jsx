import { lazy, Suspense, useCallback, useEffect, useState } from 'react'
import { Megaphone, Loader2, CheckCircle2, AlertCircle, ExternalLink, Plus, Trash2 } from 'lucide-react'
import { Card } from '../../components/common/Card.jsx'
import { Button } from '../../components/common/Button.jsx'
import { Input } from '../../components/common/Input.jsx'
import { Badge } from '../../components/common/Badge.jsx'
import { Toggle } from '../../components/common/Toggle.jsx'
import { useToast } from '../../contexts/ToastContext.jsx'
import {
  getMetaIntegration,
  saveMetaIntegration,
  saveMetaLpSettings,
  testMetaIntegration,
  validateMetaCtwa,
} from '../../services/api.js'
import { initMetaPixel } from '../../lib/metaPixel.js'
import { MetaLpAttributionPanel } from '../../components/integrations/MetaLpAttributionPanel.jsx'
import {
  parseSellersFromIntegration,
  sellersToPayload,
  validateSellers,
  parseDomainsFromIntegration,
  domainsToPayload,
  parseMessagesFromIntegration,
  messagesToPayload,
  validateMessages,
  newDomainRow,
  newMessageRow,
} from '../../lib/lpSellers.js'
import { normalizeGroupInviteUrl } from '../../lib/buildMetaLpPrompt.js'

const UtmUrlGenerator = lazy(() =>
  import('../../components/integrations/UtmUrlGenerator.jsx').then((m) => ({ default: m.UtmUrlGenerator })),
)
const MetaAdsPanel = lazy(() =>
  import('../../components/integrations/MetaAdsPanel.jsx').then((m) => ({ default: m.MetaAdsPanel })),
)
const MetaIntegrationGuide = lazy(() =>
  import('../../components/integrations/MetaIntegrationGuide.jsx').then((m) => ({
    default: m.MetaIntegrationGuide,
  })),
)

function formatWhen(iso) {
  if (!iso) return '—'
  return new Date(iso).toLocaleString('pt-BR', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function applyIntegrationToForm(integration) {
  const wabaIds =
    Array.isArray(integration.wabaIds) && integration.wabaIds.length
      ? integration.wabaIds.map(String)
      : integration.facebookPageId
        ? [String(integration.facebookPageId)]
        : ['']
  return {
    pixelId: integration.pixelId || '',
    wabaIds: wabaIds.length ? wabaIds : [''],
    accessToken: '',
    sendMode: integration.sendMode || 'pixel_site',
    enabled: integration.enabled !== false,
    sendQuotes: integration.sendQuotes !== false,
    sendPurchases: integration.sendPurchases !== false,
    testEventCode: integration.testEventCode || '',
    adAccountId: integration.adAccountId || '',
    adsAccessToken: '',
    adsEnabled: integration.adsEnabled === true,
    lpDomains: parseDomainsFromIntegration(integration),
    lpSellers: parseSellersFromIntegration(integration),
    lpRotatorMode: integration.lpRotatorMode || 'sequential',
    lpMessages: parseMessagesFromIntegration(integration),
    lpGroupInviteUrl: integration.lpGroupInviteUrl || '',
  }
}

function PanelFallback() {
  return (
    <div className="flex items-center justify-center rounded-xl border border-brand-800 bg-brand-950/20 py-8">
      <Loader2 className="h-5 w-5 animate-spin text-stone-500" />
    </div>
  )
}

export function Integrations() {
  const { success: toastSuccess, error: toastError } = useToast()
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [testResults, setTestResults] = useState(null)
  const [validatingCtwa, setValidatingCtwa] = useState(false)
  const [ctwaValidation, setCtwaValidation] = useState(null)
  const [form, setForm] = useState({
    pixelId: '',
    wabaIds: [''],
    accessToken: '',
    sendMode: 'pixel_site',
    enabled: true,
    sendQuotes: true,
    sendPurchases: true,
    testEventCode: '',
    adAccountId: '',
    adsAccessToken: '',
    adsEnabled: false,
    lpDomains: [newDomainRow(0)],
    lpSellers: [{ id: '1', label: '', phone: '' }],
    lpRotatorMode: 'sequential',
    lpMessages: [newMessageRow(0, { message: 'Olá! Vim pelo site e quero mais informações.' })],
    lpGroupInviteUrl: '',
  })
  const [meta, setMeta] = useState(null)
  const [showSellerErrors, setShowSellerErrors] = useState(false)
  const [savingLp, setSavingLp] = useState(false)

  const applyIntegration = useCallback((integration, { resetSecrets = true } = {}) => {
    setMeta(integration)
    if (!integration) return
    setForm((prev) => {
      const next = applyIntegrationToForm(integration)
      if (!resetSecrets) {
        next.accessToken = prev.accessToken
        next.adsAccessToken = prev.adsAccessToken
      }
      return next
    })
    if (integration.enabled && integration.pixelId) {
      initMetaPixel(integration.pixelId)
    }
  }, [])

  const load = useCallback(
    async ({ silent = false, enrich = false } = {}) => {
      if (!silent) setLoading(true)
      try {
        const { data } = await getMetaIntegration({ enrich })
        const integration = data.integration
        if (enrich && integration) {
          setMeta((prev) => ({ ...(prev || {}), ...integration }))
        } else {
          applyIntegration(integration)
        }
      } catch (err) {
        if (!silent) toastError(err?.response?.data?.message || 'Falha ao carregar integração.')
      } finally {
        if (!silent) setLoading(false)
      }
    },
    [applyIntegration, toastError],
  )

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      setLoading(true)
      try {
        const { data } = await getMetaIntegration()
        if (cancelled) return
        applyIntegration(data.integration)
      } catch (err) {
        if (!cancelled) toastError(err?.response?.data?.message || 'Falha ao carregar integração.')
      } finally {
        if (!cancelled) setLoading(false)
      }
      if (cancelled) return
      try {
        const { data } = await getMetaIntegration({ enrich: true })
        if (cancelled || !data.integration) return
        setMeta((prev) => ({ ...(prev || {}), ...data.integration }))
      } catch {
        // enrich opcional — falha silenciosa
      }
    })()
    return () => {
      cancelled = true
    }
  }, [applyIntegration, toastError])

  const handleSave = async () => {
    setSaving(true)
    try {
      const wabaIds = (form.wabaIds || [])
        .map((id) => String(id || '').replace(/\D/g, '').trim())
        .filter(Boolean)
      const payload = {
        pixelId: form.pixelId.trim(),
        wabaIds,
        facebookPageId: wabaIds[0] || null,
        sendMode: form.sendMode || 'pixel_site',
        enabled: form.enabled,
        sendQuotes: form.sendQuotes,
        sendPurchases: form.sendPurchases,
        testEventCode: form.testEventCode.trim() || null,
        adAccountId: form.adAccountId.trim() || null,
        adsEnabled: form.adsEnabled,
      }
      if (form.accessToken.trim()) {
        payload.accessToken = form.accessToken.trim()
      }
      if (form.adsAccessToken.trim()) {
        payload.adsAccessToken = form.adsAccessToken.trim()
      }
      const { data } = await saveMetaIntegration(payload)
      const integration = data.integration
      setMeta(integration)
      setForm((f) => ({
        ...f,
        accessToken: '',
        adsAccessToken: '',
      }))
      if (integration?.pixelId) initMetaPixel(integration.pixelId)
      toastSuccess('Integração Meta salva.')
      load({ silent: true, enrich: true })
    } catch (err) {
      toastError(err?.response?.data?.message || 'Falha ao salvar integração.')
    } finally {
      setSaving(false)
    }
  }

  const handleSaveLp = async ({ mode = 'x1' } = {}) => {
    const domains = domainsToPayload(form.lpDomains || [])
    if (!domains.length) {
      toastError('Informe ao menos um domínio da landing page.')
      return
    }

    const payload = { allowedOrigins: domains }

    if (mode === 'group') {
      const invite = normalizeGroupInviteUrl(form.lpGroupInviteUrl)
      if (!invite) {
        toastError('Cole o link de convite do grupo (chat.whatsapp.com/…).')
        return
      }
      payload.lpGroupInviteUrl = invite
    }

    if (mode === 'x1') {
      setShowSellerErrors(true)
      const sellerErrors = validateSellers(form.lpSellers || [])
      if (sellerErrors.length) {
        toastError(sellerErrors[0])
        return
      }
      const messageErrors = validateMessages(form.lpMessages || [])
      if (messageErrors.length) {
        toastError(messageErrors[0])
        return
      }
      const messages = messagesToPayload(form.lpMessages || [])
      payload.lpSellers = sellersToPayload(form.lpSellers || [])
      payload.lpRotatorMode = form.lpRotatorMode || 'sequential'
      payload.lpMessages = messages
      payload.lpWhatsappMsg = messages[0]?.message || null
    }

    setSavingLp(true)
    try {
      const { data } = await saveMetaLpSettings(payload)
      const integration = data.integration
      setMeta((prev) => ({ ...prev, ...integration }))
      setForm((f) => ({
        ...f,
        lpDomains: parseDomainsFromIntegration(integration),
        lpSellers: parseSellersFromIntegration(integration),
        lpRotatorMode: integration?.lpRotatorMode || 'sequential',
        lpMessages: parseMessagesFromIntegration(integration),
        lpGroupInviteUrl: integration?.lpGroupInviteUrl ?? f.lpGroupInviteUrl ?? '',
      }))
      setShowSellerErrors(false)
      toastSuccess(
        mode === 'group'
          ? 'Domínios e link do grupo salvos.'
          : `${payload.lpSellers.length} vendedor(es), ${domains.length} domínio(s) e ${payload.lpMessages.length} mensagem(ns) salvos.`,
      )
    } catch (err) {
      const status = err?.response?.status
      const code = err?.response?.data?.error
      const msg = err?.response?.data?.message
      if (status === 400 && code === 'NOT_CONFIGURED') {
        toastError(msg || 'Salve o Pixel e o token da Meta antes de configurar a landing page.')
      } else {
        toastError(msg || 'Falha ao salvar landing page.')
      }
    } finally {
      setSavingLp(false)
    }
  }

  const handleTest = async () => {
    setTesting(true)
    setTestResults(null)
    try {
      const { data } = await testMetaIntegration()
      setTestResults(data.results || [])
      toastSuccess(data.message || 'Eventos de teste enviados.')
      await load({ silent: true })
    } catch (err) {
      toastError(err?.response?.data?.message || 'Falha ao testar integração.')
    } finally {
      setTesting(false)
    }
  }

  const handleValidateCtwa = async () => {
    setValidatingCtwa(true)
    try {
      const wabaIds = (form.wabaIds || []).map((id) => String(id || '').trim()).filter(Boolean)
      const payload = {
        wabaIds,
        pixelId: form.pixelId.trim() || undefined,
        runBmProbe: true,
      }
      if (form.accessToken.trim()) payload.accessToken = form.accessToken.trim()
      const { data } = await validateMetaCtwa(payload)
      setCtwaValidation(data)
      if (data.readyForMessagingCampaigns) {
        toastSuccess(data.summary || 'WABA/CTWA válidos.')
      } else if (data.overall === 'warn') {
        toastError(data.summary || 'CTWA parcial — veja os checks.')
      } else {
        toastError(data.summary || 'WABA/token inválidos para campanha de mensagem.')
      }
    } catch (err) {
      setCtwaValidation(null)
      toastError(err?.response?.data?.message || 'Falha ao validar WABA/CTWA.')
    } finally {
      setValidatingCtwa(false)
    }
  }

  if (loading) {
    return (
      <div className="flex justify-center py-16">
        <Loader2 className="h-8 w-8 animate-spin text-accent-400" />
      </div>
    )
  }

  const connected = Boolean(meta?.connected)

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <h2 className="text-xl font-semibold text-stone-50 font-heading">Integrações</h2>
        <p className="mt-2 text-sm text-stone-400 max-w-2xl">
          Conecte o <strong className="text-stone-300">Meta Pixel</strong> e o{' '}
          <strong className="text-stone-300">Google Tag Manager</strong> para rastrear a landing page e enviar o funil
          WhatsApp via API de Conversões.
        </p>
      </div>

      <Card>
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-brand-800 pb-4">
          <div className="flex items-start gap-3">
            <div className="rounded-xl bg-[#1877F2]/15 p-2.5 text-[#4d9fff]">
              <Megaphone className="h-6 w-6" />
            </div>
            <div>
              <h3 className="text-lg font-semibold text-stone-50">Meta (Facebook)</h3>
              <p className="mt-1 text-sm text-stone-500">
                API de Conversões — LP e CTWA no Pixel: ConversationStarted / LeadQualified / Quote / Purchase. Campanha
                de mensagem com dataset WABA (quando validado) usa LeadSubmitted / QualifiedLead.
              </p>
              <Badge variant={connected ? 'success' : 'muted'} className="mt-2">
                {connected ? 'Conectado' : 'Não configurado'}
              </Badge>
            </div>
          </div>
          <a
            href="https://business.facebook.com/events_manager"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-xs text-accent-400 hover:text-accent-300"
          >
            Gerenciador de Eventos <ExternalLink className="h-3.5 w-3.5" />
          </a>
        </div>

        <div className="mt-5 space-y-4">
          <Input
            label="ID do Pixel"
            placeholder="Ex.: 123456789012345"
            value={form.pixelId}
            onChange={(e) => setForm((f) => ({ ...f, pixelId: e.target.value }))}
          />

          <div className="space-y-2">
            <label className="block text-sm font-medium text-stone-300">Modo de envio (CAPI)</label>
            <select
              className="w-full rounded-lg border border-brand-800 bg-brand-950/60 px-3 py-2.5 text-sm text-stone-100"
              value={form.sendMode || 'pixel_site'}
              onChange={(e) => setForm((f) => ({ ...f, sendMode: e.target.value }))}
            >
              <option value="pixel_site">Pixel do site — LP e CTWA no Pixel (clássico)</option>
              <option value="dataset_whatsapp">Dataset WhatsApp — tudo via WABA (business_messaging)</option>
              <option value="automatico_por_origem">
                Automático por origem — CTWA→WABA; LP/orgânico→Pixel
              </option>
            </select>
            <p className="text-xs text-stone-500">
              {form.sendMode === 'dataset_whatsapp'
                ? 'Todos os eventos vão ao dataset do WABA com nomes oficiais (LeadSubmitted/QualifiedLead).'
                : form.sendMode === 'automatico_por_origem'
                  ? 'Lead com ctwa_clid usa dataset WABA; lead de LP (fbc/fbp) ou orgânico usa o Pixel.'
                  : 'Comportamento clássico: tudo no Pixel (website com cookies da LP, system_generated no CTWA/orgânico).'}
            </p>
          </div>

          <div className="space-y-3 rounded-xl border border-[#25D366]/30 bg-[#25D366]/5 p-4">
            <div>
              <p className="text-sm font-medium text-stone-200">Anúncios Click-to-WhatsApp (CTWA)</p>
              <p className="mt-1 text-xs text-stone-500">
                Obrigatório para leads que vieram de anúncio direto no WhatsApp. Campanhas LP → WhatsApp não precisam.
              </p>
            </div>
            <div className="space-y-2">
              <p className="text-xs font-medium text-stone-400">IDs da conta WhatsApp Business (WABA)</p>
              {(form.wabaIds || ['']).map((wabaId, index) => (
                <div key={`waba-${index}`} className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <Input
                      placeholder="Ex.: 538521692670287"
                      value={wabaId}
                      onChange={(e) =>
                        setForm((f) => {
                          const next = [...(f.wabaIds || [''])]
                          next[index] = e.target.value
                          return { ...f, wabaIds: next }
                        })
                      }
                    />
                  </div>
                  {(form.wabaIds || []).length > 1 ? (
                    <button
                      type="button"
                      aria-label="Remover WABA"
                      className="mt-1 inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-brand-800 bg-brand-950/40 text-stone-400 hover:border-red-500/40 hover:text-red-400"
                      onClick={() =>
                        setForm((f) => {
                          const next = (f.wabaIds || ['']).filter((_, i) => i !== index)
                          return { ...f, wabaIds: next.length ? next : [''] }
                        })
                      }
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  ) : null}
                </div>
              ))}
              <button
                type="button"
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#25D366]/40 bg-[#25D366]/10 px-3 py-2 text-xs font-medium text-[#25D366] hover:bg-[#25D366]/20"
                onClick={() =>
                  setForm((f) => ({
                    ...f,
                    wabaIds: [...(f.wabaIds || ['']), ''],
                  }))
                }
              >
                <Plus className="h-3.5 w-3.5" />
                Adicionar outro WABA
              </button>
            </div>
            <p className="text-xs text-stone-500">
              Meta Business Suite → <strong className="text-stone-400">Contas do WhatsApp</strong> → Configurações →{' '}
              <strong className="text-stone-400">ID da conta</strong>. Não use ID da Página nem do Pixel. Se a conta de
              anúncios tiver vários números, adicione um WABA por WhatsApp.
            </p>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <Button
                type="button"
                variant="secondary"
                onClick={handleValidateCtwa}
                disabled={validatingCtwa || (!(form.wabaIds || []).some((id) => String(id || '').trim()) && !meta?.hasAccessToken)}
              >
                {validatingCtwa ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Validar WABA / CTWA'}
              </Button>
              <span className="text-[11px] text-stone-500">
                Confere se o ID é WABA de verdade, se o token tem permissão e se o dataset WhatsApp existe.
              </span>
            </div>
            {ctwaValidation ? (
              <div
                className={`space-y-2 rounded-lg border px-3 py-2.5 text-xs ${
                  ctwaValidation.overall === 'ok'
                    ? 'border-emerald-800/50 bg-emerald-950/20'
                    : ctwaValidation.overall === 'warn'
                      ? 'border-amber-800/50 bg-amber-950/20'
                      : 'border-red-800/50 bg-red-950/20'
                }`}
              >
                <p
                  className={
                    ctwaValidation.overall === 'ok'
                      ? 'font-medium text-emerald-300'
                      : ctwaValidation.overall === 'warn'
                        ? 'font-medium text-amber-200'
                        : 'font-medium text-red-300'
                  }
                >
                  {ctwaValidation.overall === 'ok'
                    ? 'Pronto para campanha de mensagem'
                    : ctwaValidation.overall === 'warn'
                      ? 'Parcial — Pixel pode receber, campanha de mensagem ainda não'
                      : 'Inválido para campanha de mensagem'}
                </p>
                <p className="text-stone-400">{ctwaValidation.summary}</p>
                <ul className="space-y-1.5 pt-1">
                  {(ctwaValidation.checks || []).map((c) => (
                    <li key={c.id} className="flex items-start gap-2 text-stone-500">
                      {c.status === 'ok' ? (
                        <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
                      ) : c.status === 'warn' ? (
                        <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                      ) : (
                        <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-400" />
                      )}
                      <span>
                        <span className="text-stone-300">{c.label}</span>
                        {c.detail ? <span className="block text-[11px] text-stone-500">{c.detail}</span> : null}
                      </span>
                    </li>
                  ))}
                </ul>
                {(ctwaValidation.nextSteps || []).length > 0 ? (
                  <div className="pt-1">
                    <p className="font-medium text-stone-400">Próximos passos</p>
                    <ol className="mt-1 list-inside list-decimal space-y-1 text-stone-500">
                      {ctwaValidation.nextSteps.map((step) => (
                        <li key={step}>{step}</li>
                      ))}
                    </ol>
                  </div>
                ) : null}
              </div>
            ) : (form.wabaIds || []).some((id) => String(id || '').trim()) ? (
              <p className="text-xs text-stone-500">
                WABA preenchido:{' '}
                <code className="text-stone-400">
                  {(form.wabaIds || []).map((id) => String(id || '').trim()).filter(Boolean).join(', ')}
                </code>
                . Clique em <strong className="text-stone-400">Validar WABA / CTWA</strong> para confirmar se a Meta
                aceita este ID (evita gravar ID errado).
              </p>
            ) : (
              <p className="text-xs text-stone-500">
                Para anúncio WhatsApp direto / campanha de mensagem, informe o ID da conta (WABA) e valide antes de
                confiar nas colunas do Ads.
              </p>
            )}
          </div>
          <Input
            label="Token da API de Conversões"
            type="password"
            placeholder={
              meta?.hasAccessToken
                ? `Salvo (${meta.accessTokenHint}) — deixe vazio para manter`
                : 'Cole o token gerado no Events Manager'
            }
            value={form.accessToken}
            onChange={(e) => setForm((f) => ({ ...f, accessToken: e.target.value }))}
          />
          <Input
            label="Código de teste (opcional)"
            placeholder="TEST12345 — ex.: TEST20643"
            value={form.testEventCode}
            onChange={(e) => setForm((f) => ({ ...f, testEventCode: e.target.value }))}
          />
          <p className="-mt-2 text-xs text-stone-500">
            Só para o botão &quot;Enviar eventos de teste&quot;. Ações reais vão para produção (sem código). No Events
            Manager → <strong className="text-stone-400">Testar eventos</strong> → canal{' '}
            <strong className="text-stone-400">Offline</strong> → use o <strong className="text-stone-400">mesmo</strong>{' '}
            código. Contagens do funil: aba <strong className="text-stone-400">Visão geral</strong>.
          </p>

          <div className="space-y-3 rounded-xl border border-brand-800 bg-brand-950/40 p-4">
            <Toggle checked={form.enabled} onChange={(v) => setForm((f) => ({ ...f, enabled: v }))} label="Integração ativa" />
            <Toggle
              checked={form.sendQuotes}
              onChange={(v) => setForm((f) => ({ ...f, sendQuotes: v }))}
              label='Enviar evento "Quote" ao salvar orçamento (1x por contato)'
            />
            <Toggle
              checked={form.sendPurchases}
              onChange={(v) => setForm((f) => ({ ...f, sendPurchases: v }))}
              label='Enviar evento "Purchase" ao confirmar compra'
            />
          </div>

          {meta?.lastEventAt && (
            <div className="flex items-start gap-2 rounded-xl border border-brand-800 bg-brand-900/40 px-3 py-2.5 text-sm">
              {meta.lastError ? (
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
              ) : (
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
              )}
              <div>
                <p className="text-stone-300">
                  Último envio: <span className="text-stone-100">{meta.lastEventName || '—'}</span> ·{' '}
                  {formatWhen(meta.lastEventAt)}
                </p>
                {meta.lastError ? <p className="mt-1 text-xs text-red-300">{meta.lastError}</p> : null}
              </div>
            </div>
          )}

          <div className="rounded-xl border border-brand-800 bg-brand-950/30 px-4 py-3 text-xs text-stone-500">
            <p className="font-medium text-stone-400">Eventos enviados automaticamente</p>
            <ul className="mt-2 list-inside list-disc space-y-1">
              <li>
                <strong className="text-stone-400">1ª mensagem</strong> —{' '}
                <strong className="text-stone-300">ConversationStarted</strong> (Pixel). Com dataset WABA validado:{' '}
                LeadSubmitted.
              </li>
              <li>
                <strong className="text-stone-400">QUALIFICADO</strong> —{' '}
                <strong className="text-stone-300">LeadQualified</strong> (Pixel). Com dataset WABA: QualifiedLead.
              </li>
              <li>
                <strong className="text-stone-400">Orçamento</strong> — Quote (Pixel) / InitiateCheckout (dataset WABA)
              </li>
              <li>
                <strong className="text-stone-400">Purchase</strong> — compra confirmada (se toggle ativo)
              </li>
            </ul>
            <p className="mt-2">
              Campanha de <strong className="text-stone-400">mensagem WhatsApp</strong>: valide o WABA acima. Sem dataset
              WhatsApp verde, o Pixel pode aceitar o evento e a coluna da campanha ainda não computar.
            </p>
          </div>

          {testResults?.length > 0 && (
            <div className="rounded-xl border border-brand-800 bg-brand-950/40 px-4 py-3 text-xs">
              <p className="font-medium text-stone-400">Último teste de eventos</p>
              <ul className="mt-2 space-y-1">
                {testResults.map((r) => (
                  <li key={r.name} className="flex items-center gap-2 text-stone-500">
                    {r.ok ? (
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                    ) : r.optional ? (
                      <AlertCircle className="h-3.5 w-3.5 shrink-0 text-stone-500" />
                    ) : (
                      <AlertCircle className="h-3.5 w-3.5 shrink-0 text-red-400" />
                    )}
                    <span className={r.ok ? 'text-stone-300' : r.optional ? 'text-stone-500' : 'text-red-300'}>
                      {r.name}
                      {r.optional && !r.ok ? ' (opcional — pixel ok)' : ''}
                      {r.ok && r.eventsReceived != null ? ` (${r.eventsReceived} recebido)` : ''}
                      {!r.ok && r.error ? ` — ${r.error}` : ''}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="flex flex-wrap gap-2 pt-2">
            <Button onClick={handleSave} disabled={saving || !form.pixelId.trim()}>
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Salvar integração'}
            </Button>
            <Button variant="secondary" onClick={handleTest} disabled={testing || !meta?.hasAccessToken}>
              {testing ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Enviar eventos de teste'}
            </Button>
          </div>

          <MetaLpAttributionPanel
            form={form}
            setForm={setForm}
            meta={meta}
            showSellerErrors={showSellerErrors}
            onSaveLp={handleSaveLp}
            savingLp={savingLp}
          />

          <Suspense fallback={<PanelFallback />}>
            <UtmUrlGenerator />
          </Suspense>

          <Suspense fallback={<PanelFallback />}>
            <MetaAdsPanel
              form={form}
              setForm={setForm}
              meta={meta}
              onConfirmAccount={handleSave}
              confirming={saving}
            />
          </Suspense>

          <Suspense fallback={<PanelFallback />}>
            <MetaIntegrationGuide
              pixelId={form.pixelId || meta?.pixelId}
              wabaId={(form.wabaIds || []).map((id) => String(id || '').trim()).filter(Boolean)[0] || meta?.facebookPageId}
              wabaDatasetId={meta?.wabaDatasetId}
              wabaDatasetError={meta?.wabaDatasetError}
            />
          </Suspense>
        </div>
      </Card>
    </div>
  )
}
