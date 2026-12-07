/**
 * Resolves the canonical public origin of the site (no trailing slash).
 *
 * Priority:
 *   1. NEXT_PUBLIC_SITE_URL (inlined at build time; set this in Vercel for production)
 *   2. window.location.origin (browser fallback when NEXT_PUBLIC_SITE_URL is unset)
 *   3. VERCEL_PROJECT_PRODUCTION_URL (server-only, auto-provided by Vercel, host only)
 *   4. http://localhost:3000 (local development server fallback)
 */
let warnedMissingSiteUrl = false;

function warnMissingSiteUrlOnce(): void {
  if (warnedMissingSiteUrl) return;
  warnedMissingSiteUrl = true;
  console.warn(
    "[site-url] NEXT_PUBLIC_SITE_URL is not set; falling back to runtime origin."
  );
}

export function getSiteUrl(): string {
  const explicit = process.env.NEXT_PUBLIC_SITE_URL?.trim();
  if (explicit) {
    return stripTrailingSlash(explicit);
  }

  warnMissingSiteUrlOnce();

  if (typeof window !== "undefined" && window.location?.origin) {
    return stripTrailingSlash(window.location.origin);
  }

  const vercelHost = process.env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
  if (vercelHost) {
    return `https://${stripTrailingSlash(vercelHost.replace(/^https?:\/\//, ""))}`;
  }

  return "http://localhost:3000";
}

/** Builds an absolute URL for a site-relative path using {@link getSiteUrl}. */
export function absoluteUrl(path: string): string {
  return `${getSiteUrl()}${path.startsWith("/") ? path : `/${path}`}`;
}

function stripTrailingSlash(value: string): string {
  return value.replace(/\/+$/, "");
}
