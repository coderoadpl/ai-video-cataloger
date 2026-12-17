import { asset } from "@/lib/asset";
import type { MDXComponents } from "mdx/types";

export function useMDXComponents(components: MDXComponents): MDXComponents {
  return {
    table: ({ children, ...props }) => (
      <div className="max-w-full overflow-x-auto" tabIndex={0} role="region" aria-label="Scrollable data table">
        <table {...props}>{children}</table>
      </div>
    ),
    img: ({ src, alt, ...props }) => (
      // eslint-disable-next-line @next/next/no-img-element -- MDX images are plain markdown images in a static export without next/image sizing.
      <img {...props} src={typeof src === "string" ? asset(src) : src} alt={alt ?? ""} />
    ),
    a: ({ href, ...props }) => (
      <a {...props} href={typeof href === "string" ? asset(href) : href} />
    ),
    ...components,
  };
}
