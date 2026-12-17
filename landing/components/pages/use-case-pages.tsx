import { ArrowLeft, ArrowRight } from "lucide-react";
import Link from "next/link";
import { Demo } from "@/components/demos/demo";
import { UseCaseList } from "@/components/landing/chapters";
import { Closing } from "@/components/landing/landing-page";
import { getArticle } from "@/lib/content/compare";
import { getPageLabels, getUseCase, type UseCase, type UseCaseSlug } from "@/lib/content/use-cases";
import type { Dictionary } from "@/lib/i18n";
import { href } from "@/lib/routes";
import { Cover, Plate, useCasePhotos } from "./reading";

function Try({ dict, demo, inSheet }: { dict: Dictionary; inSheet: boolean; demo: UseCase["demos"][number] }) {
  return (
    <article id={inSheet ? `sheet-${demo.id}` : demo.id} tabIndex={-1} className="beat" data-layout="wide">
      <div className="beat-title">
        <h3>{demo.title}</h3>
      </div>
      <div className="beat-text">
        <p>{demo.body}</p>
      </div>
      <Demo id={demo.id} dict={dict} />
    </article>
  );
}

export function UseCaseIndex({ dict }: { dict: Dictionary }) {
  const labels = getPageLabels(dict.locale);
  return (
    <div className="studio sub">
      <header className="wrap page-head">
        <span className="eyebrow">{dict.nav.useCases}</span>
        <h1>{labels.indexTitle}</h1>
        <p className="lede">{labels.indexLead}</p>
      </header>
      <section className="wrap uses">
        <UseCaseList dict={dict} />
      </section>
      <Closing dict={dict} />
    </div>
  );
}

export function UseCasePage({ dict, slug, titleId }: { dict: Dictionary; slug: UseCaseSlug; titleId?: string }) {
  const { locale } = dict;
  const labels = getPageLabels(locale);
  const useCase = getUseCase(locale, slug);
  const article = getArticle(locale, useCase.compare);
  const photos = useCasePhotos[slug];
  const [first, ...rest] = useCase.demos;
  return (
    <div className="studio sub reading" data-use-case={slug}>
      <Cover photo={photos.cover}>
        <Link className="crumb" href={href(locale, "/use-cases")}>
          <ArrowLeft size={16} />
          {labels.all}
        </Link>
        <p className="journal-meta">
          <span>{labels.useCase}</span>
          <span>{useCase.short}</span>
        </p>
        <h1 id={titleId}>{useCase.title}</h1>
        <p className="journal-standfirst">{useCase.lede}</p>
      </Cover>
      {first && (
        <section className="wrap beats" aria-label={labels.try}>
          <Try inSheet={Boolean(titleId)} dict={dict} demo={first} />
        </section>
      )}
      <Plate photo={photos.plate} className="io">
        <div>
          <h2>{labels.bring}</h2>
          <ul>
            {useCase.inputs.map(({ label, detail }) => (
              <li key={label}>
                <strong>{label}</strong>
                <span>{detail}</span>
              </li>
            ))}
          </ul>
        </div>
        <ArrowRight className="io-arrow" size={28} aria-hidden="true" />
        <div>
          <h2>{labels.get}</h2>
          <ul>
            {useCase.outputs.map(({ label, detail }) => (
              <li key={label}>
                <strong>{label}</strong>
                <span>{detail}</span>
              </li>
            ))}
          </ul>
        </div>
      </Plate>
      <section className="wrap steps">
        <h2>{labels.steps}</h2>
        <ol>
          {useCase.steps.map(({ title, body }, index) => (
            <li key={title}>
              <span aria-hidden="true">{String(index + 1).padStart(2, "0")}</span>
              <h3>{title}</h3>
              <p>{body}</p>
            </li>
          ))}
        </ol>
      </section>
      {rest.length > 0 && (
        <section className="wrap beats" aria-label={labels.try}>
          {rest.map((demo) => (
            <Try key={demo.id} inSheet={Boolean(titleId)} dict={dict} demo={demo} />
          ))}
        </section>
      )}
      <section className="wrap notes">
        <h2>{labels.notes}</h2>
        <ul>
          {useCase.notes.map((text) => (
            <li key={text}>{text}</li>
          ))}
        </ul>
      </section>
      <section className="wrap teaser">
        <div>
          <h2>{labels.compareWith}</h2>
        </div>
        <ul className="article-links">
          <li>
            <Link href={href(locale, `/compare/${article.id}`)}>
              <strong>{article.title}</strong>
              <span>{article.question}</span>
              <ArrowRight size={18} />
            </Link>
          </li>
        </ul>
      </section>
      <section className="wrap uses">
        <h2>{labels.related}</h2>
        <UseCaseList dict={dict} only={useCase.related} />
      </section>
      <Closing dict={dict} inSheet={Boolean(titleId)} />
    </div>
  );
}
