import { describe, expect, it } from "vitest";
import { classifyTarget, highlightFor, isStretchedLink, resolveRadius } from "./targets";

function html(markup: string): HTMLElement {
  const root = document.createElement("div");
  root.innerHTML = markup;
  document.body.replaceChildren(root);
  return root;
}

describe("classifyTarget", () => {
  it("hands text fields to the system cursor", () => {
    const root = html('<input type="text" /><textarea></textarea><div contenteditable="true"></div>');
    for (const element of root.children) expect(classifyTarget(element).kind).toBe("native");
  });

  it("treats checkboxes and buttons as interactive", () => {
    const root = html('<input type="checkbox" /><button><span id="inner">Go</span></button>');
    expect(classifyTarget(root.querySelector("input")).kind).toBe("interactive");
    const hit = classifyTarget(root.querySelector("#inner"));
    expect(hit).toEqual({ kind: "interactive", element: root.querySelector("button") });
  });

  it("ignores disabled controls and plain content", () => {
    const root = html('<button disabled>No</button><a aria-disabled="true" href="/x">No</a><p>Text</p>');
    expect(classifyTarget(root.querySelector("button")).kind).toBe("free");
    expect(classifyTarget(root.querySelector("a")).kind).toBe("free");
    expect(classifyTarget(root.querySelector("p")).kind).toBe("free");
    expect(classifyTarget(null).kind).toBe("free");
  });

  it("treats Chakra switch roots as interactive", () => {
    const root = html('<label data-scope="switch" data-part="root"><span id="track"></span></label>');
    expect(classifyTarget(root.querySelector("#track")).kind).toBe("interactive");
  });

  it("honours data-cursor opt-ins and opt-outs", () => {
    const root = html('<div data-cursor="target">Card</div><div data-cursor="native"><button>B</button></div>');
    expect(classifyTarget(root.children[0]!).kind).toBe("interactive");
    expect(classifyTarget(root.querySelector("button")).kind).toBe("native");
  });
});

describe("highlightFor", () => {
  const button = { left: 100, top: 100, width: 80, height: 40 };

  it("hugs a control with a little padding, centred when the pointer is centred", () => {
    const box = highlightFor(button, 16, { x: 140, y: 120 });
    expect(box).toEqual({ x: 98, y: 98, width: 84, height: 44, radius: 18 });
  });

  it("gives tiny controls more room and leans toward the pointer", () => {
    const icon = { left: 0, top: 0, width: 28, height: 28 };
    const box = highlightFor(icon, 14, { x: 28, y: 14 })!;
    expect(box.width).toBe(38);
    expect(box.x).toBeGreaterThan(-5);
    expect(box.radius).toBe(19);
  });

  it("stays a circle for large targets or when the pointer is outside the element", () => {
    expect(highlightFor({ left: 0, top: 0, width: 600, height: 200 }, 18, { x: 10, y: 10 })).toBeNull();
    expect(highlightFor(button, 16, { x: 400, y: 120 })).toBeNull();
  });
});

describe("resolveRadius", () => {
  it("reads px and resolves percentages against the shorter side", () => {
    expect(resolveRadius("10px", 100, 40)).toBe(10);
    expect(resolveRadius("50%", 100, 40)).toBe(20);
    expect(resolveRadius("", 100, 40)).toBe(0);
  });
});

describe("isStretchedLink", () => {
  it("recognizes a link whose overlay covers its card", () => {
    expect(isStretchedLink({ content: '""', position: "absolute" })).toBe(true);
    expect(isStretchedLink({ content: "none", position: "absolute" })).toBe(false);
    expect(isStretchedLink({ content: '""', position: "static" })).toBe(false);
  });
});
