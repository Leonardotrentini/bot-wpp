# Fase 3 — Testes sem impacto em clientes

## Princípios

- **Nunca** `sendText` / mídia / template para lead.
- Canary = conta interna ou fixture sintética no inbox.
- Produção de cliente só após checklist verde.

## A) Testes unitários / locais (já no repo)

Rodar sem DB de cliente quando possível:

```bash
node scripts/test-whatsapp-sync-health.js
node scripts/test-zombie-p0-unit.js
node scripts/test-zombie-p0-inbox.js
node scripts/test-webhook-inbox-db.js   # se apontar DB, usar só staging/canary
```

Cobrir / adicionar casos:

1. `withPrismaPoolLimits` **capeia** `connection_limit=97` → 40 (ou teto configurado)
2. Enqueue sob “pool saturado” simulado → não corrompe estado; métrica de falha
3. `LABELS_ASSOCIATION` → skipped / não compete com UPSERT high
4. HEALTHY falso: `open` + silêncio UPSERT → **não** HEALTHY
5. empty_store sync → terminal `partial`, sem wake storm
6. rate-limit zombie `banner_qr` / `disconnect` por instância

## B) Soak canary 24–72h

Ambiente: fork Railway **ou** instância canary dedicada.

Cenários:

| # | Cenário | Como | Passa se |
|---|---------|------|----------|
| 1 | Pico LABELS sintético | fixtures inbox | UPSERT p95 &lt; 15s |
| 2 | Restart backend | redeploy canary | pending não some; drain limpo |
| 3 | Soft-restart canary | 1× | UPSERT volta &lt; 5 min **ou** status não mente HEALTHY |
| 4 | QR só na canary | reconnect | webhook events = KEEP list sem LABELS |
| 5 | Job pesado paralelo | sync manual canary | realtime 1:1 não para |
| 6 | Storm disconnect simulado | eventos zombie | circuit-break; pool estável |

Kill-switch: qualquer outbound WA ≠ números internos → abort.

## C) Gate de promoção

- [ ] Camada 1 (pool) verde 24h
- [ ] Camada 2 (fila) verde 24h
- [ ] Zero create inbox fail por pool
- [ ] Contas piloto (1–2) 48h sem empty_store **realtime** gap
- [ ] Só então rollout geral

## D) Harness readonly contínuo

Script: `scripts/_tmp-phase1-pool-inbox.js` (ou sucessor `_diag-sync-rootcause-readonly.js`)

Alertar se:

- pending UPSERT &gt; 100 por &gt; 10 min
- pending LABELS &gt; 0
- `pg_stat_activity` active &gt; limiar
- zombie events / instância / hora &gt; limiar
