import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { LangBanner } from "@/components/lang-banner";
import { getDict } from "@/lib/i18n";

interface MarketingLayoutProps {
  children: React.ReactNode;
}

export default async function MarketingLayout({
  children,
}: MarketingLayoutProps) {
  const dict = getDict("en");

  return (
    <>
      <LangBanner />
      <SiteHeader dict={dict} />
      <main className="flex-1">{children}</main>
      <SiteFooter dict={dict} />
    </>
  );
}
