"use client";

import { useState } from "react";
import { cn } from "@/lib/cn";

type SafeProductImageProps = {
  src: string | null | undefined;
  alt: string;
  className?: string;
  fallbackClassName?: string;
};

function isSafeImageSrc(src: string | null | undefined): src is string {
  if (!src) return false;
  return src.startsWith("https://") || src.startsWith("/");
}

/**
 * Imagen de producto tolerante a CDNs externos nuevos sin romper el render
 * SSR/cliente ni disparar consumo excesivo de Next Image Optimization.
 */
export function SafeProductImage({
  src,
  alt,
  className,
  fallbackClassName,
}: SafeProductImageProps) {
  const [failed, setFailed] = useState(false);

  if (!isSafeImageSrc(src) || failed) {
    return (
      <div
        className={cn(
          "flex h-full w-full items-center justify-center px-4 text-center text-sm font-medium text-slate-400",
          fallbackClassName,
        )}
      >
        Sin imagen
      </div>
    );
  }

  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      alt={alt}
      className={cn("h-full w-full object-contain", className)}
      decoding="async"
      loading="lazy"
      onError={() => setFailed(true)}
      referrerPolicy="no-referrer"
      src={src}
    />
  );
}
