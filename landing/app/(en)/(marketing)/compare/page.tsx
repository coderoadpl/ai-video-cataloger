import { CompareHub } from "@/components/pages/compare-pages";
import { getDict } from "@/lib/i18n";
import { compareHubMetadata } from "@/lib/page-metadata";

export const metadata = compareHubMetadata("en");

export default function Page() {
  return <CompareHub dict={getDict("en")} />;
}
