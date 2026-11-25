import { queryKeys } from "./queryKeys";
import { useEffect, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { convertFileSrc } from "@tauri-apps/api/core";
import { invoke } from "./ipc";
import type { Asset } from "./generated/Asset";
import type { LinkReviewPage } from "./generated/LinkReviewPage";
import type { LinkCandidate } from "./generated/LinkCandidate";
import type { LinkChoice } from "./generated/LinkChoice";

export function LinkReviews({
  onResolved,
}: {
  onResolved: (asset: Asset) => void;
}) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [offset, setOffset] = useState(0);
  const [index, setIndex] = useState(0);
  const [choice, setChoice] = useState<LinkChoice | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);
  const count = useQuery({
    queryKey: queryKeys.linkReviewCount(),
    queryFn: () => invoke("link_review_count"),
    refetchInterval: 2000,
  });
  const page = useQuery({
    queryKey: queryKeys.linkReviews(offset),
    queryFn: () => invoke("link_reviews", { offset }),
    enabled: open,
    refetchInterval: open ? 4000 : false,
  });
  const item = page.data?.items[index];
  const revision = JSON.stringify(item);
  useEffect(() => {
    setChoice(null);
  }, [revision]);
  useEffect(() => {
    if (!open || !page.data || page.isFetching) return;
    if (!page.data.total) setOpen(false);
    else if (offset >= page.data.total) {
      setOffset(Math.floor((page.data.total - 1) / 32) * 32);
      setIndex(0);
    } else if (index >= page.data.items.length) setIndex(0);
  }, [page.data, page.isFetching, open, offset, index]);
  async function resolve() {
    if (!item || !choice || busy) return;
    setBusy(true);
    setError("");
    try {
      const asset = await invoke("resolve_link_review", {
        expected: item,
        choice,
      });
      onResolved(asset);
      setChoice(null);
      await qc.invalidateQueries();
    } catch (error) {
      setError(String(error));
    } finally {
      setBusy(false);
    }
  }
  function next(delta: number) {
    const total = page.data?.total ?? 0;
    const target = offset + index + delta;
    if (target < 0 || target >= total) return;
    setOffset(Math.floor(target / 32) * 32);
    setIndex(target % 32);
    setError("");
  }
  return (
    <>
      {(!!count.data || count.error) && (
        <div className="link-notice" role="status">
          <span>
            {count.error
              ? "参照の確認一覧を取得できません"
              : `${count.data?.toLocaleString()} 件の参照について引き継ぎ先を確認してください`}
          </span>
          <button
            ref={trigger}
            onClick={() => {
              setOpen(true);
              setOffset(0);
              setIndex(0);
              setError("");
            }}
          >
            参照の引き継ぎを確認
          </button>
        </div>
      )}
      <Dialog.Root
        open={open}
        onOpenChange={(value) => {
          if (!busy) setOpen(value);
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="modal-overlay" />
          <Dialog.Content
            className="operation-dialog link-review-dialog"
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              (
                trigger.current ??
                document.querySelector<HTMLElement>('[aria-label="画像一覧"]')
              )?.focus();
            }}
            onEscapeKeyDown={(e) => {
              if (busy) e.preventDefault();
            }}
            onInteractOutside={(e) => {
              if (busy) e.preventDefault();
            }}
          >
            <Dialog.Title>参照の引き継ぎを確認</Dialog.Title>
            <Dialog.Description>
              外部改名の後、以前のパスに別の画像が現れました。置換保存か新規画像かを確認して、タグ・メモ・分類を引き継ぐ場所を選んでください。
            </Dialog.Description>
            {(error || page.error) && (
              <p role="alert" className="error">
                {error || String(page.error)}
              </p>
            )}
            {(page.isPending || (page.isFetching && !item)) && (
              <p>読み込み中…</p>
            )}
            {item && (
              <>
                <p className="path">以前のパス: {item.old_path}</p>
                <fieldset className="link-candidates" disabled={busy}>
                  <legend>引き継ぎ先</legend>
                  <Candidate
                    value="keep_renamed"
                    choice={choice}
                    onSelect={setChoice}
                    candidate={item.previous}
                    title="現在の参照先を維持する"
                    description="元のパスに現れた画像は、別の新規画像として扱います。"
                  />
                  <Candidate
                    value="use_replacement"
                    choice={choice}
                    onSelect={setChoice}
                    candidate={item.replacement}
                    title="元のパスに現れた画像へ引き継ぐ"
                    description="編集後の画像として、既存ID・タグ・メモ・分類を引き継ぎます。"
                  />
                </fieldset>
                {choice === "use_replacement" && (
                  <p className="link-explanation">
                    元ファイルの内容や場所は変更しません。現在の参照先にあるファイルも、分類のない別項目として残します。引き継ぎ先に追加済みのタグ・メモ・所属は統合し、評価は高い方を残します。表示名は従来の名前を使い、引き継ぎ先の独自の表示名はメモに残します。
                    画像の注釈は、現在の参照先の画像が残る場合はその画像側に保持します。
                  </p>
                )}
                <div className="dialog-actions">
                  <button
                    disabled={!choice || busy}
                    onClick={() => void resolve()}
                  >
                    {busy ? "反映しています…" : "この内容で確定"}
                  </button>
                  <button
                    disabled={busy || (!offset && !index)}
                    onClick={() => next(-1)}
                  >
                    前の確認
                  </button>
                  <span>
                    {offset + index + 1} / {page.data?.total.toLocaleString()}{" "}
                    件
                  </span>
                  <button
                    disabled={
                      busy || offset + index + 1 >= (page.data?.total ?? 0)
                    }
                    onClick={() => next(1)}
                  >
                    保留して次へ
                  </button>
                </div>
              </>
            )}
            <div className="dialog-actions">
              <button
                disabled={busy}
                onClick={() => {
                  setChoice(null);
                  setError("");
                  void page.refetch();
                }}
              >
                更新して再確認
              </button>
              <button disabled={busy} onClick={() => setOpen(false)}>
                あとで確認
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}
function Candidate({
  value,
  choice,
  onSelect,
  candidate,
  title,
  description,
}: {
  value: LinkChoice;
  choice: LinkChoice | null;
  onSelect: (value: LinkChoice) => void;
  candidate: LinkCandidate;
  title: string;
  description: string;
}) {
  const asset = candidate.asset;
  return (
    <label
      className={choice === value ? "link-candidate chosen" : "link-candidate"}
    >
      <span>
        <input
          type="radio"
          name="link-choice"
          value={value}
          checked={choice === value}
          onChange={() => onSelect(value)}
        />
        {title}
      </span>
      <small>{description}</small>
      {asset.thumbnail && (
        <img src={convertFileSrc(asset.thumbnail)} alt={asset.name} />
      )}
      <strong>{asset.name}</strong>
      <span className="path">{asset.path}</span>
      {asset.missing && (
        <span className="error">現在の参照先が見つかりません</span>
      )}
      <small>
        {asset.width} × {asset.height} ·{" "}
        {asset.rating ? "★".repeat(asset.rating) : "未評価"}
      </small>
      <small>タグ: {asset.tags || "なし"}</small>
      {asset.note && <span className="link-note">{asset.note}</span>}
    </label>
  );
}
