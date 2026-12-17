"use client";

import { Film } from "lucide-react";
import Image from "next/image";
import { useState } from "react";
import { frame } from "@/lib/asset";
import { finalName, item } from "@/lib/content/catalog";
import type { Dictionary } from "@/lib/i18n";
import { plural } from "@/lib/plural";
import { StableCopy } from "./stable-copy";

const clip = item("lake");

function clock(seconds: number): string {
  const whole = Math.round(seconds);
  return `${String(Math.floor(whole / 60)).padStart(2, "0")}:${String(whole % 60).padStart(2, "0")}`;
}

export function Sampling({ dict }: { dict: Dictionary }) {
  const t = (en: string, pl: string) => (dict.locale === "pl" ? pl : en);
  const [mode, setMode] = useState<"fixed" | "rate">("fixed");
  const [fixed, setFixed] = useState(3);
  const [length, setLength] = useState(102);
  const count = mode === "fixed" ? fixed : Math.min(24, Math.max(3, Math.ceil(length / 30)));
  const marks = Array.from({ length: count }, (_, index) => ((index + 1) / (count + 1)) * length);
  return (
    <div className="sampler">
      <div className="sampler-head">
        <span>
          <Film size={15} /> {clip.source}
        </span>
        <code>{finalName(clip)}</code>
      </div>
      <div className="segmented" role="group" aria-label={t("Frame sampling", "Próbkowanie klatek")}>
        <button type="button" aria-pressed={mode === "fixed"} onClick={() => setMode("fixed")}>
          {t("Fixed count", "Stała liczba")}
        </button>
        <button type="button" aria-pressed={mode === "rate"} onClick={() => setMode("rate")}>
          {t("One per 30 s", "Co 30 s")}
        </button>
      </div>
      <label className="slider">
        <StableCopy samples={[`${t("Frames per clip", "Klatek na film")} 10`, `${t("Clip length", "Długość filmu")} 15:00`]}>
          {mode === "fixed" ? (
            <span>{t("Frames per clip", "Klatek na film")} <b>{fixed}</b></span>
          ) : (
            <span>{t("Clip length", "Długość filmu")} <b>{clock(length)}</b></span>
          )}
        </StableCopy>
        <input
          type="range"
          min={mode === "fixed" ? 1 : 15}
          max={mode === "fixed" ? 10 : 900}
          step={mode === "fixed" ? 1 : 3}
          value={mode === "fixed" ? fixed : length}
          onChange={(event) => {
            if (mode === "fixed") setFixed(event.target.valueAsNumber);
            else setLength(event.target.valueAsNumber);
          }}
        />
      </label>
      <div className="strip" aria-hidden="true">
        {marks.map((at) => (
          <span key={at} style={{ left: `${(at / length) * 100}%` }}>
            <Image src={frame(clip.frame)} fill sizes="80px" alt="" />
          </span>
        ))}
      </div>
      <div className="ruler" aria-hidden="true">
        <span>00:00</span>
        <span>{clock(length)}</span>
      </div>
      <output>
        <StableCopy samples={Array.from({ length: 24 }, (_, index) => `${plural(dict.locale, index + 1, ["frame", "frames"], ["klatka", "klatki", "klatek"])}${t(" sent to the vision model", " dla modelu wizyjnego")}`)}>
          {plural(dict.locale, count, ["frame", "frames"], ["klatka", "klatki", "klatek"])}
          {t(" sent to the vision model", " dla modelu wizyjnego")}
        </StableCopy>
        <small>
          <StableCopy samples={[
            t("Default: 3 frames, spread across the clip", "Domyślnie 3 klatki rozłożone na cały film"),
            t("Never fewer than 3 or more than 24", "Nie mniej niż 3 i nie więcej niż 24"),
          ]}>
            {mode === "fixed"
              ? t("Default: 3 frames, spread across the clip", "Domyślnie 3 klatki rozłożone na cały film")
              : t("Never fewer than 3 or more than 24", "Nie mniej niż 3 i nie więcej niż 24")}
          </StableCopy>
        </small>
      </output>
    </div>
  );
}
