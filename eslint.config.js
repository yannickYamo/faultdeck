const globals = Object.fromEntries(
  "TextDecoder TextEncoder Response Request innerWidth window console URL URLSearchParams document navigator location history globalThis prompt scrollTo setTimeout global process fetch AbortSignal structuredClone performance"
    .split(" ")
    .map((k) => [k, "readonly"]),
);
export default [
  {
    ignores: [
      "web/evidence.js",
      "node_modules/**",
      "python/**",
      ".pomeranian/**",
    ],
  },
  {
    files: ["**/*.js", "**/*.mjs"],
    languageOptions: { globals, ecmaVersion: 2024 },
    rules: {
      "no-unused-vars": "error",
      "no-undef": "error",
      "no-unreachable": "error",
      "no-dupe-keys": "error",
      "no-dupe-args": "error",
      "no-fallthrough": "error",
      "no-constant-condition": "error",
      eqeqeq: ["error", "always", { null: "ignore" }],
      "max-lines-per-function": [
        "error",
        { max: 50, skipBlankLines: true, skipComments: true },
      ],
      "no-eval": "error",
      "no-throw-literal": "error",
      "no-async-promise-executor": "error",
      "no-unsafe-finally": "error",
      "no-prototype-builtins": "error",
      "prefer-const": "error",
      "no-var": "error",
    },
  },
];
