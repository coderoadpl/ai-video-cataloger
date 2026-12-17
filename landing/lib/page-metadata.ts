import type { Metadata } from "next";
import { getArticle, getCompareLabels } from "@/lib/content/compare";
import { getPageLabels, getUseCase, isUseCaseSlug, useCaseSlugs } from "@/lib/content/use-cases";
import { getDict, type Locale } from "@/lib/i18n";
import { isRival, rivalIds } from "@/lib/rivals";
import { href } from "@/lib/routes";

function pageMetadata(locale: Locale, path: string, title: string, description: string): Metadata {
  const en = href("en", path);
  const pl = href("pl", path);
  const url = locale === "pl" ? pl : en;
  return {
    title: title.includes("AI Video Cataloger") ? title : `${title} · AI Video Cataloger`,
    description,
    alternates: { canonical: url, languages: { en, pl, "x-default": en } },
    openGraph: {
      title,
      description,
      url,
      siteName: "AI Video Cataloger",
      type: "article",
      locale: locale === "pl" ? "pl_PL" : "en_US",
    },
  };
}

export function getUseCaseParams() {
  return useCaseSlugs.map((slug) => ({ slug }));
}

export function rivalParams() {
  return rivalIds.map((slug) => ({ slug }));
}

export function getUseCaseIndexMetadata(locale: Locale): Metadata {
  const labels = getPageLabels(locale);
  return pageMetadata(locale, "/use-cases", labels.indexTitle, labels.indexLead);
}

export function getUseCaseMetadata(locale: Locale, slug: string): Metadata {
  if (!isUseCaseSlug(slug)) return {};
  const { title, lede } = getUseCase(locale, slug);
  return pageMetadata(locale, `/use-cases/${slug}`, title, lede);
}

export function compareHubMetadata(locale: Locale): Metadata {
  return pageMetadata(locale, "/compare", getCompareLabels(locale).hubTitle, getDict(locale).compare.lead);
}

export function compareMetadata(locale: Locale, slug: string): Metadata {
  if (!isRival(slug)) return {};
  const { title, quick } = getArticle(locale, slug);
  return pageMetadata(locale, `/compare/${slug}`, title, quick);
}
