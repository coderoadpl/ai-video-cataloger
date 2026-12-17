import { BlogCard } from "@/components/blog-card";
import { blogSource, formatBlogDate } from "@/lib/blog";
import { getArticles, getCompareLabels } from "@/lib/content/compare";
import { href } from "@/lib/routes";
import { ArrowRight } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Blog | AI Video Cataloger",
  description:
    "Product guides, experiments, and notes from the AI Video Cataloger team.",
  alternates: {
    canonical: "/blog/",
  },
};

export default function BlogPage() {
  const posts = blogSource.getPages().sort((left, right) => {
    return (
      new Date(right.data.date).getTime() - new Date(left.data.date).getTime()
    );
  });
  const lead = posts.find((post) => post.data.featured) ?? posts[0];
  const stories = posts.filter((post) => post !== lead);
  const labels = getCompareLabels("en");

  return (
    <div className="studio journal">
      <header className="wrap journal-head">
        <span className="eyebrow">AI Video Cataloger</span>
        <h1>Blog</h1>
        <p>Product guides, experiments, and notes from the AI Video Cataloger team.</p>
      </header>
      {lead && (
        <BlogCard
          variant="lead"
          url={lead.url}
          slug={lead.slugs[0] ?? ""}
          title={lead.data.title}
          description={lead.data.description}
          date={formatBlogDate(lead.data.date)}
          dateTime={lead.data.date}
          readTime={lead.data.readTime}
          tags={lead.data.tags}
        />
      )}
      {stories.length > 0 && (
        <div className="wrap journal-stories">
          {stories.map((post) => (
            <BlogCard
              key={post.url}
              variant="story"
              url={post.url}
              slug={post.slugs[0] ?? ""}
              title={post.data.title}
              description={post.data.description}
              date={formatBlogDate(post.data.date)}
              dateTime={post.data.date}
              readTime={post.data.readTime}
              tags={post.data.tags}
            />
          ))}
        </div>
      )}
      <section className="wrap teaser journal-compare" id="compare">
        <div>
          <h2>Comparisons</h2>
          <Link className="more" href={href("en", "/compare")}>
            {labels.hubTitle}
            <ArrowRight size={16} />
          </Link>
        </div>
        <ul className="article-links">
          {getArticles("en").map(({ id, title, question }) => (
            <li key={id}>
              <Link href={href("en", `/compare/${id}`)}>
                <strong>{title}</strong>
                <span>{question}</span>
                <ArrowRight size={18} />
              </Link>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
