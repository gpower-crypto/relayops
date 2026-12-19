import js from '@eslint/js';
import tseslint from 'typescript-eslint';
export default tseslint.config(
  {ignores:['**/dist/**','node_modules/**','playwright-report/**','test-results/**']},
  js.configs.recommended, ...tseslint.configs.recommended,
  {files:['**/*.ts','**/*.tsx'],rules:{'@typescript-eslint/no-unused-vars':['error',{argsIgnorePattern:'^_',varsIgnorePattern:'^_'}]}},
  {files:['**/*.mjs','**/*.cjs'],languageOptions:{globals:{process:'readonly',console:'readonly',module:'readonly',require:'readonly',__dirname:'readonly',URL:'readonly'}}},
  // Explicit terminal-control regex is required to sanitize provider log bytes.
  {files:['packages/github/src/log-content.ts'],rules:{'no-control-regex':'off'}}
);
