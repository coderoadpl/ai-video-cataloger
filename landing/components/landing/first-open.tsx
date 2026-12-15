import type { Locale } from "@/lib/i18n";

export const IS_NOTARIZED = false;

export function FirstOpen({ locale = "en" }: { locale?: Locale }) {
  if (IS_NOTARIZED) return null;
  return locale === "pl" ? (
    <p>
      Ta wersja beta nie przeszła jeszcze notaryzacji Apple. Przeciągnij aplikację do folderu Aplikacje.
      Kliknij ją prawym przyciskiem i wybierz Otwórz. Jeśli macOS nadal blokuje aplikację, wybierz
      Ustawienia systemowe → Prywatność i ochrona → Otwórz mimo to.
    </p>
  ) : (
    <p>
      This beta isn’t notarized by Apple yet. In Applications, right-click AI Video Cataloger and choose
      Open. If macOS still blocks it, go to System Settings → Privacy & Security → Open Anyway.
    </p>
  );
}
