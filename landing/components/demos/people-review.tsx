"use client";

import { Delete, RotateCcw } from "lucide-react";
import { useState } from "react";
import type { Dictionary } from "@/lib/i18n";
import Image from "next/image";
import { frame } from "@/lib/asset";
import { item, tr } from "@/lib/content/catalog";
import { StableCopy } from "./stable-copy";

const pairs = [
  [item("on-board"), item("evening")],
  [item("pier"), item("on-board")],
  [item("blue-hour"), item("pier")],
];

export function PeopleReview({ dict }: { dict: Dictionary }) {
  const { locale } = dict;
  const t = (en: string, pl: string) => (locale === "pl" ? pl : en);
  const [answers, setAnswers] = useState<readonly number[]>([]);
  const position = answers.length;
  const pair = pairs[position];
  const last = answers[position - 1];
  const canUndo = last === 1 || last === 2;
  const answer = (choice: number) => {
    if (pair) setAnswers([...answers, choice]);
  };
  const undo = () => {
    if (canUndo) setAnswers(answers.slice(0, -1));
  };
  return (
    <div
      className="pair"
      role="group"
      aria-label={dict.chapters.people.title}
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.repeat) return;
        if (event.key === "Backspace") {
          event.preventDefault();
          undo();
        } else if (["1", "2", "3"].includes(event.key)) answer(Number(event.key) - 1);
      }}
    >
      <div className="pair-head">
        <b>{t("Is this the same person?", "Czy to ta sama osoba?")}</b>
        <span>
          {Math.min(position + 1, pairs.length)} / {pairs.length}
        </span>
      </div>
      <div className="pair-content">
        <div className="pair-review" data-visible={Boolean(pair)} aria-hidden={!pair} inert={!pair}>
          <div className="faces">
            {(pair ?? pairs[0]).map((entry) => (
              <figure key={entry.id}>
                <Image src={frame(entry.frame)} width={617} height={617} alt={tr(entry.description, locale)} />
                <figcaption>
                  <StableCopy samples={pairs.flatMap((entries) => entries.map((photo) => photo.source))}>
                    {entry.source}
                  </StableCopy>
                </figcaption>
              </figure>
            ))}
          </div>
          <div className="choices">
            {dict.decisions.map((label, index) => (
              <button type="button" key={label} onClick={() => answer(index)}>
                <kbd>{index + 1}</kbd>
                {label}
              </button>
            ))}
          </div>
        </div>
        <div className="pair-done" data-visible={!pair} aria-hidden={Boolean(pair)} inert={Boolean(pair)}>
          <p>{t("Queue empty. New pairs appear as indexing finds them.", "Kolejka pusta. Nowe pary pojawią się, gdy indeksowanie je znajdzie.")}</p>
          <button type="button" onClick={() => setAnswers([])}>
            <RotateCcw size={15} />
            {t("Reset example", "Zresetuj przykład")}
          </button>
        </div>
      </div>
      <div className="result" aria-live="polite">
        <span>
          <StableCopy samples={[t("Choose Yes, No or Skip.", "Wybierz „Tak”, „Nie” albo „Pomiń”."), ...dict.outcomes]}>
            {last === undefined ? t("Choose Yes, No or Skip.", "Wybierz „Tak”, „Nie” albo „Pomiń”.") : dict.outcomes[last]}
          </StableCopy>
        </span>
        <button type="button" disabled={!canUndo} onClick={undo}>
          <Delete size={16} />
          {dict.undo}
        </button>
      </div>
    </div>
  );
}
