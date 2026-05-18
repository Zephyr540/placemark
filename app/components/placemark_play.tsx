import { CoffeeHoverBridge } from "app/components/coffee_hover_bridge";
import { CoffeeRail } from "app/components/coffee_rail";
import { Dialogs } from "app/components/dialogs";
import Drop from "app/components/drop";
import { EstateSelector } from "app/components/estate_selector";
import { MapComponent } from "app/components/map_component";
import Modes from "app/components/modes";
import { TileOverlayButton } from "app/components/tile_overlay_button";
import type PMap from "app/lib/pmap";
import "styles/globals.css";
import "core-js/features/array/at";
import {
  DndContext,
  PointerSensor,
  useDraggable,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { restrictToWindowEdges } from "@dnd-kit/modifiers";
import { CSS } from "@dnd-kit/utilities";
import { MoveIcon, UpdateIcon } from "@radix-ui/react-icons";
import { ErrorBoundary } from "app/components/elements";
import { Keybindings } from "app/components/keybindings";
import Notifications from "app/components/notifications";
import { BottomPanel, FullPanel, SidePanel } from "app/components/panels";
import {
  BottomResizer,
  Resizer,
  useBigScreen,
  useWindowResizeSplits,
} from "app/components/resizer";
import { MapContext } from "app/context/map_context";
import { useImportFile, useImportString } from "app/hooks/use_import";
import { DEFAULT_IMPORT_OPTIONS, detectType } from "app/lib/convert";
import clsx from "clsx";
import { atom, useAtom, useAtomValue, useSetAtom } from "jotai";
import debounce from "lodash/debounce";
import { Tooltip as T } from "radix-ui";
import {
  Suspense,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import toast from "react-hot-toast";
import { dialogAtom, splitsAtom, themeAtom } from "state/jotai";
import { match } from "ts-pattern";
import { useSearchParams } from "wouter";
import { Button } from "./elements";
import { FeatureEditorFolder } from "./panels/feature_editor/feature_editor_folder";
import { Visual } from "./visual";

type ResolvedLayout = "HORIZONTAL" | "VERTICAL" | "FLOATING";

interface Transform {
  x: number;
  y: number;
}

const persistentTransformAtom = atom<Transform>({
  x: 5,
  y: 5,
});

function UrlAPI() {
  const doImportString = useImportString();
  const setDialogState = useSetAtom(dialogAtom);
  const doImportFile = useImportFile();
  const [searchParams] = useSearchParams();
  const load = searchParams?.get("load");
  const done = useRef<boolean>(false);

  useEffect(() => {
    if (load && !done.current) {
      done.current = true;
      (async () => {
        try {
          const url = new URL(load);
          if (url.protocol === "https:") {
            const res = await fetch(url);
            const buffer = await res.arrayBuffer();
            const file = new File(
              [buffer],
              url.pathname.split("/").pop() || "",
              {
                type: res.headers.get("Content-Type") || "",
              },
            );
            const options = (await detectType(file)).unsafeCoerce();
            doImportFile(file, options, () => {});
          } else if (url.protocol === "data:") {
            const [description, ...parts] = url.pathname.split(",");
            const data = parts.join(",");
            const [type, encoding] = description.split(";", 2) as [
              string,
              string | undefined,
            ];

            const decoded = match(encoding)
              .with(undefined, () => decodeURIComponent(data))
              .with("base64", () => atob(data))
              .otherwise(() => {
                throw new Error("Unknown encoding in data url");
              });

            if (type === "application/json") {
              doImportString(
                decoded,
                {
                  ...DEFAULT_IMPORT_OPTIONS,
                  type: "geojson",
                },
                (...args) => {
                  // eslint-disable-next-line no-console
                  console.log(args);
                },
              );
            } else {
              setDialogState({
                type: "load_text",
                initialValue: decoded,
              });
            }
          } else {
            toast.error(
              "Couldn’t handle this ?load argument - urls and data urls are supported",
            );
          }
        } catch (e) {
          toast.error(
            e instanceof Error ? e.message : "Failed to load data from URL",
          );
        }
      })();
    }
  }, [load, doImportString, doImportFile, setDialogState]);

  return null;
}

export function PlacemarkPlay() {
  const [map, setMap] = useState<PMap | null>(null);
  useWindowResizeSplits();
  const splits = useAtomValue(splitsAtom);
  const isBigScreen = useBigScreen();

  let layout: ResolvedLayout = "HORIZONTAL";

  switch (splits.layout) {
    case "VERTICAL":
      layout = "VERTICAL";
      break;
    case "AUTO":
      layout = isBigScreen ? "HORIZONTAL" : "VERTICAL";
      break;
    case "FLOATING": {
      layout = "FLOATING";
      break;
    }
  }

  const sensor = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: 2,
      },
    }),
  );

  const [persistentTransform, setPersistentTransform] = useAtom(
    persistentTransformAtom,
  );

  const theme = useAtomValue(themeAtom);

  return (
    <main
      className={clsx([
        "h-screen flex flex-col bg-white dark:bg-gray-800",
        theme === "dark" ? "dark" : "",
      ])}
    >
      <T.Provider>
        <MapContext.Provider value={map}>
          <ErrorBoundary
            fallback={(props) => {
              return (
                <div className="h-20 flex items-center justify-center px-2 gap-x-2">
                  An error occurred
                  <Button onClick={() => props.resetError()}>
                    <UpdateIcon /> Try again
                  </Button>
                </div>
              );
            }}
          >
            {/*
              Single thin toolbar at the top of the iframe:
              left  — drawing modes (point / line / polygon / rectangle / circle / route).
              right — Visual (search + layers + symbolization).
              The MenuBarPlay (File / Edit / View / Help) is intentionally
              omitted; menu actions live in the parent coffee-portal app.
            */}
            <div
              className="flex flex-row items-center justify-start
                overflow-x-auto sm:overflow-visible pl-2 h-12
                bg-gray-900 border-b border-black/40"
            >
              <Modes replaceGeometryForId={null} />
              <div className="flex-auto" />
              <div className="flex items-center space-x-2 pr-2">
                <EstateSelector />
                <Visual />
              </div>
            </div>
          </ErrorBoundary>
          <div
            className={clsx(
              layout === "VERTICAL" && "flex-col",
              "flex flex-auto relative",
            )}
          >
            {layout === "HORIZONTAL" ? (
              <FeatureEditorFolder />
            ) : layout === "FLOATING" ? (
              <FullPanel />
            ) : null}
            <DndContext
              sensors={sensor}
              modifiers={[restrictToWindowEdges]}
              onDragEnd={(end) => {
                setPersistentTransform((transform) => {
                  return {
                    x: transform.x + end.delta.x,
                    y: transform.y + end.delta.y,
                  };
                });
              }}
            >
              <DraggableMap
                persistentTransform={persistentTransform}
                setMap={setMap}
                layout={layout}
              />
            </DndContext>
            {layout === "HORIZONTAL" ? (
              <>
                <SidePanel />
                <Resizer side="left" />
                <Resizer side="right" />
                <CoffeeRail />
              </>
            ) : layout === "VERTICAL" ? (
              <>
                <BottomPanel />
                <BottomResizer />
                <CoffeeRail />
              </>
            ) : (
              <CoffeeRail />
            )}
          </div>
          <Drop />
          <UrlAPI />
          <Dialogs />
          <Suspense fallback={null}>
            <Keybindings />
          </Suspense>
          <Notifications />
          {/* Listens for hover postMessages from the coffee-portal
              parent and pulses the corresponding block polygon. Returns
              null — pure side-effect component. */}
          <CoffeeHoverBridge />
        </MapContext.Provider>
      </T.Provider>
    </main>
  );
}

