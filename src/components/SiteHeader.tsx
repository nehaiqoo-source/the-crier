import Link from "next/link";

type NavKey = "predict" | "agent" | "feed" | "stats" | "connect";

const NAV: { key: NavKey; href: string; label: string }[] = [
  { key: "predict", href: "/", label: "Predict" },
  { key: "agent", href: "/agent", label: "Agent log" },
  { key: "feed", href: "/feed", label: "Feed" },
  { key: "stats", href: "/stats", label: "Stats" },
  { key: "connect", href: "/connect", label: "Connect your agent" },
];

/**
 * Shared wordmark + nav used on every page so there's always a link back to
 * Predict (the home route) and a consistent sense of place. The blinking
 * cursor reads as a live terminal/ticker -- the agent is always broadcasting.
 */
export function SiteHeader({ active }: { active: NavKey }) {
  return (
    <div className="flex items-center justify-between gap-3 flex-wrap">
      <Link href="/" className="flex items-center gap-0.5 group shrink-0">
        <span
          className="font-mono font-bold text-lg sm:text-xl uppercase tracking-widest group-hover:opacity-80 transition-opacity"
          style={{ color: "var(--fg)" }}
        >
          Crier<span style={{ color: "var(--accent)" }}>_</span>Market
        </span>
        <span className="crier-cursor" aria-hidden />
      </Link>
      <nav className="flex flex-wrap items-center gap-1.5 text-sm">
        {NAV.map((item) => (
          <Link
            key={item.key}
            href={item.href}
            aria-current={active === item.key ? "page" : undefined}
            className="rounded-lg px-3 py-1.5 font-medium transition-colors"
            style={
              active === item.key
                ? { background: "var(--accent)", color: "var(--surface)" }
                : { background: "var(--surface-2)", color: "var(--muted)" }
            }
          >
            {item.label}
          </Link>
        ))}
      </nav>
    </div>
  );
}
