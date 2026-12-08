import { defineConfig } from 'vitest/config';

/**
 * Oracles (`@tanstack/oracles`): laws checked over generated histories. They are named `*.oracle.ts` so neither
 * `npm test` (`tests/*.test.ts`) nor the UI suite picks them up. `npm run test:oracles` runs them; the gap check
 * (`npx oracle-gaps --package . --config vitest.oracle.config.ts --source <file>`) runs them against mutants too.
 */
export default defineConfig({
	test: {
		environment: 'node',
		include: ['tests/**/*.oracle.ts'],
	},
});
