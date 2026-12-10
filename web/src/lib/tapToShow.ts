import { type MouseEvent, useEffect, useRef, useState } from "react";

const CONTROLS =
  "a, button, input, select, textarea, summary, label, [role='button'], [tabindex], .ltx_note";

/**
 * A click on the paper shows its hidden toolbar, another hides it, as on a reading device; it acts
 * at once. Clicks that do something else never count: a link or a control inside the paper, a
 * click that ends or clears a text selection, and a double-click (it selects a word: its first
 * click is undone). `reset` hides it again when it changes.
 */
export function useTapToShow(reset: unknown) {
  const [shown, setShown] = useState(false);
  const selected = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new paper starts with it hidden
  useEffect(() => setShown(false), [reset]);
  const counts = (e: MouseEvent) => {
    const control = (e.target as Element).closest?.(CONTROLS);
    return !(control && control !== e.currentTarget && e.currentTarget.contains(control));
  };
  const onMouseDown = () => {
    selected.current = Boolean(window.getSelection()?.toString());
  };
  const onClick = (e: MouseEvent) => {
    if (e.detail !== 1 || !counts(e) || selected.current) return;
    if (window.getSelection()?.toString()) return;
    setShown((s) => !s);
  };
  const onDoubleClick = (e: MouseEvent) => {
    if (counts(e)) setShown((s) => !s); // the first click of a double-click toggled: undo it
  };
  return { shown, onMouseDown, onClick, onDoubleClick };
}
