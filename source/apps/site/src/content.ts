/*
 * Text that the build renders into the page. The policy is the one the demo runs under, written in the YAML
 * subset docs/ARCHITECTURE.md describes for parsePolicy: plain keys, inline and block lists, quoted strings.
 */

export const POLICY_YAML = `version: 1
enabled: true
mode: act
may_read: [home, contacts, companies, deals, reports]
never_read: [billing]
off_limits:
  - "[data-private]"
  - "input[type=password]"
redact: [email, card, ssn, secret]
needs_say_so: [change, send, delete]
click_only: [delete, pay, send, share]
spoken_approval: push_to_talk
never: [bulk-email, export-contacts]
model_hosts: [app.northbeam.example]
`;

/** Margin notes, keyed by the policy line they sit beside. */
export const POLICY_NOTES: Record<string, string> = {
  enabled: 'the kill switch',
  never_read: 'never sent to a model',
  redact: 'masked before text leaves the page',
  needs_say_so: 'stops at the card',
  never: 'why the demo said no',
  model_hosts: 'the only place calls go',
};
