import Link from "next/link";
import {
  daysUntilEvent,
  formatEventDateRange,
  getEventPhase,
  getRelevantEvents,
  type CommercialEvent,
  type CommercialEventFamily,
  type CommercialEventOverridesMap,
  type CommercialEventTheme,
} from "@/data/commercialEvents";

const THEME_STYLES: Record<
  CommercialEventTheme,
  {
    wrapper: string;
    iconBox: string;
    activeBadge: string;
    upcomingBadge: string;
    metaText: string;
    button: string;
  }
> = {
  indigo: {
    wrapper: "border-y border-indigo-200/90 bg-gradient-to-r from-indigo-50 via-white to-violet-50/70",
    iconBox: "bg-indigo-600 text-white shadow-sm shadow-indigo-600/20",
    activeBadge: "bg-indigo-600 text-white",
    upcomingBadge: "bg-indigo-100 text-indigo-800",
    metaText: "text-indigo-900/80",
    button: "bg-indigo-600 text-white hover:bg-indigo-700",
  },
  violet: {
    wrapper: "border-y border-violet-200/90 bg-gradient-to-r from-violet-50 via-white to-indigo-50/70",
    iconBox: "bg-violet-600 text-white shadow-sm shadow-violet-600/20",
    activeBadge: "bg-violet-600 text-white",
    upcomingBadge: "bg-violet-100 text-violet-800",
    metaText: "text-violet-900/80",
    button: "bg-violet-600 text-white hover:bg-violet-700",
  },
  emerald: {
    wrapper: "border-y border-emerald-200/90 bg-gradient-to-r from-emerald-50 via-white to-indigo-50/50",
    iconBox: "bg-emerald-600 text-white shadow-sm shadow-emerald-600/20",
    activeBadge: "bg-emerald-700 text-white",
    upcomingBadge: "bg-emerald-100 text-emerald-900",
    metaText: "text-emerald-900/80",
    button: "bg-slate-950 text-white hover:bg-slate-800",
  },
  amber: {
    wrapper: "border-y border-amber-200/90 bg-gradient-to-r from-amber-50 via-white to-indigo-50/40",
    iconBox: "bg-amber-600 text-white shadow-sm shadow-amber-600/20",
    activeBadge: "bg-amber-700 text-white",
    upcomingBadge: "bg-amber-100 text-amber-900",
    metaText: "text-amber-900/85",
    button: "bg-slate-950 text-white hover:bg-slate-800",
  },
  rose: {
    wrapper: "border-y border-rose-200/90 bg-gradient-to-r from-rose-50 via-white to-violet-50/50",
    iconBox: "bg-rose-600 text-white shadow-sm shadow-rose-600/20",
    activeBadge: "bg-rose-700 text-white",
    upcomingBadge: "bg-rose-100 text-rose-900",
    metaText: "text-rose-900/80",
    button: "bg-slate-950 text-white hover:bg-slate-800",
  },
  sky: {
    wrapper: "border-y border-sky-200/90 bg-gradient-to-r from-sky-50 via-white to-indigo-50/60",
    iconBox: "bg-sky-600 text-white shadow-sm shadow-sky-600/20",
    activeBadge: "bg-sky-700 text-white",
    upcomingBadge: "bg-sky-100 text-sky-900",
    metaText: "text-sky-900/80",
    button: "bg-indigo-600 text-white hover:bg-indigo-700",
  },
};

