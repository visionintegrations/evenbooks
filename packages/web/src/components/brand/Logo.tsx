/**
 * Evenbooks interim logo: two equal rounded bars ("=": debits equal credits) + wordmark.
 * Same geometry as packages/webapp/src/components/Icons/EvenbooksWordmark.tsx.
 */
export function LogoMark({ className, title = 'Evenbooks' }: { className?: string; title?: string }) {
  return (
    <svg viewBox="0 0 44 44" className={className} role="img" aria-label={title}>
      <rect x="4" y="12" width="36" height="7" rx="3.5" fill="currentColor" />
      <rect x="4" y="25" width="36" height="7" rx="3.5" fill="currentColor" />
    </svg>
  );
}

export function Logo({ className }: { className?: string }) {
  return (
    <span className={className} style={{ display: 'inline-flex', alignItems: 'center', gap: '0.5em' }}>
      <LogoMark className="size-[1.6em]" title="" />
      <span style={{ fontWeight: 700, letterSpacing: '-0.02em' }}>Evenbooks</span>
    </span>
  );
}
