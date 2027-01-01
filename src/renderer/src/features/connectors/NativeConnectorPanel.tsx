import { FolderOpen, Play, RefreshCw } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { McpConnectorStatus, NativeConnectorId, RobloxConnectorTransport } from '@shared/types'
import { Dropdown } from '../../components/Dropdown'
import { useAppStore } from '../../stores/appStore'

interface NativeConnectorPanelProps {
  connectorId: NativeConnectorId
  initialStatus?: McpConnectorStatus | null
  onStatusChange?: (status: McpConnectorStatus) => void
  /** Include the full loaded tool list with descriptions and JSON schema preview. */
  showTools?: boolean
  /** Settings layout uses wider fields; drawer layout is compact. */
  variant?: 'drawer' | 'settings'
}

const ROBLOX_TRANSPORT_OPTIONS = [
  {
    value: 'stdio',
    label: 'Official stdio bridge (mcp.bat)',
    description: 'Launches %LOCALAPPDATA%\\Roblox\\mcp.bat → StudioMCP.exe (recommended)'
  },
  {
    value: 'http',
    label: 'Streamable HTTP URL',
    description: 'Custom local endpoint, e.g. http://127.0.0.1:63652/mcp'
  }
]

const PANEL_COPY: Record<NativeConnectorId, { packName: string; endpointLabel: string; summary: string }> = {
  'roblox-studio': {
    packName: 'Roblox Studio tool pack',
    endpointLabel: 'Custom Studio MCP URL',
    summary:
      'Built-in Roblox Studio MCP client: defaults to Roblox’s official stdio bridge (%LOCALAPPDATA%\\Roblox\\mcp.bat), or switch to Streamable HTTP / SSE with a custom URL. Tools load live as mcp__roblox-studio__<tool>; permanent upload tools always require Ask approval.'
  },
  blender: {
    packName: 'Blender 3D tool pack',
    endpointLabel: 'Blender MCP server',
    summary:
      'Built-in stdio client for blender-mcp with the Blender add-on bridge on port 9877. Code-executing tools ask for approval (Allow for session available). Nothing inside the installation folder is modified.'
  }
}

