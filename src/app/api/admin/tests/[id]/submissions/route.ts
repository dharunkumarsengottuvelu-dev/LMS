import { NextRequest, NextResponse } from "next/server";
import { authenticateAdminSession } from "@/app/api/admin/_auth";
import { getErrorMessage } from "@/lib/utils";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { errorResponse, adminClient } = await authenticateAdminSession([
      "super_admin",
      "admin",
      "trainer",
    ]);
    if (errorResponse) return errorResponse;

    const { id } = await params;

    // 1. Fetch attempts for this assessment
    let { data: attempts, error: attemptsError } = await adminClient
      .from("assessment_attempts")
      .select("*")
      .eq("assessment_id", id)
      .order("submitted_at", { ascending: false });

    if (attemptsError) {
      console.warn("Notice: Querying assessment_attempts with order failed, retrying without order:", attemptsError.message);
      const retry = await adminClient
        .from("assessment_attempts")
        .select("*")
        .eq("assessment_id", id);
      attempts = retry.data;
    }

    // 2. Fetch profiles to attach student names, emails, and batches
    const { data: profiles } = await adminClient
      .from("profiles")
      .select("id, user_id, first_name, last_name, email, role, department, year, college_name");

    const profileMap = new Map<string, any>();
    (profiles || []).forEach((p: any) => {
      if (p.id) profileMap.set(p.id, p);
      if (p.user_id) profileMap.set(p.user_id, p);
    });

    // Deduplicate per student: latest submitted/auto_submitted attempt is final; otherwise latest in_progress
    const latestByStudent = new Map<string, any>();
    (attempts || []).forEach((att: any) => {
      const key = att.student_id || att.id;
      const existing = latestByStudent.get(key);
      if (!existing) {
        latestByStudent.set(key, att);
        return;
      }
      const existingSubmitted = existing.status === "submitted" || existing.status === "auto_submitted";
      const currentSubmitted = att.status === "submitted" || att.status === "auto_submitted";
      if (!existingSubmitted && currentSubmitted) {
        latestByStudent.set(key, att);
      } else if (existingSubmitted === currentSubmitted) {
        const existingTime = new Date(existing.submitted_at || existing.created_at || 0).getTime();
        const currentTime = new Date(att.submitted_at || att.created_at || 0).getTime();
        if (currentTime > existingTime) {
          latestByStudent.set(key, att);
        }
      }
    });

    const mappedSubmissions = Array.from(latestByStudent.values()).map((att: any) => {
      const student = profileMap.get(att.student_id) || {};
      const fullName =
        [student.first_name, student.last_name].filter(Boolean).join(" ") ||
        student.email?.split("@")[0] ||
        "Student Candidate";
      const rollNo = student.department
        ? `${student.department.toUpperCase()}-${student.year || "2026"}`
        : `STU-${(att.student_id || "").slice(0, 6).toUpperCase()}`;
      const answers = att.answers || {};
      const violations = answers.violationsCount || answers.proctoringViolations || att.tab_switch_count || 0;
      const integrity = violations === 0 ? "Clean" : violations <= 2 ? "Minor Alerts" : "Flagged";

      const totalMarks = Number(att.total_marks) || 100;
      const score = Number(att.score) || 0;
      const originalScore =
        att.original_score !== undefined && att.original_score !== null
          ? Number(att.original_score)
          : answers.originalScore !== undefined && answers.originalScore !== null
          ? Number(answers.originalScore)
          : score;
      const percentage = att.percentage !== null && att.percentage !== undefined
        ? Number(att.percentage)
        : Math.round((score / (totalMarks || 1)) * 100);

      const passed =
        att.passed !== undefined && att.passed !== null
          ? Boolean(att.passed)
          : answers.passed !== undefined && answers.passed !== null
          ? Boolean(answers.passed)
          : percentage >= 40;

      return {
        id: att.id,
        studentId: att.student_id,
        name: fullName,
        rollNo: rollNo,
        email: student.email || "student@college.edu",
        batch: student.department ? `${student.department.toUpperCase()} Cohort` : "General Cohort",
        status:
          att.status === "submitted"
            ? "Submitted"
            : att.status === "in_progress"
            ? "In Progress"
            : "Auto-Submitted",
        score: score,
        originalScore: originalScore,
        totalMarks: totalMarks,
        percentage: percentage,
        passed: passed,
        scoreEditReason: att.score_edit_reason || answers.scoreEditReason || null,
        scoreEditedAt: att.score_edited_at || answers.scoreEditedAt || null,
        proctoringFlags: att.proctoring_flags || [],
        retestAllowed: Boolean(att.retest_allowed || answers.retestAllowed),
        violations: violations,
        integrity: integrity,
        timeSpent: att.time_taken_seconds ? `${Math.round(att.time_taken_seconds / 60)} mins` : "Completed",
        submittedAt: att.submitted_at
          ? new Date(att.submitted_at).toLocaleString("en-US", { dateStyle: "short", timeStyle: "short" })
          : "Active",
      };
    });

    return NextResponse.json({
      submissions: mappedSubmissions,
      totalCount: mappedSubmissions.length,
    });
  } catch (error) {
    console.error("GET /api/admin/tests/[id]/submissions error:", error);
    return NextResponse.json({ error: getErrorMessage(error), submissions: [], totalCount: 0 }, { status: 500 });
  }
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { errorResponse, adminClient, user } = await authenticateAdminSession([
      "super_admin",
      "admin",
      "trainer",
    ]);
    if (errorResponse) return errorResponse;

    const { id } = await params;
    const body = await request.json();
    const { attemptId, action, score, passed, reason } = body;

    if (!attemptId) {
      return NextResponse.json({ error: "attemptId is required" }, { status: 400 });
    }

    const { data: attempt, error: fetchErr } = await adminClient
      .from("assessment_attempts")
      .select("*")
      .eq("id", attemptId)
      .eq("assessment_id", id)
      .maybeSingle();

    if (fetchErr || !attempt) {
      return NextResponse.json({ error: "Attempt not found" }, { status: 404 });
    }

    const existingAnswers = attempt.answers || {};

    if (action === "allow_retest") {
      const now = new Date().toISOString();
      const updatedAnswers = {
        ...existingAnswers,
        retestAllowed: true,
        retestAllowedBy: user.id,
        retestAllowedAt: now,
      };
      const { error: updateErr } = await adminClient
        .from("assessment_attempts")
        .update({
          retest_allowed: true,
          answers: updatedAnswers,
          updated_at: now,
        })
        .eq("id", attemptId);

      if (updateErr) {
        // Fallback if retest_allowed column does not exist yet
        const { error: fallbackErr } = await adminClient
          .from("assessment_attempts")
          .update({ answers: updatedAnswers, updated_at: now })
          .eq("id", attemptId);
        if (fallbackErr) {
          return NextResponse.json({ error: fallbackErr.message }, { status: 500 });
        }
      }

      return NextResponse.json({ success: true, retestAllowed: true });
    }

    if (action === "edit_score") {
      const totalMarks = Number(attempt.total_marks) || 100;
      const numericScore = Number(score);
      if (isNaN(numericScore) || numericScore < 0 || numericScore > totalMarks) {
        return NextResponse.json(
          { error: `Score must be between 0 and ${totalMarks}` },
          { status: 400 }
        );
      }

      const originalScore =
        attempt.original_score !== undefined && attempt.original_score !== null
          ? Number(attempt.original_score)
          : existingAnswers.originalScore !== undefined && existingAnswers.originalScore !== null
          ? Number(existingAnswers.originalScore)
          : Number(attempt.score) || 0;

      const newPercentage = Math.round((numericScore / (totalMarks || 1)) * 100);
      const newPassed = typeof passed === "boolean" ? passed : newPercentage >= 40;
      const now = new Date().toISOString();
      const editReason = String(reason || "").trim() || "Admin score adjustment";

      const updatedAnswers = {
        ...existingAnswers,
        originalScore,
        passed: newPassed,
        scoreEditReason: editReason,
        scoreEditedBy: user.id,
        scoreEditedAt: now,
      };

      const { error: updateErr } = await adminClient
        .from("assessment_attempts")
        .update({
          score: numericScore,
          percentage: newPercentage,
          original_score: originalScore,
          passed: newPassed,
          score_edit_reason: editReason,
          score_edited_by: user.id,
          score_edited_at: now,
          answers: updatedAnswers,
          updated_at: now,
        })
        .eq("id", attemptId);

      if (updateErr) {
        // Fallback if optional columns do not exist yet
        const { error: fallbackErr } = await adminClient
          .from("assessment_attempts")
          .update({
            score: numericScore,
            percentage: newPercentage,
            answers: updatedAnswers,
            updated_at: now,
          })
          .eq("id", attemptId);
        if (fallbackErr) {
          return NextResponse.json({ error: fallbackErr.message }, { status: 500 });
        }
      }

      return NextResponse.json({
        success: true,
        score: numericScore,
        originalScore,
        percentage: newPercentage,
        passed: newPassed,
        scoreEditReason: editReason,
        scoreEditedAt: now,
      });
    }

    return NextResponse.json({ error: "Invalid action" }, { status: 400 });
  } catch (error) {
    console.error("PATCH /api/admin/tests/[id]/submissions error:", error);
    return NextResponse.json({ error: getErrorMessage(error) }, { status: 500 });
  }
}
