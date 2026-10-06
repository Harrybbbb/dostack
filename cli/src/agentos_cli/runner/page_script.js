// DoStack page script (ADR 0014). The same file lives in the worker (apps/worker/src/capabilities/browser/page-script.js)
// and the runner (cli/src/agentos_cli/runner/page_script.js); a test keeps them byte-for-byte identical, so both
// engines read pages and enforce the same rules. Playwright evaluates it in a frame as `(request) => result`.
// It only reads the page and checks labels: typing, clicking and uploading happen through Playwright.
(request) => {
  const MAX_ELEMENTS = 150;
  const MAX_LINKS = 40;
  const MAX_TEXT = 3500;
  const MAX_OPTIONS = 30;
  // Fields a person must answer themselves: never filled from the resume without their approval.
  const SENSITIVE =
    /salary|compensation|\bpay\b|\bctc\b|notice period|start date|when can you start|availability|visa|sponsor|authori[sz]|work permit|citizen|relocat|gender|\bsex\b|\brace\b|ethnic|hispanic|latin[oa]|veteran|disab|pronoun|orientation|\bage\b|date of birth|birth ?date|criminal|convict|background check|consent|\bagree|terms|privacy|acknowledge|certif|attest|social security|\bssn\b|national id|passport|tax id/i;
  // Buttons that read like the last step: only submit_form may press them.
  const FINAL = /\b(submit|send|place order|pay|purchase|buy|confirm|delete|remove|finish|complete)\b/i;
  // Sites whose terms forbid automation: reading is fine, acting is not.
  const BLOCKED_HOSTS = ["linkedin.com", "indeed.com"];
  const CAPTCHA = /recaptcha|hcaptcha|challenges\.cloudflare\.com|turnstile|arkoselabs|funcaptcha/i;
  // Where a solved check leaves its token.
  const CAPTCHA_TOKENS = "[name=h-captcha-response], [name=g-recaptcha-response], [name=cf-turnstile-response]";
  const FILLABLE = new Set(["text", "select", "combobox", "checkbox", "radio", "file"]);
  const KIND_NAMES = {
    text: "text field",
    select: "dropdown",
    combobox: "search dropdown",
    checkbox: "checkbox",
    radio: "choice",
    file: "file upload",
    button: "button",
    link: "link",
    password: "password field",
  };

  const clean = (text) =>
    String(text ?? "")
      .replace(/\s+/g, " ")
      .trim();
  const norm = (text) =>
    clean(text)
      .toLowerCase()
      .replace(/\(required\)|\(optional\)/g, "")
      .replace(/[*✱]/g, "")
      .replace(/^[\s:?.,-]+|[\s:?.,-]+$/g, "")
      .replace(/\s+/g, " ");
  const labelMatches = (given, actual) => {
    const a = norm(given);
    const b = norm(actual);
    if (!a || !b) return false;
    if (a === b) return true;
    const [short, long] = a.length <= b.length ? [a, b] : [b, a];
    if (short.length >= 3 && long.includes(short) && short.length >= long.length * 0.6) return true;
    // The label's own beginning, as people shorten it ("Resume/CV" for "Resume/CV Attach resume/CV"), when
    // it's long enough to name the field and ends at a word boundary.
    return short.length >= 8 && long.startsWith(short) && /^[\s(:/-]/.test(long.slice(short.length));
  };
  const sameValue = (expected, actual, kind) => {
    if (kind === "checkbox") {
      const want = /^(checked|yes|true|on|1|x|✓)$/i.test(clean(expected));
      return want === (actual === "checked");
    }
    return norm(expected) === norm(actual);
  };

  // Refs are this frame's letters plus a number ("ker12"), so refs from different frames never collide.
  const letters = () =>
    Array.from({ length: 3 }, () => "abcdefghijklmnopqrstuvwxyz"[Math.floor(Math.random() * 26)]).join("");
  const state = (window.__dostack = window.__dostack || { frame: letters(), next: 1 });
  const refOf = (el) => {
    let ref = el.getAttribute("data-dostack-ref");
    if (!ref) {
      ref = `${state.frame}${state.next++}`;
      el.setAttribute("data-dostack-ref", ref);
    }
    return ref;
  };
  const byRef = (ref) => {
    for (const el of document.querySelectorAll("[data-dostack-ref]")) {
      if (el.getAttribute("data-dostack-ref") === ref) return el;
    }
    return null;
  };

  const textOf = (el) => clean(el ? el.innerText || el.textContent : "");
  const visible = (el) => {
    if (!el || !el.getBoundingClientRect) return false;
    const box = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return box.width > 0 && box.height > 0 && style.visibility !== "hidden" && style.display !== "none";
  };
  const byIds = (ids) =>
    clean(
      String(ids)
        .split(/\s+/)
        .map((id) => textOf(document.getElementById(id)))
        .join(" "),
    );
  const ownLabel = (el) => {
    const labelledBy = el.getAttribute("aria-labelledby");
    if (labelledBy) {
      const text = byIds(labelledBy);
      if (text) return text;
    }
    const aria = clean(el.getAttribute("aria-label"));
    if (aria) return aria;
    if (el.labels && el.labels.length) {
      const text = clean([...el.labels].map(textOf).join(" "));
      if (text) return text;
    }
    const wrapping = el.closest("label");
    return wrapping ? textOf(wrapping) : "";
  };
  // The question a choice or checkbox answers ("Are you authorized to work here?").
  const questionOf = (el) => {
    const group = el.closest("fieldset, [role=radiogroup], [role=group]");
    if (group) {
      const legend = group.querySelector("legend");
      if (legend && textOf(legend)) return textOf(legend);
      const labelledBy = group.getAttribute("aria-labelledby");
      const text = labelledBy ? byIds(labelledBy) : clean(group.getAttribute("aria-label"));
      if (text) return text;
    }
    // Otherwise the nearest text just before the field's container (how Greenhouse and Lever lay questions out).
    let node = el.parentElement;
    for (let depth = 0; node && depth < 4; depth += 1, node = node.parentElement) {
      let previous = node.previousElementSibling;
      while (previous && !textOf(previous)) previous = previous.previousElementSibling;
      if (previous && textOf(previous).length <= 300 && !previous.querySelector("input, select, textarea")) {
        return textOf(previous);
      }
    }
    return "";
  };
  // Words a dropdown shows while nothing is picked ("Select...", "Choose an option").
  const PLACEHOLDER =
    /^(select|choose|pick|please select|please choose|start typing|type to search|search)\b|^-+$|^…$/i;
  /**
   * What a dropdown drawn by the page shows as picked. Libraries like react-select (Greenhouse) keep the input
   * empty and show the choice next to it; a button-style dropdown shows it as its own text.
   */
  const shownChoice = (el) => {
    const tag = el.tagName.toLowerCase();
    if (tag !== "input") {
      const text = textOf(el);
      return text && !PLACEHOLDER.test(text) && text !== clean(el.getAttribute("aria-label")) ? text : "";
    }
    let node = el.parentElement;
    for (let depth = 0; node && depth < 5; depth += 1, node = node.parentElement) {
      if (node.querySelectorAll("input:not([type=hidden]), select, textarea").length > 1) break;
      const picked = node.querySelectorAll(
        '[class*="single-value"], [class*="singleValue"], [class*="multi-value__label"], [class*="multiValue"] > div:first-child, [class*="selected-value"], [class*="selectedValue"]',
      );
      if (picked.length) return clean([...picked].map(textOf).filter(Boolean).join(", "));
    }
    return "";
  };
  /** The options a dropdown drawn by the page lists while it's open: its own list, or else the one on screen. */
  const choicesOf = (el) => {
    const ids = `${el.getAttribute("aria-controls") || ""} ${el.getAttribute("aria-owns") || ""}`.trim();
    let scope = null;
    for (const id of ids.split(/\s+/).filter(Boolean)) {
      const found = document.getElementById(id);
      if (found) {
        scope = found;
        break;
      }
    }
    const options = [...(scope || document).querySelectorAll("[role=option]")].filter(visible);
    return options
      .map((o) => ({ ref: refOf(o), text: textOf(o) }))
      .filter((o) => o.text && !/^(no options|no results|loading)/i.test(o.text));
  };
  const humanName = (el) =>
    clean((el.getAttribute("name") || el.id || "").replace(/[_\-[\].]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2"));

  const kindOf = (el) => {
    const tag = el.tagName.toLowerCase();
    const type = (el.getAttribute("type") || "").toLowerCase();
    const role = (el.getAttribute("role") || "").toLowerCase();
    if (tag === "select") return "select";
    if (tag === "textarea") return "text";
    if (tag === "input") {
      if (type === "hidden") return null;
      if (type === "file") return "file";
      if (type === "checkbox") return "checkbox";
      if (type === "radio") return "radio";
      if (type === "password") return "password";
      if (["submit", "button", "reset", "image"].includes(type)) return "button";
      if (role === "combobox" || el.getAttribute("aria-autocomplete") === "list") return "combobox";
      return "text";
    }
    // Dropdowns drawn by the page (a button or box that opens a list of options).
    if (role === "combobox" || (el.getAttribute("aria-haspopup") || "").toLowerCase() === "listbox") return "combobox";
    if (tag === "button" || role === "button") return "button";
    if (tag === "a" && el.getAttribute("href")) return "link";
    if (el.isContentEditable) return "text";
    return null;
  };
  const labelOf = (el, kind) => {
    if (kind === "button" || kind === "link") {
      return clean(el.getAttribute("aria-label")) || textOf(el) || clean(el.value) || clean(el.getAttribute("title"));
    }
    if (kind === "radio") return ownLabel(el) || clean(el.value);
    return (
      ownLabel(el) ||
      questionOf(el) ||
      clean(el.getAttribute("placeholder")) ||
      clean(el.getAttribute("title")) ||
      humanName(el)
    );
  };
  const submitsForm = (el) => {
    const tag = el.tagName.toLowerCase();
    const type = (el.getAttribute("type") || "").toLowerCase();
    const form = el.form || el.closest("form");
    if (!form) return false;
    const submits =
      (tag === "button" && (type === "" || type === "submit")) ||
      (tag === "input" && (type === "submit" || type === "image"));
    if (!submits) return false;
    const fields = form.querySelectorAll(
      "input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=image]), textarea, select",
    );
    const search =
      form.getAttribute("role") === "search" || form.querySelector("input[type=search]") || fields.length <= 1;
    return !search;
  };
  const radiosOf = (el) => {
    const scope = el.form || el.closest("fieldset, [role=radiogroup], form") || document;
    const name = el.getAttribute("name");
    return name
      ? [...scope.querySelectorAll("input[type=radio]")].filter((r) => r.getAttribute("name") === name)
      : [el];
  };
  // Forms mark required questions with "*" or Lever's "✱" next to the label.
  const required = (el, label) =>
    el.required || el.getAttribute("aria-required") === "true" || /[*✱]|\(required\)/i.test(label);
  /** A label as shown to the agent: without the required marks ("(required)" is added instead). */
  const shownLabel = (text) =>
    clean(
      String(text)
        .replace(/✱/g, " ")
        .replace(/\s\*+(?=\s|$)|\*+$/g, " "),
    );
  const blockedHost = () => {
    const host = location.hostname.toLowerCase();
    return BLOCKED_HOSTS.some((blocked) => host === blocked || host.endsWith(`.${blocked}`));
  };

  /** Everything a person or the agent needs to know about one field or button. */
  const describe = (el) => {
    const kind = kindOf(el);
    if (!kind) return null;
    const label = labelOf(el, kind);
    const question = kind === "radio" || kind === "checkbox" ? questionOf(el) : "";
    const record = { ref: refOf(el), kind, label, question, required: required(el, `${label} ${question}`) };
    if (kind === "select") {
      const options = [...el.options].map((o) => clean(o.text)).filter(Boolean);
      record.options = options;
      record.value = el.selectedIndex >= 0 && el.value !== "" ? clean(el.options[el.selectedIndex].text) : "";
    } else if (kind === "radio") {
      const radios = radiosOf(el);
      record.ref = refOf(radios[0]);
      record.label = question || label;
      record.question = "";
      record.options = radios.map((r) => ownLabel(r) || clean(r.value));
      const checked = radios.find((r) => r.checked);
      record.value = checked ? ownLabel(checked) || clean(checked.value) : "";
      record.required = radios.some((r) => required(r, `${question} ${label}`));
    } else if (kind === "checkbox") {
      record.value = el.checked ? "checked" : "unchecked";
    } else if (kind === "file") {
      record.value = el.files && el.files.length ? clean(el.files[0].name) : "";
      record.accept = clean(el.getAttribute("accept"));
    } else if (kind === "combobox") {
      record.value = (el.tagName.toLowerCase() === "input" && clean(el.value)) || shownChoice(el);
    } else if (kind === "text") {
      record.value = clean(el.isContentEditable ? el.innerText : el.value);
    } else if (kind === "link" && /^https?:/i.test(el.href || "")) {
      record.href = el.href;
    }
    record.sensitive = SENSITIVE.test(`${record.label} ${record.question}`);
    record.final = kind === "button" && (submitsForm(el) || FINAL.test(record.label));
    return record;
  };
  const line = (r) => {
    const quote = (text, max = 120) => `"${text.length > max ? `${text.slice(0, max - 1)}…` : text}"`;
    let out = `[${r.ref}] ${KIND_NAMES[r.kind]} ${quote(shownLabel(r.label) || "(no label)")}`;
    if (r.question) out += ` under ${quote(shownLabel(r.question))}`;
    // Where a link goes, so the agent can come back to it later with open_page.
    if (r.href) out += ` → ${quote(r.href.replace(/^https?:\/\/(www\.)?/i, ""), 110)}`;
    if (r.required) out += " (required)";
    if (r.kind === "file") out += r.value ? ` has ${quote(r.value)}` : " (empty)";
    else if (r.kind === "checkbox") out += ` ${r.value}`;
    else if (r.kind !== "button" && r.kind !== "link") out += r.value ? ` = ${quote(r.value, 80)}` : " (empty)";
    if (r.options) {
      const shown = r.options.slice(0, MAX_OPTIONS).map((o) => quote(o, 60));
      out += ` options: ${shown.join(" | ")}${r.options.length > MAX_OPTIONS ? ` | … ${r.options.length - MAX_OPTIONS} more` : ""}`;
    }
    if (r.final) out += " — submits or finalizes: only submit_form may press it";
    if (r.kind === "password") out += " — never filled by DoStack";
    return out;
  };
  const candidates = () => {
    const seenGroups = new Set();
    const records = [];
    let links = 0;
    const selector =
      "input, select, textarea, button, a[href], [role=button], [role=combobox], [contenteditable=true], [contenteditable='']";
    for (const el of document.querySelectorAll(selector)) {
      if (records.length >= MAX_ELEMENTS) break;
      const kind = kindOf(el);
      if (!kind) continue;
      if (el.disabled) continue;
      // File inputs and styled choices are often hidden behind a visible label or button.
      const shown =
        visible(el) ||
        ((kind === "file" || kind === "radio" || kind === "checkbox") &&
          (visible(el.parentElement) || [...(el.labels || [])].some(visible)));
      if (!shown) continue;
      if (kind === "radio") {
        const radios = radiosOf(el);
        const key = radios[0];
        if (seenGroups.has(key)) continue;
        seenGroups.add(key);
      }
      if (kind === "link") {
        if (links >= MAX_LINKS || !textOf(el)) continue;
        links += 1;
      }
      const record = describe(el);
      if (record) records.push(record);
    }
    return records;
  };
  /**
   * Anti-bot checks. Most forms carry an invisible one (Lever, Greenhouse) that never needs anyone, or only
   * shows a puzzle after submitting: that is no reason to stop. A check is waiting for the person only while
   * its widget or puzzle is actually on screen and unsolved.
   */
  const onScreen = (el) => {
    if (!visible(el)) return false;
    if (el.checkVisibility && !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    const box = el.getBoundingClientRect();
    return box.width >= 40 && box.height >= 40 && box.bottom + window.scrollY > 0 && box.right + window.scrollX > 0;
  };
  const human = () => {
    const frames = [...document.querySelectorAll("iframe")].filter((f) => CAPTCHA.test(f.src || ""));
    const guarded =
      frames.length > 0 || Boolean(document.querySelector(".g-recaptcha, .h-captcha, .cf-turnstile, [data-sitekey]"));
    const solved = [...document.querySelectorAll(CAPTCHA_TOKENS)].some((el) => clean(el.value) !== "");
    // reCAPTCHA's invisible badge is on screen but never asks anything.
    const shown = frames.some((f) => !/size=invisible/i.test(f.src) && onScreen(f));
    return { guarded, pending: shown && !solved };
  };
  const signs = (check) => {
    const out = [];
    if ([...document.querySelectorAll("input[type=password]")].some(visible)) out.push("needs sign-in");
    if (check.pending) out.push("human check (CAPTCHA)");
    return out;
  };

  const op = request && request.op;
  if (op === "snapshot") {
    const top = window === window.top;
    // Embedded frames count only when they hold a form part (Greenhouse embeds its whole form): CAPTCHA
    // puzzles and social widgets are not the agent's to press.
    const widget = !top && CAPTCHA.test(location.href);
    const records = widget ? [] : candidates();
    const useful = top || records.some((r) => FILLABLE.has(r.kind));
    const check = human();
    return {
      url: location.href,
      title: document.title,
      top,
      blocked: blockedHost(),
      text: top ? clean(document.body ? document.body.innerText : "").slice(0, MAX_TEXT) : "",
      lines: useful ? records.map(line) : [],
      signs: signs(check),
      guarded: check.guarded,
    };
  }
  if (op === "human") return human();
  if (op === "fields") {
    // Every form field as it is now, for the person to review before the form is sent.
    return candidates()
      .filter((r) => FILLABLE.has(r.kind))
      .map((r) => ({
        label: shownLabel(r.label),
        question: shownLabel(r.question || ""),
        kind: r.kind,
        value: r.value || "",
        required: Boolean(r.required),
        sensitive: Boolean(r.sensitive),
      }));
  }
  if (op === "find") {
    // A field or button by its label, when its reference went stale because the page re-rendered.
    const wanted = String(request.label || "");
    const records = candidates().filter((r) => (request.kind === "button" ? r.kind === "button" : r.kind !== "link"));
    const hits = records.filter(
      (r) => labelMatches(wanted, r.label) || (r.question && labelMatches(wanted, `${r.question} ${r.label}`)),
    );
    const exact = hits.filter((r) => norm(r.label) === norm(wanted));
    const pick = exact.length === 1 ? exact[0] : hits.length === 1 ? hits[0] : null;
    return { ref: pick ? pick.ref : null, count: hits.length };
  }
  if (op === "inspect") {
    const el = byRef(String(request.ref));
    if (!el) return { found: false };
    const record = describe(el);
    if (!record) return { found: false };
    const given = String(request.label || "");
    return {
      found: true,
      kind: record.kind,
      label: record.label,
      question: record.question,
      options: record.options || null,
      value: record.value || "",
      matches:
        labelMatches(given, record.label) ||
        (record.question !== "" && labelMatches(given, `${record.question} ${record.label}`)) ||
        (record.question !== "" && labelMatches(given, record.question)),
      sensitive: record.sensitive,
      final: record.final,
      blocked: blockedHost(),
      host: location.hostname,
    };
  }
  if (op === "options") {
    // Every option of a dropdown or choice, for the engine to pick from (the same matching in both engines):
    // a native dropdown's by position (without its "Select…" placeholder), a choice's radios and a page-drawn
    // dropdown's open list by reference.
    const el = byRef(String(request.ref));
    if (!el) return [];
    const kind = kindOf(el);
    if (kind === "select") {
      return [...el.options]
        .map((o, index) => ({
          index,
          text: clean(o.text),
          placeholder: o.value === "" || PLACEHOLDER.test(clean(o.text)),
        }))
        .filter((o) => o.text && !o.placeholder && !el.options[o.index].disabled)
        .map(({ index, text }) => ({ index, text }));
    }
    if (kind === "radio") return radiosOf(el).map((r) => ({ ref: refOf(r), text: ownLabel(r) || clean(r.value) }));
    if (kind === "combobox") return choicesOf(el);
    return [];
  }
  if (op === "check") {
    // For each approved answer: does a field with that label on this page hold exactly that value?
    const records = candidates().filter((r) => !["button", "link", "file", "password"].includes(r.kind));
    return (request.answers || []).map((answer) => {
      const fields = records.filter(
        (r) =>
          labelMatches(answer.label, r.label) ||
          (r.question && labelMatches(answer.label, `${r.question} ${r.label}`)) ||
          (r.question && labelMatches(answer.label, r.question)),
      );
      if (fields.length === 0) return { label: answer.label, status: "missing" };
      const same = fields.some((r) => sameValue(answer.value, r.value, r.kind));
      return same
        ? { label: answer.label, status: "ok" }
        : { label: answer.label, status: "different", actual: fields[0].value };
    });
  }
  return null;
};
