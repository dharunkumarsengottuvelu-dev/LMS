import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getErrorMessage, normalizeQuestionImages } from "@/lib/utils";
import { getStudentBatchAccess, isContentVisibleToStudent } from "@/lib/auth/batch-access";
import { dispatchLMSEvent } from "@/lib/notifications/dispatcher";
import { isPracticeAssessment } from "@/lib/module-isolation";
import { resolveStudentProfile } from "@/lib/auth/student-profile";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const adminClient = createAdminClient();

    // 1. Resolve student batch context
    const batchContext = await getStudentBatchAccess(adminClient, user);

    // 2. Fetch assessment from database
    const { data: assessment, error } = await adminClient
      .from("assessments")
      .select("*")
      .eq("id", id)
      .maybeSingle();

    if (error || !assessment || isPracticeAssessment(assessment)) {
      return NextResponse.json({ error: "Assessment not found" }, { status: 404 });
    }

    let meta: any = {};
    if (assessment.tags && assessment.tags[0]) {
      try {
        meta = JSON.parse(assessment.tags[0]);
      } catch {}
    }

    const assignedBatches =
      assessment.assigned_batches ||
      meta.assignedBatches ||
      meta.assigned_batches ||
      (assessment.course_id ? [assessment.course_id] : []);

    const isCommon =
      assessment.is_common !== undefined
        ? assessment.is_common
        : meta.isCommon !== undefined
        ? meta.isCommon
        : assignedBatches.length === 0;

    // Batch Authorization Check
    const isAuthorized = isContentVisibleToStudent(
      {
        is_common: isCommon,
        assigned_batches: assignedBatches,
        assigned_students: meta.assignedStudents || [],
      },
      batchContext
    );

    if (!isAuthorized) {
      return NextResponse.json(
        { error: "Access Denied. You do not belong to the assigned batch for this assessment." },
        { status: 403 }
      );
    }

    // 3. Map raw questions from meta
    const rawQuestions: any[] = meta.questions || [];
    const mappedQuestions = rawQuestions.map((q: any, index: number) => {
      const optionsArray = (q.options || []).map((opt: any) =>
        typeof opt === "string" ? opt : opt.text || ""
      );

      const correctIndex = (q.options || []).findIndex(
        (opt: any) => typeof opt === "object" && Boolean(opt.isCorrect)
      );

      // Sanitize test cases for students: public cases keep input & output; hidden cases keep only metadata without revealing answers
      const sanitizedTestCases = (q.testCases || []).map((tc: any, tcIdx: number) => {
        const isHidden = Boolean(tc.isHidden || tc.is_hidden);
        return {
          id: tc.id || `tc_${tcIdx + 1}`,
          input: isHidden ? "" : (tc.input || ""),
          output: isHidden ? "" : (tc.output || tc.expected_output || tc.expectedOutput || ""),
          expected_output: isHidden ? "" : (tc.output || tc.expected_output || tc.expectedOutput || ""),
          isHidden: isHidden,
          is_hidden: isHidden,
        };
      });

      const rawType = String(q.type || "").toLowerCase().replace(/[\s_-]+/g, "");
      const isExplicitCoding = rawType === "coding" || rawType === "code" || rawType === "programming";
      const isExplicitTheory = rawType === "theory" || rawType === "descriptive" || rawType === "subjective" || rawType === "written";
      const isExplicitMsq = rawType === "msq" || rawType === "multipleselect" || rawType === "multiselect" || rawType === "multiple";
      const isExplicitMcq = rawType === "mcq" || rawType === "singlechoice" || rawType === "choice";

      // If question has options text or image, it is an MCQ or MSQ
      const hasOptions = (q.options || []).some((opt: any) =>
        typeof opt === "string"
          ? opt.trim() !== ""
          : String(opt?.text || "").trim() !== "" || Boolean(opt?.imageUrl || opt?.image_url)
      );
      const validTestCases = sanitizedTestCases.filter((tc: any) => String(tc.input || "").trim() !== "" || String(tc.output || "").trim() !== "");

      let resolvedType: "coding" | "mcq" | "msq" | "theory" = "mcq";
      if (isExplicitCoding) {
        resolvedType = "coding";
      } else if (isExplicitTheory) {
        resolvedType = "theory";
      } else if (isExplicitMsq) {
        resolvedType = "msq";
      } else if (isExplicitMcq) {
        resolvedType = "mcq";
      } else if (hasOptions) {
        resolvedType = (q.options || []).filter((o: any) => o.isCorrect).length > 1 ? "msq" : "mcq";
      } else if (validTestCases.length > 0 || String(q.id || "").startsWith("cp_")) {
        resolvedType = "coding";
      } else {
        resolvedType = "mcq";
      }

      let resolvedSection = (q.section || q.sectionTitle || "").trim();
      if (!resolvedSection || resolvedSection.toLowerCase() === "mcq" || resolvedSection.toLowerCase() === "coding") {
        resolvedSection = resolvedType === "coding" ? "Coding Challenges" : resolvedType === "theory" ? "Theory & Descriptive" : "Multiple Choice Questions";
      }

      const qImages = resolvedType !== "coding" ? normalizeQuestionImages(q.imageUrl || q.image_url, q.images) : [];

      return {
        id: index + 1,
        questionId: q.id || `q_${index + 1}`,
        type: resolvedType,
        question: q.title || `Question ${index + 1}`,
        problemStatement: q.problemStatement || q.description || q.title || "",
        imageUrl: qImages[0] || undefined,
        images: qImages.length > 0 ? qImages : undefined,
        marks: Number(q.marks) || (resolvedType === "coding" ? 10 : resolvedType === "theory" ? 5 : 1),
        section: resolvedSection,
        difficulty: q.difficulty || "medium",
        language: resolvedType === "coding" ? (q.language || (typeof q.starterCode === "object" && q.starterCode !== null ? Object.keys(q.starterCode)[0] : "java")) : undefined,
        allowedLanguages: resolvedType === "coding" ? (q.allowedLanguages || q.allowed_languages || (typeof q.starterCode === "object" && q.starterCode !== null ? Object.keys(q.starterCode) : undefined)) : undefined,
        inputFormat: resolvedType === "coding" ? (q.inputFormat || q.input_format || "") : undefined,
        outputFormat: resolvedType === "coding" ? (q.outputFormat || q.output_format || "") : undefined,
        constraints: resolvedType === "coding" ? (q.constraints || "") : undefined,
        explanation: "",
        options: resolvedType === "coding" || resolvedType === "theory"
          ? []
          : (optionsArray.length > 0 ? optionsArray : ["Option A", "Option B", "Option C", "Option D"]),
        optionsList: resolvedType === "coding" || resolvedType === "theory"
          ? []
          : (q.options || []).map((opt: any, optIdx: number) => ({
              id: typeof opt === "object" && opt.id ? String(opt.id) : `opt_${optIdx + 1}`,
              text: typeof opt === "string" ? opt : opt.text || opt.title || "",
              ...(typeof opt === "object" && (opt.imageUrl || opt.image_url) ? { imageUrl: opt.imageUrl || opt.image_url } : {}),
            })),
        testCases: resolvedType === "coding"
          ? (validTestCases.length > 0
              ? validTestCases
              : [{ id: "tc_1", input: "1", output: "1", expected_output: "1", isHidden: false, is_hidden: false }])
          : [],
        starterCode: resolvedType === "coding"
          ? (q.starterCode || q.starter_code || q.templates || {
              python: "# Write your Python solution here\n",
              javascript: "// Write your JavaScript solution here\n",
              java: "public class Main {\n    public static void main(String[] args) {\n        // Write your Java solution here\n    }\n}",
              cpp: "#include <iostream>\nusing namespace std;\n\nint main() {\n    return 0;\n}",
              c: "#include <stdio.h>\n\nint main() {\n    return 0;\n}"
            })
          : undefined,
      };
    });

    const duration = assessment.duration_minutes || assessment.duration || meta.duration || 60;
    const maxMarks = assessment.total_marks || meta.maxMarks || (mappedQuestions.reduce((acc, q) => acc + q.marks, 0) || 100);

    const hasCoding = mappedQuestions.some((q) => q.type === "coding");
    const hasMcq = mappedQuestions.some((q) => q.type === "mcq" || q.type === "msq");
    const dynamicAssessmentType = hasCoding && hasMcq ? "mixed" : hasCoding ? "coding" : "mcq";
    const derivedSections = Array.from(new Set(mappedQuestions.map((q) => q.section).filter(Boolean)));
    const dynamicSections = derivedSections.length > 0 ? derivedSections : (meta.sections || ["General Assessment"]);

    const testInfo = {
      id: assessment.id,
      title: assessment.title,
      type: assessment.type || meta.type || dynamicAssessmentType,
      sections: dynamicSections.length > 0 ? dynamicSections : ["General Assessment"],
      description: assessment.description || meta.instructions || "",
      duration: duration,
      maxMarks: maxMarks,
      showResultsAfterSubmit: meta.showResultsAfterSubmit !== false,
      totalQuestions: mappedQuestions.length,
      scheduleMode: meta.scheduleMode || "open",
      date: meta.date || "",
      startTime: meta.startTime || "",
      endTime: meta.endTime || "",
      hasPassingCriteria: meta.hasPassingCriteria ?? true,
      passingCriteriaType: meta.passingCriteriaType || "percentage",
      passPercentage: meta.passPercentage ?? 40,
      passingMarks: meta.passingMarks ?? 40,
      proctoring: {
        enabled: Boolean(
          (meta.secWebcam !== false && meta.secWebcam !== undefined) ||
          (meta.secFullscreen !== false && meta.secFullscreen !== undefined) ||
          (meta.secTabSwitch !== false && meta.secTabSwitch !== undefined) ||
          (meta.secCopyPaste !== false && meta.secCopyPaste !== undefined)
        ),
        webcamTracking: meta.secWebcam !== undefined ? Boolean(meta.secWebcam) : true,
        fullscreenLock: meta.secFullscreen !== undefined ? Boolean(meta.secFullscreen) : true,
        tabSwitchLock: meta.secTabSwitch !== undefined ? Boolean(meta.secTabSwitch) : true,
        copyPasteRestricted: meta.secCopyPaste !== undefined ? Boolean(meta.secCopyPaste) : true,
        safeExamBrowserRequired: Boolean(meta.secSEB),
        multipleFacesAlert: meta.secMultipleFaces !== undefined ? Boolean(meta.secMultipleFaces) : true,
        lookingAwayAlert: meta.secLookingAway !== undefined ? Boolean(meta.secLookingAway) : true,
        facePositionGuard: meta.secFacePosition !== undefined ? Boolean(meta.secFacePosition) : true,
        autoSubmitOnWarning: meta.secAutoSubmit !== undefined ? Boolean(meta.secAutoSubmit) : true,
        maxWarningsLimit: meta.maxWarningsLimit !== undefined ? Number(meta.maxWarningsLimit) : 3,
      },
    };

    // 4. Resolve student profile ID (assessment_attempts.student_id -> profiles.id)
    let { data: studentProfile } = await adminClient
      .from("profiles")
      .select("id")
      .or(`user_id.eq.${user.id},id.eq.${user.id}${user.email ? `,email.eq.${user.email}` : ""}`)
      .maybeSingle();
    if (!studentProfile) {
      const { data: created } = await adminClient
        .from("profiles")
        .insert({ id: user.id, user_id: user.id, email: user.email, role: "student", status: "active" })
        .select("id")
        .maybeSingle();
      studentProfile = created;
    }
    const studentId = studentProfile?.id || user.id;

    const { data: attempts } = await adminClient
      .from("assessment_attempts")
      .select("*")
      .eq("assessment_id", id)
      .eq("student_id", studentId)
      .order("created_at", { ascending: false });

    const inProgressAttempt = (attempts || []).find((a: any) => a.status === "in_progress");
    const latestSubmitted = (attempts || []).find(
      (a: any) => a.status === "submitted" || a.status === "auto_submitted"
    );
    const retestAllowed = Boolean(
      latestSubmitted?.retest_allowed || latestSubmitted?.answers?.retestAllowed
    );
    const alreadySubmitted = Boolean(latestSubmitted && !retestAllowed && !inProgressAttempt);

    const durationMinutes = Number(assessment.duration_minutes || meta.duration || 60);
    let activeAttempt: any = null;
    if (inProgressAttempt) {
      const startedMs = inProgressAttempt.started_at
        ? new Date(inProgressAttempt.started_at).getTime()
        : Date.now();
      const elapsedSec = Math.max(0, Math.floor((Date.now() - startedMs) / 1000));
      const remainingSeconds = Math.max(0, durationMinutes * 60 - elapsedSec);
      activeAttempt = {
        id: inProgressAttempt.id,
        answers: inProgressAttempt.answers?.savedAnswers || inProgressAttempt.answers || {},
        startedAt: inProgressAttempt.started_at,
        remainingSeconds,
        tabSwitchCount: inProgressAttempt.tab_switch_count || 0,
        proctoringFlags: inProgressAttempt.proctoring_flags || [],
      };
    }

    return NextResponse.json({
      test: testInfo,
      questions: mappedQuestions,
      activeAttempt,
      alreadySubmitted,
      retestAllowed,
    });
  } catch (error) {
    console.error("GET /api/student/tests/[id] error:", error);
    return NextResponse.json({ error: getErrorMessage(error) }, { status: 500 });
  }
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await request.json();
    const { answers = {}, tabSwitchCount, proctoringFlags } = body;

    const adminClient = createAdminClient();
    let { data: profile } = await adminClient
      .from("profiles")
      .select("id")
      .or(`user_id.eq.${user.id},id.eq.${user.id}${user.email ? `,email.eq.${user.email}` : ""}`)
      .maybeSingle();
    if (!profile) {
      const { data: created } = await adminClient
        .from("profiles")
        .insert({ id: user.id, user_id: user.id, email: user.email, role: "student", status: "active" })
        .select("id")
        .maybeSingle();
      profile = created;
    }
    if (!profile?.id) {
      return NextResponse.json(
        { error: "Student profile could not be resolved." },
        { status: 500 }
      );
    }

    const studentId = profile.id;

    const { data: attempts } = await adminClient
      .from("assessment_attempts")
      .select("*")
      .eq("assessment_id", id)
      .eq("student_id", studentId)
      .order("created_at", { ascending: false });

    const inProgress = (attempts || []).find((a: any) => a.status === "in_progress");
    const latestSubmitted = (attempts || []).find(
      (a: any) => a.status === "submitted" || a.status === "auto_submitted"
    );
    const retestAllowed = Boolean(
      latestSubmitted?.retest_allowed || latestSubmitted?.answers?.retestAllowed
    );

    if (latestSubmitted && !retestAllowed && !inProgress) {
      return NextResponse.json(
        { error: "Attempt already submitted" },
        { status: 409 }
      );
    }

    if (inProgress) {
      const mergedAnswers = {
        ...(inProgress.answers?.savedAnswers || {}),
        ...answers,
      };
      const updatePayload: any = {
        answers: {
          ...(inProgress.answers || {}),
          savedAnswers: mergedAnswers,
        },
        updated_at: new Date().toISOString(),
      };
      if (typeof tabSwitchCount === "number") {
        updatePayload.tab_switch_count = tabSwitchCount;
      }
      if (Array.isArray(proctoringFlags)) {
        updatePayload.proctoring_flags = proctoringFlags;
      }
      const { error: updateErr } = await adminClient
        .from("assessment_attempts")
        .update(updatePayload)
        .eq("id", inProgress.id);

      if (updateErr) {
        return NextResponse.json({ error: updateErr.message }, { status: 500 });
      }
      return NextResponse.json({ saved: true, attemptId: inProgress.id });
    }

    const insertPayload: any = {
      assessment_id: id,
      student_id: studentId,
      status: "in_progress",
      score: 0,
      started_at: new Date().toISOString(),
      answers: {
        savedAnswers: answers,
        ...(latestSubmitted ? { retestOfAttemptId: latestSubmitted.id } : {}),
      },
      tab_switch_count: typeof tabSwitchCount === "number" ? tabSwitchCount : 0,
      proctoring_flags: Array.isArray(proctoringFlags) ? proctoringFlags : [],
    };

    const { data: created, error: insertErr } = await adminClient
      .from("assessment_attempts")
      .insert(insertPayload)
      .select("id")
      .maybeSingle();

    if (insertErr) {
      return NextResponse.json({ error: insertErr.message }, { status: 500 });
    }

    return NextResponse.json({ saved: true, attemptId: created?.id });
  } catch (error) {
    console.error("PATCH /api/student/tests/[id] error:", error);
    return NextResponse.json({ error: getErrorMessage(error) }, { status: 500 });
  }
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await request.json();
    const {
      answers = {},
      timeSpentSeconds = 0,
      violationsCount = 0,
      autoSubmitted = false,
    } = body;

    const adminClient = createAdminClient();

    // 1. Resolve student profile (assessment_attempts.student_id -> profiles.id)
    const { profile, error: profileError } = await resolveStudentProfile(adminClient, user);

    if (!profile?.id) {
      return NextResponse.json(
        { error: `Student profile could not be resolved${profileError ? `: ${profileError}` : "."}` },
        { status: 500 }
      );
    }

    const studentId = profile.id;
    console.log("POST /api/student/tests/[id] resolved:", {
      authUserId: user.id,
      email: user.email,
      profileId: profile?.id,
      studentId,
    });

    // 1b. Check existing attempts for in_progress restore or already-submitted lock
    const { data: existingAttempts } = await adminClient
      .from("assessment_attempts")
      .select("*")
      .eq("assessment_id", id)
      .eq("student_id", studentId)
      .order("created_at", { ascending: false });

    const inProgressAttempt = (existingAttempts || []).find((a: any) => a.status === "in_progress");
    const latestSubmitted = (existingAttempts || []).find(
      (a: any) => a.status === "submitted" || a.status === "auto_submitted"
    );
    const retestAllowed = Boolean(
      latestSubmitted?.retest_allowed || latestSubmitted?.answers?.retestAllowed
    );

    if (latestSubmitted && !retestAllowed && !inProgressAttempt) {
      return NextResponse.json(
        { error: "This assessment has already been submitted and cannot be reopened." },
        { status: 409 }
      );
    }

    // Merge saved answers if request answers is empty (e.g. timer expiry / reconnect)
    const savedAnswers = inProgressAttempt?.answers?.savedAnswers || {};
    const effectiveAnswers =
      answers && Object.keys(answers).length > 0 ? answers : savedAnswers;

    // 2. Fetch assessment to calculate score
    const { data: assessment } = await adminClient
      .from("assessments")
      .select("*")
      .eq("id", id)
      .maybeSingle();

    if (!assessment || isPracticeAssessment(assessment)) {
      return NextResponse.json({ error: "Assessment not found" }, { status: 404 });
    }

    let meta: any = {};
    if (assessment?.tags && assessment.tags[0]) {
      try {
        meta = JSON.parse(assessment.tags[0]);
      } catch {}
    }

    const rawQuestions: any[] = meta.questions || [];
    let calculatedScore = 0;
    let totalMarks = 0;

    rawQuestions.forEach((q: any, idx: number) => {
      const qNum = idx + 1;
      const qMarks = Number(q.marks) || 1;
      totalMarks += qMarks;

      const studentAns = effectiveAnswers[qNum];
      if (studentAns === undefined || studentAns === null) return;

      const isMSQ = q.type === "msq" || q.type === "multiple_choice" || q.type === "both";
      const isTheory = q.type === "theory" || q.type === "descriptive" || q.type === "subjective" || q.type === "written";
      const isCoding = q.type === "coding";

      if (isCoding) {
        if (typeof studentAns === "string" && studentAns.trim().length > 10) {
          calculatedScore += qMarks;
        }
      } else if (isTheory) {
        // Descriptive / theory responses are recorded in answers for manual/instructor review without changing MCQ auto-scoring
      } else if (isMSQ) {
        const correctIndexes = (q.options || [])
          .map((opt: any, i: number) => (typeof opt === "object" && Boolean(opt.isCorrect) ? i : -1))
          .filter((i: number) => i >= 0);

        const studentIndexes: number[] = Array.isArray(studentAns)
          ? studentAns.map(Number)
          : [Number(studentAns)];

        const isExactMatch =
          correctIndexes.length > 0 &&
          correctIndexes.length === studentIndexes.length &&
          correctIndexes.every((ci: number) => studentIndexes.includes(ci));

        if (isExactMatch) {
          calculatedScore += qMarks;
        }
      } else {
        const correctIdx = (q.options || []).findIndex(
          (opt: any) => typeof opt === "object" && Boolean(opt.isCorrect)
        );
        if (correctIdx >= 0 && Number(studentAns) === correctIdx) {
          calculatedScore += qMarks;
        }
      }
    });

    if (totalMarks === 0) totalMarks = assessment?.total_marks || (meta as any)?.maxMarks || 100;
    const percentage = Math.round((calculatedScore / (totalMarks || 1)) * 100);
    
    let passed = true;
    const metaObj = (meta as any) || {};
    const hasPassingCriteria = metaObj.hasPassingCriteria ?? true;
    if (hasPassingCriteria) {
      if (metaObj.passingCriteriaType === "marks") {
        const requiredMarks = metaObj.passingMarks ?? 40;
        passed = calculatedScore >= requiredMarks;
      } else {
        const requiredPercentage = metaObj.passPercentage ?? assessment?.passing_marks ?? assessment?.pass_percentage ?? 40;
        passed = percentage >= requiredPercentage;
      }
    }

    // 2b. Enforce backend attempt limit if configured
    const maxAttempts = Number((assessment?.proctoring_config as any)?.maxAttempts) || 0;
    if (maxAttempts > 0) {
      const { count: existingCount } = await adminClient
        .from("assessment_attempts")
        .select("id", { count: "exact", head: true })
        .eq("assessment_id", id)
        .eq("student_id", studentId)
        .in("status", ["submitted", "auto_submitted"]);

      if ((existingCount || 0) >= maxAttempts) {
        return NextResponse.json(
          { error: `Maximum attempts (${maxAttempts}) exhausted for this assessment.` },
          { status: 403 }
        );
      }
    }

    // 3. Save attempt record (update existing in_progress attempt if present, else insert)
    const attemptPayload: any = {
      assessment_id: id,
      student_id: studentId,
      status: autoSubmitted ? "auto_submitted" : "submitted",
      score: calculatedScore,
      total_marks: totalMarks,
      percentage: percentage,
      passed: passed,
      time_taken_seconds: timeSpentSeconds,
      answers: {
        submittedAnswers: effectiveAnswers,
        violationsCount: violationsCount,
        autoSubmitted: autoSubmitted,
        originalScore: calculatedScore,
        passed: passed,
        ...(latestSubmitted ? { retestOfAttemptId: latestSubmitted.id } : {}),
      },
      submitted_at: new Date().toISOString(),
    };

    let attempt: any = null;
    let attemptError: any = null;

    if (inProgressAttempt) {
      const res = await adminClient
        .from("assessment_attempts")
        .update(attemptPayload)
        .eq("id", inProgressAttempt.id)
        .select()
        .maybeSingle();
      attempt = res.data;
      attemptError = res.error;
    } else {
      const res = await adminClient
        .from("assessment_attempts")
        .insert(attemptPayload)
        .select()
        .maybeSingle();
      attempt = res.data;
      attemptError = res.error;
    }

    if (attemptError) {
      console.warn("Notice: assessment_attempts save error, retrying with core columns:", attemptError.message);
      const fallbackPayload = {
        assessment_id: id,
        student_id: studentId,
        status: autoSubmitted ? "auto_submitted" : "submitted",
        score: calculatedScore,
        total_marks: totalMarks,
        answers: {
          submittedAnswers: effectiveAnswers,
          violationsCount: violationsCount,
          autoSubmitted: autoSubmitted,
          originalScore: calculatedScore,
          percentage,
          passed,
          timeSpentSeconds,
          ...(latestSubmitted ? { retestOfAttemptId: latestSubmitted.id } : {}),
        },
        submitted_at: new Date().toISOString(),
      };
      let fallbackRes: any;
      if (inProgressAttempt) {
        fallbackRes = await adminClient.from("assessment_attempts").update(fallbackPayload).eq("id", inProgressAttempt.id).select().maybeSingle();
      } else {
        fallbackRes = await adminClient.from("assessment_attempts").insert(fallbackPayload).select().maybeSingle();
      }
      if (fallbackRes?.error) {
        console.error("CRITICAL: assessment_attempts fallback save failed:", fallbackRes.error.message);
        return NextResponse.json(
          { error: `Database save failed: ${fallbackRes.error.message}` },
          { status: 500 }
        );
      }
      attempt = fallbackRes?.data;
    }

    // Asynchronously dispatch result notification to student and completion alert to trainers
    try {
      const studentFullName = `${profile?.first_name || ""} ${profile?.last_name || ""}`.trim() || user.email?.split("@")[0] || "Student";
      const testTitle = assessment?.title || "Proctored Assessment";

      const showResultsAfterSubmit =
        meta.showResultsAfterSubmit !== false &&
        (assessment?.proctoring_config as any)?.showResultsAfterSubmit !== false;

      // 1. Notify student with result ONLY if showResultsAfterSubmit is enabled
      if (showResultsAfterSubmit) {
        dispatchLMSEvent({
          eventType: "RESULT_PUBLISHED",
          recipientUserIds: [studentId],
          recipientEmails: profile?.email ? [profile.email] : (user.email ? [user.email] : undefined),
          studentName: studentFullName,
          name: testTitle,
          title: `Your Assessment Result – ${testTitle}`,
          score: calculatedScore,
          totalMarks: totalMarks,
          percentage: percentage,
          resourceType: "result",
          resourceId: id,
          targetUrl: `/student/reports`,
        }).catch((e) => console.warn("Notice: Student result notification error:", e));
      }

      // 2. Notify trainer/examination board of candidate submission
      dispatchLMSEvent({
        eventType: "ASSESSMENT_SUBMITTED",
        targetRole: "trainer",
        studentName: studentFullName,
        name: testTitle,
        title: `Assessment Completed – ${testTitle}`,
        score: `${calculatedScore}/${totalMarks} (${percentage}%)`,
        batchName: "Active Batch",
        resourceType: "assessment",
        resourceId: id,
        targetUrl: `/admin/tests/inspect/${id}`,
      }).catch((e) => console.warn("Notice: Trainer test completion notification error:", e));
    } catch (notifErr) {
      console.warn("Notice: Post-test notification error:", notifErr);
    }

    const showResultsAfterSubmit =
      meta.showResultsAfterSubmit !== false &&
      (assessment?.proctoring_config as any)?.showResultsAfterSubmit !== false;

    if (!showResultsAfterSubmit) {
      return NextResponse.json({
        success: true,
        showResultsAfterSubmit: false,
        attemptId: attempt?.id,
        submittedAt: new Date().toISOString(),
      });
    }

    return NextResponse.json({
      success: true,
      showResultsAfterSubmit: true,
      score: calculatedScore,
      totalMarks: totalMarks,
      percentage: percentage,
      passed: passed,
      attemptId: attempt?.id,
      submittedAt: new Date().toISOString(),
    });
  } catch (error) {
    console.error("POST /api/student/tests/[id] error:", error);
    return NextResponse.json({ error: getErrorMessage(error) }, { status: 500 });
  }
}
