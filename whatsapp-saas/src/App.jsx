import { Navigate, Route, Routes } from 'react-router-dom'
import { useAuth } from './contexts/AuthContext.jsx'
import { SidebarProvider } from './contexts/SidebarContext.jsx'
import { Landing } from './pages/Landing.jsx'
import { Login } from './pages/Login.jsx'
import { Register } from './pages/Register.jsx'
import { DashboardLayout } from './components/layout/DashboardLayout.jsx'
import { Dashboard } from './pages/dashboard/Dashboard.jsx'
import { Connect } from './pages/dashboard/Connect.jsx'
import { Groups } from './pages/dashboard/Groups.jsx'
import { GroupDetails } from './pages/dashboard/GroupDetails.jsx'
import { Messages } from './pages/dashboard/Messages.jsx'
import { Chat } from './pages/dashboard/Chat.jsx'
import { Crm } from './pages/dashboard/Crm.jsx'
import { Disparos } from './pages/dashboard/Disparos.jsx'
import { Members } from './pages/dashboard/Members.jsx'
import { Integrations } from './pages/dashboard/Integrations.jsx'
import { Metas } from './pages/dashboard/Metas.jsx'
import { Sales } from './pages/dashboard/Sales.jsx'
import { ConversationAnalysis } from './pages/dashboard/ConversationAnalysis.jsx'
import { Settings } from './pages/dashboard/Settings.jsx'
import { Admin } from './pages/dashboard/Admin.jsx'
import { AcceptInvite } from './pages/AcceptInvite.jsx'
import { Privacidade, Termos } from './pages/Legal.jsx'

function ProtectedRoute({ children }) {
  const { user } = useAuth()
  if (!user) return <Navigate to="/login" replace />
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

function DashboardShell() {
  return (
    <SidebarProvider>
      <DashboardLayout />
    </SidebarProvider>
  )
}

export default function App() {
  return (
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
        <Route path="connect" element={<Connect />} />
        <Route path="groups" element={<Groups />} />
        <Route path="groups/:id" element={<GroupDetails />} />
        <Route path="chat" element={<Chat />} />
        <Route path="crm" element={<Crm />} />
        <Route path="disparos" element={<DisparosRoute />} />
        <Route path="metas" element={<Metas />} />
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
  )
}
