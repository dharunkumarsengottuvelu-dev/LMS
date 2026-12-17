"use client";

import React, { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ImagePlus, RefreshCw, Trash2, Maximize2, X, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import {
  cn,
  normalizeQuestionImages,
  resolveQuestionImageUrl,
  uploadQuestionImageFile,
  validateQuestionImageFile,
} from "@/lib/utils";

interface QuestionImagePreviewProps {
  src?: string | null;
  images?: string[] | null;
  alt?: string;
  className?: string;
  maxHeightClass?: string;
  compactHeader?: boolean;
}

export function QuestionImagePreview({
  src,
  images,
  alt = "Question diagram",
  className,
  maxHeightClass = "max-h-[340px]",
  compactHeader = false,
}: QuestionImagePreviewProps) {
  const [failedUrls, setFailedUrls] = useState<Record<string, boolean>>({});
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);

  const normalizedList = normalizeQuestionImages(src, images)
    .map((u) => resolveQuestionImageUrl(u))
    .filter((u): u is string => Boolean(u));

  if (normalizedList.length === 0) return null;

  const isMulti = normalizedList.length > 1;

  const openLightbox = (e: React.MouseEvent, targetSrc: string) => {
    e.stopPropagation();
    setLightboxSrc(targetSrc);
  };

  return (
    <>
      <div
        className={cn(
          isMulti
            ? "grid grid-cols-1 sm:grid-cols-2 gap-3"
            : "rounded-xl border border-slate-200/90 dark:border-zinc-800 bg-slate-50/70 dark:bg-zinc-900/50 overflow-hidden",
          className
        )}
      >
        {normalizedList.map((resolvedSrc, idx) => {
          const hasError = Boolean(failedUrls[resolvedSrc]);
          const cardContent = (
            <>
              <div className="flex items-center justify-between px-3 py-1.5 border-b border-slate-200/70 dark:border-zinc-800/80 bg-white/70 dark:bg-zinc-900/80">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-zinc-400">
                  {isMulti
                    ? `Reference Figure ${idx + 1}`
                    : compactHeader
                    ? "Option Figure"
                    : "Reference Figure"}
                </span>
                {!hasError && (
                  <span
                    role="button"
                    tabIndex={0}
                    onClick={(e) => openLightbox(e, resolvedSrc)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        e.stopPropagation();
                        setLightboxSrc(resolvedSrc);
                      }
                    }}
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-600 dark:text-zinc-300 hover:text-blue-600 dark:hover:text-blue-400 transition-colors cursor-pointer"
                    title="View full-size figure"
                  >
                    <Maximize2 className="h-3 w-3" />
                    <span>Expand</span>
                  </span>
                )}
              </div>

              <div className="p-2.5 sm:p-3 flex items-center justify-center bg-white dark:bg-zinc-950/60">
                {hasError ? (
                  <p className="text-xs text-slate-500 dark:text-zinc-400 py-3 text-center">
                    Unable to load image. Please verify the image source.
                  </p>
                ) : (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={resolvedSrc}
                    alt={isMulti ? `${alt} ${idx + 1}` : alt}
                    loading="lazy"
                    decoding="async"
                    onClick={(e) => openLightbox(e, resolvedSrc)}
                    onError={() =>
                      setFailedUrls((prev) => ({ ...prev, [resolvedSrc]: true }))
                    }
                    className={cn(
                      "max-w-full w-auto h-auto object-contain rounded-lg cursor-zoom-in select-none",
                      maxHeightClass
                    )}
                  />
                )}
              </div>
            </>
          );

          if (!isMulti) {
            return (
              <React.Fragment key={`${resolvedSrc}_${idx}`}>
                {cardContent}
              </React.Fragment>
            );
          }

          return (
            <div
              key={`${resolvedSrc}_${idx}`}
              className="rounded-xl border border-slate-200/90 dark:border-zinc-800 bg-slate-50/70 dark:bg-zinc-900/50 overflow-hidden"
            >
              {cardContent}
            </div>
          );
        })}
      </div>

      {lightboxSrc &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-xs flex items-center justify-center p-4"
            onClick={(e) => {
              e.stopPropagation();
              setLightboxSrc(null);
            }}
            role="dialog"
            aria-modal="true"
            aria-label="Expanded figure"
          >
            <div
              className="relative max-w-4xl w-full bg-white dark:bg-zinc-950 border border-slate-200 dark:border-zinc-800 rounded-2xl shadow-2xl overflow-hidden"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between px-4 py-2.5 border-b border-slate-200 dark:border-zinc-800">
                <span className="text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-zinc-300">
                  Reference Figure
                </span>
                <button
                  type="button"
                  onClick={() => setLightboxSrc(null)}
                  className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-zinc-800 transition-colors cursor-pointer"
                  aria-label="Close figure"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="p-4 flex items-center justify-center bg-slate-50 dark:bg-zinc-900/50 max-h-[82vh] overflow-auto">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={lightboxSrc}
                  alt={alt}
                  className="max-w-full max-h-[74vh] w-auto h-auto object-contain rounded-lg"
                />
              </div>
            </div>
          </div>,
          document.body
        )}
    </>
  );
}

