import base from "@agentos/config/eslint";

export default [
  ...base,
  {
    // Evaluated inside web pages by Playwright (ADR 0014): browser globals, and the file is one function expression.
    files: ["src/capabilities/browser/page-script.js"],
    languageOptions: {
      globals: { window: "readonly", document: "readonly", location: "readonly", getComputedStyle: "readonly" },
    },
    rules: { "@typescript-eslint/no-unused-expressions": "off" },
  },
];
