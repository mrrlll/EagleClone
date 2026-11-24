import { useEffect, useMemo, useRef, useState } from "react";

/** Width of one bar and its gap, in CSS pixels. */
const pitch = 3;

/** Groups `peaks` (0–255) into `count` bars, keeping each group's loudest. */
export function bars(peaks: number[], count: number) {
  if (!peaks.length || count < 1) return [];
  return Array.from({ length: count }, (_, i) => {
    const start = Math.floor((i * peaks.length) / count);
    const end = Math.max(
      start + 1,
      Math.floor(((i + 1) * peaks.length) / count),
    );
    let loudest = 0;
    for (let j = start; j < end && j < peaks.length; j++)
      loudest = Math.max(loudest, peaks[j]);
    return loudest / 255;
  });
}

/**
 * The sound's shape behind the seek bar: the played part in the accent
 * colour. The bar (an `input type=range`) stays on top for the pointer and
 * the keys; this only draws.
 */
export function Waveform({ peaks }: { peaks: number[] }) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) =>
      setWidth(Math.round(entry.contentRect.width)),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const path = useMemo(() => {
    const values = bars(peaks, Math.floor(width / pitch));
    // One path of bars mirrored around the middle (viewBox 0..n × 0..100).
    return values
      .map((value, i) => {
        const half = Math.max(2, value * 48);
        return `M${i + 0.15} ${50 - half}h0.7v${half * 2}h-0.7z`;
      })
      .join("");
  }, [peaks, width]);
  const count = Math.max(1, Math.floor(width / pitch));
  return (
    <div className="audio-waveform" ref={box} aria-hidden="true">
      {[false, true].map((played) => (
        <svg
          key={String(played)}
          className={played ? "audio-waveform-played" : undefined}
          viewBox={`0 0 ${count} 100`}
          preserveAspectRatio="none"
        >
          <path d={path} />
        </svg>
      ))}
    </div>
  );
}
