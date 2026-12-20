# RailGuardX

**A guardrail for AI usage, built into the browser.**

RailGuardX is a Chrome extension that checks what people type into AI tools *before* it is sent. It catches things like API keys, card numbers, Social Security numbers, and confidential project names, and stops them from leaving the company.

> **Status:** working prototype, not yet independently security audited. Built with AI coding assistants (ChatGPT and Claude).
>
> **Demo video (about 1 minute):** [Watch it here](ADD-YOUR-VIDEO-LINK)

<!--
Screenshot placeholder. Save your screenshot as docs/images/blocked-message.png, then remove the comment markers around the image line below.
![RailGuardX blocking a message that contains an API key](docs/images/blocked-message.png)
-->

## The problem

People use ChatGPT, Claude, Perplexity, and other AI tools every day, and they paste in whatever helps them finish the job: client names, contracts, source code, customer records, API keys, and passwords. Once a message is sent, the company no longer controls where that information goes. Depending on the tool and the plan, it can be stored, reviewed by the provider, or used to improve the product. For a business, that is a privacy risk, a compliance risk, and an easy way for secrets and confidential data to leak by accident.

Employers and startups want the speed and efficiency that AI gives their teams, but the risk to private company data makes many of them cautious. RailGuardX is built to take that worry away, so teams can use AI tools with confidence while sensitive information stays inside the company.

## What it does

- **Works where people already are.** ChatGPT, Claude, Gemini, Perplexity, Microsoft Copilot, and GitHub Copilot Chat.
- **Checks before the message leaves.** It intercepts the send action in the page itself. It does not proxy or reroute any traffic.
- **Three possible outcomes.** The message goes through, the person gets a warning and can choose to send anyway (and that choice is logged), or the message is blocked.
- **Plain English policies.** A company writes rules the way they would say them out loud, for example *Never share the code name "Project Falcon" with AI tools*, and RailGuardX turns them into enforceable rules.
- **Fails closed.** If the check cannot run (service unreachable, signed out, or the extension just updated), the message is blocked instead of slipping through unchecked.

## How the checks are layered

The cheapest check runs first, and each layer only handles what the one before it cannot.

| Layer | What it does | Where it runs |
|---|---|---|
| 0. Pattern and checksum detection | Finds credentials and sensitive identifiers and blocks them the instant they appear | In the browser, no network needed |
| 1. Compiled policies | Plain English rules are turned into structured rules once, then matched quickly on every message | Policy service |
| 2. Optional model judgment | For rules too fuzzy to compile (for example "confidential strategy"), a model the customer hosts themselves can judge | Off by default, never a third party AI provider |

### Layer 0 checks validate, not just match patterns

A regular expression alone produces a lot of false alarms, so the on device detector verifies what it finds:

- **Payment cards:** Luhn checksum and card brand
- **US Social Security numbers:** rejects impossible area, group, and serial numbers
- **Bank routing numbers:** ABA checksum, and only when bank related words are nearby
- **UK NHS numbers:** modulus 11 check, and only with context, so ordinary phone numbers are not blocked
- **IP addresses:** every part must be in the valid range
- **Credentials:** API keys, cloud access keys, tokens, JWTs, private keys, and database connection strings
- **Also:** email addresses, phone numbers, street addresses, passports, driver's licenses, IBANs, UK postcodes, large dollar amounts, and a check for whole messages that look like source code

That is more than 20 kinds of sensitive data in total.

### From plain English to a rule

The policy compiler reads a sentence and produces a structured rule. For example, this policy:

```
Never share the code name "Project Falcon" with AI tools
```

compiles to:

```json
{
  "action": "block",
  "entityTypes": [],
  "keywords": ["project falcon"],
  "threshold": null,
  "needsLlm": false
}
```

Clear policies like this are matched with no AI call at all, which keeps checks fast and predictable. Only the genuinely fuzzy ones are handed to the optional model.

## Privacy by design

A tool that watches messages has to be careful with them, so privacy shaped the design:

- Employees never see message content in their own view. They see names, counts, and dates only.
- Stored previews are capped at 200 characters, with the sensitive part masked.
- Organizations can switch on a zero preview mode that stores no message preview at all.
- Old records are removed automatically on a retention schedule.
- Suspensions and access changes apply on the very next message.

## The admin side

The dashboard and the policy service are private, so they are not in this repository. In short, administrators can:

- write and manage policies in plain English
- test a message against their policies in a playground that never logs anything
- watch violations arrive live and respond to them
- organize people into departments and control each person's access
- review an audit trail of everything that happened

## Architecture

```mermaid
flowchart LR
  A["Person presses Enter in an AI chat"] --> B["Extension intercepts the send"]
  B --> C{"On device check"}
  C -->|"credentials or validated IDs"| X["Blocked instantly"]
  C -->|"nothing found"| D["Policy service checks the message"]
  D -->|"passes"| E["Message sends"]
  D -->|"warn level"| W["Warning shown, send anyway is logged"]
  D -->|"restrict level"| X
  D -->|"unreachable or signed out"| X
```

## Engineering notes

- **Chrome Manifest V3** extension written in plain JavaScript. It asks for only two Chrome permissions (storage and alarms), plus access to the supported AI sites.
- **Built to survive page changes.** AI sites change their pages often. Each platform file supports lists of fallback selectors, the detector can see into shadow DOM, and if every selector goes stale it falls back to the focused text box. A broken selector means "still checked", never "sent unchecked".
- **Session handling.** Sign in tokens refresh on a schedule using a Chrome alarm.
- **Tested.** 57 automated tests cover the detectors and the policy compiler. Run them with `npm test`.
- **Rest of the stack (private):** TypeScript, Next.js and React, and Supabase (Postgres with row level security and realtime updates), deployed on Vercel.

## What is in this repository

```
extension/            The Chrome extension source
  manifest.json
  background/         Service worker (sign in, policy check requests, token refresh)
  content-scripts/    Send interception, on device detection, policy compiler, tests
  popup/              The extension's sign in and status popup
  icons/
```

The server, dashboard, and database are not included.

## Dev

Built by Nic Lopez, a Computer Science student (Cybersecurity concentration, Artificial Intelligence minor) at Virginia Commonwealth University.

[LinkedIn](https://www.linkedin.com/in/nicolas-lopez-8073b626b/)

## License

Copyright (c) 2026 Alternic LLC. All rights reserved. This code is published for viewing and evaluation only. See the LICENSE file.
