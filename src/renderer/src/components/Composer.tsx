import { ArrowUp, AtSign, AudioLines, FileText, Folder, FolderOpen, Lock, Mic, ShieldCheck, Sparkles, Square, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ContextPin } from '@shared/types'
import { ChatAgentToggle } from '../features/chat/ChatAgentToggle'
import { ProviderModelPicker } from '../features/chat/ProviderModelPicker'
import { ReasoningSelector } from '../features/chat/ReasoningSelector'
import { filterSlashCommands, runSlashCommand } from '../lib/slashCommands'
import { PERMISSION_LABELS, useAppStore } from '../stores/appStore'
import { useChatStore } from '../stores/chatStore'
import { flattenFiles, flattenFolders, useWorkspaceStore } from '../stores/workspaceStore'

interface MentionSuggestion {
  path: string
  kind: 'file' | 'folder'
  name: string
}

function findMention(value: string, caret: number): { start: number; query: string } | null {
  const before = value.slice(0, caret)
  const at = before.lastIndexOf('@')
  if (at < 0) return null
  if (at > 0 && !/\s/.test(before[at - 1])) return null
  const query = before.slice(at + 1)
  if (/\s/.test(query)) return null
  return { start: at, query }
}

export function Composer({ compact = false }: { compact?: boolean }): React.JSX.Element {
  const [value, setValue] = useState('')
  const [mention, setMention] = useState<{ start: number; query: string } | null>(null)
  const [highlight, setHighlight] = useState(0)
  const [slashIndex, setSlashIndex] = useState(0)
  const [listening, setListening] = useState(false)
  const textarea = useRef<HTMLTextAreaElement>(null)
  const recognition = useRef<{ stop(): void } | null>(null)

  const toggleDictation = (): void => {
    const Speech = (window as unknown as { SpeechRecognition?: new () => any; webkitSpeechRecognition?: new () => any })
    const Engine = Speech.SpeechRecognition ?? Speech.webkitSpeechRecognition
    if (!Engine) {
      showToast('Dictation needs the Web Speech API (unavailable here) or a configured Whisper STT endpoint.')
      return
    }
    if (listening && recognition.current) {
      recognition.current.stop()
      setListening(false)
      return
    }
    try {
      const rec = new Engine()
      rec.lang = 'en-US'
      rec.interimResults = false
      rec.continuous = false
      rec.onresult = (event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }): void => {
        const text = Array.from(event.results)
          .map((result) => result[0]?.transcript ?? '')
          .join(' ')
          .trim()
        if (text) setValue((prev) => (prev ? `${prev} ${text}` : text))
      }
      rec.onerror = (event: { error?: string }): void => {
        setListening(false)
        showToast(`Dictation error: ${event.error ?? 'unknown'} — configure a Whisper STT endpoint for offline dictation.`)
      }
      rec.onend = (): void => setListening(false)
      recognition.current = rec
      rec.start()
      setListening(true)
    } catch (error) {
      setListening(false)
      showToast(`Dictation unavailable: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const { cancel, activeStreamId, starting, send, steer, queuedSteer, mode } = useChatStore()
  const { puter, openSettings, chooseWorkspace, showToast, settings, cyclePermissionMode, skillsCatalog, refreshSkills, restricted, composerDraft, setComposerDraft } = useAppStore()
  void restricted

  // Explore templates and starter prompts seed the composer once through appStore.composerDraft.
  useEffect(() => {
    if (!composerDraft) return
    setValue(composerDraft)
    setComposerDraft(null)
    requestAnimationFrame(() => textarea.current?.focus())
  }, [composerDraft, setComposerDraft])
  const { pins, addPin, removePin, tree, info } = useWorkspaceStore()

  const suggestions = useMemo<MentionSuggestion[]>(() => {
    if (!mention || !info) return []
    const query = mention.query.toLowerCase()
    const files = flattenFiles(tree)
      .filter((file) => file.path.toLowerCase().includes(query))
      .slice(0, 8)
      .map((file) => ({ path: file.path, name: file.name, kind: 'file' as const }))
    const folders = query
      ? flattenFolders(tree)
          .filter((dir) => dir.path.toLowerCase().includes(query))
          .slice(0, 3)
          .map((dir) => ({ path: dir.path, name: dir.name, kind: 'folder' as const }))
      : []
    return [...folders, ...files].slice(0, 9)
  }, [mention, tree, info])

  const busy = Boolean(activeStreamId) || starting
  const puterUnlocked = Boolean(puter?.privateBuild && puter.signedIn && puter.allowed)
  const permissionMode = settings?.permissionMode ?? 'ask'

  // Slash command palette (fuzzy prefix match on the command name while typing "/…").
  const slashActive = value.startsWith('/') && !value.includes('\n')
  const slashBody = slashActive ? value.slice(1) : ''
  const slashHasSpace = /\s/.test(slashBody)
  const slashMenu = useMemo(() => {
    if (!slashActive || slashHasSpace || busy) return [] as { name: string; description: string; kind: 'command' | 'skill' }[]
    const q = slashBody.trim().toLowerCase()
    const commands = filterSlashCommands(q).map((command) => ({ name: command.name, description: command.description, kind: 'command' as const }))
    const disabled = new Set((settings?.disabledSkills ?? []).map((name) => name.toLowerCase()))
    const skills = skillsCatalog
      .filter((skill) => skill.enabled !== false && !disabled.has(skill.name.toLowerCase()))
      .filter((skill) => !q || skill.name.toLowerCase().includes(q) || skill.description.toLowerCase().includes(q))
      .slice(0, 6)
      .map((skill) => ({ name: skill.name, description: `Skill${skill.plugin ? ` (plugin: ${skill.plugin})` : ''} · ${skill.description}`, kind: 'skill' as const }))
    return [...commands, ...skills]
  }, [slashActive, slashHasSpace, busy, slashBody, skillsCatalog, settings?.disabledSkills])
  const slashOpen = slashMenu.length > 0
  const slashSelected = Math.min(slashIndex, Math.max(0, slashMenu.length - 1))

  const executeSkill = async (name: string, args: string): Promise<void> => {
    setMention(null)
    setSlashIndex(0)
    try {
      const body = await window.netty.skills.read(name)
      setValue(`Use the "${name}" skill.\n\n${body}${args.trim() ? `\n\n${args.trim()}` : ''}`)
      requestAnimationFrame(() => textarea.current?.focus())
      showToast(`Skill loaded into the prompt: ${name}`)
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error))
    }
  }

  const executeSlash = async (name: string, args: string): Promise<void> => {
    setValue('')
    setMention(null)
    setSlashIndex(0)
    const result = await runSlashCommand(name, args)
    if (typeof result === 'string') showToast(result)
  }

  const executePalette = async (name: string, kind: 'command' | 'skill', args: string): Promise<void> => {
    if (kind === 'skill') await executeSkill(name, args)
    else await executeSlash(name, args)
  }

  const submit = (): void => {
    if (busy) {
      if (value.trim()) {
        // Mid-turn steering: Enter while streaming queues the instruction for the next step.
        void steer(value)
        setValue('')
        setMention(null)
      }
      return
    }
    if (!value.trim()) return
    if (slashActive) {
      const body = value.slice(1).trim()
      const [name, ...rest] = body.split(/\s+/)
      if (name) {
        const command = filterSlashCommands(name).find((item) => item.name === name.toLowerCase())
        if (command) void executeSlash(command.name, rest.join(' '))
        else void executeSkill(name, rest.join(' '))
        return
      }
    }
    void send(value)
    setValue('')
    setMention(null)
  }

  const applyPin = (suggestion: MentionSuggestion): void => {
    addPin({ path: suggestion.path, kind: suggestion.kind })
    if (mention) {
      const caret = textarea.current?.selectionStart ?? value.length
      const next = `${value.slice(0, mention.start)}${value.slice(caret)}`.replace(/ {2,}/g, ' ')
      setValue(next)
      setMention(null)
      requestAnimationFrame(() => {
        textarea.current?.focus()
        const pos = mention.start
        textarea.current?.setSelectionRange(pos, pos)
      })
    }
  }

  const openMentionMenu = (): void => {
    if (!info) {
      void chooseWorkspace()
      return
    }
    const caret = textarea.current?.selectionStart ?? value.length
    const next = `${value.slice(0, caret)}@${value.slice(caret)}`
    setValue(next)
    setMention({ start: caret, query: '' })
    setHighlight(0)
    requestAnimationFrame(() => {
      textarea.current?.focus()
      textarea.current?.setSelectionRange(caret + 1, caret + 1)
    })
  }

  const onTextChange = (next: string, caret: number): void => {
    setValue(next)
    const found = findMention(next, caret)
    setMention(found)
    if (found) setHighlight(0)
    setSlashIndex(0)
    if (next.startsWith('/') && !value.startsWith('/')) void refreshSkills()
  }

  const pinLabel = (pin: ContextPin): string => `${pin.kind === 'folder' ? 'folder/' : ''}${pin.path}`

  return (
    <div className={`composer ${compact ? 'compact' : 'prompt-box'}`}>
      {pins.length > 0 && (
        <div className="pin-bar" aria-label="Pinned workspace context">
          {pins.map((pin) => (
            <span key={`${pin.kind}:${pin.path}`} className="pin-chip">
              {pin.kind === 'folder' ? <Folder /> : <FileText />}
              <span className="pin-path">{pinLabel(pin)}</span>
              <button
                aria-label={`Remove ${pin.path} from context`}
                onClick={() => removePin(pin.path)}
              >
                <X />
              </button>
            </span>
          ))}
        </div>
      )}
      <div className="composer-input">
        {queuedSteer && (
          <div className="steer-chip" role="status" title="Send another message while Netty works to steer the next step">
            Queued for next step: “{queuedSteer}”
          </div>
        )}
        <textarea
          ref={textarea}
          rows={compact ? 1 : 2}
          value={value}
          placeholder={
            compact
              ? mode === 'chat'
                ? 'Reply… (Chat mode — conversational)'
                : 'Reply… (Ctrl+K search · @ context)'
              : 'How can I help you today?'
          }
          onChange={(event) => onTextChange(event.target.value, event.target.selectionStart)}
          onKeyDown={(event) => {
            if (slashOpen) {
              if (event.key === 'ArrowDown') {
                event.preventDefault()
                setSlashIndex((index) => (index + 1) % slashMenu.length)
                return
              }
              if (event.key === 'ArrowUp') {
                event.preventDefault()
                setSlashIndex((index) => (index + slashMenu.length - 1) % slashMenu.length)
                return
              }
              if (event.key === 'Enter' || event.key === 'Tab') {
                event.preventDefault()
                const chosen = slashMenu[slashSelected]
                void executePalette(chosen.name, chosen.kind, '')
                return
              }
              if (event.key === 'Escape') {
                event.preventDefault()
                setValue('')
                return
              }
            }
            if (mention && suggestions.length) {
              if (event.key === 'ArrowDown') {
                event.preventDefault()
                setHighlight((index) => (index + 1) % suggestions.length)
                return
              }
              if (event.key === 'ArrowUp') {
                event.preventDefault()
                setHighlight((index) => (index + suggestions.length - 1) % suggestions.length)
                return
              }
              if (event.key === 'Enter' || event.key === 'Tab') {
                event.preventDefault()
                applyPin(suggestions[Math.min(highlight, suggestions.length - 1)])
                return
              }
              if (event.key === 'Escape') {
                event.preventDefault()
                setMention(null)
                return
              }
            }
            if (event.key === 'Escape' && mention) {
              setMention(null)
              return
            }
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault()
              submit()
            }
          }}
        />
        {slashOpen && (
          <div className="slash-menu" role="listbox" aria-label="Slash commands">
            <div className="slash-menu-head">Slash commands</div>
            {slashMenu.slice(0, 10).map((command, index) => (
              <button
                key={command.name}
                role="option"
                aria-selected={index === slashSelected}
                className={index === slashSelected ? 'active' : ''}
                onMouseDown={(event) => {
                  event.preventDefault()
                  void executePalette(command.name, command.kind, '')
                }}
                onMouseEnter={() => setSlashIndex(index)}
              >
                <span className="slash-name">/{command.name}</span>
                <span className="slash-desc">{command.description}</span>
              </button>
            ))}
          </div>
        )}
        {mention && (
          <div className="mention-menu" role="listbox" aria-label="Pin workspace context">
            {!info && <div className="mention-empty">Open a workspace folder to pin context.</div>}
            {info && suggestions.length === 0 && (
              <div className="mention-empty">No workspace files match “{mention.query}”.</div>
            )}
            {suggestions.map((suggestion, index) => (
              <button
                key={`${suggestion.kind}:${suggestion.path}`}
                role="option"
                aria-selected={index === highlight}
                className={index === highlight ? 'active' : ''}
                onMouseDown={(event) => {
                  event.preventDefault()
                  applyPin(suggestion)
                }}
                onMouseEnter={() => setHighlight(index)}
              >
                {suggestion.kind === 'folder' ? <Folder /> : <FileText />}
                <span className="mention-name">{suggestion.name}</span>
                <span className="mention-path">{suggestion.path}</span>
                <span className="mention-kind">{suggestion.kind}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      {compact ? (
        <div className="composer-toolbar">
        <div className="composer-tools">
          <ChatAgentToggle />
          {mode === 'agent' && (
            <button
              className={`permission-pill mode-${permissionMode}`}
              title={`Permission mode: ${PERMISSION_LABELS[permissionMode]} — click or press Shift+Tab to cycle`}
              onClick={() => void cyclePermissionMode()}
            >
              <ShieldCheck />
              <span>{PERMISSION_LABELS[permissionMode]}</span>
            </button>
          )}
          <button
            className="tool-btn"
            title={info ? 'Attach context (@file or @folder)' : 'Choose a workspace folder first'}
            aria-label="Attach context"
            onClick={openMentionMenu}
          >
            <AtSign />
          </button>
          <button
            className="tool-btn"
            title={info ? `Workspace: ${info.name} (click to switch)` : 'Select workspace folder'}
            aria-label={info ? `Workspace ${info.name}` : 'Select workspace folder'}
            onClick={() => void chooseWorkspace()}
          >
            <FolderOpen />
          </button>
          {puter?.privateBuild && (
            <button
              className={`puter-chip ${puterUnlocked ? 'unlocked' : ''}`}
              title={
                puterUnlocked
                  ? 'Private Developer Workspace unlocked — Puter User-Pays models available'
                  : 'Private Developer Workspace locked — open Settings to connect an allowlisted Puter account'
              }
              onClick={() => openSettings(true, 'workspace')}
            >
              {puterUnlocked ? <Sparkles /> : <Lock />}
              <span>{puterUnlocked ? 'Puter · unlocked' : 'Puter · locked'}</span>
            </button>
          )}
        </div>
        <div className="composer-controls">
          <ProviderModelPicker />
          <ReasoningSelector />
          <button
            className={`send-button ${busy ? 'stop' : ''}`}
            aria-label={busy ? 'Stop response' : 'Send message'}
            title={busy ? 'Stop response' : 'Send message'}
            disabled={!busy && !value.trim()}
            onClick={() => (busy ? void cancel() : submit())}
          >
            {busy ? <Square /> : <ArrowUp />}
          </button>
        </div>
        </div>
      ) : (
        <div className="prompt-row">
          <button
            className="prompt-plus"
            title={info ? 'Add files, images or @ context' : 'Select a workspace folder to attach @ context'}
            aria-label="Add context or attachments"
            onClick={openMentionMenu}
          >
            +
          </button>
          <div className="prompt-right">
            {listening && <span className="voice-dot" title="Dictation is active" />}
            <button
              className={`prompt-icon ${listening ? 'listening' : ''}`}
              title={listening ? 'Stop dictation' : 'Dictation (microphone)'}
              aria-label="Dictation"
              onClick={toggleDictation}
            >
              <Mic />
            </button>
            <button
              className="prompt-icon"
              title="Voice mode (Talk to Netty)"
              aria-label="Voice mode"
              onClick={() => showToast('Voice mode needs a local TTS/STT endpoint — not configured in this build.')}
            >
              <AudioLines />
            </button>
            <button
              className={`send-button ${busy ? 'stop' : ''}`}
              aria-label={busy ? 'Stop response' : 'Send message'}
              title={busy ? 'Stop response' : 'Send message'}
              disabled={!busy && !value.trim()}
              onClick={() => (busy ? void cancel() : submit())}
            >
              {busy ? <Square /> : <ArrowUp />}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}