import { type MouseEvent, useEffect, useRef, useState } from "react";

const CONTROLS =
  "a, button, input, select, textarea, summary, label, [role='button'], [tabindex], .ltx_note";
const DOUBLE_CLICK_MS = 250;

/**
 * A click on the paper shows its hidden toolbar, another hides it, as on a reading device.
 * Clicks that do something else never count: a link or a control, a double-click (it selects a
 * word), a click that ends or clears a text selection. `reset` hides it again when it changes.
 */
export function useTapToShow(reset: unknown) {
  const [shown, setShown] = useState(false);
  const selected = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new paper starts with it hidden
  useEffect(() => setShown(false), [reset]);
  useEffect(() => () => clearTimeout(timer.current), []);
  const onMouseDown = () => {
    selected.current = Boolean(window.getSelection()?.toString());
  };
  const onClick = (e: MouseEvent) => {
    clearTimeout(timer.current);
    const control = (e.target as Element).closest?.(CONTROLS);
    if (e.detail > 1 || (control && control !== e.currentTarget)) return;
    if (selected.current || window.getSelection()?.toString()) return;
    timer.current = setTimeout(() => setShown((s) => !s), DOUBLE_CLICK_MS);
  };
  return { shown, onMouseDown, onClick };
}
