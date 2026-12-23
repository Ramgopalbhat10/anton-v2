export const MAX_CHAT_SECRETS = 50;
export const MAX_SECRET_NAME = 100;
const MAX_VALUE = 16 * 1024;

/** Why these cannot be a chat's secrets; null when they can. The home page asks too, as its task is made only once they are sent. Never repeats a value. */
export function chatSecretsProblem(secrets: Record<string, string>): string | null {
	const entries = Object.entries(secrets);
	if (entries.length > MAX_CHAT_SECRETS) return `A chat can have up to ${MAX_CHAT_SECRETS} secrets. Remove ${entries.length - MAX_CHAT_SECRETS}.`;
	for (const [name, value] of entries) {
		if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || name.length > MAX_SECRET_NAME) return `Secret names use letters, digits and underscores, up to ${MAX_SECRET_NAME} characters`;
		if (!value) return `Give ${name} a value`;
		if (value.length > MAX_VALUE) return `The value of ${name} is over 16 KB`;
		// No process can be started with one in its environment, so every command of the chat would fail.
		if (value.includes('\0')) return `The value of ${name} has a NUL character, which commands cannot be given`;
	}
	return null;
}
