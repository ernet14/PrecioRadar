import Link from "next/link";
import { argentinaDay, getRelevantEvent } from "@/data/commercialEvents";

export function CommercialEventBanner({
  now = new Date(),
  action = { href: "/promos-hoy", label: "Ver promos y precios" },
}: {
  now?: Date;
  action?: { href: string; label: string };
}) {
  const event = getRelevantEvent(now);
  if (!event) return null;
  const active = argentinaDay(now) >= event.start;

  return (
    <section className="border-y border-amber-200 bg-amber-50">
      <div className="mx-auto flex max-w-6xl flex-col gap-3 px-5 py-3 sm:flex-row sm:items-center sm:justify-between sm:py-4">
        <div>
          <p className="text-xs font-bold uppercase tracking-wide text-amber-700">
            {active ? "Evento activo" : "Evento próximo"}
          </p>
          <p className="mt-1 text-sm font-semibold text-slate-950 sm:text-base">
            {event.name} · Compará precios e historial antes de comprar.
          </p>
        </div>
        <Link
          className="inline-flex h-11 shrink-0 items-center justify-center rounded-lg bg-slate-950 px-4 text-sm font-semibold text-white transition hover:bg-slate-800"
          href={action.href}
        >
          {action.label}
        </Link>
      </div>
    </section>
  );
}
