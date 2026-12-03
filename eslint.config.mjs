import tseslint from 'typescript-eslint';

export default [
  { ignores: ['dist/**', 'lib/**', 'test-results/**', 'playwright-report/**'] },
  ...tseslint.configs.recommended,
];
