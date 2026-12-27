# Chrome Web Store listing

**Draft, not submitted.** Nothing here has been sent to the Chrome Web Store. The privacy policy address, support contact and screenshots must be final before it is.

## Name

Open Idiom

## Short description (132 characters at most)

Ask any page. Open Idiom goes to the right page, highlights the words that answer, says one short line and keeps a cited finding.

## Category

Productivity

## Description

Ask a question about the page you are on, by typing or out loud. Open Idiom goes to the right page on the same site, highlights the exact words that answer, says one short line, and keeps the answer as a finding with its source.

What it does:
- Highlights the passage that answers, so you can check it yourself.
- Speaks one short line, with a caption you can read along.
- Keeps findings and simple saved views, each citing the page it came from.
- Opens links on the same site. Links that look like log out, delete, unsubscribe, checkout or pay wait for your say-so.

What it never does in this version: type into a page, click a page's buttons, or submit anything.

Your choice of model decides where page text goes: a free allowance, your own key for Claude, an OpenAI-compatible server or Gemini, the model built into Chrome (experimental), or no model at all. Open Idiom only reads a tab after you start it there, skips password and card fields, can mask emails and other patterns, and writes every step to a trail on your computer that you can verify and export.

For organizations: a policy set through Chrome's managed settings can block sites, limit which model hosts are allowed, turn Open Idiom off, and set how long the trail is kept.

## Single purpose

Answer questions about the page the person is on by highlighting the words that answer and saying one short line.

## Permission justifications

| Permission | Justification |
| --- | --- |
| activeTab | Read the page the person started Open Idiom on with the toolbar button or shortcut, and only that tab. |
| scripting | Add the Open Idiom pill to that tab when the person starts it. |
| storage | Keep settings, keys, findings and saved views on the person's computer, and read a policy set by an administrator. |
| sidePanel | Show the trail, findings, saved views and the microphone in Chrome's side panel. |
| tts | Speak the one-line answer. |
| Optional host access | Asked for one site at a time when the person chooses to always allow Open Idiom there, and for the one model address the person picks, so the call is not blocked. |

Remote code: none. All code ships in the package.

## Data use disclosures

- Website content: read from the tab the person started Open Idiom on, and sent only to the model service the person picked, to answer their question.
- Authentication information: the person's own model key, kept on their computer and sent only to that model's host.
- No personally identifiable information is collected by Open Idiom itself. No analytics, no advertising, no sale or transfer of data.

Certifications to make on submission: data is not sold to third parties, not used or transferred for purposes unrelated to the single purpose, and not used to determine creditworthiness or for lending.

## Screenshots to use

From `.e2e/extension/` after a test run. The store wants 1280 by 800; the page shots are that size at device scale 2 and need scaling down, and the options shots need a fresh capture at that size.
1. `pill-highlight.png`: the answer highlighted on the page, with the spoken line in the pill.
2. `say-so-card.png`: a log out link waiting for the person's say-so.
3. `sidepanel-trail.png`: the trail for one ask, with a blocked action in red.
4. `options-model.png`: the model choices and where page text goes.
5. `options-governance.png`: the kill switch and site rules.

## Links

- Privacy policy: to be added (see `PRIVACY.md`).
- Support: to be added.
