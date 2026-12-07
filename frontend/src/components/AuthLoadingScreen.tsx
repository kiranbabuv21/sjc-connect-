import { BusFront } from 'lucide-react'
import BrandLogo from './BrandLogo'
import './AuthLoadingScreen.css'

export default function AuthLoadingScreen({ message, detail }: { message: string; detail: string }) {
  return (
    <main className="auth-loading-screen" role="status" aria-live="polite" aria-busy="true">
      <div className="auth-loading-grid" aria-hidden="true" />
      <section className="auth-loading-panel" aria-label="SJC Connect is loading">
        <header className="auth-loading-header">
          <div className="auth-loading-brand">
            <BrandLogo className="auth-loading-logo" />
            <span><strong>SJC CONNECT</strong><small>TRANSPORT OPERATIONS</small></span>
          </div>
          <span className="auth-loading-secure"><i /> SECURE ACCESS</span>
        </header>

        <div className="auth-loading-content">
          <div className="auth-loading-instrument" aria-hidden="true">
            <span className="auth-loading-corner auth-loading-corner-tl" />
            <span className="auth-loading-corner auth-loading-corner-tr" />
            <span className="auth-loading-corner auth-loading-corner-bl" />
            <span className="auth-loading-corner auth-loading-corner-br" />
            <div className="auth-loading-orbit">
              <span className="auth-loading-orbit-dot" />
              <span className="auth-loading-orbit-core"><BusFront size={29} strokeWidth={1.5} /></span>
            </div>
            <span className="auth-loading-sweep" />
          </div>

          <p className="auth-loading-eyebrow">SJCIT ACCOUNT INITIALIZATION</p>
          <h1>{message}</h1>
          <p className="auth-loading-detail">{detail}</p>

          <div className="auth-loading-status" aria-hidden="true">
            <span className="auth-loading-status-indicator" />
            <span>VERIFYING ACCESS</span>
          </div>
        </div>

        <footer className="auth-loading-footer">
          <span>COLLEGE TRANSPORT MANAGEMENT</span>
          <span>CHIKKABALLAPURA · KARNATAKA</span>
        </footer>
      </section>
    </main>
  )
}
