# Open Idiom for Chrome: privacy

**Draft, not submitted.** This text has not been reviewed or published. The contact details and the allowance operator's terms must be filled in before it is.

## In short

Open Idiom reads a page only after you start it on that tab, or on a site you chose to always allow. It sends what it read only to the model you picked, and nowhere at all if you pick the model on your computer or no model. It has no analytics, no ads and no account. Everything it keeps stays on your computer.

## What Open Idiom reads

- The visible text of the page you started it on, and the names and addresses of links on the same site.
- It never reads password fields or card fields. It also skips anything your rules mark off-limits and any site on your block list.
- Before text leaves the page, patterns your rules name (such as email addresses, phone numbers, card numbers and secrets) are masked.

## What leaves your computer

Only when you ask a question, and only to the place your model choice names:

| Model choice | Sent to | What is sent |
| --- | --- | --- |
| Free allowance | The allowance server shown in the options page | Your question, the page text Open Idiom may read, same-site link names and addresses, your last three questions with their answers, a random install id (once) and the token the server gave back |
| Claude, with your key | api.anthropic.com | The same ask and page text, and your key |
| OpenAI-compatible, with your key | The server address you entered | The same ask and page text, and your key |
| Gemini, with your key | generativelanguage.googleapis.com | The same ask and page text, and your key |
| On this computer | Nowhere | Nothing |
| No model | Nowhere | Nothing |

Each of these services handles what it receives under its own terms. Open Idiom does not send your data to anyone else, does not sell it and does not use it for advertising.

Two Chrome features may send data when you use them: speech recognition, when you ask out loud, may send the sound to Google; and a voice marked "online" sends the spoken line to the company that runs it. You can ask by typing and turn spoken replies off.

## What stays on your computer

- Settings and keys, in Chrome's extension storage. Keys are only ever sent to the host shown beside them, never to a web page, and never written to the trail or a log. They are stored as plain values in your Chrome profile.
- The trail: a record of each ask (what was asked, how much was read and from which page, how many characters went to which host, and each action with the rule that allowed or blocked it). It is kept for 30 days by default. You can turn off keeping the words of each ask, export the trail, or clear it.
- Findings and saved views, until you remove or clear them.

Removing the extension removes all of this.

## Administrators

An organization can set a policy for Open Idiom through Chrome's managed settings. It can block sites, limit which model hosts page text may go to, turn Open Idiom off, and set how long the trail is kept. The options page shows such a policy as locked.

## Contact

To be added before submission.
