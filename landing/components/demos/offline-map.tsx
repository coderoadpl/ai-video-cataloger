"use client";

import Image from "next/image";
import { useState } from "react";
import { frame } from "@/lib/asset";
import { finalName, item } from "@/lib/content/catalog";
import type { Dictionary } from "@/lib/i18n";
import { plural } from "@/lib/plural";
import { StableCopy } from "./stable-copy";

const stops = [
  { key: "Manarola", x: 46, y: 58, files: ["ferry", "coast-raw"], approximate: false },
  { key: "Vernazza", x: 35, y: 41, files: ["vernazza", "pier"], approximate: false },
  { key: "Porto Venere", x: 67, y: 82, files: ["crossing"], approximate: false },
  { key: "Monterosso", x: 22, y: 51, files: ["deck"], approximate: true },
  { key: "Riomaggiore", x: 54, y: 75, files: ["blue-hour"], approximate: true },
];

export function OfflineMap({ dict }: { dict: Dictionary }) {
  const { locale } = dict;
  const t = (en: string, pl: string) => (locale === "pl" ? pl : en);
  const [timeline, setTimeline] = useState(false);
  const [current, select] = useState(stops[0]);
  const visible = stops.filter((stop) => timeline || !stop.approximate);
  return (
    <div className="atlas">
      <div className="atlas-map" role="group" aria-label={t("Ligurian coast, sample locations", "Wybrzeże Ligurii, przykładowe lokalizacje")}>
        <Image src={frame("liguria")} fill alt="" sizes="(max-width: 940px) 95vw, 870px" />
        <span className="atlas-sea">{t("Ligurian Sea", "Morze Liguryjskie")}</span>
        <span className="atlas-scale">2 km</span>
        {visible.map((stop) => (
          <button
            type="button"
            key={stop.key}
            className="pin"
            data-approximate={stop.approximate}
            aria-pressed={current === stop}
            style={{ left: `${stop.x}%`, top: `${stop.y}%` }}
            onClick={() => select(stop)}
            aria-label={`${stop.key}, ${plural(locale, stop.files.length, ["file", "files"], ["plik", "pliki", "plików"])}${stop.approximate ? t(", approximate", ", przybliżone") : ""}`}
          >
            <Image src={frame(item(stop.files[0]).frame)} width={60} height={60} alt="" />
            {stop.files.length > 1 && <b>{stop.files.length}</b>}
          </button>
        ))}
      </div>
      <div className="atlas-side">
        <div className="atlas-selection" aria-live="polite">
          <strong><StableCopy samples={stops.map((stop) => stop.key)}>{current.key}</StableCopy></strong>
          <small>
            <StableCopy samples={[t("Google Timeline (CLI) · approximate", "Oś czasu Google (CLI) · przybliżone"), t("Camera GPS", "GPS z aparatu")]}>
              {current.approximate ? t("Google Timeline (CLI) · approximate", "Oś czasu Google (CLI) · przybliżone") : t("Camera GPS", "GPS z aparatu")}
            </StableCopy>
          </small>
          <ul className="placed">
            {current.files.map(item).map((entry) => (
              <li key={entry.id}>
                <span className="thumb">
                  <Image src={frame(entry.frame)} fill sizes="104px" alt="" />
                  {entry.duration && <i>{entry.duration}</i>}
                </span>
                <code>
                  <StableCopy samples={stops.flatMap((stop) => stop.files.map((id) => finalName(item(id))))}>
                    {finalName(entry)}
                  </StableCopy>
                </code>
              </li>
            ))}
          </ul>
        </div>
        <label className="switch">
          <input type="checkbox" checked={timeline} onChange={(event) => {
            setTimeline(event.target.checked);
            if (!event.target.checked && current.approximate) select(stops[0]);
          }} />
          <span>{t("Preview points backfilled via CLI (Google Timeline)", "Pokaż punkty uzupełnione w CLI (Oś czasu Google)")}</span>
        </label>
        <p className="atlas-credit">
          {t("Illustrative relief · The app uses a simplified offline map.", "Przykładowa rzeźba terenu. W aplikacji mapa offline jest uproszczona.")}{" "}
          <a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md" target="_blank" rel="noopener noreferrer">Mapzen · EU-DEM / Copernicus · USGS</a>
        </p>
      </div>
    </div>
  );
}
