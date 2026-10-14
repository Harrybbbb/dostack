import { type NotchGeometry } from "@agentos/contracts";

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The parts of Electron's `Display` the notch needs. */
export interface DisplayLike {
  bounds: Rect;
  workArea: Rect;
  internal: boolean;
}

/**
 * One screen as macOS describes it (`NSScreen`): frames use a bottom-left origin on the primary screen.
 * `notch` spans the camera housing between the menu bar's two usable areas, in the same coordinates.
 */
export interface MacScreen {
  frame: Rect;
  notch: { left: number; right: number; height: number } | null;
}

export interface MacScreens {
  /** Height of the primary screen (the one with the menu bar first), to flip y between the two systems. */
  primaryHeight: number;
  screens: MacScreen[];
}

/** The window the notch draws in: wide and tall enough for its largest state, centered on the notch. */
export const NOTCH_WINDOW = { width: 640, height: 300 } as const;

/** Notched MacBooks report the camera housing exactly; this is only for when that report is unavailable. */
const TYPICAL_NOTCH_WIDTH = 185;

const near = (a: number, b: number) => Math.abs(a - b) <= 1;

/** The macOS screen that is this Electron display (Electron uses a top-left origin). */
export function macScreenFor(display: DisplayLike, mac: MacScreens | null): MacScreen | undefined {
  return mac?.screens.find(
    ({ frame }) =>
      near(frame.x, display.bounds.x) &&
      near(frame.width, display.bounds.width) &&
      near(frame.height, display.bounds.height) &&
      near(mac.primaryHeight - (frame.y + frame.height), display.bounds.y),
  );
}

/**
 * Where the notch goes on `display` and how big the hardware notch is. Displays without one (external
 * monitors, older Macs) get `notch: null`: the notch is then drawn hanging from the menu bar's center.
 */
export function notchLayout(
  display: DisplayLike,
  mac: MacScreens | null,
): { geometry: NotchGeometry; centerX: number } {
  const menuBarHeight = Math.max(0, display.workArea.y - display.bounds.y);
  const center = display.bounds.x + display.bounds.width / 2;
  const screen = macScreenFor(display, mac);
  if (screen?.notch) {
    const width = screen.notch.right - screen.notch.left;
    if (width > 0 && width < display.bounds.width / 2 && screen.notch.height > 0) {
      return {
        geometry: { notch: { width, height: screen.notch.height }, menuBarHeight },
        centerX: display.bounds.x + (screen.notch.left - screen.frame.x) + width / 2,
      };
    }
  }
  // macOS couldn't be asked: a built-in display with a menu bar this tall has a notch.
  if (!screen && display.internal && menuBarHeight >= 30) {
    return {
      geometry: { notch: { width: TYPICAL_NOTCH_WIDTH, height: menuBarHeight }, menuBarHeight },
      centerX: center,
    };
  }
  return { geometry: { notch: null, menuBarHeight }, centerX: center };
}

/** The notch window's frame: flush with the top of the display, centered on the notch, never off-screen. */
export function notchWindowBounds(display: DisplayLike, centerX: number): Rect {
  const { width, height } = NOTCH_WINDOW;
  const minX = display.bounds.x;
  const maxX = display.bounds.x + display.bounds.width - width;
  const x = Math.round(Math.min(Math.max(centerX - width / 2, minX), Math.max(minX, maxX)));
  return { x, y: display.bounds.y, width, height };
}
