/**
 * Tells a link that opens a page from a link that does something: hands over a file or calls an API.
 * Following one of those is an action, so it is offered as a control that
 * waits for a say-so and never as a page.
 *
 * It goes by the address and the markup alone, because asking the server would already be the
 * action. A download behind an address that looks like a page is not recognised: mark that link
 * with the `download` attribute, or with data-openidiom-link="action". A link that signs out stays a
 * page, because the policy's navigation.needs_say_so already stops it by name.
 */
export type LinkAction = 'file' | 'action';
/** What following the link does, or null when it opens a page. data-openidiom-link="page" or "action" on the link settles it. */
export declare function linkAction(el: Element, base?: string): LinkAction | null;
/** The address that tells one page of an app from another. A fragment stays in it only when it names a page. */
export declare function pageUrl(href: string, doc: Document): string;
/** True for a link to a spot on this page, or a bare "#name" on something built as a button or a tab. Neither opens a page. */
export declare function staysHere(el: Element, href: string, doc: Document): boolean;
