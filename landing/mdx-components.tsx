import type { MDXComponents } from "mdx/types";

export function useMDXComponents(components: MDXComponents): MDXComponents {
  return {
    table: ({ children, ...props }) => (
      <div className="max-w-full overflow-x-auto" tabIndex={0} role="region" aria-label="Scrollable data table">
        <table {...props}>{children}</table>
      </div>
    ),
    ...components,
  };
}
