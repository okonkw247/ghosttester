import Link from "next/link";
import { Shell } from "../components/Shell";
import { GhostSvg } from "../components/GhostSvg";

export default function NotFound() {
  return (
    <Shell>
      <div className="flex flex-col items-center gap-4 text-center">
        <GhostSvg className="h-16 w-14" />
        <h1 className="text-2xl font-semibold">Nothing haunts this page</h1>
        <p className="text-muted">That address does not exist.</p>
        <Link
          href="/"
          className="inline-flex min-h-11 items-center rounded-xl bg-ghost px-5 font-semibold text-bg shadow-glow"
        >
          Back to the start
        </Link>
      </div>
    </Shell>
  );
}
