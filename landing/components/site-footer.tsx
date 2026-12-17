import type { Dictionary } from "@/lib/i18n";
import { ArrowUpRight } from "lucide-react";
import Link from "next/link";
import { href } from "@/lib/routes";

export function SiteFooter({ dict }: { dict: Dictionary }) {
  return (
    <footer className="colophon wrap">
      <Link href={href(dict.locale, "/")}>AI Video Cataloger</Link>
      <a href="https://github.com/coderoadpl/ai-video-cataloger/blob/main/LICENSE">
        Elastic License 2.0
      </a>
      <Link href={href(dict.locale, "/use-cases")}>{dict.nav.useCases}</Link>
      <Link href={href(dict.locale, "/compare")}>{dict.nav.compare}</Link>
      <Link href="/blog/">Blog</Link>
      <a href="https://github.com/coderoadpl/ai-video-cataloger">
        GitHub <ArrowUpRight size={14} />
      </a>
      <a href="mailto:kontakt@coderoad.pl?subject=AI%20Video%20Cataloger%20feedback">{dict.feedback}</a>
    </footer>
  );
}
