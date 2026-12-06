import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";
import { notifyError } from "../../app/useNotifications";
import { subscribeTauriEvent, tauriEvents } from "../../events";
import type { PdfBookmark } from "../../generated/PdfBookmark";
import { invoke } from "../../ipc";
import { ContextMenu } from "../../ui/ContextMenu";
import { Icon } from "../../ui/Icon";
import { pdfBookmarkExcerpt } from "./pdfBookmarkText";

export function usePdfBookmarks(assetId: string, enabled: boolean) {
  const client = useQueryClient();
  const queryKey = ["pdf-bookmarks", assetId] as const;
  useEffect(() => {
    if (!enabled) return;
    const refresh = () =>
      client.invalidateQueries({ queryKey: ["pdf-bookmarks", assetId] });
    const subscription = subscribeTauriEvent<string>(
      tauriEvents.pdfBookmarksChanged,
      ({ payload }) => {
        if (payload === assetId) void refresh();
      },
    );
    // A write can land between the first query and listener registration.
    let active = true;
    void subscription.ready
      .then(() => {
        if (active) void refresh();
      })
      .catch((error) => {
        if (active) notifyError(String(error));
      });
    return () => {
      active = false;
      subscription.stop();
    };
  }, [assetId, client, enabled]);
  const query = useQuery({
    queryKey,
    queryFn: () => invoke("pdf_bookmarks", { assetId }),
    enabled,
  });
  return {
    data: query.data,
    status: query.status,
    invalidate: () => client.invalidateQueries({ queryKey }),
  };
}

export function PdfBookmarks({
  bookmarks,
  status,
  onOpen,
  onRename,
  onDelete,
}: {
  bookmarks: PdfBookmark[];
  status: "pending" | "error" | "success";
  onOpen: (bookmark: PdfBookmark) => void;
  onRename: (bookmark: PdfBookmark) => void;
  onDelete: (bookmark: PdfBookmark) => Promise<void>;
}) {
  const [menu, setMenu] = useState<{ x: number; y: number; id: string }>();
  const closeMenu = useCallback(() => setMenu(undefined), []);
  const item = menu && bookmarks.find(({ id }) => id === menu.id);
  if (!bookmarks.length) {
    const message = {
      pending: "ブックマークを読み込んでいます…",
      error: "ブックマークを読み込めませんでした。",
      success: "ブックマークがありません。",
    }[status];
    return (
      <p className="pdf-bookmarks-empty" role="status">
        {message}
      </p>
    );
  }
  return (
    <>
      <ul className="pdf-bookmarks" aria-label="PDFのブックマーク">
        {bookmarks.map((bookmark) => (
          <li key={bookmark.id}>
            <button
              type="button"
              onClick={() => onOpen(bookmark)}
              onContextMenu={(event) => {
                event.preventDefault();
                const box = event.currentTarget.getBoundingClientRect();
                setMenu({
                  x: event.clientX || box.left,
                  y: event.clientY || box.bottom,
                  id: bookmark.id,
                });
              }}
            >
              <Icon name="bookmark" />
              <span className="pdf-bookmark-name" title={bookmark.name}>
                {bookmark.name}
              </span>
              <span className="pdf-bookmark-page">{bookmark.page} ページ</span>
              {bookmark.anchors.length > 0 && (
                <span className="pdf-bookmark-excerpt">
                  {pdfBookmarkExcerpt(bookmark.anchors, 120)}
                </span>
              )}
            </button>
          </li>
        ))}
      </ul>
      {menu && item && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          title={item.name}
          groups={[
            [
              {
                id: "rename-bookmark",
                label: "名前を変更",
                icon: "edit",
                run: () => onRename(item),
              },
              {
                id: "delete-bookmark",
                label: "削除",
                icon: "trash",
                danger: true,
                run: () => onDelete(item),
              },
            ],
          ]}
          onClose={closeMenu}
          onError={notifyError}
        />
      )}
    </>
  );
}
