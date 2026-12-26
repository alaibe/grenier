import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Keys } from "./keycap.tsx";

interface Tip {
  text: string;
  keys: string | undefined;
  x: number;
  y: number;
  /** Above the target, below it near the window's top, or beside it for `data-tip-side="end"` (the sidebar). */
  side: "above" | "below" | "end";
}

const DELAY_MS = 500;
const WARM_MS = 1000;

/**
 * Shows every `title` and `data-tip` as the system's tooltip, with `data-keys` as its shortcut (components/tooltip.md).
 * It comes at once on keyboard focus, or within 1s of the last one, else after 500ms of hover.
 */
export function TooltipLayer() {
  const [tip, setTip] = useState<Tip | null>(null);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let owner: Element | null = null;
    let warmUntil = 0;
    const hide = () => {
      clearTimeout(timer);
      if (owner instanceof HTMLElement && owner.dataset.title) {
        owner.setAttribute("title", owner.dataset.title);
        delete owner.dataset.title;
      }
      if (owner) warmUntil = Date.now() + WARM_MS;
      owner = null;
      setTip(null);
    };
    const show = (event: Event, delay: number) => {
      const element = (event.target as Element | null)?.closest?.("[title], [data-tip]");
      if (!element || element === owner) return;
      hide();
      const text = element.getAttribute("title") ?? element.getAttribute("data-tip") ?? "";
      if (!text) return;
      owner = element;
      if (element instanceof HTMLElement && element.hasAttribute("title")) {
        // Hides the title meanwhile, or the browser's own tooltip would show too.
        element.dataset.title = text;
        element.removeAttribute("title");
      }
      timer = setTimeout(
        () => {
          const box = element.getBoundingClientRect();
          const keys = element.getAttribute("data-keys") ?? undefined;
          if (element.getAttribute("data-tip-side") === "end") {
            setTip({ text, keys, x: box.right + 8, y: box.top + box.height / 2, side: "end" });
            return;
          }
          const below = box.top < 40;
          setTip({
            text,
            keys,
            x: Math.min(Math.max(box.left + box.width / 2, 150), window.innerWidth - 150),
            y: below ? box.bottom + 8 : box.top - 8,
            side: below ? "below" : "above",
          });
        },
        Date.now() < warmUntil ? 0 : delay,
      );
    };
    const over = (event: Event) => show(event, DELAY_MS);
    const focus = (event: Event) => {
      if ((event.target as Element).matches?.(":focus-visible")) show(event, 0);
    };
    const out = (event: Event) => {
      if (owner && !owner.contains((event as PointerEvent).relatedTarget as Node | null)) hide();
    };
    document.addEventListener("pointerover", over);
    document.addEventListener("pointerout", out);
    document.addEventListener("focusin", focus);
    document.addEventListener("focusout", hide);
    document.addEventListener("pointerdown", hide);
    window.addEventListener("scroll", hide, true);
    return () => {
      hide();
      document.removeEventListener("pointerover", over);
      document.removeEventListener("pointerout", out);
      document.removeEventListener("focusin", focus);
      document.removeEventListener("focusout", hide);
      document.removeEventListener("pointerdown", hide);
      window.removeEventListener("scroll", hide, true);
    };
  }, []);
  if (!tip) return null;
  return createPortal(
    <span
      className="tooltip"
      role="tooltip"
      style={{
        position: "fixed",
        left: tip.x,
        top: tip.y,
        bottom: "auto",
        translate: { above: "-50% -100%", below: "-50% 0", end: "0 -50%" }[tip.side],
      }}
    >
      {tip.text}
      {tip.keys && <Keys shortcut={tip.keys} />}
    </span>,
    document.body,
  );
}
