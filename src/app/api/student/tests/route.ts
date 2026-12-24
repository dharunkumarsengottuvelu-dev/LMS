import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getErrorMessage } from "@/lib/utils";
import { getStudentBatchAccess, isContentVisibleToStudent } from "@/lib/auth/batch-access";
import { extractPracticeIds, isPracticeAssessment } from "@/lib/module-isolation";

export async function GET(request: NextRequest) {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const adminClient = createAdminClient();

    // 1 & 2. Concurrently resolve student batch context, assessments, and practice tracks
    const [
      batchContext,
      { data: assessmentsData, error },
      { data: practiceTracksData },
    ] = await Promise.all([
      getStudentBatchAccess(adminClient, user),
      adminClient
        .from("assessments")
        .select("*")
        .order("created_at", { ascending: false }),
      adminClient
        .from("practice_tracks")
        .select("id, sub_modules, tags"),
    ]);

    if (error) {
      console.error("Failed to query assessments:", error);
    }

    const practiceIdSet = extractPracticeIds(practiceTracksData || []);

    // 3. Concurrently fetch student attempts from all submission & attempt tables
    const studentIds = Array.from(new Set([
      batchContext.profileId,
      batchContext.studentUserId,
      user?.id,
    ].filter(Boolean) as string[]));

    const attemptsMap = new Map<string, any>();
    const attemptsListMap = new Map<string, any[]>();

    if (studentIds.length > 0) {
      const { data: attemptsData, error: attemptsError } = await adminClient
        .from("assessment_attempts")
        .select("*")
        .in("student_id", studentIds)
        .order("submitted_at", { ascending: false });

      if (attemptsError) {
        return NextResponse.json(
          { error: `Failed to load assessment attempts: ${attemptsError.message}` },
          { status: 500 }
        );
      }

      (attemptsData || []).forEach((att: any) => {
        const testKey = att.assessment_id || att.test_id;
        if (!testKey) return;
        const list = attemptsListMap.get(testKey) || [];
        list.push(att);
        attemptsListMap.set(testKey, list);
        const isSub = att.status === "submitted" || att.status === "auto_submitted" || att.status === "completed";
        if (!attemptsMap.has(testKey) || isSub) {
          attemptsMap.set(testKey, {
            ...att,
            isCompleted: isSub,
            score: att.score ?? att.marks_obtained,
            totalMarks: att.total_marks,
            percentage: att.percentage ?? (att.total_marks && att.score ? Math.round((att.score / att.total_marks) * 100) : undefined),
          });
        }
      });
    }

    const mappedTests: any[] = [];

    (assessmentsData || []).forEach((a: any) => {
      // Strict Module Isolation: Practice questions and modules must never appear in Tests
      if (isPracticeAssessment(a, practiceIdSet)) return;

      let meta: any = {};
      if (a.tags && a.tags[0]) {
        try {
          meta = JSON.parse(a.tags[0]);
        } catch {}
      }

      const rawAssignedBatches =
        a.assigned_batches ||
        meta.assignedBatches ||
        meta.assigned_batches ||
        (a.course_id ? [a.course_id] : []);

      const assignedBatches = Array.isArray(rawAssignedBatches)
        ? rawAssignedBatches
        : rawAssignedBatches
        ? [rawAssignedBatches]
        : [];

      const isCommon =
        a.is_common === true ||
        meta.isCommon === true ||
        String(a.is_common) === "true" ||
        String(meta.isCommon) === "true" ||
        assignedBatches.length === 0 ||
        assignedBatches.includes("Common (All Batches)") ||
        assignedBatches.includes("all") ||
        assignedBatches.includes("common");

      const isVisible = isCommon || isContentVisibleToStudent(
        {
          is_common: isCommon,
          assigned_batches: assignedBatches,
          assigned_students: meta.assignedStudents || [],
        },
        batchContext
      );

      if (isVisible) {
        const attempt = attemptsMap.get(a.id);
        const allAttempts = attemptsListMap.get(a.id) || [];
        const submittedAttempts = allAttempts.filter((att: any) =>
          ["submitted", "auto_submitted", "completed"].includes(String(att.status || "").toLowerCase())
        );
        const hasInProgress = allAttempts.some((att: any) => String(att.status || "").toLowerCase() === "in_progress");
        const attemptsUsed = submittedAttempts.length;
        const maxAttempts = Number(
          (a.proctoring_config as any)?.maxAttempts ??
          meta.maxAttempts ??
          meta.proctoring?.maxAttempts ??
          1
        );
        const retestAllowed = Boolean(
          submittedAttempts[0]?.retest_allowed || submittedAttempts[0]?.answers?.retestAllowed
        );
        const allAttemptsUsed = maxAttempts > 0 && attemptsUsed >= maxAttempts && !retestAllowed;
        const canRetake = attemptsUsed > 0 && !allAttemptsUsed && !hasInProgress;
        const isCompleted = allAttemptsUsed && !hasInProgress;

        let scheduledDisplay = "Available Anytime (On-Demand)";
        if (meta.scheduleMode === "open" || (!meta.date && !meta.startDate && !a.scheduled_at && !a.available_from)) {
          scheduledDisplay = "Open Window (On-Demand)";
        } else if (meta.scheduleMode === "window" && (meta.startDate || meta.endDate)) {
          scheduledDisplay = `Window: ${meta.startDate || "Any"} to ${meta.endDate || "Open"}`;
        } else if (meta.date) {
          scheduledDisplay = `${meta.date}${meta.startTime ? ` • ${meta.startTime}` : ""}`;
        } else if (a.scheduled_at || a.available_from) {
          scheduledDisplay = new Date(a.scheduled_at || a.available_from).toLocaleString();
        }

        const realQuestions = meta.questions || [];
        const totalQCount = realQuestions.length > 0 ? realQuestions.length : (a.total_questions || 0);
        const totalMaxMarks = realQuestions.length > 0 
          ? realQuestions.reduce((sum: number, q: any) => sum + (Number(q.marks) || 1), 0)
          : (a.total_marks || 100);

        const isLive = (a.status === "active" || meta.status === "live" || meta.scheduleMode === "open") && a.status !== "draft";

        const earnedScore = attempt?.score !== undefined ? attempt.score : undefined;
        const calculatedPercentage = attempt?.percentage !== undefined
          ? attempt.percentage
          : earnedScore !== undefined && totalMaxMarks > 0
          ? Math.round((earnedScore / totalMaxMarks) * 100)
          : undefined;

        mappedTests.push({
          id: a.id,
          title: a.title,
          type: a.type === "coding" ? "Coding Assessment" : "Proctored Examination",
          scheduledAt: scheduledDisplay,
          duration: a.duration_minutes || a.duration || meta.duration || 60,
          totalQuestions: totalQCount,
          totalMarks: totalMaxMarks,
          status: isCompleted ? "completed" : hasInProgress ? "in_progress" : isLive ? "live" : "upcoming",
          attemptsUsed,
          maxAttempts,
          hasInProgress,
          canRetake,
          allAttemptsUsed,
          score: earnedScore,
          percentage: calculatedPercentage,
          maxScore: totalMaxMarks,
          passed: earnedScore !== undefined ? earnedScore >= ((a.pass_percentage ? ((totalMaxMarks * a.pass_percentage) / 100) : totalMaxMarks * 0.5)) : false,
          isCommon,
          assignedBatches,
          proctoring: {
            enabled: Boolean(
              (meta.secWebcam !== false && meta.secWebcam !== undefined) ||
              (meta.secFullscreen !== false && meta.secFullscreen !== undefined) ||
              (meta.secTabSwitch !== false && meta.secTabSwitch !== undefined) ||
              (meta.secCopyPaste !== false && meta.secCopyPaste !== undefined)
            ),
            webcamTracking: meta.secWebcam !== undefined ? Boolean(meta.secWebcam) : true,
            tabSwitchLock: meta.secTabSwitch !== undefined ? Boolean(meta.secTabSwitch) : true,
            fullscreenLock: meta.secFullscreen !== undefined ? Boolean(meta.secFullscreen) : true,
            safeExamBrowserRequired: Boolean(meta.secSEB),
            copyPasteRestricted: meta.secCopyPaste !== undefined ? Boolean(meta.secCopyPaste) : true,
            multipleFacesAlert: meta.secMultipleFaces !== undefined ? Boolean(meta.secMultipleFaces) : true,
            lookingAwayAlert: meta.secLookingAway !== undefined ? Boolean(meta.secLookingAway) : true,
            autoSubmitOnWarning: meta.secAutoSubmit !== undefined ? Boolean(meta.secAutoSubmit) : true,
            maxWarningsLimit: meta.maxWarningsLimit !== undefined ? Number(meta.maxWarningsLimit) : 3,
            assignedBy: "Admin",
            assignedByName: "System Admin",
          },
        });
      }
    });

    return NextResponse.json({ tests: mappedTests }, { status: 200 });
  } catch (error) {
    console.error("GET /api/student/tests error:", error);
    return NextResponse.json({ error: getErrorMessage(error), tests: [] }, { status: 500 });
  }
}
