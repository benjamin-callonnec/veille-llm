import { type MouseEvent, useState } from "react";

const CONTROLS = "a, button, input, select, textarea, [role='button'], .ltx_note";

/**
 * A click on the paper shows its hidden toolbar, another hides it, as on a reading device.
 * Clicks that do something else (a link, a control, the end of a text selection) never count.
 */
export function useTapToShow(): [boolean, (e: MouseEvent) => void] {
  const [shown, setShown] = useState(false);
  const onClick = (e: MouseEvent) => {
    if ((e.target as Element).closest?.(CONTROLS)) return;
    if (window.getSelection()?.toString()) return;
    setShown((s) => !s);
  };
  return [shown, onClick];
}
