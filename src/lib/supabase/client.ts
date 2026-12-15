import { createBrowserClient } from "@supabase/ssr";
import type { Database } from "./database.types";
import { deduplicateCookies } from "./cookie-utils";

// Singleton pattern for browser client (client-side only)
let client: ReturnType<typeof createBrowserClient<Database>> | null = null;

const SUPABASE_URL = (process.env.NEXT_PUBLIC_SUPABASE_URL || "").replace(/\/+$/, "");
const SUPABASE_ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || "";

/**
 * Rewrites browser HTTP(S) Supabase requests to the same-origin `/supabase-api` Next.js rewrite.
 * This eliminates cross-origin CORS preflights and bypasses client-side ISP/Cloudflare 526 errors
 * while preserving the canonical SUPABASE_URL for cookie storageKey naming and Realtime WebSockets.
 */
function createProxiedFetch(): typeof fetch {
  return (input: RequestInfo | URL, init?: RequestInit) => {
    if (typeof window !== "undefined" && SUPABASE_URL) {
      try {
        const rawUrl =
          typeof input === "string"
            ? input
            : input instanceof URL
            ? input.toString()
            : input.url;

        if (rawUrl.startsWith(SUPABASE_URL)) {
          const pathAndQuery = rawUrl.slice(SUPABASE_URL.length);
          const proxiedUrl = `${window.location.origin}/supabase-api${pathAndQuery.startsWith("/") ? pathAndQuery : `/${pathAndQuery}`}`;

          if (input instanceof Request) {
            return fetch(new Request(proxiedUrl, input), init);
          }
          return fetch(proxiedUrl, init);
        }
      } catch {
        // Fallback to direct fetch if URL parsing fails
      }
    }
    return fetch(input, init);
  };
}

export function createClient() {
  const isBrowser = typeof window !== "undefined";
  if (isBrowser && client) return client;

  const userStorageAdapter = {
    getItem: (key: string): string | null => {
      try {
        if (typeof window !== "undefined" && window.localStorage) {
          return window.localStorage.getItem(key);
        }
      } catch {}
      return null;
    },
    setItem: (key: string, value: string): void => {
      try {
        if (typeof window !== "undefined" && window.localStorage) {
          window.localStorage.setItem(key, value);
        }
      } catch {}
    },
    removeItem: (key: string): void => {
      try {
        if (typeof window !== "undefined" && window.localStorage) {
          window.localStorage.removeItem(key);
        }
      } catch {}
    },
  };

  const browserClient = createBrowserClient<Database>(
    SUPABASE_URL,
    SUPABASE_ANON_KEY,
    {
      global: {
        fetch: createProxiedFetch(),
      },
      auth: {
        userStorage: userStorageAdapter,
      },
      cookieOptions: {
        path: "/",
        sameSite: "lax",
        secure: isBrowser && window.location.protocol === "https:",
      },
      cookies: {
        encode: "tokens-only",
        getAll() {
          if (typeof document === "undefined") return [];
          const raw = document.cookie;
          if (!raw) return [];
          const cookies = raw.split(";").map((p) => {
            const trimmed = p.trim();
            const eqIdx = trimmed.indexOf("=");
            const name = eqIdx > -1 ? trimmed.slice(0, eqIdx).trim() : trimmed;
            const value = eqIdx > -1 ? trimmed.slice(eqIdx + 1).trim() : "";
            return { name, value };
          });
          return deduplicateCookies(cookies);
        },
        setAll(cookiesToSet) {
          if (typeof window === "undefined" || typeof document === "undefined") return;

          const subPaths = ["/student", "/admin", "/trainer", "/institution", "/api", "/api/auth/callback"];

          cookiesToSet.forEach(({ name, value, options }) => {
            // 1. Never store third-party Google OAuth provider tokens in client cookies
            if (
              name.includes("provider-token") ||
              name.includes("provider-refresh-token") ||
              name.includes("provider_token")
            ) {
              document.cookie = `${name}=; path=/; max-age=0; expires=Thu, 01 Jan 1970 00:00:00 GMT; SameSite=Lax`;
              return;
            }

            // 2. Clear any shadowing cookies at subpaths
            subPaths.forEach((sp) => {
              document.cookie = `${name}=; path=${sp}; max-age=0; expires=Thu, 01 Jan 1970 00:00:00 GMT; SameSite=Lax`;
            });

            const isHttps = window.location.protocol === "https:";
            const secureFlag = isHttps ? "; Secure" : "";
            const maxAge = options?.maxAge !== undefined ? `; max-age=${options.maxAge}` : "";
            const expires = options?.expires ? `; expires=${options.expires.toUTCString()}` : "";
            const sameSite = options?.sameSite ? `; samesite=${options.sameSite}` : "; samesite=lax";
            document.cookie = `${name}=${value}; path=/${maxAge}${expires}${sameSite}${secureFlag}`;
          });
        },
      },
    }
  );

  if (isBrowser) {
    client = browserClient;
  }

  return browserClient;
}
