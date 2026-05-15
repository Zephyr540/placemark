/**
 * Vertical icon rail pinned to the right edge of the map.
 *
 * Replaces Placemark Play's default chrome (top menu bar + tabbed
 * right panel) with an ArcGIS-style rail: small icon buttons that
 * toggle docked panels (Feature, Table, Layers).
 *
 *   ┌─────────────────────────────────────┬───┐
 *   │                                     │ ▣ │  ← Feature
 *   │              MAP                    │ ▤ │  ← Table
 *   │                                     │ ◳ │  ← Layers (toggles left panel)
 *   │                                     │   │
 *   └─────────────────────────────────────┴───┘
 *           ▲ panel docks here when icon is active
 */
import { useAtom } from "jotai";
import { useCallback } from "react";
import { Tooltip as T } from "radix-ui";
import { InfoCircledIcon, RowsIcon } from "@radix-ui/react-icons";
import clsx from "clsx";
import { splitsAtom, tabAtom, TabOption } from "state/jotai";
import { StyledTooltipArrow, TContent } from "./elements";

interface RailButtonProps {
  active: boolean;
  label: string;
  onClick: () => void;
  children: React.ReactNode;
}

function RailButton({ active, label, onClick, children }: RailButtonProps) {
  return (
    <T.Root delayDuration={150}>
      <T.Trigger asChild>
        <button
          type="button"
          onClick={onClick}
          aria-label={label}
          aria-pressed={active}
          className={clsx(
            "w-10 h-10 flex items-center justify-center rounded-md transition-colors",
            active
              ? "bg-gray-700 text-white"
              : "text-gray-300 hover:bg-gray-800 hover:text-white",
          )}
        >
          {children}
        </button>
      </T.Trigger>
      <TContent side="left">
        <StyledTooltipArrow />
        {label}
      </TContent>
    </T.Root>
  );
}

export function CoffeeRail() {
  const [splits, setSplits] = useAtom(splitsAtom);
  const [tab, setTab] = useAtom(tabAtom);

  const featureActive = splits.rightOpen;
  const layersActive = splits.leftOpen;
  // Table view is still reachable from the tab strip inside the Feature panel.
  void tab; // silence unused (kept for future ergonomics — switch tab on open)

  const toggleRightWithTab = useCallback(
    (target: TabOption) => {
      // Same tab again on an open panel → close. Otherwise switch tab and open.
      if (splits.rightOpen && tab === target) {
        setSplits({ ...splits, rightOpen: false });
        return;
      }
      setTab(target);
      if (!splits.rightOpen) {
        setSplits({ ...splits, rightOpen: true });
      }
    },
    [splits, tab, setSplits, setTab],
  );

  const toggleLeft = useCallback(() => {
    setSplits({ ...splits, leftOpen: !splits.leftOpen });
  }, [splits, setSplits]);

  return (
    <div
      className="w-12 shrink-0 bg-gray-900 border-l border-black/40
        flex flex-col items-center gap-1 py-2"
    >
      <RailButton
        active={featureActive}
        label="Features and Table"
        onClick={() => toggleRightWithTab(TabOption.Feature)}
      >
        <InfoCircledIcon className="w-5 h-5" />
      </RailButton>

      <div className="w-6 h-px bg-gray-700 my-1" />

      <RailButton
        active={layersActive}
        label="Directory Explorer"
        onClick={toggleLeft}
      >
        <RowsIcon className="w-5 h-5" />
      </RailButton>
    </div>
  );
}
