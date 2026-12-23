import { lazy, Suspense, useState } from 'react'
import { Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { useAuth } from './contexts/AuthContext.jsx'
import { SidebarProvider } from './contexts/SidebarContext.jsx'
import { Login } from './pages/Login.jsx'
import { ErrorBoundary } from './components/common/ErrorBoundary.jsx'
import { Spinner } from './components/common/Spinner.jsx'

/** Cada tela é um pacote próprio: abre mais rápido no celular. */
const page = (load, name) => lazy(() => load().then((m) => ({ default: m[name] })))
const DashboardLayout = page(() => import('./components/layout/DashboardLayout.jsx'), 'DashboardLayout')
const MorePage = page(() => import('./components/layout/MorePage.jsx'), 'MorePage')
const AttentionPage = page(() => import('./components/layout/MorePage.jsx'), 'AttentionPage')
const Landing = page(() => import('./pages/Landing.jsx'), 'Landing')
const Register = page(() => import('./pages/Register.jsx'), 'Register')
const Dashboard = page(() => import('./pages/dashboard/Dashboard.jsx'), 'Dashboard')
const Connect = page(() => import('./pages/dashboard/Connect.jsx'), 'Connect')
const Groups = page(() => import('./pages/dashboard/Groups.jsx'), 'Groups')
const GroupDetails = page(() => import('./pages/dashboard/GroupDetails.jsx'), 'GroupDetails')
const Messages = page(() => import('./pages/dashboard/Messages.jsx'), 'Messages')
const Chat = page(() => import('./pages/dashboard/Chat.jsx'), 'Chat')
const Crm = page(() => import('./pages/dashboard/Crm.jsx'), 'Crm')
const Disparos = page(() => import('./pages/dashboard/Disparos.jsx'), 'Disparos')
const Orcamentos = page(() => import('./pages/dashboard/Orcamentos.jsx'), 'Orcamentos')
const Checklist = page(() => import('./pages/dashboard/Checklist.jsx'), 'Checklist')
const Metas = page(() => import('./pages/dashboard/Metas.jsx'), 'Metas')
const Roteiros = page(() => import('./pages/dashboard/Roteiros.jsx'), 'Roteiros')
const Members = page(() => import('./pages/dashboard/Members.jsx'), 'Members')
const Integrations = page(() => import('./pages/dashboard/Integrations.jsx'), 'Integrations')
const Sales = page(() => import('./pages/dashboard/Sales.jsx'), 'Sales')
const ConversationAnalysis = page(() => import('./pages/dashboard/ConversationAnalysis.jsx'), 'ConversationAnalysis')
const Settings = page(() => import('./pages/dashboard/Settings.jsx'), 'Settings')
const Admin = page(() => import('./pages/dashboard/Admin.jsx'), 'Admin')
const AcceptInvite = page(() => import('./pages/AcceptInvite.jsx'), 'AcceptInvite')
const Privacidade = page(() => import('./pages/Legal.jsx'), 'Privacidade')
const Termos = page(() => import('./pages/Legal.jsx'), 'Termos')

function ProtectedRoute({ children }) {
  const { user } = useAuth()
  const { pathname, search } = useLocation()
  // Quem saiu da conta não guarda destino: a próxima pessoa começa na tela inicial dela.
  const [cameIn] = useState(Boolean(user))
  if (!user) return <Navigate to="/login" replace state={cameIn ? null : { from: `${pathname}${search}` }} />
  return children
}

function AdminRoute({ children }) {
  const { user } = useAuth()
  if (!user) return <Navigate to="/login" replace />
  if (user.role !== 'ADMIN') return <Navigate to="/dashboard" replace />
  return children
}

function AnalysisRoute({ children }) {
  const { user, canAccessAnalysis } = useAuth()
  if (!user) return <Navigate to="/login" replace />
  if (!canAccessAnalysis) return <Navigate to="/dashboard" replace />
  return children
}

function DisparosRoute() {
  const { podeDisparar } = useAuth()
  // Sessão aberta antes desta versão: a resposta chega em instantes com /auth/me.
  if (podeDisparar === undefined) return null
  return podeDisparar ? <Disparos /> : <Navigate to="/dashboard" replace />
}

function ChecklistRoute() {
  const { temChecklist } = useAuth()
  if (temChecklist === undefined) return null
  return temChecklist ? <Checklist /> : <Navigate to="/dashboard" replace />
}

function DashboardShell() {
  return (
    <SidebarProvider>
      <DashboardLayout />
    </SidebarProvider>
  )
}

export default function App() {
  return (
    <ErrorBoundary>
    <Suspense fallback={<div className="grid min-h-dvh place-items-center"><Spinner /></div>}>
    <Routes>
      <Route path="/" element={<Landing />} />
      <Route path="/privacidade" element={<Privacidade />} />
      <Route path="/termos" element={<Termos />} />
      <Route path="/login" element={<Login />} />
      <Route path="/register" element={<Register />} />
      <Route path="/accept-invite" element={<AcceptInvite />} />
      <Route
        path="/dashboard"
        element={
          <ProtectedRoute>
            <DashboardShell />
          </ProtectedRoute>
        }
      >
        <Route index element={<Dashboard />} />
        <Route path="mais" element={<MorePage />} />
        <Route path="precisa-de-voce" element={<AttentionPage />} />
        <Route path="connect" element={<Connect />} />
        <Route path="groups" element={<Groups />} />
        <Route path="groups/:id" element={<GroupDetails />} />
        <Route path="chat" element={<Chat />} />
        <Route path="crm" element={<Crm />} />
        <Route path="disparos" element={<DisparosRoute />} />
        <Route path="orcamentos" element={<Orcamentos />} />
        <Route path="checklist" element={<ChecklistRoute />} />
        <Route path="metas" element={<Metas />} />
        <Route path="roteiros" element={<Roteiros />} />
        <Route path="sales" element={<Sales />} />
        <Route
          path="analysis"
          element={
            <AnalysisRoute>
              <ConversationAnalysis />
            </AnalysisRoute>
          }
        />
        <Route path="automations" element={<Messages defaultTab="automacoes" />} />
        <Route path="automations/library" element={<Messages defaultTab="criar" />} />
        <Route path="automations/cadences" element={<Messages defaultTab="cadencia" />} />
        <Route path="messages" element={<Navigate to="/dashboard/automations/library" replace />} />
        <Route path="members" element={<Members />} />
        <Route path="analytics" element={<Navigate to="/dashboard" replace />} />
        <Route path="integrations" element={<Integrations />} />
        <Route path="settings" element={<Settings />} />
        <Route
          path="admin"
          element={
            <AdminRoute>
              <Admin />
            </AdminRoute>
          }
        />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
    </Suspense>
    </ErrorBoundary>
  )
}
