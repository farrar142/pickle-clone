import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['**/dist/**', '**/node_modules/**', 'android/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  { languageOptions: { globals: globals.node } },
  { files: ['server/apps/api/dev-shop/*.js', 'pc/extension/*.js', 'pc/agent/tests/fixtures/**/*.js'], languageOptions: { globals: globals.browser } },
);
