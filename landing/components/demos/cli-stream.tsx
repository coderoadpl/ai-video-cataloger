"use client";

import { RotateCcw } from "lucide-react";
import { useEffect, useState } from "react";
import { finalName, item } from "@/lib/content/catalog";
import type { Dictionary } from "@/lib/i18n";

const clip = item("jellyfish");

const events = [
  {
    type: "started",
    timestamp: "2026-07-18T10:15:00.000Z",
    command: "process_single",
    data: {
      videoPath: clip.source,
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
      video: clip.source,
      path: finalName(clip),
      status: "completed",
    },
  },
];

const formatted = events.map((event) =>
  JSON.stringify(event, null, 2).split(/("(?:\\.|[^"\\])*":?|\b(?:true|false|null|\d+)\b)/g).map((token, index) => {
    if (index % 2 === 0) return token;
    const kind = token.endsWith(":") ? "key" : token.startsWith('"') ? "string" : "literal";
    return <span key={index} data-token={kind}>{token}</span>;
  }),
);

export function CliStream({ dict }: { dict: Dictionary }) {
  const [index, select] = useState(events.length - 1);
  const [playing, play] = useState(false);
  useEffect(() => {
    if (!playing) return;
    const timer = setTimeout(() => {
      select(index + 1);
      if (index + 1 === events.length - 1) play(false);
    }, 1400);
    return () => clearTimeout(timer);
  }, [index, playing]);
  return (
    <div className="shell">
      <code>$ ai-video-cataloger process ./{clip.source} --json</code>
      <div className="shell-events" role="group" aria-label={dict.locale === "pl" ? "Zdarzenia" : "Events"}>
        {events.map((event, position) => (
          <button key={event.type} type="button" aria-pressed={position === index} onClick={() => {
            play(false);
            select(position);
          }}>
            {event.type}
          </button>
        ))}
      </div>
      <pre key={index} tabIndex={0} aria-label={events[index].type}>
        <code>{formatted[index]}</code>
      </pre>
      <div className="shell-foot">
        <code style={{ visibility: index === events.length - 1 ? "visible" : "hidden" }}>$ echo $?{"\n"}0</code>
        <button type="button" disabled={playing} onClick={() => { select(0); play(true); }}>
          <RotateCcw size={15} />
          {dict.replay}
        </button>
      </div>
    </div>
  );
}
