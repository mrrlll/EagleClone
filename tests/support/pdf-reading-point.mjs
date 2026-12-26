export async function pdfReadingPoint(
  browser,
  page,
  search,
  select = 0,
  { drag = false } = {},
) {
  let result;
  await browser.waitUntil(async () => {
    result = await browser.execute(
      (page, search, select, drag) => {
        const layer = document.querySelector(
          `.pdfViewer [data-page-number="${page}"] .textLayer`,
        );
        if (!layer) return null;
        const box = layer.getBoundingClientRect();
        if (box.top >= innerHeight || box.bottom <= 0) return null;
        const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
        const nodes = [];
        for (let node = walker.nextNode(); node; node = walker.nextNode())
          nodes.push(node);
        const all = nodes.map((node) => node.data).join("");
        const start = all.indexOf(search);
        if (start < 0) return null;
        const pos = (index) => {
          for (const node of nodes) {
            if (index < node.length) return [node, index];
            index -= node.length;
          }
          return [nodes.at(-1), nodes.at(-1).length];
        };
        const range = document.createRange();
        range.setStart(...pos(start));
        range.setEnd(...pos(start + (select || 1)));
        if (select && !drag) {
          window.getSelection().removeAllRanges();
          window.getSelection().addRange(range);
        }
        const rect = range.getClientRects()[0];
        return rect
          ? {
              x: Math.round((rect.left + rect.right) / 2),
              y: Math.round((rect.top + rect.bottom) / 2),
              ...(drag && {
                left: Math.round(rect.left) + 2,
                right: Math.round(rect.right) - 2,
              }),
            }
          : null;
      },
      page,
      search,
      select,
      drag,
    );
    return !!result;
  });
  return result;
}
