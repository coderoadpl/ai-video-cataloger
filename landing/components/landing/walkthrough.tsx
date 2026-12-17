"use client";

import { ArrowDown, ArrowRight, Camera, Cpu, Film, MapPin, ScanFace, Search, Terminal } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Demo } from "@/components/demos/demo";
import { frame } from "@/lib/asset";
import type { UseCaseSlug } from "@/lib/content/use-cases";
import type { Dictionary } from "@/lib/i18n";
import { href } from "@/lib/routes";
import { Prints } from "./prints";

type Tab = {
  id: "photos" | "rename" | "ai" | "cli";
  icon: typeof Camera;
  backdrop: string;
  useCase: UseCaseSlug;
  anchor?: string;
  formats?: string;
};

const tabs: readonly Tab[] = [
  { id: "photos", icon: Camera, backdrop: "crossing", useCase: "travel-archive", formats: "JPG · PNG · HEIC · ARW · DNG" },
  { id: "rename", icon: Film, backdrop: "jellyfish", useCase: "rename-clips", formats: "MP4 · MOV · AVI · MKV · WEBM" },
  { id: "ai", icon: Cpu, backdrop: "coast", useCase: "choose-ai" },
  { id: "cli", icon: Terminal, backdrop: "stars", useCase: "choose-ai", anchor: "cli" },
];

const jumps = [
  { id: "search", icon: Search },
  { id: "map", icon: MapPin },
  { id: "people", icon: ScanFace },
] as const;

function Exhibit({ tab, dict }: { tab: Tab; dict: Dictionary }) {
  switch (tab.id) {
    case "photos":
      return <Prints dict={dict} />;
    case "rename":
      return <Demo id="rename" dict={dict} />;
    case "ai":
      return <Demo id="variants" dict={dict} />;
    case "cli":
      return <Demo id="cli" dict={dict} />;
  }
}

export function Walkthrough({ dict }: { dict: Dictionary }) {
  const [current, choose] = useState<Tab>(tabs[0]);
  useEffect(() => {
    const followAnchor = () => {
      const target = tabs.find((tab) => location.hash === "#" + tab.id);
      if (target) choose(target);
    };
    followAnchor();
    window.addEventListener("hashchange", followAnchor);
    return () => window.removeEventListener("hashchange", followAnchor);
  }, []);
  const copy = dict.chapters[current.id];
  const example = href(dict.locale, `/use-cases/${current.useCase}`);
  return (
    <section className="wrap walkthrough" id="features">
      <h2>{dict.inside}</h2>
      <div className="switcher">
        <div className="switcher-tabs" role="group" aria-label={dict.inside}>
          {tabs.map((tab) => (
            <button type="button" key={tab.id} id={tab.id} aria-pressed={tab.id === current.id} onClick={() => {
              choose(tab);
              history.replaceState(history.state, "", "#" + tab.id);
            }}>
              <tab.icon size={18} />
              {dict.chapters[tab.id].label}
            </button>
          ))}
        </div>
        <div className="switcher-jumps">
          {jumps.map((jump) => (
            <a key={jump.id} href={`#${jump.id}`}>
              <jump.icon size={18} />
              {dict.chapters[jump.id].label}
              <ArrowDown className="jump-arrow" size={15} />
            </a>
          ))}
        </div>
      </div>
      <div className="exhibit">
        <div className="stage" data-chapter={current.id}>
          <div className="stage-backdrop" aria-hidden="true">
            <Image src={frame(current.backdrop)} fill sizes="60vw" alt="" />
          </div>
          <Exhibit tab={current} dict={dict} />
        </div>
        <div className="story" aria-live="polite">
          <span className="eyebrow">
            <current.icon size={16} />
            {copy.label}
          </span>
          <div className="story-copy">
            {tabs.map((tab) => (
              <div key={tab.id} aria-hidden={tab.id !== current.id}>
                <h3>{dict.chapters[tab.id].title}</h3>
                <p>{dict.chapters[tab.id].body}</p>
                {tab.formats && <code>{tab.formats}</code>}
              </div>
            ))}
          </div>
          <div className="story-link">
            <span className="more story-link-size" aria-hidden="true">
              {dict.seeExample}
              <ArrowRight size={16} />
            </span>
            {current.id !== "photos" && (
              <Link className="more" href={current.anchor ? `${example}#${current.anchor}` : example}>
                {dict.seeExample}
                <ArrowRight size={16} />
              </Link>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
