import { useEffect, useMemo, useRef, useState } from "react";
import { open, save } from "@tauri-apps/plugin-dialog";
import { readDir } from "@tauri-apps/plugin-fs";
import { basename, join } from "@tauri-apps/api/path";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { getThumbnailUrl, moveThumbnailCache, onFileChanged } from "../lib/thumbnails";
import {
  copyFilesToClipboard,
  moveFilesToTrash,
  revealFilesInExplorer,
  getFileSizes,
  formatBytes,
} from "../lib/nativeOps";
import FolderPicker from "./FolderPicker";
import ImageGrid, { type FilterMode, type ImageEntry } from "./ImageGrid";
import ImageViewer from "./ImageViewer";
import ConfirmModal from "./ConfirmModal";
import ContextMenu from "./ContextMenu";
import RenamePreviewModal from "./RenamePreviewModal";
import PdfExportDialog from "./PdfExportDialog";
import DirectorDialog from "./DirectorDialog";
import type { DirectorTool } from "../lib/director";
import { isImageFile, naturalCompare } from "../lib/images";
import {
  loadAlbum,
  saveAlbum,
  moveAlbum,
  getRecentFolders,
  addRecentFolder,
  renameRecentFolder,
  removeRecentFolder,
  type AlbumData,
} from "../lib/albumStore";
import {
  renameFolder,
  buildRenamePlan,
  renamePhotos,
  RenameError,
  TEMP_MARKER,
  LEGACY_TEMP_MARKER,
} from "../lib/rename";

/** A warning when an interrupted rename left files under temporary names. */
function leftoverWarning(names: string[]): string | null {
  const stuck = names.filter((n) => n.includes(TEMP_MARKER) || n.includes(LEGACY_TEMP_MARKER));
  if (stuck.length === 0) return null;
  return (
    `${stuck.length} file${stuck.length === 1 ? " was" : "s were"} left under a temporary name by an ` +
    `interrupted rename (${stuck.slice(0, 3).join(", ")}${stuck.length > 3 ? ", …" : ""}). ` +
    "They're intact; rename them back in File Explorer."
  );
}

type PendingPhotoRename = {
  folderPath: string;
  albumName: string;
  order: string[];
};

