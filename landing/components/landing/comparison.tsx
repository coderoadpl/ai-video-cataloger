"use client";

import { ArrowUpRight } from "lucide-react";
import { useState } from "react";
import type { Dictionary } from "@/lib/i18n";
import { IS_NOTARIZED } from "./first-open";

const products = [
  {
    id: "avc",
    name: "AI Video Cataloger",
    sources: [["github.com", "https://github.com/coderoadpl/ai-video-cataloger"]],
  },
  {
    id: "peakto",
    name: "Peakto",
    sources: [
      ["cyme.io/peakto", "https://cyme.io/peakto/"],
      ["cyme.io/pricing", "https://cyme.io/en/pricing/"],
    ],
  },
  {
    id: "invenio",
    name: "Invenio",
    sources: [
      ["getinvenio.com", "https://getinvenio.com/"],
      ["App Store", "https://apps.apple.com/us/app/invenio-video-photo-search/id6757915546?mt=12"],
    ],
  },
  {
    id: "jumper",
    name: "Jumper",
    sources: [
      ["getjumper.io", "https://getjumper.io/"],
      ["getjumper.io/pricing", "https://getjumper.io/pricing"],
    ],
  },
] as const;

const rivals = products.slice(1);
type Rival = (typeof rivals)[number]["id"];

export function Comparison({ dict }: { dict: Dictionary }) {
  const [focus, setFocus] = useState<Rival>("peakto");
  const { compare } = dict;
  return (
    <section id="compare" className="wrap compare" aria-labelledby="compare-title">
      <div className="intro">
        <h2 id="compare-title">{compare.title}</h2>
        <p>{compare.lead}</p>
      </div>
      <div className="switcher" role="group" aria-label={compare.pick}>
        {rivals.map(({ id, name }) => (
          <button type="button" key={id} aria-pressed={focus === id} onClick={() => setFocus(id)}>
            {name}
          </button>
        ))}
      </div>
      <table data-focus={focus}>
        <caption className="sr-only">{compare.caption}</caption>
        <thead>
          <tr>
            <td>
              <span className="sr-only">{compare.feature}</span>
            </td>
            {products.map(({ id, name }) => (
              <th scope="col" key={id} className={id}>
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {compare.rows.map(({ id, label, cells }) => (
            <tr key={id}>
              <th scope="row">{label}</th>
              {products.map((product) => (
                <td key={product.id} className={product.id}>
                  <strong>{cells[product.id].head}</strong>
                  <span>
                    {cells[product.id].note}
                    {id === "platform" && product.id === "avc" && !IS_NOTARIZED && ` ${compare.unsigned}`}
                  </span>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <footer>
        <p>
          {compare.checked} <time dateTime="2026-12-15">{compare.date}</time>. {compare.caveat}
        </p>
        <ul aria-label={compare.sources}>
          {products.map(({ id, name, sources }) => (
            <li key={id}>
              <strong>{name}</strong>
              {sources.map(([label, href]) => (
                <a key={href} href={href} target="_blank" rel="noopener noreferrer">
                  {label}
                  <ArrowUpRight size={13} />
                </a>
              ))}
            </li>
          ))}
        </ul>
      </footer>
    </section>
  );
}
