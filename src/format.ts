export function formatDuration(milliseconds: number) {
  return `${Math.floor(milliseconds / 60000)}:${String(Math.floor(milliseconds / 1000) % 60).padStart(2, "0")}`;
}
export function formatFileSize(bytes: number, mbDigits = 2) {
  if (bytes < 1024) return `${bytes.toLocaleString("ja-JP")} バイト`;
  return bytes >= 1024000
    ? `${(bytes / 1048576).toFixed(mbDigits)} MB`
    : `${(bytes / 1024).toFixed(1)} KB`;
}

export function plainPath(path: string) {
  return path.replace(/^\\\\\?\\(UNC\\)?/, (_, unc) => (unc ? "\\\\" : ""));
}
const dateTime = new Intl.DateTimeFormat("ja-JP", {
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  hour12: false,
});

const compactDateTime = new Intl.DateTimeFormat("ja-JP", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});
const time = new Intl.DateTimeFormat("ja-JP", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

export function formatRelativeDate(milliseconds: number, now = Date.now()) {
  const days = Math.floor(Math.abs(milliseconds - now) / 86_400_000);
  if (days === 0) return formatDateTime(milliseconds);
  return new Intl.RelativeTimeFormat("ja-JP", { numeric: "always" }).format(
    milliseconds > now ? days : -days,
    "day",
  );
}

export function formatDateTime(
  milliseconds: number,
  style: "default" | "compact" | "full" | "time" = "default",
) {
  if (style === "full") return new Date(milliseconds).toLocaleString("ja-JP");
  if (style === "compact") return compactDateTime.format(milliseconds);
  if (style === "time") return time.format(milliseconds);
  return dateTime.format(milliseconds);
}
