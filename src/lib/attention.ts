import { getCurrentWindow, UserAttentionType } from "@tauri-apps/api/window";

/**
 * Flashes Cutting Room's taskbar button when a batch finishes while the user
 * is in another window. Windows keeps it flashing until the window is brought
 * back. Does nothing if the window already has the focus.
 */
export async function flashTaskbar(): Promise<void> {
  try {
    const win = getCurrentWindow();
    if (await win.isFocused()) return;
    await win.requestUserAttention(UserAttentionType.Informational);
  } catch {
    // Only a nicety; never let it disturb a batch.
  }
}

/** A batch counts once it made more than one image and wasn't cancelled. */
export function shouldFlash(made: number, cancelled: boolean): boolean {
  return made > 1 && !cancelled;
}
