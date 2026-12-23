import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// Trava da v2: o dev server só fala com esta máquina (servidor fictício por padrão).
// Endereço remoto só com ALLOW_REMOTE_API=1, de propósito.
const DEV_API_TARGET = process.env.DEV_API_TARGET || 'http://localhost:4999'

function assertLocalTarget(name, target) {
  // Caminho relativo ('/api') passa pelo proxy, que já é conferido.
  if (!target || /^\/(?![\/\\])/.test(target)) return
  const { hostname } = new URL(target, 'http://remoto.invalido')
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(hostname)
  if (!local && process.env.ALLOW_REMOTE_API !== '1') {
    throw new Error(
      `Destino remoto bloqueado no dev (${name}): ${hostname}. Use o servidor fictício (npm run dev:v2) ou defina ALLOW_REMOTE_API=1.`,
    )
  }
}

export default defineConfig(({ command, mode, isPreview }) => {
  if (command === 'serve' && !isPreview) {
    const env = loadEnv(mode, import.meta.dirname, 'VITE_')
    assertLocalTarget('DEV_API_TARGET', DEV_API_TARGET)
    assertLocalTarget('VITE_API_URL', env.VITE_API_URL)
    assertLocalTarget('VITE_SOCKET_URL', env.VITE_SOCKET_URL)
  }
  return {
    plugins: [react(), tailwindcss()],
    server: {
      proxy: {
        '/api': { target: DEV_API_TARGET, changeOrigin: true },
        '/socket.io': { target: DEV_API_TARGET, changeOrigin: true, ws: true },
      },
    },
    preview: {
      host: true,
      port: parseInt(process.env.PORT || '4173', 10),
    },
  }
})
