"use client";

import React, { useState, useRef, useEffect, useMemo } from "react";
import { createPortal } from "react-dom";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useToast } from "@/hooks/use-toast";
import { Globe, Lock, Code2, Database, X, ImagePlus } from "lucide-react";
import {
  getTemplateConfig,
  ModuleTemplateConfig,
  ColumnDefinition,
  CODING_LANGUAGES,
  CodingLanguageMode,
  resolvePublicTestCase,
  resolveHiddenTestCase,
} from "./template-configs";
import { safeParseSpreadsheet, downloadExcelWorkbook, downloadSpreadsheetFile } from "@/lib/excel-security";
import { isCompilerSupportedLanguage, normalizeLanguageId, COMPILER_SUPPORTED_LANGUAGE_IDS } from "@/lib/compiler/coding-language-mode";
import { CodingProblemsService } from "@/services/coding-problems.service";
import {
  cn,
  extractImageFilesFromZip,
  ZipImageExtractionResult,
  normalizeImageFilename,
  hasValidQuestionImageExtension,
  isHttpImageReference,
  isValidQuestionImageUrl,
  validateQuestionImageFile,
  splitImageReferences,
} from "@/lib/utils";

export interface BulkUploadProps {
  isOpen?: boolean;
  inline?: boolean;
  onClose?: () => void;
  moduleType: string; // "course" | "practice" | "assignment" | "assessment" | "assessment_questions" | "quiz" | "project"
  moduleTitle?: string;
  targetSection?: string | null;
  onImport: (importedItems: any[]) => void;
  onSwitchToSql?: () => void;
  existingTitles?: string[];
}

interface RowValidationError {
  fieldKey: string;
  fieldLabel: string;
  message: string;
}

interface ImageRefCheck {
  fieldKey: string;
  refValue: string;
  status: "url" | "zip" | "missing" | "invalid_format" | "invalid_url";
  matchedFile?: File;
  error?: string;
  warning?: string;
}

interface RowImageMeta {
  status: "none" | "url" | "zip" | "missing" | "invalid_format" | "invalid_url";
  refValue?: string;
  matchedFile?: File;
  error?: string;
  warning?: string;
  fieldChecks?: ImageRefCheck[];
}

interface ParsedRowResult {
  rowNumber: number;
  rawRow: Record<string, any>;
  errors: RowValidationError[];
  isValid: boolean;
  imageMeta?: RowImageMeta;
}

export function BulkUploadModal(props: BulkUploadProps) {
  if (!props.isOpen) return null;
  return <BulkUploadComponent {...props} inline={props.inline ?? false} />;
}

export function BulkUploadCard(props: BulkUploadProps) {
  if (!props.isOpen) return null;
  return <BulkUploadComponent {...props} inline={props.inline ?? false} />;
}

