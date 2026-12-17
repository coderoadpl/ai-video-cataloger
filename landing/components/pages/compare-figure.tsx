import { ArrowRight } from "lucide-react";
import type { Locale } from "@/lib/i18n";
import { product, type RivalId } from "@/lib/rivals";

type Lane = { name: string; steps: string[]; result: string; span?: "moment" | "file" };

function lanes(locale: Locale, rival: RivalId): Lane[] {
  const t = (en: string, pl: string) => (locale === "pl" ? pl : en);
  const avc = "AI Video Cataloger";
  const name = product(rival).name;
  if (rival === "peakto") {
    return [
      {
        name,
        steps: [
          t("Lightroom and Capture One catalogs", "Katalogi Lightroom i Capture One"),
          "Apple Photos",
          t("Video folders", "Foldery z filmami"),
        ],
        result: t("One view over every library", "Jeden widok wszystkich bibliotek"),
      },
      {
        name: avc,
        steps: [t("Folders", "Foldery"), t("External drives", "Dyski zewnętrzne")],
        result: t("Own catalog on your Mac, clips renamed by content", "Własny katalog na Macu, filmy z nazwami od treści"),
      },
    ];
  }
  if (rival === "invenio") {
    return [
      {
        name,
        steps: [t("“harbour at noon”", "„port w południe”")],
        result: t("A scene inside the clip, with its timecode", "Scena w środku filmu, ze znacznikiem czasu"),
        span: "moment",
      },
      {
        name: avc,
        steps: [t("“harbour at noon”", "„port w południe”")],
        result: t("The whole file that matches", "Cały pasujący plik"),
        span: "file",
      },
    ];
  }
  return [
    {
      name,
      steps: [
        t("Footage on your drives", "Materiał na Twoich dyskach"),
        t("Standalone app or editor panel", "Osobna aplikacja lub panel w programie"),
      ],
      result: t(
        "Moments found while you edit in Premiere Pro, DaVinci Resolve, Final Cut Pro or Avid",
        "Momenty znalezione w trakcie montażu w Premiere Pro, DaVinci Resolve, Final Cut Pro lub Avidzie",
      ),
    },
    {
      name: avc,
      steps: [t("Card or drive", "Karta lub dysk"), t("Describe, tag and rename", "Opis, tagi i nowe nazwy")],
      result: t("Readable files for any editing app", "Czytelne pliki dla każdego programu do montażu"),
    },
  ];
}

export function CompareFigure({ locale, rival, caption }: { locale: Locale; rival: RivalId; caption: string }) {
  return (
    <figure className="diagram">
      <div className="lanes">
        {lanes(locale, rival).map((lane) => (
          <div className="lane" key={lane.name} data-avc={lane.name === "AI Video Cataloger"}>
            <b>{lane.name}</b>
            <ol>
              {lane.steps.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ol>
            <ArrowRight className="lane-arrow" size={20} aria-hidden="true" />
            <div className="lane-result">
              {lane.span && (
                <span className="clip-bar" data-span={lane.span} aria-hidden="true">
                  <i />
                </span>
              )}
              {lane.result}
            </div>
          </div>
        ))}
      </div>
      <figcaption>{caption}</figcaption>
    </figure>
  );
}
