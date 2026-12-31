import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';

afterEach(() => {
	cleanup();
	document.body.innerHTML = '';
	document.head.innerHTML = '';
	globalThis.localStorage?.clear?.();
	globalThis.sessionStorage?.clear?.();
	vi.restoreAllMocks();
});

