import { Check, ChevronDown } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { scrollIntoViewSafely } from '../lib/scroll'

export interface DropdownOption {
  value: string
  label: string
  description?: string
  icon?: ReactNode
  accent?: boolean
  disabled?: boolean
}

interface DropdownProps {
  value: string
  options: DropdownOption[]
  onChange: (value: string) => void
  ariaLabel: string
  className?: string
  menuClassName?: string
  renderTrigger?: (active: DropdownOption | undefined, open: boolean) => ReactNode
  header?: ReactNode
  footer?: ReactNode
  title?: string
  compact?: boolean
  searchable?: boolean
  /** Align the portaled menu to the trigger's right edge (default) or left edge. */
  align?: 'left' | 'right'
  /** Fixed menu width in px (defaults to max(trigger width, 240), clamped to viewport). */
  menuWidth?: number
}

interface MenuPosition {
  style: CSSProperties
  placement: 'up' | 'down'
}

/**
 * Accessible custom portal dropdown — replaces every native <select>.
 * The menu is rendered into document.body with fixed positioning so it can never be
 * clipped by scrolling settings panels, and it flips above/below the trigger based on space.
 */
export function Dropdown({
  value,
  options,
  onChange,
  ariaLabel,
  className = '',
  menuClassName = '',
  renderTrigger,
  header,
  footer,
  title,
  compact = false,
  searchable = false,
  align = 'right',
  menuWidth
}: DropdownProps): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const [position, setPosition] = useState<MenuPosition>({ style: {}, placement: 'down' })
  const [query, setQuery] = useState('')
  const wrapRef = useRef<HTMLDivElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const typeahead = useRef({ text: '', at: 0 })

  const visible = searchable && query.trim()
    ? options.filter((option) => `${option.label} ${option.description ?? ''} ${option.value}`.toLowerCase().includes(query.trim().toLowerCase()))
    : options

  const activeIndex = options.findIndex((option) => option.value === value)
  const activeOption = activeIndex >= 0 ? options[activeIndex] : undefined

  const openMenu = (): void => {
    const rect = triggerRef.current?.getBoundingClientRect()
    if (rect) {
      const vw = window.innerWidth
      const vh = window.innerHeight
      const width = Math.min(menuWidth ?? Math.max(rect.width, 240), vw - 16)
      let left = align === 'right' ? rect.right - width : rect.left
      left = Math.max(8, Math.min(left, vw - width - 8))
      const above = rect.top - 8
      const below = vh - rect.bottom - 8
      const up = above >= 260 && above > below
      const maxHeight = Math.max(150, Math.min(460, up ? above : below))
      setPosition({
        placement: up ? 'up' : 'down',
        style: {
          position: 'fixed',
          left,
          width,
          maxHeight,
          ...(up ? { bottom: vh - rect.top + 6 } : { top: rect.bottom + 6 })
        }
      })
    }
    const startIndex = options.findIndex((option) => option.value === value)
    setActive(startIndex >= 0 ? startIndex : Math.max(0, options.findIndex((option) => !option.disabled)))
    setQuery('')
    setOpen(true)
  }

  useEffect(() => {
    if (!open) return
    const onMouseDown = (event: MouseEvent): void => {
      const target = event.target as Node
      if (!wrapRef.current?.contains(target) && !menuRef.current?.contains(target)) setOpen(false)
    }
    const onResize = (): void => setOpen(false)
    document.addEventListener('mousedown', onMouseDown)
    window.addEventListener('resize', onResize)
    return () => {
      document.removeEventListener('mousedown', onMouseDown)
      window.removeEventListener('resize', onResize)
    }
  }, [open])

  useEffect(() => {
    if (!open) setQuery('')
  }, [open])

  useLayoutEffect(() => {
    if (!open) return
    const current = listRef.current?.querySelector<HTMLElement>('[data-active="true"]')
    // Never return scrollIntoView's result from an effect (it is a Promise in current Chromium).
    if (current) scrollIntoViewSafely(current, { block: 'nearest' })
  }, [open, active, visible.length])

  const focusTrigger = (): void => triggerRef.current?.focus()

  const selectIndex = (index: number): void => {
    const option = visible[index]
    if (!option || option.disabled) return
    onChange(option.value)
    setOpen(false)
    focusTrigger()
  }

  const onKeyDown = (event: React.KeyboardEvent): void => {
    const target = event.target as HTMLElement
    if (target.closest('.dropdown-header, .dropdown-footer') && event.key !== 'Escape') return
    if (target.tagName === 'INPUT' && event.key !== 'Escape') return
    if (!open) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        openMenu()
      }
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      setOpen(false)
      focusTrigger()
    } else if (event.key === 'ArrowDown') {
      event.preventDefault()
      setActive((index) => {
        let next = index
        for (let step = 0; step < visible.length; step += 1) {
          next = (next + 1) % visible.length
          if (!visible[next].disabled) break
        }
        return next
      })
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActive((index) => {
        let next = index
        for (let step = 0; step < visible.length; step += 1) {
          next = (next - 1 + visible.length) % visible.length
          if (!visible[next].disabled) break
        }
        return next
      })
    } else if (event.key === 'Home') {
      event.preventDefault()
      setActive(Math.max(0, visible.findIndex((option) => !option.disabled)))
    } else if (event.key === 'End') {
      event.preventDefault()
      const reversed = [...visible].reverse().findIndex((option) => !option.disabled)
      if (reversed >= 0) setActive(visible.length - 1 - reversed)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      selectIndex(active)
    } else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey && !searchable) {
      const now = Date.now()
      if (now - typeahead.current.at > 500) typeahead.current.text = ''
      typeahead.current.text += event.key.toLowerCase()
      typeahead.current.at = now
      const match = visible.findIndex((option) => option.label.toLowerCase().startsWith(typeahead.current.text))
      if (match >= 0) setActive(match)
    }
  }

  return (
    <div className={`dropdown ${className}`} ref={wrapRef} onKeyDown={onKeyDown}>
      <button
        ref={triggerRef}
        type="button"
        className={`dropdown-trigger ${compact ? 'compact' : ''}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        title={title ?? ariaLabel}
        onClick={() => (open ? setOpen(false) : openMenu())}
      >
        {renderTrigger ? (
          renderTrigger(activeOption, open)
        ) : (
          <>
            {activeOption?.icon}
            <span className="dropdown-trigger-label">{activeOption?.label ?? value}</span>
            <ChevronDown className={`dropdown-caret ${open ? 'rotated' : ''}`} />
          </>
        )}
      </button>
      {open &&
        createPortal(
          <div
            ref={menuRef}
            className={`dropdown-menu portal ${position.placement} ${menuClassName}`}
            style={position.style}
            role="listbox"
            aria-label={ariaLabel}
          >
            {title && <div className="dropdown-title">{title}</div>}
            {header}
            {searchable && (
              <div className="dropdown-search">
                <input
                  autoFocus
                  value={query}
                  placeholder="Search…"
                  aria-label={`Search ${ariaLabel}`}
                  onChange={(event) => {
                    setQuery(event.target.value)
                    setActive(0)
                  }}
                />
              </div>
            )}
            <div className="dropdown-options" ref={listRef}>
              {visible.map((option, index) => (
                <button
                  key={option.value}
                  type="button"
                  role="option"
                  aria-selected={option.value === value}
                  data-active={index === active}
                  disabled={option.disabled}
                  className={`dropdown-option ${index === active ? 'highlight' : ''} ${option.accent ? 'accent' : ''}`}
                  onMouseEnter={() => setActive(index)}
                  onClick={() => selectIndex(index)}
                >
                  {option.icon && <span className="dropdown-option-icon">{option.icon}</span>}
                  <span className="dropdown-option-text">
                    <span className="dropdown-option-label">{option.label}</span>
                    {option.description && <span className="dropdown-option-desc">{option.description}</span>}
                  </span>
                  {option.value === value && <Check className="dropdown-check" />}
                </button>
              ))}
              {visible.length === 0 && <div className="dropdown-empty">No matches</div>}
            </div>
            {footer}
          </div>,
          document.body
        )}
    </div>
  )
}