import js from '@eslint/js';
import globals from 'globals';

// ESLint 9 flat config for the Electron desktop app (main, preload, UI, e2e).
// Only correctness-oriented rules are enabled; stylistic rules stay off.
//
// electron/ui/*.js are classic <script defer> files sharing one global scope, so their
// cross-file functions are declared here. Browser built-ins are skipped by no-redeclare for
// those scripts because top-level bindings such as `navigation` intentionally shadow them.
const uiSharedApis = [
  'installMock', 'installHistory', 'installDevices', 'installProjectSettings',
  'installMockChangedLines', 'mockGroupAt', 'walkMockGroups', 'moveMockText', 'parseMockEntry',
  'installMockDrag', 'installMockContextMenu', 'mockTextValue', 'mockChangedLines',
  'payloadViews', 'packetPreview',
];
const uiSharedGlobals = Object.fromEntries(uiSharedApis.map((name) => [name, 'readonly']));

const sharedRules = {
  'no-undef': 'error',
  'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none', ignoreRestSiblings: true }],
  'no-dupe-keys': 'error',
  'no-unreachable': 'error',
  'no-const-assign': 'error',
  'no-cond-assign': ['error', 'except-parens'],
  'no-empty': ['error', { allowEmptyCatch: true }],
  'no-constant-condition': ['error', { checkLoops: false }],
  // BLE payload previews deliberately test for non-printable control characters.
  'no-control-regex': 'off',
};

export default [
  {
    ignores: ['node_modules/**', 'out/**', 'test-results/**', 'playwright-report/**'],
  },
  js.configs.recommended,
  {
    files: ['**/*.mjs'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: { ...globals.node },
    },
    rules: sharedRules,
  },
  {
    files: ['e2e/**/*.mjs'],
    languageOptions: {
      // Playwright page.evaluate callbacks run in the browser context.
      globals: { ...globals.node, ...globals.browser },
    },
  },
  {
    files: ['ui/*.js'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'script',
      globals: { ...globals.browser, ...uiSharedGlobals },
    },
    rules: {
      ...sharedRules,
      'no-unused-vars': ['error', {
        args: 'none', caughtErrors: 'none', ignoreRestSiblings: true,
        varsIgnorePattern: `^(${uiSharedApis.join('|')})$`,
      }],
      'no-redeclare': ['error', { builtinGlobals: false }],
    },
  },
  {
    files: ['*.cjs'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'commonjs',
      globals: { ...globals.node },
    },
    rules: sharedRules,
  },
];
