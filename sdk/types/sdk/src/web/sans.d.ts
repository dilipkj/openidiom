/** For font declarations in style sheets. */
export declare const SANS = "'Open Idiom Sans','DM Sans',ui-sans-serif,system-ui,-apple-system,'Segoe UI',Roboto,sans-serif";
/** The few words that are read before anything else, such as what a say-so is about. */
export declare const SERIF = "'Times New Roman',Times,Georgia,serif";
/** Loads the font for the page, once. A page's security policy does not stop it, since nothing is fetched. */
export declare function loadSans(doc: Document): void;
