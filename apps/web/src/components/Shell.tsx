import Link from "next/link";
import type { ReactNode } from "react";

export function Shell({ children, wide = false }: { children: ReactNode; wide?: boolean }) {
  return (
    <div className="min-h-dvh">
      <header className={`mx-auto w-full px-5 pt-4 ${wide ? "max-w-3xl" : "max-w-xl"}`}>
        <Link
          href="/"
          className="inline-flex min-h-11 items-center font-mono text-sm tracking-widest text-spirit uppercase"
        >
          GhostTester
        </Link>
      </header>
      <main
        className={`mx-auto flex w-full flex-col px-5 pt-4 pb-16 ${wide ? "max-w-3xl" : "max-w-xl"}`}
      >
        {children}
      </main>
    </div>
  );
}
