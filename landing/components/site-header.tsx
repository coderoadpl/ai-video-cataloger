"use client";

import type { Dictionary } from "@/lib/i18n";
import { ArrowUpRight, Github, Menu, Moon, Sun, X } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { useTheme } from "next-themes";
import { useEffect, useRef, useState } from "react";

export function SiteHeader({ dict }: { dict: Dictionary }) {
  const { resolvedTheme, setTheme } = useTheme();
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const home = dict.locale === "en" ? "/" : "/pl/";
  useEffect(() => {
    if (open) menuRef.current?.querySelector("a")?.focus();
  }, [open]);
  function closeMenu() {
    if (!open) return;
    setOpen(false);
    toggleRef.current?.focus();
  }
  return (
    <header
      className="mast"
      onKeyDown={(event) => {
        if (event.key === "Escape") closeMenu();
      }}
    >
      <div className="wrap">
        <Link href={home} className="identity" onClick={() => setOpen(false)}>
          <Image src="/logo.svg" width={33} height={30} alt="" />
          AI Video Cataloger
        </Link>
        <nav ref={menuRef} id="site-menu" className="links" data-open={open} onClick={closeMenu}>
          <a href={`${home}#features`}>{dict.tour}</a>
          <a href={`${home}#privacy`}>{dict.privacy}</a>
          <a href={`${home}#faq`}>FAQ</a>
          <Link href="/blog/">
            Blog <ArrowUpRight size={14} />
          </Link>
        </nav>
        <div className="tools">
          <nav aria-label={dict.language}>
            <Link href="/" lang="en" aria-current={dict.locale === "en" ? "page" : undefined}>
              EN
            </Link>
            <Link href="/pl/" lang="pl" aria-current={dict.locale === "pl" ? "page" : undefined}>
              PL
            </Link>
          </nav>
          <button
            type="button"
            aria-label={dict.theme}
            onClick={() => setTheme(resolvedTheme === "dark" ? "light" : "dark")}
          >
            <Sun className="hidden dark:block" size={19} />
            <Moon className="dark:hidden" size={19} />
          </button>
          <a href="https://github.com/coderoadpl/ai-video-cataloger" aria-label="GitHub">
            <Github size={19} />
          </a>
          <button
            type="button"
            className="hamburger"
            ref={toggleRef}
            aria-controls="site-menu"
            aria-label={dict.menu}
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            {open ? <X size={21} /> : <Menu size={21} />}
          </button>
        </div>
      </div>
    </header>
  );
}
