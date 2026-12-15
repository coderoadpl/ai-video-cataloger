import { Plus } from "lucide-react";
import type { Dictionary } from "@/lib/i18n";
import { Comparison } from "./comparison";
import { FirstOpen, IS_NOTARIZED } from "./first-open";
import { Download, Hero } from "./hero-section";
import { Walkthrough } from "./walkthrough";

export default function LandingPage({ dict }: { dict: Dictionary }) {
  return (
    <div className="studio">
      <Hero dict={dict} />
      <Walkthrough dict={dict} />
      <Comparison dict={dict} />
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
      <section id="cta" className="closing">
        <h2>{dict.end}</h2>
        <Download dict={dict} />
        <span>{dict.beta} · macOS · Apple Silicon</span>
      </section>
      {!IS_NOTARIZED && (
        <aside id="first-open" className="wrap install">
          <strong>{dict.install}</strong>
          <FirstOpen locale={dict.locale} />
        </aside>
      )}
    </div>
  );
}
