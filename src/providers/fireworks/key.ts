import { config } from '../../config.ts';
import { keySlot } from '../key-slot.ts';

/** The key Fireworks is called with: the one pasted in Settings › Subscriptions, else FIREWORKS_API_KEY. */
export const fireworksKeySlot = keySlot(() => config.fireworks.apiKey);
