import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Segmented, SegmentedItem } from '@/components/kit/instrument';

describe('Segmented as a radiogroup', () => {
	it('keeps every radio reachable by Tab when none is checked, and the arrows still pick one', async () => {
		const pick = vi.fn();
		render(
			<Segmented role="radiogroup" label="Zoom">
				<SegmentedItem role="radio" on={false} onClick={() => pick('fit')}>
					Fit
				</SegmentedItem>
				<SegmentedItem role="radio" on={false} onClick={() => pick('auto')}>
					Auto
				</SegmentedItem>
			</Segmented>,
		);
		const radios = screen.getAllByRole('radio');
		expect(radios.map((radio) => radio.tabIndex)).toEqual([0, 0]);
		radios[0].focus();
		await userEvent.keyboard('{ArrowLeft}');
		expect(document.activeElement).toBe(radios[1]);
		expect(pick).toHaveBeenCalledWith('auto');
	});
});
