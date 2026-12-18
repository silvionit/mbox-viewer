import { ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

// ---------------------------------------------------------------- icons

const PATHS: Record<string, string> = {
  plus: "M8 3v10M3 8h10",
  search: "M7 12A5 5 0 1 0 7 2a5 5 0 0 0 0 10zM14 14l-3.4-3.4",
  x: "M4 4l8 8M12 4l-8 8",
  chevron: "M6 4l4 4-4 4",
  down: "M4 6l4 4 4-4",
  up: "M4 10l4-4 4 4",
  inbox: "M2 9l2-6h8l2 6v4H2zM2 9h3.5l1 2h3l1-2H14",
  folder: "M2 4.5h4l1.5 1.5H14v6.5H2z",
  label: "M2.5 3.5h6l5 4.5-5 4.5h-6z",
  file: "M4 2h5l3 3v9H4zM9 2v3h3",
  mail: "M2 3.5h12v9H2zM2 4l6 5 6-5",
  send: "M2 8l12-5-4 11-2.5-4.5z",
  star: "M8 2l1.8 3.9 4.2.5-3.1 2.9.8 4.2L8 11.4l-3.7 2.1.8-4.2L2 6.4l4.2-.5z",
  trash: "M3 4.5h10M6 4.5V3h4v1.5M4.5 4.5l.5 9h6l.5-9",
  alert: "M8 2.5l6 10.5H2zM8 6.5v3M8 11.2v.3",
  clip: "M10.5 5.5l-4.6 4.6a1.5 1.5 0 0 0 2.1 2.1l5-5a3 3 0 0 0-4.2-4.2l-5 5a4.5 4.5 0 0 0 6.4 6.4l3.3-3.3",
  users: "M6 7.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM1.5 13.5c.3-2.4 2.2-4 4.5-4s4.2 1.6 4.5 4M10.5 7.5a2.5 2.5 0 0 0 0-5M12 9.6c1.4.5 2.3 2 2.5 3.9",
  gear: "M2 4.5h6M11 4.5h3M2 11.5h3M8 11.5h6M9.5 2.8v3.4M6.5 9.8v3.4",
  arrowDown: "M8 3v10M4.5 9.5L8 13l3.5-3.5",
  arrowUp: "M8 13V3M4.5 6.5L8 3l3.5 3.5",
  sun: "M8 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM8 1.5V3M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1 1M11.6 11.6l1 1M3.4 12.6l1-1M11.6 4.4l1-1",
  moon: "M13 9.5A5.5 5.5 0 0 1 6.5 3 5.5 5.5 0 1 0 13 9.5z",
  more: "M3.5 8h.01M8 8h.01M12.5 8h.01",
  pause: "M5.5 3.5v9M10.5 3.5v9",
  play: "M5 3l8 5-8 5z",
  tag: "M2.5 2.5h5l6 6-5 5-6-6zM5.2 5.2h.01",
  bookmark: "M4 2.5h8v11l-4-3-4 3z",
  download: "M8 2.5v8M4.5 7.5L8 11l3.5-3.5M3 13.5h10",
  export: "M8 10.5v-8M4.5 5.5L8 2l3.5 3.5M3 9.5v4h10v-4",
  image: "M2 3h12v10H2zM2 11l3.5-3.5 3 3 2-2L14 12M10.5 6h.01",
  code: "M5.5 4.5L2 8l3.5 3.5M10.5 4.5L14 8l-3.5 3.5",
  threads: "M2.5 4h11M2.5 8h11M2.5 12h7",
  text: "M3 4h10M3 7h10M3 10h10M3 13h6",
  contrast: "M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12zM8 2v12",
  lock: "M4 7h8v6.5H4zM5.5 7V5a2.5 2.5 0 0 1 5 0v2",
  refresh: "M13 8a5 5 0 1 1-1.5-3.5M13 3v2.5h-2.5",
  archive: "M2 3h12v3H2zM3 6v7h10V6M6.5 9h3",
  drafts: "M3 13l.5-3L11 2.5l2.5 2.5L6 12.5zM9.5 4l2.5 2.5",
  flag: "M4 14V2.5h8l-1.5 3 1.5 3H4",
  contact: "M3 2.5h10v11H3zM8 8a1.8 1.8 0 1 0 0-3.6A1.8 1.8 0 0 0 8 8zM5.2 11.5c.4-1.4 1.5-2.2 2.8-2.2s2.4.8 2.8 2.2",
  sparkle: "M8 1.5l1.4 4.1 4.1 1.4-4.1 1.4L8 12.5 6.6 8.4 2.5 7l4.1-1.4zM13 11l.6 1.4 1.4.6-1.4.6L13 15l-.6-1.4-1.4-.6 1.4-.6z",
  history: "M2.5 8a5.5 5.5 0 1 0 1.6-3.9M2.5 2.5v2.5H5M8 5v3l2 1.5",
  expand: "M9.5 2.5h4v4M13.5 2.5L9 7M6.5 13.5h-4v-4M2.5 13.5L7 9",
  collapse: "M13.5 6.5h-4v-4M9.5 6.5L14 2M2.5 9.5h4v4M6.5 9.5L2 14",
  stop: "M4 4h8v8H4z",
  panelRight: "M2 3h12v10H2zM10 3v10",
  folderOpen: "M2 4.5h4l1.5 1.5H13v1.5M2 4.5v8h10.5L14 7.5H4.5L2 12.5",
};

export function Icon({ name, fill }: { name: keyof typeof PATHS | string; fill?: boolean }) {
  return (
    <svg className={"i" + (fill ? " fill" : "")} viewBox="0 0 16 16" aria-hidden="true">
      <path d={PATHS[name] ?? ""} />
    </svg>
  );
}

// ---------------------------------------------------------------- menu

export function Menu({
  button,
  children,
  align = "left",
  onOpenChange,
}: {
  button: (open: boolean, toggle: () => void) => ReactNode;
  children: (close: () => void) => ReactNode;
  align?: "left" | "right";
  onOpenChange?: (open: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const set = useCallback(
    (v: boolean) => {
      setOpen(v);
      onOpenChange?.(v);
    },
    [onOpenChange],
  );

  useLayoutEffect(() => {
    if (!open || !wrap.current || !menu.current) return;
    const r = wrap.current.getBoundingClientRect();
    const m = menu.current.getBoundingClientRect();
    let left = align === "right" ? r.right - m.width : r.left;
    left = Math.max(6, Math.min(left, window.innerWidth - m.width - 6));
    let top = r.bottom + 4;
    if (top + m.height > window.innerHeight - 6) top = Math.max(6, r.top - m.height - 4);
    menu.current.style.left = `${left}px`;
    menu.current.style.top = `${top}px`;
  }, [open, align]);

  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => {
      if (!wrap.current?.contains(e.target as Node)) set(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        set(false);
      }
    };
    window.addEventListener("mousedown", down, true);
    window.addEventListener("keydown", key, true);
    window.addEventListener("blur", () => set(false), { once: true });
    return () => {
      window.removeEventListener("mousedown", down, true);
      window.removeEventListener("keydown", key, true);
    };
  }, [open, set]);

  return (
    <span className="menu-wrap" ref={wrap} onClick={(e) => e.stopPropagation()}>
      {button(open, () => set(!open))}
      {open && (
        <div className="menu" ref={menu} role="menu">
          {children(() => set(false))}
        </div>
      )}
    </span>
  );
}

// ---------------------------------------------------------------- splitter

export function Splitter({ onDrag, onEnd }: { onDrag: (dx: number) => void; onEnd: () => void }) {
  const [drag, setDrag] = useState(false);
  return (
    <div
      className={"splitter" + (drag ? " drag" : "")}
      onMouseDown={(e) => {
        e.preventDefault();
        let last = e.clientX;
        setDrag(true);
        const move = (ev: MouseEvent) => {
          onDrag(ev.clientX - last);
          last = ev.clientX;
        };
        const up = () => {
          setDrag(false);
          window.removeEventListener("mousemove", move);
          window.removeEventListener("mouseup", up);
          document.body.style.cursor = "";
          onEnd();
        };
        document.body.style.cursor = "col-resize";
        window.addEventListener("mousemove", move);
        window.addEventListener("mouseup", up);
      }}
    />
  );
}

// ---------------------------------------------------------------- virtual list

// Chromium stops laying out reliably somewhere past 33 million pixels. Beyond this the scrollbar
// is mapped proportionally onto the rows instead of one pixel per pixel.
const MAX_SCROLL = 24_000_000;

export interface VirtualHandle {
  scrollToIndex(i: number): void;
}

export function VirtualList({
  total,
  rowHeight,
  render,
  onRange,
  handle,
  onKeyDown,
  className = "",
  resetKey,
}: {
  total: number;
  rowHeight: number;
  render: (index: number) => ReactNode;
  onRange?: (first: number, last: number) => void;
  handle?: React.MutableRefObject<VirtualHandle | null>;
  onKeyDown?: (e: React.KeyboardEvent) => void;
  className?: string;
  resetKey?: unknown;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(600);

  const real = total * rowHeight;
  const spacer = Math.min(real, MAX_SCROLL);
  const maxScroll = Math.max(1, spacer - height);
  const maxVirtual = Math.max(0, real - height);
  const virtual = real <= MAX_SCROLL ? Math.min(scrollTop, maxVirtual) : Math.min(maxVirtual, (scrollTop / maxScroll) * maxVirtual);
  const first = Math.max(0, Math.floor(virtual / rowHeight));
  const count = Math.ceil(height / rowHeight) + 1;
  const last = Math.min(total - 1, first + count);
  const shift = virtual - first * rowHeight;

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setHeight(el.clientHeight));
    ro.observe(el);
    setHeight(el.clientHeight);
    return () => ro.disconnect();
  }, []);

  useLayoutEffect(() => {
    if (ref.current) ref.current.scrollTop = 0;
    setScrollTop(0);
  }, [resetKey]);

  useEffect(() => {
    if (total > 0) onRange?.(first, last);
  }, [first, last, total, onRange]);

  if (handle) {
    handle.current = {
      scrollToIndex(i: number) {
        const el = ref.current;
        if (!el) return;
        const top = i * rowHeight;
        let target = virtual;
        if (top < virtual) target = top;
        else if (top + rowHeight > virtual + height) target = top + rowHeight - height;
        else return;
        el.scrollTop = real <= MAX_SCROLL ? target : (target / Math.max(1, maxVirtual)) * maxScroll;
      },
    };
  }

  const rows: ReactNode[] = [];
  for (let i = first; i <= last; i++) rows.push(render(i));

  return (
    <div className={"vlist " + className} ref={ref} tabIndex={0} onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)} onKeyDown={onKeyDown}>
      <div style={{ height: spacer }}>
        <div className="vsticky" style={{ height }}>
          <div className="vrows" style={{ transform: `translateY(${-shift}px)` }}>
            {rows}
          </div>
        </div>
      </div>
    </div>
  );
}

