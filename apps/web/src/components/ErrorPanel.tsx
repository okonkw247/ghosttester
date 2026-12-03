import type { ReactNode } from "react";
import { GhostSvg } from "./GhostSvg";

/** What happened, and what to do next. Message text is rendered as plain text. */
export function ErrorPanel({
  title,
  message,
  children,
}: {
  title: string;
  message: string;
  children?: ReactNode;
}) {
  return (
    <section
      role="alert"
      className="mx-auto mt-8 flex w-full flex-col items-center gap-4 rounded-2xl border border-border bg-surface p-6 text-center"
    >
      <GhostSvg sleepy className="h-14 w-12 opacity-80" />
      <h1 className="text-xl font-semibold">{title}</h1>
      <p className="text-muted wrap-anywhere">{message}</p>
      {children ? (
        <div className="flex w-full flex-col gap-3 sm:flex-row sm:justify-center">{children}</div>
      ) : null}
    </section>
  );
}

export const primaryButton =
  "inline-flex min-h-11 items-center justify-center rounded-xl bg-ghost px-5 font-semibold text-bg shadow-glow transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40 disabled:shadow-none";
export const secondaryButton =
  "inline-flex min-h-11 items-center justify-center rounded-xl border border-spirit px-5 font-semibold text-spirit transition-colors hover:bg-surface-2 disabled:cursor-not-allowed disabled:opacity-50";