function DraggableMap({
  setMap,
  layout,
  persistentTransform,
}: {
  setMap: (arg0: PMap | null) => void;
  layout: ResolvedLayout;
  persistentTransform: Transform;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const { attributes, listeners, setNodeRef, transform } = useDraggable({
    id: "map",
  });

  useMapResize(containerRef.current, layout);

  return (
    <div
      className={clsx(
        layout === "FLOATING"
          ? "overflow-hidden absolute w-64 h-64 flex z-50 rounded-sm border border-gray-500 shadow-lg"
          : "relative flex-auto flex flex-col",
      )}
      ref={(elem) => {
        setNodeRef(elem);
        containerRef.current = elem;
      }}
      style={
        layout === "FLOATING"
          ? {
              resize: "both",
              transform: CSS.Transform.toString(transform),
              top: persistentTransform.y,
              left: persistentTransform.x,
            }
          : {}
      }
    >
      <div className="flex-auto relative">
        <MapComponent setMap={setMap} />
        {/* Floating tile-overlay toggle, anchored bottom-left, replacing
            the (removed) Mapbox GeolocateControl. */}
        <TileOverlayButton />
      </div>
      {/* Legend removed in the coffee-portal embed (block colours are
          self-explanatory from on-map labels). */}
      {/* Horizontal / Floating / Vertical layout switcher removed in the
          coffee-portal embed — the iframe stays in HORIZONTAL mode and the
          CoffeeRail handles panel toggling. */}
      {layout === "FLOATING" ? (
        <button
          className="absolute top-2 left-2 block p-2
        border border-gray-300 dark:border-black
        bg-white dark:bg-gray-700
        dark:text-white
        rounded
        touch-none
        cursor-move"
          {...listeners}
          {...attributes}
        >
          <MoveIcon />
        </button>
      ) : null}
    </div>
  );
}

function useMapResize(element: HTMLElement | null, _layout: ResolvedLayout) {
  const pmap = useContext(MapContext);

  useLayoutEffect(() => {
    if (element) {
      element.style.width = "";
      element.style.height = "";
    }
    pmap?.map?.resize();
  }, [element, pmap]);

  useLayoutEffect(() => {
    if (element) {
      const callback = debounce((entries: ResizeObserverEntry[]) => {
        if (!Array.isArray(entries)) {
          return;
        }

        if (!entries.length) {
          return;
        }

        pmap?.map?.resize();
      }, 50);

      const resizeObserver = new ResizeObserver(callback);
      resizeObserver.observe(element, { box: "border-box" });
      return () => resizeObserver.unobserve(element);
    } else {
      // Nothing
    }
  }, [element, pmap]);
}
