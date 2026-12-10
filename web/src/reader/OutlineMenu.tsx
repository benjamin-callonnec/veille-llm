import { useEffect, useRef, useState } from "react";
import { IconButton } from "../components/Icon";
import type { OutlineEntry, PdfSource } from "./pdf/source";

export function OutlineMenu({
  source,
  onGo,
}: {
  source: Pick<PdfSource, "outline">;
  onGo(page: number): void;
}) {
  const [entries, setEntries] = useState<OutlineEntry[]>([]);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let current = true;
    source
      .outline()
      .then((e) => current && setEntries(e))
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [source]);

  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    const onPress = (e: MouseEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onPress);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onPress);
    };
  }, [open]);

  if (!entries.length) return null;
  return (
    <div ref={root} className="pdf-outline">
      <IconButton icon="outline" label="Outline" expanded={open} onClick={() => setOpen(!open)} />
      {open && (
        <ul>
          {entries.map((e, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: titles can repeat
            <li key={i}>
              <button
                type="button"
                onClick={() => {
                  onGo(e.page);
                  setOpen(false);
                }}
              >
                {e.title}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
