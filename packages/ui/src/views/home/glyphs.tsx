/**
 * Inline workshop glyphs for the home screen. 24×24 grid, 1.8 stroke,
 * round caps/joins — recreated from the design handoff's "Assets" section.
 * No external image files.
 */

const SPROUT_COLOR = 'var(--sage-deep)';

export function SproutGlyph() {
  return (
    <svg
      width={18}
      height={18}
      viewBox="0 0 24 24"
      fill="none"
      stroke={SPROUT_COLOR}
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 21 V11" />
      <path
        d="M12 14.4 C8.5 14.4 6.4 11.9 6.4 8.4 C9.9 8.4 12 10.9 12 14"
        fill={SPROUT_COLOR}
        fillOpacity={0.18}
      />
      <path
        d="M12 12.4 C15.5 12.4 17.6 9.9 17.6 6.4 C14.1 6.4 12 8.9 12 12"
        fill={SPROUT_COLOR}
        fillOpacity={0.18}
      />
    </svg>
  );
}
