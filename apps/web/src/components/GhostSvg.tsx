/** The ghost, drawn inline. Decorative: the headings carry the meaning. */
export function GhostSvg({
  className = "h-20 w-[4.5rem]",
  sleepy = false,
}: {
  className?: string;
  sleepy?: boolean;
}) {
  return (
    <svg
      viewBox="0 0 64 72"
      className={`${className} fill-ghost`}
      aria-hidden="true"
      focusable="false"
      style={{
        filter: "drop-shadow(0 0 14px color-mix(in srgb, var(--color-ghost) 55%, transparent))",
      }}
    >
      <path d="M8 66V30C8 14 18 4 32 4s24 10 24 26v36l-8-8-8 8-8-8-8 8-8-8z" />
      {sleepy ? (
        <g className="stroke-bg" strokeWidth="3.5" strokeLinecap="round" fill="none">
          <path d="M19 31h10" />
          <path d="M35 31h10" />
        </g>
      ) : (
        <g className="fill-bg">
          <ellipse cx="24" cy="30" rx="4.5" ry="6" />
          <ellipse cx="40" cy="30" rx="4.5" ry="6" />
        </g>
      )}
    </svg>
  );
}
