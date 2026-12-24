"use client";

import React, { useState, useEffect, useMemo } from "react";
import dynamic from "next/dynamic";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Loading } from "@/components/ui/loading";
import { cn, formatCleanProblemTitle } from "@/lib/utils";
import { PageHeader } from "@/components/layouts/page-header";
import {
  Search,
  Plus,
  UploadCloud,
  ChevronDown,
  Code2,
  Database,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
} from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
const CodingProblemCreator = dynamic(
  () => import("@/components/admin/coding-problem-creator").then((m) => m.CodingProblemCreator),
  { ssr: false }
);
const SqlProblemCreator = dynamic(
  () => import("@/components/admin/sql-problem-creator").then((m) => m.SqlProblemCreator),
  { ssr: false }
);
const SqlBulkUploadModal = dynamic(
  () => import("@/components/admin/sql-bulk-upload-modal").then((m) => m.SqlBulkUploadModal),
  { ssr: false }
);
import { CodingProblemsService } from "@/services/coding-problems.service";
const BulkUploadModal = dynamic(
  () => import("@/components/admin/bulk-upload").then((m) => m.BulkUploadModal),
  { ssr: false }
);
import type { CodingProblem } from "@/types/coding";
import type { ExtendedCodingProblem } from "@/data/coding-problems-data";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";

interface CodingManagementHubProps {
  role?: "admin" | "trainer";
}

