export type StudyView = "flow" | "classic" | "outline" | "atlas";

export function ViewControl({ selected, onChange, disabled = false, compact = false }: {
  selected: StudyView;
  onChange: (view: StudyView) => void;
  disabled?: boolean;
  compact?: boolean;
}) {
  return (
    <div className={compact ? "view-control compact" : "view-control"} role="group" aria-label="View">
      <span>View</span>
      {(["flow", "classic", "outline", "atlas"] as const).map((view) => (
        <button
          key={view}
          type="button"
          aria-pressed={selected === view}
          disabled={disabled}
          onClick={() => onChange(view)}
        >
          {view === "flow" ? "Flow" : view === "classic" ? "Classic" : view === "outline" ? "Outline" : "Atlas"}
        </button>
      ))}
    </div>
  );
}
