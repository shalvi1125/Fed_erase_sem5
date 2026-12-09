import { CELLS, GRID_SIDE, type Layout, type SceneInputs } from "@/lib/theater/derive";

/**
 * The 2D view of the global model: the same 100 cubes as the 3D scene, without
 * motion. A removed cube keeps a dashed outline so the change stays visible.
 */
export function Waffle({ layout, colors, scene, round }: { layout: Layout; colors: string[]; scene: SceneInputs; round: number | null }) {
  const byIndex = new Map(layout.cells.map((cell) => [cell.index, cell]));
  const target = layout.participants.find((p) => p.is_target);
  const summary = layout.participants.map((p) => `${p.label} ${p.cells}`).join(", ");
  return (
    <div
      role="img"
      aria-label={`Global model as ${CELLS} cubes: ${summary}. ${target ? `${scene.dissolved} of ${target.label}'s ${layout.targetCells} cubes removed.` : ""}`}
      className="grid aspect-square w-full max-w-[380px] gap-[3px]"
      style={{ gridTemplateColumns: `repeat(${GRID_SIDE}, minmax(0, 1fr))` }}
    >
      {Array.from({ length: CELLS }, (_, index) => {
        const cell = byIndex.get(index);
        if (!cell) return <span key={index} className="rounded-[3px] bg-text/5" />;
        const color = colors[cell.owner % colors.length] ?? "#4f8bff";
        const gone = cell.target && cell.removalOrder < scene.dissolved;
        const hot = cell.target && (round === null ? scene.lit : cell.round === round);
        return (
          <span
            key={index}
            className="rounded-[3px]"
            style={
              gone
                ? { border: `1px dashed ${color}`, opacity: 0.45 }
                : {
                    background: color,
                    opacity: cell.target && round !== null && cell.round !== round ? 0.35 : hot ? 1 : 0.7,
                    boxShadow: hot ? `0 0 8px ${color}` : undefined,
                  }
            }
          />
        );
      })}
    </div>
  );
}
