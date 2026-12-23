const express = require("express")
const bcrypt = require("bcryptjs")
const jwt = require("jsonwebtoken")
const { prisma } = require("../lib/prisma")
const { isUserSuspended } = require("../lib/auth")
const { completeAuthorization, getPendingAuth } = require("./oauthProvider")

const SESSION_COOKIE = "mcp_oauth_session"
const SESSION_TTL_SEC = 15 * 60

function parseCookies(req) {
  const header = String(req.headers.cookie || "")
  const out = {}
  for (const part of header.split(";")) {
    const idx = part.indexOf("=")
    if (idx <= 0) continue
    const k = part.slice(0, idx).trim()
    const v = part.slice(idx + 1).trim()
    out[k] = decodeURIComponent(v)
  }
  return out
}

function setSessionCookie(res, user) {
  const token = jwt.sign(
    { sub: user.id, email: user.email, name: user.name, purpose: "mcp_oauth" },
    process.env.JWT_SECRET,
    { expiresIn: SESSION_TTL_SEC },
  )
  const secure = String(process.env.NODE_ENV || "").toLowerCase() === "production"
  res.setHeader(
    "Set-Cookie",
    `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_TTL_SEC}${secure ? "; Secure" : ""}`,
  )
}

function clearSessionCookie(res) {
  res.setHeader("Set-Cookie", `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`)
}

function readSessionUser(req) {
  const cookies = parseCookies(req)
  const raw = cookies[SESSION_COOKIE]
  if (!raw) return null
  try {
    const payload = jwt.verify(raw, process.env.JWT_SECRET)
    if (payload?.purpose !== "mcp_oauth" || !payload?.sub) return null
    return { id: payload.sub, email: payload.email, name: payload.name }
  } catch {
    return null
  }
}

function escapeHtml(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
}

function pageShell({ title, body }) {
  return `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)} · Vesto MCP</title>
  <style>
    :root { color-scheme: dark; }
    * { box-sizing: border-box; }
    body {
      margin: 0; min-height: 100vh; font-family: ui-sans-serif, system-ui, -apple-system, Segoe UI, sans-serif;
      background: radial-gradient(1200px 600px at 10% -10%, #3f3a1f 0%, transparent 50%), #0c0a09;
      color: #f5f5f4; display: flex; align-items: center; justify-content: center; padding: 24px;
    }
    .card {
      width: 100%; max-width: 420px; background: #1c1917; border: 1px solid #44403c; border-radius: 18px;
      padding: 28px; box-shadow: 0 20px 50px rgba(0,0,0,.45);
    }
    h1 { margin: 0 0 8px; font-size: 1.35rem; }
    p { margin: 0 0 16px; color: #a8a29e; line-height: 1.45; font-size: .95rem; }
    label { display:block; font-size: .8rem; color: #d6d3d1; margin: 12px 0 6px; }
    input {
      width: 100%; border-radius: 10px; border: 1px solid #57534e; background: #0c0a09; color: #fafaf9;
      padding: 12px 14px; font-size: 1rem;
    }
    .actions { display:flex; gap: 10px; margin-top: 20px; flex-wrap: wrap; }
    button, .btn {
      border: 0; border-radius: 10px; padding: 12px 16px; font-weight: 600; cursor: pointer; font-size: .95rem;
    }
    .primary { background: #eab308; color: #1c1917; }
    .ghost { background: transparent; color: #d6d3d1; border: 1px solid #57534e; }
    .error { background: #7f1d1d33; border: 1px solid #ef444466; color: #fecaca; padding: 10px 12px; border-radius: 10px; margin-bottom: 12px; font-size: .9rem; }
    .brand { color: #eab308; font-weight: 700; letter-spacing: .02em; margin-bottom: 18px; display:block; }
    .meta { font-size: .8rem; color: #78716c; margin-top: 14px; }
  </style>
</head>
<body>
  <div class="card">
    <span class="brand">Vesto Group</span>
    ${body}
  </div>
</body>
</html>`
}

