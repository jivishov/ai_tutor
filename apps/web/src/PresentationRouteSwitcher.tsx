import type { PresentationRoute } from "@atlas/contracts";

export function PresentationRouteSwitcher({ selectedRoute, onChange, disabled = false }: {
  selectedRoute: PresentationRoute;
  onChange: (route: PresentationRoute) => void;
  disabled?: boolean;
}) {
  return (
    <div className="presentation-route-switcher" role="group" aria-label="Presentation route">
      <span>Route</span>
      <button type="button" aria-pressed={selectedRoute === "classic"} disabled={disabled} onClick={() => onChange("classic")}>Classic Study</button>
      <button type="button" aria-pressed={selectedRoute === "flow"} disabled={disabled} onClick={() => onChange("flow")}>Flow Tutorial</button>
    </div>
  );
}
