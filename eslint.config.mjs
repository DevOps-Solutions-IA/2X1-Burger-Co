import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import js from '@eslint/js';
import { FlatCompat } from '@eslint/eslintrc';
import tseslint from 'typescript-eslint';
import securityPlugin from 'eslint-plugin-security';

const compat = new FlatCompat({ baseDirectory: import.meta.dirname });

// The original operator-reviewed architecture test is byte-immutable. Its three
// dynamic fs calls only traverse repository-owned fixture files. Enforce the
// exact owner-approved SHA before granting the one-file lint exception below.
const pinnedArchitectureFile = new URL('./apps/api/src/delivery/providers/google-budget-architecture.spec.ts', import.meta.url);
const pinnedArchitectureHash = 'ae4f56261b82d10ac4e64cb1e3cbae626dac156f5dd938d7c030d76834f6ab08';
if (createHash('sha256').update(readFileSync(pinnedArchitectureFile)).digest('hex') !== pinnedArchitectureHash) {
  throw new Error('OWNER_PINNED_ARCHITECTURE_TEST_CHANGED_WITHOUT_REVIEW');
}

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/.next/**',
      '**/dist/**',
      '**/coverage/**',
      'apps/web/tsconfig.tsbuildinfo',
    ],
  },
  js.configs.recommended,
  ...compat.extends('next/core-web-vitals'),
  ...tseslint.configs.recommended,
  {
    files: ['apps/api/src/**/*.ts', 'apps/web/src/**/*.{ts,tsx}', 'tests/**/*.ts', 'prisma/**/*.ts'],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: {
      security: securityPlugin,
    },
    rules: {
      'no-console': 'off',
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
        },
      ],
      'security/detect-eval-with-expression': 'error',
      'security/detect-no-csrf-before-method-override': 'error',
      'security/detect-non-literal-fs-filename': 'warn',
      'security/detect-non-literal-require': 'warn',
    },
  },
  {
    files: ['apps/api/src/**/*.ts', 'tests/**/*.ts'],
    rules: {
      '@next/next/no-html-link-for-pages': 'off',
    },
  },
  {
    // Exactly one byte-pinned legacy architecture test. Every other source
    // retains security/detect-non-literal-fs-filename without relaxation.
    files: ['apps/api/src/delivery/providers/google-budget-architecture.spec.ts'],
    rules: { 'security/detect-non-literal-fs-filename': 'off' },
  },
);
