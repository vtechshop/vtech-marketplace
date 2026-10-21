import { Redirect, Stack, useSegments } from 'expo-router';
import { SellerBell, workspaceScreenOptions } from '../../src/components/AppHeader';
import { useMySeller } from '../../src/features/vendor/sellerProfile';

/**
 * The seller console.
 *
 * A stack rather than tabs: a vendor arrives from Profile with a task in mind,
 * and a second tab bar under the customer one would be two rows of navigation
 * competing for the bottom of a phone.
 *
 * No screen is listed here. Every file under `app/vendor/` is a screen of this
 * stack already, and each sets its own title with `<Stack.Screen options>` —
 * so adding one never means editing this file, and a screen this file has not
 * heard of still gets the marketplace's header.
 *
 * ---------------------------------------------------------------------------
 * AN ACCOUNT THAT IS NOT A SELLER IS SENT TO THE APPLICATION
 * ---------------------------------------------------------------------------
 * The website's `SellerRoute`: every seller page asks `GET /vendor/me` first,
 * and an account with no seller profile goes to the page where one is made
 * instead of to a console it has no part in. Without this, such an account
 * opening a seller screen by its address was shown the screen's frame — "Your
 * products", "Add product" — around the server's refusal.
 *
 * This is where the visitor is SENT. It is not what keeps them out: every
 * request those screens make is refused by the server for an account that is
 * not a seller, and that does not depend on this redirect having run. If the
 * question itself fails, the screens are let through to show the server's own
 * answer, as on the website.
 */
export default function VendorLayout() {
  const segments = useSegments();
  const seller = useMySeller();

  const onApplication = (segments as string[])[1] === 'onboarding';
  const isSeller = seller.data ? (seller.data.isSeller ?? Boolean(seller.data.seller)) : null;

  if (isSeller === false && !onApplication) {
    return <Redirect href={'/vendor/onboarding' as never} />;
  }

  return (
    <Stack
      screenOptions={{
        ...workspaceScreenOptions,
        // The seller's own unread notifications, on every seller screen.
        headerRight: () => <SellerBell enabled={isSeller === true} />,
        // Until a screen names itself, the stack's own name rather than a file path.
        title: 'Seller workspace',
      }}
    />
  );
}
