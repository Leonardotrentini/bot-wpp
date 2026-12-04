# Fase 2 — Caminho definitivo (escolhido pela evidência)

Base: [sync-rootcause-phase1-2026-12-04.md](./sync-rootcause-phase1-2026-12-04.md).

## Decisão

**Um caminho em camadas**, não Cloud API em massa nem mais soft-restart.

Ordem obrigatória (cada camada tem critério de aceite mensurável):

### Camada 1 — Capacidade de ingestão (bloqueante)

1. **Capear Prisma de verdade** em [`src/lib/prisma.js`](../src/lib/prisma.js):
   - Se `connection_limit` na URL for > teto (ex. 25–40), **substituir**, não respeitar.
   - `pool_timeout` ≥ 20s; métrica/alerta quando wait > 2s.
   - **Não** depender só de editar `DATABASE_URL` (já foi feito ~02/12 com limit=20 e **regrediu** para 97).
2. **Isolar work pesado** do path de webhook:
   - merge LID, backfill pós-reconnect, sync manual, meta-replay **não** competem 1:1 com `enqueueWebhookInbox` / `processWebhookInboxRow`.
   - Semáforo global de jobs pesados (max 1–2).
3. **Circuit-break storm de zombie events**:
   - rate-limit por `instanceName` (ex. max N writes/hora de `disconnect`/`banner_qr`).
   - Natan 4.8k eventos/dia é anti-padrão.

**Aceite:** zero `Timed out fetching a new connection from the connection pool` em 24h de horário comercial; `webhookInbox.create` success rate ≥ 99.9%.

### Camada 2 — Fila realtime 1:1

1. **Strip LABELS_*** em **todas** as instâncias Evolution (ops já tem [`scripts/_ops-strip-labels-webhooks.js`](../scripts/_ops-strip-labels-webhooks.js)) + verificação contínua no connect.
2. Drop na borda: se ainda chegar `LABELS_*`, ACK sem enqueue (já parcial no server).
3. Prioridade UPSERT `jobKind=crm` com reserved concurrency (já existe `WEBHOOK_HIGH_RESERVED`) — validar sob carga que LABELS nunca rouba slot.
4. Retenção/compaction agressiva de `WebhookInbox` done (já 7d; considerar 48h sob pressão).

**Aceite:** p95 `receivedAt→processedAt` UPSERT crm &lt; 15s; pending LABELS = 0 em regime; pending UPSERT &lt; 50 global em horário comercial.

### Camada 3 — Verdade de status (anti mentira HEALTHY)

1. `HEALTHY` **somente** com UPSERT crm processado recente (ex. &lt; 15–20 min) **ou** inbound CRM fresco — nunca só `CONNECTION_UPDATE open`.
2. UI: estados distintos `conectado / sync atrasada / sync morta / precisa QR`.
3. Sync manual em `empty_store`: estado terminal claro (já parcial) + **não** disparar storm de backfill/merge.

**Aceite:** nenhuma conta `HEALTHY` com silêncio UPSERT &gt; limiar e backlog &gt; 0; banner coerente com inbox.

### Camada 4 — Transport Baileys (só depois de 1–3 estáveis)

1. Unificar persistência de mensagens no host (canário Evo1 persistence docs existentes).
2. Heal de sessão só com prova pós-cura (UPSERT fresco), sem daily_cap storm.
3. **Cloud API oficial** só para contas críticas se, **com** pool/fila saudáveis, zombie empty_store reincidir.

**Aceite:** sync manual não é a linha de vida do realtime; empty_store não derruba ingestão ao vivo.

## O que fica proibido como “fix”

- Soft-restart em massa
- Drain manual da inbox como rotina
- “Desconecta e escaneia QR” sem as camadas 1–3
- Subir `connection_limit` para “caber mais” sem reduzir trabalho

## Ordem de implementação sugerida

1. Patch `withPrismaPoolLimits` (cap hard) + alerta pool
2. Rate-limit zombie events + strip LABELS em todas instâncias
3. Semáforo de jobs pesados
4. Status/UI verdade
5. Persistência Evolution / Cloud API se ainda necessário

Este documento é o **caminho**. Implementação em produção só após Fase 3 (testes canary) verde.
