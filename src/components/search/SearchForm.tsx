"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/cn";
import { formatCurrencyARS } from "@/lib/utils";
import type { SearchSuggestion } from "@/services/searchLearningService";

type SearchFormProps = {
  buttonClassName?: string;
  defaultValue?: string;
  helperText?: string;
  id?: string;
  inputClassName?: string;
  variant?: "hero" | "compact";
};

export function SearchForm({
  buttonClassName,
  defaultValue = "",
  helperText,
  id = "search-input",
  inputClassName,
  variant = "hero",
}: SearchFormProps) {
  const router = useRouter();
  const compact = variant === "compact";
  const [value, setValue] = useState(defaultValue);
  const [open, setOpen] = useState(false);
  const [suggestions, setSuggestions] = useState<SearchSuggestion[]>([]);
  const [didYouMean, setDidYouMean] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(-1);
  const containerRef = useRef<HTMLDivElement>(null);
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (!open) return;
    const trimmed = value.trim();
    if (/^https?:\/\//i.test(trimmed)) return;

    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/search/suggest?q=${encodeURIComponent(trimmed)}`, {
          signal: controller.signal,
        });
        if (!res.ok) return;
        const data = (await res.json()) as {
          suggestions?: SearchSuggestion[];
          didYouMean?: string | null;
        };
        setSuggestions(Array.isArray(data.suggestions) ? data.suggestions : []);
        setDidYouMean(data.didYouMean ?? null);
        setActiveIndex(-1);
      } catch {
        // Ignorar abortos o errores temporales de autocompletado.
      }
    }, trimmed ? 200 : 0);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [open, value]);

  useEffect(() => {
    function handleOutside(event: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, []);

  function selectSuggestion(item: SearchSuggestion) {
    setOpen(false);
    if (item.kind === "product" && item.slug) {
      router.push(`/producto/${item.slug}`);
      return;
    }
    setValue(item.text);
    router.push(`/buscar?q=${encodeURIComponent(item.text)}`);
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (!open || visibleSuggestions.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((prev) => (prev + 1) % visibleSuggestions.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((prev) => (prev <= 0 ? visibleSuggestions.length - 1 : prev - 1));
    } else if (event.key === "Escape") {
      setOpen(false);
    } else if (event.key === "Enter" && activeIndex >= 0 && visibleSuggestions[activeIndex]) {
      event.preventDefault();
      selectSuggestion(visibleSuggestions[activeIndex]);
    }
  }

  const isUrlInput = /^https?:\/\//i.test(value.trim());
  const visibleSuggestions = isUrlInput ? [] : suggestions;
  const visibleDidYouMean = isUrlInput ? null : didYouMean;
  const listboxId = `${id}-listbox`;
  const showDropdown = open && (visibleSuggestions.length > 0 || Boolean(visibleDidYouMean));

  return (
    <div ref={containerRef}>
      <form
        action="/buscar"
        className="flex flex-col gap-3 sm:flex-row"
        method="get"
        onSubmit={() => setOpen(false)}
        ref={formRef}
      >
        <label className="sr-only" htmlFor={id}>
          Buscar producto
        </label>
        <div className="relative flex-1">
          <svg
            aria-hidden
            className="pointer-events-none absolute left-4 top-1/2 size-5 -translate-y-1/2 text-slate-400"
            fill="none"
            stroke="currentColor"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth="2"
            viewBox="0 0 24 24"
          >
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5" />
          </svg>
          <input
            aria-autocomplete="list"
            aria-controls={showDropdown ? listboxId : undefined}
            aria-expanded={showDropdown}
            autoComplete="off"
            id={id}
            className={cn(
              "w-full min-w-0 rounded-lg border border-slate-200 bg-white pl-11 pr-10 text-base text-slate-950 outline-none transition placeholder:text-slate-400 focus:border-indigo-400 focus:ring-4 focus:ring-indigo-100",
              compact ? "h-12" : "h-14",
              inputClassName,
            )}
            maxLength={600}
            name="q"
            onChange={(event) => {
              setValue(event.target.value);
              setOpen(true);
            }}
            onFocus={() => setOpen(true)}
            onKeyDown={handleKeyDown}
            placeholder="Producto, marca, EAN o enlace de publicación"
            role="combobox"
            type="search"
            value={value}
          />
          {value ? (
            <button
              aria-label="Limpiar búsqueda"
              className="absolute right-3 top-1/2 -translate-y-1/2 rounded-full p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              onClick={() => {
                setValue("");
                setActiveIndex(-1);
                setOpen(true);
              }}
              type="button"
            >
              <svg aria-hidden className="size-4" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                <path d="M18 6 6 18M6 6l12 12" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          ) : null}

          {showDropdown ? (
            <div
              className="absolute left-0 right-0 top-full z-40 mt-2 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl"
              id={listboxId}
              role="listbox"
            >
              {!value.trim() ? (
                <p className="border-b border-slate-100 bg-slate-50 px-4 py-2 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  Búsquedas populares
                </p>
              ) : null}
              <ul className="max-h-[55vh] divide-y divide-slate-100 overflow-y-auto sm:max-h-80">
                {visibleSuggestions.map((item, idx) => (
                  <li
                    aria-selected={idx === activeIndex}
                    className={`flex min-h-11 cursor-pointer items-center justify-between gap-3 px-4 py-2.5 text-sm transition ${
                      idx === activeIndex ? "bg-indigo-50 text-indigo-950" : "text-slate-800 hover:bg-slate-50"
                    }`}
                    key={`${item.kind}-${item.slug ?? item.text}`}
                    onMouseDown={(event) => {
                      event.preventDefault();
                      selectSuggestion(item);
                    }}
                    role="option"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <span
                        className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                          item.kind === "product"
                            ? "bg-emerald-50 text-emerald-700"
                            : item.kind === "synonym"
                              ? "bg-violet-50 text-violet-700"
                              : "bg-blue-50 text-blue-700"
                        }`}
                      >
                        {item.kind === "product" ? "Ficha" : item.kind === "synonym" ? "Sinónimo" : "Popular"}
                      </span>
                      <span className="truncate font-medium">{item.text}</span>
                    </span>
                    {item.kind === "product" && typeof item.price === "number" ? (
                      <span className="shrink-0 text-right text-xs font-semibold text-slate-600">
                        {formatCurrencyARS(item.price)}
                        {item.storeCount && item.storeCount > 1 ? ` · ${item.storeCount}t` : ""}
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
              {visibleDidYouMean ? (
                <button
                  className="flex w-full items-center gap-2 border-t border-slate-100 bg-indigo-50/60 px-4 py-2.5 text-left text-xs text-slate-700 hover:bg-indigo-50"
                  onMouseDown={(event) => {
                    event.preventDefault();
                    const prev = value.trim();
                    setOpen(false);
                    setValue(visibleDidYouMean);
                    const fromParam = prev && !/^https?:\/\//i.test(prev) ? `&from=${encodeURIComponent(prev.slice(0, 80))}` : "";
                    router.push(`/buscar?q=${encodeURIComponent(visibleDidYouMean)}${fromParam}`);
                  }}
                  type="button"
                >
                  <span>¿Quisiste decir</span>
                  <strong className="font-semibold text-indigo-700 underline">{visibleDidYouMean}</strong>
                  <span>?</span>
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
        <Button
          className={cn(compact ? "sm:min-w-28" : "sm:min-w-32 sm:h-14", buttonClassName)}
          size={compact ? "md" : "lg"}
          type="submit"
        >
          Buscar
        </Button>
      </form>
      {helperText ? (
        <p className="px-1 pt-3 text-sm text-slate-500">{helperText}</p>
      ) : null}
    </div>
  );
}
