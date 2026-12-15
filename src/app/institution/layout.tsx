import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { getAuthenticatedUser, getAuthenticatedProfile } from "@/lib/supabase/server";
import { InstitutionTopNav } from "@/components/layouts/institution-top-nav";
import type { Metadata } from "next";
import { getOriginalRequestPath } from "@/lib/utils";

export const metadata: Metadata = {
  title: "Institution Dashboard",
  description: "Academic and learner performance portal for partner institutions.",
};

export default async function InstitutionLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const headersList = await headers();
  const { fullOriginalPath } = getOriginalRequestPath(headersList, "/institution/overview");

  const { data: { user }, error: authErr } = await getAuthenticatedUser();

  if (authErr || !user) {
    const nextTarget = fullOriginalPath || "/institution/overview";
    redirect(`/login?error=session_expired&next=${encodeURIComponent(nextTarget)}`);
  }

  const userProfile = await getAuthenticatedProfile(user.id, user.email);
  if (userProfile?.status === "suspended") {
    redirect("/login?error=suspended");
  }

  const role = (
    userProfile?.role ||
    user.user_metadata?.role ||
    user.app_metadata?.role ||
    ""
  ).toLowerCase();

  const isAllowed =
    role === "institution" ||
    role === "admin" ||
    role === "super_admin";

  if (!isAllowed) {
    if (role === "trainer") {
      redirect("/trainer/dashboard");
    } else {
      redirect("/student/dashboard");
    }
  }

  return (
    <div className="min-h-screen min-h-[100dvh] bg-background text-foreground flex flex-col">
      <InstitutionTopNav />
      <main className="pt-[88px] lms-page-container pb-12 flex-1 animate-fade-up">
        {children}
      </main>
    </div>
  );
}

