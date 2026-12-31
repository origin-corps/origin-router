import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import reactHooks from "eslint-plugin-react-hooks";

const eslintConfig = defineConfig([
  ...nextVitals,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Vitest suites are plain Node scripts, not React code. React hook rules
    // misread helper functions named `use` here (a test fixture builder), and
    // the browser-oriented Next rules do not apply.
    "tests/**",
  ]),
  {
    // React Compiler's purity rules ship as errors in eslint-config-next 16.
    // They flag pre-existing, deliberate patterns (initialising state from props
    // or data inside an effect) across the dashboard. Keep them visible as
    // warnings instead of blocking lint on a large legacy surface; the genuine
    // correctness rules (no-unescaped-entities, rules-of-hooks) stay as errors.
    plugins: { "react-hooks": reactHooks },
    rules: {
      "react-hooks/set-state-in-effect": "warn",
      "react-hooks/immutability": "warn",
      "react-hooks/purity": "warn",
      "react-hooks/refs": "warn",
      // Provider handlers and registry entries are anonymous default exports by
      // design — one object per file, loaded by the plugin loader. Naming every
      // one of ~190 modules buys nothing and would touch every import site.
      "import/no-anonymous-default-export": "off",
    },
  },
]);

export default eslintConfig;
