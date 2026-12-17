import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function formatBytes(bytes: number, decimals = 2): string {
  if (bytes === 0) return "0 Bytes";
  const k = 1024;
  const dm = decimals < 0 ? 0 : decimals;
  const sizes = ["Bytes", "KB", "MB", "GB", "TB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(dm))} ${sizes[i] ?? ""}`;
}

export function formatDuration(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

export function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\w\s-]/g, "")
    .replace(/[\s_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Normalizes and formats problem titles across LMS modules.
 * Strips unwanted prefixes ("Problem problem-...", "prob-..."),
 * removes internal numeric timestamps/hashes (-1793861699005-0),
 * converts kebab/snake-case to clean Title Case, and preserves human titles.
 */
export function formatCleanProblemTitle(rawTitle?: string | null): string {
  if (!rawTitle) return "Coding Problem";
  let t = String(rawTitle).trim();

  // 1. Remove "Problem " prefix if followed by problem- / prob- or slug
  t = t.replace(/^problem\s+(?=problem-|prob-|[a-z0-9_-]+)/i, "");

  // 2. Remove leading "problem-" or "prob-"
  t = t.replace(/^(problem|prob)-+/i, "");

  // 3. Remove trailing timestamps or numeric suffixes (e.g. -1793861699005-0, -1793867322447-1)
  t = t.replace(/-\d{10,}(-\d+)?$/i, "");
  // Remove hash/random suffix if it contains digits and letters (e.g. -mv7v3vsx or -1a2b3c4d)
  t = t.replace(/-(?=[a-z0-9]*\d)[a-z0-9]{6,}$/i, "");

  // 4. If it was slug-formatted with dashes or underscores, convert to spaces
  if (t.includes("-") || t.includes("_")) {
    t = t.replace(/[-_]+/g, " ");
  }

  // 5. Title Case words
  const words = t.split(/\s+/).filter(Boolean);
  const minorWords = new Set(["a", "an", "the", "and", "but", "or", "for", "nor", "on", "at", "to", "by", "of", "in"]);
  t = words
    .map((w, idx) => {
      const lower = w.toLowerCase();
      if (idx > 0 && minorWords.has(lower)) {
        return lower;
      }
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join(" ");

  return t || String(rawTitle).trim();
}

/**
 * Formats topic tags with proper Title Case capitalization and acronym preservation.
 * E.g. "linked lists" -> "Linked Lists"
 *      "singly linked list" -> "Singly Linked List"
 *      "node traversal" -> "Node Traversal"
 *      "pointer manipulation" -> "Pointer Manipulation"
 *      "in-place algorithms" -> "In-Place Algorithms"
 *      "sql" -> "SQL", "bfs" -> "BFS", "dfs" -> "DFS", "dp" -> "DP"
 */
export function formatTopicTag(tag?: string | null): string {
  if (!tag) return "";
  const ACRONYMS = new Set([
    "SQL",
    "BFS",
    "DFS",
    "DP",
    "OOP",
    "API",
    "DSA",
    "BST",
    "HTML",
    "CSS",
    "UI",
    "UX",
    "JSON",
    "XML",
    "HTTP",
    "REST",
    "CLI",
  ]);

  const capitalizePart = (str: string): string => {
    if (!str) return "";
    const clean = str.replace(/^[(\[{'"`]+|[)\]}'"`.,;:!?]+$/g, "");
    const upper = clean.toUpperCase();
    if (ACRONYMS.has(upper)) {
      return str.replace(clean, upper);
    }
    if (str.includes("-")) {
      return str
        .split("-")
        .map((p) => capitalizePart(p))
        .join("-");
    }
    if (str.includes("/")) {
      return str
        .split("/")
        .map((p) => capitalizePart(p))
        .join("/");
    }
    return str.charAt(0).toUpperCase() + str.slice(1).toLowerCase();
  };

  return String(tag)
    .trim()
    .split(/\s+/)
    .map(capitalizePart)
    .join(" ");
}

export function truncate(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  return `${text.slice(0, maxLength)}...`;
}

export function getInitials(name: string): string {
  return name
    .split(" ")
    .map((n) => n[0])
    .join("")
    .toUpperCase()
    .slice(0, 2);
}

export function generateVerificationId(): string {
  return Array.from({ length: 12 }, () =>
    Math.random().toString(36)[2] ?? "0"
  ).join("").toUpperCase();
}

/**
 * Robustly resolves the active URL path and search query from incoming request headers.
 * Extracts x-pathname (set by proxy.ts), next-url, or referer headers to guarantee
 * that page refreshes, direct links, and redirects retain the exact target route.
 */
export function getOriginalRequestPath(
  headersList: Headers,
  fallback: string = ""
): { currentPath: string; currentSearch: string; fullOriginalPath: string } {
  let currentPath = headersList.get("x-pathname") || headersList.get("x-invoke-path") || "";
  let currentSearch = headersList.get("x-search") || "";

  if (!currentPath) {
    const nextUrl = headersList.get("next-url");
    if (nextUrl) {
      try {
        const parsed = new URL(nextUrl, "http://localhost");
        currentPath = parsed.pathname;
        if (!currentSearch) currentSearch = parsed.search;
      } catch {}
    }
  }

  if (!currentPath) {
    const referer = headersList.get("referer");
    if (referer) {
      try {
        const parsed = new URL(referer);
        currentPath = parsed.pathname;
        if (!currentSearch) currentSearch = parsed.search;
      } catch {}
    }
  }

  const fullOriginalPath = currentPath ? `${currentPath}${currentSearch}` : fallback;
  return { currentPath, currentSearch, fullOriginalPath };
}
export function getErrorMessage(error: unknown): string {
  return normalizeError(error).message;
}

/**
 * Safely normalizes any error, DOM Event, or unknown exception into a standard JS Error object.
 * Strictly prevents DOM Events or raw objects from propagating as "[object Event]".
 */
export function normalizeError(error: unknown): Error {
  if (error instanceof Error) {
    return error;
  }

  if (typeof error === "string") {
    const cleanStr =
      error === "[object Event]" || error === "[object ErrorEvent]"
        ? "An unexpected browser runtime event occurred."
        : error;
    return new Error(cleanStr);
  }

  if (typeof error === "object" && error !== null) {
    const obj = error as Record<string, unknown>;
    if ("target" in obj || "bubbles" in obj || "preventDefault" in obj || obj.type) {
      const msg =
        typeof obj.message === "string" && obj.message && obj.message !== "[object Event]"
          ? obj.message
          : `Browser DOM Event [type: ${obj.type || "unknown"}]`;
      return new Error(msg);
    }

    if (typeof obj.message === "string" && obj.message && obj.message !== "[object Event]") {
      return new Error(obj.message);
    }

    const errDetail = obj.error;
    if (typeof errDetail === "string" && errDetail && errDetail !== "[object Event]") {
      return new Error(errDetail);
    }

    try {
      const jsonStr = JSON.stringify(error);
      if (jsonStr !== "{}" && jsonStr !== "[object Event]") {
        return new Error(jsonStr);
      }
    } catch {
      return new Error("Unknown runtime error");
    }
  }

  return new Error("Unknown runtime error");
}

export function getTopicThumbnail(title?: string, category?: string, customThumbnail?: string): string {
  if (customThumbnail && customThumbnail.trim() && !customThumbnail.includes("photo-1633356122544-f134324a6cee")) {
    return customThumbnail;
  }

  const combined = `${title || ""} ${category || ""}`.toLowerCase();

  if (combined.includes("java") || combined.includes("jvm") || combined.includes("spring") || combined.includes("hibernate") || combined.includes("oops")) {
    // Java Programming
    return "https://images.unsplash.com/photo-1517694712202-14dd9538aa97?w=800&auto=format&fit=crop&q=80";
  }
  if (combined.includes("python") || combined.includes("django") || combined.includes("flask") || combined.includes("data science") || combined.includes("machine learning") || combined.includes("ai") || combined.includes("pandas") || combined.includes("numpy")) {
    // Python & AI/ML
    return "https://images.unsplash.com/photo-1526374965328-7f61d4dc18c5?w=800&auto=format&fit=crop&q=80";
  }
  if (combined.includes("c++") || combined.includes("cpp") || combined.includes(" c ") || combined.startsWith("c ") || combined.endsWith(" c") || combined.includes("embedded") || combined.includes("algorithm") || combined.includes("dsa") || combined.includes("data structure")) {
    // C / C++ / DSA
    return "https://images.unsplash.com/photo-1555066931-4365d14bab8c?w=800&auto=format&fit=crop&q=80";
  }
  if (combined.includes("javascript") || combined.includes("typescript") || combined.includes("node") || combined.includes("express") || combined.includes("fullstack")) {
    // JavaScript / TypeScript / Node
    return "https://images.unsplash.com/photo-1579468118864-1b9ea3c0db4a?w=800&auto=format&fit=crop&q=80";
  }
  if (combined.includes("react") || combined.includes("frontend") || combined.includes("next") || combined.includes("vue") || combined.includes("angular") || combined.includes("html") || combined.includes("css") || combined.includes("web")) {
    // React & Web UI
    return "https://images.unsplash.com/photo-1633356122544-f134324a6cee?w=800&auto=format&fit=crop&q=80";
  }
  if (combined.includes("sql") || combined.includes("database") || combined.includes("dbms") || combined.includes("postgres") || combined.includes("mysql") || combined.includes("mongo")) {
    // SQL & Database
    return "https://images.unsplash.com/photo-1544383835-bda2bc66a55d?w=800&auto=format&fit=crop&q=80";
  }
  if (combined.includes("cloud") || combined.includes("devops") || combined.includes("aws") || combined.includes("docker") || combined.includes("kubernetes") || combined.includes("linux")) {
    // Cloud & DevOps
    return "https://images.unsplash.com/photo-1451187580459-43490279c0fa?w=800&auto=format&fit=crop&q=80";
  }
  if (combined.includes("aptitude") || combined.includes("reasoning") || combined.includes("verbal") || combined.includes("soft skills") || combined.includes("interview")) {
    // Aptitude & Interview Prep
    return "https://images.unsplash.com/photo-1434030216411-0b793f4b4173?w=800&auto=format&fit=crop&q=80";
  }

  // Default clean programming workspace
  return "https://images.unsplash.com/photo-1515879218367-8466d910aaa4?w=800&auto=format&fit=crop&q=80";
}

export const QUESTION_IMAGE_ALLOWED_EXTENSIONS = ["png", "jpg", "jpeg", "webp"] as const;
export const QUESTION_IMAGE_ALLOWED_MIME_TYPES = [
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/webp",
] as const;
export const QUESTION_IMAGE_MAX_BYTES = 5 * 1024 * 1024; // 5 MB

export function getImageExtension(filenameOrPath: string): string {
  const withoutQuery = String(filenameOrPath || "").split("?")[0] ?? "";
  const clean = (withoutQuery.split("#")[0] ?? "").trim();
  const lastDot = clean.lastIndexOf(".");
  if (lastDot === -1) return "";
  return clean.slice(lastDot + 1).toLowerCase();
}

export function normalizeImageFilename(input: string): string {
  const withoutQuery = String(input || "").split("?")[0] ?? "";
  const clean = (withoutQuery.split("#")[0] ?? "").trim().replace(/\\/g, "/");
  const segments = clean.split("/").filter(Boolean);
  return (segments[segments.length - 1] || clean).toLowerCase();
}

export function hasValidQuestionImageExtension(filenameOrUrl: string): boolean {
  const ext = getImageExtension(filenameOrUrl);
  return (QUESTION_IMAGE_ALLOWED_EXTENSIONS as readonly string[]).includes(ext);
}

export function isHttpImageReference(value: string): boolean {
  const trimmed = String(value || "").trim();
  return /^https?:\/\//i.test(trimmed) || trimmed.startsWith("/supabase-api/");
}

export function isValidQuestionImageUrl(value: string): boolean {
  const trimmed = String(value || "").trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("/supabase-api/storage/v1/object/public/")) {
    return hasValidQuestionImageExtension(trimmed);
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    if (parsed.pathname.includes("/storage/v1/object/public/")) {
      return hasValidQuestionImageExtension(parsed.pathname) || parsed.pathname.length > 10;
    }
    return hasValidQuestionImageExtension(parsed.pathname);
  } catch {
    return false;
  }
}

export function validateQuestionImageFile(file: {
  name?: string;
  type?: string;
  size?: number;
}): { valid: boolean; error?: string } {
  const name = String(file?.name || "").trim();
  const type = String(file?.type || "").toLowerCase().trim();
  const size = typeof file?.size === "number" ? file.size : 0;

  if (!name && !type) {
    return { valid: false, error: "Invalid image file." };
  }
  const hasValidExt = name ? hasValidQuestionImageExtension(name) : false;
  const hasValidMime = type ? (QUESTION_IMAGE_ALLOWED_MIME_TYPES as readonly string[]).includes(type) : false;

  if (!hasValidExt && !hasValidMime) {
    return {
      valid: false,
      error: "Unsupported image format. Allowed formats: PNG, JPG, JPEG, WebP.",
    };
  }
  if (name && !hasValidExt) {
    return {
      valid: false,
      error: `Unsupported extension for "${name}". Allowed: PNG, JPG, JPEG, WebP.`,
    };
  }
  if (size <= 0) {
    return { valid: false, error: "Image file is empty." };
  }
  if (size > QUESTION_IMAGE_MAX_BYTES) {
    return {
      valid: false,
      error: `Image exceeds the 5 MB size limit (${formatBytes(size)}).`,
    };
  }
  return { valid: true };
}

/**
 * Resolves a stored question image URL for resilient browser rendering.
 * Routes Supabase Storage public URLs through same-origin /supabase-api proxy when available.
 */
export function resolveQuestionImageUrl(url?: string | null): string | undefined {
  const trimmed = String(url || "").trim();
  if (!trimmed) return undefined;
  const marker = "/storage/v1/object/public/";
  const idx = trimmed.indexOf(marker);
  if (idx !== -1 && (trimmed.includes(".supabase.co") || trimmed.startsWith("http"))) {
    return `/supabase-api${trimmed.slice(idx)}`;
  }
  return trimmed;
}

export async function uploadQuestionImageFile(file: File): Promise<string> {
  const validation = validateQuestionImageFile(file);
  if (!validation.valid) {
    throw new Error(validation.error || "Invalid image file.");
  }
  const formData = new FormData();
  formData.append("file", file);
  const res = await fetch("/api/admin/questions/image", {
    method: "POST",
    body: formData,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || "Failed to upload question image.");
  }
  if (!data.url) {
    throw new Error("Image upload did not return a valid URL.");
  }
  return String(data.url);
}

export interface ZipImageExtractionResult {
  filesByName: Map<string, File>;
  duplicateNames: string[];
  skippedInvalidFiles: Array<{ name: string; reason: string }>;
  totalEntries: number;
}

function getMimeFromExt(ext: string): string {
  if (ext === "png") return "image/png";
  if (ext === "webp") return "image/webp";
  return "image/jpeg";
}

/**
 * Extracts PNG/JPG/JPEG/WebP files from a browser-uploaded .zip archive
 * using native DecompressionStream (Store & Deflate methods) with zero external runtime dependencies.
 */
export async function extractImageFilesFromZip(zipFile: File): Promise<ZipImageExtractionResult> {
  const buffer = await zipFile.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);

  // Locate End of Central Directory (EOCD) signature 0x06054b50
  let eocdOffset = -1;
  const minOffset = Math.max(0, bytes.length - 65558);
  for (let i = bytes.length - 22; i >= minOffset; i--) {
    if (
      bytes[i] === 0x50 &&
      bytes[i + 1] === 0x4b &&
      bytes[i + 2] === 0x05 &&
      bytes[i + 3] === 0x06
    ) {
      eocdOffset = i;
      break;
    }
  }

  if (eocdOffset === -1) {
    throw new Error("Invalid ZIP file: central directory record not found.");
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  let cdOffset = view.getUint32(eocdOffset + 16, true);

  const filesByName = new Map<string, File>();
  const duplicateSet = new Set<string>();
  const skippedInvalidFiles: Array<{ name: string; reason: string }> = [];
  const decoder = new TextDecoder("utf-8");

  for (let idx = 0; idx < totalEntries && cdOffset + 46 <= bytes.length; idx++) {
    if (
      bytes[cdOffset] !== 0x50 ||
      bytes[cdOffset + 1] !== 0x4b ||
      bytes[cdOffset + 2] !== 0x01 ||
      bytes[cdOffset + 3] !== 0x02
    ) {
      break;
    }

    const compressionMethod = view.getUint16(cdOffset + 10, true);
    const compressedSize = view.getUint32(cdOffset + 20, true);
    const nameLen = view.getUint16(cdOffset + 28, true);
    const extraLen = view.getUint16(cdOffset + 30, true);
    const commentLen = view.getUint16(cdOffset + 32, true);
    const localHeaderOffset = view.getUint32(cdOffset + 42, true);

    const entryPath = decoder.decode(bytes.subarray(cdOffset + 46, cdOffset + 46 + nameLen));
    cdOffset += 46 + nameLen + extraLen + commentLen;

    if (
      !entryPath ||
      entryPath.endsWith("/") ||
      entryPath.startsWith("__MACOSX/") ||
      entryPath.includes("/__MACOSX/")
    ) {
      continue;
    }

    const baseName = normalizeImageFilename(entryPath);
    if (!baseName || baseName.startsWith("._")) continue;

    if (!hasValidQuestionImageExtension(baseName)) {
      skippedInvalidFiles.push({
        name: entryPath,
        reason: "Unsupported format (only PNG, JPG, JPEG, WebP supported)",
      });
      continue;
    }

    if (filesByName.has(baseName)) {
      duplicateSet.add(baseName);
    }

    if (
      localHeaderOffset + 30 > bytes.length ||
      bytes[localHeaderOffset] !== 0x50 ||
      bytes[localHeaderOffset + 1] !== 0x4b ||
      bytes[localHeaderOffset + 2] !== 0x03 ||
      bytes[localHeaderOffset + 3] !== 0x04
    ) {
      skippedInvalidFiles.push({ name: entryPath, reason: "Corrupted ZIP local header" });
      continue;
    }

    const localNameLen = view.getUint16(localHeaderOffset + 26, true);
    const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const compressedSlice = bytes.subarray(dataStart, dataStart + compressedSize);

    let fileBytes: Uint8Array;
    try {
      if (compressionMethod === 0) {
        fileBytes = compressedSlice;
      } else if (compressionMethod === 8) {
        if (typeof DecompressionStream === "undefined") {
          throw new Error("Browser does not support deflate decompression.");
        }
        const ds = new DecompressionStream("deflate-raw");
        const outPromise = new Response(ds.readable).arrayBuffer();
        const writer = ds.writable.getWriter();
        await writer.write(new Uint8Array(compressedSlice));
        await writer.close();
        fileBytes = new Uint8Array(await outPromise);
      } else {
        skippedInvalidFiles.push({
          name: entryPath,
          reason: `Unsupported ZIP compression method (${compressionMethod})`,
        });
        continue;
      }
    } catch (err: unknown) {
      skippedInvalidFiles.push({
        name: entryPath,
        reason: err instanceof Error ? err.message : "Failed to decompress entry",
      });
      continue;
    }

    const ext = getImageExtension(baseName);
    const extractedFile = new File([new Uint8Array(fileBytes)], baseName, {
      type: getMimeFromExt(ext),
    });
    const validation = validateQuestionImageFile(extractedFile);
    if (!validation.valid) {
      skippedInvalidFiles.push({
        name: entryPath,
        reason: validation.error || "Invalid image file",
      });
      continue;
    }

    filesByName.set(baseName, extractedFile);
  }

  return {
    filesByName,
    duplicateNames: Array.from(duplicateSet),
    skippedInvalidFiles,
    totalEntries,
  };
}

/**
 * Splits a cell containing one or multiple image references (URLs or filenames separated by comma, semicolon, pipe, or newline).
 */
export function splitImageReferences(raw?: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.map((item) => String(item || "").trim()).filter(Boolean);
  }
  const str = String(raw || "").trim();
  if (!str) return [];
  return str
    .split(/[\r\n,;|]+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

/**
 * Normalizes single `imageUrl` and/or `images[]` arrays into a deduplicated ordered array without dropping legacy fields.
 */
export function normalizeQuestionImages(
  imageUrl?: string | null,
  images?: unknown
): string[] {
  const seen = new Set<string>();
  const ordered: string[] = [];

  const pushUnique = (candidate?: string | null) => {
    const trimmed = String(candidate || "").trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    ordered.push(trimmed);
  };

  if (Array.isArray(images)) {
    images.forEach((item) => pushUnique(typeof item === "string" ? item : ""));
  }
  pushUnique(imageUrl);

  return ordered;
}

export { extractExamplesAndCleanDescription, type ProblemExampleCase } from "@/lib/compiler/example-extractor";
