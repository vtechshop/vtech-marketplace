import { describe, it, expect } from 'vitest';
import Address from '../../src/models/Address.js';
import AuditLog from '../../src/models/AuditLog.js';
import * as addressService from '../../src/modules/customer/addresses/address.service.js';
import { makeUser, addressInput } from '../helpers/factories.js';

/**
 * Address book service.
 *
 * The bulk of these specs exist for ONE invariant: a user has at most one
 * default address, never two, and never zero while they still have addresses.
 * Checkout has to preselect exactly one, and cannot be asked to guess.
 */

describe('createAddress', () => {
  it('saves an address for the authenticated user', async () => {
    const user = await makeUser();
    const address = await addressService.createAddress(user._id, addressInput());

    expect(address.recipientName).toBe('Test Recipient');
    expect(address.user.toString()).toBe(user._id.toString());
    expect(address.deletedAt).toBeNull();
  });

  it('makes the FIRST address the default automatically', async () => {
    const user = await makeUser();
    const first = await addressService.createAddress(user._id, addressInput());

    // Asking a customer to tick "default" on their only address is a pointless
    // step, and a checkout with addresses but no default has to guess.
    expect(first.isDefault).toBe(true);
  });

  it('does not make a second address default unless asked', async () => {
    const user = await makeUser();
    await addressService.createAddress(user._id, addressInput());
    const second = await addressService.createAddress(user._id, addressInput({ label: 'Work' }));

    expect(second.isDefault).toBe(false);
  });

  it('demotes the incumbent when a new address is created as default', async () => {
    const user = await makeUser();
    const first = await addressService.createAddress(user._id, addressInput());
    const second = await addressService.createAddress(
      user._id,
      addressInput({ label: 'Work', isDefault: true }),
    );

    expect(second.isDefault).toBe(true);
    expect((await Address.findById(first._id)).isDefault).toBe(false);
    expect(await Address.countDocuments({ user: user._id, isDefault: true })).toBe(1);
  });

  it('caps the address book', async () => {
    const user = await makeUser();
    for (let i = 0; i < addressService.MAX_ADDRESSES; i += 1) {
      await addressService.createAddress(user._id, addressInput({ label: `A${i}` }));
    }

    await expect(addressService.createAddress(user._id, addressInput())).rejects.toThrow(
      /You can save up to/,
    );
  });

  it('writes an audit entry', async () => {
    const user = await makeUser();
    const address = await addressService.createAddress(user._id, addressInput());

    const entries = await AuditLog.find({ resourceType: 'Address', resourceId: address._id });
    expect(entries).toHaveLength(1);
    expect(entries[0].action).toBe('ADDRESS_CREATED');
  });
});

describe('the one-default invariant, under concurrency', () => {
  it('never leaves two defaults when promotions race', async () => {
    const user = await makeUser();
    const created = [];
    for (let i = 0; i < 5; i += 1) {
      created.push(await addressService.createAddress(user._id, addressInput({ label: `A${i}` })));
    }

    // Five tabs all promoting a different address at once. Without the
    // transaction this is exactly where a second default appears.
    const results = await Promise.allSettled(
      created.map((a) => addressService.setDefaultAddress(a._id, user._id)),
    );

    // Some may lose the race and reject; what must NEVER happen is two winners.
    expect(results.some((r) => r.status === 'fulfilled')).toBe(true);
    const defaults = await Address.countDocuments({
      user: user._id,
      isDefault: true,
      deletedAt: null,
    });
    expect(defaults).toBe(1);
  });

  it('never leaves two defaults when creates race', async () => {
    const user = await makeUser();
    await addressService.createAddress(user._id, addressInput());

    await Promise.allSettled(
      Array.from({ length: 5 }, (_, i) =>
        addressService.createAddress(user._id, addressInput({ label: `R${i}`, isDefault: true })),
      ),
    );

    const defaults = await Address.countDocuments({
      user: user._id,
      isDefault: true,
      deletedAt: null,
    });
    expect(defaults).toBe(1);
  });
});

describe('setDefaultAddress', () => {
  it('promotes and demotes atomically', async () => {
    const user = await makeUser();
    const first = await addressService.createAddress(user._id, addressInput());
    const second = await addressService.createAddress(user._id, addressInput({ label: 'Work' }));

    const promoted = await addressService.setDefaultAddress(second._id, user._id);

    expect(promoted.isDefault).toBe(true);
    expect((await Address.findById(first._id)).isDefault).toBe(false);
  });

  it('is a no-op on an address that is already default', async () => {
    const user = await makeUser();
    const only = await addressService.createAddress(user._id, addressInput());

    const again = await addressService.setDefaultAddress(only._id, user._id);
    expect(again.isDefault).toBe(true);
    expect(await Address.countDocuments({ user: user._id, isDefault: true })).toBe(1);
  });
});

