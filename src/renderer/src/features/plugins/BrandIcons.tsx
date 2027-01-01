/**
 * Offline, full-colour brand marks drawn locally as inline SVG (no remote images, CSP-safe).
 * They are simplified geometric interpretations used purely to identify directory entries.
 */

const BRAND_IDS = new Set([
  'github',
  'gdrive',
  'gmail',
  'gcal',
  'gsheets',
  'slack',
  'notion',
  'figma',
  'linear',
  'discord',
  'dropbox',
  'jira',
  'trello',
  'asana',
  'stripe',
  'postgres',
  'docker',
  'brave',
  'playwright'
])

export function isBrandIcon(id: string): boolean {
  return BRAND_IDS.has(id)
}

export function BrandIcon({ id }: { id: string }): React.JSX.Element {
  switch (id) {
    case 'github':
      return (
        <svg viewBox="0 0 40 40" aria-hidden="true">
          <rect width="40" height="40" rx="10" fill="#24292F" />
          <path d="M11.5 14.5l3.2-4.4 4.3 1.9zM28.5 14.5l-3.2-4.4-4.3 1.9z" fill="#f6f8fa" />
          <circle cx="20" cy="21.5" r="9.2" fill="#f6f8fa" />
          <circle cx="16.6" cy="20.4" r="1.9" fill="#24292F" />
          <circle cx="23.4" cy="20.4" r="1.9" fill="#24292F" />
          <path d="M17.4 25.2c1.7 1.3 3.5 1.3 5.2 0" stroke="#24292F" strokeWidth="1.5" strokeLinecap="round" fill="none" />
        </svg>
      )
    case 'gdrive':
      return (
        <svg viewBox="0 0 40 40" aria-hidden="true">
          <rect width="40" height="40" rx="10" fill="#ffffff" />
          <path d="M20 8.5L8.5 28.5" stroke="#00AC47" strokeWidth="4.4" strokeLinecap="round" />
          <path d="M20 8.5l11.5 20" stroke="#FFBA00" strokeWidth="4.4" strokeLinecap="round" />
          <path d="M9.5 28.8h21" stroke="#2684FC" strokeWidth="4.4" strokeLinecap="round" />
        </svg>
      )
    case 'gmail':
      return (
        <svg viewBox="0 0 40 40" aria-hidden="true">
          <rect width="40" height="40" rx="10" fill="#ffffff" />
          <path d="M6 14.5v12.2c0 1 .8 1.8 1.8 1.8h2.7V18.2z" fill="#4285F4" />
          <path d="M34 14.5v12.2c0 1-.8 1.8-1.8 1.8h-2.7V18.2z" fill="#34A853" />
          <path d="M10.5 11.5h19l4.5 3.6-14 10.4-14-10.4z" fill="#EA4335" />
          <path d="M10.5 28.5V16.6l9.5 7 9.5-7v11.9z" fill="#ffffff" />
          <path d="M6 14.5l4.5 3.6L20 26l9.5-7.9L34 14.5l-4.5-3H10.5z" fill="#EA4335" />
          <path d="M6 14.5l4.5 3.6V28.5H7.8A1.8 1.8 0 016 26.7z" fill="#C5221F" />
          <path d="M34 14.5l-4.5 3.6V28.5h2.7c1 0 1.8-.8 1.8-1.8z" fill="#C5221F" />
        </svg>
      )
    case 'gcal':
      return (
        <svg viewBox="0 0 40 40" aria-hidden="true">
          <rect width="40" height="40" rx="10" fill="#1A73E8" />
          <rect x="8" y="10" width="24" height="22" rx="3.5" fill="#ffffff" />
          <rect x="8" y="10" width="24" height="6" rx="3" fill="#4285F4" />
          <text x="20" y="27.5" textAnchor="middle" fontSize="12.5" fontWeight="700" fill="#1A73E8" fontFamily="Arial, Helvetica, sans-serif">
            31
          </text>
        </svg>
      )
    case 'gsheets':
      return (
        <svg viewBox="0 0 40 40" aria-hidden="true">
          <rect width="40" height="40" rx="10" fill="#0F9D58" />
          <path d="M13 7h9l6 6v20a1.5 1.5 0 01-1.5 1.5h-13A1.5 1.5 0 0112 33V8.5A1.5 1.5 0 0113.5 7z" fill="#ffffff" />
          <path d="M22 7l6 6h-6z" fill="#87CEAC" />
          <rect x="15.5" y="17" width="10" height="10" rx="1" fill="none" stroke="#0F9D58" strokeWidth="1.6" />
          <path d="M15.5 20.5h10M15.5 23.8h10M20.5 17v10" stroke="#0F9D58" strokeWidth="1.3" />
        </svg>
      )
    case 'slack':
      return (
        <svg viewBox="0 0 40 40" aria-hidden="true">
          <rect width="40" height="40" rx="10" fill="#ffffff" />
          <rect x="6" y="16.4" width="15.5" height="5" rx="2.5" fill="#36C5F0" />
          <rect x="18.5" y="18.8" width="15.5" height="5" rx="2.5" fill="#2EB67D" />
          <rect x="18.7" y="6" width="5" height="15.5" rx="2.5" fill="#ECB22E" />
          <rect x="16.3" y="18.5" width="5" height="15.5" rx="2.5" fill="#E01E5A" />
        </svg>
      )
    case 'notion':
      return (
        <svg viewBox="0 0 40 40" aria-hidden="true">
          <rect x="1.5" y="1.5" width="37" height="37" rx="9" fill="#ffffff" stroke="#191919" strokeWidth="2.6" />
          <text x="20.5" y="28.5" textAnchor="middle" fontSize="23" fontWeight="700" fill="#191919" fontFamily="Georgia, 'Times New Roman', serif">
            N
          </text>
        </svg>
      )
    case 'figma':
      return (
        <svg viewBox="0 0 40 40" aria-hidden="true">
          <rect width="40" height="40" rx="10" fill="#2C2C2C" />
          <path d="M14 8h6v8h-6a4 4 0 010-8z" fill="#F24E1E" />
          <path d="M20 8h6a4 4 0 010 8h-6z" fill="#FF7262" />
          <path d="M14 16h6v8h-6a4 4 0 010-8z" fill="#A259FF" />
          <circle cx="26" cy="20" r="4" fill="#1ABCFE" />
          <path d="M14 24h6v4a4 4 0 11-6-4z" fill="#0ACF83" />
        </svg>
      )
    case 'linear':
      return (
        <svg viewBox="0 0 40 40" aria-hidden="true">
          <rect width="40" height="40" rx="10" fill="#5E6AD2" />
          <path d="M9 22.5L17.5 31M9 16L24 31M11 11l18 18M16 9l15 15" stroke="#ffffff" strokeWidth="2.6" strokeLinecap="round" />
        </svg>
      )
    case 'discord':
      return (
        <svg viewBox="0 0 40 40" aria-hidden="true">
          <rect width="40" height="40" rx="10" fill="#5865F2" />
          <path d="M11 14.2c5.8-2.7 12.2-2.7 18 0 2 3.6 2.2 8.2.4 12.6-2.3 1.7-4.6 2.1-6.4 1.3l-1-1.9c-1.4.7-2.9.7-4 .7s-2.6 0-4-.7l-1 1.9c-1.8.8-4.1.4-6.4-1.3-1.8-4.4-1.6-9 .4-12.6z" fill="#ffffff" />
          <circle cx="15.6" cy="20.8" r="2" fill="#5865F2" />
          <circle cx="24.4" cy="20.8" r="2" fill="#5865F2" />
          <path d="M15.5 25.2c3 1.3 6 1.3 9 0" stroke="#5865F2" strokeWidth="1.5" strokeLinecap="round" fill="none" />
        </svg>
      )
    case 'dropbox':
      return (
        <svg viewBox="0 0 40 40" aria-hidden="true">
          <rect width="40" height="40" rx="10" fill="#0061FF" />
          <path d="M13 10l7 4.5-7 4.5-7-4.5zM27 10l7 4.5-7 4.5-7-4.5zM6 23.5L13 19l7 4.5-7 4.5zM27 19l7 4.5-7 4.5-7-4.5zM13 30.5l7 4.5 7-4.5-7-4z" fill="#ffffff" />
        </svg>
      )
    case 'jira':
      return (
        <svg viewBox="0 0 40 40" aria-hidden="true">
          <rect width="40" height="40" rx="10" fill="#0C66E4" />
          <path d="M20 7l10 10-10 10-4-4 6-6-6-6z" fill="#ffffff" />
          <path d="M11 23l4 4-3 3-4-4z" fill="#85B8FF" />
        </svg>
      )
    case 'trello':
      return (
        <svg viewBox="0 0 40 40" aria-hidden="true">
          <rect width="40" height="40" rx="10" fill="#0079BF" />
          <rect x="8" y="8" width="10.5" height="23" rx="2.5" fill="#ffffff" />
          <rect x="21.5" y="8" width="10.5" height="15" rx="2.5" fill="#ffffff" />
        </svg>
      )
    case 'asana':
      return (
        <svg viewBox="0 0 40 40" aria-hidden="true">
          <rect width="40" height="40" rx="10" fill="#ffffff" />
          <circle cx="20" cy="12.5" r="6" fill="#F06A6A" />
          <circle cx="12" cy="27" r="6" fill="#F06A6A" />
          <circle cx="28" cy="27" r="6" fill="#F06A6A" />
        </svg>
      )
    case 'stripe':
      return (
        <svg viewBox="0 0 40 40" aria-hidden="true">
          <rect width="40" height="40" rx="10" fill="#635BFF" />
          <text x="20" y="28.5" textAnchor="middle" fontSize="24" fontWeight="800" fill="#ffffff" fontFamily="Arial, Helvetica, sans-serif">
            S
          </text>
        </svg>
      )
    case 'postgres':
      return (
        <svg viewBox="0 0 40 40" aria-hidden="true">
          <rect width="40" height="40" rx="10" fill="#336791" />
          <ellipse cx="20" cy="11.5" rx="10" ry="4" fill="#ffffff" />
          <path d="M10 12v15.5c0 2.4 4.5 4.3 10 4.3s10-1.9 10-4.3V12" stroke="#ffffff" strokeWidth="2.4" fill="none" />
          <path d="M10 19.5c0 2.4 4.5 4.3 10 4.3s10-1.9 10-4.3" stroke="#ffffff" strokeWidth="2" fill="none" opacity="0.75" />
        </svg>
      )
    case 'docker':
      return (
        <svg viewBox="0 0 40 40" aria-hidden="true">
          <rect width="40" height="40" rx="10" fill="#2496ED" />
          <rect x="10" y="18" width="5" height="5" rx="1" fill="#ffffff" />
          <rect x="16" y="18" width="5" height="5" rx="1" fill="#ffffff" />
          <rect x="22" y="18" width="5" height="5" rx="1" fill="#ffffff" />
          <rect x="16" y="12" width="5" height="5" rx="1" fill="#ffffff" />
          <path d="M7 25c2 5 7 8 14 8 8 0 13-4 14.5-9.5-2-1.2-4.5-1.3-6.5-.2-1.2-2-3.4-2-4.5-.6z" fill="#ffffff" />
        </svg>
      )
    case 'brave':
      return (
        <svg viewBox="0 0 40 40" aria-hidden="true">
          <rect width="40" height="40" rx="10" fill="#FB542B" />
          <path d="M20 6l10.5 6.2-2.2 12.6L20 33.5l-8.3-8.7L9.5 12.2z" fill="#ffffff" />
          <path d="M20 12.5l5 3-1.2 6.2L20 25.3l-3.8-3.6-1.2-6.2z" fill="#FB542B" />
        </svg>
      )
    case 'playwright':
      return (
        <svg viewBox="0 0 40 40" aria-hidden="true">
          <rect width="40" height="40" rx="10" fill="#2EAD33" />
          <circle cx="14.5" cy="19" r="7" fill="#ffffff" />
          <circle cx="26" cy="19" r="7" fill="#ffffff" opacity="0.85" />
          <circle cx="12.8" cy="17.6" r="1.6" fill="#2EAD33" />
          <circle cx="16.4" cy="17.6" r="1.6" fill="#2EAD33" />
          <circle cx="24.4" cy="17.6" r="1.6" fill="#2EAD33" />
          <circle cx="28" cy="17.6" r="1.6" fill="#2EAD33" />
          <path d="M12 22.6c1.6 1.3 3.4 1.3 5 0M23.6 22.6c1.6 1.3 3.4 1.3 5 0" stroke="#2EAD33" strokeWidth="1.4" strokeLinecap="round" fill="none" />
        </svg>
      )
    default:
      return (
        <svg viewBox="0 0 40 40" aria-hidden="true">
          <rect width="40" height="40" rx="10" fill="#6f6860" />
          <circle cx="20" cy="20" r="8" fill="#f5f2ea" />
        </svg>
      )
  }
}
