#!/usr/bin/env node
/**
 * Gera um token novo para o Muse acessar o MCP.
 * O token vai só para um arquivo local (fora do repo); no terminal sai apenas o SHA-256,
 * que é o valor de MCP_MUSE_TOKEN_SHA256 no Railway.
 *
 * Uso: node scripts/mcp-muse-token.js [--out <arquivo>]
 */
const crypto = require("crypto")
const fs = require("fs")
const os = require("os")
const path = require("path")

const outIdx = process.argv.indexOf("--out")
const outFile =
  outIdx > -1 && process.argv[outIdx + 1]
    ? path.resolve(process.argv[outIdx + 1])
    : path.join(os.homedir(), ".vesto-mcp", "muse-token.txt")

const repoRoot = path.resolve(__dirname, "..", "..", "..")
if (outFile.toLowerCase().startsWith(repoRoot.toLowerCase())) {
  console.error("Recusado: o arquivo do token não pode ficar dentro do repositório.")
  process.exit(1)
}

const token = `muse_${crypto.randomBytes(32).toString("base64url")}`
const hash = crypto.createHash("sha256").update(token).digest("hex")

fs.mkdirSync(path.dirname(outFile), { recursive: true })
fs.writeFileSync(outFile, `${token}\n`, { mode: 0o600 })

console.log(`Token salvo em: ${outFile}`)
console.log(`MCP_MUSE_TOKEN_SHA256=${hash}`)
console.log(`Fingerprint (aparece nos logs): ${hash.slice(0, 8)}`)
