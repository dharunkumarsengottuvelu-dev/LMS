import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { authenticateAdminSession } from "@/app/api/admin/_auth";
import { getErrorMessage } from "@/lib/utils";
import { dispatchBatchNotification, dispatchLMSEvent } from "@/lib/notifications/dispatcher";
import { extractPracticeIds, isPracticeAssessment } from "@/lib/module-isolation";

export async function GET() {
  try {
    const { errorResponse, adminClient } = await authenticateAdminSession([
      "super_admin",
      "admin",
      "trainer",
    ]);
    if (errorResponse) return errorResponse;

    const [
      { data: assessmentsData, error: assessmentsError },
      { data: practiceTracksData },
      { data: batchMembersData },
      { data: batchesData },
    ] = await Promise.all([
      adminClient
        .from("assessments")
        .select("*")
        .order("created_at", { ascending: false }),
      adminClient
        .from("practice_tracks")
        .select("id, sub_modules, tags"),
      adminClient
        .from("batch_members")
        .select("batch_id, user_id"),
      adminClient
        .from("batches")
        .select("id, name, batch_name, code, description, status")
        .order("created_at", { ascending: false }),
    ]);

    if (assessmentsError) {
      throw assessmentsError;
    }

    const practiceIdSet = extractPracticeIds(practiceTracksData || []);

    // Strict Module Isolation: Filter out all practice modules and practice placeholders
    const authenticTests = (assessmentsData || []).filter(
      (a: any) => !isPracticeAssessment(a, practiceIdSet)
    );

    const batchMemberCounts: Record<string, number> = {};
    (batchMembersData || []).forEach((bm: any) => {
      batchMemberCounts[bm.batch_id] = (batchMemberCounts[bm.batch_id] || 0) + 1;
    });

    const mappedBatches: any[] = (batchesData || []).map((b: any) => {
      let meta: any = {};
      try {
        if (b.description && b.description.startsWith("{")) {
          meta = JSON.parse(b.description);
        }
      } catch {}
      return {
        id: b.id,
        name: b.name || b.batch_name || "Untitled Batch",
        collegeName: meta.collegeName || meta.college_name || "",
        studentCount: batchMemberCounts[b.id] || 0,
      };
    });

    const mappedTests = (authenticTests || []).map((a: any) => {
      let meta: any = {};
      if (a.tags && a.tags[0]) {
        try {
          meta = JSON.parse(a.tags[0]);
        } catch {}
      }

      const assignedBatches =
        a.assigned_batches ||
        meta.assignedBatches ||
        meta.assigned_batches ||
        (a.course_id ? [a.course_id] : []);

      const isCommon =
        a.is_common === true ||
        meta.isCommon === true ||
        String(a.is_common) === "true" ||
        String(meta.isCommon) === "true" ||
        assignedBatches.length === 0 ||
        assignedBatches.includes("Common (All Batches)");

      return {
        id: a.id,
        title: a.title,
        batch: isCommon ? "Common (All Batches)" : assignedBatches.join(", ") || "Specific Batches",
        duration: a.duration_minutes || a.duration || 60,
        totalQuestions: a.total_questions || 10,
        maxMarks: a.total_marks || (a.total_questions || 10) * 10,
        status: a.status === "active" ? "live" : a.status === "expired" ? "completed" : "scheduled",
        submissionsCount: 0,
        totalEnrolled: 0,
        proctoringFlags: meta.proctoringFlags || ["Fullscreen Lock", "Tab Switch Security"],
        isCommon,
        assignedBatches,
        questions: meta.questions || [],
        allowedQuestionTypes: a.type === "coding" ? "coding" : a.type === "mixed" ? "both" : "mcq",
        sections: meta.sections || ["General Assessment"],
        scheduleMode: meta.scheduleMode || (meta.date || a.scheduled_at || a.available_from ? "scheduled" : "open"),
        date: meta.date || (a.scheduled_at ? a.scheduled_at.split("T")[0] : a.available_from ? a.available_from.split("T")[0] : ""),
        startDate: meta.startDate || "",
        endDate: meta.endDate || "",
        startTime: meta.startTime || "",
        endTime: meta.endTime || "",
        timezone: meta.timezone || "Asia/Kolkata (IST)",
        secWebcam: meta.secWebcam ?? true,
        secFullscreen: meta.secFullscreen ?? true,
        secTabSwitch: meta.secTabSwitch ?? true,
        secCopyPaste: meta.secCopyPaste ?? true,
        secMultipleScreens: meta.secMultipleScreens ?? false,
        secSEB: meta.secSEB ?? false,
        secMultipleFaces: meta.secMultipleFaces ?? true,
        secLookingAway: meta.secLookingAway ?? true,
        secFacePosition: meta.secFacePosition ?? true,
        secAutoSubmit: meta.secAutoSubmit ?? true,
        maxWarningsLimit: meta.maxWarningsLimit ?? 3,
        maxAttempts: meta.maxAttempts ?? 1,
        showResultsAfterSubmit: meta.showResultsAfterSubmit ?? true,
      };
    });

    return NextResponse.json({ tests: mappedTests, batches: mappedBatches });
  } catch (error) {
    console.error("GET /api/admin/tests error:", error);
    return NextResponse.json({ error: getErrorMessage(error) }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const { errorResponse, adminClient } = await authenticateAdminSession([
      "super_admin",
      "admin",
      "trainer",
    ]);
    if (errorResponse) return errorResponse;

    const body = await request.json();
    const { test } = body;

    if (!test || !test.title) {
      return NextResponse.json({ error: "Missing test title" }, { status: 400 });
    }

    const assignedBatches: string[] = test.assignedBatches || test.assigned_batches || [];
    const isCommon: boolean =
      test.isCommon !== undefined ? test.isCommon : assignedBatches.length === 0;

    const meta = {
      source_module: "test",
      module: "test",
      is_test: true,
      isCommon,
      assignedBatches: isCommon ? [] : assignedBatches,
      instructions: test.instructions || test.description || "",
      questions: test.questions || [],
      sections: test.sections || [],
      scheduleMode: test.scheduleMode || (test.date ? "scheduled" : "open"),
      date: test.date || "",
      startDate: test.startDate || "",
      endDate: test.endDate || "",
      startTime: test.startTime || "",
      endTime: test.endTime || "",
      timezone: test.timezone || "Asia/Kolkata (IST)",
      proctoringFlags: test.proctoringFlags || [],
      secWebcam: test.secWebcam !== undefined ? test.secWebcam : true,
      secFullscreen: test.secFullscreen !== undefined ? test.secFullscreen : true,
      secTabSwitch: test.secTabSwitch !== undefined ? test.secTabSwitch : true,
      secCopyPaste: test.secCopyPaste !== undefined ? test.secCopyPaste : true,
      secMultipleScreens: Boolean(test.secMultipleScreens),
      secSEB: Boolean(test.secSEB),
      secMultipleFaces: test.secMultipleFaces !== undefined ? test.secMultipleFaces : true,
      secLookingAway: test.secLookingAway !== undefined ? test.secLookingAway : true,
      secFacePosition: test.secFacePosition !== undefined ? test.secFacePosition : true,
      secAutoSubmit: test.secAutoSubmit !== undefined ? test.secAutoSubmit : true,
      maxWarningsLimit: test.maxWarningsLimit !== undefined ? Number(test.maxWarningsLimit) : 3,
      maxAttempts: test.maxAttempts !== undefined ? Number(test.maxAttempts) : 1,
      showResultsAfterSubmit: test.showResultsAfterSubmit !== undefined ? test.showResultsAfterSubmit : true,
    };

    const payload: any = {
      title: test.title,
      description: test.description || `Assessment for ${isCommon ? "all students" : "assigned batches"}`,
      type: test.allowedQuestionTypes === "coding" ? "coding" : test.allowedQuestionTypes === "both" ? "mixed" : "mcq",
      duration_minutes: test.duration || 60,
      total_marks: test.maxMarks || (test.totalQuestions || 10) * 10,
      pass_percentage: 50,
      status: "active",
      assigned_batches: isCommon ? [] : assignedBatches,
      assigned_students: test.assignedStudents || [],
      is_common: isCommon,
      tags: [JSON.stringify(meta)],
    };

    // If date/time provided, sync scheduled_at
    if (test.date) {
      try {
        const timePart = test.startTime ? test.startTime : "00:00";
        payload.scheduled_at = new Date(`${test.date} ${timePart}`).toISOString();
      } catch {}
    } else if (test.startDate) {
      try {
        payload.scheduled_at = new Date(test.startDate).toISOString();
      } catch {}
    }

    if (test.endDate) {
      try {
        payload.expires_at = new Date(test.endDate).toISOString();
      } catch {}
    }

    const isUUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(test.id);
    if (isUUID) {
      payload.id = test.id;
    }

    const { data, error } = await adminClient
      .from("assessments")
      .upsert(payload)
      .select()
      .single();

    if (error) {
      throw error;
    }

    // Asynchronously dispatch in-app & email notifications to target students
    try {
      const testId = data?.id || test.id;
      const testTitle = data?.title || test.title;
      const durationStr = `${test.duration || data?.duration_minutes || 60} Mins`;
      const scheduleStr = test.date ? `${test.date} ${test.startTime || ""}`.trim() : (test.startDate || "Scheduled");
      const isDraft = (test.status || "").toLowerCase() === "draft";
      const isUpdate = Boolean(test.id && test.id !== "new");
      const eventType = isUpdate ? "ASSESSMENT_UPDATED" : "ASSESSMENT_ASSIGNED";

      if (!isDraft) {
        if (isCommon) {
          dispatchLMSEvent({
            isCommon: true,
            eventType,
            name: testTitle,
            title: isUpdate ? `Assessment Updated – ${testTitle}` : `New Assessment Assigned – ${testTitle}`,
            duration: durationStr,
            totalMarks: test.totalMarks || 100,
            passingPercentage: test.passPercentage || 40,
            dueDate: scheduleStr,
            resourceType: "assessment",
            resourceId: testId,
            targetUrl: `/student/tests/${testId}`,
            assignedBy: "SensiLearn Examination Team",
            changeSummary: isUpdate ? "Evaluation parameters / schedule updated" : undefined,
          }).catch((e) => console.warn("Test broadcast notification error:", e));
        } else if (assignedBatches.length > 0) {
          for (const bName of assignedBatches) {
            dispatchLMSEvent({
              batchName: bName,
              eventType,
              name: testTitle,
              title: isUpdate ? `Assessment Updated – ${testTitle}` : `New Assessment Assigned – ${testTitle}`,
              duration: durationStr,
              totalMarks: test.totalMarks || 100,
              passingPercentage: test.passPercentage || 40,
              dueDate: scheduleStr,
              resourceType: "assessment",
              resourceId: testId,
              targetUrl: `/student/tests/${testId}`,
              assignedBy: "SensiLearn Examination Team",
              changeSummary: isUpdate ? "Evaluation parameters / schedule updated" : undefined,
            }).catch((e) => console.warn("Test batch notification error:", e));
          }
        }
      }
    } catch (notifErr) {
      console.warn("Test notification trigger warning:", notifErr);
    }

    return NextResponse.json({ success: true, test: data });
  } catch (error) {
    console.error("POST /api/admin/tests error:", error);
    return NextResponse.json({ error: getErrorMessage(error) }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const { errorResponse, adminClient } = await authenticateAdminSession([
      "super_admin",
      "admin",
      "trainer",
    ]);
    if (errorResponse) return errorResponse;

    const { searchParams } = new URL(request.url);
    const id = searchParams.get("id");

    if (!id) {
      return NextResponse.json({ error: "Missing test ID" }, { status: 400 });
    }

    // Safely delete associated assessment items, logs, and attempts first
    try { await adminClient.from("assessment_questions").delete().eq("assessment_id", id); } catch (e) {}
    try { await adminClient.from("proctoring_violations").delete().eq("assessment_id", id); } catch (e) {}
    try { await adminClient.from("proctoring_logs").delete().eq("assessment_id", id); } catch (e) {}
    try { await adminClient.from("assessment_attempts").delete().eq("assessment_id", id); } catch (e) {}

    const { error } = await adminClient.from("assessments").delete().eq("id", id);

    if (error) throw error;

    return NextResponse.json({ success: true, message: "Test deleted successfully" });
  } catch (error) {
    console.error("DELETE /api/admin/tests error:", error);
    return NextResponse.json({ error: getErrorMessage(error) }, { status: 500 });
  }
}
