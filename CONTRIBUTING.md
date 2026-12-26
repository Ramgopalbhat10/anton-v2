# Contributing to Anton

Thanks for helping. Bug reports, documentation fixes and code are all welcome.

## Before you start

- **Bugs:** open an issue with the steps to reproduce it.
- **Small fixes:** open a pull request directly.
- **Features and larger changes:** open an issue first, so we can agree on the approach before you write it. Anton is built for one person per install, so multi-user features are out of scope for now.
- **Vulnerabilities:** do not open an issue. Follow the [security policy](SECURITY.md).

Be kind and assume good faith. Harassment and personal attacks are not tolerated.

## Set up

You need Node.js 22.19 or later (`.nvmrc` pins the version CI uses).

```sh
npm install
cp .env.example .env
npm run dev          # UI on http://127.0.0.1:43127, API on :43128
```

For UI work, `npm run ui:fixture` serves the real interface with scripted conversations and a mocked API. It needs no keys, server or sandbox.

## Find your way around

[AGENTS.md](AGENTS.md) lists each area with its code and design doc, and the rules the code follows. People and coding agents use the same guide. [Code layout](docs/architecture/code-layout.md) describes the folders.

## Check your change

Run the tests for what you changed:

```sh
node --experimental-strip-types --test tests/<name>.test.ts
npx vitest run tests/ui/<name>.test.tsx
```

Then run the checks CI also runs:

```sh
npm run check:types
npm run lint:hooks
npm test
npm run test:ui
npm run build && npm run check:bundle
```

If your shell has `ANTON_STORE` or `TIGRIS_SECRET_ACCESS_KEY` set, unset them before `npm test`; the setup tests expect the default disk store.

## Open a pull request

- Keep it to one change, and say what it does and why.
- Add or update tests when behavior changes.
- Update the area's doc when its design changes.
- Include before and after screenshots for UI changes.
- Never commit keys, tokens or personal data, including in tests and fixtures.

You may use a coding agent. You are responsible for what it writes, so read and test it first.

Contributions are licensed under [Apache 2.0](LICENSE), like the rest of the project.