export default function AlbumTab({
  active,
  onOpenInEdit,
}: {
  active: boolean;
  /** Opens the album (and, given a name, that photo) in the Edit tab. */
  onOpenInEdit: (folder: string, file: string | null) => void;
}) {
  const [folderPath, setFolderPath] = useState<string | null>(null);
  const [albumName, setAlbumName] = useState("");
  const [images, setImages] = useState<ImageEntry[]>([]);
  const [tags, setTags] = useState<Record<string, boolean>>({});
  const [favorites, setFavorites] = useState<Record<string, boolean>>({});
  const [deletions, setDeletions] = useState<Record<string, boolean>>({});
  const [pendingRename, setPendingRename] = useState<PendingPhotoRename | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [nameRevertToken, setNameRevertToken] = useState(0);
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  const [isDirty, setIsDirty] = useState(false);
  const [recentFolders, setRecentFolders] = useState<string[]>([]);
  const [showCloseConfirm, setShowCloseConfirm] = useState(false);
  const [needsEditFilter, setNeedsEditFilter] = useState<FilterMode>("off");
  const [favoritesFilter, setFavoritesFilter] = useState<FilterMode>("off");
  const [deletionFilter, setDeletionFilter] = useState<FilterMode>("off");
  const [selectedNames, setSelectedNames] = useState<Set<string>>(new Set());
  const [selectionAnchor, setSelectionAnchor] = useState<number | null>(null);
  // The photos the delete confirmation is asking about.
  const [pendingDelete, setPendingDelete] = useState<Set<string> | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    targets: Set<string>;
  } | null>(null);
  const [showRenamePreview, setShowRenamePreview] = useState(false);
  const [pdfExportTarget, setPdfExportTarget] = useState<string | null>(null);
  const [selectedBytes, setSelectedBytes] = useState(0);
  // Emotion / Colorize on one photo (NovelAI; saved as a new file).
  const [director, setDirector] = useState<{ path: string; tool: DirectorTool } | null>(null);
  // Bumped on every loadFolder call so in-flight thumbnail decodes from a
  // folder the user has since navigated away from don't write into the
  // current one.
  const loadTokenRef = useRef(0);

  const visibleImages = useMemo(() => {
    // "Only" chips show photos with any of their marks; "hide" chips then
    // take out photos with any of theirs.
    const checks: [FilterMode, (name: string) => boolean][] = [
      [needsEditFilter, (n) => !!tags[n]],
      [favoritesFilter, (n) => !!favorites[n]],
      [deletionFilter, (n) => !!deletions[n]],
    ];
    const only = checks.filter(([m]) => m === "only").map(([, has]) => has);
    const hide = checks.filter(([m]) => m === "hide").map(([, has]) => has);
    if (only.length === 0 && hide.length === 0) return images;
    return images.filter(
      (img) => (only.length === 0 || only.some((has) => has(img.name))) && !hide.some((has) => has(img.name)),
    );
  }, [images, tags, favorites, deletions, needsEditFilter, favoritesFilter, deletionFilter]);
  const markedCount = images.filter((img) => deletions[img.name]).length;

  // Read by keyboard-shortcut and window-close listeners below, which are
  // registered once and would otherwise close over stale state.
  const latestRef = useRef({
    isDirty,
    albumName,
    images,
    tags,
    favorites,
    deletions,
    folderPath,
    selectedNames,
    viewerOpen: viewerIndex !== null,
  });
  useEffect(() => {
    latestRef.current = {
      isDirty,
      albumName,
      images,
      tags,
      favorites,
      deletions,
      folderPath,
      selectedNames,
      viewerOpen: viewerIndex !== null,
    };
  });

  useEffect(() => {
    getRecentFolders().then(setRecentFolders);
  }, []);

  // The Edit tab saved a photo in this album: show a changed one's new
  // thumbnail, and pick up a new copy as Refresh would.
  const fileChangedRef = useRef<(folder: string, name: string) => void>(() => {});
  fileChangedRef.current = (folder, name) => {
    if (folder !== folderPath) return;
    if (images.some((img) => img.name === name)) {
      void join(folder, name)
        .then(getThumbnailUrl)
        .then((src) => setImages((prev) => prev.map((img) => (img.name === name ? { ...img, src } : img))))
        .catch(() => {});
    } else {
      void handleRefresh();
    }
  };
  useEffect(() => onFileChanged((folder, name) => fileChangedRef.current(folder, name)), []);

  useEffect(() => {
    if (!folderPath || selectedNames.size === 0) {
      setSelectedBytes(0);
      return;
    }
    // A later selection change can resolve before an earlier one's sizes
    // come back; only the latest selection's total should land.
    let cancelled = false;
    (async () => {
      const paths = await Promise.all(
        [...selectedNames].map((name) => join(folderPath, name)),
      );
      const sizes = await getFileSizes(paths);
      if (!cancelled) setSelectedBytes(sizes.reduce((sum, s) => sum + s, 0));
    })();
    return () => {
      cancelled = true;
    };
  }, [folderPath, selectedNames]);

  // Key presses and copies reach the whole window, so the shortcuts below
  // only act while this tab is the one showing — Ctrl+C in another tab is
  // that tab's.
  const activeRef = useRef(active);
  activeRef.current = active;

  useEffect(() => {
    // When Ctrl+C copies the selected photos, block the webview's own text
    // copy so it can't overwrite the native file-list clipboard write made
    // by the handler below. Any other copy (text in a field, another tab)
    // goes through as normal.
    function handleCopy(e: ClipboardEvent) {
      const typing =
        e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
      const { folderPath: fp, selectedNames: sel, viewerOpen } = latestRef.current;
      if (activeRef.current && !typing && fp && sel.size > 0 && !viewerOpen) e.preventDefault();
    }
    document.addEventListener("copy", handleCopy);
    return () => document.removeEventListener("copy", handleCopy);
  }, []);

  async function copySelectedToClipboard(
    fp: string,
    imgs: ImageEntry[],
    sel: Set<string>,
  ) {
    const selected = imgs.filter((img) => sel.has(img.name));
    if (selected.length === 0) return;
    try {
      const paths = await Promise.all(selected.map((img) => join(fp, img.name)));
      await copyFilesToClipboard(paths);
    } catch (err) {
      setError(`Couldn't copy photos: ${String(err)}`);
    }
  }

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (!activeRef.current) return;
      const isTyping =
        e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;

      if ((e.ctrlKey || e.metaKey) && !e.repeat && e.key.toLowerCase() === "s") {
        e.preventDefault();
        const {
          folderPath: fp,
          isDirty: dirty,
          albumName: name,
          images: imgs,
          tags: currentTags,
          favorites: currentFavorites,
          deletions: currentDeletions,
        } = latestRef.current;
        if (fp && dirty) {
          void renamePhotosToMatch(
            fp,
            name,
            imgs.map((i) => i.name),
            currentTags,
            currentFavorites,
            currentDeletions,
          );
        }
        return;
      }

      if (isTyping) return;

      if ((e.ctrlKey || e.metaKey) && !e.repeat && e.key.toLowerCase() === "c") {
        const { folderPath: fp, images: imgs, selectedNames: sel, viewerOpen } =
          latestRef.current;
        if (fp && sel.size > 0 && !viewerOpen) {
          e.preventDefault();
          void copySelectedToClipboard(fp, imgs, sel);
        }
        return;
      }

      if (e.key.toLowerCase() === "f" && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const { selectedNames: sel, viewerOpen } = latestRef.current;
        if (sel.size > 0 && !viewerOpen) {
          e.preventDefault();
          void toggleSelectedFavoritesRef.current();
        }
        return;
      }

      if (e.key.toLowerCase() === "d" && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const { selectedNames: sel, viewerOpen } = latestRef.current;
        if (sel.size > 0 && !viewerOpen) {
          e.preventDefault();
          void toggleSelectedMarkedRef.current();
        }
        return;
      }

      if (e.key === "Delete" && !e.repeat) {
        const { selectedNames: sel, viewerOpen } = latestRef.current;
        if (sel.size > 0 && !viewerOpen) {
          e.preventDefault();
          setPendingDelete(new Set(sel));
        }
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    // Guards against the effect unmounting before the async subscription
    // resolves: without this, a listener registered just after cleanup ran
    // would be orphaned instead of removed.
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    (async () => {
      const win = getCurrentWindow();
      const fn = await win.onCloseRequested((event) => {
        if (!latestRef.current.isDirty) return;
        event.preventDefault();
        setViewerIndex(null);
        setShowCloseConfirm(true);
      });
      if (cancelled) {
        fn();
      } else {
        unlisten = fn;
      }
    })();
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  async function loadFolder(dir: string) {
    let entries;
    try {
      entries = await readDir(dir);
    } catch (err) {
      setError(`Couldn't open folder: ${String(err)}`);
      setRecentFolders(await removeRecentFolder(dir));
      return;
    }
    const imageNames = entries
      .filter((e) => e.isFile && isImageFile(e.name))
      .map((e) => e.name);

    const stored = await loadAlbum(dir);
    const storedOrder = (stored?.order ?? []).filter((n) => imageNames.includes(n));
    const remaining = imageNames
      .filter((n) => !storedOrder.includes(n))
      .sort(naturalCompare);
    const finalOrder = [...storedOrder, ...remaining];

    const name = stored?.name ?? (await basename(dir));
    const albumTags = stored?.tags ?? {};
    const albumFavorites = stored?.favorites ?? {};
    const albumDeletions = stored?.deletions ?? {};

    // Show the grid immediately with placeholders, then fill thumbnails in
    // as each one decodes — waiting for the whole folder to finish before
    // showing anything made switching folders feel laggy.
    const myLoad = ++loadTokenRef.current;
    setImages(finalOrder.map((imgName) => ({ name: imgName, src: "" })));

    setFolderPath(dir);
    setAlbumName(name);
    setTags(albumTags);
    setFavorites(albumFavorites);
    setDeletions(albumDeletions);
    setPendingRename(null);
    setError(leftoverWarning(entries.map((e) => e.name)));
    setViewerIndex(null);
    setIsDirty(false);
    setNeedsEditFilter("off");
    setFavoritesFilter("off");
    setDeletionFilter("off");
    setSelectedNames(new Set());
    setSelectionAnchor(null);
    await saveAlbum(dir, {
      name,
      order: finalOrder,
      tags: albumTags,
      favorites: albumFavorites,
      deletions: albumDeletions,
    });
    setRecentFolders(await addRecentFolder(dir));

    for (const imgName of finalOrder) {
      (async () => {
        const src = await getThumbnailUrl(await join(dir, imgName));
        if (loadTokenRef.current !== myLoad) return; // a different folder loaded meanwhile
        setImages((prev) =>
          prev.map((img) => (img.name === imgName ? { ...img, src } : img)),
        );
      })();
    }
  }

  async function chooseFolder() {
    const dir = await open({ directory: true, multiple: false });
    if (typeof dir === "string") {
      await loadFolder(dir);
    }
  }

  async function persist(overrides: Partial<AlbumData> = {}) {
    if (!folderPath) return;
    const data: AlbumData = {
      name: albumName,
      order: images.map((i) => i.name),
      tags,
      favorites,
      deletions,
      ...overrides,
    };
    await saveAlbum(folderPath, data);
  }

  async function handleReorder(newVisibleOrder: string[]) {
    // newVisibleOrder is the reordered VISIBLE subset (a filter may be
    // active); merge it back into the full list, leaving any hidden images
    // exactly where they were.
    const visibleSet = new Set(newVisibleOrder);
    const queue = [...newVisibleOrder];
    const mergedOrder = images.map((img) =>
      visibleSet.has(img.name) ? queue.shift()! : img.name,
    );
    const byName = new Map(images.map((img) => [img.name, img]));
    const reordered = mergedOrder.map((name) => byName.get(name)!).filter(Boolean);
    setImages(reordered);
    setIsDirty(true);
    if (folderPath) {
      await saveAlbum(folderPath, { name: albumName, order: mergedOrder, tags, favorites, deletions });
    }
  }

  async function handleRandomizeOrder() {
    if (images.length < 2) return;
    // Fisher-Yates: uniform random permutation in one pass.
    const shuffled = [...images];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    setImages(shuffled);
    setIsDirty(true);
    if (folderPath) {
      await saveAlbum(folderPath, {
        name: albumName,
        order: shuffled.map((i) => i.name),
        tags,
        favorites,
        deletions,
      });
    }
  }

  async function handleToggleTag(name: string) {
    const newTags = { ...tags, [name]: !tags[name] };
    setTags(newTags);
    await persist({ tags: newTags });
  }

  async function handleToggleFavorite(name: string) {
    const newFavorites = { ...favorites, [name]: !favorites[name] };
    setFavorites(newFavorites);
    await persist({ favorites: newFavorites });
  }

  // F in the grid: favorites every selected photo, or unfavorites them all
  // when they're all favorites already.
  async function toggleSelectedFavorites() {
    const names = images.filter((img) => selectedNames.has(img.name)).map((img) => img.name);
    if (names.length === 0) return;
    const value = !names.every((n) => favorites[n]);
    const newFavorites = { ...favorites };
    for (const n of names) newFavorites[n] = value;
    setFavorites(newFavorites);
    await persist({ favorites: newFavorites });
  }
  const toggleSelectedFavoritesRef = useRef(toggleSelectedFavorites);
  toggleSelectedFavoritesRef.current = toggleSelectedFavorites;

  // Marking only flags a photo; nothing leaves the folder until "Delete marked".
  async function setMarked(names: string[], value: boolean) {
    const newDeletions = { ...deletions };
    for (const n of names) {
      if (value) newDeletions[n] = true;
      else delete newDeletions[n];
    }
    setDeletions(newDeletions);
    await persist({ deletions: newDeletions });
  }

  async function handleToggleMarked(name: string) {
    await setMarked([name], !deletions[name]);
  }

  // D in the grid, like F for favorites.
  async function toggleSelectedMarked() {
    const names = images.filter((img) => selectedNames.has(img.name)).map((img) => img.name);
    if (names.length === 0) return;
    await setMarked(names, !names.every((n) => deletions[n]));
  }
  const toggleSelectedMarkedRef = useRef(toggleSelectedMarked);
  toggleSelectedMarkedRef.current = toggleSelectedMarked;

  function handleSelect(index: number, shiftKey: boolean, ctrlKey: boolean) {
    const name = visibleImages[index]?.name;
    if (!name) return;
    if (shiftKey && selectionAnchor !== null) {
      const lo = Math.min(selectionAnchor, index);
      const hi = Math.max(selectionAnchor, index);
      setSelectedNames(new Set(visibleImages.slice(lo, hi + 1).map((i) => i.name)));
    } else if (ctrlKey) {
      setSelectedNames((prev) => {
        const next = new Set(prev);
        if (next.has(name)) next.delete(name);
        else next.add(name);
        return next;
      });
      setSelectionAnchor(index);
    } else {
      setSelectedNames(new Set([name]));
      setSelectionAnchor(index);
    }
  }

  function handleContextMenu(index: number, x: number, y: number) {
    const name = visibleImages[index]?.name;
    if (!name) return;
    // Right-clicking a photo that's already part of a multi-selection acts
    // on the whole selection; right-clicking outside it starts a fresh
    // single-photo selection instead.
    let targets = selectedNames;
    if (!selectedNames.has(name)) {
      targets = new Set([name]);
      setSelectedNames(targets);
      setSelectionAnchor(index);
    }
    setContextMenu({ x, y, targets });
  }

  async function handleRefresh() {
    if (!folderPath) return;
    let entries;
    try {
      entries = await readDir(folderPath);
    } catch (err) {
      setError(`Couldn't refresh folder: ${String(err)}`);
      return;
    }
    // Drop photos that are gone (deleted in File Explorer, say) as well as
    // adding new ones: a missing photo left in the album would make the next
    // rename fail.
    const onDisk = new Set(entries.filter((e) => e.isFile && isImageFile(e.name)).map((e) => e.name));
    const kept = images.filter((i) => onDisk.has(i.name));
    const removed = images.length - kept.length;
    const currentNames = new Set(images.map((i) => i.name));
    const newNames = [...onDisk].filter((n) => !currentNames.has(n)).sort(naturalCompare);
    setError(leftoverWarning(entries.map((e) => e.name)));
    if (newNames.length === 0 && removed === 0) return;

    const newImages = [...kept, ...newNames.map((name) => ({ name, src: "" }))];
    const newTags = Object.fromEntries(Object.entries(tags).filter(([n]) => onDisk.has(n)));
    const newFavorites = Object.fromEntries(Object.entries(favorites).filter(([n]) => onDisk.has(n)));
    const newDeletions = Object.fromEntries(Object.entries(deletions).filter(([n]) => onDisk.has(n)));
    setImages(newImages);
    setTags(newTags);
    setFavorites(newFavorites);
    setDeletions(newDeletions);
    if (removed > 0) {
      setSelectedNames((prev) => new Set([...prev].filter((n) => onDisk.has(n))));
      setSelectionAnchor(null);
      setViewerIndex(null);
    }
    setIsDirty(true);
    await saveAlbum(folderPath, {
      name: albumName,
      order: newImages.map((i) => i.name),
      tags: newTags,
      favorites: newFavorites,
      deletions: newDeletions,
    });

    const myLoad = loadTokenRef.current;
    for (const name of newNames) {
      (async () => {
        const src = await getThumbnailUrl(await join(folderPath, name));
        if (loadTokenRef.current !== myLoad) return;
        setImages((prev) =>
          prev.map((img) => (img.name === name ? { ...img, src } : img)),
        );
      })();
    }
  }

  async function handleExportPdf() {
    if (!albumName) return;
    const dest = await save({
      defaultPath: `${albumName}.pdf`,
      filters: [{ name: "PDF", extensions: ["pdf"] }],
    });
    if (typeof dest === "string") setPdfExportTarget(dest);
  }

  async function doDelete(names: Set<string>) {
    setPendingDelete(null);
    if (!folderPath || names.size === 0) return;
    const toDelete = images.filter((img) => names.has(img.name));
    const paths = await Promise.all(toDelete.map((img) => join(folderPath, img.name)));
    try {
      await moveFilesToTrash(paths);
    } catch (err) {
      setError(`Couldn't delete photos: ${String(err)}`);
      return;
    }
    const remaining = images.filter((img) => !names.has(img.name));
    const newTags = { ...tags };
    const newFavorites = { ...favorites };
    const newDeletions = { ...deletions };
    for (const img of toDelete) {
      delete newTags[img.name];
      delete newFavorites[img.name];
      delete newDeletions[img.name];
    }
    setImages(remaining);
    setTags(newTags);
    setFavorites(newFavorites);
    setDeletions(newDeletions);
    setSelectedNames((prev) => new Set([...prev].filter((n) => !names.has(n))));
    setSelectionAnchor(null);
    setViewerIndex(null);
    await saveAlbum(folderPath, {
      name: albumName,
      order: remaining.map((i) => i.name),
      tags: newTags,
      favorites: newFavorites,
      deletions: newDeletions,
    });
  }

  async function handleCommitName(newName: string) {
    if (!folderPath) return;
    try {
      const newPath = await renameFolder(folderPath, newName);
      await moveAlbum(folderPath, newPath);
      setRecentFolders(await renameRecentFolder(folderPath, newPath));

      const paths = await Promise.all(
        images.map(async (img) => ({
          oldPath: await join(folderPath, img.name),
          newPath: await join(newPath, img.name),
        })),
      );
      moveThumbnailCache(paths);
      const updatedImages = await Promise.all(
        images.map(async (img, i) => ({
          name: img.name,
          src: await getThumbnailUrl(paths[i].newPath),
        })),
      );

      setFolderPath(newPath);
      setAlbumName(newName);
      setImages(updatedImages);
      setIsDirty(true);
      await saveAlbum(newPath, {
        name: newName,
        order: updatedImages.map((i) => i.name),
        tags,
        favorites,
        deletions,
      });

      setPendingRename({
        folderPath: newPath,
        albumName: newName,
        order: updatedImages.map((i) => i.name),
      });
    } catch (err) {
      setError(`Couldn't rename folder: ${String(err)}`);
      setNameRevertToken((t) => t + 1);
    }
  }

  // Shared by the "rename photos too?" prompt, the Ctrl+S shortcut, and the
  // unsaved-changes-on-close prompt. Takes every value it needs as a
  // parameter (rather than closing over component state) so it behaves
  // correctly even when called from a handler registered once on mount.
  async function renamePhotosToMatch(
    dir: string,
    name: string,
    order: string[],
    currentTags: Record<string, boolean>,
    currentFavorites: Record<string, boolean>,
    currentDeletions: Record<string, boolean>,
  ): Promise<boolean> {
    const plan = buildRenamePlan(name, order);
    try {
      await renamePhotos(dir, plan);
      const paths = await Promise.all(
        plan.map(async (p) => ({
          oldPath: await join(dir, p.oldName),
          newPath: await join(dir, p.newName),
        })),
      );
      moveThumbnailCache(paths);
      const newImages = await Promise.all(
        plan.map(async (p, i) => ({
          name: p.newName,
          src: await getThumbnailUrl(paths[i].newPath),
        })),
      );
      const newTags: Record<string, boolean> = {};
      const newFavorites: Record<string, boolean> = {};
      const newDeletions: Record<string, boolean> = {};
      for (const p of plan) {
        if (currentTags[p.oldName]) newTags[p.newName] = true;
        if (currentFavorites[p.oldName]) newFavorites[p.newName] = true;
        if (currentDeletions[p.oldName]) newDeletions[p.newName] = true;
      }
      setImages(newImages);
      setTags(newTags);
      setFavorites(newFavorites);
      setDeletions(newDeletions);
      setIsDirty(false);
      await saveAlbum(dir, {
        name,
        order: newImages.map((i) => i.name),
        tags: newTags,
        favorites: newFavorites,
        deletions: newDeletions,
      });
      return true;
    } catch (err) {
      setError(err instanceof RenameError ? err.message : `Couldn't rename photos: ${String(err)}`);
      return false;
    }
  }

  async function confirmPhotoRename() {
    if (!pendingRename) return;
    const { folderPath: dir, albumName: name, order } = pendingRename;
    await renamePhotosToMatch(dir, name, order, tags, favorites, deletions);
    setPendingRename(null);
  }

  async function handleCloseSaveAndExit() {
    const {
      folderPath: fp,
      albumName: name,
      images: imgs,
      tags: currentTags,
      favorites: currentFavorites,
      deletions: currentDeletions,
    } = latestRef.current;
    const ok = fp
      ? await renamePhotosToMatch(
          fp,
          name,
          imgs.map((i) => i.name),
          currentTags,
          currentFavorites,
          currentDeletions,
        )
      : true;
    setShowCloseConfirm(false);
    if (ok) {
      await getCurrentWindow().destroy();
    }
  }

  async function handleCloseDiscard() {
    setShowCloseConfirm(false);
    await getCurrentWindow().destroy();
  }

  return (
    // Fills the scroll area's full height so the selection footer can sit
    // at the bottom of the window even when the album is too short to scroll.
    <div style={{ minHeight: "100%", display: "flex", flexDirection: "column" }}>
      {error && (
        <div
          style={{
            margin: "12px 24px 0 24px",
            padding: "10px 14px",
            borderRadius: 8,
            background: "rgba(200,60,50,.12)",
            border: "1px solid rgba(200,60,50,.35)",
            color: "var(--text)",
            fontSize: 13,
            fontFamily: "system-ui, sans-serif",
            display: "flex",
            justifyContent: "space-between",
            gap: 12,
          }}
        >
          <span>{error}</span>
          <a href="#" onClick={(e) => { e.preventDefault(); setError(null); }}>
            Dismiss
          </a>
        </div>
      )}

      {folderPath ? (
        <ImageGrid
          folderPath={folderPath}
          albumName={albumName}
          images={visibleImages}
          totalCount={images.length}
          tags={tags}
          favorites={favorites}
          deletions={deletions}
          selectedNames={selectedNames}
          needsEditFilter={needsEditFilter}
          favoritesFilter={favoritesFilter}
          deletionFilter={deletionFilter}
          markedCount={markedCount}
          onChangeFolder={chooseFolder}
          onRefresh={() => void handleRefresh()}
          onRenameFiles={() => setShowRenamePreview(true)}
          onExportPdf={() => void handleExportPdf()}
          onRandomizeOrder={() => void handleRandomizeOrder()}
          onOpenInEdit={() => onOpenInEdit(folderPath, null)}
          onCommitName={handleCommitName}
          onReorder={handleReorder}
          onToggleTag={handleToggleTag}
          onToggleFavorite={handleToggleFavorite}
          onToggleMarked={(name) => void handleToggleMarked(name)}
          onDeleteMarked={() =>
            setPendingDelete(new Set(images.filter((img) => deletions[img.name]).map((img) => img.name)))
          }
          onSelect={handleSelect}
          onClearSelection={() => setSelectedNames(new Set())}
          onOpenViewer={setViewerIndex}
          onNeedsEditFilter={setNeedsEditFilter}
          onFavoritesFilter={setFavoritesFilter}
          onDeletionFilter={setDeletionFilter}
          onContextMenu={handleContextMenu}
          nameRevertToken={nameRevertToken}
        />
      ) : (
        <FolderPicker
          onChoose={chooseFolder}
          recentFolders={recentFolders}
          onOpenRecent={loadFolder}
        />
      )}

      {folderPath && (
        <div
          style={{
            position: "sticky",
            bottom: 0,
            marginTop: "auto",
            padding: "8px 24px",
            borderTop: "1px solid var(--border)",
            background: "var(--bg-page)",
            fontSize: 12,
            color: "var(--muted)",
            fontFamily: "'IBM Plex Mono', monospace",
          }}
        >
          {selectedNames.size === 0
            ? "No photos selected"
            : `${selectedNames.size} photo${selectedNames.size === 1 ? "" : "s"} selected · ${formatBytes(selectedBytes)}`}
        </div>
      )}

      {folderPath && viewerIndex !== null && (
        <ImageViewer
          images={visibleImages}
          folderPath={folderPath}
          index={viewerIndex}
          tags={tags}
          favorites={favorites}
          deletions={deletions}
          onClose={() => setViewerIndex(null)}
          onNavigate={setViewerIndex}
          onToggleTag={handleToggleTag}
          onToggleFavorite={handleToggleFavorite}
          onToggleMarked={handleToggleMarked}
        />
      )}

      {pendingRename && (
        <ConfirmModal
          title="Rename photos too?"
          message={`Rename every photo in this folder to match "${pendingRename.albumName}" and its album order?`}
          confirmLabel="Rename photos"
          cancelLabel="Not now"
          onConfirm={confirmPhotoRename}
          onCancel={() => setPendingRename(null)}
        />
      )}

      {showCloseConfirm && (
        <ConfirmModal
          title="Unsaved changes"
          message="The album order doesn't match the photo filenames yet. Rename the photos to match before closing?"
          confirmLabel="Save & Close"
          middleLabel="Don't Save"
          cancelLabel="Cancel"
          onConfirm={() => void handleCloseSaveAndExit()}
          onMiddle={() => void handleCloseDiscard()}
          onCancel={() => setShowCloseConfirm(false)}
        />
      )}

      {contextMenu && folderPath && (
        <ContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          onClose={() => setContextMenu(null)}
          items={[
            {
              label: contextMenu.targets.size === 1 ? "Copy" : "Copy photos",
              onClick: () => void copySelectedToClipboard(folderPath, images, contextMenu.targets),
            },
            {
              label: "View in Explorer",
              onClick: () => {
                void (async () => {
                  const toReveal = images.filter((img) => contextMenu.targets.has(img.name));
                  const paths = await Promise.all(
                    toReveal.map((img) => join(folderPath, img.name)),
                  );
                  try {
                    await revealFilesInExplorer(paths);
                  } catch (err) {
                    setError(`Couldn't open Explorer: ${String(err)}`);
                  }
                })();
              },
            },
            (() => {
              const names = [...contextMenu.targets];
              const allMarked = names.every((n) => deletions[n]);
              return {
                label: allMarked ? "Unmark for deletion" : "Mark for deletion",
                onClick: () => void setMarked(names, !allMarked),
              };
            })(),
            ...(contextMenu.targets.size === 1
              ? [{ label: "Edit…", onClick: () => onOpenInEdit(folderPath, [...contextMenu.targets][0]) }]
              : []),
            ...(contextMenu.targets.size === 1
              ? (["emotion", "colorize"] as const).map((tool) => ({
                  label: tool === "emotion" ? "Change expression…" : "Colorize…",
                  onClick: () => {
                    const name = [...contextMenu.targets][0];
                    void join(folderPath, name).then((path) => setDirector({ path, tool }));
                  },
                }))
              : []),
            {
              label: contextMenu.targets.size === 1 ? "Delete" : "Delete photos",
              danger: true,
              onClick: () => setPendingDelete(new Set(contextMenu.targets)),
            },
          ]}
        />
      )}

      {pendingDelete && (
        <ConfirmModal
          title="Delete photos?"
          message={`Move ${pendingDelete.size} photo${pendingDelete.size === 1 ? "" : "s"} to the Recycle Bin?`}
          confirmLabel="Delete"
          cancelLabel="Cancel"
          onConfirm={() => void doDelete(pendingDelete)}
          onCancel={() => setPendingDelete(null)}
        />
      )}

      {showRenamePreview && folderPath && (
        <RenamePreviewModal
          plan={buildRenamePlan(albumName, images.map((i) => i.name))}
          onConfirm={() => {
            setShowRenamePreview(false);
            void renamePhotosToMatch(
              folderPath,
              albumName,
              images.map((i) => i.name),
              tags,
              favorites,
              deletions,
            );
          }}
          onCancel={() => setShowRenamePreview(false)}
        />
      )}

      {director && (
        <DirectorDialog
          path={director.path}
          initialTool={director.tool}
          outputDir={null}
          onDone={() => void handleRefresh()}
          onClose={() => setDirector(null)}
        />
      )}

      {pdfExportTarget && folderPath && (
        <PdfExportDialog
          folderPath={folderPath}
          outputPath={pdfExportTarget}
          images={images}
          onClose={() => setPdfExportTarget(null)}
        />
      )}
    </div>
  );
}
