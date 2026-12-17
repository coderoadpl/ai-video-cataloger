import type { Locale } from "@/lib/i18n";

export function plural(
  locale: Locale,
  count: number,
  en: readonly [string, string],
  pl: readonly [string, string, string],
): string {
  if (locale === "en") return `${count} ${count === 1 ? en[0] : en[1]}`;
  if (count === 1) return `${count} ${pl[0]}`;
  const tens = count % 100;
  const few = count % 10 >= 2 && count % 10 <= 4 && (tens < 12 || tens > 14);
  return `${count} ${few ? pl[1] : pl[2]}`;
}
