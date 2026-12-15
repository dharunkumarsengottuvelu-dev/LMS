import { type NextRequest, NextResponse } from "next/server";
import { updateSession, sanitizeResponseCookies } from "@/lib/supabase/middleware";
import { checkRateLimit } from "@/lib/security/rate-limiter";
import { siteConfig } from "@/config/site";

// Define protected route patterns and their required roles (RBAC)
const ROUTE_ROLE_MAP: Record<string, string[]> = {
  "/admin": ["super_admin", "admin"],
  "/api/admin/coding": ["super_admin", "admin", "trainer", "student"],
  "/api/admin/practices": ["super_admin", "admin", "trainer"],
  "/api/admin/tests": ["super_admin", "admin", "trainer"],
  "/api/admin/live-classes": ["super_admin", "admin", "trainer"],
  "/api/admin/assignments": ["super_admin", "admin", "trainer"],
  "/api/admin/compiler": ["super_admin", "admin", "trainer"],
  "/api/admin/users": ["super_admin", "admin", "trainer"],
  "/api/admin/students": ["super_admin", "admin", "trainer", "student"],
  "/api/admin": ["super_admin", "admin"],
  "/coding": ["student", "trainer", "super_admin", "admin"],
  "/trainer": ["super_admin", "admin", "trainer"],
  "/api/trainer": ["super_admin", "admin", "trainer"],
  "/recruiter": ["super_admin", "admin", "recruiter"],
  "/institution": ["super_admin", "admin", "institution"],
  "/api/institution": ["super_admin", "admin", "institution"],
  "/student": ["student", "super_admin", "admin", "trainer"],
  "/api/student": ["student", "super_admin", "admin", "trainer"],
  "/api/code": ["student", "trainer", "super_admin", "admin"],
  "/api/coding": ["student", "trainer", "super_admin", "admin"],
  "/api/jobe": ["student", "trainer", "super_admin", "admin"],
  "/api/live-classes": ["student", "trainer", "super_admin", "admin"],
  "/api/messages": ["student", "trainer", "super_admin", "admin"],
  "/api/video": ["student", "trainer", "super_admin", "admin"],
  "/api/sql": ["student", "trainer", "super_admin", "admin"],
  "/ide": ["super_admin", "admin", "trainer", "student"],
  "/dashboard": ["student", "trainer", "super_admin", "admin", "institution", "recruiter"],
  "/practice": ["student", "trainer", "super_admin", "admin"],
  "/challenges": ["student", "trainer", "super_admin", "admin"],
  "/assessments": ["student", "trainer", "super_admin", "admin"],
  "/live-classes": ["student", "trainer", "super_admin", "admin"],
  "/courses/": ["student", "trainer", "super_admin", "admin"],
};

// Public routes that never require auth
const PUBLIC_ROUTES = [
  "/",
  "/about",
  "/contact",
  "/courses",
  "/pricing",
  "/login",
  "/register",
  "/forgot-password",
  "/reset-password",
  "/auth/login",
  "/auth/register",
  "/auth/forgot-password",
  "/auth/reset-password",
  "/auth/verify-email",
  "/api/auth",
];

function isPublicRoute(pathname: string): boolean {
  if (pathname === "/courses" || pathname === "/courses/") return true;
  return PUBLIC_ROUTES.filter((r) => r !== "/courses").some(
    (route) => pathname === route || pathname.startsWith(route + "/")
  );
}

function getRequiredRoles(pathname: string): string[] | null {
  for (const [prefix, roles] of Object.entries(ROUTE_ROLE_MAP)) {
    if (
      pathname === prefix ||
      pathname.startsWith(prefix + "/") ||
      pathname.startsWith(prefix + "?") ||
      (prefix.endsWith("/") && pathname.startsWith(prefix))
    ) {
      return roles;
    }
  }
  return null;
}

function isRoleAuthorized(userRole: string, requiredRoles: string[]): boolean {
  if (userRole === "super_admin") return true;
  if (userRole === "admin") {
    if (requiredRoles.length === 1 && requiredRoles[0] === "super_admin") return false;
    return true;
  }
  return requiredRoles.includes(userRole);
}

