import { useId } from 'react'

/**
 * Flat, crisp fishing-net emblem (rope lattice + four corner eyelets + </> knot).
 * No glow, no blur filter, no text — same geometry as assets/brand/netty-net.svg,
 * rendered in the warm terracotta accent used across the UI.
 */
export function BrandEmblem({ size = 32 }: { size?: number }): React.JSX.Element {
  const gradientId = useId()
  return (
    <svg
      aria-label="Netty Code fishing-net emblem"
      className="brand-emblem"
      style={{ width: size, height: size }}
      width={size}
      height={size}
      viewBox="0 0 256 256"
      fill="none"
    >
      <defs>
        <linearGradient id={gradientId} x1="36" y1="26" x2="224" y2="232" gradientUnits="userSpaceOnUse">
          <stop stopColor="#F6A888" />
          <stop offset=".48" stopColor="#E5805F" />
          <stop offset="1" stopColor="#CC6242" />
        </linearGradient>
      </defs>
      <g stroke={`url(#${gradientId})`} strokeLinecap="round" strokeLinejoin="round">
        <path
          d="M45 44C80 27 176 27 211 44M212 45C229 80 229 176 212 211M211 212C176 229 80 229 45 212M44 211C27 176 27 80 44 45"
          strokeWidth="15"
        />
        <path d="M50 50L206 206M206 50L50 206M50 128L128 50L206 128L128 206L50 128Z" strokeWidth="9" />
        <path d="M103 109L84 128L103 147M153 109L172 128L153 147M141 96L115 160" strokeWidth="15" />
      </g>
      <g className="brand-eyelets" fill="#241711" stroke={`url(#${gradientId})`} strokeWidth="10">
        <circle cx="44" cy="44" r="18" />
        <circle cx="212" cy="44" r="18" />
        <circle cx="44" cy="212" r="18" />
        <circle cx="212" cy="212" r="18" />
      </g>
    </svg>
  )
}