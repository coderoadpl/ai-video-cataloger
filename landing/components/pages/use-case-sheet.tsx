"use client";

import { X } from "lucide-react";
import dynamic from "next/dynamic";
import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import { isUseCaseSlug, type UseCaseSlug } from "@/lib/content/use-cases";
import type { Locale } from "@/lib/i18n";

function SheetWait() {
  return <div className="sheet-wait" />;
}

function SheetFallback() {
  useEffect(() => {
    if (readSheet(window.history.state)) window.location.replace(window.location.href);
  }, []);
  return <SheetWait />;
}

const SheetBody = dynamic(() => import("./use-case-sheet-body")
  .then((chunk) => chunk.UseCaseSheetBody)
  .catch(() => SheetFallback), {
  ssr: false,
  loading: SheetWait,
});

type Sheet = { slug: UseCaseSlug; base: string };

const basePath = process.env.NEXT_PUBLIC_BASE_PATH ?? "";
const detailPath = /^(\/pl)?\/use-cases\/([a-z0-9-]+)\/?$/;
const basePage = /^(\/pl)?(\/use-cases)?\/?$/;
const closeLabel: Record<Locale, string> = { en: "Close", pl: "Zamknij" };
const titleId = "sheet-title";
const closeMs = 360;

let bodyFailed = false;

function warmBody() {
  import("./use-case-sheet-body").catch(() => {
    bodyFailed = true;
  });
}

function localPath(pathname: string) {
  if (!basePath) return pathname;
  if (pathname === basePath) return "/";
  return pathname.startsWith(`${basePath}/`) ? pathname.slice(basePath.length) : pathname;
}