export function CodingManagementHub({ role = "admin" }: CodingManagementHubProps) {
  const [viewMode, setViewMode] = useState<"list" | "create" | "create_sql" | "edit" | "edit_sql">("list");
  const [bulkUploadType, setBulkUploadType] = useState<"programming" | "sql">("programming");
  const [problems, setProblems] = useState<(ExtendedCodingProblem | CodingProblem)[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [editingProblem, setEditingProblem] = useState<CodingProblem | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedDifficulty, setSelectedDifficulty] = useState<string>("all");
  const [selectedCategory, setSelectedCategory] = useState<string>("all");

  // Read URL query parameters on initial mount for bookmark and reload persistence
  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const q = params.get("q");
    const diff = params.get("difficulty");
    const cat = params.get("category");
    const mode = params.get("mode") as "list" | "create" | "edit" | null;
    if (q) setSearchQuery(q);
    if (diff) setSelectedDifficulty(diff);
    if (cat) setSelectedCategory(cat);
    if (mode && ["list", "create", "edit"].includes(mode)) setViewMode(mode);
  }, []);

  const updateUrlParams = (mode: string, q: string, diff: string, cat: string) => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams();
    if (mode !== "list") params.set("mode", mode);
    if (q.trim()) params.set("q", q.trim());
    if (diff !== "all") params.set("difficulty", diff);
    if (cat !== "all") params.set("category", cat);
    const qs = params.toString();
    const newUrl = qs ? `${window.location.pathname}?${qs}` : window.location.pathname;
    window.history.replaceState(null, "", newUrl);
  };

  const handleModeChange = (mode: "list" | "create" | "edit") => {
    setViewMode(mode);
    updateUrlParams(mode, searchQuery, selectedDifficulty, selectedCategory);
  };

  const handleSearchChange = (q: string) => {
    setSearchQuery(q);
    updateUrlParams(viewMode, q, selectedDifficulty, selectedCategory);
  };

  const handleDifficultyChange = (diff: string) => {
    setSelectedDifficulty(diff);
    updateUrlParams(viewMode, searchQuery, diff, selectedCategory);
  };

  const handleCategoryChange = (cat: string) => {
    setSelectedCategory(cat);
    updateUrlParams(viewMode, searchQuery, selectedDifficulty, cat);
  };

  // Delete modal state
  const [problemToDelete, setProblemToDelete] = useState<CodingProblem | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  // Bulk Selection and Delete State
  const [selectedProblemIds, setSelectedProblemIds] = useState<string[]>([]);
  const [isBulkDeleting, setIsBulkDeleting] = useState(false);
  const [showBulkDeleteConfirm, setShowBulkDeleteConfirm] = useState(false);

  // Bulk Upload Modal state
  const [isBulkUploadOpen, setIsBulkUploadOpen] = useState(false);

  const handleBulkImport = async () => {
    // The bulk upload engine handles batch persistence and database verification internally.
    // Refresh the challenges list to display all newly inserted records immediately.
    await refreshProblems();
  };

  const refreshProblems = async () => {
    try {
      const data = await CodingProblemsService.fetchProblems();
      setProblems(data);
    } catch (err) {
      console.error("Failed to load problems from database:", err);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    refreshProblems();
    window.addEventListener("focus", refreshProblems);
    return () => window.removeEventListener("focus", refreshProblems);
  }, []);

  // Filtered list (Chronological order: 1st added problem is #1, followed by #2, #3, ...)
  const filteredProblems = useMemo(() => {
    const list = problems.filter((problem) => {
      // Search filter
      const q = searchQuery.toLowerCase().trim();
      const matchesSearch =
        !q ||
        problem.title.toLowerCase().includes(q) ||
        (problem as any).slug?.toLowerCase().includes(q) ||
        problem.id.toLowerCase().includes(q) ||
        (problem.category && problem.category.toLowerCase().includes(q)) ||
        ((problem as ExtendedCodingProblem).topic_tags &&
          (problem as ExtendedCodingProblem).topic_tags?.some((t) => t.toLowerCase().includes(q)));

      // Difficulty filter
      const matchesDifficulty =
        selectedDifficulty === "all" || problem.difficulty === selectedDifficulty;

      // Category filter
      const isSql = problem.category === "Databases" || !!(problem as any).sql_engine;
      const matchesCategory =
        selectedCategory === "all" ||
        (selectedCategory === "sql" && isSql) ||
        (selectedCategory === "algorithms" && !isSql);

      return matchesSearch && matchesDifficulty && matchesCategory;
    });

    return list.sort((a, b) => {
      const timeA = a.created_at ? new Date(a.created_at).getTime() : 0;
      const timeB = b.created_at ? new Date(b.created_at).getTime() : 0;
      return timeA - timeB;
    });
  }, [problems, searchQuery, selectedDifficulty, selectedCategory]);

  // Pagination state
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(50);

  // Reset to page 1 whenever search, difficulty or category changes
  useEffect(() => {
    setCurrentPage(1);
  }, [searchQuery, selectedDifficulty, selectedCategory]);

  const totalItems = filteredProblems.length;
  const effectivePageSize = pageSize === -1 ? totalItems : pageSize;
  const totalPages = Math.max(1, Math.ceil(totalItems / (effectivePageSize || 50)));
  const safeCurrentPage = Math.min(Math.max(1, currentPage), totalPages);

  const paginatedProblems = useMemo(() => {
    if (pageSize === -1) return filteredProblems;
    const start = (safeCurrentPage - 1) * pageSize;
    return filteredProblems.slice(start, start + pageSize);
  }, [filteredProblems, safeCurrentPage, pageSize]);

  const getPageNumbers = () => {
    if (totalPages <= 7) {
      return Array.from({ length: totalPages }, (_, i) => i + 1);
    }
    const pages: (number | string)[] = [1];
    if (safeCurrentPage > 3) {
      pages.push("...");
    }
    const start = Math.max(2, safeCurrentPage - 1);
    const end = Math.min(totalPages - 1, safeCurrentPage + 1);
    for (let i = start; i <= end; i++) {
      pages.push(i);
    }
    if (safeCurrentPage < totalPages - 2) {
      pages.push("...");
    }
    pages.push(totalPages);
    return pages;
  };

  const handleOpenEdit = (problem: ExtendedCodingProblem | CodingProblem) => {
    const isSql =
      problem.category === "Databases" ||
      (problem as any).type === "sql" ||
      (problem as any).question_type === "sql" ||
      Boolean((problem as any).sql_engine);

    setEditingProblem(problem as CodingProblem);
    if (isSql) {
      setViewMode("edit_sql");
    } else {
      setViewMode("edit");
    }
  };

  const handleConfirmDelete = async () => {
    if (!problemToDelete) return;
    setIsDeleting(true);
    try {
      await CodingProblemsService.deleteProblem(problemToDelete.id);
      toast.success(`Problem "${problemToDelete.title}" deleted.`);
      setProblemToDelete(null);
      refreshProblems();
    } catch (err: any) {
      console.error("Failed to delete problem:", err);
      toast.error(err?.response?.data?.error || err?.message || "Failed to delete problem.");
    } finally {
      setIsDeleting(false);
    }
  };

  const toggleSelectProblem = (id: string) => {
    setSelectedProblemIds((prev) =>
      prev.includes(id) ? prev.filter((pId) => pId !== id) : [...prev, id]
    );
  };

  const toggleSelectAll = () => {
    const pageIds = paginatedProblems.map((p) => p.id);
    const allPageSelected = pageIds.length > 0 && pageIds.every((id) => selectedProblemIds.includes(id));
    if (allPageSelected) {
      setSelectedProblemIds((prev) => prev.filter((id) => !pageIds.includes(id)));
    } else {
      setSelectedProblemIds((prev) => Array.from(new Set([...prev, ...pageIds])));
    }
  };

  const handleBulkDelete = async () => {
    if (selectedProblemIds.length === 0) return;
    setIsBulkDeleting(true);
    try {
      await CodingProblemsService.deleteProblems(selectedProblemIds);
      toast.success(`Deleted ${selectedProblemIds.length} coding problem(s).`);
      setSelectedProblemIds([]);
      setShowBulkDeleteConfirm(false);
      refreshProblems();
    } catch (err: any) {
      console.error("Failed to bulk delete problems:", err);
      toast.error(err?.response?.data?.error || err?.message || "Failed to delete selected problems.");
    } finally {
      setIsBulkDeleting(false);
    }
  };

  // If in Create Mode
  if (viewMode === "create") {
    return (
      <div className="w-full">
        <CodingProblemCreator
          onCancel={() => setViewMode("list")}
          onSave={() => {
            setViewMode("list");
            refreshProblems();
          }}
          onChangeQuestionType={(type) => {
            if (type === "sql") setViewMode("create_sql");
          }}
        />
      </div>
    );
  }

  // If in Create SQL Mode
  if (viewMode === "create_sql") {
    return (
      <div className="w-full">
        <SqlProblemCreator
          onCancel={() => setViewMode("list")}
          onSave={() => {
            setViewMode("list");
            refreshProblems();
          }}
          onChangeQuestionType={(type) => {
            if (type === "programming") setViewMode("create");
          }}
        />
      </div>
    );
  }

  // If in Edit Mode
  if (viewMode === "edit" && editingProblem) {
    return (
      <div className="w-full">
        <CodingProblemCreator
          initialProblem={editingProblem}
          onCancel={() => {
            setEditingProblem(null);
            handleModeChange("list");
          }}
          onSave={() => {
            setEditingProblem(null);
            handleModeChange("list");
            refreshProblems();
          }}
          onChangeQuestionType={(type) => {
            if (type === "sql") setViewMode("edit_sql");
          }}
        />
      </div>
    );
  }

  // If in Edit SQL Mode
  if (viewMode === "edit_sql" && editingProblem) {
    return (
      <div className="w-full">
        <SqlProblemCreator
          initialProblem={editingProblem}
          onCancel={() => {
            setEditingProblem(null);
            handleModeChange("list");
          }}
          onSave={() => {
            setEditingProblem(null);
            handleModeChange("list");
            refreshProblems();
          }}
          onChangeQuestionType={(type) => {
            if (type === "programming") setViewMode("edit");
          }}
        />
      </div>
    );
  }

  // Management Hub (List View) - Pure Admin / Trainer Functionality
  return (
    <div className="space-y-8">
      {/* Unified Enterprise Page Header matching PracticesHub */}
      <PageHeader
        title="Challenges"
        description="Manage algorithmic coding problems and SQL database challenges."
        actions={
          <div className="flex flex-wrap items-center gap-2 sm:gap-2.5">
            {/* Unified Bulk Upload Button with Dropdown Options */}
            <DropdownMenu>
              <DropdownMenuTrigger
                className="h-[40px] flex items-center gap-2 px-3.5 sm:px-4 rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-[#18181B] hover:bg-slate-50 dark:hover:bg-zinc-800/60 text-slate-700 dark:text-slate-200 font-semibold text-xs shadow-2xs cursor-pointer outline-none transition-colors"
                title="Bulk import questions via Excel / CSV"
              >
                <UploadCloud className="h-3.5 w-3.5 text-slate-500 dark:text-zinc-400" />
                <span>Bulk Upload</span>
                <ChevronDown className="h-3 w-3 text-slate-400" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-48 p-1 rounded-xl shadow-lg border border-slate-200 dark:border-zinc-800 bg-white dark:bg-[#18181B]">
                <DropdownMenuItem
                  onClick={() => {
                    setBulkUploadType("programming");
                    setIsBulkUploadOpen(true);
                  }}
                  className="px-3 py-2 text-xs font-semibold rounded-lg cursor-pointer hover:bg-slate-100 dark:hover:bg-zinc-800 text-slate-800 dark:text-zinc-200 hover:text-blue-600 dark:hover:text-blue-400 transition-colors"
                >
                  Programming Questions
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() => {
                    setBulkUploadType("sql");
                    setIsBulkUploadOpen(true);
                  }}
                  className="px-3 py-2 text-xs font-semibold rounded-lg cursor-pointer hover:bg-slate-100 dark:hover:bg-zinc-800 text-slate-800 dark:text-zinc-200 hover:text-blue-600 dark:hover:text-blue-400 transition-colors"
                >
                  SQL Questions
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>

            {/* Create Problem Button with Dropdown (Programming & SQL Question) */}
            <DropdownMenu>
              <DropdownMenuTrigger
                className="h-[40px] flex items-center gap-1.5 px-4 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white font-semibold shadow-xs text-xs cursor-pointer outline-none transition-colors shrink-0"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Create Problem</span>
                <ChevronDown className="h-3 w-3 text-white/80" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-48 p-1 rounded-xl shadow-lg border border-slate-200 dark:border-zinc-800 bg-white dark:bg-[#18181B]">
                <DropdownMenuItem
                  onClick={() => {
                    setEditingProblem(null);
                    handleModeChange("create");
                  }}
                  className="px-3 py-2 text-xs font-semibold rounded-lg cursor-pointer hover:bg-slate-100 dark:hover:bg-zinc-800 text-slate-800 dark:text-zinc-200 hover:text-blue-600 dark:hover:text-blue-400 transition-colors"
                >
                  Programming Question
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() => {
                    setEditingProblem(null);
                    setViewMode("create_sql");
                  }}
                  className="px-3 py-2 text-xs font-semibold rounded-lg cursor-pointer hover:bg-slate-100 dark:hover:bg-zinc-800 text-slate-800 dark:text-zinc-200 hover:text-blue-600 dark:hover:text-blue-400 transition-colors"
                >
                  SQL Question
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        }
      />

      {/* Filter and Search Bar matching Practices / Courses Hub */}
      <div className="flex flex-col md:flex-row items-center justify-between gap-4 bg-white dark:bg-[#18181B] border border-[#E5E7EB] dark:border-[#27272A] p-2 rounded-xl shadow-sm">
        <div className="relative w-full flex-1">
          <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-[#6B7280]" />
          <Input
            placeholder="Search challenges by title, slug, ID, or tags..."
            value={searchQuery}
            onChange={(e) => handleSearchChange(e.target.value)}
            className="pl-10 h-10 text-xs bg-[#F9FAFB] dark:bg-[#09090B] border-none shadow-none focus-visible:ring-0 w-full rounded-lg"
          />
        </div>

        <div className="flex flex-col sm:flex-row items-stretch sm:items-center w-full md:w-auto shrink-0 gap-2 border-t md:border-t-0 md:border-l border-[#E5E7EB] dark:border-[#27272A] pt-3 md:pt-0 md:pl-4">
          <Select value={selectedDifficulty} onValueChange={(val) => handleDifficultyChange(val || "all")}>
            <SelectTrigger className="h-10 text-xs w-full md:w-[150px] bg-transparent border-none shadow-none focus:ring-0">
              <SelectValue placeholder="All Difficulties" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Difficulties</SelectItem>
              <SelectItem value="easy">Easy</SelectItem>
              <SelectItem value="medium">Medium</SelectItem>
              <SelectItem value="hard">Hard</SelectItem>
            </SelectContent>
          </Select>

          <Select value={selectedCategory} onValueChange={(val) => handleCategoryChange(val || "all")}>
            <SelectTrigger className="h-10 text-xs w-full md:w-[170px] bg-transparent border-none shadow-none focus:ring-0">
              <SelectValue placeholder="All Categories" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Categories</SelectItem>
              <SelectItem value="algorithms">Algorithms / Code</SelectItem>
              <SelectItem value="sql">Databases / SQL</SelectItem>
            </SelectContent>
          </Select>

          {(searchQuery || selectedDifficulty !== "all" || selectedCategory !== "all") && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                handleSearchChange("");
                handleDifficultyChange("all");
                handleCategoryChange("all");
              }}
              className="h-9 px-2 text-xs text-slate-500 hover:text-slate-900"
            >
              Reset
            </Button>
          )}
        </div>
      </div>

      {/* Global Bulk Delete Toolbar for Problems */}
      {selectedProblemIds.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/50 rounded-xl px-4 py-2.5 shadow-xs transition-all">
          <div className="flex items-center gap-2.5">
            <span className="w-6 h-6 rounded-md bg-red-600 text-white text-xs font-bold flex items-center justify-center">
              {selectedProblemIds.length}
            </span>
            <span className="text-xs font-bold text-red-800 dark:text-red-300">
              {selectedProblemIds.length === 1 ? "1 problem selected" : `${selectedProblemIds.length} problems selected`}
            </span>
            <button
              type="button"
              onClick={() => setSelectedProblemIds([])}
              className="text-[11px] text-slate-500 hover:text-slate-800 dark:text-zinc-400 underline cursor-pointer ml-1"
            >
              Clear selection
            </button>
          </div>
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="destructive"
              onClick={() => setShowBulkDeleteConfirm(true)}
              className="h-8 px-3 text-xs font-semibold bg-red-600 hover:bg-red-700 text-white rounded-lg shadow-2xs cursor-pointer"
            >
              <span>Delete Selected ({selectedProblemIds.length})</span>
            </Button>
          </div>
        </div>
      )}

      {/* Problems Management Table - Pure Admin / Trainer Functionality */}
      <div className="bg-white border border-slate-200 shadow-xs rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                <th className="py-2.5 px-3 w-10 text-center">
                  <input
                    type="checkbox"
                    checked={paginatedProblems.length > 0 && paginatedProblems.every((p) => selectedProblemIds.includes(p.id))}
                    onChange={toggleSelectAll}
                    className="w-4 h-4 rounded text-blue-600 focus:ring-blue-500 border-slate-300 dark:border-zinc-700 cursor-pointer"
                    title="Select all problems on current page"
                  />
                </th>
                <th className="py-2.5 px-4 w-12 text-left whitespace-nowrap">#</th>
                <th className="py-2.5 px-4 min-w-[220px] text-left">Challenge Name</th>
                <th className="py-2.5 px-4 whitespace-nowrap text-left">Difficulty</th>
                <th className="py-2.5 px-4 whitespace-nowrap text-left">Type</th>
                <th className="py-2.5 px-4 whitespace-nowrap text-left">Test Cases</th>
                <th className="py-2.5 px-4 whitespace-nowrap text-left">Points</th>
                <th className="py-2.5 px-4 whitespace-nowrap text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {isLoading ? (
                <tr>
                  <td colSpan={8} className="py-10 text-center">
                    <Loading size="sm" text="Loading challenges..." />
                  </td>
                </tr>
              ) : filteredProblems.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-14 text-center text-slate-500 text-xs">
                    <p className="font-bold text-slate-700 text-sm">No Challenges in Database</p>
                    <p className="mt-1 text-slate-400">
                      All static mock data has been removed. Click &quot;Create Problem&quot; above to create your first question in Supabase.
                    </p>
                  </td>
                </tr>
              ) : (
                paginatedProblems.map((prob, idx) => {
                  const rowNumber = (safeCurrentPage - 1) * (pageSize === -1 ? 0 : pageSize) + idx + 1;
                  const testCases = prob.test_cases || (prob as any).testCases || [];
                  const isTcHidden = (tc: any) => Boolean(tc?.is_hidden || tc?.isHidden || String(tc?.is_hidden).toLowerCase() === "true" || String(tc?.type).toLowerCase() === "hidden");
                  const directHidden = (prob as any).hidden_test_cases || (prob as any).hiddenTestCases || (prob.starter_code as any)?.hidden_test_cases || [];
                  let publicCount = testCases.filter((tc) => !isTcHidden(tc)).length || (prob as any).sample_test_cases?.length || 0;
                  let hiddenCount = testCases.filter(isTcHidden).length || (Array.isArray(directHidden) ? directHidden.length : 0);
                  if (hiddenCount === 0 && publicCount > 5) {
                    hiddenCount = publicCount - 5;
                    publicCount = 5;
                  }
                  const isSql = prob.category === "Databases" || prob.category === "SQL" || (prob as any).type === "SQL" || !!prob.sql_engine;
                  const rawType = (prob as any).type || prob.category || (isSql ? "SQL" : "Algorithm");
                  const isSelected = selectedProblemIds.includes(prob.id);

                  return (
                    <tr key={prob.id} className={cn("hover:bg-slate-50/70 transition-colors", isSelected && "bg-blue-50/40")}>
                      <td className="py-3.5 px-3 text-center align-middle">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => toggleSelectProblem(prob.id)}
                          className="w-4 h-4 rounded text-blue-600 focus:ring-blue-500 border-slate-300 dark:border-zinc-700 cursor-pointer"
                        />
                      </td>
                      <td className="py-3.5 px-4 font-mono text-xs font-semibold text-slate-400 whitespace-nowrap align-middle" title={prob.id}>
                        #{rowNumber}
                      </td>

                      <td className="py-3.5 px-4 align-middle">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-semibold text-slate-900 text-xs whitespace-nowrap">
                            {formatCleanProblemTitle(prob.title)}
                          </span>
                        </div>
                      </td>

                      <td className="py-3.5 px-4 whitespace-nowrap align-middle">
                        <span
                          className={`inline-block px-2.5 py-0.5 rounded text-[11px] font-semibold capitalize ${
                            prob.difficulty === "easy"
                              ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                              : prob.difficulty === "medium"
                              ? "bg-amber-50 text-amber-700 border border-amber-200"
                              : "bg-rose-50 text-rose-700 border border-rose-200"
                          }`}
                        >
                          {prob.difficulty}
                        </span>
                      </td>

                      <td className="py-3.5 px-4 whitespace-nowrap align-middle">
                        <span
                          className={`inline-block px-2.5 py-0.5 rounded text-[11px] font-medium capitalize ${
                            isSql || rawType.toLowerCase() === "sql"
                              ? "bg-purple-50 text-purple-700 border border-purple-200"
                              : "bg-blue-50 text-blue-700 border border-blue-200"
                          }`}
                        >
                          {rawType}
                        </span>
                      </td>

                      <td className="py-3.5 px-4 text-xs whitespace-nowrap align-middle">
                        <div className="inline-flex items-center gap-1.5 font-medium text-slate-600 whitespace-nowrap">
                          <span>{publicCount} public</span>
                          <span className="text-slate-300">•</span>
                          <span className="text-slate-400">{hiddenCount} hidden</span>
                        </div>
                      </td>

                      <td className="py-3.5 px-4 text-xs font-semibold text-slate-700 whitespace-nowrap align-middle">
                        {prob.points || 100} pts
                      </td>

                      {/* Admin Actions: Edit & Delete only */}
                      <td className="py-3.5 px-4 text-right whitespace-nowrap align-middle">
                        <div className="inline-flex items-center justify-end gap-2 text-xs whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => handleOpenEdit(prob)}
                            className="font-medium text-blue-600 hover:text-blue-800 hover:underline cursor-pointer"
                          >
                            Edit
                          </button>
                          <span className="text-slate-300">|</span>
                          <button
                            type="button"
                            onClick={() => setProblemToDelete(prob as CodingProblem)}
                            className="font-medium text-rose-600 hover:text-rose-800 hover:underline cursor-pointer"
                          >
                            Delete
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Footer Toolbar */}
        {filteredProblems.length > 0 && (
          <div className="bg-slate-50/70 border-t border-slate-200 px-4 py-3 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-slate-600">
            <div className="flex items-center gap-3 flex-wrap">
              <span>
                Showing{" "}
                <strong className="text-slate-900 font-semibold">
                  {totalItems === 0 ? 0 : (safeCurrentPage - 1) * (pageSize === -1 ? 0 : pageSize) + 1}
                </strong>{" "}
                to{" "}
                <strong className="text-slate-900 font-semibold">
                  {pageSize === -1 ? totalItems : Math.min(safeCurrentPage * pageSize, totalItems)}
                </strong>{" "}
                of <strong className="text-slate-900 font-semibold">{totalItems}</strong> challenges
              </span>

              <div className="flex items-center gap-1.5 border-l border-slate-200 pl-3">
                <span className="text-slate-500">Rows per page:</span>
                <select
                  value={pageSize}
                  onChange={(e) => {
                    setPageSize(Number(e.target.value));
                    setCurrentPage(1);
                  }}
                  className="h-7 px-2 bg-white border border-slate-200 rounded text-xs font-medium text-slate-700 cursor-pointer focus:outline-none focus:ring-1 focus:ring-blue-500"
                >
                  <option value={25}>25</option>
                  <option value={50}>50</option>
                  <option value={100}>100</option>
                  <option value={200}>200</option>
                  <option value={-1}>All</option>
                </select>
              </div>
            </div>

            {totalPages > 1 && (
              <div className="flex items-center gap-1 flex-wrap justify-end">
                <button
                  type="button"
                  onClick={() => setCurrentPage(1)}
                  disabled={safeCurrentPage === 1}
                  title="First Page"
                  className="h-8 w-8 flex items-center justify-center rounded-lg border border-slate-200 text-slate-600 bg-white hover:bg-slate-100 disabled:opacity-30 disabled:pointer-events-none cursor-pointer"
                >
                  <ChevronsLeft className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                  disabled={safeCurrentPage === 1}
                  title="Previous Page"
                  className="h-8 px-2.5 flex items-center gap-1 rounded-lg border border-slate-200 text-slate-600 bg-white hover:bg-slate-100 disabled:opacity-30 disabled:pointer-events-none font-medium cursor-pointer"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                  <span>Previous</span>
                </button>

                <div className="flex items-center gap-1 mx-1">
                  {getPageNumbers().map((p, pIdx) =>
                    p === "..." ? (
                      <span key={`dots-${pIdx}`} className="px-1 text-slate-400 font-semibold select-none">
                        ...
                      </span>
                    ) : (
                      <button
                        key={`page-${p}`}
                        type="button"
                        onClick={() => setCurrentPage(Number(p))}
                        className={cn(
                          "h-8 min-w-[32px] px-2 text-xs font-semibold rounded-lg transition-colors cursor-pointer",
                          safeCurrentPage === p
                            ? "bg-blue-600 text-white shadow-2xs"
                            : "border border-slate-200 text-slate-700 bg-white hover:bg-slate-100"
                        )}
                      >
                        {p}
                      </button>
                    )
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                  disabled={safeCurrentPage === totalPages}
                  title="Next Page"
                  className="h-8 px-2.5 flex items-center gap-1 rounded-lg border border-slate-200 text-slate-600 bg-white hover:bg-slate-100 disabled:opacity-30 disabled:pointer-events-none font-medium cursor-pointer"
                >
                  <span>Next</span>
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setCurrentPage(totalPages)}
                  disabled={safeCurrentPage === totalPages}
                  title="Last Page"
                  className="h-8 w-8 flex items-center justify-center rounded-lg border border-slate-200 text-slate-600 bg-white hover:bg-slate-100 disabled:opacity-30 disabled:pointer-events-none cursor-pointer"
                >
                  <ChevronsRight className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Delete Confirmation Dialog */}
      <Dialog open={!!problemToDelete} onOpenChange={(open) => !open && setProblemToDelete(null)}>
        <DialogContent className="max-w-md bg-white border border-slate-200">
          <DialogHeader>
            <DialogTitle className="text-base font-bold text-slate-900">
              Delete Coding Problem
            </DialogTitle>
            <DialogDescription className="text-xs text-slate-500 mt-1">
              Are you sure you want to delete <strong>{formatCleanProblemTitle(problemToDelete?.title)}</strong>? Students will no longer be able to access or submit solutions for this problem.
            </DialogDescription>
          </DialogHeader>

          <DialogFooter className="mt-4 flex gap-2 justify-end">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setProblemToDelete(null)}
              className="rounded-lg text-xs font-semibold border-slate-200"
            >
              Cancel
            </Button>
            <Button
              size="sm"
              onClick={handleConfirmDelete}
              disabled={isDeleting}
              className="bg-rose-600 hover:bg-rose-700 text-white rounded-lg text-xs font-semibold"
            >
              {isDeleting ? "Deleting..." : "Confirm Delete"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Bulk Delete Confirmation Dialog */}
      <Dialog open={showBulkDeleteConfirm} onOpenChange={(open) => !open && setShowBulkDeleteConfirm(false)}>
        <DialogContent className="max-w-md bg-white border border-slate-200">
          <DialogHeader>
            <DialogTitle className="text-base font-bold text-slate-900">
              Bulk Delete Coding Problems
            </DialogTitle>
            <DialogDescription className="text-xs text-slate-500 mt-1">
              Are you sure you want to permanently delete <strong>{selectedProblemIds.length}</strong> selected coding problem(s)? This action cannot be undone.
            </DialogDescription>
          </DialogHeader>

          <DialogFooter className="mt-4 flex gap-2 justify-end">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setShowBulkDeleteConfirm(false)}
              className="rounded-lg text-xs font-semibold border-slate-200"
            >
              Cancel
            </Button>
            <Button
              size="sm"
              onClick={handleBulkDelete}
              disabled={isBulkDeleting}
              className="bg-rose-600 hover:bg-rose-700 text-white rounded-lg text-xs font-semibold"
            >
              {isBulkDeleting ? "Deleting..." : `Delete ${selectedProblemIds.length} Problems`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Unified Bulk Upload Modal (Programming & SQL Questions) */}
      {bulkUploadType === "programming" ? (
        <BulkUploadModal
          isOpen={isBulkUploadOpen}
          onClose={() => {
            setIsBulkUploadOpen(false);
            refreshProblems();
          }}
          moduleType="coding_problem"
          moduleTitle={role === "admin" ? "Challenges" : "Practice Challenges"}
          onImport={handleBulkImport}
          onSwitchToSql={() => setBulkUploadType("sql")}
          existingTitles={problems.map((p) => p.title)}
        />
      ) : (
        <SqlBulkUploadModal
          isOpen={isBulkUploadOpen}
          onClose={() => setIsBulkUploadOpen(false)}
          onSuccess={() => {
            setIsBulkUploadOpen(false);
            refreshProblems();
          }}
          onSwitchToProgramming={() => setBulkUploadType("programming")}
          existingTitles={problems.map((p) => p.title)}
        />
      )}
    </div>
  );
}
