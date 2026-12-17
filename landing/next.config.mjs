import { createMDX } from "fumadocs-mdx/next";

const withMDX = createMDX();

const basePath = process.env.LANDING_BASE_PATH ?? "";

if (basePath !== "" && !/^\/[a-z0-9-]+(\/[a-z0-9-]+)*$/.test(basePath)) {
  throw new Error(`LANDING_BASE_PATH must look like /some-path without a trailing slash, got "${basePath}"`);
}

const nextConfig = {
  output: "export",
  trailingSlash: true,
  basePath,
  env: {
    NEXT_PUBLIC_BASE_PATH: basePath,
  },
  images: {
    unoptimized: true,
  },
};

export default withMDX(nextConfig);
