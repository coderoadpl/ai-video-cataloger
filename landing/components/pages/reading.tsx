import Image from "next/image";
import type { ReactNode } from "react";
import { frame } from "@/lib/asset";
import type { UseCaseSlug } from "@/lib/content/use-cases";
import type { RivalId } from "@/lib/rivals";

type Photo = "riviera" | "passage" | "harbour";
type Photos = { cover: Photo; plate: Photo };

export const useCasePhotos: Record<UseCaseSlug, Photos> = {
  "rename-clips": { cover: "harbour", plate: "passage" },
  "search-speech": { cover: "passage", plate: "riviera" },
  "travel-archive": { cover: "riviera", plate: "harbour" },
  "choose-ai": { cover: "harbour", plate: "riviera" },
};

export const comparePhotos: Record<RivalId, Photos> = {
  peakto: { cover: "riviera", plate: "passage" },
  invenio: { cover: "passage", plate: "harbour" },
  jumper: { cover: "harbour", plate: "riviera" },
};

export function Cover({ photo, children }: { photo: Photo; children: ReactNode }) {
  return (
    <header className="journal-cover reading-cover">
      <Image className="still" src={frame(photo)} fill priority sizes="(max-width: 940px) 100vw, 1560px" alt="" />
      <div className="wrap journal-cover-text">{children}</div>
    </header>
  );
}

export function Plate({ photo, className, children }: { photo: Photo; className: string; children: ReactNode }) {
  return (
    <section className="reading-plate">
      <span className="reading-plate-photo">
        <Image src={frame(photo)} fill sizes="(max-width: 940px) 100vw, 1560px" alt="" />
      </span>
      <div className={`wrap reading-plate-text ${className}`}>{children}</div>
    </section>
  );
}
