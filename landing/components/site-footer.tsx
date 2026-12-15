import type { Dictionary } from "@/lib/i18n";
import { ArrowUpRight } from "lucide-react";
import Link from "next/link";

export function SiteFooter({ dict }: { dict: Dictionary }) {
  return (
    <footer className="colophon wrap">
      <Link href={dict.locale === "en" ? "/" : "/pl/"}>AI Video Cataloger</Link>
      <a href="https://github.com/coderoadpl/ai-video-cataloger/blob/main/LICENSE">
        Elastic License 2.0
      </a>
      <Link href="/blog/">Blog</Link>
      <a href="https://github.com/coderoadpl/ai-video-cataloger">
        GitHub <ArrowUpRight size={14} />
      </a>
      <a href="mailto:kontakt@coderoad.pl?subject=AI%20Video%20Cataloger%20feedback">{dict.feedback}</a>
    </footer>
  );
}
