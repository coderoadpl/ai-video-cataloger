import { notFound } from "next/navigation";
import { CompareArticle } from "@/components/pages/compare-pages";
import { getDict } from "@/lib/i18n";
import { compareMetadata, rivalParams } from "@/lib/page-metadata";
import { isRival } from "@/lib/rivals";

type Props = { params: Promise<{ slug: string }> };

export const dynamicParams = false;

export function generateStaticParams() {
  return rivalParams();
}

export async function generateMetadata({ params }: Props) {
  const { slug } = await params;
  return compareMetadata("en", slug);
}

export default async function Page({ params }: Props) {
  const { slug } = await params;
  if (!isRival(slug)) notFound();
  return <CompareArticle dict={getDict("en")} rival={slug} />;
}
