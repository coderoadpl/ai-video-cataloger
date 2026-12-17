import { ArrowUpRight } from "lucide-react";
import type { Dictionary } from "@/lib/i18n";
import { type ProductId, product, products, type RivalId } from "@/lib/rivals";
import { IS_NOTARIZED } from "./first-open";

function note(dict: Dictionary, row: string, id: ProductId, text: string): string {
  return row === "platform" && id === "avc" && !IS_NOTARIZED ? `${text} ${dict.compare.unsigned}` : text;
}

export function Matrix({ dict, title }: { dict: Dictionary; title: string }) {
  const { compare } = dict;
  return (
    <section className="compare matrix" aria-labelledby="matrix-title">
      <h2 id="matrix-title">{title}</h2>
      <table>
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
              {products.map((entry) => (
                <td key={entry.id} className={entry.id}>
                  <strong>{cells[entry.id].head}</strong>
                  <span>{note(dict, id, entry.id, cells[entry.id].note)}</span>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

export function Differences({ dict, rival }: { dict: Dictionary; rival: RivalId }) {
  const { name } = product(rival);
  return (
    <dl className="differences">
      {dict.compare.rows.map(({ id, label, cells }) => (
        <div key={id}>
          <dt>{label}</dt>
          <dd className="avc">
            <small>AI Video Cataloger</small>
            <strong>{cells.avc.head}</strong>
            <span>{note(dict, id, "avc", cells.avc.note)}</span>
          </dd>
          <dd>
            <small>{name}</small>
            <strong>{cells[rival].head}</strong>
            <span>{cells[rival].note}</span>
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function Sources({ dict, only }: { dict: Dictionary; only?: RivalId }) {
  const { compare } = dict;
  const listed = products.filter(({ id }) => !only || id === "avc" || id === only);
  return (
    <footer className="sources">
      <p>
        {compare.checked} <time dateTime="2026-12-15">{compare.date}</time>. {compare.caveat}
      </p>
      <ul aria-label={compare.sources}>
        {listed.map(({ id, name, sources }) => (
          <li key={id}>
            <strong>{name}</strong>
            {sources.map(([label, url]) => (
              <a key={url} href={url} target="_blank" rel="noopener noreferrer">
                {label}
                <ArrowUpRight size={13} />
              </a>
            ))}
          </li>
        ))}
      </ul>
    </footer>
  );
}