function EventIcon({ family }: { family: CommercialEventFamily }) {
  const common = {
    "aria-hidden": true as const,
    width: 20,
    height: 20,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 2,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
  };

  switch (family) {
    case "ano-nuevo":
      return <svg {...common}><path d="M12 3v3M12 18v3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M3 12h3M18 12h3M4.9 19.1 7 17M17 7l2.1-2.1" /><circle cx="12" cy="12" r="3" /></svg>;
    case "reyes-magos":
      return <svg {...common}><path d="M3 18h18l-2-10-4 4-3-6-3 6-4-4-2 10Z" /></svg>;
    case "san-valentin":
      return <svg {...common}><path d="M12 20s-7-4.5-9-9a5 5 0 0 1 9-3 5 5 0 0 1 9 3c-2 4.5-9 9-9 9Z" /></svg>;
    case "vuelta-al-colegio":
      return <svg {...common}><path d="M4 10a4 4 0 0 1 4-4h8a4 4 0 0 1 4 4v9a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-9Z" /><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M8 14h8" /></svg>;
    case "pascuas":
      return <svg {...common}><path d="M12 3C8.5 3 6 9 6 14a6 6 0 0 0 12 0c0-5-2.5-11-6-11Z" /><path d="M7 13.5c2 1.2 3.5-1.2 5 0s3-1.2 5 0" /></svg>;
    case "hot-sale":
      return <svg {...common}><path d="M12 2c1 4 5 6 5 11a5 5 0 1 1-10 0c0-2.5 1.2-4.6 2.5-6.2.1 1.6.9 2.7 2 3.2C11.1 7.4 11.4 4.8 12 2Z" /></svg>;
    case "dia-del-padre":
      return <svg {...common}><path d="M14.7 6.3a4 4 0 0 0-5.4 5.4l-5.6 5.6a1.5 1.5 0 0 0 2.1 2.1l5.6-5.6a4 4 0 0 0 5.4-5.4l-2.1 2.1-2.1-2.1 2.1-2.1Z" /></svg>;
    case "dia-del-amigo":
      return <svg {...common}><circle cx="9" cy="8" r="3" /><circle cx="16" cy="9" r="2.5" /><path d="M3 19a6 6 0 0 1 12 0M15 19a4.5 4.5 0 0 1 6-1.5" /></svg>;
    case "dia-del-nino":
      return <svg {...common}><rect x="2.5" y="7" width="19" height="10" rx="5" /><path d="M8 10v4M6 12h4M15.5 11h.01M17.5 13h.01" /></svg>;
    case "dia-de-la-primavera":
      return <svg {...common}><circle cx="12" cy="12" r="2.5" /><path d="M12 3a2.5 2.5 0 0 1 2.5 2.5V9h-5V5.5A2.5 2.5 0 0 1 12 3ZM12 15h2.5A2.5 2.5 0 1 1 12 19.5V15ZM3 12a2.5 2.5 0 0 1 2.5-2.5H9v5H5.5A2.5 2.5 0 0 1 3 12ZM15 9.5h3.5a2.5 2.5 0 1 1 0 5H15v-5Z" /></svg>;
    case "dia-de-la-madre":
      return <svg {...common}><rect x="3" y="8" width="18" height="4" rx="1" /><path d="M12 8v13M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7M12 8c-2.5 0-4-1.2-4-2.8A2.2 2.2 0 0 1 10.2 3C11.4 3 12 4.3 12 8Zm0 0c2.5 0 4-1.2 4-2.8A2.2 2.2 0 0 0 13.8 3C12.6 3 12 4.3 12 8Z" /></svg>;
    case "cybermonday":
      return <svg {...common}><path d="M13 2 4 14h7l-1 8 9-12h-7l1-8Z" /></svg>;
    case "black-friday":
      return <svg {...common}><path d="M20.6 11.4 12.6 3.4A2 2 0 0 0 11.2 3H5a2 2 0 0 0-2 2v6.2a2 2 0 0 0 .6 1.4l8 8a2 2 0 0 0 2.8 0l6.2-6.2a2 2 0 0 0 0-2.8Z" /><circle cx="7.5" cy="7.5" r="1" fill="currentColor" /></svg>;
    case "navidad":
      return <svg {...common}><path d="m12 3-5 6h3l-4 6h3l-3 5h12l-3-5h3l-4-6h3l-5-6Z" /></svg>;
  }
}

