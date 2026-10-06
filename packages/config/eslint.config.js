// Shared flat ESLint config for TypeScript Node apps (api, worker).
import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist/**", "coverage/**", "src/generated/**"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { globals: { ...globals.node } },
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      // Note: no consistent-type-imports here. Type-only imports of injectable
      // classes erase the runtime reference Nest DI needs (emitDecoratorMetadata).
      "no-console": "error",
    },
  },
);
