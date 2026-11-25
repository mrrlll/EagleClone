import { useCallback } from "react";
import type { QueryClient } from "@tanstack/react-query";
import { notifyError } from "./app/useNotifications";
import type { OperationPlan } from "./generated/OperationPlan";
import type { OperationRequest } from "./generated/OperationRequest";
import { invoke } from "./ipc";
import { followRenamedFolder, isUnder } from "./rename/renameStore";

function createPlan(request: OperationRequest) {
  return invoke("plan_operation", { request });
}

export function executePlan(id: string) {
  return invoke("execute_operation", { id });
}

export function cancelPlan(id: string) {
  return invoke("cancel_operation", { id });
}

export function useOperationPlanner(showPlan: (plan: OperationPlan) => void) {
  return useCallback(
    async (
      request: OperationRequest,
      beforeShow?: (plan: OperationPlan) => void,
    ) => {
      const plan = await createPlan(request);
      beforeShow?.(plan);
      showPlan(plan);
    },
    [showPlan],
  );
}

/** Executes a rename immediately. A journal recovery gets one second attempt. */
export async function runNow(
  request: Extract<OperationRequest, { kind: "rename" }>,
) {
  const { id } = await createPlan(request);
  let done = await executePlan(id);
  if (done.state === "needs_review") {
    // The journal can finish a rename whose disk move already succeeded.
    done = await executePlan(id);
  }
  if (done.state !== "completed") {
    // The backend refuses cancellation after a successful disk move.
    await cancelPlan(id).catch((error) =>
      notifyError(String(error), "未完了の名前変更を確認してください"),
    );
    throw Error(
      done.items.find((item) => item.message)?.message ??
        "名前を変更できませんでした",
    );
  }
}

export async function renameDiskFolder(
  qc: QueryClient,
  path: string,
  name: string,
  onRenamed: (from: string, to: string) => void,
) {
  const renamed = await invoke("rename_folder", { path, name });
  if (renamed === path) return;
  followRenamedFolder(path, renamed);
  // Cached queries for the old path would only fail on the next fetch.
  qc.removeQueries({
    predicate: (q) =>
      q.queryKey.some(
        (part) => typeof part === "string" && isUnder(part, path),
      ),
  });
  onRenamed(path, renamed);
  void qc.invalidateQueries();
}
