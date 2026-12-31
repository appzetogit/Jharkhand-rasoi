export function OrderButton({ href, compact = false }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={`jr-btn jr-btn-order${compact ? ' is-compact' : ''}`}>
      Order now
      {!compact && (
        <svg viewBox="0 0 22 12" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d="M0 6h20M15 1l5 5-5 5" /></svg>
      )}
    </a>
  )
}

export function PlayButton({ href, compact = false }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={`jr-btn jr-btn-play${compact ? ' is-compact' : ''}`} aria-label="Get it on Google Play">
      <svg viewBox="0 0 24 26" aria-hidden="true">
        <path fill="#00d0ff" d="M1.2.9C.9 1.2.8 1.7.8 2.3v21.4c0 .6.1 1.1.4 1.4L12.4 13z" />
        <path fill="#00f076" d="M16.1 9.3 3.2 1C2.4.5 1.6.4 1.2.9L12.4 13z" />
        <path fill="#ff3a44" d="M16.1 16.7 12.4 13 1.2 25.1c.4.5 1.2.4 2-.1z" />
        <path fill="#ffd500" d="m21.6 11.4-5.5-2.1L12.4 13l3.7 3.7 5.5-2.1c1.500-.900 1.500-2.300 0-3.200z" />
      </svg>
      <span><small>Get it on</small>Google Play</span>
    </a>
  )
}
