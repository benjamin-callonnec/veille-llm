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
  const toggled = useRef(false); // by the last single click, so a double-click undoes only that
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
    if (e.detail !== 1) return;
    toggled.current = counts(e) && !selected.current && !window.getSelection()?.toString();
    if (toggled.current) setShown((s) => !s);
  };
  const onDoubleClick = () => {
    if (toggled.current) setShown((s) => !s); // its first click toggled: undo it
    toggled.current = false;
  };
  return { shown, onMouseDown, onClick, onDoubleClick };
}
