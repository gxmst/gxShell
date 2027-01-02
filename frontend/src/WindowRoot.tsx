import { lazy } from 'react'
import { preloadLaunch } from './utils/documentLaunch'
import { GetReaderFile } from '../wailsjs/go/app/App'
import type { ConnectionForm } from './components/ConnectionWindow/ConnectionWindow'

const params = new URLSearchParams(window.location.search)
const form = params.get('connection') as ConnectionForm | null
const terminalID = params.get('terminal')
const panel = (['sftp', 'monitor', 'transfers'] as const).find(kind => params.has(kind))
const documentSession = params.get('document')
const isApproval = params.has('approval')
const isSettings = params.has('settings')
const isConnection = Boolean(form && ['new', 'edit', 'bulk', 'quick'].includes(form))
const isReader = params.has('reader')
const isMain = !isReader && !isApproval && !isSettings && !documentSession && !isConnection && !terminalID && !panel

// Kick off ONLY the active window route's module graph immediately at entry
// evaluation time so its chunk downloads in parallel with React mounting instead
// of waiting for a second Suspense render round-trip.
const loadWorkspace = () => import('./components/NativeTerminal/WorkspaceWindow').then(m => ({ default: m.WorkspaceWindow }))
const loadSettings = () => import('./components/SettingsPanel/SettingsWindow').then(m => ({ default: m.SettingsWindow }))
const loadConnection = () => import('./components/ConnectionWindow/ConnectionWindow').then(m => ({ default: m.ConnectionWindow }))
const loadTerminal = () => import('./components/NativeTerminal/NativeTerminal').then(m => ({ default: m.NativeTerminal }))
const loadSessionPanel = () => import('./components/NativeTerminal/SessionPanelWindow').then(m => ({ default: m.SessionPanelWindow }))
const loadApp = () => import('./App')
const loadReader = () => import('./components/MarkdownViewer/ReaderWindow')

const preloadedWorkspace = (isApproval || Boolean(documentSession)) ? loadWorkspace() : null
const preloadedSettings = isSettings ? loadSettings() : null
const preloadedConnection = isConnection ? loadConnection() : null
const preloadedTerminal = terminalID ? loadTerminal() : null
const preloadedSessionPanel = panel ? loadSessionPanel() : null
const preloadedApp = isMain ? loadApp() : null
const preloadedReader = isReader ? loadReader() : null
if (isReader || (isMain && params.has('openDocument'))) {
    performance.mark('document-launch')
    preloadLaunch(isReader ? GetReaderFile : undefined)
    void import('./components/MarkdownViewer/MarkdownViewer').catch(() => undefined)
    void import('./components/MarkdownViewer/markdownRenderer').catch(() => undefined)
}

const WorkspaceWindow = lazy(() => preloadedWorkspace ?? loadWorkspace())
const SettingsWindow = lazy(() => preloadedSettings ?? loadSettings())
const ConnectionWindow = lazy(() => preloadedConnection ?? loadConnection())
const NativeTerminal = lazy(() => preloadedTerminal ?? loadTerminal())
const SessionPanelWindow = lazy(() => preloadedSessionPanel ?? loadSessionPanel())
const App = lazy(() => preloadedApp ?? loadApp())
const ReaderWindow = lazy(() => preloadedReader ?? loadReader())

export default function WindowRoot() {
    if (isReader) return <ReaderWindow/>
    if (isApproval) return <WorkspaceWindow/>
    if (isSettings) return <SettingsWindow/>
    if (documentSession) return <WorkspaceWindow document={{sessionId: documentSession, path: params.get('path') || '', profileId: params.get('profile') || ''}}/>
    if (isConnection && form) return <ConnectionWindow kind={form} id={params.get('id') || ''}/>
    if (terminalID) return <NativeTerminal id={terminalID}/>
    if (panel) return <SessionPanelWindow id={params.get(panel)!} kind={panel}/>
    return <App/>
}