interface QuestionImageUploaderProps {
  imageUrl?: string | null;
  onChange: (nextUrl: string | undefined) => void;
  label?: string;
  compact?: boolean;
  optionMode?: boolean;
}

export function QuestionImageUploader({
  imageUrl,
  onChange,
  label = "Question Diagram / Image (Optional)",
  compact = false,
  optionMode = false,
}: QuestionImageUploaderProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const { toast } = useToast();

  const resolvedSrc = resolveQuestionImageUrl(imageUrl);

  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    const validation = validateQuestionImageFile(file);
    if (!validation.valid) {
      const msg = validation.error || "Invalid image file.";
      setErrorMsg(msg);
      toast({ title: "Invalid Image", description: msg, variant: "destructive" });
      return;
    }

    setErrorMsg(null);
    setIsUploading(true);
    try {
      const uploadedUrl = await uploadQuestionImageFile(file);
      onChange(uploadedUrl);
      toast({
        title: "Image Uploaded",
        description: optionMode ? "Option diagram attached." : "Diagram attached to question.",
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to upload image.";
      setErrorMsg(msg);
      toast({ title: "Upload Failed", description: msg, variant: "destructive" });
    } finally {
      setIsUploading(false);
    }
  };

  if (optionMode) {
    return (
      <div className="space-y-1.5">
        <input
          ref={inputRef}
          type="file"
          accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp"
          onChange={handleFileSelect}
          className="hidden"
        />

        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={isUploading}
            onClick={() => inputRef.current?.click()}
            className="h-7 px-2 text-[11px] font-semibold rounded-lg border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-slate-600 dark:text-zinc-300 hover:border-blue-400 hover:text-blue-600 gap-1 cursor-pointer"
          >
            {resolvedSrc ? (
              <>
                <RefreshCw className={cn("h-3 w-3", isUploading && "animate-spin")} />
                <span>{isUploading ? "Uploading..." : "Replace Image"}</span>
              </>
            ) : (
              <>
                <ImagePlus className="h-3 w-3" />
                <span>{isUploading ? "Uploading..." : "Add Image"}</span>
              </>
            )}
          </Button>

          {resolvedSrc && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={isUploading}
              onClick={() => {
                setErrorMsg(null);
                onChange(undefined);
              }}
              className="h-7 px-2 text-[11px] font-semibold text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 gap-1 cursor-pointer"
            >
              <Trash2 className="h-3 w-3" />
              <span>Remove</span>
            </Button>
          )}
        </div>

        {errorMsg && (
          <p className="text-[11px] font-medium text-red-600 dark:text-red-400">
            {errorMsg}
          </p>
        )}

        {resolvedSrc && (
          <QuestionImagePreview
            src={resolvedSrc}
            compactHeader
            maxHeightClass="max-h-[140px]"
          />
        )}
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-600 dark:text-zinc-400">
          {label}
        </span>

        <input
          ref={inputRef}
          type="file"
          accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp"
          onChange={handleFileSelect}
          className="hidden"
        />

        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={isUploading}
            onClick={() => inputRef.current?.click()}
            className="h-7 px-2.5 text-[11px] font-semibold rounded-lg border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-slate-700 dark:text-zinc-200 hover:border-blue-400 hover:text-blue-600 gap-1.5 cursor-pointer"
          >
            {resolvedSrc ? (
              <>
                <RefreshCw className={cn("h-3 w-3", isUploading && "animate-spin")} />
                <span>{isUploading ? "Uploading..." : "Replace Image"}</span>
              </>
            ) : (
              <>
                <ImagePlus className="h-3.5 w-3.5" />
                <span>{isUploading ? "Uploading..." : "Upload Image"}</span>
              </>
            )}
          </Button>

          {resolvedSrc && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isUploading}
              onClick={() => {
                setErrorMsg(null);
                onChange(undefined);
              }}
              className="h-7 px-2 text-[11px] font-semibold rounded-lg border-slate-200 dark:border-zinc-700 text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 hover:border-red-300 gap-1 cursor-pointer"
            >
              <Trash2 className="h-3 w-3" />
              <span>Remove</span>
            </Button>
          )}
        </div>
      </div>

      {!resolvedSrc && !errorMsg && (
        <p className="text-[11px] text-slate-500 dark:text-zinc-500">
          Supports PNG, JPG, JPEG, WebP up to 5 MB for diagrams, charts, or reasoning figures.
        </p>
      )}

      {errorMsg && (
        <p className="text-[11px] font-medium text-red-600 dark:text-red-400">
          {errorMsg}
        </p>
      )}

      {resolvedSrc && (
        <QuestionImagePreview
          src={resolvedSrc}
          maxHeightClass={compact ? "max-h-[180px]" : "max-h-[240px]"}
        />
      )}
    </div>
  );
}

