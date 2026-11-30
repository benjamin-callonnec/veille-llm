import { useState } from "react";
import { ENTRY_COUNT, idleHint, recoAt, shuffledOrder } from "../lib/hints";
import type { Available } from "../lib/tips";

/**
 * The placeholder of the empty composer: the first recommended next question when the tutor has
 * some (Tab fills it), otherwise a tip or the invitation. It never changes while the composer is
 * open; the tip is drawn again each time the composer opens (page refresh, catalogue to reader).
 */
export function useHint(
  have: Available,
  recommendations: string[],
): { text: string; reco: string | null } {
  // drawn once, with what exists at that moment: skills or reports arriving later change nothing
  const [idle] = useState(() => idleHint(0, have, shuffledOrder(ENTRY_COUNT)));
  const reco = recoAt(0, recommendations);
  return { text: reco ?? idle, reco };
}
