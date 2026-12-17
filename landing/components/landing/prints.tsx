"use client";

import { ArrowRight, Check } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { useState } from "react";
import { StableCopy } from "@/components/demos/stable-copy";
import { frame } from "@/lib/asset";
import { item, tr } from "@/lib/content/catalog";
import type { Dictionary } from "@/lib/i18n";
import { href } from "@/lib/routes";

const photos = [item("crossing"), item("vernazza"), item("on-board")];

export function Prints({ dict }: { dict: Dictionary }) {
  const { locale } = dict;
  const [selected, select] = useState(photos[0].id);
  const current = photos.find((entry) => entry.id === selected) ?? photos[0];
  if (!current) return null;
  return (
    <figure className="prints" data-demo="prints">
      <div className="proofs">
        {photos.map((entry) => (
          <button
            type="button"
            key={entry.id}
            onClick={() => select(entry.id)}
            aria-pressed={entry.id === current.id}
            aria-label={entry.source}
          >
            <Image
              src={frame(entry.frame)}
              fill
              sizes="(max-width: 940px) 40vw, 260px"
              alt={tr(entry.description, locale)}
            />
            {entry.id === current.id && <Check className="proof-mark" size={18} />}
          </button>
        ))}
      </div>
      <div className="caption">
        <code>
          <StableCopy samples={photos.map((entry) => entry.source)}>{current.source}</StableCopy>
        </code>
        <span aria-live="polite">
          <StableCopy samples={photos.map((entry) => tr(entry.tags, locale))}>
            {tr(current.tags, locale)}
          </StableCopy>
        </span>
        <Link className="prints-more" href={href(locale, "/use-cases/travel-archive")}>
          {dict.seeExample}
          <ArrowRight size={15} />
        </Link>
      </div>
      <figcaption>{dict.illustrative}</figcaption>
    </figure>
  );
}
