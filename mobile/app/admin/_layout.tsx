import { Stack } from 'expo-router';
import { View } from 'react-native';
import { AdminGate } from '../../src/components/admin';
import { AdminConsoleButton } from '../../src/components/admin/console';
import { AdminBell, workspaceScreenOptions } from '../../src/components/AppHeader';
import { PERMISSIONS } from '../../src/features/admin/permissions';

/**
 * The platform console.
 *
 * A stack, like the seller console: an administrator arrives from Profile with
 * a task in mind. Each screen sets its own title.
 *
 * THE GROUP GATE is `ADMIN_PANEL_ACCESS` — what the server puts in front of
 * the whole `/admin` router before any route's own permission is considered.
 * Each screen then applies the specific permission its endpoints need, as the
 * website's router does. Both are courtesies: nothing in this app decides what
 * an account may do, and every request below is authorised again by the API.
 */
export default function AdminLayout() {
  return (
    <>
      {/* The console's own stack draws the header; the app's root stack must not draw a second one above it. */}
      <Stack.Screen options={{ headerShown: false }} />
      <AdminGate permission={PERMISSIONS.ADMIN_PANEL_ACCESS}>
        <Stack
          screenOptions={{
            ...workspaceScreenOptions,
            // The platform's own unread notifications, on every console screen —
            // the website's header bell under `/admin` — and, on every screen but
            // the console's own page, the sheet of the other screens it may open.
            headerRight: () => (
              <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                <AdminConsoleButton />
                <AdminBell />
              </View>
            ),
          }}
        />
      </AdminGate>
    </>
  );
}
