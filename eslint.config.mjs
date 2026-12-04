import nextVitals from "eslint-config-next/core-web-vitals";
import nextTypescript from "eslint-config-next/typescript";

const eslintConfig = [
  ...nextVitals,
  ...nextTypescript,
  {
    // Report newly enabled React Compiler checks without requiring UI changes.
    rules: {
      "react-hooks/set-state-in-effect": "warn",
      "react-hooks/static-components": "warn",
    },
  },
  {
    // The upgraded Hooks rule also checks existing Effect Event call sites.
    files: ["components/arena/arena-experience.tsx"],
    rules: {
      "react-hooks/rules-of-hooks": "warn",
    },
  },
];

export default eslintConfig;