function getRoleDefaultPath(role: string): string {
  switch (role) {
    case "super_admin":
    case "admin":
      return "/admin/dashboard";
    case "trainer":
      return "/trainer/dashboard";
    case "recruiter":
      return "/admin/students";
    case "student":
      return "/student/dashboard";
    case "institution":
      return "/institution/overview";
    default:
      return "/login";
  }
}

function getValidDestinationForRole(role: string, nextParam: string | null): string {
  const isSuperAdminOrAdmin = role === "super_admin" || role === "admin";
  const isInstitution = role === "institution";
  const isTrainer = role === "trainer";
  const isRecruiter = role === "recruiter";

  if (!nextParam || !nextParam.startsWith("/") || nextParam.startsWith("/login") || nextParam.startsWith("/register")) {
    return getRoleDefaultPath(role);
  }

  const commonAllowedPrefixes = [
    "/courses",
    "/coding",
    "/ide",
    "/dashboard",
    "/practice",
    "/challenges",
    "/assessments",
    "/live-classes",
  ];
  const isCommon = commonAllowedPrefixes.some(
    (prefix) => nextParam === prefix || nextParam.startsWith(prefix + "/") || nextParam.startsWith(prefix + "?")
  );

  if (isSuperAdminOrAdmin) {
    if (nextParam.startsWith("/admin") || nextParam.startsWith("/student") || isCommon) {
      return nextParam;
    }
    return "/admin/dashboard";
  }

  if (isInstitution) {
    if (nextParam.startsWith("/institution") || nextParam.startsWith("/dashboard")) {
      return nextParam;
    }
    return "/institution/overview";
  }

  if (isTrainer) {
    if (nextParam.startsWith("/trainer") || nextParam.startsWith("/student") || isCommon) {
      return nextParam;
    }
    return "/trainer/dashboard";
  }

  if (isRecruiter) {
    return "/admin/students";
  }

  if (nextParam.startsWith("/admin") || nextParam.startsWith("/trainer") || nextParam.startsWith("/institution")) {
    return "/student/dashboard";
  }

  return nextParam;
}

/**
 * Maps clean top-level and alias URLs directly to the underlying component routes
 * via transparent rewrite. Preserves the full URL, query parameters, dynamic IDs,
 * and history state in the browser across reloads and direct navigation.
 */
