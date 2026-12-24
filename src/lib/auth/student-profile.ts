import type { User } from "@supabase/supabase-js";

export interface ResolvedStudentProfile {
  id: string;
  user_id: string | null;
  first_name: string | null;
  last_name: string | null;
  email: string | null;
  role: string | null;
  status: string | null;
}

/**
 * Resolves the student's `profiles` row from the authenticated Supabase user.
 * `assessment_attempts.student_id` references `profiles(id)`.
 * If no `profiles` row exists, creates one safely from session data.
 */
export async function resolveStudentProfile(
  adminClient: any,
  user: User
): Promise<{ profile: ResolvedStudentProfile | null; error: string | null }> {
  const orFilter = `user_id.eq.${user.id},id.eq.${user.id}${user.email ? `,email.eq.${user.email}` : ""}`;

  const { data: existing, error: selectError } = await adminClient
    .from("profiles")
    .select("id, user_id, first_name, last_name, email, role, status")
    .or(orFilter)
    .limit(1)
    .maybeSingle();

  if (selectError) {
    console.error("resolveStudentProfile select error:", selectError.message);
    return { profile: null, error: selectError.message };
  }

  if (existing?.id) {
    return { profile: existing as ResolvedStudentProfile, error: null };
  }

  const emailPrefix = (user.email || "student").split("@")[0];
  const { data: created, error: createError } = await adminClient
    .from("profiles")
    .insert({
      id: user.id,
      user_id: user.id,
      email: user.email,
      first_name: user.user_metadata?.first_name || emailPrefix,
      last_name: user.user_metadata?.last_name || "",
      role: "student",
      status: "active",
    })
    .select("id, user_id, first_name, last_name, email, role, status")
    .maybeSingle();

  if (createError) {
    console.error("resolveStudentProfile insert error:", createError.message);
    return { profile: null, error: createError.message };
  }

  return { profile: (created as ResolvedStudentProfile) || null, error: null };
}
