"use client";

import { Check, Cpu } from "lucide-react";
import Image from "next/image";
import { useState } from "react";
import { frame } from "@/lib/asset";
import { item, type Text, tr } from "@/lib/content/catalog";
import type { Dictionary } from "@/lib/i18n";
import { StableCopy } from "./stable-copy";

const clip = item("coast");

const variants: readonly { setup: string; description: Text; tags: Text }[] = [
  {
    setup: "Ollama · gemma3:12b · Whisper",
    description: {
      en: "Colourful houses on a cliff above a harbour; people swim in the sea below.",
      pl: "Kolorowe domy na klifie nad portem, poniżej ludzie pływają w morzu.",
    },
    tags: { en: "village · cliff · harbour · swimming", pl: "miasteczko · klif · port · pływanie" },
  },
  {
    setup: "Gemini API",
    description: {
      en: "A coastal village of pastel houses stacked on a cliff, with a small harbour and swimmers in clear water.",
      pl: "Nadmorska wioska z pastelowymi domami na klifie, mały port i pływacy w czystej wodzie.",
    },
    tags: { en: "coastal village · pastel houses · harbour · sea", pl: "wioska nad morzem · pastelowe domy · port · morze" },
  },
  {
    setup: "Claude Code CLI",
    description: {
      en: "Bright houses climb a rocky cliff over a sheltered harbour where a few people are swimming.",
      pl: "Jaskrawe domy wspinają się po skalistym klifie nad osłoniętym portem, w którym pływa kilka osób.",
    },
    tags: { en: "cliffside houses · harbour · summer · swimmers", pl: "domy na klifie · port · lato · pływacy" },
  },
];

export function Variants({ dict }: { dict: Dictionary }) {
  const { locale } = dict;
  const t = (en: string, pl: string) => (locale === "pl" ? pl : en);
  const [index, select] = useState(0);
  const [active, activate] = useState(0);
  const option = dict.options[index];
  const variant = variants[index];
  return (
    <div className="finder variants">
      <div className="segmented" role="group" aria-label={t("AI setup", "Konfiguracja AI")}>
        {dict.options.map(({ name }, i) => (
          <button type="button" key={name} aria-pressed={index === i} onClick={() => select(i)}>
            {name}
          </button>
        ))}
      </div>
      <div className="variant">
        <span className="thumb">
          <Image src={frame(clip.frame)} fill sizes="(max-width: 740px) 90vw, 260px" alt={tr(clip.description, locale)} />
        </span>
        <div>
          <code>
            <Cpu size={14} />
            <StableCopy samples={variants.map((entry) => entry.setup)}>{variant.setup}</StableCopy>
          </code>
          <p>
            <StableCopy samples={variants.map((entry) => tr(entry.description, locale))}>
              {tr(variant.description, locale)}
            </StableCopy>
          </p>
          <small>
            <StableCopy samples={variants.map((entry) => tr(entry.tags, locale))}>
              {tr(variant.tags, locale)}
            </StableCopy>
          </small>
          <div className="variant-action">
            <span className="badge" data-visible={active === index} aria-hidden={active !== index}>
              <Check size={14} /> {t("Selected · used by search", "Wybrany · używa go wyszukiwanie")}
            </span>
            <button
              type="button"
              className="plain"
              data-visible={active !== index}
              aria-hidden={active === index}
              tabIndex={active === index ? -1 : 0}
              onClick={() => activate(index)}
            >
              {t("Use as selected", "Użyj jako wybranego")}
            </button>
          </div>
        </div>
      </div>
      <div className="setup-note">
        <b><StableCopy samples={dict.options.map((entry) => entry.title)}>{option.title}</StableCopy></b>
        <p><StableCopy samples={dict.options.map((entry) => entry.body)}>{option.body}</StableCopy></p>
      </div>
      <p className="count">
        {t(
          `${variants.length} variants saved for ${clip.source}. Changing the app language does not rewrite them.`,
          `${variants.length} warianty zapisane dla ${clip.source}. Zmiana języka aplikacji ich nie nadpisuje.`,
        )}
      </p>
    </div>
  );
}
