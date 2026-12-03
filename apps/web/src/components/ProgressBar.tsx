export function ProgressBar({ percent, caption }: { percent: number; caption: string }) {
  const value = Math.max(0, Math.min(100, Math.round(percent)));
  return (
    <div className="w-full">
      <div
        role="progressbar"
        aria-label="Scan progress"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={value}
        className="h-3 w-full overflow-hidden rounded-full bg-surface-2"
      >
        <div
          className="h-full rounded-full bg-gradient-to-r from-spirit to-ghost transition-[width] duration-500"
          style={{ width: `${value}%` }}
        >
          <div
            className="h-full w-full animate-shimmer rounded-full opacity-40"
            style={{
              backgroundImage:
                "linear-gradient(90deg, transparent, color-mix(in srgb, white 70%, transparent), transparent)",
              backgroundSize: "200% 100%",
            }}
          />
        </div>
      </div>
      <p className="mt-2 text-center font-mono text-sm text-muted">
        {value}%{caption ? ` · ${caption}` : ""}
      </p>
    </div>
  );
}
