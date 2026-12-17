import { ArrowRight, MapPin, ScanFace, Search } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { Demo } from "@/components/demos/demo";
import { frame } from "@/lib/asset";
import { getArticles } from "@/lib/content/compare";
import { getPageLabels, getUseCases, type UseCaseSlug } from "@/lib/content/use-cases";
import type { Dictionary } from "@/lib/i18n";
import { href } from "@/lib/routes";
import { Walkthrough } from "./walkthrough";

type Spot = {
  chapter: "search" | "map" | "people";
  still: string;
  icon: typeof Search;
  useCase: UseCaseSlug;
  anchor?: string;
};

const spots: readonly Spot[] = [
  { chapter: "search", still: "riviera", icon: Search, useCase: "search-speech" },
  { chapter: "map", still: "passage", icon: MapPin, useCase: "travel-archive", anchor: "map" },
  { chapter: "people", still: "harbour", icon: ScanFace, useCase: "travel-archive", anchor: "people" },
];

function Spotlight({ spot, dict }: { spot: Spot; dict: Dictionary }) {
  const { chapter, still, icon: Icon, useCase, anchor } = spot;
  const copy = dict.chapters[chapter];
  const path = href(dict.locale, `/use-cases/${useCase}`);
  return (
    <section className={`spotlight spotlight--${chapter}`} id={chapter} aria-labelledby={`${chapter}-title`}>
      <div className="spotlight-photo">
        <Image src={frame(still)} fill sizes="(max-width: 940px) 100vw, 1560px" alt="" />
      </div>
      <div className="spotlight-body">
        <div className="spotlight-copy">
          <span className="eyebrow">
            <Icon size={16} />
            {copy.label}
          </span>
          <h2 id={`${chapter}-title`}>{copy.title}</h2>
          <p>{copy.body}</p>
          <Link className="more" href={anchor ? `${path}#${anchor}` : path}>
            {dict.seeExample}
            <ArrowRight size={16} />
          </Link>
        </div>
        <Demo id={chapter} dict={dict} />
      </div>
    </section>
  );
}

export function Chapters({ dict }: { dict: Dictionary }) {
  return (
    <>
      <Walkthrough dict={dict} />
      <div className="spotlights">
        {spots.map((spot) => (
          <Spotlight key={spot.chapter} spot={spot} dict={dict} />
        ))}
      </div>
    </>
  );
}

export function UseCaseList({ dict, only }: { dict: Dictionary; only?: readonly UseCaseSlug[] }) {
  const labels = getPageLabels(dict.locale);
  const cases = getUseCases(dict.locale).filter(({ slug }) => !only || only.includes(slug));
  return (
    <ul className="journeys">
      {cases.map(({ slug, frame: still, short, title }) => (
        <li key={slug}>
          <Link href={href(dict.locale, `/use-cases/${slug}`)}>
            <span className="journey-still">
              <Image src={frame(still)} fill sizes="(max-width: 740px) 92vw, (max-width: 1100px) 45vw, 290px" alt="" />
            </span>
            {short !== title && <span className="journey-kicker">{short}</span>}
            <strong>{title}</strong>
            <span className="more" aria-hidden="true">
              {labels.open}
              <ArrowRight size={15} />
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

export function UseCases({ dict }: { dict: Dictionary }) {
  return (
    <section className="wrap uses" id="use-cases">
      <header className="section-head">
        <h2>{dict.uses.title}</h2>
        <p>{dict.uses.lead}</p>
      </header>
      <UseCaseList dict={dict} />
    </section>
  );
}

export function CompareTeaser({ dict }: { dict: Dictionary }) {
  const articles = getArticles(dict.locale);
  return (
    <section className="wrap teaser" id="compare">
      <div>
        <h2>{dict.teaser.title}</h2>
        <p>{dict.teaser.body}</p>
        <Link className="more" href={href(dict.locale, "/compare")}>
          {dict.teaser.all}
          <ArrowRight size={16} />
        </Link>
      </div>
      <ul className="article-links">
        {articles.map(({ id, title, question }) => (
          <li key={id}>
            <Link href={href(dict.locale, `/compare/${id}`)}>
              <strong>{title}</strong>
              <span>{question}</span>
              <ArrowRight size={18} />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
