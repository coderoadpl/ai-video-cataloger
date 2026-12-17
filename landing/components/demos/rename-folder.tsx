"use client";

import { Film, Play, RotateCcw } from "lucide-react";
import Image from "next/image";
import { useEffect, useState } from "react";
import { frame } from "@/lib/asset";
import { finalName, tr, videos } from "@/lib/content/catalog";
import type { Dictionary } from "@/lib/i18n";
import { StableCopy } from "./stable-copy";

export function RenameFolder({ dict }: { dict: Dictionary }) {
  const { locale } = dict;
  const t = (en: string, pl: string) => (locale === "pl" ? pl : en);
  const [done, setDone] = useState(0);
  const [started, setStarted] = useState(false);
  const running = started && done < videos.length;
  const [selected, select] = useState(6);
  useEffect(() => {
    if (!running) return;
    const timer = setTimeout(() => setDone(done + 1), 260);
    return () => clearTimeout(timer);
  }, [running, done]);
  const clip = videos[selected];
  const analyzed = selected < done;
  return (
    <div className="finder">
      <div className="finder-bar">
        <span>
          <Film size={15} /> {t("Trip 2026 / clips", "Wyjazd 2026 / filmy")}
        </span>
        <button
          type="button"
          className="go"
          disabled={running}
          onClick={() => {
            if (done < videos.length) setStarted(true);
            else {
              setStarted(false);
              setDone(0);
            }
          }}
        >
          {done < videos.length ? <Play size={14} /> : <RotateCcw size={14} />}
          <StableCopy samples={[
            t(`Analyze All (${videos.length})`, `Analizuj wszystko (${videos.length})`),
            t("Reset example", "Zresetuj przykład"),
          ]}>
            {done < videos.length
              ? t(`Analyze All (${videos.length})`, `Analizuj wszystko (${videos.length})`)
              : t("Reset example", "Zresetuj przykład")}
          </StableCopy>
        </button>
      </div>
      <div className="finder-body">
        <ul className="files" aria-label={t("Files in the folder", "Pliki w folderze")}>
          {videos.map((entry, index) => (
            <li key={entry.id}>
              <button
                type="button"
                aria-pressed={selected === index}
                onClick={() => select(index)}
                data-state={index < done ? "renamed" : running && index === done ? "working" : "raw"}
              >
                <span className="thumb">
                  <Image src={frame(entry.frame)} fill sizes="56px" alt="" />
                </span>
                <code>
                  <StableCopy samples={[entry.source, finalName(entry)]}>
                    {index < done ? finalName(entry) : entry.source}
                  </StableCopy>
                </code>
                <span className="time">{entry.duration}</span>
              </button>
            </li>
          ))}
        </ul>
        <div className="inspector" aria-live="polite">
          <div className="inspector-still">
            <Image src={frame(clip.frame)} fill sizes="(max-width: 740px) 90vw, 420px" alt={tr(clip.description, locale)} />
          </div>
          <code className="name">
            <StableCopy samples={videos.flatMap((entry) => [entry.source, finalName(entry)])}>
              {analyzed ? finalName(clip) : clip.source}
            </StableCopy>
          </code>
          <div className="inspector-copy">
            <dl data-visible={analyzed} aria-hidden={!analyzed}>
              <div>
                <dt>{t("Description", "Opis")}</dt>
                <dd>
                  <StableCopy samples={videos.map((entry) => tr(entry.description, locale))}>
                    {tr(clip.description, locale)}
                  </StableCopy>
                </dd>
              </div>
              <div>
                <dt>{t("Tags", "Tagi")}</dt>
                <dd>
                  <StableCopy samples={videos.map((entry) => tr(entry.tags, locale))}>
                    {tr(clip.tags, locale)}
                  </StableCopy>
                </dd>
              </div>
              <div>
                <dt>{t("Transcript", "Transkrypcja")}</dt>
                <dd>
                  <StableCopy samples={videos.map((entry) => entry.transcript ? `“${tr(entry.transcript, locale)}”` : t("No speech detected", "Nie wykryto mowy"))}>
                    {clip.transcript ? `“${tr(clip.transcript, locale)}”` : t("No speech detected", "Nie wykryto mowy")}
                  </StableCopy>
                </dd>
              </div>
            </dl>
            <p className="pending" data-visible={!analyzed} aria-hidden={analyzed}>
              {t(
                "Not analyzed yet. The description, tags, transcript and new name appear here after Analyze All.",
                "Jeszcze bez analizy. Opis, tagi, transkrypcja i nowa nazwa pojawią się tu po „Analizuj wszystko”.",
              )}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