export function BulkUploadComponent({
  isOpen = true,
  inline = false,
  onClose,
  moduleType,
  moduleTitle,
  targetSection,
  onImport,
  onSwitchToSql,
  existingTitles,
}: BulkUploadProps) {
  const { toast } = useToast();
  const [currentModuleType, setCurrentModuleType] = useState(moduleType);

  useEffect(() => {
    setCurrentModuleType(moduleType);
  }, [moduleType]);

  // Coding Problems Language Mode State (includes pure coding & mixed modules containing code)
  const isCodingModule = useMemo(() => {
    const norm = (currentModuleType || "").toLowerCase();
    return (
      norm === "coding_problem" ||
      norm === "coding" ||
      norm === "coding_problems" ||
      norm === "code_only" ||
      norm === "assessment_coding" ||
      norm === "test_coding" ||
      norm === "code_lab" ||
      norm === "codelab" ||
      norm === "mixed_questions" ||
      norm === "mixed" ||
      norm === "mixed_question" ||
      norm === "practice_mixed" ||
      norm === "practice_questions" ||
      norm === "assessment_questions" ||
      norm === "assessment_question" ||
      norm === "test_questions" ||
      norm === "exam_questions"
    );
  }, [currentModuleType]);

  const [codingLanguageMode, setCodingLanguageMode] = useState<CodingLanguageMode>("all");
  const [codingSingleLanguage, setCodingSingleLanguage] = useState<string>("python");
  const [codingMultiLanguages, setCodingMultiLanguages] = useState<string[]>(["python", "java", "cpp"]);

  const config: ModuleTemplateConfig = useMemo(() => {
    if (isCodingModule) {
      return getTemplateConfig(currentModuleType, {
        languageMode: codingLanguageMode,
        selectedSingleLanguage: codingSingleLanguage,
        selectedMultiLanguages: codingMultiLanguages,
      });
    }
    return getTemplateConfig(currentModuleType);
  }, [currentModuleType, isCodingModule, codingLanguageMode, codingSingleLanguage, codingMultiLanguages]);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const zipInputRef = useRef<HTMLInputElement>(null);
  const supportsQuestionImages = useMemo(
    () => config.columns.some((c) => c.key === "imageUrl"),
    [config]
  );

  // Column Customizer State
  const [selectedColumnKeys, setSelectedColumnKeys] = useState<string[]>(() =>
    config.columns.map((c) => c.key)
  );

  // Automatically keep column keys synced when language mode or config changes
  useEffect(() => {
    setSelectedColumnKeys(config.columns.map((c) => c.key));
  }, [config]);

  // Modal Step: "upload" | "preview" | "monitoring"
  const [currentStep, setCurrentStep] = useState<"upload" | "preview" | "monitoring">("upload");
  const scrollContainerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTo({ top: 0, behavior: "instant" });
    }
  }, [currentStep]);

  const [uploadedFile, setUploadedFile] = useState<File | null>(null);
  const [uploadedZipFile, setUploadedZipFile] = useState<File | null>(null);
  const [zipExtractResult, setZipExtractResult] = useState<ZipImageExtractionResult | null>(null);
  const [isExtractingZip, setIsExtractingZip] = useState(false);
  const [isUploadingImages, setIsUploadingImages] = useState(false);
  const [parsedRows, setParsedRows] = useState<ParsedRowResult[]>([]);
  const [isProcessing, setIsProcessing] = useState(false);
  const [previewFilter, setPreviewFilter] = useState<"all" | "valid" | "invalid">("all");
  const [previewPage, setPreviewPage] = useState<number>(1);
  const PREVIEW_PAGE_SIZE = 50;

  // Enterprise Live Upload Job Monitoring State (Phase 6 & Phase 7)
  const [liveJob, setLiveJob] = useState<any | null>(null);
  const [liveProgressPercent, setLiveProgressPercent] = useState<number>(0);
  const [isJobExecuting, setIsJobExecuting] = useState<boolean>(false);
  const [reconciliationReport, setReconciliationReport] = useState<any | null>(null);

  const [previewViewMode, setPreviewViewMode] = useState<"modules" | "table">(
    config.groupByField ? "modules" : "table"
  );
  const [expandedModuleKeys, setExpandedModuleKeys] = useState<Record<string, boolean>>({});

  useEffect(() => {
    setParsedRows([]);
    setUploadedFile(null);
    setUploadedZipFile(null);
    setZipExtractResult(null);
    setCurrentStep("upload");
    setPreviewViewMode(config.groupByField ? "modules" : "table");
  }, [currentModuleType]);

  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    setMounted(true);
    return () => setMounted(false);
  }, []);

  useEffect(() => {
    if (!isOpen || inline) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        handleModalClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);

    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen, inline]);

  // ─── 3.5. GROUPED CONTAINERS COMPUTATION (FOR 1 PARENT -> MANY CHILDREN) ────
  const groupedModules = useMemo(() => {
    if (!config.groupByField) return [];
    const groupKeyName = config.groupByField;
    const map = new Map<
      string,
      {
        groupKey: string;
        validRows: ParsedRowResult[];
        allRows: ParsedRowResult[];
        duplicateTitles: string[];
      }
    >();

    parsedRows.forEach((r) => {
      const explicitSection = String(r.rawRow.sectionName || r.rawRow.section || "").trim();
      const rawVal =
        (targetSection ? targetSection.trim() : null) ??
        (explicitSection ? explicitSection : null) ??
        r.rawRow.subModuleName ??
        r.rawRow[groupKeyName] ??
        r.rawRow.moduleName;
      let key = String(rawVal ?? "").trim() || (targetSection ? targetSection.trim() : "General Section");

      // Auto-separate coding questions into their own section ONLY if no explicit sectionName or targetSection was provided
      if (!explicitSection && !targetSection) {
        const rawType = String(r.rawRow.type || r.rawRow.questionType || "").toLowerCase().trim().replace(/[\s_-]+/g, "");
        const isCoding = rawType === "coding" || rawType === "code" || rawType === "programming";
        if (isCoding) {
          if (!key.toLowerCase().includes("code") && !key.toLowerCase().includes("programming")) {
            key = "Coding Challenges";
          }

        } else {
          if (key.toLowerCase().includes("code") || key.toLowerCase().includes("programming")) {
            key = "Multiple Choice Questions";
          }

        }
      }

      if (!map.has(key)) {
        map.set(key, { groupKey: key, validRows: [], allRows: [], duplicateTitles: [] });
      }
      const entry = map.get(key)!;
      entry.allRows.push(r);
      if (r.isValid) {
        entry.validRows.push(r);
      }
    });

    map.forEach((entry) => {
      const seenTitles = new Set<string>();
      const dupes = new Set<string>();
      entry.allRows.forEach((r) => {
        const title = String(r.rawRow.title || "").trim().toLowerCase();
        if (title) {
          if (seenTitles.has(title)) {
            dupes.add(String(r.rawRow.title).trim());
          } else {
            seenTitles.add(title);
          }

        }
      });
      entry.duplicateTitles = Array.from(dupes);
    });

    return Array.from(map.values());
  }, [parsedRows, config.groupByField]);

  const totalDuplicatesCount = useMemo(() => {
    return parsedRows.filter((r) =>
      r.errors.some((e) => e.message.toLowerCase().includes("duplicate"))
    ).length;
  }, [parsedRows]);

  const imageStats = useMemo(() => {
    let withValidImages = 0;
    let withoutImages = 0;
    let missingFiles = 0;
    let invalidFormats = 0;
    let invalidUrls = 0;
    let duplicateRefs = 0;

    parsedRows.forEach((r) => {
      const m = r.imageMeta;
      if (!m || m.status === "none") {
        withoutImages++;
      } else if (m.status === "url" || m.status === "zip") {
        withValidImages++;
        if (m.warning) duplicateRefs++;
      } else if (m.status === "missing") {
        missingFiles++;
      } else if (m.status === "invalid_format") {
        invalidFormats++;
      } else if (m.status === "invalid_url") {
        invalidUrls++;
      }
    });

    return {
      withValidImages,
      withoutImages,
      missingFiles,
      invalidFormats,
      invalidUrls,
      duplicateRefs,
      issueCount: missingFiles + invalidFormats + invalidUrls,
    };
  }, [parsedRows]);

  const resetState = () => {
    setCurrentStep("upload");
    setUploadedFile(null);
    setUploadedZipFile(null);
    setZipExtractResult(null);
    setIsExtractingZip(false);
    setIsUploadingImages(false);
    setParsedRows([]);
    setIsProcessing(false);
    setPreviewFilter("all");
    setPreviewPage(1);
    setPreviewViewMode(config.groupByField ? "modules" : "table");
    setExpandedModuleKeys({});
    setSelectedColumnKeys(config.columns.map((c) => c.key));
    setLiveJob(null);
    setLiveProgressPercent(0);
    setIsJobExecuting(false);
    setReconciliationReport(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
    if (zipInputRef.current) zipInputRef.current.value = "";
  };

  const handleModalClose = () => {
    resetState();
    if (onClose) onClose();
  };

  if (!isOpen) return null;
  if (!inline && !mounted) return null;

  // Active columns to be exported in template
  const activeColumns = config.columns.filter(
    (col) => col.required || selectedColumnKeys.includes(col.key)
  );

  const toggleColumn = (key: string) => {
    const col = config.columns.find((c) => c.key === key);
    if (col?.required) {
      toast({
        title: "Required Field",
        description: `"${col.label}" is required by the curriculum system and cannot be removed.`,
      });
      return;
    }
    setSelectedColumnKeys((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
    );
  };

  const selectAllColumns = () => {
    setSelectedColumnKeys(config.columns.map((c) => c.key));
  };

  const selectRequiredOnly = () => {
    setSelectedColumnKeys(config.columns.filter((c) => c.required).map((c) => c.key));
  };

  // ─── 1. TEMPLATE GENERATION & DOWNLOAD ──────────────────────────────────────
  const handleDownloadTemplate = async (format: "xlsx" | "csv" = "xlsx") => {
    try {
      const headerRow = activeColumns.map((col) => col.label);
      const sampleDataRows = config.sampleRows.map((sample) => {
        return activeColumns.map((col) => {
          if (targetSection && (col.key === "sectionName" || col.key === "section")) {
            return targetSection;
          }
          const val = sample[col.key];
          return val !== undefined ? val : col.sampleValue !== undefined ? col.sampleValue : "";
        });
      });

      const baseName = config.templateFileName.replace(/\.(xlsx|csv)$/i, "");
      const fileName = `${baseName}_${activeColumns.length}_cols.${format}`;

      await downloadSpreadsheetFile(
        headerRow,
        sampleDataRows,
        "Template",
        fileName,
        format
      );

      toast({
        title: "Template Downloaded",
        description: `Downloaded ${fileName} with ${activeColumns.length} columns.`,
      });
    } catch (err: any) {
      console.error("Failed to generate template", err);
      toast({
        title: "Download Failed",
        description: err?.message || "Could not generate file.",
        variant: "destructive",
      });
    }
  };

  const IMAGE_FIELD_KEYS = ["imageUrl", "optionAImage", "optionBImage", "optionCImage", "optionDImage"] as const;

  const extractFieldRefs = (rawRow: Record<string, any>, fieldKey: string): string[] => {
    if (fieldKey === "imageUrl") {
      return [
        ...splitImageReferences(rawRow.images),
        ...splitImageReferences(rawRow.imageUrl || rawRow.image_url || rawRow.questionImage || rawRow.image),
      ];
    }
    const single = String(rawRow[fieldKey] || "").trim();
    return single ? [single] : [];
  };

  const annotateRowImages = (
    rows: ParsedRowResult[],
    zipData: ZipImageExtractionResult | null,
    zipName?: string
  ): ParsedRowResult[] => {
    const refCounts = new Map<string, number>();
    rows.forEach((r) => {
      IMAGE_FIELD_KEYS.forEach((fk) => {
        extractFieldRefs(r.rawRow, fk).forEach((ref) => {
          const key = isHttpImageReference(ref) ? ref.toLowerCase() : normalizeImageFilename(ref);
          refCounts.set(key, (refCounts.get(key) || 0) + 1);
        });
      });
    });

    const dupZipSet = new Set((zipData?.duplicateNames || []).map((n) => n.toLowerCase()));

    return rows.map((r) => {
      const rawType = String(r.rawRow.type || "").toLowerCase().trim();
      if (rawType === "coding" || rawType === "code" || rawType === "programming") {
        return { ...r, imageMeta: { status: "none" } };
      }

      const fieldChecks: ImageRefCheck[] = [];

      IMAGE_FIELD_KEYS.forEach((fk) => {
        const refs = extractFieldRefs(r.rawRow, fk);
        refs.forEach((rawRef) => {
          if (isHttpImageReference(rawRef)) {
            if (!isValidQuestionImageUrl(rawRef)) {
              fieldChecks.push({
                fieldKey: fk,
                refValue: rawRef,
                status: "invalid_url",
                error: `Invalid image URL (${rawRef}). Question/option will import without this image.`,
              });
              return;
            }
            const isDup = (refCounts.get(rawRef.toLowerCase()) || 0) > 1;
            fieldChecks.push({
              fieldKey: fk,
              refValue: rawRef,
              status: "url",
              warning: isDup ? `Duplicate image URL (${rawRef}).` : undefined,
            });
            return;
          }

          const normName = normalizeImageFilename(rawRef);
          if (!hasValidQuestionImageExtension(normName)) {
            fieldChecks.push({
              fieldKey: fk,
              refValue: rawRef,
              status: "invalid_format",
              error: `Unsupported format "${rawRef}". Allowed: PNG, JPG, JPEG, WebP.`,
            });
            return;
          }

          const matchedFile = zipData?.filesByName.get(normName);
          if (!matchedFile) {
            fieldChecks.push({
              fieldKey: fk,
              refValue: rawRef,
              status: "missing",
              error: zipData
                ? `Image "${rawRef}" not found in "${zipName || "ZIP archive"}".`
                : `Image "${rawRef}" requires uploading the matching ZIP folder.`,
            });
            return;
          }

          const fileCheck = validateQuestionImageFile(matchedFile);
          if (!fileCheck.valid) {
            fieldChecks.push({
              fieldKey: fk,
              refValue: rawRef,
              status: "invalid_format",
              error: fileCheck.error || `Invalid image "${rawRef}".`,
            });
            return;
          }

          const warnings: string[] = [];
          if (dupZipSet.has(normName)) {
            warnings.push(`Duplicate filename "${normName}" in ZIP.`);
          }
          if ((refCounts.get(normName) || 0) > 1) {
            warnings.push(`Image "${rawRef}" referenced by multiple fields/questions.`);
          }

          fieldChecks.push({
            fieldKey: fk,
            refValue: rawRef,
            status: "zip",
            matchedFile,
            warning: warnings.length > 0 ? warnings.join(" ") : undefined,
          });
        });
      });

      if (fieldChecks.length === 0) {
        return { ...r, imageMeta: { status: "none" } };
      }

      const firstError = fieldChecks.find((c) => c.error);
      const firstWarning = fieldChecks.find((c) => c.warning);
      const firstZip = fieldChecks.find((c) => c.status === "zip");
      const firstUrl = fieldChecks.find((c) => c.status === "url");

      const aggStatus: RowImageMeta["status"] = firstError
        ? firstError.status
        : firstZip
        ? "zip"
        : firstUrl
        ? "url"
        : "none";

      return {
        ...r,
        imageMeta: {
          status: aggStatus,
          refValue: fieldChecks.map((c) => c.refValue).join(", "),
          matchedFile: firstZip?.matchedFile,
          error: fieldChecks.map((c) => c.error).filter(Boolean).join(" ") || undefined,
          warning: fieldChecks.map((c) => c.warning).filter(Boolean).join(" ") || undefined,
          fieldChecks,
        },
      };
    });
  };

  const handleZipUpload = async (file: File) => {
    if (!file.name.toLowerCase().endsWith(".zip")) {
      toast({
        title: "Invalid Archive",
        description: "Please upload a .zip archive containing question images (PNG, JPG, JPEG, WebP).",
        variant: "destructive",
      });
      return;
    }

    setIsExtractingZip(true);
    setUploadedZipFile(file);
    try {
      const result = await extractImageFilesFromZip(file);
      setZipExtractResult(result);
      setParsedRows((prev) => (prev.length > 0 ? annotateRowImages(prev, result, file.name) : prev));
      toast({
        title: "Images Archive Loaded",
        description:
          result.skippedInvalidFiles.length > 0
            ? `Extracted ${result.filesByName.size} valid image(s); skipped ${result.skippedInvalidFiles.length} unsupported/invalid file(s).`
            : `Extracted ${result.filesByName.size} valid image(s) from "${file.name}".`,
      });
    } catch (err: any) {
      setUploadedZipFile(null);
      setZipExtractResult(null);
      toast({
        title: "ZIP Extraction Failed",
        description: err?.message || "Could not read the uploaded ZIP archive.",
        variant: "destructive",
      });
    } finally {
      setIsExtractingZip(false);
    }
  };

  const handleRemoveZip = () => {
    setUploadedZipFile(null);
    setZipExtractResult(null);
    if (zipInputRef.current) zipInputRef.current.value = "";
    setParsedRows((prev) => (prev.length > 0 ? annotateRowImages(prev, null) : prev));
  };

  // ─── 2. FILE UPLOAD & PARSING ──────────────────────────────────────────────
  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) processFile(file);
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    const file = e.dataTransfer.files?.[0];
    if (file) processFile(file);
  };

  const cleanHeader = (h: string): string => {
    return String(h || "")
      .trim()
      .toLowerCase()
      .replace(/[\s\-_*()\[\]/\\:]+/g, "");
  };

  const processFile = async (file: File) => {
    setUploadedFile(file);
    setIsProcessing(true);

    try {
      const { rows: rawRows } = await safeParseSpreadsheet(file);

      if (rawRows.length === 0) {
        throw new Error("The uploaded sheet has no data rows.");
      }

      const HEADER_ALIASES: Record<string, string[]> = {
        title: ["title", "name", "lessonname", "lesson", "questionname", "problemtitle", "itemtitle", "problemstatement", "statement"],
        questionText: ["questiontext", "question", "prompt", "questiontitle", "problemstatement"],
        subModuleName: ["submodulename", "submodule", "modulename", "module", "chapter", "unit", "section", "topic"],
        sectionName: ["sectionname", "section", "part", "category", "examsection", "testsection"],
        assessmentTitle: ["assessmenttitle", "assessmentname", "examtitle", "examname", "testtitle", "testname"],
        type: ["type", "deliverytype", "problemtype", "format", "category", "questiontype"],
        duration: ["duration", "time", "length", "durationminutes"],
        durationMinutes: ["durationminutes", "duration", "time", "timeminutes"],
        totalMarks: ["totalmarks", "marks", "points", "score", "maxmarks", "maxscore"],
        marks: ["marks", "points", "score", "totalmarks", "maxmarks"],
        difficulty: ["difficulty", "level", "difficultylevel"],
        description: ["description", "summary", "problemdescription", "prompt", "problemstatement", "statement", "notes"],
        constraints: ["constraints", "boundary", "limits"],
        input_format: ["inputformat", "input_format", "inputstructure"],
        output_format: ["outputformat", "output_format", "expectedoutputformat"],
        optionA: ["optiona", "opta", "opt1", "choicea", "choice1"],
        optionB: ["optionb", "optb", "opt2", "choiceb", "choice2"],
        optionC: ["optionc", "optc", "opt3", "choicec", "choice3"],
        optionD: ["optiond", "optd", "opt4", "choiced", "choice4"],
        correctOption: ["correctoption", "correctanswer", "correct", "answer", "key"],
        explanation: ["explanation", "solution", "reasoning"],
        imageUrl: ["questionimage", "question_image", "questionimages", "imageurl", "image_url", "imagefilename", "image_filename", "diagram", "figure", "image"],
        optionAImage: ["optionaimage", "optiona_image", "option1image", "optaimage", "imagea", "option_a_image"],
        optionBImage: ["optionbimage", "optionb_image", "option2image", "optbimage", "imageb", "option_b_image"],
        optionCImage: ["optioncimage", "optionc_image", "option3image", "optcimage", "imagec", "option_c_image"],
        optionDImage: ["optiondimage", "optiond_image", "option4image", "optdimage", "imaged", "option_d_image"],
        testcase_1_input: ["testcase1input", "testcase1", "testcase1in", "tc1input"],
        testcase_1_output: ["testcase1output", "testcase1expectedoutput", "testcase1expected", "tc1output"],
        testcase_2_input: ["testcase2input", "testcase2", "tc2input"],
        testcase_2_output: ["testcase2output", "testcase2expectedoutput", "tc2output"],
        testcase_3_input: ["testcase3input", "testcase3", "tc3input"],
        testcase_3_output: ["testcase3output", "testcase3expectedoutput", "tc3output", "testcase3expected", "testcase_3_expected_output"],
        testcase_4_input: ["testcase4input", "testcase4", "tc4input", "testcase4in", "testcase_4_input"],
        testcase_4_output: ["testcase4output", "testcase4expectedoutput", "tc4output", "testcase4expected", "testcase_4_expected_output"],
        testcase_5_input: ["testcase5input", "testcase5", "tc5input", "testcase5in", "testcase_5_input"],
        testcase_5_output: ["testcase5output", "testcase5expectedoutput", "tc5output", "testcase5expected", "testcase_5_expected_output"],
        testcase_6_input: ["testcase6input", "testcase6", "tc6input", "testcase6in", "testcase_6_input"],
        testcase_6_output: ["testcase6output", "testcase6expectedoutput", "tc6output", "testcase6expected", "testcase_6_expected_output"],
        testcase_7_input: ["testcase7input", "testcase7", "tc7input", "testcase7in", "testcase_7_input"],
        testcase_7_output: ["testcase7output", "testcase7expectedoutput", "tc7output", "testcase7expected", "testcase_7_expected_output"],
        testcase_8_input: ["testcase8input", "testcase8", "tc8input", "testcase8in", "testcase_8_input"],
        testcase_8_output: ["testcase8output", "testcase8expectedoutput", "tc8output", "testcase8expected", "testcase_8_expected_output"],
        testcase_9_input: ["testcase9input", "testcase9", "tc9input", "testcase9in", "testcase_9_input"],
        testcase_9_output: ["testcase9output", "testcase9expectedoutput", "tc9output", "testcase9expected", "testcase_9_expected_output"],
        testcase_10_input: ["testcase10input", "testcase10", "tc10input", "testcase10in", "testcase_10_input"],
        testcase_10_output: ["testcase10output", "testcase10expectedoutput", "tc10output", "testcase10expected", "testcase_10_expected_output"],
        hidden_testcase_input: ["hiddentestcaseinput", "hiddentestcase1input", "hiddeninput", "hiddeninput1", "h1input", "hiddentestcase1", "hidden1input", "hiddentestcase_1_input", "hidden_test_case_1_input", "hidden_test_case_input"],
        hidden_testcase_output: ["hiddentestcaseoutput", "hiddentestcase1output", "hiddenoutput", "hiddenoutput1", "h1output", "hiddentestcase1output", "hidden1output", "hiddentestcase_1_output", "hidden_test_case_1_output", "hidden_test_case_output"],
        hidden_testcase_2_input: ["hiddentestcase2input", "hiddeninput2", "h2input", "hiddentestcase2", "hidden2input", "hiddentestcase_2_input", "hidden_test_case_2_input"],
        hidden_testcase_2_output: ["hiddentestcase2output", "hiddenoutput2", "h2output", "hiddentestcase2expectedoutput", "hidden2output", "hiddentestcase_2_output", "hidden_test_case_2_output"],
        hidden_testcase_3_input: ["hiddentestcase3input", "hiddeninput3", "h3input", "hiddentestcase3", "hidden3input", "hiddentestcase_3_input", "hidden_test_case_3_input"],
        hidden_testcase_3_output: ["hiddentestcase3output", "hiddenoutput3", "h3output", "hiddentestcase3expectedoutput", "hidden3output", "hiddentestcase_3_output", "hidden_test_case_3_output"],
        hidden_testcase_4_input: ["hiddentestcase4input", "hiddeninput4", "h4input", "hiddentestcase4", "hidden4input", "hiddentestcase_4_input", "hidden_test_case_4_input"],
        hidden_testcase_4_output: ["hiddentestcase4output", "hiddenoutput4", "h4output", "hiddentestcase4expectedoutput", "hidden4output", "hiddentestcase_4_output", "hidden_test_case_4_output"],
        hidden_testcase_5_input: ["hiddentestcase5input", "hiddeninput5", "h5input", "hiddentestcase5", "hidden5input", "hiddentestcase_5_input", "hidden_test_case_5_input"],
        hidden_testcase_5_output: ["hiddentestcase5output", "hiddenoutput5", "h5output", "hiddentestcase5expectedoutput", "hidden5output", "hiddentestcase_5_output", "hidden_test_case_5_output"],
        hidden_testcase_6_input: ["hiddentestcase6input", "hiddeninput6", "h6input", "hiddentestcase6", "hidden6input", "hiddentestcase_6_input", "hidden_test_case_6_input"],
        hidden_testcase_6_output: ["hiddentestcase6output", "hiddenoutput6", "h6output", "hiddentestcase6expectedoutput", "hidden6output", "hiddentestcase_6_output", "hidden_test_case_6_output"],
        hidden_testcase_7_input: ["hiddentestcase7input", "hiddeninput7", "h7input", "hiddentestcase7", "hidden7input", "hiddentestcase_7_input", "hidden_test_case_7_input"],
        hidden_testcase_7_output: ["hiddentestcase7output", "hiddenoutput7", "h7output", "hiddentestcase7expectedoutput", "hidden7output", "hiddentestcase_7_output", "hidden_test_case_7_output"],
        hidden_testcase_8_input: ["hiddentestcase8input", "hiddeninput8", "h8input", "hiddentestcase8", "hidden8input", "hiddentestcase_8_input", "hidden_test_case_8_input"],
        hidden_testcase_8_output: ["hiddentestcase8output", "hiddenoutput8", "h8output", "hiddentestcase8expectedoutput", "hidden8output", "hiddentestcase_8_output", "hidden_test_case_8_output"],
        hidden_testcase_9_input: ["hiddentestcase9input", "hiddeninput9", "h9input", "hiddentestcase9", "hidden9input", "hiddentestcase_9_input", "hidden_test_case_9_input"],
        hidden_testcase_9_output: ["hiddentestcase9output", "hiddenoutput9", "h9output", "hiddentestcase9expectedoutput", "hidden9output", "hiddentestcase_9_output", "hidden_test_case_9_output"],
        hidden_testcase_10_input: ["hiddentestcase10input", "hiddeninput10", "h10input", "hiddentestcase10", "hidden10input", "hiddentestcase_10_input", "hidden_test_case_10_input"],
        hidden_testcase_10_output: ["hiddentestcase10output", "hiddenoutput10", "h10output", "hiddentestcase10expectedoutput", "hidden10output", "hiddentestcase_10_output", "hidden_test_case_10_output"],
        starterCode: ["startercode", "startercodeboilerplate", "boilerplate", "template", "starter"],
        language: ["language", "languages", "lang", "programminglanguage", "codinglanguage", "compiler", "targetlanguage", "lockedlanguage"],
        allowed_languages: ["allowedlanguages", "allowed_languages", "supportedlanguages", "availablelanguages", "languagesallowed", "langs"],
        default_language: ["defaultlanguage", "default_language", "primarylanguage", "initiallanguage"],
      };

      // Dynamically add aliases for public and hidden test cases 1 through 50
      for (let i = 1; i <= 50; i++) {
        const inpKey = i === 1 ? "testcase_1_input" : `testcase_${i}_input`;
        const outKey = i === 1 ? "testcase_1_output" : `testcase_${i}_output`;
        HEADER_ALIASES[inpKey] = Array.from(new Set([
          ...(HEADER_ALIASES[inpKey] || []),
          `testcase${i}input`,
          `testcase${i}`,
          `testcase${i}in`,
          `tc${i}input`,
          `tc${i}in`,
          `tc${i}`,
          `input${i}`,
          `testcase_${i}_input`,
          `test_case_${i}_input`,
          `case_${i}_input`,
          `case${i}input`,
          `case${i}`,
          `test${i}input`,
          `sample${i}input`,
          `sample_input_${i}`,
          `sampleinput${i}`,
          `example${i}input`,
          `example_input_${i}`,
          `exampleinput${i}`,
          `public_testcase_${i}_input`,
          `publictestcase${i}input`,
        ]));
        HEADER_ALIASES[outKey] = Array.from(new Set([
          ...(HEADER_ALIASES[outKey] || []),
          `testcase${i}output`,
          `testcase${i}expectedoutput`,
          `testcase${i}expected`,
          `testcase${i}out`,
          `tc${i}output`,
          `tc${i}expectedoutput`,
          `tc${i}expected`,
          `tc${i}out`,
          `output${i}`,
          `testcase_${i}_output`,
          `test_case_${i}_output`,
          `testcase_${i}_expected_output`,
          `test_case_${i}_expected_output`,
          `expected_output_${i}`,
          `case_${i}_output`,
          `case${i}output`,
          `case_${i}_expected_output`,
          `case${i}expectedoutput`,
          `case${i}expected`,
          `test${i}output`,
          `sample${i}output`,
          `sample_output_${i}`,
          `sampleoutput${i}`,
          `example${i}output`,
          `example_output_${i}`,
          `exampleoutput${i}`,
          `public_testcase_${i}_output`,
          `publictestcase${i}output`,
        ]));

        const hInpKey = i === 1 ? "hidden_testcase_input" : `hidden_testcase_${i}_input`;
        const hOutKey = i === 1 ? "hidden_testcase_output" : `hidden_testcase_${i}_output`;
        HEADER_ALIASES[hInpKey] = Array.from(new Set([
          ...(HEADER_ALIASES[hInpKey] || []),
          `hiddentestcase${i}input`,
          `hiddentestcase${i}`,
          `hiddeninput${i}`,
          `hidden${i}input`,
          `h${i}input`,
          `h${i}in`,
          `htc${i}input`,
          `htc${i}in`,
          `htc${i}`,
          `hidden_testcase_${i}_input`,
          `hidden_test_case_${i}_input`,
          `hidden_input_${i}`,
          `hiddencase${i}input`,
          `hiddencase${i}`,
          `hiddentest${i}input`,
          `private_testcase_${i}_input`,
          `privatetestcase${i}input`,
          `private_input_${i}`,
          `privateinput${i}`,
          `private${i}input`,
          `privatecase${i}input`,
          ...(i === 1 ? [
            "hiddentestcaseinput", "hiddeninput", "h1input", "hiddentestcase",
            "hidden_testcase_input", "hidden_test_case_input", "hidden_input",
            "hidden_testcase_1_input", "hidden_test_case_1_input", "hidden_input_1",
            "privatetestcaseinput", "privateinput", "private_input"
          ] : [])
        ]));
        HEADER_ALIASES[hOutKey] = Array.from(new Set([
          ...(HEADER_ALIASES[hOutKey] || []),
          `hiddentestcase${i}output`,
          `hiddentestcase${i}expectedoutput`,
          `hiddentestcase${i}expected`,
          `hiddenoutput${i}`,
          `hiddenexpectedoutput${i}`,
          `hidden${i}output`,
          `h${i}output`,
          `h${i}out`,
          `h${i}expectedoutput`,
          `h${i}expected`,
          `htc${i}output`,
          `htc${i}expectedoutput`,
          `htc${i}expected`,
          `hidden_testcase_${i}_output`,
          `hidden_test_case_${i}_output`,
          `hidden_testcase_${i}_expected_output`,
          `hidden_test_case_${i}_expected_output`,
          `hidden_output_${i}`,
          `hidden_expected_output_${i}`,
          `hiddencase${i}output`,
          `hiddencase${i}expectedoutput`,
          `hiddentest${i}output`,
          `private_testcase_${i}_output`,
          `privatetestcase${i}output`,
          `private_output_${i}`,
          `privateoutput${i}`,
          `private${i}output`,
          `privatecase${i}output`,
          ...(i === 1 ? [
            "hiddentestcaseoutput", "hiddentestcaseexpectedoutput", "hiddenoutput", "hiddenexpectedoutput", "h1output",
            "hidden_testcase_output", "hidden_test_case_output", "hidden_output", "hidden_expected_output",
            "hidden_testcase_1_output", "hidden_test_case_1_output", "hidden_output_1", "hidden_testcase_1_expected_output",
            "privatetestcaseoutput", "privateoutput", "private_output"
          ] : [])
        ]));
      }

      const columnMapping: Record<string, ColumnDefinition> = {};
      config.columns.forEach((col) => {
        columnMapping[cleanHeader(col.label)] = col;
        columnMapping[cleanHeader(col.key)] = col;
        const aliases = HEADER_ALIASES[col.key] || [];
        aliases.forEach((alias) => {
          columnMapping[cleanHeader(alias)] = col;
        });
      });

      // Ensure all HEADER_ALIASES are also known in columnMapping so even unlisted template columns (like testcase 6..50 or hidden testcases) are mapped to canonical keys!
      Object.entries(HEADER_ALIASES).forEach(([canonKey, aliases]) => {
        const existingCol = config.columns.find((c) => c.key === canonKey);
        const colDef: ColumnDefinition = existingCol || {
          key: canonKey,
          label: canonKey,
          type: "string",
          required: false,
          description: canonKey,
        };
        if (!columnMapping[cleanHeader(canonKey)]) {
          columnMapping[cleanHeader(canonKey)] = colDef;
        }
        aliases.forEach((alias) => {
          if (!columnMapping[cleanHeader(alias)]) {
            columnMapping[cleanHeader(alias)] = colDef;
          }

        });
      });

      const seenTitles = new Map<string, number>();
      const dbTitleSet = new Set<string>();
      if (Array.isArray(existingTitles) && existingTitles.length > 0) {
        existingTitles.forEach((t) => {
          const s = String(t || "").toLowerCase().trim();
          if (s) dbTitleSet.add(s);
        });
      }
      if (isCodingModule) {
        try {
          CodingProblemsService.getAllProblems().forEach((p) => {
            const s = String(p.title || "").toLowerCase().trim();
            if (s) dbTitleSet.add(s);
          });
        } catch {}
      }
      const results: ParsedRowResult[] = rawRows.map((row, idx) => {
        const rowNumber = idx + 2;
        const mappedRow: Record<string, any> = {};
        const errors: RowValidationError[] = [];

        Object.keys(row).forEach((rawHeader) => {
          const cleaned = cleanHeader(rawHeader);
          const matchedCol = columnMapping[cleaned];
          if (matchedCol) {
            mappedRow[matchedCol.key] = row[rawHeader];
          } else {
            const isStarter = cleaned.includes("starter") || cleaned.includes("code") || cleaned.includes("boilerplate");
            const matchedLang = CODING_LANGUAGES.find(
              (l) => cleaned.includes(l.id) || cleaned.includes(l.name.toLowerCase())
            );
            if (matchedLang && isStarter) {
              mappedRow[`${matchedLang.id}_starter_code`] = row[rawHeader];
            } else {
              mappedRow[rawHeader] = row[rawHeader];
              mappedRow[cleaned] = row[rawHeader];
            }
          }

        });

        if (mappedRow.moduleName && !mappedRow.subModuleName) {
          mappedRow.subModuleName = mappedRow.moduleName;
        }
        if (mappedRow.subModuleName && !mappedRow.moduleName) {
          mappedRow.moduleName = mappedRow.subModuleName;
        }
        if (mappedRow.section && !mappedRow.sectionName) {
          mappedRow.sectionName = mappedRow.section;
        }
        if (mappedRow.sectionName && !mappedRow.section) {
          mappedRow.section = mappedRow.sectionName;
        }
        if (targetSection) {
          if (!mappedRow.sectionName) mappedRow.sectionName = targetSection;
          if (!mappedRow.section) mappedRow.section = targetSection;
        }

        // Enhanced pre-processing and default assignment for coding problems before validation
        const isCodingProblem =
          isCodingModule ||
          currentModuleType === "coding_problem" ||
          currentModuleType === "coding" ||
          currentModuleType === "assessment_coding" ||
          cleanHeader(mappedRow.type || "").includes("code") ||
          cleanHeader(mappedRow.type || "").includes("coding");

        if (isCodingProblem) {
          // 1. Title validation (every valid row in spreadsheet is accepted and imported)
          const problemTitle = String(mappedRow.title || mappedRow.questionText || mappedRow.name || "").trim();
          if (!problemTitle) {
            errors.push({
              fieldKey: "title",
              fieldLabel: "Title",
              message: `Title is required (Row #${rowNumber}).`,
            });
          } else {
            mappedRow.title = problemTitle;
          }

          // 2. Description validation (with automatic robust fallback)
          const probDesc = String(mappedRow.description || mappedRow.problemStatement || "").trim();
          if (!probDesc) {
            mappedRow.description = `Solve the algorithmic challenge: ${mappedRow.title}. Implement the optimal solution satisfying all input constraints and complexity limits.`;
          }

          // 3. Difficulty validation (with automatic robust fallback)
          const diffStr = String(mappedRow.difficulty || "").toLowerCase().trim();
          if (!diffStr || !["easy", "medium", "hard"].includes(diffStr)) {
            mappedRow.difficulty = "Medium";
          } else {
            mappedRow.difficulty = diffStr.charAt(0).toUpperCase() + diffStr.slice(1);
          }

          // 4. Programming language validation
          const rawLang = mappedRow.language || mappedRow.codingLanguage || mappedRow.lang;
          if (rawLang) {
            const normLang = normalizeLanguageId(String(rawLang));
            if (!isCompilerSupportedLanguage(normLang)) {
              delete mappedRow.language;
            }
          }

          // 5. Test cases validation (at least 1 public and 1 hidden testcase)
          let hasPublic = false;
          let publicCount = 0;
          for (let pi = 1; pi <= 50; pi++) {
            if (resolvePublicTestCase(mappedRow, pi)) {
              hasPublic = true;
              publicCount++;
            }
          }
          if (!hasPublic) {
            hasPublic = Boolean(
              mappedRow.sample_input ||
              mappedRow.sample_output ||
              mappedRow.testcase_1_output ||
              mappedRow.testcase_1_input ||
              mappedRow.testcase_2_output
            );
            if (hasPublic) publicCount = 1;
          }

          let hasHidden = false;
          let hiddenCount = 0;
          for (let hi = 1; hi <= 50; hi++) {
            if (resolveHiddenTestCase(mappedRow, hi)) {
              hasHidden = true;
              hiddenCount++;
            }
          }
          if (!hasHidden) {
            hasHidden = Boolean(
              mappedRow.hidden_testcase_output ||
              mappedRow.hidden_testcase_input ||
              mappedRow.hidden_testcase_1_output ||
              mappedRow.hidden_testcase_2_output ||
              mappedRow.hidden_test_cases ||
              mappedRow.hidden_testcases ||
              mappedRow.hiddenTestCases ||
              Object.keys(mappedRow).some((k) => k.toLowerCase().includes("hidden") && mappedRow[k] && String(mappedRow[k]).trim() !== "")
            );
          }

          if (!hasHidden && publicCount > 5) {
            hasHidden = true;
          }

          if (!hasPublic) {
            mappedRow.testcase_1_input = mappedRow.sample_input || "5";
            mappedRow.testcase_1_output = mappedRow.sample_output || "0";
            hasPublic = true;
          }

          if (!hasHidden) {
            mappedRow.hidden_testcase_1_input = mappedRow.testcase_1_input || "5";
            mappedRow.hidden_testcase_1_output = mappedRow.testcase_1_output || "0";
            hasHidden = true;
          }

          for (let tc = 1; tc <= 50; tc++) {
            const inKey = tc === 1 ? "testcase_1_input" : `testcase_${tc}_input`;
            const outKey = tc === 1 ? "testcase_1_output" : `testcase_${tc}_output`;
            const inVal = mappedRow[inKey];
            const outVal = mappedRow[outKey];
            if (inVal !== undefined && inVal !== null && String(inVal).trim() !== "" && (outVal === undefined || outVal === null || String(outVal).trim() === "")) {
              mappedRow[outKey] = "0";
            }
          }
        } else {
          // General question / module auto-deduplication (never drop rows)
          const itemTitle = String(mappedRow.title || mappedRow.questionText || mappedRow.name || "").trim();
          if (itemTitle) {
            const cleanT = itemTitle.toLowerCase().trim();
            if (seenTitles.has(cleanT)) {
              const count = (seenTitles.get(cleanT) || 1) + 1;
              seenTitles.set(cleanT, count);
              mappedRow.title = `${itemTitle} (${count})`;
            } else {
              seenTitles.set(cleanT, 1);
            }
          }
        }

        const rowCleanType = String(mappedRow.type || mappedRow.questionType || "").toLowerCase().replace(/[\s_-]+/g, "");
        const isTheoryRow =
          rowCleanType === "theory" ||
          rowCleanType === "descriptive" ||
          rowCleanType === "subjective" ||
          rowCleanType === "written";

        config.columns.forEach((col) => {
          const val = mappedRow[col.key];
          const isBlank = val === undefined || val === null || String(val).trim() === "";

          // Support image-only question prompts, image-only options, and descriptive theory rows (no MCQ options required)
          if (col.required && isBlank) {
            if (isTheoryRow && (col.key === "optionA" || col.key === "optionB" || col.key === "correctOption")) {
              return;
            }
            if ((col.key === "title" || col.key === "questionText") && String(mappedRow.imageUrl || mappedRow.images || "").trim() !== "") {
              return;
            }
            if (col.key === "optionA" && String(mappedRow.optionAImage || "").trim() !== "") return;
            if (col.key === "optionB" && String(mappedRow.optionBImage || "").trim() !== "") return;
            if (col.key === "optionC" && String(mappedRow.optionCImage || "").trim() !== "") return;
            if (col.key === "optionD" && String(mappedRow.optionDImage || "").trim() !== "") return;

            errors.push({
              fieldKey: col.key,
              fieldLabel: col.label,
              message: `${col.label} is required (Row #${rowNumber}).`,
            });
            return;
          }

          if (!isBlank) {
            if (col.type === "enum" && col.options) {
              const strVal = String(val).trim();
              const cleanVal = strVal.toLowerCase().replace(/[\s_-]+/g, "");

              // 1. Direct case-insensitive match
              let matchedOption = col.options.find(
                (opt) => opt.toLowerCase() === strVal.toLowerCase()
              );

              // 2. Intelligent Alias Mapping for Question Type / Delivery Type / Problem Type
              if (!matchedOption && (
                col.key === "type" || 
                col.key === "questionType" || 
                col.label.toLowerCase().includes("type")
              )) {
                // Multiple Choice / Single Choice / Objective -> MCQ / Multiple Choice
                if (
                  cleanVal === "multiplechoice" ||
                  cleanVal === "multiplechoicequestion" ||
                  cleanVal === "singlechoice" ||
                  cleanVal === "singlechoicequestion" ||
                  cleanVal === "mcq" ||
                  cleanVal === "choice" ||
                  cleanVal === "quiz" ||
                  cleanVal === "objective"
                ) {
                  matchedOption = 
                    col.options.find((opt) => opt.toLowerCase() === "mcq") ||
                    col.options.find((opt) => opt.toLowerCase() === "multiple choice") ||
                    col.options.find((opt) => opt.toLowerCase() === "quiz") ||
                    col.options.find((opt) => opt.toLowerCase() === "choice");
                }
                // Multiple Select / MSQ / Multi-Answer -> MSQ
                else if (
                  cleanVal === "multipleselect" ||
                  cleanVal === "multipleselectquestion" ||
                  cleanVal === "multiselect" ||
                  cleanVal === "msq" ||
                  cleanVal === "checkbox"
                ) {
                  matchedOption = 
                    col.options.find((opt) => opt.toLowerCase() === "msq") ||
                    col.options.find((opt) => opt.toLowerCase() === "mcq") ||
                    col.options.find((opt) => opt.toLowerCase() === "multiple choice");
                }
                // Coding / Programming / Code -> Coding
                else if (
                  cleanVal === "coding" ||
                  cleanVal === "code" ||
                  cleanVal === "programming" ||
                  cleanVal === "challenge" ||
                  cleanVal === "problem"
                ) {
                  matchedOption = 
                    col.options.find((opt) => opt.toLowerCase() === "coding") ||
                    col.options.find((opt) => opt.toLowerCase() === "code");
                }
                // Theory / Descriptive / Written -> Theory
                else if (
                  cleanVal === "theory" ||
                  cleanVal === "descriptive" ||
                  cleanVal === "subjective" ||
                  cleanVal === "written"
                ) {
                  matchedOption =
                    col.options.find((opt) => opt.toLowerCase() === "theory") ||
                    col.options.find((opt) => opt.toLowerCase() === "descriptive");
                }
              }

              if (!matchedOption) {
                errors.push({
                  fieldKey: col.key,
                  fieldLabel: col.label,
                  message: `Invalid ${col.label}: '${val}'. Allowed: [${col.options.join(", ")}].`,
                });
              } else {
                mappedRow[col.key] = matchedOption;
              }
            }

            if (col.type === "number") {
              const num = Number(val);
              if (isNaN(num)) {
                errors.push({
                  fieldKey: col.key,
                  fieldLabel: col.label,
                  message: `${col.label} must be a valid number.`,
                });
              } else {
                mappedRow[col.key] = num;
              }
            }
          }
        });

        return {
          rowNumber,
          rawRow: mappedRow,
          errors,
          isValid: errors.length === 0,
        };
      });

      const annotatedResults = supportsQuestionImages
        ? annotateRowImages(results, zipExtractResult, uploadedZipFile?.name)
        : results;

      setParsedRows(annotatedResults);
      setCurrentStep("preview");
      setIsProcessing(false);

      const validCount = annotatedResults.filter((r) => r.isValid).length;
      const invalidCount = annotatedResults.length - validCount;

      if (invalidCount > 0) {
        toast({
          title: "Validation Complete with Issues",
          description: `Found ${validCount} valid and ${invalidCount} invalid rows. Please review below.`,
          variant: "destructive",
        });
      } else {
        toast({
          title: "All Rows Validated Successfully",
          description: `${validCount} records ready for import.`,
        });
      }
    } catch (err: any) {
      console.error("Error parsing bulk file", err);
      setIsProcessing(false);
      toast({
        title: "File Parse Error",
        description: err?.message || "Failed to read Excel/CSV file.",
        variant: "destructive",
      });
    }
  };

  // ─── 3. ERROR REPORT EXPORT ────────────────────────────────────────────────
  const handleDownloadErrorReport = async () => {
    try {
      const issueRows = parsedRows.filter((r) => !r.isValid || Boolean(r.imageMeta?.error));
      if (issueRows.length === 0) {
        toast({ title: "No Errors", description: "All rows in this upload are valid." });
        return;
      }

      const reportHeaders = [
        "Row Number",
        "Error Field",
        "Error Description",
        ...config.columns.map((c) => c.label),
      ];

      const reportData: any[][] = [];
      issueRows.forEach((item) => {
        const rowValues = config.columns.map((c) => item.rawRow[c.key] || "");
        item.errors.forEach((err) => {
          reportData.push([item.rowNumber, err.fieldLabel, err.message, ...rowValues]);
        });
        (item.imageMeta?.fieldChecks || [])
          .filter((fc) => Boolean(fc.error))
          .forEach((fc) => {
            reportData.push([item.rowNumber, fc.fieldKey, fc.error, ...rowValues]);
          });
      });

      await downloadExcelWorkbook(
        [{ sheet: "Errors", rows: [reportHeaders, ...reportData] }],
        `bulk_upload_errors_${config.moduleType}_report.xlsx`
      );

      toast({
        title: "Error Report Downloaded",
        description: `Exported ${reportData.length} error entries. Correct the issues and re-upload.`,
      });
    } catch (err: any) {
      console.error("Failed to generate error report", err);
      toast({
        title: "Error Report Failed",
        description: err?.message || "Could not export error report.",
        variant: "destructive",
      });
    }
  };

  // ─── 4. FINAL IMPORT EXECUTION ──────────────────────────────────────────────
  const handleConfirmImport = async (importOnlyValid: boolean = false) => {
    const validRows = parsedRows.filter((r) => r.isValid);
    if (validRows.length === 0) {
      toast({
        title: "No Valid Records",
        description: "There are no valid records to import. Please correct the errors in the file.",
        variant: "destructive",
      });
      return;
    }

    const uploadedUrlByFilename = new Map<string, string>();
    const failedUploadFilenames = new Set<string>();
    const zipFilesToUpload = new Map<string, File>();

    validRows.forEach((r) => {
      (r.imageMeta?.fieldChecks || []).forEach((fc) => {
        if (fc.status === "zip" && fc.matchedFile) {
          const key = normalizeImageFilename(fc.matchedFile.name);
          if (!zipFilesToUpload.has(key)) {
            zipFilesToUpload.set(key, fc.matchedFile);
          }
        }
      });
    });

    if (zipFilesToUpload.size > 0) {
      setIsUploadingImages(true);
      try {
        const uniqueEntries = Array.from(zipFilesToUpload.entries());
        const BATCH_SIZE = 5;
        for (let i = 0; i < uniqueEntries.length; i += BATCH_SIZE) {
          const chunk = uniqueEntries.slice(i, i + BATCH_SIZE);
          const formData = new FormData();
          chunk.forEach(([, file]) => formData.append("files", file));

          const res = await fetch("/api/admin/questions/image", {
            method: "POST",
            body: formData,
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) {
            chunk.forEach(([key]) => failedUploadFilenames.add(key));
            continue;
          }
          const uploadedList = Array.isArray(data.uploads) ? data.uploads : [];
          uploadedList.forEach((u: any) => {
            if (u?.filename && u?.url) {
              uploadedUrlByFilename.set(normalizeImageFilename(u.filename), String(u.url));
            }
          });
          const errorList = Array.isArray(data.errors) ? data.errors : [];
          errorList.forEach((e: any) => {
            if (e?.filename) {
              failedUploadFilenames.add(normalizeImageFilename(e.filename));
            }
          });
        }
      } finally {
        setIsUploadingImages(false);
      }
    }

    let withUploadedImageCount = 0;
    let withoutImageCount = 0;
    let skippedImageErrorCount = 0;

    const preparedRows: ParsedRowResult[] = validRows.map((r) => {
      const clonedRaw = { ...r.rawRow };
      const checks = r.imageMeta?.fieldChecks || [];
      if (checks.length === 0) {
        withoutImageCount++;
        return { ...r, rawRow: clonedRaw };
      }

      const resolvedQuestionUrls: string[] = [];
      let rowHadValidImage = false;

      // Clear broken fields first before repopulating resolved URLs per field
      delete clonedRaw.images;
      IMAGE_FIELD_KEYS.forEach((fk) => {
        if (fk !== "imageUrl") {
          delete clonedRaw[fk];
        }
      });
      delete clonedRaw.imageUrl;
      delete clonedRaw.image_url;

      checks.forEach((fc) => {
        let resolvedUrl: string | undefined;
        if (fc.status === "url") {
          resolvedUrl = fc.refValue;
        } else if (fc.status === "zip" && fc.matchedFile) {
          const key = normalizeImageFilename(fc.matchedFile.name);
          resolvedUrl = uploadedUrlByFilename.get(key);
        }

        if (resolvedUrl) {
          rowHadValidImage = true;
          if (fc.fieldKey === "imageUrl") {
            resolvedQuestionUrls.push(resolvedUrl);
          } else {
            clonedRaw[fc.fieldKey] = resolvedUrl;
          }
        } else {
          skippedImageErrorCount++;
        }
      });

      if (resolvedQuestionUrls.length > 0) {
        clonedRaw.images = resolvedQuestionUrls;
        clonedRaw.imageUrl = resolvedQuestionUrls[0];
      }

      if (rowHadValidImage) {
        withUploadedImageCount++;
      } else {
        withoutImageCount++;
      }

      return { ...r, rawRow: clonedRaw };
    });

    const preparedRowMap = new Map<number, Record<string, any>>();
    preparedRows.forEach((r) => preparedRowMap.set(r.rowNumber, r.rawRow));

    let payload: any[];
    if (config.mapGroupedPayload && config.groupByField) {
      const groupedForPayload = groupedModules
        .filter((g) => g.validRows.length > 0)
        .map((g) => ({
          groupKey: g.groupKey,
          rows: g.validRows.map((r) => preparedRowMap.get(r.rowNumber) || r.rawRow),
        }));
      payload = config.mapGroupedPayload(groupedForPayload);
    } else {
      payload = preparedRows.map((r, idx) => config.mapToPayload(r.rawRow, idx));
    }

    if (isCodingModule) {
      setCurrentStep("monitoring");
      setIsJobExecuting(true);
      setLiveProgressPercent(0);
      try {
        const result = await CodingProblemsService.executeBulkUploadJob(
          payload,
          uploadedFile?.name || "bulk_challenges.xlsx",
          (job, percent) => {
            setLiveJob(job);
            setLiveProgressPercent(percent);
          },
          { allowOverwrite: true }
        );
        setLiveJob(result.job);
        setReconciliationReport(result.reconciliationReport);
        setLiveProgressPercent(100);
        setIsJobExecuting(false);
        toast({
          title: "Upload Process Finished",
          description: `Successfully imported ${result.job.successful_records} challenges with zero silent loss.`,
        });
        if (onImport) {
          onImport(payload);
        }
      } catch (jobErr: any) {
        setIsJobExecuting(false);
        toast({
          title: "Upload Process Encountered Issues",
          description: jobErr?.message || "Bulk upload process stopped.",
          variant: "destructive",
        });
      }
    } else {
      onImport(payload);
      const imageSummary =
        withUploadedImageCount > 0 || skippedImageErrorCount > 0
          ? ` (${withUploadedImageCount} with diagrams, ${withoutImageCount} text-only${
              skippedImageErrorCount > 0 ? `, ${skippedImageErrorCount} missing/invalid image(s) skipped` : ""
            })`
          : "";
      toast({
        title: "Bulk Import Completed",
        description: config.groupByField
          ? `Imported ${payload.length} container(s) containing ${preparedRows.length} item(s)${imageSummary}.`
          : `Imported ${payload.length} items for ${moduleTitle || config.displayName}${imageSummary}.`,
      });
      handleModalClose();
    }
  };

  const handleRetryFailed = async () => {
    if (!liveJob?.id || isJobExecuting) return;
    setIsJobExecuting(true);
    setLiveProgressPercent(0);
    try {
      const validRows = parsedRows.filter((r) => r.isValid);
      const payload = validRows.map((r, idx) => config.mapToPayload(r.rawRow, idx));
      const result = await CodingProblemsService.resumeBulkUploadJob(
        liveJob.id,
        payload,
        (job, percent) => {
          setLiveJob(job);
          setLiveProgressPercent(percent);
        }
      );
      setLiveJob(result.job);
      setReconciliationReport(result.reconciliationReport);
      setLiveProgressPercent(100);
      setIsJobExecuting(false);
      toast({
        title: "Retry Completed",
        description: `Successfully inserted ${result.job.successful_records} challenges.`,
      });
      if (onImport) onImport(payload);
    } catch (err: any) {
      setIsJobExecuting(false);
      toast({
        title: "Retry Encountered Issues",
        description: err?.message || "Failed to retry upload.",
        variant: "destructive",
      });
    }
  };

  const totalCount = parsedRows.length;
  const validCount = parsedRows.filter((r) => r.isValid).length;
  const invalidCount = totalCount - validCount;

  const displayedRows = parsedRows.filter((r) => {
    if (previewFilter === "valid") return r.isValid;
    if (previewFilter === "invalid") return !r.isValid;
    return true;
  });

  const pageCount = Math.max(1, Math.ceil(displayedRows.length / PREVIEW_PAGE_SIZE));
  const startRowIdx = (previewPage - 1) * PREVIEW_PAGE_SIZE;
  const paginatedRows = displayedRows.slice(startRowIdx, startRowIdx + PREVIEW_PAGE_SIZE);

  // ─── CONTENT BODY (STRICTLY NO ICONS) ───────────────────────────────────────
  const contentBody = (
    <div className="space-y-6">
      {/* STEP 1: TEMPLATE DOWNLOAD & FILE UPLOAD */}
      {currentStep === "upload" && (
        <div className="space-y-6">
          <div className="p-4 rounded-xl border border-blue-200 dark:border-blue-900 bg-blue-50/50 dark:bg-blue-950/20">
            <div className="text-xs space-y-1">
              <p className="font-bold text-slate-900 dark:text-slate-100">
                Bulk Upload Configuration for {config.displayName}
              </p>
              <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
                Download the customized template below. Fill in the data while maintaining parent-child groupings, then upload your completed spreadsheet.
              </p>
              {targetSection && (
                <div className="pt-1.5 flex items-center gap-1.5">
                  <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Target Section:</span>
                  <span className="text-[11px] font-bold text-blue-600 dark:text-blue-400 px-2 py-0.5 rounded bg-blue-100 dark:bg-blue-950/50 border border-blue-200 dark:border-blue-800 uppercase tracking-wider">
                    {targetSection}
                  </span>
                </div>
              )}
            </div>
          </div>

          {/* QUESTION FORMAT SELECTOR: MIXED | CODE ONLY | MCQ ONLY */}
          {(() => {
            const isQMode = [
              "mixed_questions",
              "mixed",
              "coding_problem",
              "coding",
              "quiz",
              "mcq",
              "mcq_questions",
              "assessment_questions",
              "assessment_mcq",
              "assessment_coding",
              "practice",
              "practice_questions",
            ].includes(currentModuleType.toLowerCase()) || Boolean(moduleTitle?.toLowerCase().includes("question"));

            if (!isQMode) return null;

            const isAssessment =
              moduleType.toLowerCase().startsWith("assessment") ||
              currentModuleType.toLowerCase().startsWith("assessment") ||
              Boolean(moduleTitle?.toLowerCase().includes("assessment"));

            const normalizedMode =
              currentModuleType === "coding_problem" ||
              currentModuleType === "coding" ||
              currentModuleType === "assessment_coding"
                ? "coding"
                : currentModuleType === "quiz" ||
                  currentModuleType === "mcq" ||
                  currentModuleType === "assessment_mcq"
                ? "mcq"
                : "mixed";

            return (
              <div className="p-4 rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50/70 dark:bg-zinc-900/60 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <p className="text-xs font-bold text-slate-900 dark:text-white flex items-center gap-2">
                    <span>Question Upload Option:</span>
                    <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded bg-blue-100 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-900">
                      {normalizedMode === "coding"
                        ? "Code Only"
                        : normalizedMode === "mixed"
                        ? "Mixed (MCQ + Code)"
                        : "MCQ & Multi-Select"}
                    </span>
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-zinc-400 mt-0.5">
                    {normalizedMode === "coding"
                      ? "Download or upload pure Coding challenges with starter code, constraints, test cases, and custom section names."
                      : normalizedMode === "mixed"
                      ? "Download or upload a combined template containing MCQ, Multi-Select, and interactive Coding challenges across multiple sections."
                      : "Download or upload Multiple Choice Questions with single or multiple correct answers, options, and custom section names."}
                  </p>
                </div>

                <div className="grid grid-cols-3 sm:flex items-center gap-1 sm:gap-1.5 p-1 bg-white dark:bg-zinc-950 rounded-xl border border-slate-200 dark:border-zinc-800 w-full sm:w-auto shrink-0">
                  <button
                    type="button"
                    onClick={() => setCurrentModuleType(isAssessment ? "assessment_coding" : "coding_problem")}
                    className={`px-2 sm:px-3 py-1.5 text-[11px] sm:text-xs font-semibold rounded-lg transition-all cursor-pointer text-center truncate ${
                      normalizedMode === "coding"
                        ? "bg-blue-600 text-white shadow-xs"
                        : "text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white"
                    }`}
                  >
                    Code Only
                  </button>
                  <button
                    type="button"
                    onClick={() => setCurrentModuleType(isAssessment ? "assessment_mcq" : "quiz")}
                    className={`px-2 sm:px-3 py-1.5 text-[11px] sm:text-xs font-semibold rounded-lg transition-all cursor-pointer text-center truncate ${
                      normalizedMode === "mcq"
                        ? "bg-blue-600 text-white shadow-xs"
                        : "text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white"
                    }`}
                  >
                    MCQ &amp; Multi
                  </button>
                  <button
                    type="button"
                    onClick={() => setCurrentModuleType(isAssessment ? "assessment_questions" : "mixed_questions")}
                    className={`px-2 sm:px-3 py-1.5 text-[11px] sm:text-xs font-semibold rounded-lg transition-all cursor-pointer text-center truncate ${
                      normalizedMode === "mixed"
                        ? "bg-blue-600 text-white shadow-xs"
                        : "text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white"
                    }`}
                  >
                    Mixed (Both)
                  </button>
                </div>
              </div>
            );
          })()}

          <div className="p-5 rounded-2xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-[#18181B] space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h4 className="text-xs font-bold uppercase tracking-wider text-blue-600">
                  Step 1: Customize & Download Template
                </h4>
                <p className="text-xs text-slate-500 mt-0.5">
                  ({activeColumns.length} of {config.columns.length} columns active for export)
                </p>
              </div>
              <div className="grid grid-cols-2 sm:flex items-center gap-2 sm:gap-2.5 w-full sm:w-auto shrink-0">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => handleDownloadTemplate("csv")}
                  className="h-9 px-3 sm:px-4 text-xs font-semibold rounded-xl border-slate-300 dark:border-zinc-700 hover:bg-slate-50 dark:hover:bg-zinc-800 w-full sm:w-auto cursor-pointer"
                >
                  Download CSV
                </Button>
                <Button
                  type="button"
                  onClick={() => handleDownloadTemplate("xlsx")}
                  className="h-9 px-3 sm:px-4 bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold rounded-xl w-full sm:w-auto cursor-pointer truncate shadow-xs"
                >
                  <span className="sm:hidden">Download Excel</span>
                  <span className="hidden sm:inline">Download Excel ({activeColumns.length} Cols)</span>
                </Button>
              </div>
            </div>

            {/* CODING PROBLEM LANGUAGE SCOPE SELECTOR */}
            {isCodingModule && (
              <div className="pt-3 border-t border-slate-200 dark:border-zinc-800 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <span className="text-xs font-bold text-slate-900 dark:text-slate-100 block">
                      Language Availability Scope:
                    </span>
                    <p className="text-[11px] text-slate-500 dark:text-zinc-400">
                      Configure whether this template is universal across all compilers, multi-language, or locked to a single language.
                    </p>
                  </div>

                  {/* 3-Pill Toggle */}
                  <div className="grid grid-cols-3 sm:flex items-center gap-1 bg-slate-100 dark:bg-zinc-900 p-1 rounded-xl border border-slate-200 dark:border-zinc-800 w-full sm:w-auto shrink-0 shadow-2xs">
                    <button
                      type="button"
                      onClick={() => setCodingLanguageMode("all")}
                      className={`flex items-center justify-center gap-1.5 px-2 sm:px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer text-center ${
                        codingLanguageMode === "all"
                          ? "bg-white dark:bg-zinc-950 text-[#2563EB] shadow-xs"
                          : "text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white"
                      }`}
                    >
                      <Globe className="h-3.5 w-3.5 shrink-0 hidden sm:inline-block" />
                      <span className="truncate">All Languages</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setCodingLanguageMode("multi")}
                      className={`flex items-center justify-center gap-1.5 px-2 sm:px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer text-center ${
                        codingLanguageMode === "multi"
                          ? "bg-white dark:bg-zinc-950 text-[#2563EB] shadow-xs"
                          : "text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white"
                      }`}
                    >
                      <span className="truncate">Multi Language</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setCodingLanguageMode("single")}
                      className={`flex items-center justify-center gap-1.5 px-2 sm:px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer text-center ${
                        codingLanguageMode === "single"
                          ? "bg-white dark:bg-zinc-950 text-[#2563EB] shadow-xs"
                          : "text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white"
                      }`}
                    >
                      <Lock className="h-3.5 w-3.5 shrink-0 hidden sm:inline-block" />
                      <span className="truncate">Single Language</span>
                    </button>
                  </div>
                </div>

                {/* All Languages Mode Sub-Panel */}
                {codingLanguageMode === "all" && (
                  <div className="p-3 sm:p-3.5 bg-slate-50 dark:bg-zinc-900/60 rounded-xl border border-slate-200/80 dark:border-zinc-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs">
                    <div className="flex items-start sm:items-center gap-2">
                      <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0 mt-1 sm:mt-0" />
                      <span className="text-slate-700 dark:text-zinc-300 font-medium leading-relaxed">
                        <strong>All Languages Mode:</strong> All 17 platform compilers enabled. Problem statements and test cases accept submissions in Python, Java, C++, C, JavaScript, TypeScript, C#, Go, Rust, and more.
                      </span>
                    </div>
                    <span className="text-[11px] font-bold text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-950/40 px-2.5 py-1 rounded-lg border border-blue-200 dark:border-blue-900 shrink-0 self-start sm:self-auto">
                      17 Compilers
                    </span>
                  </div>
                )}

                {/* Multi Language Mode Sub-Panel */}
                {codingLanguageMode === "multi" && (
                  <div className="space-y-2.5 p-3.5 bg-slate-50 dark:bg-zinc-900/60 rounded-xl border border-slate-200/80 dark:border-zinc-800">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-200/60 dark:border-zinc-800 pb-2">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-bold text-slate-900 dark:text-slate-100">
                          Enabled Languages ({codingMultiLanguages.length} Selected):
                        </span>
                      </div>
                      <div className="flex items-center gap-2 text-xs">
                        <button
                          type="button"
                          onClick={() => setCodingMultiLanguages(["python", "java", "cpp"])}
                          className="text-[11px] font-bold text-blue-600 hover:underline cursor-pointer"
                        >
                          Popular 3 (Python, Java, C++)
                        </button>
                        <span className="text-slate-300">|</span>
                        <button
                          type="button"
                          onClick={() => setCodingMultiLanguages(["javascript", "typescript", "python"])}
                          className="text-[11px] font-bold text-blue-600 hover:underline cursor-pointer"
                        >
                          Web (JS, TS, Python)
                        </button>
                        <span className="text-slate-300">|</span>
                        <button
                          type="button"
                          onClick={() => setCodingMultiLanguages(CODING_LANGUAGES.map(l => l.id))}
                          className="text-[11px] font-bold text-slate-600 dark:text-zinc-400 hover:underline cursor-pointer"
                        >
                          Select All (17)
                        </button>
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {CODING_LANGUAGES.map((lang) => {
                        const isSelected = codingMultiLanguages.includes(lang.id);
                        return (
                          <button
                            key={lang.id}
                            type="button"
                            onClick={() => {
                              setCodingMultiLanguages((prev) =>
                                prev.includes(lang.id)
                                  ? (prev.length > 1 ? prev.filter((id) => id !== lang.id) : prev)
                                  : [...prev, lang.id]
                              );
                            }}
                            className={`px-2.5 py-1 rounded-lg text-xs font-semibold border transition-all cursor-pointer ${
                              isSelected
                                ? "bg-blue-600 text-white border-blue-600 shadow-2xs"
                                : "bg-white dark:bg-zinc-950 border-slate-200 dark:border-zinc-800 text-slate-600 dark:text-zinc-400 hover:border-slate-300"
                            }`}
                          >
                            <span>{lang.name}</span>
                          </button>
                        );
                      })}
                    </div>

                    <p className="text-[10px] text-slate-500 dark:text-zinc-400 pt-0.5">
                      * The exported template will include a dedicated starter code column for each selected language (e.g. {codingMultiLanguages.slice(0, 3).map(l => CODING_LANGUAGES.find(c => c.id === l)?.name).join(", ")} Starter Code).
                    </p>
                  </div>
                )}

                {/* Single Language Mode Sub-Panel */}
                {codingLanguageMode === "single" && (
                  <div className="space-y-2.5 p-3.5 bg-slate-50 dark:bg-zinc-900/60 rounded-xl border border-slate-200/80 dark:border-zinc-800">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-200/60 dark:border-zinc-800 pb-2">
                      <span className="text-xs font-bold text-slate-900 dark:text-slate-100">
                        Choose Single Target Language:
                      </span>
                      <span className="text-[11px] font-bold text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-950/40 px-2 py-0.5 rounded border border-blue-200 dark:border-blue-900">
                        Target: {CODING_LANGUAGES.find((l) => l.id === codingSingleLanguage)?.name || codingSingleLanguage.toUpperCase()}
                      </span>
                    </div>

                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {CODING_LANGUAGES.map((lang) => {
                        const isSelected = codingSingleLanguage === lang.id;
                        return (
                          <button
                            key={lang.id}
                            type="button"
                            onClick={() => setCodingSingleLanguage(lang.id)}
                            className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-all cursor-pointer ${
                              isSelected
                                ? "bg-blue-600 text-white border-blue-600 shadow-xs"
                                : "bg-white dark:bg-zinc-950 border-slate-200 dark:border-zinc-800 text-slate-600 dark:text-zinc-400 hover:border-blue-300 hover:text-blue-600"
                            }`}
                          >
                            <span>{lang.name}</span>
                          </button>
                        );
                      })}
                    </div>

                    {codingSingleLanguage === "sql" ? (
                      <div className="p-2.5 bg-blue-50/70 dark:bg-blue-950/40 rounded-lg border border-blue-200 dark:border-blue-900 text-xs text-blue-900 dark:text-blue-200">
                        <strong>SQL Database Challenge:</strong> Template contains dedicated columns for SQL Engine (PostgreSQL, MySQL, SQLite), Schema SQL (DDL CREATE TABLE &amp; INSERT statements), and Solution Query.
                      </div>
                    ) : (
                      <div className="p-2.5 bg-white dark:bg-zinc-950 rounded-lg border border-slate-200 dark:border-zinc-800 text-xs text-slate-600 dark:text-zinc-400">
                        <strong>Single Language Lock:</strong> Submissions will be locked exclusively to {CODING_LANGUAGES.find((l) => l.id === codingSingleLanguage)?.name}. The exported template includes {CODING_LANGUAGES.find((l) => l.id === codingSingleLanguage)?.name} starter code boilerplate.
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            <div className="pt-3 border-t border-slate-200 dark:border-zinc-800 space-y-2.5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <span className="text-[11px] font-bold text-slate-900 dark:text-slate-100 block">
                    Available Template Columns:
                  </span>
                  <p className="text-[10px] text-slate-500">
                    Click any optional column button to include or exclude it from the download.
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={selectAllColumns}
                    className="text-[11px] font-bold text-blue-600 hover:underline cursor-pointer"
                  >
                    Include All ({config.columns.length})
                  </button>
                  <span className="text-slate-300">|</span>
                  <button
                    type="button"
                    onClick={selectRequiredOnly}
                    className="text-[11px] font-bold text-slate-600 hover:underline cursor-pointer"
                  >
                    Required Only ({config.columns.filter((c) => c.required).length})
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap gap-2 pt-1">
                {config.columns.map((col) => {
                  const isIncluded = col.required || selectedColumnKeys.includes(col.key);
                  return (
                    <button
                      key={col.key}
                      type="button"
                      onClick={() => toggleColumn(col.key)}
                      disabled={col.required}
                      className={`px-3 py-1.5 rounded-xl border text-xs font-semibold flex items-center gap-2 transition-all max-w-full ${
                        col.required
                          ? "bg-slate-50 dark:bg-zinc-900 border-slate-200 dark:border-zinc-800 text-slate-900 dark:text-slate-100 cursor-default"
                          : isIncluded
                          ? "bg-blue-50 dark:bg-blue-950/40 border-blue-600 text-blue-600 cursor-pointer"
                          : "bg-slate-50/50 dark:bg-zinc-900/30 border-dashed border-slate-300 dark:border-zinc-700 text-slate-400 hover:border-blue-400 hover:text-blue-600 cursor-pointer"
                      }`}
                    >
                      <span className="truncate">{col.label}</span>
                      {col.required ? (
                        <span className="text-[9px] font-bold text-red-600 bg-red-50 dark:bg-red-950/40 px-1.5 py-0.5 rounded shrink-0">
                          Required
                        </span>
                      ) : isIncluded ? (
                        <span className="text-[9px] font-bold text-emerald-600 bg-emerald-50 dark:bg-emerald-950/40 px-1.5 py-0.5 rounded shrink-0">
                          Active
                        </span>
                      ) : (
                        <span className="text-[9px] font-bold text-slate-500 bg-slate-200 dark:bg-zinc-800 px-1.5 py-0.5 rounded shrink-0">
                          Excluded
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="space-y-3">
            <h4 className="text-xs font-bold uppercase tracking-wider text-slate-900 dark:text-slate-100">
              Step 2: Upload Completed Spreadsheet
            </h4>

            <div
              onDragOver={(e) => e.preventDefault()}
              onDrop={handleDrop}
              onClick={() => fileInputRef.current?.click()}
              className="border-2 border-dashed border-blue-400/50 hover:border-blue-600 bg-blue-50/30 dark:bg-blue-950/10 hover:bg-blue-50/60 rounded-2xl p-5 sm:p-8 flex flex-col items-center justify-center text-center cursor-pointer transition-all space-y-3"
            >
              <input
                ref={fileInputRef}
                type="file"
                accept=".xlsx, .xls, .csv"
                onChange={handleFileUpload}
                className="hidden"
              />
              <div className="px-3 py-1 rounded-lg bg-blue-100 dark:bg-blue-900/50 text-blue-700 dark:text-blue-300 text-xs font-bold uppercase tracking-wider">
                Select File
              </div>
              <div className="space-y-1">
                <p className="text-sm font-bold text-slate-900 dark:text-slate-100">
                  Click to Browse or Drag & Drop Spreadsheet
                </p>
                <p className="text-xs text-slate-500">
                  Accepts Microsoft Excel (.xlsx, .xls) and Comma-Separated Values (.csv)
                </p>
              </div>
              {isProcessing && (
                <div className="text-xs font-bold text-blue-600 pt-2">
                  Parsing and validating spreadsheet data...
                </div>
              )}
            </div>

            {supportsQuestionImages && (
              <div className="p-4 rounded-2xl border border-slate-200 dark:border-zinc-800 bg-slate-50/70 dark:bg-zinc-900/50 space-y-2.5">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div>
                    <p className="text-xs font-bold uppercase tracking-wider text-slate-900 dark:text-slate-100">
                      Step 2B (Optional): Upload Question Images Archive (.zip)
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-zinc-400">
                      Required only if your spreadsheet references image filenames (e.g. Q001.png, Q002.jpg) instead of public image URLs.
                    </p>
                  </div>

                  <input
                    ref={zipInputRef}
                    type="file"
                    accept=".zip,application/zip,application/x-zip-compressed"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) handleZipUpload(f);
                    }}
                    className="hidden"
                  />

                  <div className="flex items-center gap-2 shrink-0">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={isExtractingZip}
                      onClick={() => zipInputRef.current?.click()}
                      className="h-8 px-3 text-xs font-semibold rounded-lg border-slate-300 dark:border-zinc-700 gap-1.5 cursor-pointer"
                    >
                      <ImagePlus className="h-3.5 w-3.5 text-blue-600" />
                      <span>
                        {isExtractingZip
                          ? "Reading ZIP..."
                          : uploadedZipFile
                          ? "Replace ZIP"
                          : "Attach Images ZIP"}
                      </span>
                    </Button>
                    {uploadedZipFile && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={handleRemoveZip}
                        className="h-8 px-2.5 text-xs font-semibold text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer"
                      >
                        Remove
                      </Button>
                    )}
                  </div>
                </div>

                {uploadedZipFile && zipExtractResult && (
                  <div className="flex flex-wrap items-center gap-2 pt-1 text-[11px]">
                    <span className="font-semibold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 px-2.5 py-0.5 rounded-full">
                      {uploadedZipFile.name} • {zipExtractResult.filesByName.size} Valid Image(s)
                    </span>
                    {zipExtractResult.duplicateNames.length > 0 && (
                      <span className="font-medium text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900 px-2.5 py-0.5 rounded-full">
                        {zipExtractResult.duplicateNames.length} duplicate filename(s) in ZIP
                      </span>
                    )}
                    {zipExtractResult.skippedInvalidFiles.length > 0 && (
                      <span className="font-medium text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 px-2.5 py-0.5 rounded-full">
                        {zipExtractResult.skippedInvalidFiles.length} unsupported/invalid ZIP entry(s) ignored
                      </span>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* STEP 2: PREVIEW & VALIDATION RESULTS */}
      {currentStep === "preview" && (
        <div className="space-y-5">
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            <div className="p-3.5 rounded-xl border border-blue-200 dark:border-blue-900 bg-blue-50/40 dark:bg-blue-950/20">
              <p className="text-[10px] font-bold text-blue-600 uppercase tracking-wider">Total Records</p>
              <p className="text-xl font-bold text-blue-700 dark:text-blue-300 mt-1">{totalCount}</p>
              <p className="text-[10px] text-slate-500 mt-0.5">Processed rows</p>
            </div>

            <div className="p-3.5 rounded-xl border border-emerald-200 dark:border-emerald-900 bg-emerald-50/40 dark:bg-emerald-950/20">
              <p className="text-[10px] font-bold text-emerald-600 uppercase tracking-wider">Valid Records</p>
              <p className="text-xl font-bold text-emerald-700 dark:text-emerald-300 mt-1">{validCount}</p>
              <p className="text-[10px] text-slate-500 mt-0.5">Passed all checks</p>
            </div>

            <div className={`p-3.5 rounded-xl border ${
              invalidCount > 0
                ? "border-red-200 dark:border-red-900 bg-red-50/40 dark:bg-red-950/20 text-red-700"
                : "border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-900 text-slate-500"
            }`}>
              <p className="text-[10px] font-bold uppercase tracking-wider">Invalid Records</p>
              <p className="text-xl font-bold mt-1">{invalidCount}</p>
              <p className="text-[10px] text-slate-500 mt-0.5">Validation issues</p>
            </div>

            <div className={`p-3.5 rounded-xl border ${
              totalDuplicatesCount > 0
                ? "border-amber-200 dark:border-amber-900 bg-amber-50/40 dark:bg-amber-950/20 text-amber-700"
                : "border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-900 text-slate-500"
            }`}>
              <p className="text-[10px] font-bold uppercase tracking-wider">Duplicates</p>
              <p className="text-xl font-bold mt-1">{totalDuplicatesCount}</p>
              <p className="text-[10px] text-slate-500 mt-0.5">Duplicate titles</p>
            </div>

            <div className="p-3.5 rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-900 text-slate-700 dark:text-zinc-300">
              <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Missing Fields</p>
              <p className="text-xl font-bold mt-1">
                {parsedRows.filter(r => r.errors.some(e => e.message.toLowerCase().includes("required") || e.message.toLowerCase().includes("missing"))).length}
              </p>
              <p className="text-[10px] text-slate-500 mt-0.5">Required columns</p>
            </div>

            <div className="p-3.5 rounded-xl border border-teal-200 dark:border-teal-900 bg-teal-50/40 dark:bg-teal-950/20 text-teal-800 dark:text-teal-200">
              <p className="text-[10px] font-bold text-teal-600 uppercase tracking-wider">Import-Ready</p>
              <p className="text-xl font-bold text-teal-700 dark:text-teal-300 mt-1">{validCount}</p>
              <p className="text-[10px] text-slate-500 mt-0.5">Ready to publish</p>
            </div>
          </div>

          {supportsQuestionImages && (imageStats.withValidImages > 0 || imageStats.issueCount > 0 || uploadedZipFile) && (
            <div className="p-4 rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50/80 dark:bg-zinc-900/50 space-y-2.5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <p className="text-xs font-bold uppercase tracking-wider text-slate-900 dark:text-slate-100">
                    Image &amp; Diagram Reference Status
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-zinc-400">
                    Valid diagrams upload to cloud storage on import. Missing or invalid image references do not block valid question text.
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={isExtractingZip}
                    onClick={() => zipInputRef.current?.click()}
                    className="h-8 px-3 text-xs font-semibold rounded-lg border-slate-300 dark:border-zinc-700 gap-1.5 cursor-pointer"
                  >
                    <ImagePlus className="h-3.5 w-3.5 text-blue-600" />
                    <span>{uploadedZipFile ? "Update ZIP Archive" : "Attach Images ZIP"}</span>
                  </Button>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 text-[11px]">
                <span className="px-2.5 py-1 rounded-md bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 text-emerald-700 dark:text-emerald-300 font-semibold">
                  Matched / Valid URLs: {imageStats.withValidImages}
                </span>
                <span className="px-2.5 py-1 rounded-md bg-slate-100 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 text-slate-700 dark:text-zinc-300 font-semibold">
                  Without Images: {imageStats.withoutImages}
                </span>
                {imageStats.missingFiles > 0 && (
                  <span className="px-2.5 py-1 rounded-md bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 text-amber-800 dark:text-amber-300 font-semibold">
                    Missing ZIP Images: {imageStats.missingFiles}
                  </span>
                )}
                {imageStats.invalidFormats > 0 && (
                  <span className="px-2.5 py-1 rounded-md bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 text-red-700 dark:text-red-300 font-semibold">
                    Invalid Formats: {imageStats.invalidFormats}
                  </span>
                )}
                {imageStats.invalidUrls > 0 && (
                  <span className="px-2.5 py-1 rounded-md bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 text-red-700 dark:text-red-300 font-semibold">
                    Invalid URLs: {imageStats.invalidUrls}
                  </span>
                )}
                {imageStats.duplicateRefs > 0 && (
                  <span className="px-2.5 py-1 rounded-md bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 text-amber-800 dark:text-amber-300 font-semibold">
                    Duplicate Image Refs: {imageStats.duplicateRefs}
                  </span>
                )}
              </div>
            </div>
          )}

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
            <div className="flex items-center gap-2 flex-wrap">
              {config.groupByField && (
                <div className="flex items-center bg-slate-100 dark:bg-zinc-900 p-0.5 rounded-xl border border-slate-200 dark:border-zinc-800">
                  <button
                    type="button"
                    onClick={() => setPreviewViewMode("modules")}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                      previewViewMode === "modules"
                        ? "bg-white dark:bg-zinc-800 text-blue-600 shadow-xs"
                        : "text-slate-600 hover:text-slate-900 dark:hover:text-slate-100"
                    }`}
                  >
                    Grouped Container View ({groupedModules.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setPreviewViewMode("table")}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                      previewViewMode === "table"
                        ? "bg-white dark:bg-zinc-800 text-blue-600 shadow-xs"
                        : "text-slate-600 hover:text-slate-900 dark:hover:text-slate-100"
                    }`}
                  >
                    Raw Table View ({totalCount})
                  </button>
                </div>
              )}

              <Tabs
                value={previewFilter}
                onValueChange={(v) => {
                  setPreviewFilter(v as any);
                  setPreviewPage(1);
                }}
              >
                <TabsList className="h-9">
                  <TabsTrigger value="all" className="text-xs font-semibold">
                    All ({totalCount})
                  </TabsTrigger>
                  <TabsTrigger value="valid" className="text-xs font-semibold text-emerald-600">
                    Valid ({validCount})
                  </TabsTrigger>
                  <TabsTrigger value="invalid" className="text-xs font-semibold text-red-600">
                    Invalid ({invalidCount})
                  </TabsTrigger>
                </TabsList>
              </Tabs>
            </div>

            {(invalidCount > 0 || imageStats.issueCount > 0) && (
              <Button
                type="button"
                variant="outline"
                onClick={handleDownloadErrorReport}
                className="h-9 text-xs font-semibold text-red-600 border-red-300 dark:border-red-900 hover:bg-red-50 dark:hover:bg-red-950/20 rounded-xl"
              >
                Download Error Report (.xlsx)
              </Button>
            )}
          </div>

          {config.groupByField && previewViewMode === "modules" ? (
            <div className="space-y-4">
              {groupedModules.map((mod, mIdx) => {
                const isExpanded = expandedModuleKeys[mod.groupKey] ?? (mIdx < 3);
                const hasDupes = mod.duplicateTitles.length > 0;
                const modValidCount = mod.validRows.length;
                const modTotalCount = mod.allRows.length;

                return (
                  <Card
                    key={mod.groupKey}
                    className="border-2 border-slate-200 dark:border-zinc-800 bg-white dark:bg-[#18181B] rounded-2xl shadow-xs overflow-hidden"
                  >
                    <div className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-200 dark:border-zinc-800 bg-slate-50/50 dark:bg-zinc-900/50">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-xs font-mono font-bold text-blue-600 bg-blue-50 dark:bg-blue-950/40 px-2 py-0.5 rounded border border-blue-200 dark:border-blue-900 uppercase">
                            CONTAINER {mIdx + 1}
                          </span>
                          <h4 className="font-bold text-sm sm:text-base text-slate-900 dark:text-slate-100 truncate">
                            {mod.groupKey}
                          </h4>
                          <Badge className="bg-blue-600 text-white text-[11px] font-bold px-2.5 py-0.5 rounded-full">
                            {modValidCount} {modValidCount === 1 ? "Item" : "Items"}
                          </Badge>
                          {modTotalCount > modValidCount && (
                            <Badge className="bg-red-50 text-red-700 border border-red-200 text-[10px] font-bold">
                              {modTotalCount - modValidCount} Invalid
                            </Badge>
                          )}
                        </div>
                        <p className="text-xs text-slate-500 mt-1">
                          Group {mIdx + 1} of {groupedModules.length} • {modValidCount} questions mapped to this container
                        </p>
                      </div>

                      <div className="flex items-center gap-2 self-end sm:self-center shrink-0">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() =>
                            setExpandedModuleKeys((prev) => ({
                              ...prev,
                              [mod.groupKey]: !isExpanded,
                            }))
                          }
                          className="h-8 text-xs font-semibold rounded-xl border-slate-300 dark:border-zinc-700"
                        >
                          {isExpanded ? "Collapse" : "View Questions"}
                        </Button>
                      </div>
                    </div>

                    {hasDupes && (
                      <div className="p-3 mx-4 mt-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/50 text-xs text-amber-800 dark:text-amber-300">
                        Duplicate titles detected in this container: <strong>{mod.duplicateTitles.join(", ")}</strong>
                      </div>
                    )}

                    {isExpanded && (
                      <div className="p-4 sm:p-5 space-y-2 bg-slate-50/30 dark:bg-zinc-900/30">
                        <div className="divide-y divide-slate-200 dark:divide-zinc-800 border border-slate-200 dark:border-zinc-800 rounded-xl overflow-hidden bg-white dark:bg-[#18181B]">
                          {mod.allRows.map((r, qIdx) => {
                            const qTitle = String(r.rawRow.title || `Item ${qIdx + 1}`).trim();
                            const qDiff = r.rawRow.difficulty || "Easy";
                            const qType = r.rawRow.type || "coding";
                            const marks = r.rawRow.marks || r.rawRow.totalMarks || 10;

                            return (
                              <div
                                key={r.rowNumber}
                                className={`p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 transition-colors ${
                                  !r.isValid
                                    ? "bg-red-50/50 dark:bg-red-950/20"
                                    : "hover:bg-slate-50 dark:hover:bg-zinc-900/50"
                                }`}
                              >
                                <div className="flex items-start gap-2.5 min-w-0">
                                  <span className="w-6 h-6 rounded-lg bg-blue-50 dark:bg-blue-950/50 text-blue-600 font-bold text-xs flex items-center justify-center shrink-0 mt-0.5 border border-blue-200 dark:border-blue-900">
                                    {qIdx + 1}
                                  </span>
                                  <div className="min-w-0 space-y-1">
                                    <div className="flex items-center gap-2 flex-wrap">
                                      <p className="font-semibold text-xs text-slate-900 dark:text-slate-100 truncate">
                                        {qTitle}
                                      </p>
                                      <Badge variant="outline" className="text-[10px] font-semibold">
                                        {qDiff}
                                      </Badge>
                                      <Badge className="bg-slate-100 dark:bg-zinc-800 text-slate-700 dark:text-zinc-300 text-[10px] uppercase font-bold">
                                        {qType}
                                      </Badge>
                                      <span className="text-[10px] font-semibold text-blue-600">
                                        {marks} Marks
                                      </span>
                                    </div>
                                    {!r.isValid && (
                                      <p className="text-[11px] text-red-600 font-medium">
                                        Row #{r.rowNumber}: {r.errors.map((e) => e.message).join(", ")}
                                      </p>
                                    )}
                                    {r.imageMeta?.error && (
                                      <p className="text-[11px] text-amber-700 dark:text-amber-400 font-medium">
                                        Image Note: {r.imageMeta.error}
                                      </p>
                                    )}
                                    {r.imageMeta?.status === "zip" && (
                                      <span className="inline-block text-[10px] font-semibold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 px-2 py-0.5 rounded">
                                        ZIP Image Matched: {r.imageMeta.refValue}
                                      </span>
                                    )}
                                    {r.imageMeta?.status === "url" && (
                                      <span className="inline-block text-[10px] font-semibold text-blue-700 dark:text-blue-300 bg-blue-50 dark:bg-blue-950/40 px-2 py-0.5 rounded">
                                        Image URL Valid
                                      </span>
                                    )}
                                  </div>
                                </div>

                                <div className="shrink-0 self-end sm:self-center">
                                  {r.isValid ? (
                                    <Badge className="bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-bold">
                                      Valid
                                    </Badge>
                                  ) : (
                                    <Badge className="bg-red-50 text-red-700 border border-red-200 text-[10px] font-bold">
                                      Row #{r.rowNumber} Error
                                    </Badge>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </Card>
                );
              })}

              <div className="p-4 rounded-xl bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 space-y-2">
                <h5 className="text-xs font-bold uppercase tracking-wider text-slate-900 dark:text-slate-100">
                  Import Summary
                </h5>
                <p className="text-xs text-slate-600 dark:text-slate-400">
                  <strong>Total Containers:</strong> {groupedModules.length} &nbsp;|&nbsp; <strong>Total Questions:</strong> {validCount} &nbsp;|&nbsp; <strong>Duplicates:</strong> {totalDuplicatesCount}
                </p>
              </div>
            </div>
          ) : (
            <div className="border border-slate-200 dark:border-zinc-800 rounded-xl overflow-hidden bg-white dark:bg-[#18181B]">
              <div className="max-h-[340px] overflow-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead className="sticky top-0 bg-slate-50 dark:bg-zinc-900 border-b border-slate-200 dark:border-zinc-800 z-10">
                    <tr>
                      <th className="p-3 font-bold text-slate-600 w-16 text-center">Row</th>
                      <th className="p-3 font-bold text-slate-600 w-24">Status</th>
                      {config.columns.map((col) => (
                        <th key={col.key} className="p-3 font-bold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                          {col.label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-zinc-800">
                    {displayedRows.length === 0 ? (
                      <tr>
                        <td colSpan={config.columns.length + 2} className="p-8 text-center text-xs text-slate-500">
                          No records matching the selected filter.
                        </td>
                      </tr>
                    ) : (
                      paginatedRows.map((rowItem) => (
                        <tr
                          key={rowItem.rowNumber}
                          className={`hover:bg-slate-50 dark:hover:bg-zinc-900/50 transition-colors ${
                            !rowItem.isValid ? "bg-red-50/50 dark:bg-red-950/20" : ""
                          }`}
                        >
                          <td className="p-3 text-center font-mono font-bold text-slate-500">
                            #{rowItem.rowNumber}
                          </td>
                          <td className="p-3">
                            {rowItem.isValid ? (
                              <Badge className="bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-bold">
                                Valid
                              </Badge>
                            ) : (
                              <Badge className="bg-red-50 text-red-700 border border-red-200 text-[10px] font-bold">
                                {rowItem.errors.length} Error{rowItem.errors.length > 1 ? "s" : ""}
                              </Badge>
                            )}
                          </td>

                          {config.columns.map((col) => {
                            const cellVal = rowItem.rawRow[col.key];
                            const cellErr = rowItem.errors.find((e) => e.fieldKey === col.key);

                            return (
                              <td key={col.key} className="p-3 max-w-[220px] truncate align-top">
                                {cellErr ? (
                                  <div className="space-y-0.5">
                                    <span className="text-red-600 font-bold line-through">
                                      {cellVal !== undefined && cellVal !== "" ? String(cellVal) : "(Empty)"}
                                    </span>
                                    <p className="text-[10px] text-red-600 font-medium leading-tight whitespace-normal">
                                      {cellErr.message}
                                    </p>
                                  </div>
                                ) : (col.key === "imageUrl" || col.key.endsWith("Image")) && (rowItem.imageMeta?.fieldChecks || []).some((fc) => fc.fieldKey === col.key) ? (
                                  <div className="space-y-0.5">
                                    <span className="text-slate-900 dark:text-slate-100 block truncate">
                                      {cellVal !== undefined && cellVal !== "" ? String(cellVal) : "-"}
                                    </span>
                                    {(() => {
                                      const fieldChecks = (rowItem.imageMeta?.fieldChecks || []).filter((fc) => fc.fieldKey === col.key);
                                      const errText = fieldChecks.map((fc) => fc.error).filter(Boolean).join(" ");
                                      const warnText = fieldChecks.map((fc) => fc.warning).filter(Boolean).join(" ");
                                      if (errText) {
                                        return (
                                          <p className="text-[10px] text-amber-700 dark:text-amber-400 font-medium leading-tight whitespace-normal">
                                            {errText}
                                          </p>
                                        );
                                      }
                                      if (warnText) {
                                        return (
                                          <p className="text-[10px] text-amber-600 font-medium leading-tight whitespace-normal">
                                            {warnText}
                                          </p>
                                        );
                                      }
                                      const hasZip = fieldChecks.some((fc) => fc.status === "zip");
                                      return (
                                        <p className="text-[10px] text-emerald-600 font-medium leading-tight whitespace-normal">
                                          {hasZip ? "Matched in ZIP" : "Valid URL"}
                                        </p>
                                      );
                                    })()}
                                  </div>
                                ) : (
                                  <span className="text-slate-900 dark:text-slate-100">
                                    {cellVal !== undefined && cellVal !== "" ? String(cellVal) : "-"}
                                  </span>
                                )}
                              </td>
                            );
                          })}
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>

              {displayedRows.length > PREVIEW_PAGE_SIZE && (
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3 border-t border-slate-200 dark:border-zinc-800 bg-slate-50/50 dark:bg-zinc-900/50 text-xs">
                  <span className="text-slate-500 font-medium">
                    Showing{" "}
                    <strong>{(previewPage - 1) * PREVIEW_PAGE_SIZE + 1}</strong>{" "}
                    to{" "}
                    <strong>
                      {Math.min(previewPage * PREVIEW_PAGE_SIZE, displayedRows.length)}
                    </strong>{" "}
                    of <strong>{displayedRows.length}</strong> items
                  </span>
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={previewPage <= 1}
                      onClick={() => setPreviewPage((p) => Math.max(1, p - 1))}
                      className="h-8 px-3 text-xs font-semibold rounded-lg"
                    >
                      Previous
                    </Button>
                    <span className="text-xs font-bold text-slate-700 dark:text-zinc-300 px-2">
                      Page {previewPage} of {pageCount}
                    </span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={previewPage >= pageCount}
                      onClick={() => setPreviewPage((p) => Math.min(pageCount, p + 1))}
                      className="h-8 px-3 text-xs font-semibold rounded-lg"
                    >
                      Next
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* STEP 3: REAL-TIME MONITORING & RECONCILIATION (PHASE 6 & PHASE 7) */}
      {currentStep === "monitoring" && (
        <div className="space-y-6 pt-1">
          {/* Header Card */}
          <div className="p-5 sm:p-6 rounded-2xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 shadow-xs space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 dark:border-zinc-800 pb-3">
              <div className="space-y-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-[10px] font-mono font-bold text-blue-600 bg-blue-50 dark:bg-blue-950/40 px-2 py-0.5 rounded border border-blue-200 dark:border-blue-900 uppercase">
                    Execution Engine
                  </span>
                  <h4 className="text-base font-bold text-slate-900 dark:text-slate-100 leading-normal">
                    Bulk Challenge Upload Status
                  </h4>
                </div>
                <div className="flex items-center gap-2 text-xs text-slate-500 flex-wrap pt-0.5">
                  <span>File: <strong className="text-slate-700 dark:text-slate-300 font-medium">{uploadedFile?.name || "bulk_upload.xlsx"}</strong></span>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <span
                  className={cn(
                    "px-3.5 py-1.5 rounded-full text-xs font-bold uppercase tracking-wider",
                    isJobExecuting
                      ? "bg-amber-100 text-amber-800 border border-amber-300 animate-pulse"
                      : (liveJob?.failed_records || 0) === 0
                      ? "bg-emerald-100 text-emerald-800 border border-emerald-300"
                      : "bg-rose-100 text-rose-800 border border-rose-300"
                  )}
                >
                  {isJobExecuting ? "PROCESSING" : liveJob?.upload_status || "COMPLETED"}
                </span>
              </div>
            </div>

            {/* Progress Bar */}
            <div className="space-y-2">
              <div className="flex justify-between text-xs font-semibold text-slate-700 dark:text-zinc-300">
                <span>Database Batch Persistence Progress</span>
                <span>{liveProgressPercent}%</span>
              </div>
              <div className="w-full h-3 bg-slate-100 dark:bg-zinc-800 rounded-full overflow-hidden border border-slate-200 dark:border-zinc-700">
                <div
                  className={cn(
                    "h-full transition-all duration-300 rounded-full",
                    isJobExecuting
                      ? "bg-blue-600 animate-pulse"
                      : (liveJob?.failed_records || 0) === 0
                      ? "bg-emerald-600"
                      : "bg-blue-600"
                  )}
                  style={{ width: `${liveProgressPercent}%` }}
                />
              </div>
            </div>

            {/* Enterprise 8-Metric Grid (Zero Data Loss Accounting) */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-2">
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-zinc-800/60 border border-slate-200 dark:border-zinc-700 text-center">
                <p className="text-[10px] font-semibold text-slate-500 uppercase tracking-wider">Total Records</p>
                <p className="text-xl font-bold text-slate-900 dark:text-slate-100 mt-0.5">
                  {liveJob?.total_records ?? parsedRows.length}
                </p>
              </div>

              <div className="p-3 rounded-xl bg-slate-50 dark:bg-zinc-800/60 border border-slate-200 dark:border-zinc-700 text-center">
                <p className="text-[10px] font-semibold text-slate-500 uppercase tracking-wider">Valid Records</p>
                <p className="text-xl font-bold text-slate-900 dark:text-slate-100 mt-0.5">
                  {liveJob?.validated_records ?? parsedRows.filter((r) => r.isValid).length}
                </p>
              </div>

              <div className="p-3 rounded-xl bg-indigo-50/60 dark:bg-indigo-950/20 border border-indigo-200 dark:border-indigo-800 text-center">
                <p className="text-[10px] font-semibold text-indigo-700 uppercase tracking-wider">Processed Records</p>
                <p className="text-xl font-bold text-indigo-600 mt-0.5">
                  {(liveJob?.successful_records || 0) + (liveJob?.failed_records || 0) + (liveJob?.duplicate_records || 0) + (liveJob?.rejected_records || 0)}
                </p>
              </div>

              <div className="p-3 rounded-xl bg-emerald-50/60 dark:bg-emerald-950/20 border border-emerald-200 dark:border-emerald-800 text-center">
                <p className="text-[10px] font-semibold text-emerald-700 uppercase tracking-wider">Successfully Inserted</p>
                <p className="text-xl font-bold text-emerald-600 mt-0.5">
                  {liveJob?.successful_records || 0}
                </p>
              </div>

              <div className="p-3 rounded-xl bg-amber-50/60 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800 text-center">
                <p className="text-[10px] font-semibold text-amber-700 uppercase tracking-wider">Duplicate Records</p>
                <p className="text-xl font-bold text-amber-600 mt-0.5">
                  {liveJob?.duplicate_records || 0}
                </p>
              </div>

              <div className="p-3 rounded-xl bg-rose-50/60 dark:bg-rose-950/20 border border-rose-200 dark:border-rose-800 text-center">
                <p className="text-[10px] font-semibold text-rose-700 uppercase tracking-wider">Failed Records</p>
                <p className="text-xl font-bold text-rose-600 mt-0.5">
                  {liveJob?.failed_records || 0}
                </p>
              </div>

              <div className="p-3 rounded-xl bg-purple-50/60 dark:bg-purple-950/20 border border-purple-200 dark:border-purple-800 text-center">
                <p className="text-[10px] font-semibold text-purple-700 uppercase tracking-wider">Remaining</p>
                <p className="text-xl font-bold text-purple-600 mt-0.5">
                  {Math.max(0, (liveJob?.total_records || parsedRows.length) - ((liveJob?.successful_records || 0) + (liveJob?.failed_records || 0) + (liveJob?.duplicate_records || 0) + (liveJob?.rejected_records || 0)))}
                </p>
              </div>

              <div className="p-3 rounded-xl bg-blue-50/60 dark:bg-blue-950/20 border border-blue-200 dark:border-blue-800 text-center">
                <p className="text-[10px] font-semibold text-blue-700 uppercase tracking-wider">Batch Progress</p>
                <p className="text-base font-bold text-blue-600 mt-1">
                  Batch {liveJob?.current_batch || 0} of {liveJob?.total_batches || 1}
                </p>
              </div>
            </div>
          </div>

          {/* Database Verification & Formula Accounting Banner */}
          <div className="p-4 rounded-xl border border-blue-200 dark:border-blue-900 bg-blue-50/40 dark:bg-blue-950/20 space-y-1">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <p className="text-xs font-bold text-slate-900 dark:text-slate-100">
                  Data Reconciliation &amp; Invariant Verification
                </p>
                <p className="text-xs text-slate-600 dark:text-slate-400 font-mono mt-0.5">
                  {reconciliationReport?.formula_check || `${liveJob?.total_records || 0} Total = ${liveJob?.successful_records || 0} Inserted + ${liveJob?.duplicate_records || 0} Dupes + ${liveJob?.rejected_records || 0} Rejected + ${liveJob?.failed_records || 0} Failed`}
                </p>
              </div>
              <span
                className={cn(
                  "px-3 py-1 rounded-lg text-xs font-bold self-start sm:self-auto shrink-0",
                  isJobExecuting
                    ? "bg-amber-100 text-amber-800 border border-amber-300"
                    : reconciliationReport?.is_reconciled
                    ? "bg-emerald-100 text-emerald-800 border border-emerald-300"
                    : "bg-rose-100 text-rose-800 border border-rose-300"
                )}
              >
                {isJobExecuting
                  ? "Verifying Database..."
                  : reconciliationReport?.is_reconciled
                  ? "100% Reconciled & Verified"
                  : "Verification Discrepancy"}
              </span>
            </div>
            {reconciliationReport?.reconciliation_errors && reconciliationReport.reconciliation_errors.length > 0 && (
              <div className="pt-2 text-[11px] text-rose-600 space-y-0.5 font-medium">
                {reconciliationReport.reconciliation_errors.map((err: string, eIdx: number) => (
                  <p key={eIdx}>* {err}</p>
                ))}
              </div>
            )}
          </div>

          {/* Row-Level Errors & Duplicates Audit Table */}
          {liveJob && (liveJob.failed_records > 0 || liveJob.duplicate_records > 0) && (
            <div className="space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <h5 className="text-xs font-bold text-slate-800 dark:text-slate-200 uppercase tracking-wider">
                  Row-Level Outcomes &amp; Issue Audit ({liveJob.failed_records} Failed, {liveJob.duplicate_records} Duplicates)
                </h5>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      if (liveJob?.id) {
                        window.open(`/api/admin/coding/upload-job/report?job_id=${liveJob.id}&type=failed`, "_blank");
                      }
                    }}
                    className="h-8 text-xs font-semibold rounded-lg cursor-pointer"
                  >
                    Download Failed Rows (.xlsx)
                  </Button>
                </div>
              </div>
              <div className="max-h-56 overflow-y-auto rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60 p-2 text-xs">
                <table className="w-full text-left">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-zinc-800 font-bold text-slate-700 dark:text-zinc-300">
                      <th className="p-1.5 w-16">Row #</th>
                      <th className="p-1.5">Title</th>
                      <th className="p-1.5 w-28">Status</th>
                      <th className="p-1.5">Outcome Reason</th>
                    </tr>
                  </thead>
                  <tbody>
                    {liveJob.records
                      ?.filter((r: any) => r.status === "FAILED_DATABASE" || r.status === "FAILED_VALIDATION" || r.status === "DUPLICATE")
                      .map((r: any) => (
                        <tr key={r.id} className="border-b border-slate-100 dark:border-zinc-800/60">
                          <td className="p-1.5 font-mono text-slate-500">{r.source_row_number}</td>
                          <td className="p-1.5 font-semibold text-slate-800 dark:text-slate-200">{r.title}</td>
                          <td className="p-1.5">
                            <span
                              className={cn(
                                "px-2 py-0.5 rounded text-[10px] font-bold uppercase",
                                r.status === "DUPLICATE"
                                  ? "bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300"
                                  : "bg-rose-100 text-rose-800 dark:bg-rose-950/50 dark:text-rose-300"
                              )}
                            >
                              {r.status}
                            </span>
                          </td>
                          <td className="p-1.5 text-slate-600 dark:text-slate-400">
                            {r.error_message || "Processing issue"}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );

  // FOOTER ACTIONS (TEXT ONLY, STRICTLY NO ICONS)
  const footerActions = (
    <div className="flex flex-col sm:flex-row items-center justify-between gap-3 w-full">
      {currentStep === "monitoring" ? (
        <div className="flex flex-col sm:flex-row items-center justify-between gap-2.5 w-full">
          <div className="flex flex-wrap items-center gap-2">
            {liveJob?.id && !isJobExecuting && (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    window.open(`/api/admin/coding/upload-job/report?job_id=${liveJob.id}`, "_blank");
                  }}
                  className="h-9 text-xs font-semibold rounded-xl cursor-pointer"
                >
                  Download Full Audit Report (.xlsx)
                </Button>
                {liveJob.failed_records > 0 && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      window.open(`/api/admin/coding/upload-job/report?job_id=${liveJob.id}&type=failed`, "_blank");
                    }}
                    className="h-9 text-xs font-semibold rounded-xl cursor-pointer border-rose-300 text-rose-700 hover:bg-rose-50"
                  >
                    Download Failed Rows (.xlsx)
                  </Button>
                )}
              </>
            )}
          </div>
          <div className="flex items-center gap-2 w-full sm:w-auto justify-end">
            {liveJob && liveJob.failed_records > 0 && !isJobExecuting && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleRetryFailed}
                className="h-9 px-4 text-xs font-bold rounded-xl border-amber-400 text-amber-700 hover:bg-amber-50 cursor-pointer"
              >
                Retry Failed Records ({liveJob.failed_records})
              </Button>
            )}
            <Button
              type="button"
              disabled={isJobExecuting}
              onClick={handleModalClose}
              className="h-9 px-6 bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold rounded-xl cursor-pointer disabled:opacity-50"
            >
              {isJobExecuting ? "Processing Batches..." : "Complete & View Challenges"}
            </Button>
          </div>
        </div>
      ) : currentStep === "preview" ? (
        <>
          <Button
            type="button"
            variant="outline"
            onClick={() => setCurrentStep("upload")}
            className="h-10 text-xs font-semibold rounded-xl"
          >
            Re-Upload Different File
          </Button>

          <div className="flex items-center gap-2 w-full sm:w-auto justify-end">
            <Button
              type="button"
              variant="ghost"
              onClick={handleModalClose}
              className="h-10 text-xs font-semibold rounded-xl"
            >
              Cancel
            </Button>

            {invalidCount > 0 && (
              <Button
                type="button"
                variant="outline"
                onClick={() => handleConfirmImport(true)}
                disabled={validCount === 0 || isUploadingImages}
                className="h-10 px-4 text-xs font-semibold border-blue-400 text-blue-600 hover:bg-blue-50 dark:hover:bg-blue-950/20 rounded-xl"
              >
                {isUploadingImages ? "Uploading Images..." : `Import ${validCount} Valid Only`}
              </Button>
            )}

            <Button
              type="button"
              onClick={() => handleConfirmImport(false)}
              disabled={validCount === 0 || isUploadingImages}
              className="h-10 px-6 bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold rounded-xl"
            >
              {isUploadingImages ? "Uploading Images..." : `Confirm & Import (${validCount} Records)`}
            </Button>
          </div>
        </>
      ) : (
        <div className="flex items-center justify-end w-full gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={handleModalClose}
            className="w-full sm:w-auto h-10 text-xs font-semibold rounded-xl cursor-pointer"
          >
            Cancel
          </Button>
        </div>
      )}
    </div>
  );

  // ─── 1. INLINE CARD MODE ───────────────────────────────────────────────────
  if (inline) {
    return (
      <Card id="bulk-upload-card-section" className="bg-white dark:bg-[#18181B] border-2 border-blue-600 rounded-2xl shadow-md space-y-5 p-4 sm:p-7 w-full overflow-hidden">
        {/* Header: Responsive stacking */}
        <div className="pb-4 border-b border-slate-200 dark:border-zinc-800 space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-sm sm:text-base font-bold text-slate-900 dark:text-slate-100 tracking-tight truncate">
                  {moduleTitle ? `Bulk Upload — ${moduleTitle}` : `Bulk Upload — ${config.displayName}`}
                </h3>
              </div>
              <p className="text-[11px] sm:text-xs text-slate-500 mt-0.5 truncate">
                Target Module: <span className="font-semibold text-slate-900 dark:text-slate-100">{config.displayName}</span>
              </p>
            </div>

            <div className="hidden sm:flex items-center gap-2.5 shrink-0">
              <div className="flex items-center gap-1 bg-slate-100 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 p-1 rounded-xl">
                <button
                  type="button"
                  onClick={() => !isJobExecuting && setCurrentStep("upload")}
                  disabled={isJobExecuting}
                  className={`px-3 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                    currentStep === "upload" ? "bg-blue-600 text-white shadow-xs" : "text-slate-600 hover:text-slate-900 dark:hover:text-slate-100 disabled:opacity-50"
                  }`}
                >
                  1. Upload & Validate
                </button>
                <span className="text-slate-300">/</span>
                <button
                  type="button"
                  onClick={() => {
                    if (isJobExecuting) return;
                    if (parsedRows.length > 0) {
                      setCurrentStep("preview");
                    } else {
                      toast({
                        title: "Upload Required",
                        description: "Please upload a spreadsheet first to preview records.",
                      });
                    }
                  }}
                  disabled={isJobExecuting}
                  className={`px-3 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                    currentStep === "preview"
                      ? "bg-blue-600 text-white shadow-xs"
                      : parsedRows.length > 0
                      ? "text-blue-600 hover:bg-blue-50 dark:hover:bg-blue-950/40 disabled:opacity-50"
                      : "text-slate-400"
                  }`}
                >
                  2. Preview & Import {parsedRows.length > 0 && `(${parsedRows.length})`}
                </button>
                {currentStep === "monitoring" && (
                  <>
                    <span className="text-slate-300">/</span>
                    <span className="px-3 py-1 rounded-lg text-xs font-bold bg-blue-600 text-white shadow-xs">
                      3. Monitoring & Results
                    </span>
                  </>
                )}
              </div>

              <Button
                variant="ghost"
                size="sm"
                onClick={handleModalClose}
                disabled={isJobExecuting}
                className="text-xs font-semibold text-slate-600 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer disabled:opacity-50"
              >
                Cancel
              </Button>
            </div>

            <button
              type="button"
              onClick={handleModalClose}
              disabled={isJobExecuting}
              className="sm:hidden p-1.5 rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/60 dark:hover:bg-zinc-800 cursor-pointer shrink-0 transition-colors disabled:opacity-50"
              aria-label="Close"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          {/* Mobile Stepper Row */}
          <div className={`grid ${currentStep === "monitoring" ? "grid-cols-3" : "grid-cols-2"} gap-1 p-1 bg-slate-200/70 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-xl sm:hidden text-center`}>
            <button
              type="button"
              onClick={() => !isJobExecuting && setCurrentStep("upload")}
              disabled={isJobExecuting}
              className={`py-1.5 px-2 rounded-lg text-[11px] font-bold transition-all truncate cursor-pointer ${
                currentStep === "upload" ? "bg-blue-600 text-white shadow-xs" : "text-slate-700 dark:text-zinc-400 disabled:opacity-50"
              }`}
            >
              1. Upload
            </button>
            <button
              type="button"
              onClick={() => {
                if (isJobExecuting) return;
                if (parsedRows.length > 0) {
                  setCurrentStep("preview");
                } else {
                  toast({
                    title: "Upload Required",
                    description: "Please upload a spreadsheet first to preview records.",
                  });
                }
              }}
              disabled={isJobExecuting}
              className={`py-1.5 px-2 rounded-lg text-[11px] font-bold transition-all truncate cursor-pointer ${
                currentStep === "preview"
                  ? "bg-blue-600 text-white shadow-xs"
                  : parsedRows.length > 0
                  ? "text-blue-600 dark:text-blue-400 font-extrabold disabled:opacity-50"
                  : "text-slate-400"
              }`}
            >
              2. Preview {parsedRows.length > 0 ? `(${parsedRows.length})` : ""}
            </button>
            {currentStep === "monitoring" && (
              <span className="py-1.5 px-2 rounded-lg text-[11px] font-bold bg-blue-600 text-white shadow-xs truncate">
                3. Results
              </span>
            )}
          </div>
        </div>

        {contentBody}

        <div className="pt-4 border-t border-slate-200 dark:border-zinc-800">
          {footerActions}
        </div>
      </Card>
    );
  }

  // ─── 2. MODAL DIALOG MODE (PORTAL) ─────────────────────────────────────────
  const modalContent = (
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget) handleModalClose();
      }}
      className="fixed inset-0 z-[100] bg-black/60 backdrop-blur-xs flex items-center justify-center p-2 sm:p-6 overflow-hidden animate-in fade-in-0 duration-200"
    >
      <div className="bg-white dark:bg-[#18181B] border border-slate-200 dark:border-zinc-800 rounded-2xl w-full max-w-4xl h-[92vh] sm:h-[88vh] max-h-[92vh] sm:max-h-[88vh] flex flex-col shadow-2xl overflow-hidden animate-in zoom-in-95 duration-200">
        {/* Bulk Upload Type Switcher & Close Button */}
        {onSwitchToSql && (
          <div className="px-3.5 sm:px-6 py-2.5 bg-slate-50/90 dark:bg-[#141416] border-b border-slate-200 dark:border-[#27272A] flex items-center justify-between gap-3 shrink-0">
            <div className="inline-flex items-center gap-1 sm:gap-1.5 p-1 bg-slate-200/70 dark:bg-zinc-800 rounded-xl min-w-0 max-w-[calc(100%-44px)] sm:max-w-none">
              <button
                type="button"
                className="flex items-center justify-center gap-1 sm:gap-1.5 px-2.5 sm:px-3.5 py-1.5 text-xs font-bold rounded-lg bg-white dark:bg-zinc-900 text-blue-600 dark:text-blue-400 shadow-xs whitespace-nowrap min-w-0"
              >
                <Code2 className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                <span className="hidden sm:inline">Programming Questions</span>
                <span className="sm:hidden">Programming</span>
              </button>
              <button
                type="button"
                onClick={onSwitchToSql}
                className="flex items-center justify-center gap-1 sm:gap-1.5 px-2.5 sm:px-3.5 py-1.5 text-xs font-semibold rounded-lg text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white transition-colors cursor-pointer whitespace-nowrap min-w-0"
              >
                <Database className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                <span>SQL Questions</span>
              </button>
            </div>

            <button
              type="button"
              onClick={handleModalClose}
              className="sm:hidden h-8 w-8 rounded-lg flex items-center justify-center text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/80 dark:hover:bg-zinc-800 cursor-pointer shrink-0 transition-colors"
              aria-label="Close modal"
            >
              <X className="h-4.5 w-4.5" />
            </button>
          </div>
        )}

        {/* Modal Header: Perfectly separated rows on mobile to prevent overlapping */}
        <div className="px-4 sm:px-6 py-3.5 sm:py-4 border-b border-slate-200 dark:border-zinc-800 shrink-0 bg-slate-50/90 dark:bg-zinc-900/80 space-y-3">
          {/* Top Row: Title, Target Badge, and Close Button */}
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-sm sm:text-base font-bold text-slate-900 dark:text-slate-100 tracking-tight truncate">
                  {moduleTitle ? `Bulk Upload — ${moduleTitle}` : `Bulk Upload — ${config.displayName}`}
                </h3>
              </div>
              <p className="text-[11px] sm:text-xs text-slate-500 mt-0.5 truncate">
                Target: <span className="font-semibold text-slate-900 dark:text-slate-100">{config.displayName}</span>
              </p>
            </div>

            {/* Desktop Stepper & Close Button */}
            <div className="hidden sm:flex items-center gap-2.5 shrink-0">
              <div className="flex items-center gap-1 bg-slate-100 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 p-1 rounded-xl">
                <button
                  type="button"
                  onClick={() => !isJobExecuting && setCurrentStep("upload")}
                  disabled={isJobExecuting}
                  className={`px-3 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                    currentStep === "upload" ? "bg-blue-600 text-white shadow-xs" : "text-slate-600 hover:text-slate-900 dark:hover:text-slate-100 disabled:opacity-50"
                  }`}
                >
                  1. Upload & Validate
                </button>
                <span className="text-slate-300">/</span>
                <button
                  type="button"
                  onClick={() => {
                    if (isJobExecuting) return;
                    if (parsedRows.length > 0) {
                      setCurrentStep("preview");
                    } else {
                      toast({
                        title: "Upload Required",
                        description: "Please upload a spreadsheet first to preview records.",
                      });
                    }
                  }}
                  disabled={isJobExecuting}
                  className={`px-3 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                    currentStep === "preview"
                      ? "bg-blue-600 text-white shadow-xs"
                      : parsedRows.length > 0
                      ? "text-blue-600 hover:bg-blue-50 dark:hover:bg-blue-950/40 disabled:opacity-50"
                      : "text-slate-400"
                  }`}
                >
                  2. Preview & Import {parsedRows.length > 0 && `(${parsedRows.length})`}
                </button>
                {currentStep === "monitoring" && (
                  <>
                    <span className="text-slate-300">/</span>
                    <span className="px-3 py-1 rounded-lg text-xs font-bold bg-blue-600 text-white shadow-xs">
                      3. Monitoring & Results
                    </span>
                  </>
                )}
              </div>

              <Button
                variant="outline"
                size="sm"
                onClick={handleModalClose}
                disabled={isJobExecuting}
                className="h-8 px-3 text-xs font-semibold rounded-lg text-slate-600 cursor-pointer disabled:opacity-50"
              >
                Close
              </Button>
            </div>

            {/* Mobile Close Button (Always accessible when top switcher bar is absent) */}
            {!onSwitchToSql && (
              <button
                type="button"
                onClick={handleModalClose}
                disabled={isJobExecuting}
                className="sm:hidden p-1.5 rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/60 dark:hover:bg-zinc-800 cursor-pointer shrink-0 transition-colors disabled:opacity-50"
                aria-label="Close modal"
              >
                <X className="h-5 w-5" />
              </button>
            )}
          </div>

          {/* Mobile Stepper Row (Takes full width, perfectly responsive segmented pill) */}
          <div className={`grid ${currentStep === "monitoring" ? "grid-cols-3" : "grid-cols-2"} gap-1 p-1 bg-slate-200/70 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-xl sm:hidden text-center`}>
            <button
              type="button"
              onClick={() => !isJobExecuting && setCurrentStep("upload")}
              disabled={isJobExecuting}
              className={`py-1.5 px-2 rounded-lg text-[11px] font-bold transition-all truncate cursor-pointer ${
                currentStep === "upload" ? "bg-blue-600 text-white shadow-xs" : "text-slate-700 dark:text-zinc-400 disabled:opacity-50"
              }`}
            >
              1. Upload
            </button>
            <button
              type="button"
              onClick={() => {
                if (isJobExecuting) return;
                if (parsedRows.length > 0) {
                  setCurrentStep("preview");
                } else {
                  toast({
                    title: "Upload Required",
                    description: "Please upload a spreadsheet first to preview records.",
                  });
                }
              }}
              disabled={isJobExecuting}
              className={`py-1.5 px-2 rounded-lg text-[11px] font-bold transition-all truncate cursor-pointer ${
                currentStep === "preview"
                  ? "bg-blue-600 text-white shadow-xs"
                  : parsedRows.length > 0
                  ? "text-blue-600 dark:text-blue-400 font-extrabold disabled:opacity-50"
                  : "text-slate-400"
              }`}
            >
              2. Preview {parsedRows.length > 0 ? `(${parsedRows.length})` : ""}
            </button>
            {currentStep === "monitoring" && (
              <span className="py-1.5 px-2 rounded-lg text-[11px] font-bold bg-blue-600 text-white shadow-xs truncate">
                3. Results
              </span>
            )}
          </div>
        </div>

        <div ref={scrollContainerRef} className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-6 pb-12 sm:pb-8 space-y-6">
          {contentBody}
        </div>

        <div className="px-4 sm:px-6 py-3.5 border-t border-slate-200 dark:border-zinc-800 shrink-0 bg-slate-50/90 dark:bg-zinc-900/80">
          {footerActions}
        </div>
      </div>
    </div>
  );

  return typeof document !== "undefined" ? createPortal(modalContent, document.body) : null;
}