export function NativeConnectorPanel({
  connectorId,
  initialStatus = null,
  onStatusChange,
  showTools = true,
  variant = 'drawer'
}: NativeConnectorPanelProps): React.JSX.Element {
  const settings = useAppStore((state) => state.settings)
  const updateSettings = useAppStore((state) => state.updateSettings)
  const showToast = useAppStore((state) => state.showToast)
  const [status, setStatus] = useState<McpConnectorStatus | null>(initialStatus)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const robloxPrefs = settings?.nativeConnectors?.roblox
  const blenderPrefs = settings?.nativeConnectors?.blender
  const [urlDraft, setUrlDraft] = useState(robloxPrefs?.url ?? '')
  const [transportDraft, setTransportDraft] = useState<RobloxConnectorTransport>(
    robloxPrefs?.transport === 'http' ? 'http' : 'stdio'
  )
  const [commandDraft, setCommandDraft] = useState(blenderPrefs?.command ?? '')
  const [portDraft, setPortDraft] = useState(blenderPrefs?.env?.BLENDER_MCP_PORT ?? '9877')
  const [blenderPathDraft, setBlenderPathDraft] = useState(blenderPrefs?.env?.BLENDER_PATH ?? '')
  const [resourcesDraft, setResourcesDraft] = useState(blenderPrefs?.env?.BLENDER_USER_RESOURCES ?? '')

  useEffect(() => {
    if (robloxPrefs) setUrlDraft(robloxPrefs.url)
  }, [robloxPrefs?.url])

  useEffect(() => {
    if (robloxPrefs) setTransportDraft(robloxPrefs.transport === 'http' ? 'http' : 'stdio')
  }, [robloxPrefs?.transport])

  useEffect(() => {
    if (!blenderPrefs) return
    setCommandDraft(blenderPrefs.command)
    setPortDraft(blenderPrefs.env?.BLENDER_MCP_PORT ?? '9877')
    setBlenderPathDraft(blenderPrefs.env?.BLENDER_PATH ?? '')
    setResourcesDraft(blenderPrefs.env?.BLENDER_USER_RESOURCES ?? '')
  }, [blenderPrefs?.command, blenderPrefs?.env?.BLENDER_MCP_PORT, blenderPrefs?.env?.BLENDER_PATH, blenderPrefs?.env?.BLENDER_USER_RESOURCES])

  const applyStatus = (next: McpConnectorStatus | undefined | null): void => {
    if (!next) return
    setStatus(next)
    onStatusChange?.(next)
  }

  useEffect(() => {
    if (initialStatus) {
      setStatus(initialStatus)
      return
    }
    let alive = true
    void window.netty.connectors
      .status({ id: connectorId })
      .then((list) => {
        if (!alive) return
        const next = list[0] ?? null
        setStatus(next)
        if (next) onStatusChange?.(next)
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connectorId])

  const copy = PANEL_COPY[connectorId]
  const enabled = connectorId === 'roblox-studio' ? Boolean(robloxPrefs?.enabled) : Boolean(blenderPrefs?.enabled)
  const packEnabled = connectorId === 'roblox-studio' ? Boolean(robloxPrefs?.pack) : Boolean(blenderPrefs?.pack)
  const restricted = status?.state === 'restricted'
  const uvxMode = connectorId === 'blender' && commandDraft.trim().toLowerCase() === 'uvx'

  const refresh = async (): Promise<void> => {
    if (busy) return
    setBusy('refresh')
    setError(null)
    try {
      const next = await window.netty.connectors.reconnect(connectorId)
      applyStatus(next)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(null)
    }
  }

  const toggleEnabled = async (): Promise<void> => {
    if (busy) return
    const next = !enabled
    try {
      if (connectorId === 'roblox-studio') await updateSettings({ nativeConnectors: { roblox: { enabled: next } } })
      else await updateSettings({ nativeConnectors: { blender: { enabled: next } } })
      if (next) await refresh()
      else applyStatus(status ? { ...status, enabled: false, state: 'disabled', label: 'Disabled' } : null)
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err))
    }
  }

  const togglePack = async (): Promise<void> => {
    const next = !packEnabled
    try {
      if (connectorId === 'roblox-studio') await updateSettings({ nativeConnectors: { roblox: { pack: next } } })
      else await updateSettings({ nativeConnectors: { blender: { pack: next } } })
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err))
    }
  }

  const saveRoblox = async (overrides: Partial<{ transport: RobloxConnectorTransport; url: string }> = {}): Promise<void> => {
    if (busy) return
    setError(null)
    const transport = overrides.transport ?? transportDraft
    const url = (overrides.url ?? urlDraft).trim()
    if (transport === 'http' && !/^https?:\/\//i.test(url)) {
      setError('Roblox Studio endpoint must start with http:// or https://')
      return
    }
    try {
      await updateSettings({
        nativeConnectors: { roblox: { transport, ...(transport === 'http' ? { url } : {}) } }
      })
      await refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const changeRobloxTransport = (next: string): void => {
    const transport: RobloxConnectorTransport = next === 'http' ? 'http' : 'stdio'
    setTransportDraft(transport)
    void saveRoblox({ transport })
  }

  const saveBlender = async (overrides: Partial<{ command: string; port: string; blenderPath: string; resources: string }> = {}): Promise<void> => {
    if (busy) return
    setError(null)
    const command = (overrides.command ?? commandDraft).trim()
    const port = (overrides.port ?? portDraft).trim() || '9877'
    const blenderPath = (overrides.blenderPath ?? blenderPathDraft).trim()
    const resources = (overrides.resources ?? resourcesDraft).trim()
    const nextArgs = command.toLowerCase() === 'uvx' ? ['mcp-for-blender'] : []
    try {
      await updateSettings({
        nativeConnectors: {
          blender: {
            command,
            args: nextArgs,
            env: {
              ...(blenderPrefs?.env ?? {}),
              BLENDER_MCP_PORT: port,
              BLENDER_PATH: blenderPath,
              BLENDER_USER_RESOURCES: resources
            }
          }
        }
      })
      await refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const pickExecutable = async (): Promise<void> => {
    try {
      const picked = await window.netty.connectors.pickBlenderExecutable()
      if (!picked) return
      setCommandDraft(picked)
      await saveBlender({ command: picked })
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const openBlender = async (): Promise<void> => {
    setBusy('open')
    try {
      const result = await window.netty.connectors.openBlender()
      if (result.ok) showToast('Opening Blender… (wait for the MCP add-on to start, then click Reconnect / Refresh Tools).')
      else showToast(result.error ?? 'Could not open Blender.')
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(null)
    }
  }

  const toneClass = !status
    ? 'idle'
    : status.state === 'connected'
      ? 'on'
      : status.state === 'disabled' || status.state === 'restricted'
        ? 'off'
        : 'warn'

  return (
    <div className={`native-panel ${variant}`}>
      <div className="native-status-row">
        <span className={`native-state-dot ${toneClass}`} aria-hidden="true" />
        <div>
          <strong>{status?.label ?? 'Checking connection…'}</strong>
          {(status?.detail || error) && <small>{error ?? status?.detail}</small>}
        </div>
      </div>

      {(status?.error || error) && (status?.state === 'error' || status?.state === 'unreachable' || Boolean(error)) && (
        <details className="native-error-details">
          <summary>Error details{status?.state === 'error' ? ' (stderr)' : ''}</summary>
          <pre>{error ?? status?.error}</pre>
        </details>
      )}

      <p className="native-copy">{copy.summary}</p>

      <div className="plugins-drawer-toggle-row">
        <div>
          <strong>Enabled</strong>
          <small>When on, the connector loads its tools into Agent mode automatically (never under --restricted).</small>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          aria-label={`Enable ${status?.name ?? connectorId}`}
          className={`switch-pill ${enabled ? 'on' : ''}`}
          disabled={restricted}
          onClick={() => void toggleEnabled()}
        >
          <span />
        </button>
      </div>
      <div className="plugins-drawer-toggle-row">
        <div>
          <strong>{copy.packName}</strong>
          <small>When on, connected tools are sent directly in Agent mode and remain searchable via tool_search.</small>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={packEnabled}
          aria-label={copy.packName}
          className={`switch-pill ${packEnabled ? 'on' : ''}`}
          onClick={() => void togglePack()}
        >
          <span />
        </button>
      </div>

      {connectorId === 'roblox-studio' ? (
        <div className="native-config">
          <label className="field">
            <span>Transport</span>
            <Dropdown
              ariaLabel="Roblox Studio transport"
              className="field-dropdown"
              value={transportDraft}
              options={ROBLOX_TRANSPORT_OPTIONS}
              onChange={changeRobloxTransport}
              title="Roblox Studio transport"
            />
          </label>
          {transportDraft === 'http' ? (
            <label className="field">
              <span>
                {copy.endpointLabel} <small className="field-default">default http://127.0.0.1:63652/mcp</small>
              </span>
              <input
                value={urlDraft}
                spellCheck={false}
                placeholder="http://127.0.0.1:63652/mcp"
                aria-label="Roblox Studio MCP endpoint"
                disabled={restricted}
                onChange={(event) => setUrlDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    void saveRoblox()
                  }
                }}
              />
            </label>
          ) : (
            <p className="provider-doc">
              Uses Roblox’s official local stdio bridge: <code>%LOCALAPPDATA%\Roblox\mcp.bat</code> →{' '}
              <code>StudioMCP.exe</code>. The path is expanded from <code>LOCALAPPDATA</code> and launched with{' '}
              <code>cmd.exe /d /s /c &quot;cd /d &quot;&lt;dir&gt;&quot; &amp;&amp; .\mcp.bat&quot;</code>. If{' '}
              <code>mcp.bat</code> is missing, Netty Code falls back to the default Streamable HTTP URL (127.0.0.1:63652/mcp).
            </p>
          )}
          <p className="provider-doc">
            Handshake: initialize → notifications/initialized → tools/list. Timeouts: 15s connect/list, 30s tool call.
            {status?.transport === 'stdio' && ' Connected over the official stdio bridge.'}
            {status?.transport === 'http' && status.studioBridgeFound === false && ' mcp.bat was not found — using Streamable HTTP.'}
          </p>
          <div className="plugins-drawer-actions">
            <button type="button" className="primary-button small" disabled={busy !== null || restricted} onClick={() => void refresh()}>
              <RefreshCw className={busy === 'refresh' ? 'spin' : ''} /> {busy === 'refresh' ? 'Connecting…' : 'Reconnect / Refresh Tools'}
            </button>
            {transportDraft === 'http' && (
              <button type="button" className="secondary-button small" disabled={busy !== null || restricted || !urlDraft.trim()} onClick={() => void saveRoblox()}>
                Save URL &amp; reconnect
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="native-config">
          <div className="native-fields-grid">
            <label className="field">
              <span>Command</span>
              <input
                value={commandDraft}
                spellCheck={false}
                aria-label="Blender MCP command"
                disabled={restricted}
                onChange={(event) => setCommandDraft(event.target.value)}
              />
            </label>
            <label className="field">
              <span>Port (BLENDER_MCP_PORT)</span>
              <input
                value={portDraft}
                inputMode="numeric"
                aria-label="Blender MCP port"
                disabled={restricted}
                onChange={(event) => setPortDraft(event.target.value)}
              />
            </label>
          </div>
          <label className="field">
            <span>Blender executable (BLENDER_PATH)</span>
            <input
              value={blenderPathDraft}
              spellCheck={false}
              aria-label="Blender executable path"
              disabled={restricted}
              onChange={(event) => setBlenderPathDraft(event.target.value)}
            />
          </label>
          <label className="field">
            <span>Blender user resources (BLENDER_USER_RESOURCES)</span>
            <input
              value={resourcesDraft}
              spellCheck={false}
              aria-label="Blender user resources path"
              disabled={restricted}
              onChange={(event) => setResourcesDraft(event.target.value)}
            />
          </label>
          {status?.state === 'missing-executable' && (
            <div className="native-fallback-box" role="status">
              <strong>{status.label}</strong>
              <span>Pick the installed blender-mcp executable, or switch to the uvx mcp-for-blender command.</span>
            </div>
          )}
          <div className="plugins-drawer-actions">
            <button type="button" className="primary-button small" disabled={busy !== null || restricted} onClick={() => void refresh()}>
              <RefreshCw className={busy === 'refresh' ? 'spin' : ''} /> {busy === 'refresh' ? 'Connecting…' : 'Reconnect / Refresh Tools'}
            </button>
            <button
              type="button"
              className="secondary-button small"
              disabled={busy !== null || restricted || (status?.state !== 'waiting' && status?.state !== 'unreachable' && status?.state !== 'error')}
              title="Launch Blender with BLENDER_USER_RESOURCES so the MCP add-on can start"
              onClick={() => void openBlender()}
            >
              <Play /> {busy === 'open' ? 'Opening…' : 'Open Blender'}
            </button>
            <button type="button" className="ghost-button small" disabled={busy !== null || restricted} onClick={() => void pickExecutable()}>
              <FolderOpen /> Pick executable…
            </button>
            {!uvxMode && (
              <button
                type="button"
                className="ghost-button small"
                disabled={busy !== null || restricted}
                onClick={() => {
                  setCommandDraft('uvx')
                  void saveBlender({ command: 'uvx' })
                }}
              >
                Switch to uvx mcp-for-blender
              </button>
            )}
            <button type="button" className="secondary-button small" disabled={busy !== null || restricted} onClick={() => void saveBlender()}>
              Save &amp; reconnect
            </button>
          </div>
          <p className="provider-doc">
            Spawned from the main process with exactly BLENDER_MCP_PORT, BLENDER_PATH and BLENDER_USER_RESOURCES. The child
            process is terminated on disconnect and app quit. {uvxMode ? 'Using the uvx mcp-for-blender fallback.' : 'Local executable mode.'}
          </p>
        </div>
      )}

      {showTools && status && (
        <div className="native-tools">
          <div className="plugins-config-label">
            {status.state === 'connected' || status.state === 'waiting'
              ? `Loaded tools (${status.toolCount})`
              : status.state === 'restricted'
                ? 'Tools unavailable under --restricted'
                : 'No tools loaded'}
          </div>
          {status.tools.length === 0 ? (
            <p className="plugins-drawer-note">
              {status.state === 'connected' || status.state === 'waiting'
                ? 'The server answered but advertised no tools.'
                : 'Connect to load the tool list with descriptions and JSON schemas.'}
            </p>
          ) : (
            <div className="native-tool-list">
              {status.tools.map((tool) => (
                <details key={tool.name} className="native-tool">
                  <summary>
                    <code>{tool.name}</code>
                    {tool.annotations?.destructiveHint === true && <span className="model-tag warn">destructive</span>}
                    {tool.annotations?.readOnlyHint === true && <span className="model-tag ok">read-only</span>}
                  </summary>
                  <p>{tool.description || 'No description.'}</p>
                  {tool.inputSchema && <pre>{JSON.stringify(tool.inputSchema, null, 2)}</pre>}
                </details>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