function normalizePath(href: string): string {
  return href.split(/[?#]/)[0].replace(/\/+$/, "") || "/";
}

function resolveAction(
  action: { href: string; label: string } | null | undefined,
  currentPath?: string,
) {
  if (!action || !action.href) return null;
  if (action.href.startsWith("#")) return action;
  if (currentPath && normalizePath(action.href) === normalizePath(currentPath)) {
    return null;
  }
  return action;
}

export function CommercialEventBanner({
  now = new Date(),
  action = { href: "/promos-hoy", label: "Ver promos y precios" },
  currentPath,
  events,
  overrides,
  windowDays = 21,
}: {
  now?: Date;
  action?: { href: string; label: string } | null;
  /** Ruta actual (p. ej. "/promos-hoy") para evitar botones que enlacen a la misma página. */
  currentPath?: string;
  /** Eventos ya resueltos por el caller (evita recalcular o re-leer caché). */
  events?: CommercialEvent[];
  overrides?: CommercialEventOverridesMap;
  windowDays?: number;
}) {
  const relevant = events ?? getRelevantEvents(now, windowDays, overrides);
  const event = relevant[0];
  if (!event) return null;

  const phase = getEventPhase(event, now);
  if (phase === "ended") return null;

  const active = phase === "active";
  const days = daysUntilEvent(event, now);
  const statusLabel = active
    ? "Evento activo"
    : days <= 1
      ? "Comienza mañana"
      : `Próximo · en ${days} días`;
  const style = THEME_STYLES[event.theme];
  const secondary = relevant.slice(1, 3);
  const safeAction = resolveAction(action, currentPath);

  return (
    <section
      aria-label={`Evento comercial: ${event.name}`}
      className={style.wrapper}
      data-event-slug={event.slug}
      data-event-phase={phase}
      data-event-date-status={event.dateStatus}
    >
      <div className="mx-auto flex max-w-6xl flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:px-5 sm:py-4">
        <div className="flex min-w-0 items-start gap-3">
          <div className={`mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${style.iconBox}`}>
            <EventIcon family={event.icon} />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide">
              <span className={`rounded-full px-2.5 py-0.5 ${active ? style.activeBadge : style.upcomingBadge}`}>
                {statusLabel}
              </span>
              <span className={`font-semibold normal-case tracking-normal ${style.metaText}`}>
                {formatEventDateRange(event)}
              </span>
              {event.dateStatus === "estimated" ? (
                <span className="rounded-full border border-slate-300 bg-white/90 px-2 py-0.5 text-[10px] font-semibold normal-case tracking-normal text-slate-700">
                  Fecha estimada · a confirmar
                </span>
              ) : null}
            </div>
            <p className="mt-1 break-words text-sm font-bold text-slate-950 sm:text-base">
              {event.name} · {event.headline}
            </p>
            <p className="mt-0.5 text-xs leading-5 text-slate-600">
              {event.subheadline}
            </p>
            {secondary.length > 0 ? (
              <p className="mt-1 text-[11px] font-medium text-slate-600">
                También{" "}
                {secondary.some((item) => getEventPhase(item, now) === "active")
                  ? "en agenda"
                  : "se acerca"}
                :{" "}
                {secondary.map((item, idx) => (
                  <span key={item.slug}>
                    {idx > 0 ? " · " : ""}
                    <span className="font-semibold text-slate-800">{item.shortName}</span> (
                    {formatEventDateRange(item)}
                    {item.dateStatus === "estimated" ? ", est." : ""})
                  </span>
                ))}
              </p>
            ) : null}
          </div>
        </div>
        {safeAction ? (
          <Link
            className={`inline-flex h-11 shrink-0 items-center justify-center rounded-lg px-4 text-sm font-semibold shadow-sm transition ${style.button}`}
            href={safeAction.href}
          >
            {safeAction.label}
          </Link>
        ) : null}
      </div>
    </section>
  );
}
