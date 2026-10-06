/**
 * How the adaptive pointer reacts to what is under it. Pure functions, so the
 * rules are testable without a browser.
 *
 * Opt-outs for feature code:
 * - `data-cursor="native"` on an element (or ancestor) shows the system cursor there.
 * - `data-cursor="target"` makes a non-semantic element highlight like a button.
 */

const INTERACTIVE = [
  "a[href]",
  "button",
  "summary",
  "select",
  "label[for]",
  'input[type="checkbox"]',
  'input[type="radio"]',
  'input[type="button"]',
  'input[type="submit"]',
  'input[type="reset"]',
  // Chakra (Ark) switches and checkboxes are labels wrapping a hidden input.
  '[data-scope="switch"][data-part="root"]',
  '[data-scope="checkbox"][data-part="root"]',
  '[role="button"]',
  '[role="link"]',
  '[role="tab"]',
  '[role="radio"]',
  '[role="checkbox"]',
  '[role="switch"]',
  '[role="option"]',
  '[role="menuitem"]',
  '[role="menuitemradio"]',
  '[role="menuitemcheckbox"]',
  '[data-cursor="target"]',
].join(", ");

const TEXT_FIELD = [
  'input:not([type="checkbox"], [type="radio"], [type="range"], [type="button"], [type="submit"], [type="reset"], [type="color"], [type="file"])',
  "textarea",
  '[contenteditable="true"]',
  '[contenteditable=""]',
  '[data-cursor="native"]',
].join(", ");

export type CursorTarget =
  /** The system cursor takes over (text fields, opt-outs). */
  | { kind: "native" }
  /** Something clickable. */
  | { kind: "interactive"; element: Element }
  /** Plain content. */
  | { kind: "free" };

export function classifyTarget(node: EventTarget | null): CursorTarget {
  if (!(node instanceof Element)) return { kind: "free" };
  if (node.closest(TEXT_FIELD)) return { kind: "native" };
  const element = node.closest(INTERACTIVE);
  if (!element || isDisabled(element)) return { kind: "free" };
  return { kind: "interactive", element };
}

function isDisabled(element: Element): boolean {
  return (
    element.matches(":disabled") ||
    element.getAttribute("aria-disabled") === "true" ||
    element.hasAttribute("data-disabled")
  );
}

/**
 * A "stretched link": its `::after` overlay covers a whole card or row, so the link stands for that card.
 * The pointer then treats it like the card (no morph into the small title box).
 */
export function isStretchedLink(after: { content: string; position: string }): boolean {
  return after.position === "absolute" && after.content !== "none" && after.content !== "normal";
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
  radius: number;
}

/** Controls up to this size get the pointer "morphing" into their highlight, like iPadOS. */
const MORPH_MAX = { width: 420, height: 72 };
/** How far the highlight leans toward the pointer inside a target, in px. */
const LEAN = 5;

/**
 * The highlight box for an interactive element, or null when the pointer
 * should stay a circle (large targets such as whole cards, or stretched links
 * whose box doesn't contain the pointer).
 */
export function highlightFor(
  rect: { left: number; top: number; width: number; height: number },
  radius: number,
  pointer: { x: number; y: number },
): Box | null {
  const inside =
    pointer.x >= rect.left - 2 &&
    pointer.x <= rect.left + rect.width + 2 &&
    pointer.y >= rect.top - 2 &&
    pointer.y <= rect.top + rect.height + 2;
  if (!inside || rect.width > MORPH_MAX.width || rect.height > MORPH_MAX.height) return null;

  // Small controls (icon buttons, chips) get breathing room; larger ones hug their bounds.
  const pad = rect.height < 34 ? 5 : 2;
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  const leanX = clamp(((pointer.x - cx) / (rect.width / 2 || 1)) * LEAN, -LEAN, LEAN);
  const leanY = clamp(((pointer.y - cy) / (rect.height / 2 || 1)) * LEAN * 0.6, -LEAN, LEAN);
  const width = rect.width + pad * 2;
  const height = rect.height + pad * 2;
  return {
    x: rect.left - pad + leanX,
    y: rect.top - pad + leanY,
    width,
    height,
    radius: Math.min(radius + pad, height / 2),
  };
}

/** Resolve a computed `border-radius` (px or %) against the element's size. */
export function resolveRadius(value: string, width: number, height: number): number {
  const amount = Number.parseFloat(value);
  if (!Number.isFinite(amount)) return 0;
  return value.trim().endsWith("%") ? (amount / 100) * Math.min(width, height) : amount;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
