"use client";

import { useEffect } from "react";
import type { UseCaseSlug } from "@/lib/content/use-cases";
import { getDict, type Locale } from "@/lib/i18n";
import { UseCasePage } from "./use-case-pages";

export function UseCaseSheetBody({
  locale,
  slug,
  titleId,
  onReady,
}: {
  locale: Locale;
  slug: UseCaseSlug;
  titleId: string;
  onReady: () => void;
}) {
  useEffect(() => {
    onReady();
  }, [onReady, slug]);
  return <UseCasePage dict={getDict(locale)} slug={slug} titleId={titleId} />;
}
