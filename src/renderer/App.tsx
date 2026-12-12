import React, { useEffect, useState } from 'react'
import { api, clearSession, initApi, type SignedIn } from './api.ts'
import fallbackLogo from './assets/logo-white.png'
import { ErrorBar, useAsync } from './components/ui.tsx'
import Dashboard from './pages/Dashboard.tsx'
import Members from './pages/Members.tsx'
import Dues from './pages/Dues.tsx'
import ImportWizard from './pages/ImportWizard.tsx'
import Backup from './pages/Backup.tsx'
import Settings from './pages/Settings.tsx'
import Activity from './pages/Activity.tsx'
import Money from './pages/Money.tsx'
import Statement from './pages/Statement.tsx'
import Months from './pages/Months.tsx'
import UpdateNotice from './components/UpdateNotice.tsx'
import Comparison from './pages/Comparison.tsx'
import Hours from './pages/Hours.tsx'
import ImportBooks from './pages/ImportBooks.tsx'
import Accounts from './pages/Accounts.tsx'
import SetupWizard from './pages/SetupWizard.tsx'
import SignIn from './pages/SignIn.tsx'

export type Page =
  | 'dashboard' | 'members' | 'dues' | 'money' | 'statement'
  | 'months' | 'comparison' | 'hours' | 'import' | 'importbooks' | 'accounts' | 'backup' | 'settings' | 'activity'

const NAV: Array<{ id: Page; label: string }> = [
  { id: 'dashboard', label: 'Dashboard' },
  { id: 'members', label: 'Members' },
  { id: 'dues', label: 'Dues & Renewals' },
  { id: 'hours', label: 'Work hours' },
  { id: 'money', label: 'Money' },
  { id: 'statement', label: 'Monthly statement' },
  { id: 'months', label: 'Last few months' },
  { id: 'comparison', label: 'Year on year' }
]

const NAV_TOOLS: Array<{ id: Page; label: string }> = [
  { id: 'import', label: 'Import members' },
  { id: 'importbooks', label: 'Import the books' },
  { id: 'accounts', label: 'Accounts' },
  { id: 'backup', label: 'Backups' },
  { id: 'activity', label: 'Activity log' },
  { id: 'settings', label: 'Setup' }
]

/** Which screens a person's role lets them open. */
function visibleTo(who: SignedIn, page: Page): boolean {
  const has = (c: string): boolean => who.capabilities.includes(c)
  switch (page) {
    case 'money':
    case 'importbooks':
    case 'accounts':
    case 'backup':
    case 'settings':
      return has('admin') || has('books:write')
    case 'statement':
    case 'months':
    case 'comparison':
      return has('reports:read')
    case 'import':
      return has('members:write')
    case 'members':
    case 'hours':
      return has('members:write') || has('hours:write')
    case 'dues':
      return has('payments:write')
    default:
      return true
  }
}

