"use client";

import { useState, useEffect, useCallback, useRef, useTransition } from "react";
import { useAuth } from "@/components/providers/auth-provider";

export type NotificationType =
  | "assessment_assigned"
  | "test_scheduled"
  | "assignment_deadline"
  | "course_updated"
  | "new_lesson"
  | "result_published"
  | "certificate_issued"
  | "practice_assigned"
  | "general"
  | "announcement";

export interface NotificationItem {
  id: string;
  user_id: string;
  type: NotificationType | string;
  title: string;
  message: string;
  is_read: boolean;
  link: string | null;
  link_url?: string | null;
  sender_name?: string | null;
  sender_role?: string | null;
  created_at: string;
}

export const NOTIFICATIONS_UPDATED_EVENT = "lms_notifications_updated";

/**
 * Format timestamp into user-friendly relative time (e.g. "Just now", "5m ago", "2h ago").
 */
export function formatNotificationTime(dateStr: string): string {
  if (!dateStr) return "Just now";
  try {
    const d = new Date(dateStr);
    const now = new Date();
    const diffMs = now.getTime() - d.getTime();
    if (diffMs < 0) return "Just now";

    const diffSecs = Math.floor(diffMs / 1000);
    const diffMins = Math.floor(diffSecs / 60);
    const diffHours = Math.floor(diffMins / 60);
    const diffDays = Math.floor(diffHours / 24);

    if (diffSecs < 45) return "Just now";
    if (diffMins < 60) return `${diffMins}m ago`;
    if (diffHours < 24) return `${diffHours}h ago`;
    if (diffDays === 1) return "Yesterday";
    if (diffDays < 7) return `${diffDays}d ago`;

    return d.toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "Recently";
  }
}

/**
 * Shared user-scoped notifications store with in-flight request deduplication.
 * Prevents duplicate API polling when multiple components (TopNav + Dashboard) mount useStudentNotifications().
 * Read state is 100% database-backed — no localStorage overrides.
 */
interface SharedNotificationsStore {
  userId: string | null;
  notifications: NotificationItem[];
  isLoading: boolean;
  lastFetchedAt: number;
  inflightPromise: Promise<void> | null;
  subscribers: Set<() => void>;
}

const sharedStore: SharedNotificationsStore = {
  userId: null,
  notifications: [],
  isLoading: false,
  lastFetchedAt: 0,
  inflightPromise: null,
  subscribers: new Set(),
};

let activePollUsers = 0;
let sharedInterval: ReturnType<typeof setInterval> | null = null;
let listenersAttached = false;

function notifySubscribers() {
  sharedStore.subscribers.forEach((cb) => cb());
}

function resetSharedStore(nextUserId: string | null) {
  sharedStore.userId = nextUserId;
  sharedStore.notifications = [];
  sharedStore.isLoading = false;
  sharedStore.lastFetchedAt = 0;
  sharedStore.inflightPromise = null;
  notifySubscribers();
}

async function fetchSharedNotifications(userId: string, force = false): Promise<void> {
  if (!userId) return;

  if (sharedStore.userId !== userId) {
    resetSharedStore(userId);
  }

  const now = Date.now();
  if (!force && sharedStore.lastFetchedAt > 0 && now - sharedStore.lastFetchedAt < 45000) {
    return;
  }

  if (sharedStore.inflightPromise) {
    return sharedStore.inflightPromise;
  }

  sharedStore.isLoading = sharedStore.notifications.length === 0;
  notifySubscribers();

  sharedStore.inflightPromise = (async () => {
    try {
      const res = await fetch("/api/student/notifications", {
        headers: { "Cache-Control": "no-cache" },
      });

      // Ignore stale response if user changed while request was in flight
      if (sharedStore.userId !== userId) return;

      sharedStore.lastFetchedAt = Date.now();

      if (res.status === 401) {
        sharedStore.isLoading = false;
        notifySubscribers();
        return;
      }

      if (res.ok) {
        const data = await res.json();
        if (sharedStore.userId !== userId) return;

        const rawList: NotificationItem[] = Array.isArray(data.notifications) ? data.notifications : [];
        sharedStore.notifications = rawList.map((n) => ({
          ...n,
          link: n.link_url || n.link || null,
        }));
      }
    } catch (err) {
      console.warn("Failed to fetch student notifications:", err);
    } finally {
      sharedStore.isLoading = false;
      sharedStore.inflightPromise = null;
      notifySubscribers();
    }
  })();

  return sharedStore.inflightPromise;
}

