import { config } from '../../config.ts';
import { keySlot } from '../key-slot.ts';

/** The key pasted in Settings › Subscriptions, else GEMINI_API_KEY. */
export const geminiKeySlot = keySlot(() => config.gemini.apiKey);
