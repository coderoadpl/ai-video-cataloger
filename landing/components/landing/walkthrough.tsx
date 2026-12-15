"use client";

import { Camera, Check, Cpu, Delete, Film, MapPin, RotateCcw, ScanFace, Terminal } from "lucide-react";
import Image from "next/image";
import { useEffect, useRef, useState } from "react";
import type { Dictionary } from "@/lib/i18n";

type Props = { dict: Dictionary };
const chapters = [
  { id: "photos", icon: Camera, demo: Photos },
  { id: "people", icon: ScanFace, demo: People },
  { id: "map", icon: MapPin, demo: Places },
  { id: "video", icon: Film, demo: Video },
  { id: "cli", icon: Terminal, demo: Stream },
  { id: "ai", icon: Cpu, demo: Setup },
] as const;

export function Walkthrough({ dict }: Props) {
  const [chapter, choose] = useState<(typeof chapters)[number]>(chapters[0]);
  const { id, demo: Demo } = chapter;
  const current = dict.chapters[id];
  return (
    <section className="wrap walkthrough" id="features">
      <h2>{dict.inside}</h2>
      <div className="switcher" role="group" aria-label={dict.tour}>
        {chapters.map((item) => (
          <button type="button" key={item.id} aria-pressed={id === item.id} onClick={() => choose(item)}>
            <item.icon size={18} />
            {dict.chapters[item.id].label}
          </button>
        ))}
      </div>
      <div className="exhibit">
        <div className={`stage ${id}`}>
          <Demo dict={dict} />
        </div>
        <div className="story" aria-live="polite">
          <span>
            <chapter.icon size={16} />
            {dict.demo}
          </span>
          <h3>{current.title}</h3>
          <p>{current.body}</p>
          {id === "photos" && <code>JPG · PNG · HEIC · ARW · DNG</code>}
          {id === "video" && <code>MP4 · MOV · AVI · MKV · WEBM</code>}
        </div>
      </div>
    </section>
  );
}

const photos = [
  { file: "DSC_0186.ARW", frame: "lake" },
  { file: "DSC_0418.DNG", frame: "coast" },
  { file: "IMG_6128.HEIC", frame: "forest" },
];

function Photos({ dict }: Props) {
  const [selected, select] = useState(0);
  return (
    <>
      <div className="proofs">
        {photos.map(({ frame, file }, index) => (
          <button
            type="button"
            key={frame}
            onClick={() => select(index)}
            aria-pressed={selected === index}
            aria-label={file}
          >
            <Image src={`/frames/${frame}.webp`} fill alt={dict.tags[index]} />
            {selected === index && <Check size={18} />}
          </button>
        ))}
      </div>
      <div className="caption" aria-live="polite">
        <code>{photos[selected].file}</code>
        <span>{dict.tags[selected]}</span>
      </div>
    </>
  );
}

function Portrait({ alternate }: { alternate: boolean }) {
  return (
    <svg viewBox="0 0 160 160" aria-hidden="true">
      <rect width="160" height="160" fill={alternate ? "#9baabb" : "#d2b793"} />
      <g transform={alternate ? "translate(153 -12) scale(-.96 1.08)" : "rotate(-7 80 80)"}>
        <path fill="#362933" d="M26 148 34 68C32 -4 131 -9 126 80L143 158Z" />
        <path fill={alternate ? "#f6dfbd" : "#304d55"} d="M9 179Q22 115 73 120Q147 115 159 179" />
        <path fill="#a65942" d="M65 89V123Q92 151 100 124L95 85Z" />
        <path fill="#edaa7a" d="M48 61C53 34 101 21 112 56C134 134 52 131 48 61Z" />
        <path fill="#372933" d="M39 89Q26 10 84 19Q129 20 123 75Q94 63 85 39Q68 65 39 89Z" />
        <path
          d="M60 68q8 -5 16 0M94 66q8 -4 14 0M89 71l3 13 -6 1M77 93q9 6 18 -1"
          stroke="#622f31"
          strokeWidth="2"
          strokeLinecap="round"
          fill="none"
        />
        <g fill="#251e28">
          <circle cx="70" cy="74" r="3" />
          <circle cx="100" cy="73" r="3" />
        </g>
        <circle cx="52" cy="85" r="6" stroke="#ffda74" strokeWidth="2" fill="none" />
      </g>
    </svg>
  );
}

