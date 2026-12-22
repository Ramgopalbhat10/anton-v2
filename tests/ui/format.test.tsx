import { describe, expect, it } from 'vitest';
import { clock, when } from '@/lib/format';

describe('dates in lists', () => {
	const now = Date.parse('2026-12-22T12:00:00Z');

	it('reads as an age for a week, then as the date, with its year when that is another one', () => {
		expect(when('2026-12-22T10:00:00Z', now)).toBe('2h');
		expect(when('2026-10-13T12:00:00Z', now)).toBe('Oct 13');
		expect(when('2024-10-13T12:00:00Z', now)).toBe('Oct 13, 2024');
	});

	it('does not throw on a date it cannot read', () => {
		expect(when('', now)).toBe('Invalid Date');
		expect(clock('nonsense')).toBe('Invalid Date');
	});
});
