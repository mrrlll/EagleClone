/** Keep CSS punctuation spacing consistent with the width pdf.js assigned to
 * each text run. Chromium can compress adjacent CJK punctuation in a DOM span
 * even though the PDF has a full advance for each character. */
export function alignPdfTextSpacing(layer: HTMLElement) {
  if (!CSS.supports("text-spacing-trim", "space-all")) return;
  const punctuation = /[、。，．！？：；「」『』（）［］｛｝〈〉《》【】]/u;
  const spans = [...layer.querySelectorAll<HTMLElement>("span")].filter(
    (span) =>
      span.style.getPropertyValue("--font-height") &&
      !span.hasAttribute("data-pdf-runs") &&
      punctuation.test(span.textContent ?? ""),
  );
  const pairs = spans.map((span) => {
    const clone = () => {
      const copy = span.cloneNode(false) as HTMLElement;
      copy.removeAttribute("data-pdf-spacing-adjusted");
      copy.textContent = span.textContent;
      copy.style.cssText +=
        ";position:absolute;visibility:hidden;pointer-events:none;transform:none;width:max-content;white-space:pre";
      span.parentElement!.append(copy);
      return copy;
    };
    const original = clone();
    original.style.setProperty("text-spacing-trim", "normal");
    const expanded = clone();
    expanded.style.setProperty("text-spacing-trim", "space-all");
    return { span, original, expanded };
  });
  const vertical = ["90", "270"].includes(layer.dataset.mainRotation ?? "");
  const extent = (element: HTMLElement) => {
    const rect = element.getBoundingClientRect();
    return vertical ? rect.height : rect.width;
  };
  const measurements = pairs.map(({ original, expanded }) => [
    extent(original),
    extent(expanded),
  ]);
  pairs.forEach(({ span, original, expanded }, index) => {
    original.remove();
    expanded.remove();
    const [before, after] = measurements[index];
    if (before > 0 && after > 0) {
      span.style.setProperty("--pdf-spacing-adjust", String(before / after));
      span.dataset.pdfSpacingAdjusted = "";
    }
  });
}