/** Pages rows in from the main process as they scroll into view. */
export function usePaged<T>(fetchPage: (offset: number, limit: number) => Promise<{ total: number; rows: T[] }>, key: string, pageSize = 100) {
  const cache = useRef(new Map<number, T[]>());
  const loading = useRef(new Set<number>());
  const gen = useRef(0);
  const [total, setTotal] = useState(0);
  const [ready, setReady] = useState(false);
  const [, tick] = useState(0);
  const fetchRef = useRef(fetchPage);
  fetchRef.current = fetchPage;

  const load = useCallback(
    (page: number) => {
      if (cache.current.has(page) || loading.current.has(page)) return;
      loading.current.add(page);
      const g = gen.current;
      fetchRef.current(page * pageSize, pageSize)
        .then((r) => {
          if (g !== gen.current) return;
          cache.current.set(page, r.rows);
          if (page === 0) setTotal(r.total);
          setReady(true);
          tick((n) => n + 1);
        })
        .catch(() => {
          if (g === gen.current) setReady(true);
        })
        .finally(() => loading.current.delete(page));
    },
    [pageSize],
  );

  const reload = useCallback(
    (keep = false) => {
      gen.current++;
      loading.current.clear();
      if (keep) {
        // Refresh in place: refetch what is cached so the list does not flash empty.
        const pages = [...cache.current.keys()];
        const g = gen.current;
        Promise.all(pages.map((p) => fetchRef.current(p * pageSize, pageSize).then((r) => [p, r] as const)))
          .then((res) => {
            if (g !== gen.current) return;
            const next = new Map<number, T[]>();
            for (const [p, r] of res) {
              next.set(p, r.rows);
              if (p === 0) setTotal(r.total);
            }
            cache.current = next;
            tick((n) => n + 1);
          })
          .catch(() => {});
        if (!pages.length) load(0);
      } else {
        cache.current = new Map();
        setReady(false);
        setTotal(0);
        load(0);
      }
    },
    [load, pageSize],
  );

  useEffect(() => {
    reload(false);
  }, [key, reload]);

  const get = useCallback((i: number): T | undefined => cache.current.get(Math.floor(i / pageSize))?.[i % pageSize], [pageSize]);
  const onRange = useCallback(
    (first: number, last: number) => {
      for (let p = Math.floor(first / pageSize); p <= Math.floor(last / pageSize); p++) load(p);
    },
    [load, pageSize],
  );
  const patch = useCallback((fn: (row: T) => T) => {
    for (const [p, rows] of cache.current) cache.current.set(p, rows.map(fn));
    tick((n) => n + 1);
  }, []);

  return { total, ready, get, onRange, reload, patch };
}

// ---------------------------------------------------------------- toasts

export interface Toast {
  id: number;
  text: string;
  error?: boolean;
  progress?: number;
}

export function Toasts({ items }: { items: Toast[] }) {
  return (
    <div className="toasts">
      {items.map((t) => (
        <div key={t.id} className={"toast" + (t.error ? " err" : "")}>
          {t.text}
          {t.progress !== undefined && (
            <div className="bar">
              <i style={{ width: `${Math.round(t.progress * 100)}%` }} />
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
