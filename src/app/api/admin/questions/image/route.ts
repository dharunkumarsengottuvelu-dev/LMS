import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "crypto";
import { authenticateAdminSession } from "@/app/api/admin/_auth";
import {
  QUESTION_IMAGE_ALLOWED_MIME_TYPES,
  QUESTION_IMAGE_MAX_BYTES,
  getErrorMessage,
  getImageExtension,
  resolveQuestionImageUrl,
  validateQuestionImageFile,
} from "@/lib/utils";

const BUCKET_NAME = "question-images";
let bucketVerified = false;

function detectImageSignature(buffer: Buffer): "png" | "jpeg" | "webp" | null {
  if (buffer.length < 12) return null;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47
  ) {
    return "png";
  }
  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return "jpeg";
  }
  // WebP: RIFF....WEBP
  if (
    buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
    buffer.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "webp";
  }
  return null;
}

async function ensureQuestionImagesBucket(adminClient: any) {
  if (bucketVerified) return;
  const { data: existing, error: getErr } = await adminClient.storage.getBucket(BUCKET_NAME);
  if (existing && !getErr) {
    bucketVerified = true;
    return;
  }
  const { error: createErr } = await adminClient.storage.createBucket(BUCKET_NAME, {
    public: true,
    fileSizeLimit: QUESTION_IMAGE_MAX_BYTES,
    allowedMimeTypes: ["image/png", "image/jpeg", "image/webp"],
  });
  if (createErr && !String(createErr.message || "").toLowerCase().includes("already exists")) {
    throw new Error(`Storage bucket initialization failed: ${createErr.message}`);
  }
  bucketVerified = true;
}

async function uploadSingleFile(adminClient: any, file: File) {
  const metaCheck = validateQuestionImageFile({
    name: file.name,
    type: file.type,
    size: file.size,
  });
  if (!metaCheck.valid) {
    throw new Error(metaCheck.error || "Invalid image file.");
  }

  const arrayBuffer = await file.arrayBuffer();
  const buffer = Buffer.from(arrayBuffer);
  if (buffer.length === 0 || buffer.length > QUESTION_IMAGE_MAX_BYTES) {
    throw new Error("Image size must be between 1 byte and 5 MB.");
  }

  const detected = detectImageSignature(buffer);
  if (!detected) {
    throw new Error(
      `Invalid or corrupted image binary for "${file.name}". Only PNG, JPG/JPEG, and WebP images are supported.`
    );
  }

  const ext = getImageExtension(file.name) || (detected === "jpeg" ? "jpg" : detected);
  const contentType =
    detected === "png"
      ? "image/png"
      : detected === "webp"
      ? "image/webp"
      : "image/jpeg";

  if (
    file.type &&
    !(QUESTION_IMAGE_ALLOWED_MIME_TYPES as readonly string[]).includes(file.type.toLowerCase())
  ) {
    throw new Error(`Unsupported MIME type "${file.type}" for "${file.name}".`);
  }

  const objectPath = `questions/${Date.now()}-${randomUUID().slice(0, 8)}.${ext}`;
  const { error: uploadErr } = await adminClient.storage
    .from(BUCKET_NAME)
    .upload(objectPath, buffer, {
      contentType,
      cacheControl: "31536000",
      upsert: false,
    });

  if (uploadErr) {
    throw new Error(`Storage upload error for "${file.name}": ${uploadErr.message}`);
  }

  const { data: pubData } = adminClient.storage
    .from(BUCKET_NAME)
    .getPublicUrl(objectPath);

  const publicUrl = pubData?.publicUrl;
  if (!publicUrl) {
    throw new Error("Uploaded image did not produce a public URL.");
  }

  return {
    filename: file.name,
    url: publicUrl,
    proxyUrl: resolveQuestionImageUrl(publicUrl) || publicUrl,
    size: buffer.length,
    contentType,
  };
}

export async function POST(request: NextRequest) {
  try {
    const { errorResponse, adminClient } = await authenticateAdminSession([
      "super_admin",
      "admin",
      "trainer",
    ]);
    if (errorResponse || !adminClient) return errorResponse;

    const formData = await request.formData();
    const singleFile = formData.get("file");
    const multiFiles = formData.getAll("files");

    await ensureQuestionImagesBucket(adminClient);

    if (singleFile instanceof File) {
      const result = await uploadSingleFile(adminClient, singleFile);
      return NextResponse.json(result, { status: 200 });
    }

    const fileList = multiFiles.filter((f): f is File => f instanceof File);
    if (fileList.length === 0) {
      return NextResponse.json(
        { error: "No image file provided. Upload PNG, JPG, JPEG, or WebP images." },
        { status: 400 }
      );
    }

    const uploads: Array<{
      filename: string;
      url: string;
      proxyUrl: string;
      size: number;
      contentType: string;
    }> = [];
    const errors: Array<{ filename: string; error: string }> = [];

    for (const f of fileList) {
      try {
        const res = await uploadSingleFile(adminClient, f);
        uploads.push(res);
      } catch (err: any) {
        errors.push({ filename: f.name, error: getErrorMessage(err) });
      }
    }

    return NextResponse.json({ uploads, errors }, { status: 200 });
  } catch (err: any) {
    return NextResponse.json({ error: getErrorMessage(err) }, { status: 400 });
  }
}
