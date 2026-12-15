import { NextRequest, NextResponse } from "next/server";
import { authenticateAdminSession } from "@/app/api/admin/_auth";
import { getErrorMessage } from "@/lib/utils";
import { dispatchBatchNotification, dispatchLMSEvent } from "@/lib/notifications/dispatcher";

export async function GET() {
  try {
    const auth = await authenticateAdminSession(["super_admin", "admin", "trainer"]);
    if (auth.errorResponse) return auth.errorResponse;
    const adminClient = auth.adminClient!;

    // Concurrently fetch courses, profiles, auth users, batch_members, and batches
    const [
      { data: coursesData, error },
      { data: profilesData },
      authUsersRes,
      { data: batchMembersData },
      { data: batchesData },
    ] = await Promise.all([
      adminClient
        .from("courses")
        .select("*")
        .order("created_at", { ascending: false }),
      adminClient
        .from("profiles")
        .select("id, user_id, first_name, last_name, email, role, batch_name, batch, batch_id")
        .order("created_at", { ascending: false }),
      adminClient.auth.admin.listUsers({ perPage: 1000 }).catch((e) => {
        console.warn("Could not list auth users in courses route:", e);
        return { data: { users: [] as any[] } };
      }),
      adminClient
        .from("batch_members")
        .select("batch_id, user_id"),
      adminClient
        .from("batches")
        .select("id, name, batch_name, code, description, status")
        .order("created_at", { ascending: false }),
    ]);

    if (error) {
      throw error;
    }

    const authUsers: any[] = (authUsersRes as any)?.data?.users || [];
    const profileUserIdSet = new Set((profilesData || []).map((p: any) => p.user_id));
    const mergedProfiles: any[] = [...(profilesData || [])];
    const missingProfiles: any[] = [];

    for (const au of authUsers) {
      if (!profileUserIdSet.has(au.id)) {
        const meta = au.user_metadata || {};
        const fullName = (meta.full_name || meta.name || "").trim();
        const nameParts = fullName.split(" ");
        const emailPrefix = au.email ? au.email.split("@")[0] : "User";
        const formattedEmailName = emailPrefix.charAt(0).toUpperCase() + emailPrefix.slice(1);
        const firstName = meta.first_name || nameParts[0] || formattedEmailName;
        const lastName = meta.last_name || nameParts.slice(1).join(" ") || "";
        const role = meta.role || "student";

        missingProfiles.push({
          user_id: au.id,
          first_name: firstName,
          last_name: lastName,
          email: au.email,
          role,
          status: "active",
          created_at: au.created_at || new Date().toISOString(),
          updated_at: au.updated_at || new Date().toISOString(),
        });
      }
    }

    if (missingProfiles.length > 0) {
      const { data: insertedProfiles } = await adminClient
        .from("profiles")
        .upsert(missingProfiles, { onConflict: "user_id", ignoreDuplicates: true })
        .select("id, user_id, first_name, last_name, email, role, batch_name, batch, batch_id");

      if (Array.isArray(insertedProfiles) && insertedProfiles.length > 0) {
        mergedProfiles.push(...insertedProfiles);
      } else {
        missingProfiles.forEach((p) => mergedProfiles.push({ ...p, id: p.user_id }));
      }
    }

    const studentProfiles = mergedProfiles.filter((p: any) => {
      const r = (p.role || "").toLowerCase();
      return r === "student";
    });

    const mappedStudents = studentProfiles.map((s: any) => {
      const first = s.first_name || "";
      const last = s.last_name || "";
      const fullName = (first || last) ? `${first} ${last}`.trim() : (s.email?.split("@")[0] || "Student");
      return {
        id: s.id || s.user_id,
        name: fullName,
        email: s.email || "",
        batch: s.batch_name || s.batch || s.batch_id || "Unassigned",
      };
    });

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

    const mappedCourses = (coursesData || []).map((c: any) => {
      let meta: any = {};
      if (c.tags && c.tags[0]) {
        try {
          meta = JSON.parse(c.tags[0]);
        } catch {}
      }

      const assignedBatches =
        c.assigned_batches ||
        meta.assignedBatches ||
        meta.assigned_batches ||
        [];

      const isCommon =
        c.is_common !== undefined
          ? c.is_common
          : meta.isCommon !== undefined
          ? meta.isCommon
          : assignedBatches.length === 0;

      return {
        id: c.id,
        title: c.title,
        category: meta.category || (typeof c.category_id === "string" ? c.category_id : "General"),
        level:
          c.difficulty === "beginner"
            ? "Beginner"
            : c.difficulty === "advanced"
            ? "Advanced"
            : "Intermediate",
        status: c.status || "published",
        enrolledStudents: meta.enrolledStudents || 0,
        totalLessons: meta.totalLessons || 10,
        instructor: meta.instructor || "Lead Technical Trainer",
        durationHours: meta.durationHours || 10,
        durationMins: meta.durationMins || 0,
        description: c.description || "",
        thumbnail: c.thumbnail_url || meta.thumbnail || "",
        modules: meta.modules || [],
        isCommon,
        assignedBatches,
        assignedStudents: meta.assignedStudents || [],
      };
    });

    return NextResponse.json({
      courses: mappedCourses,
      batches: mappedBatches,
      students: mappedStudents,
    });
  } catch (error) {
    console.error("GET /api/admin/courses error:", error);
    return NextResponse.json({ error: getErrorMessage(error) }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const auth = await authenticateAdminSession(["super_admin", "admin", "trainer"]);
    if (auth.errorResponse) return auth.errorResponse;
    const adminClient = auth.adminClient!;
    const body = await request.json();
    const { course } = body;

    if (!course || !course.title) {
      return NextResponse.json({ error: "Missing course title" }, { status: 400 });
    }

    const slug = (course.slug || course.title || "course")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/(^-|-$)+/g, "");

    const rawAssignedBatches: string[] = course.assignedBatches || course.assigned_batches || [];
    const isCommon: boolean =
      course.isCommon !== undefined
        ? course.isCommon
        : course.is_common !== undefined
        ? course.is_common
        : rawAssignedBatches.length === 0;

    const assignedBatches = isCommon ? [] : rawAssignedBatches;
    const assignedStudents = isCommon ? [] : (course.assignedStudents || course.assigned_students || []);

    const meta = {
      category: course.category || "General",
      instructor: course.instructor || "Lead Technical Trainer",
      durationHours: course.durationHours || 10,
      durationMins: course.durationMins || 0,
      totalLessons: (course.modules || []).reduce((acc: number, m: any) => acc + (m.subModules?.length || m.lessons?.length || 1), 0) || 10,
      modules: course.modules || [],
      isCommon,
      is_common: isCommon,
      assignedBatches,
      assigned_batches: assignedBatches,
      assignedStudents,
      assigned_students: assignedStudents,
      thumbnail: course.thumbnail || course.thumbnail_url || "",
    };

    const payload: any = {
      title: course.title.trim(),
      slug,
      description: course.description || "",
      thumbnail_url:
        course.thumbnail ||
        course.thumbnail_url ||
        "https://images.unsplash.com/photo-1555066931-4365d14bab8c?w=800&auto=format&fit=crop&q=80",
      category: meta.category || "General",
      difficulty: (course.level || course.difficulty || "beginner").toLowerCase(),
      visibility: isCommon ? "public" : "private",
      status: course.status || "published",
      is_common: isCommon,
      assigned_batches: assignedBatches,
      tags: [JSON.stringify(meta)],
      updated_at: new Date().toISOString(),
    };

    const isUUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      course.id
    );

    let targetCourseId: string | null = isUUID ? course.id : null;

    // If ID is not a direct UUID, check DB by slug or title
    if (!targetCourseId) {
      try {
        const { data: existingBySlug } = await adminClient
          .from("courses")
          .select("id")
          .eq("slug", slug)
          .maybeSingle();

        if (existingBySlug?.id) {
          targetCourseId = existingBySlug.id;
        } else {
          const { data: existingByTitle } = await adminClient
            .from("courses")
            .select("id")
            .ilike("title", course.title.trim())
            .maybeSingle();
          if (existingByTitle?.id) {
            targetCourseId = existingByTitle.id;
          }
        }
      } catch (e) {
        console.warn("Course lookup warning:", e);
      }
    }

    // Resilient save handler that auto-cleans any columns not in schema cache
    let savedCourse: any = null;
    let currentPayload = { ...payload };

    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        if (targetCourseId) {
          currentPayload.id = targetCourseId;
          const { data, error } = await adminClient
            .from("courses")
            .upsert(currentPayload, { onConflict: "id" })
            .select()
            .maybeSingle();

          if (error) {
            const msg = error.message || "";
            const match = msg.match(/Could not find the '([^']+)' column/i);
            if (match && match[1] && currentPayload[match[1]] !== undefined) {
              console.warn(`Removing unknown column '${match[1]}' from courses payload and retrying...`);
              delete currentPayload[match[1]];
              continue;
            }

            // Fallback update by ID
            const { data: updateData, error: updateError } = await adminClient
              .from("courses")
              .update(currentPayload)
              .eq("id", targetCourseId)
              .select()
              .single();

            if (updateError) {
              const uMatch = (updateError.message || "").match(/Could not find the '([^']+)' column/i);
              if (uMatch && uMatch[1] && currentPayload[uMatch[1]] !== undefined) {
                console.warn(`Removing unknown column '${uMatch[1]}' from courses payload and retrying...`);
                delete currentPayload[uMatch[1]];
                continue;
              }
              throw updateError;
            }
            savedCourse = updateData;
            break;
          } else {
            savedCourse = data;
            break;
          }
        } else {
          const { data, error } = await adminClient
            .from("courses")
            .insert(currentPayload)
            .select()
            .single();

          if (error) {
            const msg = error.message || "";
            const match = msg.match(/Could not find the '([^']+)' column/i);
            if (match && match[1] && currentPayload[match[1]] !== undefined) {
              console.warn(`Removing unknown column '${match[1]}' from courses payload and retrying...`);
              delete currentPayload[match[1]];
              continue;
            }

            if (error.code === "23505") {
              const { data: retryData, error: retryError } = await adminClient
                .from("courses")
                .update(currentPayload)
                .eq("slug", slug)
                .select()
                .single();
              if (retryError) throw retryError;
              savedCourse = retryData;
              break;
            } else {
              throw error;
            }
          } else {
            savedCourse = data;
            break;
          }
        }
      } catch (err: any) {
        const msg = err?.message || "";
        const match = msg.match(/Could not find the '([^']+)' column/i);
        if (match && match[1] && currentPayload[match[1]] !== undefined && attempt < 4) {
          console.warn(`Removing unknown column '${match[1]}' and retrying...`);
          delete currentPayload[match[1]];
          continue;
        }
        throw err;
      }
    }

    // Asynchronously dispatch in-app & email notifications to target students
    try {
      const courseSlug = savedCourse?.slug || slug;
      const courseTitle = savedCourse?.title || course.title;
      const courseId = savedCourse?.id || targetCourseId;
      const isDraft = (payload.status || course.status || "").toLowerCase() === "draft";
      const isUpdate = Boolean(targetCourseId);
      const eventType = isUpdate ? "COURSE_UPDATED" : "COURSE_PUBLISHED";

      if (!isDraft) {
        if (isCommon) {
          dispatchLMSEvent({
            isCommon: true,
            isDraft,
            eventType,
            name: courseTitle,
            title: isUpdate ? `Course Updated – ${courseTitle}` : `New Course Available – ${courseTitle}`,
            courseName: courseTitle,
            resourceType: "course",
            resourceId: courseId,
            targetUrl: `/student/course/${courseSlug}`,
            assignedBy: meta.instructor || "SensiLearn Academic Faculty",
            category: meta.category,
            changeSummary: isUpdate ? "Curriculum lessons & modules updated" : undefined,
          }).catch((e) => console.warn("Course broadcast notification dispatch error:", e));
        } else if (assignedBatches.length > 0) {
          for (const bName of assignedBatches) {
            dispatchLMSEvent({
              batchName: bName,
              isDraft,
              eventType,
              name: courseTitle,
              title: isUpdate ? `Course Updated – ${courseTitle}` : `New Course Available – ${courseTitle}`,
              courseName: courseTitle,
              resourceType: "course",
              resourceId: courseId,
              targetUrl: `/student/course/${courseSlug}`,
              assignedBy: meta.instructor || "SensiLearn Academic Faculty",
              category: meta.category,
              changeSummary: isUpdate ? "Curriculum lessons & modules updated" : undefined,
            }).catch((e) => console.warn("Course batch notification dispatch error:", e));
          }
        }
        if (assignedStudents && assignedStudents.length > 0) {
          dispatchLMSEvent({
            recipientUserIds: assignedStudents,
            isDraft,
            eventType,
            name: courseTitle,
            title: isUpdate ? `Course Updated – ${courseTitle}` : `New Course Available – ${courseTitle}`,
            courseName: courseTitle,
            resourceType: "course",
            resourceId: courseId,
            targetUrl: `/student/course/${courseSlug}`,
            assignedBy: meta.instructor || "SensiLearn Academic Faculty",
            category: meta.category,
            changeSummary: isUpdate ? "Curriculum lessons & modules updated" : undefined,
          }).catch((e) => console.warn("Course student notification dispatch error:", e));
        }
      }
    } catch (notifErr) {
      console.warn("Course notification trigger warning:", notifErr);
    }

    return NextResponse.json({ success: true, course: savedCourse });
  } catch (error) {
    console.error("POST /api/admin/courses error:", error);
    return NextResponse.json({ error: getErrorMessage(error) }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const auth = await authenticateAdminSession(["super_admin", "admin"]);
    if (auth.errorResponse) return auth.errorResponse;
    const adminClient = auth.adminClient!;
    const { searchParams } = new URL(request.url);
    const id = searchParams.get("id");

    if (!id) {
      return NextResponse.json({ error: "Missing course ID" }, { status: 400 });
    }

    // Safely cascade child relations before deleting course
    try { await adminClient.from("lesson_progress").delete().eq("course_id", id); } catch (e) {}
    try { await adminClient.from("resources").delete().eq("course_id", id); } catch (e) {}
    try { await adminClient.from("lessons").delete().eq("course_id", id); } catch (e) {}
    try { await adminClient.from("modules").delete().eq("course_id", id); } catch (e) {}
    try { await adminClient.from("enrollments").delete().eq("course_id", id); } catch (e) {}
    try { await adminClient.from("certificates").delete().eq("course_id", id); } catch (e) {}
    try { await adminClient.from("assignments").delete().eq("course_id", id); } catch (e) {}
    try { await adminClient.from("batch_module_visibility").delete().eq("module_id", id); } catch (e) {}

    const { error } = await adminClient.from("courses").delete().eq("id", id);

    if (error) throw error;

    return NextResponse.json({ success: true, message: "Course deleted" });
  } catch (error) {
    console.error("DELETE /api/admin/courses error:", error);
    return NextResponse.json({ error: getErrorMessage(error) }, { status: 500 });
  }
}
