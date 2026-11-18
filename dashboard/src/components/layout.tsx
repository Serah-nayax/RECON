import { Link, useLocation } from "wouter";
import { Settings, AlertTriangle, Map, ListChecks, BookOpen, Moon, Sun, LayoutDashboard } from "lucide-react";
import { useEffect, useState } from "react";
import { Logo } from "@/components/logo";
import { HelpModal } from "@/components/help-modal";
import { getCrawlerApiKey, isCrawlerApiKeyAccepted } from "@/lib/crawlerAuth";
import { useServerInfo } from "@/lib/serverInfo";
import { stepStyle } from "@/lib/steps";
import { applyTheme, getTheme, type Theme } from "@/lib/theme";

export function Layout({ children }: { children: React.ReactNode }) {
  const [location] = useLocation();
  const [theme, setTheme] = useState<Theme>(getTheme);
  const toggleTheme = () => {
    const next: Theme = theme === "dark" ? "light" : "dark";
    applyTheme(next);
    setTheme(next);
  };
  const [hasApiKey, setHasApiKey] = useState(true);
  const [keyRefused, setKeyRefused] = useState(false);
  // Only a shared server needs a key: locally the banner was shown for nothing.
  const needsKey = useServerInfo().data?.local === false;

  useEffect(() => {
    const checkKey = () => {
      const key = getCrawlerApiKey();
      setHasApiKey(!!key);
      if (!key || !needsKey) {
        setKeyRefused(false);
        return;
      }
      void isCrawlerApiKeyAccepted(key).then((ok) => setKeyRefused(!ok));
    };
    checkKey();
    window.addEventListener("storage", checkKey);
    window.addEventListener("api-key-updated", checkKey);
    return () => {
      window.removeEventListener("storage", checkKey);
      window.removeEventListener("api-key-updated", checkKey);
    };
  }, [location, needsKey]);

  // The work in order: who we look for, find, qualify (past qualifications are on that page). Settings apart.
  const mainLinks = [
    { href: "/icp", label: "ICP", icon: BookOpen, step: 1 },
    { href: "/maps", label: "Maps Search", icon: Map, step: 2 },
    { href: "/qualify", label: "Lead Qualifier", icon: ListChecks, step: 3 },
  ];
  const sideLinks = [
    { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
    { href: "/settings", label: "Settings", icon: Settings },
  ];
  const linkClass = (href: string) =>
    `flex items-center gap-2 whitespace-nowrap px-3 py-1.5 rounded-lg transition-colors text-sm ${
      location.startsWith(href)
        ? "bg-primary/12 text-foreground font-medium ring-1 ring-inset ring-primary/30"
        : "text-muted-foreground hover:text-foreground hover:bg-muted"
    }`;

  return (
    <div className="app-bg flex min-h-screen w-full flex-col text-foreground selection:bg-primary selection:text-primary-foreground font-sans">
      <header className="sticky top-0 z-50 flex h-16 items-center gap-2 border-b border-border bg-background/70 px-6 backdrop-blur-xl">
        <Link href="/" className="group flex items-center gap-2 mr-6 font-semibold tracking-tight text-foreground hover:text-primary transition-colors" data-testid="link-home-logo">
          <Logo animated className="h-9 w-9 dark:drop-shadow-[0_0_10px_rgba(255,77,94,0.35)] transition-transform group-hover:scale-110" />
          <span className="text-lg font-bold tracking-[0.12em] text-foreground">RECON</span>
        </Link>
        <nav className="flex items-center gap-1">
          {mainLinks.map((link) => {
            const Icon = link.icon;
            return (
              <Link key={link.href} href={link.href} className={`group ${linkClass(link.href)}`}>
                <span
                  className={`flex h-5 w-5 items-center justify-center rounded-full text-xs font-semibold tabular-nums ${
                    location.startsWith(link.href) ? `${stepStyle(link.step).badge} shadow-md` : "bg-muted text-muted-foreground group-hover:bg-foreground/10"
                  }`}
                >
                  {link.step}
                </span>
                <Icon className={`hidden lg:block h-4 w-4 ${location.startsWith(link.href) ? stepStyle(link.step).text : ""}`} />
                {link.label}
              </Link>
            );
          })}
        </nav>
        <nav className="ml-auto flex items-center gap-1">
          {sideLinks.map((link) => {
            const Icon = link.icon;
            return (
              <Link key={link.href} href={link.href} className={linkClass(link.href)}>
                <Icon className="h-4 w-4" />
                {link.label}
              </Link>
            );
          })}
          <button
            type="button"
            onClick={toggleTheme}
            title={theme === "dark" ? "Light mode" : "Dark mode"}
            aria-label={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
            className="flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            {theme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>
          <HelpModal />
        </nav>
      </header>

      {needsKey && (!hasApiKey || keyRefused) && location !== "/settings" && (
        <div className="bg-destructive/10 border-b border-destructive/20 text-destructive text-sm font-medium px-4 py-3 flex justify-center items-center gap-2">
          <AlertTriangle className="w-4 h-4" />
          <span>
            {keyRefused
              ? "This RECON server refuses the saved access key: replace it in Settings."
              : "Enter the access key of this RECON server to use it."}
          </span>
          <Link href="/settings" className="underline underline-offset-4 ml-2">Settings</Link>
        </div>
      )}

      <main className="flex-1 flex flex-col items-center">
        <div className="w-full max-w-6xl px-6 py-10">
          {children}
        </div>
      </main>
    </div>
  );
}
