import { describe, expect, it } from "vitest";
import { type DisplayLike, type MacScreens, NOTCH_WINDOW, notchLayout, notchWindowBounds } from "./notch-geometry";

// A 13" MacBook Air as macOS reports it (measured on one), plus a 1080p monitor to its right.
const builtIn: DisplayLike = {
  bounds: { x: 0, y: 0, width: 1470, height: 956 },
  workArea: { x: 0, y: 32, width: 1470, height: 829 },
  internal: true,
};
const monitor: DisplayLike = {
  bounds: { x: 1470, y: -124, width: 1920, height: 1080 },
  workArea: { x: 1470, y: -99, width: 1920, height: 1055 },
  internal: false,
};
const mac: MacScreens = {
  primaryHeight: 956,
  screens: [
    { frame: { x: 0, y: 0, width: 1470, height: 956 }, notch: { left: 646, right: 825, height: 32 } },
    // NSScreen y is measured up from the primary's bottom: 956 - (y + 1080) = -124 → y = 0.
    { frame: { x: 1470, y: 0, width: 1920, height: 1080 }, notch: null },
  ],
};

describe("notchLayout", () => {
  it("uses the notch macOS reports, centered on it", () => {
    expect(notchLayout(builtIn, mac)).toEqual({
      geometry: { notch: { width: 179, height: 32 }, menuBarHeight: 32 },
      centerX: 735.5,
    });
  });

  it("draws its own notch on a display without one", () => {
    expect(notchLayout(monitor, mac)).toEqual({ geometry: { notch: null, menuBarHeight: 25 }, centerX: 2430 });
  });

  it("guesses from the menu bar when macOS can't be asked", () => {
    expect(notchLayout(builtIn, null).geometry.notch).toEqual({ width: 185, height: 32 });
    expect(notchLayout({ ...builtIn, workArea: { ...builtIn.workArea, y: 24 } }, null).geometry.notch).toBeNull();
    expect(notchLayout(monitor, null).geometry.notch).toBeNull();
  });
});

describe("notchWindowBounds", () => {
  it("sits flush with the top, centered on the notch, inside the display", () => {
    expect(notchWindowBounds(builtIn, 735.5)).toEqual({ x: 416, y: 0, ...NOTCH_WINDOW });
    expect(notchWindowBounds(monitor, 2430)).toEqual({ x: 2110, y: -124, ...NOTCH_WINDOW });
    expect(notchWindowBounds(builtIn, 10).x).toBe(0);
    expect(notchWindowBounds(builtIn, 1465).x).toBe(1470 - NOTCH_WINDOW.width);
  });
});
