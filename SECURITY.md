# Security policy

## Report a vulnerability

Please do not open a public issue. Use GitHub's [private vulnerability reporting](https://github.com/Ramgopalbhat10/anton-v2/security/advisories/new) and include:

- what an attacker could do, and what access they need first;
- the steps to reproduce it;
- the commit you tested.

Remove real keys, tokens and personal data from your report.

## Supported versions

Fixes land on `main`. Older commits and releases are not patched.

## Scope

Anton is a single-user app with no login. An access proxy in front of it is the authentication boundary, so someone who has passed the proxy is treated as the owner. The `local` sandbox has no isolation by design.

Reports that cross a boundary are in scope, for example:

- code in a Modal or Docker sandbox reaching the server, its secrets or another task;
- content the agent reads causing it to leak secrets or act without a required approval;
- requests from another website acting on Anton through the owner's browser.

[SECURITY_MODEL.md](SECURITY_MODEL.md) has the full threat model and accepted risks.