function resolveInternalRewrite(
  pathname: string,
  search: string,
  role: string
): string | null {
  // 1. Dashboard top-level route
  if (pathname === "/dashboard" || pathname === "/dashboard/") {
    if (role === "admin" || role === "super_admin") return `/admin/dashboard${search}`;
    if (role === "trainer") return `/trainer/dashboard${search}`;
    if (role === "institution") return `/institution/overview${search}`;
    return `/student/dashboard${search}`;
  }

  // 2. Courses dynamic & nested routes
  // /courses/:id/lessons/:lessonId
  const courseLessonMatch = pathname.match(/^\/courses\/([^\/]+)\/lessons\/([^\/]+)\/?$/);
  if (courseLessonMatch && courseLessonMatch[1] && courseLessonMatch[2]) {
    const courseId = courseLessonMatch[1];
    const lessonId = courseLessonMatch[2];
    const separator = search ? (search.includes("?") ? "&" : "?") : "?";
    return `/student/course/${courseId}${search}${separator}lesson=${encodeURIComponent(lessonId)}`;
  }

  // /courses/:id (except /courses itself which is public page)
  const courseMatch = pathname.match(/^\/courses\/([^\/]+)\/?$/);
  if (courseMatch && courseMatch[1] && courseMatch[1] !== "page") {
    return `/student/course/${courseMatch[1]}${search}`;
  }

  // /student/courses/:id/lessons/:lessonId
  const studentCourseLessonMatch = pathname.match(/^\/student\/courses\/([^\/]+)\/lessons\/([^\/]+)\/?$/);
  if (studentCourseLessonMatch && studentCourseLessonMatch[1] && studentCourseLessonMatch[2]) {
    const courseId = studentCourseLessonMatch[1];
    const lessonId = studentCourseLessonMatch[2];
    const separator = search ? (search.includes("?") ? "&" : "?") : "?";
    return `/student/course/${courseId}${search}${separator}lesson=${encodeURIComponent(lessonId)}`;
  }

  // /student/courses/:id
  const studentCourseMatch = pathname.match(/^\/student\/courses\/([^\/]+)\/?$/);
  if (studentCourseMatch && studentCourseMatch[1]) {
    return `/student/course/${studentCourseMatch[1]}${search}`;
  }

  // /student/courses -> /student/my-courses
  if (pathname === "/student/courses" || pathname === "/student/courses/") {
    return `/student/my-courses${search}`;
  }

  // 3. Practice routes & aliases (both /practice and /student/practice)
  // /student/practice/coding/:id
  const studentPracticeCodingMatch = pathname.match(/^\/student\/practice\/coding\/([^\/]+)\/?$/);
  if (studentPracticeCodingMatch && studentPracticeCodingMatch[1]) {
    return `/student/practices/coding/${studentPracticeCodingMatch[1]}${search}`;
  }

  // /student/practice/:lang/:topic (e.g. /student/practice/c/loops)
  const studentPracticeTopicMatch = pathname.match(/^\/student\/practice\/([^\/]+)\/([^\/]+)\/?$/);
  if (studentPracticeTopicMatch && studentPracticeTopicMatch[1] && studentPracticeTopicMatch[2]) {
    const separator = search ? (search.includes("?") ? "&" : "?") : "?";
    return `/student/practices${search}${separator}track=${encodeURIComponent(studentPracticeTopicMatch[1])}&topic=${encodeURIComponent(studentPracticeTopicMatch[2])}`;
  }

  // /student/practice/:id
  const studentPracticeIdMatch = pathname.match(/^\/student\/practice\/([^\/]+)\/?$/);
  if (studentPracticeIdMatch && studentPracticeIdMatch[1]) {
    return `/student/practices/${studentPracticeIdMatch[1]}${search}`;
  }

  // /student/practice (singular)
  if (pathname === "/student/practice" || pathname === "/student/practice/") {
    return `/student/practices${search}`;
  }

  // /practice/coding/:id
  const practiceCodingMatch = pathname.match(/^\/practice\/coding\/([^\/]+)\/?$/);
  if (practiceCodingMatch && practiceCodingMatch[1]) {
    return `/student/practices/coding/${practiceCodingMatch[1]}${search}`;
  }

  // /practice/:id
  const practiceIdMatch = pathname.match(/^\/practice\/([^\/]+)\/?$/);
  if (practiceIdMatch && practiceIdMatch[1]) {
    return `/student/practices/${practiceIdMatch[1]}${search}`;
  }

  // /practice
  if (pathname === "/practice" || pathname === "/practice/") {
    if (role === "admin" || role === "super_admin") return `/admin/practices${search}`;
    if (role === "trainer") return `/trainer/practices${search}`;
    return `/student/practices${search}`;
  }

  // Singular/Plural aliases across portals
  if (pathname === "/admin/practice" || pathname === "/admin/practice/") return `/admin/practices${search}`;
  if (pathname === "/trainer/practice" || pathname === "/trainer/practice/") return `/trainer/practices${search}`;
  if (pathname === "/admin/course" || pathname === "/admin/course/") return `/admin/courses${search}`;
  if (pathname === "/trainer/course" || pathname === "/trainer/course/") return `/trainer/courses${search}`;
  if (pathname === "/admin/assignment" || pathname === "/admin/assignment/") return `/admin/assignments${search}`;
  if (pathname === "/trainer/assignment" || pathname === "/trainer/assignment/") return `/trainer/assignments${search}`;
  if (pathname === "/student/assessment" || pathname === "/student/assessment/") return `/student/assessments${search}`;
  const studentAssessmentIdMatch = pathname.match(/^\/student\/assessment\/([^\/]+)\/?$/);
  if (studentAssessmentIdMatch && studentAssessmentIdMatch[1]) {
    return `/student/assessments/${studentAssessmentIdMatch[1]}${search}`;
  }
  if (pathname === "/student/test" || pathname === "/student/test/") return `/student/tests${search}`;
  const studentTestIdMatch = pathname.match(/^\/student\/test\/([^\/]+)\/?$/);
  if (studentTestIdMatch && studentTestIdMatch[1]) {
    return `/student/tests/${studentTestIdMatch[1]}${search}`;
  }

  // 4. Challenges routes
  // /challenges/:id
  const challengeIdMatch = pathname.match(/^\/challenges\/([^\/]+)\/?$/);
  if (challengeIdMatch && challengeIdMatch[1]) {
    return `/coding/problems/${challengeIdMatch[1]}${search}`;
  }

  // /challenges
  if (pathname === "/challenges" || pathname === "/challenges/") {
    return `/coding${search}`;
  }

  // 5. Assessments routes
  // /assessments/:id
  const assessmentIdMatch = pathname.match(/^\/assessments\/([^\/]+)\/?$/);
  if (assessmentIdMatch && assessmentIdMatch[1]) {
    if (role === "admin" || role === "super_admin") return `/admin/assessments${search}`;
    if (role === "trainer") return `/trainer/assessments${search}`;
    return `/student/assessments/${assessmentIdMatch[1]}${search}`;
  }

  // /assessments
  if (pathname === "/assessments" || pathname === "/assessments/") {
    if (role === "admin" || role === "super_admin") return `/admin/assessments${search}`;
    if (role === "trainer") return `/trainer/assessments${search}`;
    return `/student/assessments${search}`;
  }

  // 6. Live Classes routes
  // /live-classes/:id
  const liveClassIdMatch = pathname.match(/^\/live-classes\/([^\/]+)\/?$/);
  if (liveClassIdMatch && liveClassIdMatch[1]) {
    if (role === "admin" || role === "super_admin") return `/admin/live-classes/${liveClassIdMatch[1]}${search}`;
    if (role === "trainer") return `/trainer/live-classes/${liveClassIdMatch[1]}${search}`;
    return `/student/live-classes/${liveClassIdMatch[1]}${search}`;
  }

  // /live-classes
  if (pathname === "/live-classes" || pathname === "/live-classes/") {
    if (role === "admin" || role === "super_admin") return `/admin/live-classes${search}`;
    if (role === "trainer") return `/trainer/live-classes${search}`;
    return `/student/live-classes${search}`;
  }

  // 7. Role alias routes (learners -> students)
  if (pathname === "/trainer/learners" || pathname === "/trainer/learners/") {
    return `/trainer/students${search}`;
  }
  if (pathname === "/admin/learners" || pathname === "/admin/learners/") {
    return `/admin/students${search}`;
  }

  // 8. Admin users dynamic detail: /admin/users/:id
  const adminUserMatch = pathname.match(/^\/admin\/users\/([^\/]+)\/?$/);
  if (adminUserMatch && adminUserMatch[1]) {
    const separator = search ? (search.includes("?") ? "&" : "?") : "?";
    return `/admin/users${search}${separator}userId=${encodeURIComponent(adminUserMatch[1])}`;
  }

  // 9. Trainer courses edit: /trainer/courses/:id/edit
  const trainerCourseEditMatch = pathname.match(/^\/trainer\/courses\/([^\/]+)\/edit\/?$/);
  if (trainerCourseEditMatch && trainerCourseEditMatch[1]) {
    const separator = search ? (search.includes("?") ? "&" : "?") : "?";
    return `/trainer/courses${search}${separator}courseId=${encodeURIComponent(trainerCourseEditMatch[1])}&mode=edit`;
  }

  return null;
}

