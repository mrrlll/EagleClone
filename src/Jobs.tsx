import { useEffect, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { invoke } from "./ipc";
import type { JobInfo } from "./generated/JobInfo";
import type { JobState } from "./generated/JobState";
const stateNames: Record<JobState, string> = {
  queued: "待機中",
  checking: "参照先を確認中",
  scanning: "ファイルを確認中",
  indexing: "情報を登録中",
  rendering: "画像を生成中",
  hashing: "ファイルを照合中",
  completed: "完了",
  cancelled: "キャンセル済み",
  failed: "一部の処理に失敗",
};
const kindNames = {
  register: "画像の登録",
  rescan: "ライブラリの再走査",
  refresh: "表示画像の準備",
  changes: "変更を反映",
  duplicates: "重複の検出",
};
const terminal = (state: JobState) =>
  ["completed", "cancelled", "failed"].includes(state);
export const jobsQuery = {
  queryKey: ["jobs"],
  queryFn: () => invoke("list_jobs"),
};

export function JobsPanel({
  onError,
  onDuplicates,
}: {
  onError: (message: string) => void;
  onDuplicates: (jobId: string) => void;
}) {
  const qc = useQueryClient();
  const previous = useRef("");
  const delivered = useRef(new Set<string>());
  const query = useQuery({
    ...jobsQuery,
    refetchInterval: 750,
  });
  const signature = JSON.stringify(
    query.data?.map((j) => [j.id, j.state, j.done]),
  );
  const terminalSignature = JSON.stringify(
    query.data
      ?.filter((j) => terminal(j.state) && j.kind !== "refresh")
      .map((j) => [j.id, j.state]),
  );
  useEffect(() => {
    void qc.invalidateQueries({ queryKey: ["folders"] });
    void qc.invalidateQueries({ queryKey: ["tags"] });
  }, [terminalSignature, qc]);
  useEffect(() => {
    if (signature === previous.current) return;
    previous.current = signature;
    void qc.invalidateQueries({ queryKey: ["assets"] });
    void qc.invalidateQueries({ queryKey: ["sources"] });
    void qc.invalidateQueries({ queryKey: ["selectionSummary"] });
    void qc.invalidateQueries({ queryKey: ["singleAsset"] });
  }, [signature, qc]);
  useEffect(() => {
    for (const job of query.data ?? []) {
      if (
        job.kind === "duplicates" &&
        (job.state === "completed" || job.state === "failed") &&
        !delivered.current.has(job.id)
      ) {
        delivered.current.add(job.id);
        onDuplicates(job.id);
      }
    }
  }, [query.data, onDuplicates, onError]);
  const active = query.data?.filter((j) => !terminal(j.state)) ?? [];
  const failures = query.data?.filter((j) => j.state === "failed") ?? [];
  async function action(command: "cancel_job" | "retry_job", id: string) {
    try {
      await invoke(command, { id });
      await qc.invalidateQueries({ queryKey: ["jobs"] });
    } catch (e) {
      onError(String(e));
    }
  }
  return (
    <details className="jobs" id="background-jobs">
      <summary aria-live="polite">
        {active.length
          ? `処理中 ${active.length} 件`
          : failures.length
            ? `処理の失敗 ${failures.length} 件`
            : "バックグラウンド処理"}
      </summary>
      <div className="job-list">
        {query.error && <p role="alert">{String(query.error)}</p>}
        {query.data?.slice(0, 12).map((job) => (
          <section key={job.id} className="job">
            <div>
              <strong>{kindNames[job.kind]}</strong>
              <span>{stateNames[job.state]}</span>
            </div>
            <progress max={Math.max(1, job.total)} value={job.done} />
            <span>
              {job.done} / {job.total}
              {!terminal(job.state) && job.done > 0 && job.done < job.total && (
                <>
                  {" "}
                  · 残り約{" "}
                  {Math.max(
                    1,
                    Math.ceil(
                      ((Date.now() - job.created_ms) * (job.total - job.done)) /
                        job.done /
                        1000,
                    ),
                  )}{" "}
                  秒
                </>
              )}
            </span>
            {terminal(job.state) ? (
              <>
                {job.kind === "duplicates" && job.state !== "cancelled" && (
                  <button onClick={() => onDuplicates(job.id)}>
                    結果を開く
                  </button>
                )}
                <button onClick={() => action("retry_job", job.id)}>
                  再試行
                </button>
              </>
            ) : (
              <button onClick={() => action("cancel_job", job.id)}>
                キャンセル
              </button>
            )}
            {job.failure_count > 0 && (
              <details>
                <summary>失敗 {job.failure_count} 件</summary>
                {job.failures.map((f, i) => (
                  <p key={i}>
                    {f.path && (
                      <button
                        title="エクスプローラーでファイルの場所を表示"
                        onClick={() =>
                          void invoke("reveal_job_failure", {
                            id: job.id,
                            index: i,
                          }).catch((error) => onError(String(error)))
                        }
                      >
                        {f.path}
                      </button>
                    )}
                    <br />
                    {f.message}
                  </p>
                ))}
              </details>
            )}
          </section>
        ))}
      </div>
    </details>
  );
}