function reducedMotion() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function plainClick(event: MouseEvent) {
  return !event.defaultPrevented && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

function anchorOf(event: Event): HTMLAnchorElement | null {
  const origin = event.target;
  if (!(origin instanceof Element)) return null;
  const anchor = origin.closest("a[href]");
  return anchor instanceof HTMLAnchorElement ? anchor : null;
}

function sameTab(anchor: HTMLAnchorElement) {
  return (!anchor.target || anchor.target === "_self") && !anchor.hasAttribute("download");
}

function sheetTarget(anchor: HTMLAnchorElement, locale: Locale): { slug: UseCaseSlug; url: URL } | null {
  if (!sameTab(anchor)) return null;
  const url = new URL(anchor.href);
  if (url.origin !== window.location.origin) return null;
  const match = detailPath.exec(localPath(url.pathname));
  if (!match) return null;
  const [, prefix, slug] = match;
  if ((prefix === "/pl") !== (locale === "pl") || !slug || !isUseCaseSlug(slug)) return null;
  return { slug, url };
}

function onBasePage() {
  return basePage.test(localPath(window.location.pathname));
}

function readSheet(state: unknown): Sheet | null {
  if (typeof state !== "object" || state === null || !("avcSheet" in state) || !("avcBase" in state)) return null;
  const { avcSheet, avcBase } = state;
  if (typeof avcSheet !== "string" || !isUseCaseSlug(avcSheet) || typeof avcBase !== "string") return null;
  return { slug: avcSheet, base: avcBase };
}

function forgetSheet() {
  const state: unknown = window.history.state;
  if (typeof state === "object" && state !== null && "avcSheet" in state) {
    window.history.replaceState({ ...state, avcSheet: null, avcBase: null }, "");
  }
}

function reveal(scroller: HTMLElement, hash: string, smooth: boolean) {
  const id = hash.slice(1);
  const target = id ? scroller.querySelector<HTMLElement>(`#sheet-${CSS.escape(id)}`) : null;
  if (!target) return false;
  const top = target.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - 24;
  target.focus({ preventScroll: true });
  scroller.scrollTo({ top, behavior: smooth && !reducedMotion() ? "smooth" : "auto" });
  return true;
}

export function UseCaseSheet({ locale }: { locale: Locale }) {
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [closing, setClosing] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const returnY = useRef(0);
  const hashRef = useRef("");
  const leavingRef = useRef(false);
  const timerRef = useRef(0);
  const open = sheet !== null;

  function present(next: Sheet, hash: string) {
    window.clearTimeout(timerRef.current);
    if (!sheet) returnY.current = window.scrollY;
    hashRef.current = hash;
    setClosing(false);
    setSheet(next);
  }

  function dismiss(animated: boolean) {
    window.clearTimeout(timerRef.current);
    if (!animated || reducedMotion()) {
      setClosing(false);
      setSheet(null);
      return;
    }
    setClosing(true);
    timerRef.current = window.setTimeout(() => {
      setClosing(false);
      setSheet(null);
    }, closeMs);
  }

  function requestClose() {
    if (closing || leavingRef.current) return;
    leavingRef.current = true;
    window.history.back();
  }

  function followInside(event: MouseEvent, anchor: HTMLAnchorElement, current: Sheet) {
    const scroller = scrollRef.current;
    if (!scroller || !sameTab(anchor)) return;
    const url = new URL(anchor.href);
    if (url.origin !== window.location.origin) return;
    if (url.pathname === window.location.pathname && url.search === window.location.search) {
      event.preventDefault();
      if (!reveal(scroller, url.hash, true)) scroller.scrollTo({ top: 0, behavior: reducedMotion() ? "auto" : "smooth" });
      return;
    }
    const target = sheetTarget(anchor, locale);
    if (target) {
      event.preventDefault();
      window.history.replaceState({ avcSheet: target.slug, avcBase: current.base }, "", target.url.href);
      present({ slug: target.slug, base: current.base }, target.url.hash);
      return;
    }
    if (url.pathname === current.base && !url.hash) {
      event.preventDefault();
      requestClose();
      return;
    }
    triggerRef.current = null;
    dismiss(false);
  }

  const onClick = useEffectEvent((event: MouseEvent) => {
    if (!plainClick(event)) return;
    const anchor = anchorOf(event);
    if (!anchor) return;
    if (sheet) {
      if (panelRef.current?.contains(anchor)) followInside(event, anchor, sheet);
      return;
    }
    if (bodyFailed || !onBasePage()) return;
    const target = sheetTarget(anchor, locale);
    if (!target) return;
    event.preventDefault();
    warmBody();
    const next = { slug: target.slug, base: window.location.pathname };
    triggerRef.current = anchor;
    leavingRef.current = false;
    window.history.pushState({ avcSheet: next.slug, avcBase: next.base }, "", target.url.href);
    present(next, target.url.hash);
  });

  const onPopState = useEffectEvent((event: PopStateEvent) => {
    leavingRef.current = false;
    const next = readSheet(event.state);
    if (next) {
      present(next, window.location.hash);
    } else if (sheet) {
      if (window.location.pathname === sheet.base) {
        const top = returnY.current;
        window.requestAnimationFrame(() => window.scrollTo({ top, behavior: "instant" }));
      }
      dismiss(true);
    }
  });

  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.defaultPrevented || !sheet || closing) return;
    event.preventDefault();
    requestClose();
  });

  const onIntent = useEffectEvent((event: Event) => {
    if (sheet || bodyFailed || !onBasePage()) return;
    const anchor = anchorOf(event);
    if (anchor && sheetTarget(anchor, locale)) warmBody();
  });

  useEffect(() => {
    forgetSheet();
    const click = (event: MouseEvent) => onClick(event);
    const pop = (event: PopStateEvent) => onPopState(event);
    const key = (event: KeyboardEvent) => onKeyDown(event);
    const intent = (event: Event) => onIntent(event);
    window.addEventListener("click", click, true);
    window.addEventListener("popstate", pop);
    window.addEventListener("keydown", key);
    window.addEventListener("pointerover", intent, { passive: true });
    window.addEventListener("focusin", intent);
    return () => {
      window.removeEventListener("click", click, true);
      window.removeEventListener("popstate", pop);
      window.removeEventListener("keydown", key);
      window.removeEventListener("pointerover", intent);
      window.removeEventListener("focusin", intent);
      window.clearTimeout(timerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const root = document.documentElement;
    const layer = panelRef.current?.parentElement;
    const muted = Array.from(document.body.children).filter(
      (element): element is HTMLElement =>
        element instanceof HTMLElement && element !== layer && !element.inert && element.tagName !== "SCRIPT",
    );
    root.style.setProperty("--sheet-scrollbar", `${window.innerWidth - root.clientWidth}px`);
    root.classList.add("sheet-open");
    for (const element of muted) element.inert = true;
    if (!panelRef.current?.contains(document.activeElement)) panelRef.current?.focus({ preventScroll: true });
    return () => {
      root.classList.remove("sheet-open");
      root.style.removeProperty("--sheet-scrollbar");
      for (const element of muted) element.inert = false;
      const trigger = triggerRef.current;
      triggerRef.current = null;
      if (trigger?.isConnected && onBasePage()) {
        trigger.focus({ preventScroll: true });
        window.scrollTo({ top: returnY.current, behavior: "instant" });
      }
    };
  }, [open]);

  const onReady = useCallback(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const hash = hashRef.current;
    hashRef.current = "";
    const panel = panelRef.current;
    if (panel && !panel.contains(document.activeElement)) panel.focus({ preventScroll: true });
    scroller.scrollTop = 0;
    if (hash) reveal(scroller, hash, false);
  }, []);

  if (!sheet) return null;
  return (
    <div className="sheet-layer" data-closing={closing}>
      <div className="sheet-scrim" aria-hidden="true" onClick={requestClose} />
      <div
        ref={panelRef}
        className="sheet-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        <span className="sheet-grabber" aria-hidden="true" />
        <button type="button" className="sheet-close" disabled={closing} aria-label={closeLabel[locale]} onClick={requestClose}>
          <X size={20} strokeWidth={2.4} />
        </button>
        <div ref={scrollRef} className="sheet-scroll">
          <SheetBody key={sheet.slug} locale={locale} slug={sheet.slug} titleId={titleId} onReady={onReady} />
        </div>
      </div>
    </div>
  );
}
