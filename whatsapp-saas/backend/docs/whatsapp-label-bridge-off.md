# Ponte de etiquetas WhatsApp ↔ CRM — DESLIGADA

Data: 2026-12-04

## Regra de produto

| Fluxo | Status |
|-------|--------|
| Mensagem WhatsApp → CRM | **Ligado** |
| Etiqueta WhatsApp nativo → CRM | **Desligado** |
| Tag / estágio / qualificado no CRM | **Só no CRM** (Meta/tracking seguem) |
| Espelho CRM → etiqueta no celular | **Desligado** |

## Por quê

Flood de `LABELS_ASSOCIATION` / `LABELS_EDIT` entupia `WebhookInbox` e atrasava `MESSAGES_UPSERT` (ex.: milhares de labels/dia vs mensagens 1:1).

## Como está no código

- Kill-switch: [`src/lib/whatsappLabelBridge.js`](../src/lib/whatsappLabelBridge.js) (`WHATSAPP_LABEL_BRIDGE_ENABLED`, default `false`)
- Webhook: `server.js` responde `skipped: label_bridge_disabled` e **não enfileira**
- Handlers / mirrors: early-return em `crmWhatsappLabels.js`
- Evolution webhook default + `normalizeWebhook`: remove qualquer `LABELS_*` ao reassert/set

## Reativar legado (não recomendado)

```
WHATSAPP_LABEL_BRIDGE_ENABLED=true
```

Só com necessidade explícita de Kanban via etiqueta do celular.

## Ops

Reaplicar strip nas instâncias: `scripts/_ops-strip-labels-webhooks.js --apply`  
(optional) dropar pending `LABELS_*` na inbox após mudança.
