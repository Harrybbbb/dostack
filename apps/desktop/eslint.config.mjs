import base from "@agentos/config/eslint";
import globals from "globals";

export default [
  ...base,
  { ignores: ["release/**"] },
  {
    // The connect screen's script runs in the page.
    files: ["static/**/*.js"],
    languageOptions: { globals: { ...globals.browser }, sourceType: "script" },
  },
  {
    files: ["scripts/**/*.mjs"],
    rules: { "no-console": "off" },
  },
];
