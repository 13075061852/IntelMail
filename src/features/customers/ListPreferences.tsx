export function PaneDivider() {
  const setWidth = (value: number) => {
    const width = Math.max(32, Math.min(64, value));
    document.documentElement.style.setProperty("--detail-width", `${width}%`);
    localStorage.setItem("intelmail.detailWidth", String(width));
  };
  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label="调整详情宽度"
      aria-orientation="vertical"
      className="pane-divider"
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          e.preventDefault();
          setWidth(
            (Number(localStorage.getItem("intelmail.detailWidth")) || 47) +
              (e.key === "ArrowLeft" ? 2 : -2),
          );
        }
      }}
      onPointerDown={(e) => {
        const parent = e.currentTarget.parentElement;
        if (!parent) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
        const rect = e.currentTarget.parentElement!.getBoundingClientRect();
        setWidth(((rect.right - e.clientX) / rect.width) * 100);
      }}
      onPointerUp={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId))
          e.currentTarget.releasePointerCapture(e.pointerId);
      }}
    />
  );
}
