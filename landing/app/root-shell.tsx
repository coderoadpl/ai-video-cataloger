import { UseCaseSheet } from "@/components/pages/use-case-sheet";
import { ThemeProvider } from "@/components/theme-provider";
import { cn } from "@/lib/utils";
import { Inter as FontSans } from "next/font/google";
import "./globals.css";
import "./studio.css";
import "./showcase.css";
import "./studio-editorial.css";
import "./reading-sheet.css";
import "./demo-stability.css";

const fontSans = FontSans({
  subsets: ["latin", "latin-ext"],
  variable: "--font-sans",
});

export function RootShell({
  children,
  lang,
}: Readonly<{
  children: React.ReactNode;
  lang: string;
}>) {
  return (
    <html lang={lang} data-scroll-behavior="smooth" suppressHydrationWarning>
      <body
        className={cn(
          "min-h-screen bg-background font-sans antialiased",
          fontSans.variable
        )}
      >
        <ThemeProvider
          attribute="class"
          defaultTheme="system"
          enableSystem
          disableTransitionOnChange
        >
          {children}
          <UseCaseSheet locale={lang === "pl" ? "pl" : "en"} />
        </ThemeProvider>
      </body>
    </html>
  );
}
