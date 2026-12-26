import type { ComponentProps, ReactNode } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { ColumnResizer } from "../../ui/ColumnResizer";
import { PdfOutline, type OutlineEntry } from "./PdfOutline";
import { PdfThumbnails } from "./PdfThumbnails";
import { PdfBookmarks } from "./PdfBookmarks";
import { Tabs } from "../../ui/Tabs";
import { readPdfPanel, savePdfPanel, type PdfPanelTab } from "../pdfPanel";

type Panel = ReturnType<typeof readPdfPanel>;

export function PdfSidePanel({
  id,
  panel,
  onPanelChange,
  tab,
  resizable,
  document,
  outline,
  page,
  labels,
  rotation,
  onDestination,
  onPage,
  bookmarks,
  readings,
}: {
  id: string;
  panel: Panel;
  /** The panel's tab or width changed (already saved). */
  onPanelChange: (panel: Panel) => void;
  tab: PdfPanelTab;
  resizable: boolean;
  document: PDFDocumentProxy;
  outline: OutlineEntry[];
  page: number;
  labels: ComponentProps<typeof PdfThumbnails>["labels"];
  rotation: number;
  onDestination: ComponentProps<typeof PdfOutline>["onNavigate"];
  onPage: (page: number) => void;
  bookmarks: ComponentProps<typeof PdfBookmarks>;
  readings: ReactNode;
}) {
  return (
    <>
      <aside id={id} className="pdf-panel" aria-label="PDFのパネル">
        <Tabs<PdfPanelTab>
          className="pdf-panel-tabs"
          label="PDFのパネルの表示"
          value={tab}
          onChange={(tab) => onPanelChange(savePdfPanel(panel, { tab }))}
          items={[
            { id: "thumbnails", label: "サムネイル" },
            { id: "outline", label: "アウトライン" },
            { id: "bookmarks", label: "ブックマーク" },
            ...(readings ? [{ id: "readings" as const, label: "辞書" }] : []),
          ]}
          buttonType="button"
          idPrefix={id}
          controls={`${id}-content`}
          arrowKeys
        />
        <div
          id={`${id}-content`}
          className="pdf-panel-content"
          role="tabpanel"
          aria-labelledby={`${id}-${tab}`}
        >
          {tab === "outline" ? (
            <PdfOutline
              items={outline}
              document={document}
              page={page}
              onNavigate={onDestination}
            />
          ) : tab === "bookmarks" ? (
            <PdfBookmarks {...bookmarks} />
          ) : tab === "readings" ? (
            readings
          ) : (
            <PdfThumbnails
              key={rotation}
              document={document}
              page={page}
              labels={labels}
              rotation={rotation}
              onNavigate={onPage}
            />
          )}
        </div>
      </aside>
      {resizable && (
        <ColumnResizer
          side="pdf"
          width={panel.width}
          onWidthChange={(width) =>
            onPanelChange(savePdfPanel(panel, { width }))
          }
        />
      )}
    </>
  );
}