function People({ dict }: Props) {
  const pair = useRef<HTMLDivElement>(null);
  useEffect(() => {
    pair.current?.focus({ preventScroll: true });
  }, []);
  const [choice, decide] = useState<number | null>(null);
  return (
    <div
      className="pair"
      role="group"
      aria-label={dict.chapters.people.title}
      ref={pair}
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.repeat) return;
        if (event.key === "Backspace") {
          event.preventDefault();
          decide(null);
        } else if (choice === null && ["1", "2", "3"].includes(event.key)) decide(Number(event.key) - 1);
      }}
    >
      <div className="faces">
        <Portrait alternate={false} />
        <Portrait alternate />
      </div>
      <div className="choices">
        {dict.decisions.map((label, index) => (
          <button
            type="button"
            key={label}
            aria-pressed={choice === index}
            aria-disabled={choice !== null}
            onClick={() => {
              if (choice === null) decide(index);
            }}
          >
            <kbd>{index + 1}</kbd>
            {label}
          </button>
        ))}
      </div>
      <div className="result" aria-live="polite">
        {choice === null ? dict.chapters.people.title : dict.outcomes[choice]}
        <button type="button" aria-disabled={choice === null} onClick={() => decide(null)}>
          <Delete size={16} />
          {dict.undo}
        </button>
      </div>
    </div>
  );
}

function Places({ dict }: Props) {
  const [pin, select] = useState(0);
  return (
    <>
      <svg viewBox="0 0 600 400" preserveAspectRatio="none" aria-hidden="true">
        <path
          fill="#526b5f"
          d="M0 0H600V390L474 319L491 279L439 229L350 245L296 181L239 179L211 119L139 132L81 85L0 111Z"
        />
        <g fill="none" stroke="#c6d6b7" strokeWidth="2" opacity=".55">
          <path d="M0 78Q74 2 144 95T265 121L363 219L467 194L533 311L600 327" />
          <path d="M28 0L119 57L234 38L280 122L333 48L449 197L499 67L600 73" />
          <path d="M219 0L310 82L387 29L499 67L554 182L533 311" />
        </g>
      </svg>
      {["coast", "sunset"].map((frame, i) => (
        <button
          key={frame}
          type="button"
          aria-label={dict.hero.clips[i === 0 ? 6 : 5]}
          aria-pressed={pin === i}
          onClick={() => select(i)}
        >
          <MapPin size={22} />
        </button>
      ))}
      <div className="postcard">
        <Image
          fill
          src={pin === 0 ? "/frames/coast.webp" : "/frames/sunset.webp"}
          alt={dict.hero.clips[pin === 0 ? 6 : 5]}
        />
        <code>{pin === 0 ? "DSC_0418.DNG" : "IMG_3107.mov"}</code>
      </div>
    </>
  );
}

function Video({ dict }: Props) {
  const [duration, setDuration] = useState(150);
  const frames = Math.min(24, Math.max(3, Math.ceil(duration / 30)));
  return (
    <div className="sampling">
      <div>
        <Film size={18} /> IMG_4021.mp4
      </div>
      <code>2026-07-18_jellyfish-underwater-scene.mp4</code>
      <label>
        <span>
          {dict.locale === "pl" ? "Długość filmu" : "Clip length"} <b>{duration} s</b>
        </span>
        <input
          type="range"
          min="15"
          max="900"
          step="15"
          value={duration}
          onChange={(event) => setDuration(event.target.valueAsNumber)}
        />
      </label>
      <output>
        {dict.locale === "pl" ? "Liczba klatek" : "Sampled frames"}: {frames}
      </output>
    </div>
  );
}

const events = [
  {
    type: "started",
    timestamp: "2026-07-18T10:15:00.000Z",
    command: "process_single",
    data: {
      videoPath: "IMG_4021.mp4",
      options: {
        frames: 3,
        skipRename: false,
        timeout: 120,
        whisper: "local",
        whisperModel: "base",
        whisperLanguage: "auto",
      },
    },
  },
  {
    type: "progress",
    timestamp: "2026-07-18T10:15:24.000Z",
    step: "transcribing_audio",
    percentage: 60,
  },
  {
    type: "completed",
    timestamp: "2026-07-18T10:16:12.000Z",
    data: {
      video: "IMG_4021.mp4",
      path: "2026-07-18_jellyfish-underwater-scene.mp4",
      status: "completed",
    },
  },
];

function Stream({ dict }: Props) {
  const [length, update] = useState(events.length);
  useEffect(() => {
    if (length === events.length) return;
    const timer = setTimeout(() => update(length + 1), 550);
    return () => clearTimeout(timer);
  }, [length]);
  return (
    <div className="shell">
      <code>$ ai-video-cataloger process ./IMG_4021.mp4 --json</code>
      <pre aria-live="polite">
        {events.map((event, index) => (
          <span key={event.type} style={{ visibility: index < length ? "visible" : "hidden" }}>
            {JSON.stringify(event)}
            {"\n"}
          </span>
        ))}
      </pre>
      <button type="button" disabled={length < events.length} onClick={() => update(0)}>
        <RotateCcw size={15} />
        {dict.replay}
      </button>
    </div>
  );
}

function Setup({ dict }: Props) {
  const [index, select] = useState(0);
  return (
    <div className="setup" id="recommendations">
      <div className="choices">
        {dict.options.map(({ name }, i) => (
          <button type="button" key={name} onClick={() => select(i)} aria-pressed={index === i}>
            {name}
          </button>
        ))}
      </div>
      <h4>{dict.options[index].title}</h4>
      <p>{dict.options[index].body}</p>
    </div>
  );
}
