import { pathOfSystemLink, webPathToAppPath } from '../src/lib/webLinks';

/**
 * Every link the system hands the app passes through here before the router
 * sees it. A link written for the WEBSITE is translated to this app's own
 * address for the same screen (`src/lib/webLinks.ts`); every other link is
 * returned exactly as it arrived.
 *
 * It never throws: a link this cannot read is left to the router, which shows
 * the not-found screen for an address it does not know.
 */
export function redirectSystemPath({ path }: { path: string; initial: boolean }): string {
  try {
    const inner = pathOfSystemLink(path);
    if (inner === null) return path;

    const translated = webPathToAppPath(inner);
    return translated === inner ? path : translated;
  } catch {
    return path;
  }
}
