"use client";

import { use } from "react";
import { LiveInspectionHub } from "@/components/admin/live-inspection-hub";
import { AdminTopNav } from "@/components/layouts/admin-top-nav";

export default function InspectLiveTestPage({ params }: { params: Promise<{ id: string }> }) {
  const unwrappedParams = use(params);
  
  return (
    <div className="min-h-screen bg-[#F9FAFB] dark:bg-[#09090B] font-sans">
      <AdminTopNav />
      <div className="pt-4">
        <main className="w-full max-w-[1440px] mx-auto px-4 sm:px-6 pt-0 pb-6">
          <LiveInspectionHub examId={unwrappedParams.id} />
        </main>
      </div>
    </div>
  );
}
