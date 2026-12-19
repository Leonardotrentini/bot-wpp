# Arquivo comprimido da Evolution 2

Tira da tabela `Message` da Evolution 2 (`Postgres-Py8r`) as mensagens antigas e guarda comprimidas em
`archive_vesto.message_chunk`, no mesmo banco. O banco do CRM não é tocado.

Regra: sai o que tem mais de **15 dias** e não está entre as **20 últimas** da conversa. Roda uma vez por
madrugada (2h–5h de Brasília), então a tabela para de crescer com o histórico.

Cada lote é uma transação: comprime, grava, relê e confere o hash, e só então apaga. Qualquer erro desfaz o lote.

## Variáveis (serviço `backend`)

| Variável | Padrão | Uso |
|---|---|---|
| `EVO_ARCHIVE_ENABLED` | desligado | `true` liga a regra diária |
| `EVO_ARCHIVE_DRY_RUN` | simula | só `false` move mensagens de verdade |
| `EVO_ARCHIVE_INSTANCES` | nenhuma | nomes separados por vírgula, ou `*` para todas |
| `EVO_ARCHIVE_DATABASE_URL` | — | referência: `${{Postgres-Py8r.DATABASE_URL}}` |
| `EVO_ARCHIVE_DAYS` | 15 | mínimo 7 |
| `EVO_ARCHIVE_KEEP_LAST` | 20 | últimas mensagens mantidas por conversa |
| `EVO_ARCHIVE_MAX_PER_RUN` | 50000 | teto de mensagens por madrugada |
| `EVO_ARCHIVE_MAX_RUN_MINUTES` | 45 | teto de tempo por madrugada |

## Ordem para ligar

1. Backup do `Postgres-Py8r`.
2. Ligar em simulação com `*` e conferir o log `[evo-archive]`.
3. Um número só, com `EVO_ARCHIVE_DRY_RUN=false`. Acompanhar alguns dias.
4. `EVO_ARCHIVE_INSTANCES=*`.
5. Com o acúmulo arquivado, compactar uma vez: `VACUUM FULL "Message"`. **Trava a tabela** enquanto roda;
   fazer de madrugada e com espaço livre no volume para uma segunda cópia da tabela.

## Desfazer

Desligue `EVO_ARCHIVE_ENABLED` primeiro, senão a regra arquiva de novo. Dentro do serviço `backend`:

```bash
node scripts/evo-archive.js restaurar --instance=NOME --confirmar
node scripts/evo-archive.js restaurar --instance=NOME --jid=JID --confirmar
```

## Limites conhecidos

- Para a Evolution, mensagem arquivada não existe: "lido" não atualiza e mídia que dependa dessa cópia não abre.
- Excluir uma instância ou conta não apaga o arquivo dela; é preciso remover os registros de `archive_vesto`.
- O arquivo não tem prazo de validade.

## Teste

```bash
TEST_EVO_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/evo_archive_test npm run test:evo-archive
```

Usa mensagens fictícias, recria as tabelas e recusa banco que não seja local.
