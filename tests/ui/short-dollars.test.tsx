import { describe, expect, it } from 'vitest';
import { shortDollars } from '@/lib/format';

describe('shortDollars', () => {
	it('keeps the exact figure under a thousand and shortens it from there', () => {
		expect(shortDollars(0.05)).toBe('$0.050');
		expect(shortDollars(999.99)).toBe('$999.99');
		expect(shortDollars(999.996)).toBe('$1.0k');
		expect(shortDollars(12_345.68)).toBe('$12.3k');
		expect(shortDollars(99_960)).toBe('$100k');
		expect(shortDollars(999_499)).toBe('$999k');
		expect(shortDollars(999_500)).toBe('$1.0M');
		expect(shortDollars(1_234_567)).toBe('$1.2M');
	});
});