/**
 * Resolves the user's effective role from the JWT user object alone —
 * NO database query required. Falls back gracefully to "student".
 *
 * Using JWT metadata means:
 * 1. Zero extra DB roundtrips in middleware (no cookie bloat from refreshes)
 * 2. Role is always available even before profile is synced
 */
function resolveRoleFromUser(user: {
  email?: string;
  user_metadata?: Record<string, unknown>;
  app_metadata?: Record<string, unknown>;
}): string {
  const email = user.email?.toLowerCase() || "";
  const metaRole = (
    (user.user_metadata?.role as string) ||
    (user.app_metadata?.role as string) ||
    ""
  ).toLowerCase();

  // Trust app_metadata first (server-set, authoritative)
  if (user.app_metadata?.role) {
    const r = (user.app_metadata.role as string).toLowerCase();
    if (r === "super_admin") return "super_admin";
    if (r === "admin" || r === "founder" || r === "ceo") return "admin";
    if (r === "trainer") return "trainer";
    if (r === "institution") return "institution";
    if (r === "recruiter") return "recruiter";
    if (r === "student") return "student";
  }

  // Then user_metadata (set at registration or via admin)
  if (metaRole) {
    if (metaRole === "super_admin") return "super_admin";
    if (metaRole === "admin" || metaRole === "founder" || metaRole === "ceo") return "admin";
    if (metaRole === "trainer") return "trainer";
    if (metaRole === "institution") return "institution";
    if (metaRole === "recruiter") return "recruiter";
    if (metaRole === "student") return "student";
  }

  if (email === "admin@lms.com" || email.startsWith("admin@")) {
    return "admin";
  }
  if (email === "asha.trainer@lms.com") {
    return "trainer";
  }

  return "student";
}

