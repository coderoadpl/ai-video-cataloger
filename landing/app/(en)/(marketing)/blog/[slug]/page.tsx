import { BlogCard, blogCover, JournalMeta } from "@/components/blog-card";
import { FirstOpen } from "@/components/landing/first-open";
import { asset, frame } from "@/lib/asset";
import { blogSource, formatBlogDate } from "@/lib/blog";
import { href } from "@/lib/routes";
import { ArrowLeft, ArrowRight } from "lucide-react";
import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { notFound } from "next/navigation";

interface BlogPostProps {
  params: Promise<{ slug: string }>;
}

export const dynamicParams = false;

export function generateStaticParams() {
  return blogSource.getPages().map((page) => ({
    slug: page.slugs[0],
  }));
}

export async function generateMetadata({
  params,
}: BlogPostProps): Promise<Metadata> {
  const { slug } = await params;
  const page = blogSource.getPage([slug]);

  if (!page) {
    return {};
  }

  return {
    title: `${page.data.title} | AI Video Cataloger`,
    description: page.data.description,
    authors: [{ name: page.data.author }],
    alternates: {
      canonical: page.url,
    },
    openGraph: {
      title: page.data.title,
      description: page.data.description,
      type: "article",
      url: page.url,
      publishedTime: page.data.date,
      authors: [page.data.author],
      tags: page.data.tags,
      images: [
        {
          url: page.data.thumbnail,
          alt: page.data.title,
        },
      ],
    },
    twitter: {
      card: "summary_large_image",
      title: page.data.title,
      description: page.data.description,
      images: [page.data.thumbnail],
    },
  };
}

export default async function BlogPostPage({ params }: BlogPostProps) {
  const { slug } = await params;
  const page = blogSource.getPage([slug]);

  if (!page) {
    notFound();
  }

  const MDXContent = page.data.body;
  const raw = await page.data.getText("raw");
  const showThumbnail = !raw.includes(`](${page.data.thumbnail})`);
  const sections = page.data.toc.filter((item) => item.depth === 2);
  const others = blogSource
    .getPages()
    .filter((other) => other.url !== page.url)
    .sort((left, right) => new Date(right.data.date).getTime() - new Date(left.data.date).getTime());

  return (
    <article className="studio journal">
      <header className="journal-cover">
        <Image className="still" src={frame(blogCover(slug))} fill priority sizes="(max-width: 940px) 100vw, 1560px" alt="" />
        <div className="wrap journal-cover-text">
          <Link className="crumb" href={href("en", "/blog")}>
            <ArrowLeft size={16} />
            All articles
          </Link>
          <JournalMeta
            tags={page.data.tags}
            date={formatBlogDate(page.data.date)}
            dateTime={page.data.date}
            readTime={page.data.readTime}
          />
          <h1>{page.data.title}</h1>
          <p className="journal-standfirst">{page.data.description}</p>
          <p className="journal-byline">By {page.data.author}</p>
        </div>
      </header>
      <div className="wrap journal-layout">
        {sections.length > 1 && (
          <nav className="journal-toc" aria-label="Contents">
            <ol>
              {sections.map((item) => (
                <li key={item.url}>
                  <a href={item.url}>{item.title}</a>
                </li>
              ))}
            </ol>
          </nav>
        )}
        <div className="journal-body">
          {showThumbnail && (
            <figure className="journal-figure">
              <Image
                src={asset(page.data.thumbnail)}
                alt={page.data.title}
                width={1920}
                height={1022}
                priority
                sizes="(max-width: 940px) 100vw, 1100px"
              />
            </figure>
          )}
          <MDXContent components={{ FirstOpen }} />
        </div>
      </div>
      {others.length > 0 && (
        <nav className="wrap journal-stories journal-next" aria-label="All articles">
          {others.map((other) => (
            <BlogCard
              key={other.url}
              variant="story"
              url={other.url}
              slug={other.slugs[0] ?? ""}
              title={other.data.title}
              description={other.data.description}
              date={formatBlogDate(other.data.date)}
              dateTime={other.data.date}
              readTime={other.data.readTime}
              tags={other.data.tags}
            />
          ))}
          <Link className="more" href={href("en", "/blog")}>
            All articles
            <ArrowRight size={16} />
          </Link>
        </nav>
      )}
    </article>
  );
}