export function useStudentNotifications() {
  const { user, session, loading } = useAuth();
  const isAuthenticated = !loading && !!user && !!session;
  const userId = user?.id ?? null;

  const [, setVersion] = useState(0);
  const [, startTransition] = useTransition();
  const userIdRef = useRef<string | null>(userId);

  useEffect(() => {
    userIdRef.current = userId;
  }, [userId]);

  useEffect(() => {
    const sync = () => {
      startTransition(() => {
        setVersion((v) => v + 1);
      });
    };
    sharedStore.subscribers.add(sync);
    return () => {
      sharedStore.subscribers.delete(sync);
    };
  }, []);

  const fetchNotifications = useCallback(
    async (force = false) => {
      if (!isAuthenticated || !userId) return;
      await fetchSharedNotifications(userId, force);
    },
    [isAuthenticated, userId]
  );

  useEffect(() => {
    if (!isAuthenticated || !userId) {
      if (sharedStore.userId !== null) {
        resetSharedStore(null);
      }
      return;
    }

    if (sharedStore.userId !== userId) {
      resetSharedStore(userId);
    }

    fetchSharedNotifications(userId, sharedStore.lastFetchedAt === 0);

    activePollUsers += 1;

    const handleFocus = () => {
      if (document.visibilityState === "visible" && userIdRef.current) {
        fetchSharedNotifications(userIdRef.current, false);
      }
    };

    const handleCustomUpdate = () => {
      if (userIdRef.current) {
        fetchSharedNotifications(userIdRef.current, true);
      }
    };

    if (!sharedInterval) {
      sharedInterval = setInterval(() => {
        if (userIdRef.current && document.visibilityState === "visible") {
          fetchSharedNotifications(userIdRef.current, false);
        }
      }, 60000);
    }

    if (!listenersAttached && typeof window !== "undefined") {
      listenersAttached = true;
      window.addEventListener("focus", handleFocus);
      document.addEventListener("visibilitychange", handleFocus);
      window.addEventListener(NOTIFICATIONS_UPDATED_EVENT, handleCustomUpdate);
    }

    return () => {
      activePollUsers = Math.max(0, activePollUsers - 1);
      if (activePollUsers === 0) {
        if (sharedInterval) {
          clearInterval(sharedInterval);
          sharedInterval = null;
        }
        if (listenersAttached && typeof window !== "undefined") {
          listenersAttached = false;
          window.removeEventListener("focus", handleFocus);
          document.removeEventListener("visibilitychange", handleFocus);
          window.removeEventListener(NOTIFICATIONS_UPDATED_EVENT, handleCustomUpdate);
        }
      }
    };
  }, [isAuthenticated, userId]);

  const notifications = isAuthenticated && sharedStore.userId === userId ? sharedStore.notifications : [];
  const isLoading = isAuthenticated && sharedStore.userId === userId ? sharedStore.isLoading : false;

  // Calculate dynamic unread count from database state only
  const unreadCount = notifications.filter((n) => !n.is_read).length;

  // Mark single notification as read — optimistic update then persist to DB
  const markAsRead = useCallback(async (id: string) => {
    if (!id) return;

    sharedStore.notifications = sharedStore.notifications.map((item) =>
      item.id === id ? { ...item, is_read: true } : item
    );
    notifySubscribers();

    try {
      await fetch("/api/student/notifications", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "mark_as_read", id }),
      });
    } catch (err) {
      console.warn("Failed to persist notification read state to server:", err);
    }
  }, []);

  // Mark all notifications as read
  const markAllAsRead = useCallback(async () => {
    sharedStore.notifications = sharedStore.notifications.map((item) => ({ ...item, is_read: true }));
    notifySubscribers();

    try {
      await fetch("/api/student/notifications", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "mark_all_as_read" }),
      });
    } catch (err) {
      console.warn("Failed to persist mark_all_as_read to server:", err);
    }
  }, []);

  // Delete a notification
  const deleteNotification = useCallback(async (id: string) => {
    if (!id) return;
    sharedStore.notifications = sharedStore.notifications.filter((item) => item.id !== id);
    notifySubscribers();

    try {
      await fetch(`/api/student/notifications?id=${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
    } catch (err) {
      console.warn("Failed to delete notification:", err);
    }
  }, []);

  return {
    notifications,
    unreadCount,
    isLoading,
    markAsRead,
    markAllAsRead,
    deleteNotification,
    refresh: fetchNotifications,
  };
}
