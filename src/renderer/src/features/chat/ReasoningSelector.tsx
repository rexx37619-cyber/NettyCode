import { BrainCircuit, ChevronDown } from 'lucide-react'
import type { ReasoningLevel } from '@shared/types'
import { clampReasoningLevel, reasoningLevelsForModel } from '@shared/reasoning/policy'
import { Dropdown, type DropdownOption } from '../../components/Dropdown'
import { useAppStore } from '../../stores/appStore'

const LABELS: Record<ReasoningLevel, string> = {
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'XHigh',
  max: 'Max'
}

const SUBTITLES: Record<ReasoningLevel, string> = {
  minimal: 'Fastest responses — almost no extra thinking',
  low: 'Quick answers with light reasoning',
  medium: 'Balanced depth for everyday work',
  high: 'Deep multi-step reasoning',
  xhigh: 'Extra-deep reasoning for hard problems',
  max: 'Maximum effort — slowest, most thorough'
}

/** Rich reasoning / effort popover — custom styled (no native select) and limited to active-model levels. */
export function ReasoningSelector(): React.JSX.Element | null {
  const { settings, models, updateSettings } = useAppStore()
  if (!settings) return null
  const activeModel = models.find((model) => model.id === settings.modelId)
  const levels = activeModel
    ? activeModel.supportsReasoning
      ? activeModel.reasoningLevels
      : []
    : reasoningLevelsForModel(settings.modelId)
  if (levels.length === 0) return null
  const value = clampReasoningLevel(settings.modelId, settings.reasoningLevel)
  const fallback = activeModel?.defaultReasoningLevel ?? levels[0]
  const shown = levels.includes(value) ? value : levels.includes(fallback) ? fallback : levels[0]
  const labelsFor = (level: ReasoningLevel): string => LABELS[level]
  const options: DropdownOption[] = levels.map((level) => ({
    value: level,
    label: labelsFor(level),
    description: SUBTITLES[level]
  }))
  const topLevel = levels[levels.length - 1]

  return (
    <Dropdown
      ariaLabel="Reasoning effort"
      className="reasoning-dropdown"
      menuClassName="reasoning-menu"
      title="Reasoning effort"
      value={shown}
      options={options}
      onChange={(next) => {
        if (next !== shown) void updateSettings({ reasoningLevel: next as ReasoningLevel })
      }}
      renderTrigger={(_active, open) => (
        <>
          <BrainCircuit className="reasoning-icon" />
          <span className="reasoning-trigger-label">{labelsFor(shown)}</span>
          <ChevronDown className={`dropdown-caret ${open ? 'rotated' : ''}`} />
        </>
      )}
      header={
        <div className="reasoning-menu-head">
          <div className="reasoning-toggle-row">
            <span>
              <strong>Extended thinking</strong>
              <small>Ask the model for summarized reasoning (display: &quot;summarized&quot;).</small>
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={settings.showReasoning}
              aria-label="Extended thinking"
              className={`switch ${settings.showReasoning ? 'on' : ''}`}
              onClick={(event) => {
                event.stopPropagation()
                void updateSettings({ showReasoning: !settings.showReasoning })
              }}
            >
              <span />
            </button>
          </div>
          <div className="reasoning-menu-divider" />
        </div>
      }
      footer={
        <div className="reasoning-menu-foot">
          <span>
            Max effort for <code>{settings.modelId.split('/').pop()}</code>: <strong>{labelsFor(topLevel)}</strong>
          </span>
          <small>Only levels supported by the active model are listed.</small>
        </div>
      }
    />
  )
}