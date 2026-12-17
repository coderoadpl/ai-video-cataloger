import { UseCaseIndex } from "@/components/pages/use-case-pages";
import { getDict } from "@/lib/i18n";
import { getUseCaseIndexMetadata } from "@/lib/page-metadata";

export const metadata = getUseCaseIndexMetadata("en");

export default function Page() {
  return <UseCaseIndex dict={getDict("en")} />;
}
