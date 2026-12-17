import type { Locale } from "@/lib/i18n";

function withSlash(path: string): string {
  return path.endsWith("/") ? path : `${path}/`;
}

function stripLocale(pathname: string): string {
  const clean = pathname.replace(/\/+$/, "");
  if (clean === "" || clean === "/pl") return "/";
  return clean.startsWith("/pl/") ? clean.slice(3) : clean;
}

export function href(locale: Locale, path: string): string {
  const target = withSlash(path.startsWith("/") ? path : `/${path}`);
  return locale === "pl" ? (target === "/" ? "/pl/" : `/pl${target}`) : target;
}

export function switchLocale(pathname: string, target: Locale): string {
  const bare = stripLocale(pathname);
  if (target === "pl" && bare.startsWith("/blog")) return "/pl/";
  return href(target, bare);
}

export function section(pathname: string): string {
  const [first = ""] = stripLocale(pathname).split("/").filter(Boolean);
  return first;
}
