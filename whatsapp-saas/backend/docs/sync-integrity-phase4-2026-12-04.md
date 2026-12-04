# Fase 4 — Pente fino integridade (2026-12-04)

Fonte: `scripts/_tmp-phase4-integrity-readonly.js` → `tmp-phase4-integrity.json`.

## Verdict: **AMARELO**

Módulos de negócio estão gravando, mas a **fila de mensagens está atrasada** — risco de “CRM desatualizado” mesmo com vendas/tags OK.

| Módulo | Status | Evidência |
|--------|--------|-----------|
| Vendas | verde | `purchase_confirmed` 10/24h, 159/7d |
| Orçamento | verde | `quote_saved` 5/24h, 28/7d |
| Tags / estágio | verde | tag_added 428/7d; stage_changed 273/7d; 2750 contacts touched/24h |
| Tracking Meta | verde | 1168 deliveries/24h; 1087 ok; 81 fail (~7%) |
| Automações | verde | 116 total; 46 ativas; lastRun recente |
| Ingestão msgs | **amarelo** | inbound_30m=2 / open=12; upsertDone30m=27; **upsertPending=385** |
| syncHealth UI | amarelo | 12 HEALTHY + 1 STALE — HEALTHY pode mentir com backlog |

## Leitura

- Endpoints de venda/orçamento/tag **não estão quebrados**.
- O sintoma “parou de registrar / acompanhar” na prática vem do **chat desatualizado** (Fase 1: pool + inbox), não do formulário de venda.
- Enquanto `upsertPending` >> 100, trate como **não íntegro para operação 1:1**.

## Próximo gate

Após deploy da Camada 1 (cap Prisma) + strip LABELS + drenagem natural da fila:

1. Re-rodar este script
2. Exigir `messageIngestSummary.status=green` e `upsertPending < 50`
3. Só então considerar pente fino 100%
