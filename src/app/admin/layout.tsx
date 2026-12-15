import { AdminTopNav } from "@/components/layouts/admin-top-nav";
import { getAuthenticatedUser, getAuthenticatedProfile } from "@/lib/supabase/server";
import { redirect } from "next/navigation";
import { headers } from "next/headers";
import type { Metadata } from "next";
import { getOriginalRequestPath } from "@/lib/utils";

export const metadata: Metadata = {
  title: "Admin Dashboard",
};

export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const headersList = await headers();
  const { fullOriginalPath } = getOriginalRequestPath(headersList, "/admin/dashboard");

  const { data: { user } } = await getAuthenticatedUser();

  if (!user) {
    const nextTarget = fullOriginalPath || "/admin/dashboard";
    redirect(`/login?error=session_expired&next=${encodeURIComponent(nextTarget)}`);
  }

  const profile = await getAuthenticatedProfile(user.id, user.email);
  if (profile?.status === "suspended") {
    redirect("/login?error=suspended");
  }

  const role = (profile?.role || user.user_metadata?.role || user.app_metadata?.role || "").toLowerCase();
  const isAdmin =
    role === "admin" ||
    role === "super_admin" ||
    role === "founder" ||
    role === "ceo";

  if (!isAdmin) {
    if (role === "trainer") {
      redirect("/trainer/dashboard");
    } else if (role === "institution") {
      redirect("/institution/overview");
    } else {
      redirect("/student/dashboard");
    }
  }

  return (
    <div className="min-h-screen min-h-[100dvh] bg-background">
      <AdminTopNav />
      <main className="pt-[88px] lms-page-container pb-12 animate-fade-up">
        {children}
      </main>
    </div>
  );
}

