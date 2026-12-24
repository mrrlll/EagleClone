import { lazy, Suspense, type ComponentProps, type RefObject } from "react";
import { invoke } from "../ipc";
import { isDialogOpen } from "../keyboard";
import { Preview } from "../viewer/Preview";
import { PluginFrame } from "../plugins/PluginFrame";
import type { pluginViewer } from "../plugins/plugins";
import { ReaderPaneHeader } from "../toolbar/Toolbar";
import type { ReaderHandle } from "../viewer/ReaderHandle";
import type { AnnotationTarget } from "../inspector/InspectorExtras";
import type { Asset } from "../generated/Asset";
import { notifyError as setError } from "./useNotifications";
import { isVisualMedia } from "./readers";

const FontReader = lazy(() => import("../viewer/FontReader"));
const PdfReader = lazy(() => import("../viewer/pdf/PdfReader"));
const DocumentReader = lazy(() => import("../documents/DocumentReader"));
const HtmlReader = lazy(() => import("../viewer/HtmlReader"));
const SheetView = lazy(() => import("../sheets/SheetView"));

/**
 * The file open in place of the list (3 panes) or beside it (4 panes): a
 * plugin's viewer, or the reader for fonts, documents, sheets, media or PDF.
 */
export function ReaderPane({
  asset,
  splitView,
  overlayOpen,
  viewer,
  readerHandle,
  readerActions,
  annotationTarget,
  mediaNavigation,
  onCloseReader,
  onClosePreview,
  onOpenAsset,
}: {
  asset: Asset;
  splitView: boolean;
  /** The same file is also shown in the overlay preview. */
  overlayOpen: boolean;
  viewer: ReturnType<typeof pluginViewer>;
  readerHandle: RefObject<ReaderHandle | null>;
  readerActions: Omit<
    ComponentProps<typeof ReaderPaneHeader>,
    "name" | "onClose"
  >;
  annotationTarget: AnnotationTarget | null;
  mediaNavigation: {
    onNavigate: (delta: number) => void;
    canPrevious: boolean;
    canNext: boolean;
  };
  /** Closes after the reader has saved its edits. */
  onCloseReader: () => void;
  onClosePreview: () => void;
  onOpenAsset: (asset: Asset) => void;
}) {
  return (
    <section
      className="inline-reader-pane"
      aria-label={splitView ? "ビューアー" : undefined}
      tabIndex={splitView ? 0 : undefined}
      onKeyDown={
        splitView
          ? (event) => {
              if (
                event.key !== "Escape" ||
                event.defaultPrevented ||
                !event.currentTarget.contains(event.target as Node) ||
                event.nativeEvent.isComposing ||
                isDialogOpen()
              )
                return;
              event.preventDefault();
              onCloseReader();
            }
          : undefined
      }
    >
      {splitView && (
        <ReaderPaneHeader
          name={asset.name}
          onClose={onCloseReader}
          {...readerActions}
        />
      )}
      <Suspense
        fallback={
          <div className="inline-pdf-loading">プレビューを準備しています…</div>
        }
      >
        {asset.kind === "html" ? (
          <HtmlReader key={asset.id} asset={asset} onClose={onCloseReader} />
        ) : viewer ? (
          <PluginFrame
            key={asset.id}
            plugin={viewer.plugin}
            entry={viewer.entry}
            query={{ id: asset.id }}
            title={asset.name}
            className="plugin-frame plugin-viewer"
          />
        ) : asset.kind === "font" ? (
          <FontReader
            key={asset.id}
            asset={asset}
            onClose={splitView || overlayOpen ? undefined : onClosePreview}
          />
        ) : asset.kind === "document" ? (
          <DocumentReader
            ref={readerHandle}
            key={asset.id}
            asset={asset}
            onClose={splitView || overlayOpen ? undefined : onClosePreview}
            onOpenAsset={(id) =>
              void invoke("get_asset", { id })
                .then(onOpenAsset)
                .catch((error) => setError(String(error)))
            }
          />
        ) : asset.kind === "sheet" ? (
          <SheetView
            ref={readerHandle}
            key={asset.id}
            asset={asset}
            onClose={onClosePreview}
          />
        ) : isVisualMedia(asset) ? (
          <Preview
            key={asset.id}
            asset={asset}
            inline
            onClose={onCloseReader}
            annotationTarget={
              !overlayOpen ? (annotationTarget ?? undefined) : undefined
            }
            {...mediaNavigation}
          />
        ) : (
          <PdfReader
            ref={readerHandle}
            key={asset.id}
            asset={asset}
            onClose={
              overlayOpen
                ? undefined
                : splitView
                  ? onCloseReader
                  : onClosePreview
            }
          />
        )}
      </Suspense>
    </section>
  );
}
