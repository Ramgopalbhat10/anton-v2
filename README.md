<div align="center">

<img src="src/web/public/icons/icon-192.png" alt="" width="72" height="72">

# Anton

**A self-hosted coding agent that works in its own sandbox and opens pull requests.**

[![CI](https://github.com/Ramgopalbhat10/anton-v2/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Ramgopalbhat10/anton-v2/actions/workflows/ci.yml)
[![License: Apache 2.0](https://img.shields.io/badge/license-Apache_2.0-6e6ef7)](LICENSE)
[![Node.js 22.19+](https://img.shields.io/badge/node-%E2%89%A5%2022.19-5fa04e)](.nvmrc)

[Quick start](#quick-start) · [Features](#features) · [Documentation](#documentation) · [Contributing](CONTRIBUTING.md)

</div>

![Anton's home page: a box to describe a task, a question waiting for an answer, and running tasks in the sidebar](docs/images/home.png)

Pick a GitHub repository, describe the outcome, and Anton works on its own branch while you do something else. You can watch it, steer it or answer its questions from a desktop or phone browser, then review the pull request.

Anton runs on your server, with your model keys or plans. It is built for **one person per install** and has [no login of its own](#security).

## Features

- **A branch and workspace for every task.** Run tasks in [Modal](https://modal.com) sandboxes, Docker containers or, for code you trust, local folders.
- **Pull requests you can review in place.** Read the diff, follow checks, answer review comments and ask for a review by a separate agent.
- **Your choice of model.** Use OpenRouter, Vercel AI Gateway, Gemini, Fireworks, any OpenAI-compatible provider, or a [supported plan](docs/architecture/models-and-plans.md) such as ChatGPT, Claude or Cursor.
- **Projects for larger work.** A coordinator splits a goal into threads, runs them in parallel and tells you when one needs you.
- **More than a terminal.** The agent can use a browser and a desktop, and you can watch or take over.
- **Work beyond code.** Research a topic, write a document or build a page, with connectors for Gmail and MCP servers.
- **You stay in control.** Plan mode, approval before sending mail, and spending caps.

![A project board with threads in To do, Needs you, Working, Ready for review and Done, beside the coordinator's chat](docs/images/project-board.png)

<sub>Screenshots show sample data.</sub>

## Quick start

You need Node.js 22.19 or later, Git, a model key (for example from [OpenRouter](https://openrouter.ai)) and a GitHub [fine-grained token](https://github.com/settings/personal-access-tokens) with read and write access to Contents and Pull requests.

```sh
git clone https://github.com/Ramgopalbhat10/anton-v2.git
cd anton-v2
npm install
cp .env.example .env
npm run dev
```

Open <http://127.0.0.1:43127> and go to **Settings › Connections**. It walks through the keys Anton needs and tests each one.

> [!WARNING]
> Without a Modal token, tasks run in local folders with **no isolation**: the agent's commands run as your user. Set `ANTON_SANDBOX=docker` in `.env` to give each task a container, or add a Modal token.

To run it on a server, follow the [deployment guide](docs/deployment.md).

## Security

Anyone who can reach Anton can run code in your sandboxes and push with your GitHub token. **Never expose it directly to the internet.** Keep it on `127.0.0.1` or put it behind an access proxy that only lets you in.

The [threat model](SECURITY_MODEL.md) covers trust boundaries and accepted risks. To report a vulnerability, see the [security policy](SECURITY.md).

## Documentation

| Guide | What it covers |
| --- | --- |
| [Configuration](docs/configuration.md) | Environment variables and providers |
| [Deployment](docs/deployment.md) | Production, access proxy, previews and backups |
| [Headless runs](docs/headless-runs.md) | Running tasks from the command line |
| [Architecture](AGENTS.md) | An index of the design docs, by area |
| [Changelog](CHANGELOG.md) | Release notes |

Anton is written in TypeScript on [Flue](https://www.npmjs.com/package/@flue/runtime), [Hono](https://hono.dev) and React, with libSQL for storage.

## Contributing

Bug reports, ideas and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) explains the setup and checks. You can work on the UI with `npm run ui:fixture`, which needs no keys, server or sandbox.

## License

[Apache 2.0](LICENSE). Dependencies keep their own licenses; the Claude Agent SDK and Cursor SDK are proprietary, and `@ffmpeg/core` is GPL-2.0-or-later.
