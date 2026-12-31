import { useEffect, useRef } from "react";
import type { ViewId } from "./quests.ts";

/** What the switcher needs from the app. */
export type SwitcherProps = {
  views: Array<{ id: ViewId; name: string; group: string }>;
  current: ViewId;
  onChange: (id: ViewId) => void;
  open: boolean;
  setOpen: (open: boolean) => void;
};

/**
 * A floating layout switcher.
 *
 * It sits at the bottom of the frame and expands on hover or focus, so eleven
 * options do not cost eleven buttons of header space. `v` toggles it and digits
 * 1–9 pick a layout, so it is usable without a mouse; the hover is an
 * affordance, not the only route.
 */
export function ViewSwitcher({
  views,
  current,
  onChange,
  open,
  setOpen,
}: SwitcherProps) {
  const ref = useRef<HTMLDivElement | null>(null);

  // Escape closes it, and a click outside does too.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    const onClick = (event: MouseEvent) => {
      if (!ref.current) return;
      if (!ref.current.contains(event.target as Node)) setOpen(false);
    };
    globalThis.addEventListener("keydown", onKey);
    globalThis.addEventListener("mousedown", onClick);
    return () => {
      globalThis.removeEventListener("keydown", onKey);
      globalThis.removeEventListener("mousedown", onClick);
    };
  }, [setOpen]);

  const groups = [...new Set(views.map((view) => view.group))];
  const index = views.findIndex((view) => view.id === current) + 1;

  return (
    // Docked, not `fixed`: `position: fixed` inside this iframe resolves against
    // a containing block somewhere in the dashboard shell, which pinned the pill
    // to the bottom of the whole document. A bar outside the scroll area is
    // always on screen, whatever the frame does.
    <div
      ref={ref}
      className="relative flex justify-center"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)}
    >
      <div
        className={`absolute bottom-2 z-50 rounded-xl border border-border bg-card/95 shadow-lg backdrop-blur transition-all duration-150 ${
          open ? "max-w-[92vw] p-2" : "p-1.5"
        }`}
      >
        {!open ? (
          <button
            type="button"
            onClick={() => setOpen(true)}
            className="flex items-center gap-2 rounded-lg px-3 py-1.5 text-xs hover:bg-muted"
            title="Switch layout (v)"
          >
            <GridIcon />
            <span className="text-muted-foreground">layout</span>
            <span className="font-semibold">
              {views.find((view) => view.id === current)?.name}
            </span>
            <span className="text-muted-foreground">{index}/{views.length}</span>
            <span className="text-[10px] uppercase tracking-wide text-muted-foreground">
              v
            </span>
          </button>
        ) : (
          <div className="flex flex-col gap-1.5">
            {groups.map((group) => (
              <div key={group} className="flex items-center gap-1.5">
                <span className="w-12 shrink-0 text-[10px] uppercase tracking-wide text-muted-foreground">
                  {group}
                </span>
                <div className="flex flex-wrap gap-1">
                  {views
                    .filter((view) => view.group === group)
                    .map((view) => {
                      const n = views.findIndex((v) => v.id === view.id) + 1;
                      const active = view.id === current;
                      return (
                        <button
                          key={view.id}
                          type="button"
                          onClick={() => {
                            onChange(view.id);
                            setOpen(false);
                          }}
                          className={`flex items-center gap-1 rounded-md px-2 py-1 text-xs transition-colors ${
                            active
                              ? "bg-primary text-primary-foreground"
                              : "hover:bg-muted"
                          }`}
                        >
                          <span
                            className={`text-[10px] tabular-nums ${
                              active ? "opacity-70" : "text-muted-foreground"
                            }`}
                          >
                            {n}
                          </span>
                          {view.name}
                        </button>
                      );
                    })}
                </div>
              </div>
            ))}
            <p className="pt-0.5 text-[10px] text-muted-foreground">
              hover to keep open · digits pick · v toggles · Esc closes · keys work
              once the app has focus (click anywhere in it)
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

/** The little 2×2 mark that says "layouts". */
function GridIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" className="h-3.5 w-3.5">
      <g fill="none" stroke="currentColor" strokeWidth="1.4">
        <rect x="2" y="2" width="5" height="5" rx="1" />
        <rect x="9" y="2" width="5" height="5" rx="1" />
        <rect x="2" y="9" width="5" height="5" rx="1" />
        <rect x="9" y="9" width="5" height="5" rx="1" />
      </g>
    </svg>
  );
}