function createMcpOAuthUiRouter() {
  const router = express.Router()
  router.use(express.urlencoded({ extended: false }))

  router.get("/login", async (req, res) => {
    const requestId = String(req.query.request_id || "")
    const pending = await getPendingAuth(requestId)
    if (!pending) {
      return res.status(400).send(
        pageShell({
          title: "Pedido inválido",
          body: `<h1>Pedido expirado</h1><p>Este link de autorização não é mais válido. Abra o conector novamente no Claude.</p>`,
        }),
      )
    }

    const session = readSessionUser(req)
    if (session) {
      return res.redirect(`/mcp/oauth/consent?request_id=${encodeURIComponent(requestId)}`)
    }

    const error = req.query.error ? String(req.query.error) : ""
    return res.send(
      pageShell({
        title: "Entrar",
        body: `
          <h1>Entrar no Vesto</h1>
          <p>Use o e-mail e a senha da sua conta do CRM para autorizar o Claude.</p>
          ${error ? `<div class="error">${escapeHtml(error)}</div>` : ""}
          <form method="post" action="/mcp/oauth/login">
            <input type="hidden" name="request_id" value="${escapeHtml(requestId)}" />
            <label>E-mail</label>
            <input type="email" name="email" required autocomplete="username" />
            <label>Senha</label>
            <input type="password" name="password" required autocomplete="current-password" />
            <div class="actions">
              <button class="primary" type="submit">Continuar</button>
            </div>
          </form>
          <p class="meta">Cliente: ${escapeHtml(pending.client?.client_name || pending.pending.clientId)}</p>
        `,
      }),
    )
  })

  router.post("/login", async (req, res) => {
    const requestId = String(req.body.request_id || "")
    const email = String(req.body.email || "").trim().toLowerCase()
    const password = String(req.body.password || "")
    const pending = await getPendingAuth(requestId)
    if (!pending) {
      return res.status(400).send(
        pageShell({
          title: "Pedido inválido",
          body: `<h1>Pedido expirado</h1><p>Abra o conector novamente no Claude.</p>`,
        }),
      )
    }

    const user = await prisma.user.findUnique({ where: { email } })
    const ok = user && (await bcrypt.compare(password, user.passwordHash)) && !(await isUserSuspended(user.id))
    if (!ok) {
      return res.redirect(
        `/mcp/oauth/login?request_id=${encodeURIComponent(requestId)}&error=${encodeURIComponent("E-mail ou senha inválidos.")}`,
      )
    }

    setSessionCookie(res, user)
    return res.redirect(`/mcp/oauth/consent?request_id=${encodeURIComponent(requestId)}`)
  })

  router.get("/consent", async (req, res) => {
    const requestId = String(req.query.request_id || "")
    const pending = await getPendingAuth(requestId)
    if (!pending) {
      return res.status(400).send(
        pageShell({
          title: "Pedido inválido",
          body: `<h1>Pedido expirado</h1><p>Abra o conector novamente no Claude.</p>`,
        }),
      )
    }

    const session = readSessionUser(req)
    if (!session) {
      return res.redirect(`/mcp/oauth/login?request_id=${encodeURIComponent(requestId)}`)
    }

    const clientName = pending.client?.client_name || "Claude"
    return res.send(
      pageShell({
        title: "Autorizar acesso",
        body: `
          <h1>${escapeHtml(clientName)} quer acessar seu CRM</h1>
          <p>
            Conta: <strong style="color:#fafaf9">${escapeHtml(session.name || session.email)}</strong><br/>
            Permissão: leitura de conversas, contatos, etapas e tags (sem enviar mensagens).
          </p>
          <form method="post" action="/mcp/oauth/consent">
            <input type="hidden" name="request_id" value="${escapeHtml(requestId)}" />
            <div class="actions">
              <button class="primary" type="submit" name="decision" value="allow">Permitir</button>
              <button class="ghost" type="submit" name="decision" value="deny">Negar</button>
            </div>
          </form>
          <p class="meta">Você pode revogar o acesso depois desconectando o conector no Claude.</p>
        `,
      }),
    )
  })

  router.post("/consent", async (req, res) => {
    const requestId = String(req.body.request_id || "")
    const decision = String(req.body.decision || "")
    const session = readSessionUser(req)
    if (!session) {
      return res.redirect(`/mcp/oauth/login?request_id=${encodeURIComponent(requestId)}`)
    }

    try {
      const { redirectUrl } = await completeAuthorization({
        requestId,
        userId: session.id,
        allow: decision === "allow",
      })
      clearSessionCookie(res)
      return res.redirect(redirectUrl)
    } catch (err) {
      return res.status(400).send(
        pageShell({
          title: "Falha",
          body: `<h1>Não foi possível concluir</h1><p>${escapeHtml(err?.message || "Erro desconhecido")}</p>`,
        }),
      )
    }
  })

  return router
}

module.exports = { createMcpOAuthUiRouter }
