import { readFileSync } from "node:fs";
import path from "node:path";

const shouldVerify = process.env.CI === "true" || process.env.VERIFY_DOWNLOAD === "1";

if (shouldVerify) {
  const source = readFileSync(path.join(import.meta.dirname, "..", "lib", "download.ts"), "utf8");
  const match = source.match(/https:\/\/github\.com\/[^\s"']+\.dmg/);
  if (!match) {
    console.error("verify-download: could not find a GitHub DMG URL in landing/lib/download.ts");
    process.exit(1);
  }
  const url = match[0];
  const response = await fetch(url, {
    method: "HEAD",
    redirect: "follow",
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    console.error(`verify-download: ${url} returned HTTP ${String(response.status)}`);
    process.exit(1);
  }
  const length = Number(response.headers.get("content-length") ?? "0");
  if (!Number.isFinite(length) || length <= 0) {
    console.error(`verify-download: ${url} returned an empty content-length header`);
    process.exit(1);
  }
  console.log(`verify-download: OK (${String(response.status)}, ${String(length)} bytes) ${url}`);
}
