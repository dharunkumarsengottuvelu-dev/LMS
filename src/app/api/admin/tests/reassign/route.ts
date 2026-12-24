import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getErrorMessage } from "@/lib/utils";
import { authenticateAdminSession } from "@/app/api/admin/_auth";

export async function POST(request: NextRequest) {
  try {
    const auth = await authenticateAdminSession(["super_admin", "admin", "trainer"]);
    if (auth.errorResponse) return auth.errorResponse;
    const adminClient = auth.adminClient || createAdminClient();
    const body = await request.json();
    const { testId, isCommon, assignedBatches, resetAttempts = true, candidateIds } = body;

    if (!testId) {
      return NextResponse.json({ error: "Missing test ID" }, { status: 400 });
    }

    const { data: currentTest, error: fetchErr } = await adminClient
      .from("assessments")
      .select("*")
      .eq("id", testId)
      .single();

    if (fetchErr || !currentTest) {
      return NextResponse.json({ error: "Assessment not found" }, { status: 404 });
    }

    let meta: any = {};
    if (currentTest.tags && currentTest.tags[0]) {
      try {
        meta = JSON.parse(currentTest.tags[0]);
      } catch {}
    }

    const reassignedBatches = isCommon ? [] : assignedBatches || [];
    const reassignedAt = new Date().toISOString();

    meta.isCommon = Boolean(isCommon);
    meta.assignedBatches = reassignedBatches;
    meta.reassignedAt = reassignedAt;

    // Update assessment to active and set batches
    const { error: updateErr } = await adminClient
      .from("assessments")
      .update({
        status: "active",
        is_common: Boolean(isCommon),
        assigned_batches: reassignedBatches,
        tags: [JSON.stringify(meta)],
      })
      .eq("id", testId);

    if (updateErr) {
      throw updateErr;
    }

    // Reset previous attempts if requested
    if (resetAttempts) {
      let resetQuery = adminClient
        .from("assessment_attempts")
        .delete()
        .eq("assessment_id", testId);

      if (candidateIds && candidateIds.length > 0) {
        resetQuery = resetQuery.in("student_id", candidateIds);
      }

      const { error: resetErr } = await resetQuery;
      if (resetErr) {
        return NextResponse.json(
          { error: `Failed to reset assessment attempts: ${resetErr.message}` },
          { status: 500 }
        );
      }
    }

    return NextResponse.json({
      success: true,
      message: `Test "${currentTest.title}" successfully reassigned! Candidates can now retake this assessment.`,
      reassignedAt,
    });
  } catch (error) {
    console.error("POST /api/admin/tests/reassign error:", error);
    return NextResponse.json({ error: getErrorMessage(error) }, { status: 500 });
  }
}
