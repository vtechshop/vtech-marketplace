/**
 * The shape of a legal or help page's text.
 *
 * The website writes these pages as markup; here the same words are DATA, so a
 * screen is one renderer over a list rather than a wall of JSX, and the words
 * can be compared with the website's line for line.
 */

/**
 * A stretch of a paragraph: plain words, a term set in bold, or a link.
 *
 * `to` is the WEBSITE's path for the link (`/refund-policy`, `/b2b/orders`).
 * The renderer turns it into this app's route, so the content stays a copy of
 * the web page and never has to know how the app is laid out.
 */
export type Run = string | { b: string } | { link: string; to: string };

/**
 * One block of a section.
 *
 *   p        a paragraph
 *   list     a bulleted list; each item is a paragraph's worth of runs
 *   note     a boxed aside
 *   contact  the operator's details, printed from `config.ts` — never from text:
 *              full      name, address, email and phone
 *              entity    name and address only
 *              channels  email, phone, WhatsApp and support hours, each as a
 *                        tile; a tap opens the mail app, the dialler or WhatsApp
 *   button   a button that opens a link outside the app — the account-deletion
 *            request, written out in the reader's mail app
 */
export type Block =
  | { p: Run[] }
  | { list: Run[][] }
  | { note: Run[] }
  | { contact: 'full' | 'entity' | 'channels' }
  | { button: string; url: string; testID: string };

export interface LegalSection {
  /** The web page's anchor for the same section. Stable once published. */
  id: string;
  title: string;
  blocks: Block[];
}
