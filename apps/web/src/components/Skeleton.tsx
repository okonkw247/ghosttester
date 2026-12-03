export function Skeleton() {
  return (
    <div role="status" aria-live="polite" className="mt-8 flex flex-col items-center gap-6">
      <span className="sr-only">Loading scan…</span>
      <div className="h-20 w-[4.5rem] animate-pulse-soft rounded-t-full bg-surface-2" />
      <div className="h-6 w-56 animate-pulse-soft rounded bg-surface-2" />
      <div className="h-3 w-full animate-pulse-soft rounded-full bg-surface-2" />
      <div className="h-40 w-full animate-pulse-soft rounded-2xl bg-surface" />
    </div>
  );
}
