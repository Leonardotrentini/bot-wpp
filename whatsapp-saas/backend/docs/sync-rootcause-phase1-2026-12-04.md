# Fase 1 — Causa raiz sync WhatsApp → CRM (2026-12-04)

Diagnóstico **somente leitura**. Sem restart, logout, QR, sendText ou deploy.

Fontes: Railway logs backend, `tmp-phase1-pool-inbox.json`, `tmp-sync-diag-reports.json`, schema/`prisma.js`.

## Causa dominante sistêmica

**Colapso do pipeline sob pressão de banco + fila**, não “WhatsApp desconectado”.

Evidência dura (logs backend ~13:51 UTC):

```
Timed out fetching a new connection from the connection pool
(Current connection pool timeout: 10, connection limit: 97)
```

Isso derruba em cascata:

1. `prisma.webhookInbox.create()` → webhook **não entra** na inbox (ACK pode ter ido, mas job some/falha)
2. worker `MESSAGES_UPSERT` falha no `findUnique` → retry storm
3. `whatsAppZombieEvent.create` falha
4. backfill / merge / meta-replay falham
5. UI ainda pode mostrar `connected` + `HEALTHY` (estado Evolution ≠ pool CRM)

Por que QR/reconnect “não resolve”: reconectar não libera o pool Prisma nem drena a fila; a sessão Baileys pode até voltar `OPEN` enquanto o CRM continua sem processar.

### Por que o teto de pool “já existia” e falhou

[`src/lib/prisma.js`](../src/lib/prisma.js) só injeta `connection_limit=40` se a URL **não** tiver o parâmetro. Os logs mostram `connection_limit: 97` → a URL de produção já traz um limite alto (default Prisma ~cpus*2+1) e o “sane ceiling” **não capea**.

**Regressão histórica (~02/12):** já houve incidente idêntico (pool ~97 → ~1300 webhooks pending) “resolvido” com `DATABASE_URL` `connection_limit=20` + restart + drain. Em 04/12 o limite voltou a **97** — prova de que fix só via variável/URL **não é definitivo**. Por isso a Camada 1 agora **capeia no código** (`withPrismaPoolLimits`), independentemente do que estiver na URL.

Histórico consolidado (Baseset empty_store, Outlet Evo2 store oco, LABELS flood, canário Evo1 não promovido): ver síntese do mapeamento de diagnósticos anteriores neste ciclo.

## Causas compostas (amplificadores)

| # | Classe | Prova ao vivo | Papel |
|---|--------|---------------|-------|
| 1 | Pool Prisma esgotado | logs `connection pool` + create inbox fail | **gatilho sistêmico** |
| 2 | `B_inbox_starvation` | pending agora: **2475 LABELS_ASSOCIATION**, **373 UPSERT**, **191 UPDATE** (oldest ~24 min) | atrasa 1:1 mesmo com webhook vivo |
| 3 | Flood LABELS | Luis-Baseset **4992** labels/24h; George **2605** | enche inbox (código já remove LABELS do default, mas instâncias antigas ainda emitem) |
| 4 | `C_empty_store` | sync manual Luis/Alisson/George → `empty_store` | SYNC inútil; histórico não recupera |
| 5 | `A_zombie_open` + soft-restart | restarts bloqueados `daily_cap` / `boot_grace`; Juliana **134** UPSERT open | cura paliativa falha / atrasa |
| 6 | Storm de zombie events | Natan (`vesto-cmvjrx2…`): **2425 disconnect** + **2412 banner_qr** /24h | escreve DB em loop → piora o pool |
| 7 | `D_status_lie` | várias contas `HEALTHY` com backlog / empty_store no sync | ops/cliente acham que está ok |
| 8 | Tabelas pesadas | `WhatsAppMessage` 1.8GB, `CrmMessage` 1.8GB, `WebhookInbox` 940MB | queries lentas sob carga |

## Mapa por conta (snapshot ~17:20–17:30 BRT / dados UTC)

| Conta | Host | Estado UI | Classes | Notas |
|-------|------|-----------|---------|-------|
| Luis - Baseset | Evo1 | OPEN / HEALTHY | B + C + D | UPSERT open 34; labels 4992/24h; sync `empty_store`; inbound recente quando pool respira |
| Alisson | Evo1 | OPEN / HEALTHY | B + C | UPSERT open 50; sync `empty_store` |
| George | Evo1 | OPEN / HEALTHY | B + C | labels 2605; sync `empty_store` |
| Juliana | Evo2 | OPEN / HEALTHY | B + A | **134** UPSERT pending; upsert_silence cured×20 |
| Sidinei | Evo2 | OPEN / HEALTHY | melhor | pouco backlog |
| Sabrina | Evo2 | CLOSE | desconectada | sem UPSERT desde ~16:54 UTC |
| Natan | Evo2 | CONNECTING / STALE | A + storm | 4.8k eventos zombie/dia; keep-alive “connecting”; backfill `busy` |

## Por que o sintoma “parece” WhatsApp

- Celular usa sessão local → continua recebendo.
- Evolution pode reportar `open`.
- CRM depende de: webhook → **Postgres/pool** → inbox worker → `CrmMessage`.
- Quando o meio quebra, tudo que depende de conversa viva (automations, tracking visual, “registrar” no contexto do chat) parece parado — mesmo endpoints de venda/orçamento não exigirem WA.

## Conclusão Fase 1

**Causa dominante:** esgotamento do pool Prisma + saturação do `WebhookInbox` (LABELS + UPSERT atrasado), amplificado por empty_store Baileys, soft-restarts inúteis e storm de eventos zombie.

Soft-restart / drain / QR isolados **não são solução** — tratam sintoma na borda Evolution enquanto o CRM continua sem capacidade de ingestão.
