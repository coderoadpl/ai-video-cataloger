import { ArrowRight, Plus } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { href } from "@/lib/routes";
import { frame } from "@/lib/asset";
import type { Dictionary } from "@/lib/i18n";
import { Chapters, CompareTeaser, UseCases } from "./chapters";
import { FirstOpen, IS_NOTARIZED } from "./first-open";
import { Download, Hero } from "./hero-section";

export function Closing({ dict, inSheet = false }: { dict: Dictionary; inSheet?: boolean }) {
  return (
    <section id={inSheet ? undefined : "cta"} className="closing" style={{ backgroundImage: `url(${frame("sunset--wide")})` }}>
      <h2>{dict.end}</h2>
      <Download dict={dict} />
      <span>{dict.beta} · macOS · Apple Silicon</span>
    </section>
  );
}

export default function LandingPage({ dict }: { dict: Dictionary }) {
  return (
    <div className="studio">
      <Hero dict={dict} />
      <Chapters dict={dict} />
      <section id="offline" className="wrap local-analysis">
        <div className="night-photo">
          <Image src={frame("night-sail")} fill sizes="(max-width: 740px) 90vw, 650px" alt="" />
        </div>
        <div>
          <h2>{dict.offline.title}</h2>
          <p>{dict.offline.body}</p>
          <p>{dict.offline.cloud}</p>
          <Link className="more" href={href(dict.locale, "/use-cases/choose-ai")}>
            {dict.offline.action}
            <ArrowRight size={16} />
          </Link>
        </div>
      </section>
      <UseCases dict={dict} />
      <CompareTeaser dict={dict} />
      <section id="faq" className="wrap questions">
        <h2>{dict.questions}</h2>
        <div>
          {dict.facts.map(({ id, question, answer }) => (
            <details key={id} id={id} open={id === "privacy"}>
              <summary>
                {question}
                <Plus size={19} />
              </summary>
              <p>{answer}</p>
            </details>
          ))}
        </div>
      </section>
      <Closing dict={dict} />
      {!IS_NOTARIZED && (
        <aside id="first-open" className="wrap install">
          <strong>{dict.install}</strong>
          <FirstOpen locale={dict.locale} />
        </aside>
      )}
    </div>
  );
}
