import { useState, type ReactNode } from "react";
import {
  DndContext,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { SortableContext, arrayMove, rectSortingStrategy } from "@dnd-kit/sortable";
import AlbumHeader from "./AlbumHeader";
import Thumbnail from "./Thumbnail";
import { TagAwarePointerSensor } from "../lib/dndSensors";
import TrashIcon, { DELETE_RED } from "./TrashIcon";

export type ImageEntry = {
  name: string;
  src: string;
};

/** A filter chip's state: off, show only these photos, or hide them. */
export type FilterMode = "off" | "only" | "hide";
const NEXT_MODE: Record<FilterMode, FilterMode> = { off: "only", only: "hide", hide: "off" };

// Click cycles off → only → hide → off; right-click goes straight to hide
// (or back to off).
function FilterChip({
  mode,
  onChange,
  label,
  children,
}: {
  mode: FilterMode;
  onChange: (mode: FilterMode) => void;
  label: string;
  children: (color: string, filled: boolean) => ReactNode;
}) {
  const color = mode === "only" ? "var(--accent-contrast)" : mode === "hide" ? "var(--accent)" : "var(--muted)";
  const lower = label.toLowerCase();
  return (
    <button
      onClick={() => onChange(NEXT_MODE[mode])}
      onContextMenu={(e) => {
        e.preventDefault();
        onChange(mode === "hide" ? "off" : "hide");
      }}
      title={
        mode === "off"
          ? `Click to show only photos marked ${lower}; click twice (or right-click) to hide them`
          : mode === "only"
            ? `Showing only photos marked ${lower}. Click to hide them instead`
            : `Hiding photos marked ${lower}. Click to show everything again`
      }
      style={{
        display: "flex",
        alignItems: "center",
        gap: 6,
        padding: "5px 12px 5px 9px",
        borderRadius: 999,
        border: mode === "only" ? "1px solid transparent" : mode === "hide" ? "1px dashed var(--accent)" : "1px solid var(--border)",
        background: mode === "only" ? "var(--accent)" : "transparent",
        color,
        fontFamily: "'Space Grotesk', sans-serif",
        fontWeight: 600,
        fontSize: 12.5,
        cursor: "pointer",
        whiteSpace: "nowrap",
      }}
    >
      {children(color, mode === "only")}
      {mode === "hide" ? <span>Hide <span style={{ textDecoration: "line-through" }}>{lower}</span></span> : label}
    </button>
  );
}

const HEART_PATH =
  "M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35Z";

export default function ImageGrid({
  folderPath,
  albumName,
  images,
  totalCount,
  tags,
  favorites,
  deletions,
  selectedNames,
  needsEditFilter,
  favoritesFilter,
  deletionFilter,
  markedCount,
  onChangeFolder,
  onRefresh,
  onRenameFiles,
  onExportPdf,
  onRandomizeOrder,
  onOpenInEdit,
  onCommitName,
  onReorder,
  onToggleTag,
  onToggleFavorite,
  onToggleMarked,
  onDeleteMarked,
  onSelect,
  onClearSelection,
  onOpenViewer,
  onNeedsEditFilter,
  onFavoritesFilter,
  onDeletionFilter,
  onContextMenu,
  nameRevertToken,
}: {
  folderPath: string;
  albumName: string;
  images: ImageEntry[];
  totalCount: number;
  tags: Record<string, boolean>;
  favorites: Record<string, boolean>;
  deletions: Record<string, boolean>;
  selectedNames: Set<string>;
  needsEditFilter: FilterMode;
  favoritesFilter: FilterMode;
  deletionFilter: FilterMode;
  /** Photos in the whole album marked for deletion, filtered or not. */
  markedCount: number;
  onChangeFolder: () => void;
  onRefresh: () => void;
  onRenameFiles: () => void;
  onExportPdf: () => void;
  onRandomizeOrder: () => void;
  onOpenInEdit: () => void;
  onCommitName: (newName: string) => void;
  onReorder: (newOrder: string[]) => void;
  onToggleTag: (name: string) => void;
  onToggleFavorite: (name: string) => void;
  onToggleMarked: (name: string) => void;
  onDeleteMarked: () => void;
  onSelect: (index: number, shiftKey: boolean, ctrlKey: boolean) => void;
  onClearSelection: () => void;
  onOpenViewer: (index: number) => void;
  onNeedsEditFilter: (mode: FilterMode) => void;
  onFavoritesFilter: (mode: FilterMode) => void;
  onDeletionFilter: (mode: FilterMode) => void;
  onContextMenu: (index: number, x: number, y: number) => void;
  nameRevertToken?: number;
}) {
  // Distance-based activation: the drag starts the instant the pointer moves
  // past a small threshold, so there's no perceptible lag when picking up a
  // photo. Clicks on the tag badge are excluded at the source (see
  // TagAwarePointerSensor / data-no-dnd), so a short distance here is safe —
  // it no longer has to also double as click-vs-drag disambiguation.
  const sensors = useSensors(
    useSensor(TagAwarePointerSensor, {
      activationConstraint: { distance: 4 },
    }),
  );

  // Tracked purely so every thumbnail in a multi-selection can be dimmed
  // together while one of them is being dragged — dnd-kit only marks the
  // one item actually under the pointer as "dragging".
  const [activeId, setActiveId] = useState<string | null>(null);

  function handleDragStart(event: DragStartEvent) {
    setActiveId(String(event.active.id));
  }

  function handleDragEnd(event: DragEndEvent) {
    setActiveId(null);
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const activeName = String(active.id);
    const overName = String(over.id);

    const isGroupDrag = selectedNames.size > 1 && selectedNames.has(activeName);
    if (!isGroupDrag) {
      const oldIndex = images.findIndex((img) => img.name === activeName);
      const newIndex = images.findIndex((img) => img.name === overName);
      if (oldIndex === -1 || newIndex === -1) return;
      onReorder(arrayMove(images, oldIndex, newIndex).map((img) => img.name));
      return;
    }

    // Move the whole selected block together, preserving the moved items'
    // relative order, dropped just before/after the target depending on
    // drag direction. Dropping onto another selected item is a no-op —
    // there's no unambiguous place to put the group relative to one of
    // its own members.
    if (selectedNames.has(overName)) return;

    const movingItems = images.filter((img) => selectedNames.has(img.name));
    const remaining = images.filter((img) => !selectedNames.has(img.name));
    const overIndexInRemaining = remaining.findIndex((img) => img.name === overName);
    if (overIndexInRemaining === -1) return;

    const activeOriginalIndex = images.findIndex((img) => img.name === activeName);
    const overOriginalIndex = images.findIndex((img) => img.name === overName);
    const insertAfter = activeOriginalIndex < overOriginalIndex;
    const insertIndex = overIndexInRemaining + (insertAfter ? 1 : 0);

    const newOrder = [
      ...remaining.slice(0, insertIndex),
      ...movingItems,
      ...remaining.slice(insertIndex),
    ];
    onReorder(newOrder.map((img) => img.name));
  }

  return (
    <div style={{ padding: "20px 24px 24px 24px" }}>
      <AlbumHeader
        albumName={albumName}
        folderPath={folderPath}
        photoCount={images.length}
        totalCount={totalCount}
        onChangeFolder={onChangeFolder}
        onRefresh={onRefresh}
        onRenameFiles={onRenameFiles}
        onExportPdf={onExportPdf}
        onRandomizeOrder={onRandomizeOrder}
        onOpenInEdit={onOpenInEdit}
        onCommitName={onCommitName}
        revertToken={nameRevertToken}
      />

      <div style={{ display: "flex", gap: 8, marginBottom: 16 }}>
        <FilterChip mode={needsEditFilter} onChange={onNeedsEditFilter} label="Needs editing">
          {(color) => (
            <svg
              width="12"
              height="12"
              viewBox="0 0 24 24"
              fill="none"
              style={{ stroke: color }}
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M12 20h9" />
              <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
            </svg>
          )}
        </FilterChip>
        <FilterChip mode={favoritesFilter} onChange={onFavoritesFilter} label="Favorites">
          {(color, filled) => (
            <svg
              width="12"
              height="12"
              viewBox="0 0 24 24"
              fill={filled ? color : "none"}
              style={{ stroke: color }}
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d={HEART_PATH} />
            </svg>
          )}
        </FilterChip>
        <FilterChip mode={deletionFilter} onChange={onDeletionFilter} label="Marked for deletion">
          {(color) => <TrashIcon color={color} />}
        </FilterChip>
        {markedCount > 0 && (
          <button
            onClick={onDeleteMarked}
            title="Move every photo marked for deletion to the Recycle Bin"
            style={{
              marginLeft: "auto",
              display: "flex",
              alignItems: "center",
              gap: 6,
              padding: "5px 12px 5px 9px",
              borderRadius: 999,
              border: "none",
              background: DELETE_RED,
              color: "#fff",
              fontFamily: "'Space Grotesk', sans-serif",
              fontWeight: 600,
              fontSize: 12.5,
              cursor: "pointer",
              whiteSpace: "nowrap",
            }}
          >
            <TrashIcon color="#fff" />
            Delete {markedCount} marked
          </button>
        )}
      </div>

      {images.length === 0 ? (
        <div style={{ fontSize: 13, color: "var(--muted)" }}>
          {[needsEditFilter, favoritesFilter, deletionFilter].some((m) => m !== "off")
            ? "No photos match the active filter."
            : "No images found in this folder."}
        </div>
      ) : (
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragStart={handleDragStart}
          onDragEnd={handleDragEnd}
          onDragCancel={() => setActiveId(null)}
        >
          <SortableContext
            items={images.map((img) => img.name)}
            strategy={rectSortingStrategy}
          >
            <div
              onClick={onClearSelection}
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fill, minmax(140px, 1fr))",
                gap: 12,
              }}
            >
              {images.map((img, i) => {
                const isGroupDragging =
                  activeId !== null &&
                  activeId !== img.name &&
                  selectedNames.size > 1 &&
                  selectedNames.has(activeId) &&
                  selectedNames.has(img.name);
                return (
                  <Thumbnail
                    key={img.name}
                    id={img.name}
                    src={img.src}
                    name={img.name}
                    needsEdit={!!tags[img.name]}
                    favorite={!!favorites[img.name]}
                    marked={!!deletions[img.name]}
                    selected={selectedNames.has(img.name)}
                    dimmed={isGroupDragging}
                    onToggleTag={() => onToggleTag(img.name)}
                    onToggleFavorite={() => onToggleFavorite(img.name)}
                    onToggleMarked={() => onToggleMarked(img.name)}
                    onSelect={(shiftKey, ctrlKey) => onSelect(i, shiftKey, ctrlKey)}
                    onOpen={() => onOpenViewer(i)}
                    onContextMenu={(x, y) => onContextMenu(i, x, y)}
                  />
                );
              })}
            </div>
          </SortableContext>
        </DndContext>
      )}
    </div>
  );
}
