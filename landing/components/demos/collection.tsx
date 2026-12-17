"use client";

import { Eye, EyeOff } from "lucide-react";
import Image from "next/image";
import { useState } from "react";
import { frame } from "@/lib/asset";
import { catalog, finalName, format, type Item, tr } from "@/lib/content/catalog";
import type { Dictionary } from "@/lib/i18n";
import { plural } from "@/lib/plural";

type Media = "all" | Item["media"];

const sorted = [...catalog].sort((a, b) => b.date.localeCompare(a.date) || a.source.localeCompare(b.source));

export function Collection({ dict }: { dict: Dictionary }) {
  const { locale } = dict;
  const t = (en: string, pl: string) => (locale === "pl" ? pl : en);
  const [media, setMedia] = useState<Media>("all");
  const [hidden, setHidden] = useState<readonly string[]>(["jellyfish"]);
  const [showHidden, setShowHidden] = useState(false);
  const visible = sorted.filter(
    (entry) => (media === "all" || entry.media === media) && (showHidden || !hidden.includes(entry.id)),
  );
  const toggle = (id: string) => {
    const next = hidden.includes(id) ? hidden.filter((other) => other !== id) : [...hidden, id];
    setHidden(next);
    if (!next.length) setShowHidden(false);
  };
  const filters: [Media, string][] = [
    ["all", t("All", "Wszystko")],
    ["video", t("Videos", "Filmy")],
    ["photo", t("Photos", "Zdjęcia")],
  ];
  return (
    <div className="finder shelf">
      <div className="finder-bar">
        <div className="segmented" role="group" aria-label={t("Media type", "Rodzaj plików")}>
          {filters.map(([value, label]) => (
            <button type="button" key={value} aria-pressed={media === value} onClick={() => setMedia(value)}>
              {label}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="plain"
          aria-pressed={showHidden}
          disabled={hidden.length === 0}
          onClick={() => setShowHidden(!showHidden)}
        >
          {showHidden ? <EyeOff size={15} /> : <Eye size={15} />}
          {t("Show hidden", "Pokaż ukryte")} ({hidden.length})
        </button>
      </div>
      <ul className="tiles">
        {visible.map((entry) => {
          const isHidden = hidden.includes(entry.id);
          return (
            <li key={entry.id} data-hidden={isHidden}>
              <span className="thumb">
                <Image src={frame(entry.frame)} fill sizes="(max-width: 740px) 44vw, 200px" alt={tr(entry.description, locale)} />
                <b>{format(entry)}</b>
                {entry.duration && <i>{entry.duration}</i>}
              </span>
              <code>{entry.media === "video" ? finalName(entry) : entry.source}</code>
              <span className="meta">
                <time dateTime={entry.date}>{entry.date}</time>
                <button
                  type="button"
                  onClick={() => toggle(entry.id)}
                  aria-label={`${isHidden ? t("Restore", "Przywróć") : t("Hide", "Ukryj")} ${entry.source}`}
                >
                  {isHidden ? <Eye size={14} /> : <EyeOff size={14} />}
                  {isHidden ? t("Restore", "Przywróć") : t("Hide", "Ukryj")}
                </button>
              </span>
            </li>
          );
        })}
      </ul>
      <p className="count" aria-live="polite">
        {plural(locale, visible.length, ["item", "items"], ["pozycja", "pozycje", "pozycji"])}
        {" · "}
        {t("hiding never touches the file", "ukrycie nie zmienia pliku")}
      </p>
    </div>
  );
}
