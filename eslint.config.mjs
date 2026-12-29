import nextPlugin from "@next/eslint-plugin-next";
import reactHooks from "eslint-plugin-react-hooks";
import unusedImports from "eslint-plugin-unused-imports";
import tseslint from "typescript-eslint";

export default tseslint.config(
  // Global ignores — must be in a standalone object (with only `ignores`)
  // for flat config to treat them as global. Combining `ignores` with other
  // keys (files/rules) does NOT globally ignore, which previously caused the
  // generated `.next/` output to be linted.
  {
    ignores: [
      "node_modules/",
      ".next/",
      // NEXT_DIST_DIR builds (next.config.mjs) land in .next-<name>/.
      ".next-*/",
      "out/",
      "coverage/",
      "storybook-static/",
      "playwright-report/",
      "test-results/",
      "drizzle/migrations/",
      ".next-build/",
      "public/",
      "next-env.d.ts",
      "**/*.stories.tsx",
      "tests/load/",
      // k6 load script — runs under the k6 runtime (k6/* imports, __ENV), not Node.
      "scripts/load-test.js",
      // PM2 config — CommonJS by design; `require()` is the only way to load fs there.
      "ecosystem.config.cjs",
      // Retired / reference-only files; never built or linted.
      "archive/",
    ],
  },
  ...tseslint.configs.recommended,
  {
    plugins: {
      "@next/next": nextPlugin,
      "react-hooks": reactHooks,
      "unused-imports": unusedImports,
    },
    rules: {
      ...nextPlugin.configs.recommended.rules,
      ...nextPlugin.configs["core-web-vitals"].rules,
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "warn",
      // `error`, not `warn`: at `warn` a new `any` written *without* a disable
      // comment is silently accepted, because `eslint .` does not fail on
      // warnings — which is how the 156-suppression pile of #1341 grew in the
      // first place. The ratchet in scripts/check-any-suppressions.mjs only
      // counts suppressions, so this is the other half of that gate.
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-unused-vars": "off",
      "unused-imports/no-unused-imports": "error",
      "unused-imports/no-unused-vars": ["warn", { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_" }],
    },
  },
  {
    // Test and standalone CLI scripts are dev-only tooling (not part of the
    // production build). They legitimately use CommonJS require() for dynamic
    // module loading (e.g. loading a module after setting env vars in a test)
    // and occasionally need broad ts-suppression. Relax those rules here.
    files: ["tests/**/*.{js,ts,tsx}", "scripts/**/*.{js,ts}"],
    rules: {
      "@typescript-eslint/no-require-imports": "off",
      "@typescript-eslint/ban-ts-comment": "off",
      "@typescript-eslint/no-unused-expressions": "off",
    },
  }
);
