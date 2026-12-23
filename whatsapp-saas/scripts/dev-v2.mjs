// npm run dev:v2 · servidor fictício + painel, só neste computador.
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const port = process.env.PORT || '5180'
const mock = process.env.MOCK_PORT || '4999'
const env = { ...process.env, MOCK_PORT: mock, DEV_API_TARGET: `http://localhost:${mock}`, VITE_USE_REAL_API: 'true', VITE_API_URL: '/api', VITE_SOCKET_URL: `http://localhost:${mock}` }
delete env.ALLOW_REMOTE_API
const run = (args) => spawn(process.execPath, args, { cwd: root, env, stdio: 'inherit' })
const kids = [run(['scripts/mock-api.mjs']), run(['node_modules/vite/bin/vite.js', '--port', port, '--strictPort'])]
const stop = (code) => {
  kids.forEach((k) => k.kill())
  process.exit(code ?? 0)
}
kids[1].on('exit', stop)
process.on('SIGINT', () => stop(0))
process.on('SIGTERM', () => stop(0))
