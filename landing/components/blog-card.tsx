import { ArrowRight } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { frame } from "@/lib/asset";

const covers: Record<string, string> = {
  "how-nine-ai-configs-scored-on-real-footage": "riviera",
  "getting-started-catalog-your-first-folder": "passage",
};

const fallbackCovers = ["harbour", "riviera", "passage"];

export function blogCover(slug: string): string {
  const known = covers[slug];
  if (known) return known;
  const index = [...slug].reduce((sum, char) => sum + char.charCodeAt(0), 0) % fallbackCovers.length;
  return fallbackCovers[index] ?? "harbour";
}

interface MetaProps {
  tags: readonly string[];
  date: string;
  dateTime: string;
  readTime: string;
}

export function JournalMeta({ tags, date, dateTime, readTime }: MetaProps) {
  return (
    <span className="journal-meta">
      {tags.map((tag) => (
        <span key={tag}>{tag}</span>
      ))}
      <time dateTime={dateTime}>{date}</time>
      <span>{readTime}</span>
    </span>
  );
}

interface BlogCardProps extends MetaProps {
  url: string;
  slug: string;
  title: string;
  description: string;
  variant: "lead" | "story";
}

export function BlogCard({ url, slug, title, description, date, dateTime, readTime, tags, variant }: BlogCardProps) {
  return (
    <Link href={url} className={`journal-card journal-card--${variant}`}>
      <div className="journal-card-photo">
        <Image
          src={frame(blogCover(slug))}
          fill
          priority={variant === "lead"}
          sizes={variant === "lead" ? "(max-width: 940px) 100vw, 1560px" : "(max-width: 940px) 100vw, 640px"}
          alt=""
        />
      </div>
      <div className="journal-card-text">
        <JournalMeta tags={tags} date={date} dateTime={dateTime} readTime={readTime} />
        <h2>{title}</h2>
        <span className="journal-card-description">{description}</span>
        <ArrowRight className="journal-card-arrow" size={22} />
      </div>
    </Link>
  );
}