describe('updateAddress', () => {
  it('updates fields', async () => {
    const user = await makeUser();
    const address = await addressService.createAddress(user._id, addressInput());

    const updated = await addressService.updateAddress(address._id, user._id, {
      city: 'Coimbatore',
      landmark: 'Near the bus stand',
    });

    expect(updated.city).toBe('Coimbatore');
    expect(updated.landmark).toBe('Near the bus stand');
  });

  it('promotes to default when asked, demoting the incumbent', async () => {
    const user = await makeUser();
    const first = await addressService.createAddress(user._id, addressInput());
    const second = await addressService.createAddress(user._id, addressInput({ label: 'Work' }));

    await addressService.updateAddress(second._id, user._id, { isDefault: true });

    expect((await Address.findById(second._id)).isDefault).toBe(true);
    expect((await Address.findById(first._id)).isDefault).toBe(false);
  });

  it('ignores an attempt to clear the only default', async () => {
    const user = await makeUser();
    const only = await addressService.createAddress(user._id, addressInput());

    // Un-defaulting the only default would leave checkout nothing to preselect.
    // A customer changes their default by promoting another address.
    await addressService.updateAddress(only._id, user._id, { isDefault: false });

    expect((await Address.findById(only._id)).isDefault).toBe(true);
  });

  it('records only the changed fields in the audit trail', async () => {
    const user = await makeUser();
    const address = await addressService.createAddress(user._id, addressInput());
    await addressService.updateAddress(address._id, user._id, { city: 'Madurai' });

    const entry = await AuditLog.findOne({ action: 'ADDRESS_UPDATED', resourceId: address._id });
    expect(entry.before.city).toBe('Chennai');
    expect(entry.after.city).toBe('Madurai');
    expect(entry.after.line1).toBeUndefined();
  });
});

describe('deleteAddress', () => {
  it('soft-deletes rather than removing the row', async () => {
    const user = await makeUser();
    const address = await addressService.createAddress(user._id, addressInput());

    await addressService.deleteAddress(address._id, user._id);

    // The row survives so a historical order can still resolve it (§48)...
    const raw = await Address.findById(address._id);
    expect(raw).not.toBeNull();
    expect(raw.deletedAt).toBeInstanceOf(Date);
    // ...but it is gone as far as the customer is concerned.
    expect(await addressService.listAddresses(user._id)).toHaveLength(0);
  });

  it('promotes a successor when the default is deleted', async () => {
    const user = await makeUser();
    const first = await addressService.createAddress(user._id, addressInput());
    const second = await addressService.createAddress(user._id, addressInput({ label: 'Work' }));

    expect(first.isDefault).toBe(true);
    const result = await addressService.deleteAddress(first._id, user._id);

    expect(result.promotedDefaultId).toBe(second._id.toString());
    expect((await Address.findById(second._id)).isDefault).toBe(true);
  });

  it('leaves no default when the last address is deleted', async () => {
    const user = await makeUser();
    const only = await addressService.createAddress(user._id, addressInput());

    const result = await addressService.deleteAddress(only._id, user._id);

    // Zero defaults is legal; two is not.
    expect(result.promotedDefaultId).toBeNull();
    expect(await addressService.getDefaultAddress(user._id)).toBeNull();
  });

  it('frees the default slot so a later address can take it', async () => {
    const user = await makeUser();
    const first = await addressService.createAddress(user._id, addressInput());
    await addressService.deleteAddress(first._id, user._id);

    // The partial unique index must not still be held by the deleted row.
    const next = await addressService.createAddress(user._id, addressInput({ label: 'New' }));
    expect(next.isDefault).toBe(true);
  });
});

describe('ownership (§33, rule 8)', () => {
  it('one customer cannot read another customer’s address', async () => {
    const a = await makeUser();
    const b = await makeUser();
    const addressOfB = await addressService.createAddress(b._id, addressInput());

    await expect(addressService.getAddress(addressOfB._id, a._id)).rejects.toThrow(/not found/i);
  });

  it('one customer cannot update another customer’s address', async () => {
    const a = await makeUser();
    const b = await makeUser();
    const addressOfB = await addressService.createAddress(b._id, addressInput());

    await expect(
      addressService.updateAddress(addressOfB._id, a._id, { city: 'Hijacked' }),
    ).rejects.toThrow(/not found/i);

    expect((await Address.findById(addressOfB._id)).city).toBe('Chennai');
  });

  it('one customer cannot delete another customer’s address', async () => {
    const a = await makeUser();
    const b = await makeUser();
    const addressOfB = await addressService.createAddress(b._id, addressInput());

    await expect(addressService.deleteAddress(addressOfB._id, a._id)).rejects.toThrow(/not found/i);
    expect((await Address.findById(addressOfB._id)).deletedAt).toBeNull();
  });

  it('answers 404, not 403, so ids cannot be enumerated', async () => {
    const a = await makeUser();
    const b = await makeUser();
    const addressOfB = await addressService.createAddress(b._id, addressInput());

    try {
      await addressService.getAddress(addressOfB._id, a._id);
      throw new Error('should have thrown');
    } catch (error) {
      expect(error.statusCode).toBe(404);
    }
  });

  it('scopes the listing to the owner', async () => {
    const a = await makeUser();
    const b = await makeUser();
    await addressService.createAddress(a._id, addressInput({ label: 'A' }));
    await addressService.createAddress(b._id, addressInput({ label: 'B' }));

    const listed = await addressService.listAddresses(a._id);
    expect(listed).toHaveLength(1);
    expect(listed[0].label).toBe('A');
  });
});

describe('listing order', () => {
  it('puts the default first, then newest', async () => {
    const user = await makeUser();
    const first = await addressService.createAddress(user._id, addressInput({ label: 'One' }));
    await addressService.createAddress(user._id, addressInput({ label: 'Two' }));
    const third = await addressService.createAddress(user._id, addressInput({ label: 'Three' }));

    await addressService.setDefaultAddress(third._id, user._id);

    const listed = await addressService.listAddresses(user._id);
    expect(listed[0].label).toBe('Three');
    expect(listed.map((a) => a.label)).toContain('One');
    expect(first.isDefault).toBe(true); // stale in-memory copy; DB is what counts
  });
});
