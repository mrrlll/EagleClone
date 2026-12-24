import { queryKeys } from "../queryKeys";
import { useQuery } from "@tanstack/react-query";
import type { Asset } from "../generated/Asset";
import { invoke } from "../ipc";
import { formatDuration } from "../format";
import { InspectorSection } from "./InspectorSection";

type Row = [label: string, value: string | number | null];

const encodings = {
  utf8: "UTF-8",
  utf8_bom: "UTF-8 BOM",
  utf16_le: "UTF-16 LE",
  utf16_be: "UTF-16 BE",
  shift_jis: "Shift_JIS",
};

function pdfSize(width: number, height: number) {
  // The PDF renderer reports page dimensions in 96-DPI device-independent pixels.
  width = (width * 25.4) / 96;
  height = (height * 25.4) / 96;
  const papers = [
    ["A3", 297, 420],
    ["A4", 210, 297],
    ["A5", 148, 210],
    ["Letter", 215.9, 279.4],
    ["Legal", 215.9, 355.6],
  ] as const;
  const short = Math.min(width, height);
  const long = Math.max(width, height);
  const paper = papers.find(
    ([, w, h]) => Math.abs(short - w) < 1 && Math.abs(long - h) < 1,
  );
  const mm = new Intl.NumberFormat("ja-JP", { maximumFractionDigits: 1 });
  return [paper?.[0], mm.format(width) + " × " + mm.format(height) + " mm"]
    .filter(Boolean)
    .join(" ・ ");
}

async function readDetails(asset: Asset, extension: string): Promise<Row[]> {
  const { id, kind } = asset;
  if (kind === "font") {
    const info = await invoke("font_info", { id });
    return [
      ["ファミリー", info.family],
      ["スタイル", info.style],
      ["正式名", info.full_name],
      ["グリフ数", info.glyph_count.toLocaleString("ja-JP")],
      [
        "日本語",
        /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(info.glyphs) &&
        /\p{Script=Han}/u.test(info.glyphs)
          ? "かな・漢字あり"
          : null,
      ],
    ];
  }
  if (kind === "audio") {
    const info = await invoke("audio_info", { id });
    return [
      ["タイトル", info.title],
      ["アーティスト", info.artist],
      ["アルバム", info.album],
      [
        "サンプルレート",
        info.sample_rate > 0 ? info.sample_rate / 1000 + " kHz" : null,
      ],
      [
        "チャンネル",
        info.channels === 2
          ? "ステレオ"
          : info.channels === 1
            ? "モノラル"
            : info.channels || null,
      ],
      ["コーデック", info.codec],
      ["ジャケット", info.has_artwork ? "あり" : "なし"],
    ];
  }
  if (kind === "document") {
    const info = await invoke("read_text_file", { id });
    const lines = info.text.match(/\n/g)?.length ?? 0;
    let headings: number | null = null;
    if (["MD", "MARKDOWN"].includes(extension)) {
      const { markdownLanguage } = await import("@codemirror/lang-markdown");
      let count = 0;
      markdownLanguage.parser.parse(info.text).iterate({
        enter(node) {
          if (/^(ATX|Setext)Heading/.test(node.name)) count++;
        },
      });
      headings = count;
    }
    return [
      ["文字コード", encodings[info.encoding]],
      ["改行", info.crlf ? "CRLF" : "LF"],
      ["文字数", Array.from(info.text).length.toLocaleString("ja-JP")],
      ["行数", (info.text ? lines + 1 : 0).toLocaleString("ja-JP")],
      ["見出し数", headings],
    ];
  }
  if (kind === "sheet") {
    const book = await invoke("sheet_open", { id });
    try {
      return [
        ["シート数", book.sheets.length],
        ...book.sheets.map((sheet): Row => [
          sheet.name,
          sheet.rows + " 行 × " + sheet.columns + " 列",
        ]),
      ];
    } finally {
      await invoke("sheet_close", { session: book.session });
    }
  }
  const info = await invoke("preview_info", { id, animate: true });
  if (extension === "PDF")
    return [
      ["ページ数", info.page_count],
      [
        "1ページ目",
        info.width > 0 && info.height > 0
          ? pdfSize(info.width, info.height)
          : null,
      ],
    ];
  if (kind === "video") return [["コーデック", info.codec]];
  return [
    ["アニメーション", info.can_animate ? "対応" : null],
    [
      "長さ",
      info.duration_ms == null ? null : formatDuration(info.duration_ms),
    ],
  ];
}

export function FormatDetails({
  asset,
  extension,
}: {
  asset: Asset;
  extension: string;
}) {
  const supported =
    asset.kind !== "image" ||
    ["PDF", "GIF", "APNG", "WEBP"].includes(extension);
  if (!supported || asset.kind === "html" || asset.missing) return null;
  return (
    <InspectorSection
      id="format"
      title="形式別の詳細"
      startClosed
      className="inspector-format-details"
    >
      {(open) => (
        <FormatRows asset={asset} extension={extension} enabled={open} />
      )}
    </InspectorSection>
  );
}

function FormatRows({
  asset,
  extension,
  enabled,
}: {
  asset: Asset;
  extension: string;
  enabled: boolean;
}) {
  const details = useQuery({
    queryKey: queryKeys.inspectorDetails(asset.id, asset.path, asset.modified_ms),
    queryFn: () => readDetails(asset, extension),
    enabled,
    staleTime: 60_000,
  });
  const rows = details.data?.filter(
    ([, value]) => value != null && value !== "",
  );
  return (
    <>
      {details.isFetching && !details.data ? (
        <p role="status">読み込み中…</p>
      ) : null}
      {details.isError ? (
        <p className="inspector-error">詳細を読み込めませんでした。</p>
      ) : null}
      {rows?.length ? (
        <dl className="inspector-info">
          {rows.map(([label, value], index) => (
            <div key={index} className="inspector-info-row">
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      ) : details.isSuccess ? (
        <p>詳細はありません。</p>
      ) : null}
    </>
  );
}
