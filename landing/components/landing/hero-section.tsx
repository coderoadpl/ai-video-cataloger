"use client";

import {
  ArrowDown,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  Download as DownloadIcon,
  Film,
} from "lucide-react";
import Image from "next/image";
import { useState } from "react";
import { frame } from "@/lib/asset";
import { finalName, videos } from "@/lib/content/catalog";
import { DOWNLOAD_URL } from "@/lib/download";
import type { Dictionary } from "@/lib/i18n";
import { IS_NOTARIZED } from "./first-open";

const clips = videos;

export function Download({ dict }: { dict: Dictionary }) {
  return (
    <a className="get" href={DOWNLOAD_URL} download>
      <DownloadIcon size={19} strokeWidth={2.2} />
      {dict.download}
    </a>
  );
}

export function Hero({ dict }: { dict: Dictionary }) {
  const [index, select] = useState(0);
  const current = clips[index];
  const { hero } = dict;
  const step = (by: number) => select((old) => (old + by + clips.length) % clips.length);
  return (
    <section className="theater" id="hero">
      <picture key={current.id}>
        <source
          media="(min-width: 1500px), (min-width: 760px) and (min-resolution: 1.5dppx)"
          srcSet={frame(current.frame === "coast" ? "riviera" : `${current.frame}--wide`)}
        />
        <Image src={frame(current.frame)} className="still" fill loading="eager" fetchPriority="high" alt={hero.clips[index]} />
      </picture>
      <div className="wrap">
        <div className="pitch">
          <h1>
            {hero.title[0]}
            <br />
            {hero.title[1]}
          </h1>
          <p>{hero.intro}</p>
          <div className="actions">
            <Download dict={dict} />
            <a href="#features">
              {hero.action}
              <ArrowDown size={17} />
            </a>
          </div>
          <div className="compat">
            {dict.beta} · macOS · Apple Silicon
            {!IS_NOTARIZED && <a href="#first-open">{dict.install}</a>}
          </div>
        </div>
        <div
          className="deck"
          id="how-it-works"
          role="group"
          aria-label={hero.examples}
          onKeyDown={(event) => {
            if (event.key === "ArrowLeft") step(-1);
            if (event.key === "ArrowRight") step(1);
          }}
        >
          <div className="transport">
            <div className="rename" aria-live="polite" aria-atomic="true">
              <Film size={16} />
              <span>{current.source}</span>
              <ArrowRight size={17} />
              <strong>{finalName(current)}</strong>
            </div>
            <div className="scrub">
              <span>
                0{index + 1} / 0{clips.length}
              </span>
              <button type="button" aria-label={hero.previous} onClick={() => step(-1)}>
                <ChevronLeft size={18} />
              </button>
              <button type="button" aria-label={hero.next} onClick={() => step(1)}>
                <ChevronRight size={18} />
              </button>
            </div>
          </div>
          <div className="reel">
            {clips.map((clip, i) => (
              <button
                key={clip.id}
                type="button"
                aria-label={hero.clips[i]}
                aria-pressed={i === index}
                onClick={() => select(i)}
              >
                <Image src={frame(clip.frame)} fill sizes="(max-width: 740px) 22vw, 140px" alt="" />
                <span>{clip.duration}</span>
              </button>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
