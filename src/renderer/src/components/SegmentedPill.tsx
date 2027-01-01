import type { CSSProperties, ReactNode } from 'react'

interface SegmentedPillProps<T extends string> {
  ariaLabel: string
  className?: string
  value: T
  options: { value: T; label: string; icon?: ReactNode; title?: string; disabled?: boolean }[]
  onChange(value: T): void
}

/** Compact segmented pill with a sliding thumb (150ms). Used for Chat | Agent and plugin filters. */
export function SegmentedPill<T extends string>({
  ariaLabel,
  className = '',
  value,
  options,
  onChange
}: SegmentedPillProps<T>): React.JSX.Element {
  const index = Math.max(
    0,
    options.findIndex((option) => option.value === value)
  )
  return (
    <div
      className={`seg-pill ${className}`}
      role="tablist"
      aria-label={ariaLabel}
      style={{ '--seg-count': options.length, '--seg-index': index } as CSSProperties}
    >
      <span className="seg-pill-thumb" aria-hidden="true" />
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="tab"
          aria-selected={option.value === value}
          className={option.value === value ? 'active' : ''}
          title={option.title}
          disabled={option.disabled}
          onClick={() => onChange(option.value)}
        >
          {option.icon}
          {option.label}
        </button>
      ))}
    </div>
  )
}
