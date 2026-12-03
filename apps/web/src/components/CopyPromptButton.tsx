import { secondaryButton } from "./ErrorPanel";

/** Disabled until task 7 delivers fix prompts and the clipboard helper. */
export function CopyPromptButton({ disabled = true }: { disabled?: boolean }) {
  return (
    <button
      type="button"
      disabled={disabled}
      title={disabled ? "Fix prompts are not available yet" : undefined}
      className={`${secondaryButton} w-full`}
    >
      Copy fix prompt
    </button>
  );
}
