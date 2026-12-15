import { cache } from "react";
import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import type { Database } from "./database.types";
import { deduplicateCookies } from "./cookie-utils";

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL || "";
const SUPABASE_ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY || "";
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";

export async function createClient() {
  const cookieStore = await cookies();

  return createServerClient<Database>(
    SUPABASE_URL,
    SUPABASE_ANON_KEY,
    {
      cookieOptions: {
        path: "/",
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
      },
      cookies: {
        encode: "tokens-only",
        getAll() {
          return deduplicateCookies(cookieStore.getAll());
        },
        setAll(cookiesToSet) {
          try {
            cookiesToSet.forEach(({ name, value, options }) => {
              // 1. Drop third-party provider tokens (Google OAuth access/refresh tokens).
              // Storing them in cookies adds 3-5 KB of header weight, causing 494 REQUEST_HEADER_TOO_LARGE on Vercel.
              if (
                name.includes("provider-token") ||
                name.includes("provider-refresh-token") ||
                name.includes("provider_token")
              ) {
                try {
                  cookieStore.set(name, "", {
                    path: "/",
                    maxAge: 0,
                    expires: new Date(0),
                  });
                } catch {}
                return;
              }

              // 2. Enforce host-only scoping (domain: undefined) and standard root path
              cookieStore.set(name, value, {
                ...options,
                path: "/",
                sameSite: "lax",
                secure: process.env.NODE_ENV === "production",
                domain: undefined,
              });
            });
          } catch {
            // Server Component ignore (Next.js prohibits cookie writes during render)
          }
        },
      },
    }
  );
}

// Admin client with service role for server-side database access (does not touch auth cookies)
export async function createAdminClient() {
  return createServerClient<Database>(
    SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY,
    {
      cookies: {
        getAll() {
          return [];
        },
        setAll() {
          // Service role client never sets browser cookies
        },
      },
    }
  );
}

/**
 * Request-scoped memoized authentication lookup.
 * Eliminates duplicate network calls to Supabase Auth within the same request lifecycle (e.g. Layout + Page).
 */
export const getAuthenticatedUser = cache(async () => {
  const supabase = await createClient();
  return await supabase.auth.getUser();
});

/**
 * Request-scoped memoized profile role/status lookup.
 * Eliminates duplicate profile queries across Layout and Page in the same RSC request.
 */
export const getAuthenticatedProfile = cache(async (userId: string, email?: string) => {
  const supabase = await createClient();
  const filter = `user_id.eq.${userId},id.eq.${userId}${email ? `,email.eq.${email}` : ""}`;
  const { data: profileData } = await supabase
    .from("profiles")
    .select("role, status, college")
    .or(filter)
    .maybeSingle();

  if (profileData) {
    return profileData as { role?: string; status?: string; college?: string };
  }

  try {
    const adminClient = await createAdminClient();
    const { data } = await adminClient
      .from("profiles")
      .select("role, status, college")
      .or(filter)
      .maybeSingle();
    if (data) {
      return data as { role?: string; status?: string; college?: string };
    }
  } catch {
    // Non-blocking fallback
  }

  return null;
});
