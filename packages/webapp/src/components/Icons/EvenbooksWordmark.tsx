import { useAppName } from '@/utils/appName';
// Evenbooks: interim wordmark until the Phase 1 design system ships a final logo.
// The mark is two equal bars ("even" = balanced books: debits equal credits).
interface EvenbooksWordmarkProps extends React.SVGProps<SVGSVGElement> {
  /** Render only the square mark (no text), e.g. for the collapsed sidebar. */
  markOnly?: boolean;
}

export function EvenbooksWordmark({
  markOnly,
  ...props
}: EvenbooksWordmarkProps) {
  const appName = useAppName();
  if (markOnly) {
    return (
      <svg
        data-icon="evenbooks-mark"
        viewBox="0 0 44 44"
        width="44"
        height="44"
        {...props}
      >
        <desc>{appName}</desc>
        <rect x="4" y="12" width="36" height="7" rx="3.5" fill="currentColor" />
        <rect x="4" y="25" width="36" height="7" rx="3.5" fill="currentColor" />
      </svg>
    );
  }
  return (
    <svg
      data-icon="evenbooks"
      viewBox="0 0 250 44"
      width="214"
      height="37"
      {...props}
    >
      <desc>{appName}</desc>
      <rect x="2" y="12" width="36" height="7" rx="3.5" fill="currentColor" />
      <rect x="2" y="25" width="36" height="7" rx="3.5" fill="currentColor" />
      <text
        x="50"
        y="33"
        fill="currentColor"
        fontFamily="Inter, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif"
        fontSize="31"
        fontWeight="700"
        letterSpacing="-0.5"
        // A long name is squeezed to fit the logo instead of running out of it.
        textLength={appName.length > 9 ? 190 : undefined}
        lengthAdjust="spacingAndGlyphs"
      >
        {appName}
      </text>
    </svg>
  );
}
