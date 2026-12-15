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
import { DOWNLOAD_URL } from "@/lib/download";
import type { Dictionary } from "@/lib/i18n";
import { IS_NOTARIZED } from "./first-open";

const clips = [
  { frame: "jellyfish", source: "IMG_4021.mp4", name: "jellyfish-underwater-scene", duration: "00:18" },
  { frame: "lake", source: "DSC_0139.mov", name: "alpine-lake-cabin", duration: "01:42" },
  { frame: "canyon", source: "IMG_5620.mp4", name: "road-through-red-canyon", duration: "00:36" },
  { frame: "city", source: "VID_0273.mov", name: "downtown-rush-hour", duration: "02:05" },
  { frame: "forest", source: "DSC_9532.mp4", name: "river-in-pine-forest", duration: "00:54" },
  { frame: "sunset", source: "IMG_3107.mov", name: "sunset-over-ridges", duration: "00:27" },
  { frame: "coast", source: "VID_4820.mp4", name: "cliffside-village-by-sea", duration: "01:10" },
  { frame: "stars", source: "DSC_0891.mov", name: "stars-above-mountains", duration: "00:49" },
];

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
      <Image
        key={current.frame}
        src={`/frames/${current.frame}.webp`}
        className="still"
        fill
        priority
        alt={hero.clips[index]}
      />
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
              <strong>
                2026-07-18_{current.name}.{current.source.split(".").pop()}
              </strong>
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
            {clips.map(({ frame, duration }, i) => (
              <button
                key={frame}
                type="button"
                aria-label={hero.clips[i]}
                aria-pressed={i === index}
                onClick={() => select(i)}
              >
                <Image src={`/frames/${frame}.webp`} fill alt="" />
                <span>{duration}</span>
              </button>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
