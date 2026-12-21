(() => {
  const spanSelector = "span[data-angle]";
  let anchor;

  function textPoint(x, y) {
    const caret = document.caretPositionFromPoint?.(x, y);
    if (caret) return { node: caret.offsetNode, offset: caret.offset };
    const range = document.caretRangeFromPoint?.(x, y);
    if (range) return { node: range.startContainer, offset: range.startOffset };
  }

  // Project the pointer onto each run's advance axis, including rotated text.
  // Outside a run, the nearest run's first or last caret is a stable endpoint.
  function nearestPoint(section, x, y) {
    let best;
    let distance = Infinity;
    for (const span of section.querySelectorAll(spanSelector)) {
      const rect = span.getBoundingClientRect();
      const angle = Number(span.dataset.angle);
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      const centerX = (rect.left + rect.right) / 2;
      const centerY = (rect.top + rect.bottom) / 2;
      const dx = x - centerX;
      const dy = y - centerY;
      const along = dx * cos + dy * sin;
      const across = dy * cos - dx * sin;
      const width =
        span.offsetWidth * Number(span.style.getPropertyValue("--stretch"));
      const gap = Math.hypot(Math.max(0, Math.abs(along) - width / 2), across);
      if (gap >= distance) continue;
      distance = gap;
      best = {
        span,
        along,
        width,
        x: centerX + along * cos,
        y: centerY + along * sin,
      };
    }
    if (!best) return;
    if (Math.abs(best.along) < best.width / 2) {
      const caret = textPoint(best.x, best.y);
      if (caret?.node === best.span.firstChild) return caret;
    }
    return {
      node: best.span.firstChild,
      offset: best.along < 0 ? 0 : best.span.textContent.length,
    };
  }

  document.addEventListener("pointerdown", (event) => {
    anchor = undefined;
    if (
      event.button !== 0 ||
      event.shiftKey ||
      !event.target.closest(spanSelector)
    )
      return;
    const point = textPoint(event.clientX, event.clientY);
    if (point?.node.parentElement?.matches(spanSelector))
      anchor = { ...point, x: event.clientX, y: event.clientY };
  });

  document.addEventListener("pointercancel", () => {
    anchor = undefined;
  });
  document.addEventListener("pointerup", (event) => {
    const start = anchor;
    anchor = undefined;
    if (
      !start ||
      Math.hypot(event.clientX - start.x, event.clientY - start.y) < 3
    )
      return;
    const target = document.elementFromPoint(event.clientX, event.clientY);
    const section = target?.closest("section");
    if (!section) return;
    const run = target.closest(spanSelector);
    if (run && start.node.parentElement.closest("section") === section) return;
    // Some browsers clamp native drags to the page where they started.
    const caret = run && textPoint(event.clientX, event.clientY);
    const end =
      caret?.node.parentElement === run
        ? caret
        : nearestPoint(section, event.clientX, event.clientY);
    if (!end) return;
    // Apply after the browser finishes its native drag selection.
    setTimeout(() => {
      getSelection().setBaseAndExtent(
        start.node,
        start.offset,
        end.node,
        end.offset,
      );
    }, 0);
  });

  document.addEventListener("copy", (event) => {
    const selection = getSelection();
    if (!event.clipboardData || !selection?.rangeCount || selection.isCollapsed)
      return;
    // Firefox splits a selection at the non-selectable page images. Each DOM
    // range already contains the literal separators for its portion.
    let text = "";
    for (let index = 0; index < selection.rangeCount; index++) {
      const range = selection.getRangeAt(index);
      if (!document.body.contains(range.commonAncestorContainer)) return;
      text += range.toString();
    }
    event.clipboardData.setData("text/plain", text);
    event.preventDefault();
  });
})();
