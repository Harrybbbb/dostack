import { type RunStatus, type TaskStatus } from "@agentos/contracts";
import { type StatusTone } from "@/components/feedback/StatusBadge";

export const RUN_STATUS: Record<RunStatus, { label: string; tone: StatusTone }> = {
  QUEUED: { label: "Queued", tone: "pending" },
  PLANNING: { label: "Planning", tone: "info" },
  RUNNING: { label: "Running", tone: "info" },
  WAITING_FOR_APPROVAL: { label: "Needs approval", tone: "warning" },
  SUCCEEDED: { label: "Succeeded", tone: "success" },
  FAILED: { label: "Failed", tone: "error" },
  CANCEL_REQUESTED: { label: "Cancelling", tone: "warning" },
  CANCELLED: { label: "Cancelled", tone: "pending" },
  TIMED_OUT: { label: "Timed out", tone: "error" },
};

export const TASK_STATUS: Record<TaskStatus, { label: string; tone: StatusTone }> = {
  PENDING: { label: "Waiting", tone: "pending" },
  READY: { label: "Ready", tone: "pending" },
  RUNNING: { label: "Running", tone: "info" },
  WAITING_FOR_APPROVAL: { label: "Needs approval", tone: "warning" },
  SUCCEEDED: { label: "Done", tone: "success" },
  FAILED: { label: "Failed", tone: "error" },
  SKIPPED: { label: "Skipped", tone: "pending" },
  CANCELLED: { label: "Cancelled", tone: "pending" },
  TIMED_OUT: { label: "Timed out", tone: "error" },
};

export function formatDuration(fromIso: string | null, toIso: string | null, now = Date.now()): string | null {
  if (!fromIso) return null;
  const ms = (toIso ? new Date(toIso).getTime() : now) - new Date(fromIso).getTime();
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}
