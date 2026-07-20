const tsParser = require('@typescript-eslint/parser');
const tsPlugin = require('@typescript-eslint/eslint-plugin');
const headerPlugin = {
  rules: {
    header: {
      meta: { schema: [], type: 'problem' },
      create: () => ({})
    }
  }
};

const ignores = ['**/node_modules/**', '**/out/**', '**/dist/**', '**/coverage/**', '**/.nyc_output/**'];

const baseTsRules = {
  ...tsPlugin.configs.recommended.rules,
  '@typescript-eslint/no-explicit-any': 'off',
  '@typescript-eslint/no-require-imports': 'off',
  '@typescript-eslint/no-empty-object-type': 'off',
  '@typescript-eslint/no-unused-vars': ['warn', { args: 'none', ignoreRestSiblings: true }],
  '@typescript-eslint/ban-ts-comment': 'off',
  'header/header': 'off'
};

module.exports = [
  {
    ignores
  },
  {
    files: ['**/*.ts', '**/*.tsx'],
    languageOptions: {
      parser: tsParser,
      parserOptions: {
        ecmaVersion: 2020,
        sourceType: 'module'
      }
    },
    plugins: {
      '@typescript-eslint': tsPlugin,
      header: headerPlugin
    },
    rules: baseTsRules
  },
  {
    files: ['**/test/**/*.ts', '**/*.test.ts', '**/*.spec.ts'],
    languageOptions: {
      parser: tsParser,
      parserOptions: {
        ecmaVersion: 2020,
        sourceType: 'module'
      }
    },
    plugins: {
      '@typescript-eslint': tsPlugin,
      header: headerPlugin
    },
    rules: baseTsRules
  },
  {
    // Host-agnostic boundary (Critical Invariant): the core package MUST NOT
    // import `vscode`. All VS Code / @salesforce/core wiring lives in the host's
    // src/adapters/ behind the SDK interfaces. This makes the architectural rule
    // mechanically enforced — a `vscode` import here fails `npm run lint`.
    files: ['packages/metadata-preview-core/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'vscode',
              message:
                'metadata-preview-core is host-agnostic: never import `vscode`. Put VS Code wiring in the host adapters behind an SDK interface.'
            }
          ]
        }
      ]
    }
  }
];