function createRedirectWithCookies(
  url: URL | string,
  request: NextRequest,
  supabaseResponse: NextResponse
): NextResponse {
  const redirectUrl = url instanceof URL ? url : new URL(url, request.url);
  const response = NextResponse.redirect(redirectUrl);

  // Preserve valid host-only session cookies from the session refresh
  supabaseResponse.cookies.getAll().forEach((cookie) => {
    const { name, value, ...options } = cookie;
    if (
      name.includes("provider-token") ||
      name.includes("provider-refresh-token") ||
      name.includes("provider_token")
    ) {
      return;
    }
    response.cookies.set(name, value, {
      ...options,
      path: "/",
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      domain: undefined,
    });
  });

  // Ensure all obsolete/duplicate cookies across all scopes are evicted on redirect
  sanitizeResponseCookies(request, response);

  return response;
}

export async function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;

  // 0. Skip proxy entirely for static assets, public files, proxied Supabase requests, and Next.js internals
  if (
    pathname === "/favicon.ico" ||
    pathname.startsWith("/favicon") ||
    pathname.startsWith("/_next") ||
    pathname.startsWith("/supabase-api") ||
    pathname.startsWith("/icons") ||
    pathname.startsWith("/images") ||
    pathname === "/manifest.json" ||
    pathname === "/site.webmanifest" ||
    pathname === "/robots.txt" ||
    pathname === "/sitemap.xml" ||
    pathname === "/clear.html" ||
    pathname.includes(".")
  ) {
    return NextResponse.next();
  }

  // 1. Auto-route OAuth callback — MUST run before session/rate-limit checks.
  //    If Google or email confirmation redirects with a code parameter to /login, /register, or /,
  //    forward directly to /api/auth/callback to exchange the authorization code for a session.
  const codeParam = request.nextUrl.searchParams.get("code");
  if (codeParam && !pathname.startsWith("/api/auth/callback") && !pathname.startsWith("/auth/callback")) {
    const callbackUrl = new URL("/api/auth/callback", request.url);
    callbackUrl.searchParams.set("code", codeParam);
    const nextParam = request.nextUrl.searchParams.get("next");
    if (nextParam) callbackUrl.searchParams.set("next", nextParam);
    return NextResponse.redirect(callbackUrl);
  }

  // Bypass middleware session checks for OAuth callback routes so route handlers can cleanly exchange codes
  if (pathname.startsWith("/api/auth/callback") || pathname.startsWith("/auth/callback")) {
    return NextResponse.next();
  }

  // 2. Rate Limiting Check (IP-based with route scoping)
  const clientIp =
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    request.headers.get("x-real-ip")?.trim() ||
    (request as unknown as { ip?: string }).ip ||
    "127.0.0.1";

  const isAuthApi = pathname.startsWith("/api/auth");
  const isAuthPage =
    pathname === "/login" ||
    pathname === "/register" ||
    pathname.startsWith("/login/") ||
    pathname.startsWith("/register/") ||
    pathname.startsWith("/auth");
  const isApiRoute = pathname.startsWith("/api/");

  let scope = "general";
  let limit = 300;

  if (isAuthApi) {
    scope = "auth_api";
    limit = 60;
  } else if (isAuthPage) {
    scope = "auth_page";
    limit = 200;
  } else if (isApiRoute) {
    scope = "api";
    limit = 200;
  }

  const rateCheckKey = `${scope}:${clientIp}`;
  const rateCheck = checkRateLimit(rateCheckKey, limit, 60 * 1000);

  if (!rateCheck.success) {
    const isHtmlRequest = request.headers.get("accept")?.includes("text/html");

    if (isHtmlRequest && !isApiRoute) {
      const htmlContent = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Too Many Requests | ${siteConfig.name}</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      background-color: #090d16;
      color: #f1f5f9;
      font-family: system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      display: flex;
      align-items: center;
      justify-content: center;
      min-height: 100vh;
      padding: 1.5rem;
    }
    .card {
      background: #111827;
      border: 1px solid #1f293d;
      border-radius: 16px;
      padding: 2.5rem;
      max-width: 460px;
      width: 100%;
      text-align: center;
      box-shadow: 0 25px 50px -12px rgba(0, 0, 0, 0.7);
    }
    .icon-wrapper {
      width: 64px;
      height: 64px;
      background: rgba(244, 63, 94, 0.15);
      border: 1px solid rgba(244, 63, 94, 0.3);
      border-radius: 50%;
      display: flex;
      align-items: center;
      justify-content: center;
      margin: 0 auto 1.5rem auto;
      color: #fb7185;
    }
    h1 { font-size: 1.5rem; font-weight: 700; color: #f8fafc; margin-bottom: 0.75rem; }
    p { color: #94a3b8; font-size: 0.95rem; line-height: 1.6; margin-bottom: 1.75rem; }
    .btn {
      display: inline-block;
      width: 100%;
      background: linear-gradient(135deg, #3b82f6, #2563eb);
      color: white;
      border: none;
      padding: 0.85rem 1.5rem;
      border-radius: 10px;
      font-weight: 600;
      font-size: 0.95rem;
      cursor: pointer;
      text-decoration: none;
      transition: all 0.2s ease;
    }
    .btn:hover { background: linear-gradient(135deg, #2563eb, #1d4ed8); transform: translateY(-1px); }
  </style>
</head>
<body>
  <div class="card">
    <div class="icon-wrapper">
      <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path d="M12 9v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/>
      </svg>
    </div>
    <h1>Too Many Requests</h1>
    <p>You have made too many requests in a short period of time. Please wait a minute before trying again.</p>
    <a href="${request.url}" class="btn" onclick="window.location.reload(); return false;">Try Again</a>
  </div>
</body>
</html>`;
      const htmlResponse = new NextResponse(htmlContent, {
        status: 429,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
      htmlResponse.headers.set("X-RateLimit-Limit", String(rateCheck.limit));
      htmlResponse.headers.set("X-RateLimit-Remaining", "0");
      htmlResponse.headers.set("Retry-After", "60");
      return htmlResponse;
    }

    const errorResponse = new NextResponse(
      JSON.stringify({ error: "Too many requests. Rate limit exceeded. Please try again later." }),
      { status: 429, headers: { "Content-Type": "application/json" } }
    );
    errorResponse.headers.set("X-RateLimit-Limit", String(rateCheck.limit));
    errorResponse.headers.set("X-RateLimit-Remaining", "0");
    errorResponse.headers.set("Retry-After", "60");
    return errorResponse;
  }

  try {
    // Fast path: bypass Supabase auth roundtrip on public pages for unauthenticated visitors
    const hasAuthCookie = request.cookies.getAll().some((c) => c.name.startsWith("sb-") || c.name.includes("auth-token"));
    if (isPublicRoute(pathname) && !hasAuthCookie && pathname !== "/login" && pathname !== "/register" && !pathname.startsWith("/auth/")) {
      return NextResponse.next();
    }

    // 3. Update Supabase Session (single call — also runs cookie sanitization)
    const { supabase: _supabase, supabaseResponse, user } = await updateSession(request);

    // 4. Redirect authenticated users away from auth pages
    //    Role is resolved purely from JWT metadata — NO extra DB query
    const hasError = request.nextUrl.searchParams.has("error");
    if (
      user &&
      !hasError &&
      (pathname.startsWith("/auth/") ||
        pathname === "/login" ||
        pathname === "/register")
    ) {
      const role = resolveRoleFromUser(user);
      const nextParam = request.nextUrl.searchParams.get("next");
      const destination = getValidDestinationForRole(role, nextParam);

      // Safety: never redirect to login/register (would create a loop)
      if (
        destination &&
        !destination.startsWith("/login") &&
        !destination.startsWith("/register")
      ) {
        const response = createRedirectWithCookies(
          new URL(destination, request.url),
          request,
          supabaseResponse
        );
        return response;
      }
    }

    // 5. Protect private routes — unauthenticated and unauthorized access
    const requiredRoles = getRequiredRoles(pathname);
    if (requiredRoles && !user) {
      if (pathname.startsWith("/api/")) {
        return NextResponse.json(
          { error: "Unauthorized: Active authentication session required" },
          { status: 401 }
        );
      }

      const loginUrl = new URL("/login", request.url);
      // Only set ?next if it won't create a loop (i.e. not already pointing at login)
      const fullOriginalPath = `${pathname}${search}`;
      if (!fullOriginalPath.startsWith("/login") && !fullOriginalPath.startsWith("/register")) {
        loginUrl.searchParams.set("next", fullOriginalPath);
      }

      return createRedirectWithCookies(loginUrl, request, supabaseResponse);
    }

    if (requiredRoles && user) {
      const userRole = resolveRoleFromUser(user);
      const isAuthoritativeRole = Boolean(
        user.app_metadata?.role ||
        user.user_metadata?.role ||
        user.email?.toLowerCase().startsWith("admin@")
      );

      // Only redirect in proxy if the role is authoritative.
      // If role is an unconfirmed fallback ("student"), let the Server Component layout
      // verify against the database (via service role client) to prevent false-positive dashboard kicks.
      if (isAuthoritativeRole && !isRoleAuthorized(userRole, requiredRoles)) {
        if (pathname.startsWith("/api/")) {
          return NextResponse.json(
            { error: `Forbidden: Access restricted for role '${userRole}'` },
            { status: 403 }
          );
        }
        const defaultPath = getValidDestinationForRole(userRole, null);
        const redirectUrl = new URL(defaultPath, request.url);
        return createRedirectWithCookies(redirectUrl, request, supabaseResponse);
      }
    }

    // 6. Forward accurate navigation headers (x-url, x-pathname, x-search)
    // Guarantees all Server Component layouts and APIs know the authentic URL on hard refresh (F5)
    const requestHeaders = new Headers(request.headers);
    requestHeaders.set("x-url", request.url);
    requestHeaders.set("x-pathname", request.nextUrl.pathname);
    requestHeaders.set("x-search", request.nextUrl.search);

    const userRole = user ? resolveRoleFromUser(user) : "student";
    const rewriteTarget = resolveInternalRewrite(pathname, search, userRole);
    if (rewriteTarget) {
      const rewriteUrl = new URL(rewriteTarget, request.url);
      const rewriteResponse = NextResponse.rewrite(rewriteUrl, {
        request: {
          headers: requestHeaders,
        },
      });

      // Preserve all cookies from session update
      supabaseResponse.cookies.getAll().forEach((cookie) => {
        const { name, value, ...options } = cookie;
        rewriteResponse.cookies.set(name, value, {
          ...options,
          path: "/",
          sameSite: "lax",
          secure: process.env.NODE_ENV === "production",
          domain: undefined,
        });
      });

      sanitizeResponseCookies(request, rewriteResponse);
      return rewriteResponse;
    }

    // Transparent passthrough with authentic navigation headers preserved across F5 and direct URLs
    const nextResponse = NextResponse.next({
      request: {
        headers: requestHeaders,
      },
    });

    supabaseResponse.cookies.getAll().forEach((cookie) => {
      const { name, value, ...options } = cookie;
      nextResponse.cookies.set(name, value, {
        ...options,
        path: "/",
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
        domain: undefined,
      });
    });

    sanitizeResponseCookies(request, nextResponse);
    return nextResponse;
  } catch (err) {
    console.error("PROXY_ERROR:", err);
    return NextResponse.next();
  }
}

// Next.js 16: export the function as "proxy" (default) + config
export default proxy;

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|supabase-api|favicon\\.ico|manifest\\.json|site\\.webmanifest|robots\\.txt|sitemap\\.xml|clear\\.html|icons/.*|images/.*|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|css|js|map|woff|woff2|ttf|eot)$).*)",
  ],
};
