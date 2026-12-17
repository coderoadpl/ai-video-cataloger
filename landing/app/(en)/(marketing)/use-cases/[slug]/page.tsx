import { notFound } from "next/navigation";
import { UseCasePage } from "@/components/pages/use-case-pages";
import { isUseCaseSlug } from "@/lib/content/use-cases";
import { getDict } from "@/lib/i18n";
import { getUseCaseMetadata, getUseCaseParams } from "@/lib/page-metadata";

type Props = { params: Promise<{ slug: string }> };

export const dynamicParams = false;

export function generateStaticParams() {
  return getUseCaseParams();
}

export async function generateMetadata({ params }: Props) {
  const { slug } = await params;
  return getUseCaseMetadata("en", slug);
}

export default async function Page({ params }: Props) {
  const { slug } = await params;
  if (!isUseCaseSlug(slug)) notFound();
  return <UseCasePage dict={getDict("en")} slug={slug} />;
}
