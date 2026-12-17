import type { ReactNode } from "react";

export function StableCopy({
  children,
  samples,
}: {
  children: ReactNode;
  samples: readonly string[];
}) {
  return (
    <span className="demo-copy">
      <span className="demo-copy-size" aria-hidden="true">
        {samples.map((sample, index) => <span key={index}>{sample}</span>)}
      </span>
      <span className="demo-copy-text">{children}</span>
    </span>
  );
}
