import { Component } from 'react'
import { Button } from './Button.jsx'

/** Proteção por tela: se uma tela quebra, o menu continua funcionando. */
export class ErrorBoundary extends Component {
  state = { error: null }

  static getDerivedStateFromError(error) {
    return { error }
  }

  componentDidCatch(error, info) {
    console.error('[tela]', error, info?.componentStack)
  }

  componentDidUpdate(prev) {
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: null })
  }

  render() {
    if (!this.state.error) return this.props.children
    return (
      <div className="grid min-h-[70dvh] place-items-center p-6">
        <div role="alert" className="max-w-[360px] text-center">
          <p className="v-title text-2xl leading-8">Esta tela teve um problema</p>
          <p className="mb-5 mt-2 text-ink2">Suas conversas estão salvas.</p>
          <Button onClick={() => window.location.reload()}>Recarregar</Button>
        </div>
      </div>
    )
  }
}
