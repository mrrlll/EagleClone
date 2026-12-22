(() => {
  if (!window.IntersectionObserver || !HTMLImageElement.prototype.decode)
    return;

  document.addEventListener(
    "DOMContentLoaded",
    () => {
      const near = new Set();
      const requested = new WeakSet();
      let previous = scrollY;
      let direction = 0;
      let until = 0;
      let active = 0;

      function warm() {
        if (!direction || performance.now() >= until || active >= 2) return;
        const forward = [];
        for (const img of near) {
          if (requested.has(img)) continue;
          const { top, bottom } = img.getBoundingClientRect();
          const distance = direction > 0 ? top - innerHeight : -bottom;
          if (distance >= 0 && distance <= 2250)
            forward.push({ img, distance });
        }
        forward.sort((a, b) => a.distance - b.distance);
        for (const { img } of forward) {
          if (active >= 2) break;
          requested.add(img);
          active++;
          img.loading = "eager";
          img
            .decode()
            .catch(() => {})
            .finally(() => {
              active--;
              warm();
            });
        }
      }

      const observer = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (entry.isIntersecting) near.add(entry.target);
            else near.delete(entry.target);
          }
          warm();
        },
        { rootMargin: "2250px 0px" },
      );
      for (const img of document.images) observer.observe(img);
      addEventListener(
        "scroll",
        () => {
          const delta = scrollY - previous;
          previous = scrollY;
          if (!delta) return;
          if (Math.abs(delta) > innerHeight * 0.85) {
            direction = 0;
            until = 0;
            return;
          }
          direction = Math.sign(delta);
          until = performance.now() + 120;
          warm();
        },
        { passive: true },
      );
    },
    { once: true },
  );
})();
