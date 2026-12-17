"use client";

import { Search } from "lucide-react";
import Image from "next/image";
import { useState } from "react";
import { frame } from "@/lib/asset";
import { catalog, finalName, format, type Item, tr } from "@/lib/content/catalog";
import type { Dictionary, Locale } from "@/lib/i18n";
import { plural } from "@/lib/plural";

type Field = "fileName" | "finalName" | "tags" | "description" | "transcript";
type Media = "all" | Item["media"];

const fieldOrder: readonly Field[] = ["fileName", "finalName", "tags", "description", "transcript"];

const weights: Record<Field, number> = {
  fileName: 80,
  finalName: 70,
  tags: 45,
  description: 30,
  transcript: 5,
};

function fold(text: string): string {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[łŁ]/g, "l").toLowerCase();
}

function words(text: string): string[] {
  return fold(text).split(/[^a-z0-9]+/).filter(Boolean);
}

function fields(entry: Item, locale: Locale): Record<Field, string> {
  return {
    fileName: entry.source,
    finalName: entry.slug ? finalName(entry) : "",
    tags: tr(entry.tags, locale),
    description: tr(entry.description, locale),
    transcript: entry.transcript ? tr(entry.transcript, locale) : "",
  };
}

function run(query: string, media: Media, locale: Locale) {
  const tokens = words(query);
  if (tokens.length === 0) return [];
  return catalog
    .filter((entry) => media === "all" || entry.media === media)
    .flatMap((entry) => {
      const text = fields(entry, locale);
      const hits = fieldOrder.map((key) => {
        const list = words(text[key]);
        const counts = tokens.map((token) => list.filter((word) => word.startsWith(token)).length);
        return { key, counts };
      });
      const matchedAll = tokens.every((_, index) => hits.some(({ counts }) => counts[index] > 0));
      if (!matchedAll) return [];
      const score = hits.reduce(
        (sum, { key, counts }) => sum + weights[key] * counts.reduce((a, b) => a + b, 0),
        0,
      );
      const matched = hits.filter(({ counts }) => counts.some((count) => count > 0)).map(({ key }) => key);
      return [{ entry, score, matched, text }];
    })
    .sort((a, b) => b.score - a.score);
}

function Highlight({ text, query }: { text: string; query: string }) {
  const tokens = words(query);
  const parts = text.split(/([A-Za-z0-9\u00C0-\u024F]+)/);
  return (
    <>
      {parts.map((part, index) =>
        tokens.some((token) => fold(part).startsWith(token)) ? (
          <mark key={index}>{part}</mark>
        ) : (
          <span key={index}>{part}</span>
        ),
      )}
    </>
  );
}

export function TranscriptSearch({ dict }: { dict: Dictionary }) {
  const { locale } = dict;
  const t = (en: string, pl: string) => (locale === "pl" ? pl : en);
  const suggestions =
    locale === "pl" ? ["prom", "port", "łódkę", "statyw", "góry"] : ["ferry", "harbour", "boat", "tripod", "mountains"];
  const [query, setQuery] = useState(suggestions[0]);
  const [media, setMedia] = useState<Media>("all");
  const term = /^(ferry|prom)$/i.test(query.trim()) ? suggestions[0] : query;
  const results = run(term, media, locale);
  const labels: Record<Field, string> = {
    fileName: t("file name", "nazwa pliku"),
    finalName: t("new name", "nowa nazwa"),
    tags: t("tags", "tagi"),
    description: t("description", "opis"),
    transcript: t("speech", "mowa"),
  };
  const filters: [Media, string][] = [
    ["all", t("All", "Wszystko")],
    ["video", t("Videos", "Filmy")],
    ["photo", t("Photos", "Zdjęcia")],
  ];
  return (
    <div className="finder search">
      <div className="query">
        <Search size={17} />
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          aria-label={t("Search the sample catalog", "Szukaj w przykładowym katalogu")}
          placeholder={t("Words you remember…", "Słowa, które pamiętasz…")}
        />
      </div>
      <div className="query-tools">
        <div className="chips" role="group" aria-label={t("Try a search", "Wypróbuj wyszukiwanie")}>
          {suggestions.map((word) => (
            <button type="button" key={word} aria-pressed={query === word} onClick={() => setQuery(word)}>
              {word}
            </button>
          ))}
        </div>
        <div className="segmented" role="group" aria-label={t("Media type", "Rodzaj plików")}>
          {filters.map(([value, label]) => (
            <button type="button" key={value} aria-pressed={media === value} onClick={() => setMedia(value)}>
              {label}
            </button>
          ))}
        </div>
      </div>
      <p className="count" aria-live="polite">
        {plural(locale, results.length, ["file", "files"], ["plik", "pliki", "plików"])}
      </p>
      <div className="search-results" role="region" aria-label={dict.chapters.search.label} tabIndex={0}>
        <ol className="hits">
          {results.map(({ entry, matched, text }) => (
            <li key={entry.id} data-media={entry.media}>
              <span className="thumb">
                <Image src={frame(entry.frame)} fill sizes="(max-width: 740px) 90vw, 340px" alt={text.description} />
                <b>{format(entry)}</b>
                {entry.duration && <i>{entry.duration}</i>}
              </span>
              <div>
                <code>{text.finalName || text.fileName}</code>
                <p>
                  <Highlight
                    query={term}
                    text={matched.includes("transcript") ? `“${text.transcript}”` : text.description}
                  />
                </p>
                <small>
                  {t("Match", "Trafienie")}: {matched.map((key) => labels[key]).join(", ")}
                </small>
              </div>
            </li>
          ))}
        </ol>
        {results.length === 0 && (
          <p className="empty">
            {t(
              "No file in the sample catalog has every word. All words must match, each as the start of a word.",
              "Żaden plik w przykładowym katalogu nie zawiera wszystkich słów. Muszą pasować wszystkie, każde jako początek wyrazu.",
            )}
          </p>
        )}
      </div>
    </div>
  );
}