export default function App() {
  const [ready, setReady] = useState(false)
  const [bootError, setBootError] = useState<string | null>(null)
  const [page, setPage] = useState<Page>('dashboard')
  const [who, setWho] = useState<SignedIn | null>(null)
  const [needsFirstUser, setNeedsFirstUser] = useState(false)
  const [authChecked, setAuthChecked] = useState(false)

  useEffect(() => {
    initApi()
      .then(() => api.health())
      .then(() => api.authState())
      .then((state) => {
        setNeedsFirstUser(state.needsFirstUser)
        setAuthChecked(true)
        setReady(true)
      })
      .catch((e: Error) => setBootError(e.message))
  }, [])

  const settings = useAsync(
    () => (ready && who ? api.getSettings() : Promise.resolve(null)), [ready, who])
  // The club's own logo, if they have set one; otherwise the bundled mark.
  const branding = useAsync(
    () => (ready && who ? api.logo() : Promise.resolve({ dataUrl: null })),
    [ready, who, settings.data?.['club_logo']]
  )

  if (bootError) {
    return (
      <div className="main" style={{ maxWidth: 640, margin: '60px auto' }}>
        <h1>Club Manager could not start</h1>
        <ErrorBar error={bootError} />
        <p className="muted">
          The club database could not be opened. Close the app and start it again. If this keeps
          happening, restore the most recent backup from the Backups screen.
        </p>
      </div>
    )
  }

  if (!ready || !authChecked) {
    return <div className="main"><p className="muted">Starting up...</p></div>
  }

  // Nobody signed in yet -- or nobody exists at all, in which case the first
  // thing the club does is create a treasurer.
  if (!who) {
    return <SignIn needsFirstUser={needsFirstUser}
                   onSignedIn={(signed) => { setNeedsFirstUser(false); setWho(signed) }} />
  }

  if (settings.loading) {
    return <div className="main"><p className="muted">Loading the club records...</p></div>
  }

  // First run: nothing works properly until dues and a backup folder are set.
  if (settings.data?.['setup_complete'] !== '1') {
    return <SetupWizard settings={settings.data ?? {}} onDone={() => settings.reload()} />
  }

  const termYear = Number(settings.data['current_term_year'] ?? new Date().getFullYear())
  const clubName = settings.data['club_name'] || ''
  // Two clubs means two copies of this app; the title bar should say which.
  document.title = clubName ? `${clubName} - Club Manager` : 'Club Manager'

  return (
    <div className="app">
      <nav className="sidebar">
        <div className="brand">
          <img src={branding.data?.dataUrl ?? fallbackLogo} alt="" />
          <div>
            <div className="brand-text">{settings.data['club_name'] || 'Club Manager'}</div>
            <div className="brand-sub">Club Manager</div>
          </div>
        </div>

        {NAV.filter((n) => visibleTo(who, n.id)).map((n) => (
          <button key={n.id} className={`nav-item ${page === n.id ? 'active' : ''}`}
                  onClick={() => setPage(n.id)}>
            {n.label}
          </button>
        ))}

        <div className="nav-sep" />

        {NAV_TOOLS.filter((n) => visibleTo(who, n.id)).map((n) => (
          <button key={n.id} className={`nav-item ${page === n.id ? 'active' : ''}`}
                  onClick={() => setPage(n.id)}>
            {n.label}
          </button>
        ))}

        <div className="nav-foot">
          Season {termYear}<br />
          {who.name} &mdash; {who.role}<br />
          <button className="btn-link" style={{ color: '#8aa0bb', paddingLeft: 0 }}
                  onClick={() => {
                    void api.signOut().catch(() => undefined)
                    clearSession()
                    setWho(null)
                  }}>
            Sign out
          </button>
        </div>
      </nav>

      <main className="main">
        {/* Wherever she is: an update she has not taken is worth seeing, and
            the one time it mattered a fixed bug sat unreached for weeks. */}
        <UpdateNotice />
        {page === 'dashboard' && <Dashboard termYear={termYear} settings={settings.data} onGo={setPage} />}
        {page === 'members' && <Members termYear={termYear} />}
        {page === 'dues' && <Dues termYear={termYear} />}
        {page === 'money' && <Money />}
        {page === 'statement' && <Statement />}
        {page === 'months' && <Months termYear={termYear} />}
        {page === 'comparison' && <Comparison />}
        {page === 'hours' && <Hours termYear={termYear} />}
        {page === 'importbooks' && <ImportBooks />}
        {page === 'accounts' && <Accounts />}
        {page === 'import' && <ImportWizard onDone={() => setPage('members')} />}
        {page === 'backup' && <Backup settings={settings.data} onSettingsChanged={() => settings.reload()} />}
        {page === 'activity' && <Activity />}
        {page === 'settings' && (
          <Settings settings={settings.data}
                    onSaved={() => { settings.reload(); branding.reload() }} />
        )}
      </main>
    </div>
  )
}
