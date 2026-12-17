import { ArrowLeft, ArrowRight } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { UseCaseList } from "@/components/landing/chapters";
import { Differences, Matrix, Sources } from "@/components/landing/comparison";
import { Closing } from "@/components/landing/landing-page";
import { frame } from "@/lib/asset";
import { getArticle, getArticles, getCompareLabels } from "@/lib/content/compare";
import type { Dictionary } from "@/lib/i18n";
import { product, type RivalId } from "@/lib/rivals";
import { href } from "@/lib/routes";
import { CompareFigure } from "./compare-figure";
import { comparePhotos, Cover, Plate } from "./reading";

function Checked({ dict }: { dict: Dictionary }) {
  return (
    <p className="checked">
      {dict.compare.checked} <time dateTime="2026-12-15">{dict.compare.date}</time>
    </p>
  );
}

export function CompareHub({ dict }: { dict: Dictionary }) {
  const { locale } = dict;
  const labels = getCompareLabels(locale);
  return (
    <div className="studio sub">
      <header className="wrap page-head">
        <span className="eyebrow">{dict.nav.compare}</span>
        <h1>{labels.hubTitle}</h1>
        <p className="lede">{dict.compare.lead}</p>
        <Checked dict={dict} />
      </header>
      <section className="wrap verdicts">
        {getArticles(locale).map(({ id, frame: still, title, question, quick }) => (
          <article key={id}>
            <span className="verdict-still">
              <Image src={frame(still)} fill sizes="(max-width: 940px) 92vw, 360px" alt="" />
            </span>
            <div>
              <h2>{title}</h2>
              <p className="question">{question}</p>
              <p>
                <b>{labels.quick}: </b>
                {quick}
              </p>
              <Link className="more" href={href(locale, `/compare/${id}`)}>
                {labels.read}
                <ArrowRight size={16} />
              </Link>
            </div>
          </article>
        ))}
      </section>
      <div className="wrap">
        <Matrix dict={dict} title={labels.matrixTitle} />
        <Sources dict={dict} />
      </div>
      <Closing dict={dict} />
    </div>
  );
}

export function CompareArticle({ dict, rival }: { dict: Dictionary; rival: RivalId }) {
  const { locale } = dict;
  const labels = getCompareLabels(locale);
  const article = getArticle(locale, rival);
  const { name } = product(rival);
  const others = getArticles(locale).filter(({ id }) => id !== rival);
  const photos = comparePhotos[rival];
  return (
    <div className="studio sub reading" data-compare={rival}>
      <article>
        <Cover photo={photos.cover}>
          <Link className="crumb" href={href(locale, "/compare")}>
            <ArrowLeft size={16} />
            {dict.teaser.all}
          </Link>
          <p className="journal-meta">
            <span>{labels.eyebrow}</span>
            <span>
              {dict.compare.checked} <time dateTime="2026-12-15">{dict.compare.date}</time>
            </span>
          </p>
          <h1>{article.title}</h1>
          <p className="journal-standfirst">{article.question}</p>
        </Cover>
        <div className="wrap narrow compare-body">
          <aside className="quick">
            <h2>{labels.quick}</h2>
            <p>{article.quick}</p>
          </aside>
          <CompareFigure locale={locale} rival={rival} caption={labels.figure} />
        </div>
        <Plate photo={photos.plate} className="reading-example">
          <h2>
            {labels.example}: {article.example.title}
          </h2>
          {article.example.body.map((paragraph) => (
            <p key={paragraph}>{paragraph}</p>
          ))}
        </Plate>
        <div className="wrap narrow compare-body">
          <section className="picks">
            <div>
              <h2>{labels.pick(name)}</h2>
              <ul>
                {article.pickRival.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </div>
            <div className="avc">
              <h2>{labels.pick("AI Video Cataloger")}</h2>
              <ul>
                {article.pickAvc.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </div>
          </section>
          <section>
            <h2>{labels.differ}</h2>
            <Differences dict={dict} rival={rival} />
          </section>
          <section>
            <h2>{labels.tradeoffs}</h2>
            <ul className="tradeoffs">
              {article.tradeoffs.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </section>
          <Sources dict={dict} only={rival} />
        </div>
      </article>
      <section className="wrap uses">
        <h2>{labels.seeUseCase}</h2>
        <UseCaseList dict={dict} only={[article.useCase]} />
      </section>
      <section className="wrap teaser">
        <div>
          <h2>{labels.others}</h2>
          <Link className="more" href={href(locale, "/compare")}>
            {dict.teaser.all}
            <ArrowRight size={16} />
          </Link>
        </div>
        <ul className="article-links">
          {others.map(({ id, title, question }) => (
            <li key={id}>
              <Link href={href(locale, `/compare/${id}`)}>
                <strong>{title}</strong>
                <span>{question}</span>
                <ArrowRight size={18} />
              </Link>
            </li>
          ))}
        </ul>
      </section>
      <Closing dict={dict} />
    </div>
  );
}
