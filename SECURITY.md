# Security Policy

## Supported Versions

| Version | Supported          |
| ------- | ------------------ |
| 0.7.x   | Yes                |
| 0.6.x   | Yes                |
| < 0.6   | No                 |

## Reporting a Vulnerability

If you discover a security vulnerability in CelsianJS, please report it responsibly.

**Do not open a public issue.**

Instead, report it through GitHub's private vulnerability reporting:

**[Open a private security advisory →](https://github.com/CelsianJs/celsian/security/advisories/new)**

(On the repository, go to the **Security** tab → **Report a vulnerability**.) Include:

1. A description of the vulnerability
2. Steps to reproduce (or a proof-of-concept)
3. The affected version(s)
4. Any potential impact assessment

## Response Timeline

| Action                        | Timeframe       |
| ----------------------------- | --------------- |
| Acknowledgement of report     | Within 48 hours |
| Initial assessment            | Within 5 days   |
| Fix development and release   | Within 30 days  |
| Public disclosure (coordinated) | After fix is released |

We will credit reporters in the release notes unless they prefer to remain anonymous.

## Scope

This policy covers the public `celsian` and `create-celsian` packages and all public packages in the `@celsian/*` namespace.

## Security Best Practices for Users

- Keep CelsianJS and its dependencies up to date
- Use the built-in `security()` plugin for HTTP security headers (`onSend` runs across normal, error, and early-returned hook responses, including 401/403/429 rejections).
- For cookie-authenticated apps, enable CSRF protection on state-changing routes. Bind tokens to the session with `getSessionId` and configure the same CSRF secret across production instances.
- Never expose `.env` files or secrets in client bundles
- Use the `cors()` plugin with explicit origin allowlists in production

Applications using the optional Zod peer should use Zod 4.6.6 or newer when validating untrusted input. Older versions have a published memory exhaustion advisory. [Zod security advisory](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5)