interface QuestionMultiImageUploaderProps {
  imageUrl?: string | null;
  images?: string[] | null;
  onChange: (nextImages: string[]) => void;
  label?: string;
  compact?: boolean;
}

export function QuestionMultiImageUploader({
  imageUrl,
  images,
  onChange,
  label = "Question Diagrams / Images (Optional · Multiple Supported)",
  compact = false,
}: QuestionMultiImageUploaderProps) {
  const addInputRef = useRef<HTMLInputElement | null>(null);
  const replaceInputRef = useRef<HTMLInputElement | null>(null);
  const [replaceIndex, setReplaceIndex] = useState<number | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const { toast } = useToast();

  const currentList = normalizeQuestionImages(imageUrl, images);

  const handleAddFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    e.target.value = "";
    if (files.length === 0) return;

    setErrorMsg(null);
    setIsUploading(true);
    const uploaded: string[] = [];
    const errors: string[] = [];

    for (const file of files) {
      const validation = validateQuestionImageFile(file);
      if (!validation.valid) {
        errors.push(`${file.name}: ${validation.error || "Invalid image"}`);
        continue;
      }
      try {
        const url = await uploadQuestionImageFile(file);
        uploaded.push(url);
      } catch (err: unknown) {
        errors.push(
          `${file.name}: ${err instanceof Error ? err.message : "Upload failed"}`
        );
      }
    }

    setIsUploading(false);

    if (uploaded.length > 0) {
      const merged = normalizeQuestionImages(undefined, [...currentList, ...uploaded]);
      onChange(merged);
      toast({
        title: uploaded.length === 1 ? "Image Uploaded" : `${uploaded.length} Images Uploaded`,
        description: "Attached diagram(s) to the question.",
      });
    }

    if (errors.length > 0) {
      const msg = errors.join(" | ");
      setErrorMsg(msg);
      toast({ title: "Some Images Failed", description: msg, variant: "destructive" });
    }
  };

  const handleReplaceFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    const targetIdx = replaceIndex;
    e.target.value = "";
    setReplaceIndex(null);
    if (!file || targetIdx === null) return;

    const validation = validateQuestionImageFile(file);
    if (!validation.valid) {
      const msg = validation.error || "Invalid image file.";
      setErrorMsg(msg);
      toast({ title: "Invalid Image", description: msg, variant: "destructive" });
      return;
    }

    setErrorMsg(null);
    setIsUploading(true);
    try {
      const url = await uploadQuestionImageFile(file);
      const next = currentList.map((item, idx) => (idx === targetIdx ? url : item));
      onChange(next);
      toast({ title: "Image Replaced", description: `Updated Figure ${targetIdx + 1}.` });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to replace image.";
      setErrorMsg(msg);
      toast({ title: "Replace Failed", description: msg, variant: "destructive" });
    } finally {
      setIsUploading(false);
    }
  };

  const handleRemove = (idx: number) => {
    setErrorMsg(null);
    const next = currentList.filter((_, i) => i !== idx);
    onChange(next);
  };

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-600 dark:text-zinc-400">
          {label}
        </span>

        <input
          ref={addInputRef}
          type="file"
          multiple
          accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp"
          onChange={handleAddFiles}
          className="hidden"
        />
        <input
          ref={replaceInputRef}
          type="file"
          accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp"
          onChange={handleReplaceFile}
          className="hidden"
        />

        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={isUploading}
          onClick={() => addInputRef.current?.click()}
          className="h-7 px-2.5 text-[11px] font-semibold rounded-lg border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-slate-700 dark:text-zinc-200 hover:border-blue-400 hover:text-blue-600 gap-1.5 cursor-pointer"
        >
          {currentList.length > 0 ? (
            <>
              <Plus className="h-3.5 w-3.5" />
              <span>{isUploading ? "Uploading..." : "Add Diagram"}</span>
            </>
          ) : (
            <>
              <ImagePlus className="h-3.5 w-3.5" />
              <span>{isUploading ? "Uploading..." : "Upload Image(s)"}</span>
            </>
          )}
        </Button>
      </div>

      {currentList.length === 0 && !errorMsg && (
        <p className="text-[11px] text-slate-500 dark:text-zinc-500">
          Supports multiple PNG, JPG, JPEG, WebP files up to 5 MB each. Text-only, image-only, and combined questions are supported.
        </p>
      )}

      {errorMsg && (
        <p className="text-[11px] font-medium text-red-600 dark:text-red-400">
          {errorMsg}
        </p>
      )}

      {currentList.length > 0 && (
        <div
          className={cn(
            currentList.length > 1 ? "grid grid-cols-1 sm:grid-cols-2 gap-2.5" : "space-y-2"
          )}
        >
          {currentList.map((url, idx) => (
            <div
              key={`${url}_${idx}`}
              className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950/60 overflow-hidden"
            >
              <div className="flex items-center justify-between px-2.5 py-1.5 border-b border-slate-100 dark:border-zinc-800 bg-slate-50/70 dark:bg-zinc-900/70">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-zinc-400">
                  Figure {idx + 1}
                </span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={isUploading}
                    onClick={() => {
                      setReplaceIndex(idx);
                      replaceInputRef.current?.click();
                    }}
                    className="inline-flex items-center gap-1 text-[10px] font-semibold text-slate-600 dark:text-zinc-300 hover:text-blue-600 px-1.5 py-0.5 rounded hover:bg-slate-100 dark:hover:bg-zinc-800 cursor-pointer"
                  >
                    <RefreshCw className="h-2.5 w-2.5" />
                    <span>Replace</span>
                  </button>
                  <button
                    type="button"
                    disabled={isUploading}
                    onClick={() => handleRemove(idx)}
                    className="inline-flex items-center gap-1 text-[10px] font-semibold text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 px-1.5 py-0.5 rounded cursor-pointer"
                  >
                    <Trash2 className="h-2.5 w-2.5" />
                    <span>Remove</span>
                  </button>
                </div>
              </div>
              <div className="p-2 flex items-center justify-center">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={resolveQuestionImageUrl(url)}
                  alt={`Figure ${idx + 1}`}
                  className={cn(
                    "max-w-full w-auto h-auto object-contain rounded-lg",
                    compact ? "max-h-[160px]" : "max-h-[210px]"
                  )}
                />
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
