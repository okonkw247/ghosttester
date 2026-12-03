const RADIUS = 70;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

/** `pending` means the scanner has not scored this report yet. */
export function ScoreRing({
  value,
  label,
  pending,
}: {
  value: number;
  label: string;
  pending: boolean;
}) {
  const fraction = pending ? 0 : Math.max(0, Math.min(100, value)) / 100;
  return (
    <div
      className="relative mx-auto size-44 rounded-full shadow-glow-soft"
      role="img"
      aria-label={
        pending ? "Health score not available yet" : `Health score ${value} out of 100, ${label}`
      }
    >
      <svg viewBox="0 0 160 160" className="size-full -rotate-90" aria-hidden="true">
        <circle
          cx="80"
          cy="80"
          r={RADIUS}
          fill="none"
          strokeWidth="10"
          className="stroke-surface-2"
        />
        <circle
          cx="80"
          cy="80"
          r={RADIUS}
          fill="none"
          strokeWidth="10"
          strokeLinecap="round"
          className="stroke-spirit"
          strokeDasharray={CIRCUMFERENCE}
          strokeDashoffset={CIRCUMFERENCE * (1 - fraction)}
        />
      </svg>
      <div
        aria-hidden="true"
        className="absolute inset-3 flex flex-col items-center justify-center rounded-full bg-bg"
      >
        <span className="text-5xl font-bold tabular-nums">{pending ? "–" : value}</span>
        <span className="text-sm text-text">{pending ? "not scored yet" : label}</span>
      </div>
    </div>
  );
}
