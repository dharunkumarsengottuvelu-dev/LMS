import { createClient } from "@supabase/supabase-js";

export function createAdminClient() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error(
      "Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY environment variable. Ensure it is configured securely in server environment variables."
    );
  }

  return createClient(supabaseUrl, serviceRoleKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });
}



// This client is used in the browser and triggers the Google Sign-In
export function createBrowserClient() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || "";
  const proxyUrl =
    typeof window !== "undefined"
      ? `${window.location.origin}/supabase-api`
      : process.env.NEXT_PUBLIC_SUPABASE_PROXY_URL || supabaseUrl;
  const anonKey =
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

  if (!proxyUrl || !anonKey) {
    throw new Error(
      "Missing NEXT_PUBLIC_SUPABASE_PROXY_URL or NEXT_PUBLIC_SUPABASE_ANON_KEY."
    );
  }

  let storageKey: string | undefined;
  if (supabaseUrl) {
    try {
      const ref = new URL(supabaseUrl).hostname.split(".")[0];
      if (ref) storageKey = `sb-${ref}-auth-token`;
    } catch {}
  }

  return createClient(proxyUrl, anonKey, storageKey ? { auth: { storageKey } } : undefined);
}