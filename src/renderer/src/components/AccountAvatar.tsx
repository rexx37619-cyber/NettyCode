import type { AccountProfile } from '@shared/types'

export function initialsOf(name: string): string {
  const parts = name.trim().split(/[\s_-]+/).filter(Boolean)
  if (parts.length === 0) return 'NC'
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase()
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase()
}

/**
 * Account avatar: the cached Google picture (a CSP-safe data: URL) when present,
 * otherwise initials on the profile colour. Never loads an external image.
 */
export function AccountAvatar({
  profile,
  name,
  color = '#d47454',
  size = 28
}: {
  profile?: AccountProfile | null
  name?: string
  color?: string
  size?: number
}): React.JSX.Element {
  const label = profile?.name?.trim() || profile?.email?.trim() || name?.trim() || 'Guest'
  if (profile?.avatarDataUrl && profile.avatarDataUrl.startsWith('data:image/')) {
    return (
      <img
        className="avatar-badge avatar-img"
        src={profile.avatarDataUrl}
        alt=""
        width={size}
        height={size}
        style={{ width: size, height: size }}
        aria-hidden="true"
      />
    )
  }
  return (
    <span
      className="avatar-badge"
      style={{ width: size, height: size, background: profile?.kind === 'google' ? '#4285f4' : color, fontSize: Math.round(size * 0.4) }}
      aria-hidden="true"
    >
      {profile?.kind === 'google' ? initialsOf(label) : initialsOf(label)}
    </span>
  )
}
