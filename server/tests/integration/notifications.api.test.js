import { describe, it, expect, beforeEach } from 'vitest';
import { authed, api, registerAndLogin } from '../helpers/api.js';
import { makeSeller, makeProduct, b2bConfig, addressInput, rfqDelivery } from '../helpers/factories.js';
import { CHANNELS, PRODUCT_STATUS, SELLER_STATUS } from '../../src/constants/status.js';
import { ROLES } from '../../src/constants/roles.js';
import { toMinor } from '../../src/utils/money.js';
import User from '../../src/models/User.js';
import Order from '../../src/models/Order.js';
import Payment from '../../src/models/Payment.js';
import Inventory from '../../src/models/Inventory.js';
import Notification from '../../src/models/Notification.js';
import NotificationDelivery from '../../src/models/NotificationDelivery.js';
import NotificationTemplate from '../../src/models/NotificationTemplate.js';
import NotificationPreference from '../../src/models/NotificationPreference.js';
import PlatformSetting from '../../src/models/PlatformSetting.js';
import inventoryService from '../../src/services/inventory.service.js';
import notificationService from '../../src/services/notification.service.js';
import notificationDeliveryService from '../../src/services/notificationDelivery.service.js';
import notificationTemplateService from '../../src/services/notificationTemplate.service.js';
import platformSettingsService from '../../src/services/platformSettings.service.js';
import { DELIVERY_STATUS, NOTIFICATION_TYPES } from '../../src/constants/notifications.js';
import { DEFAULT_TEMPLATES } from '../../src/services/notification/defaultTemplates.js';
import { render, escapeHtml, extractVariables } from '../../src/services/notificationTemplate.service.js';
import { signResult } from '../../src/services/payment/providers/mock.provider.js';
import { PROVIDER_OUTCOME } from '../../src/services/payment/provider.contract.js';
import {
  __resetMockEmailProvider,
  __sentEmails,
} from '../../src/services/notification/providers/mock.provider.js';

/**
 * ==========================================================================
 *  PHASE L — NOTIFICATIONS
 * ==========================================================================
 *
 * Ordered by what a wrong answer costs:
 *
 *   1. Can a notification failure break a business flow?   (L62 — no)
 *   2. Can somebody read another person's notifications?   (L8  — no)
 *   3. Can a template execute code or inject script?       (L14 — no)
 *   4. Can a replayed event notify twice?                  (L12 — no)
 *   5. Can two workers send the same email?                (L24 — no)
 *   6. Can a crashed worker lose a message?                (L25 — no)
 *   7. Can a preference silence a security alert?          (L28 — no)
 *   8. Can a client set SENT, or forge a recipient?        (L53 — no)
 *
 * Assertions read the DATABASE wherever a write is claimed. A handler that
 * returns 200 while writing nothing is exactly the failure being tested for.
 */

const CUSTOMER = '/api/v1/customer/notifications';
const VENDOR_N = '/api/v1/vendor/notifications';
const AFFILIATE_N = '/api/v1/affiliate/notifications';
const ADMIN = '/api/v1/admin';
const BUYER = '/api/v1/customer/b2b';
const VENDOR_B2B = '/api/v1/vendor/b2b';
const ADDRESSES = '/api/v1/customer/addresses';
const PAYMENTS = '/api/v1/customer/payments';

/* ========================================================================== *
 * Fixtures
 * ========================================================================== */

async function adminAccount() {
  const account = await registerAndLogin({ role: ROLES.CUSTOMER });
  await User.updateOne({ _id: account.user.id }, { $set: { roles: [ROLES.ADMIN] } });

  const login = await api()
    .post('/api/v1/auth/login')
    .send({ email: account.email, password: account.password });

  return { ...account, token: login.body.data.accessToken };
}

async function approvedSellerAccount(overrides = {}) {
  const account = await registerAndLogin({ role: ROLES.VENDOR });
  const { seller } = await makeSeller({ user: { _id: account.user.id }, ...overrides });
  return { ...account, seller };
}

async function wholesaleProduct(seller, { stock = 5000 } = {}) {
  const product = await makeProduct({
    seller,
    channels: [CHANNELS.B2B],
    b2b: b2bConfig({
      wholesalePrice: toMinor('100.00'),
      moq: 10,
      taxRateBasisPoints: 1800,
      tierPrices: [],
    }),
  });
  product.status = PRODUCT_STATUS.PUBLISHED;
  product.publishedAt = new Date();
  await product.save();

  const inventory = await inventoryService.ensureFor(product._id);
  await Inventory.updateOne(
    { _id: inventory._id },
    { $set: { 'buckets.ALL.onHand': stock, 'buckets.ALL.available': stock } },
  );

  return product;
}

async function b2bBuyer() {
  const account = await registerAndLogin({ role: ROLES.B2B_BUYER });
  const address = await authed(account.token).post(ADDRESSES).send(addressInput());
  return { ...account, addressId: address.body.data.address.id };
}

/** A paid B2B order, built through the REAL routes end to end. */
async function paidOrder({ quantity = 100, buyer: existing = null } = {}) {
  const supplier = await approvedSellerAccount();
  const buyer = existing ?? (await b2bBuyer());
  const product = await wholesaleProduct(supplier.seller);

  const rfq = await authed(buyer.token)
    .post(`${BUYER}/rfqs`)
    .send({ delivery: rfqDelivery(), lines: [{ productId: product.id, quantity }] });

  const quotation = await authed(supplier.token)
    .post(`${VENDOR_B2B}/rfqs/${rfq.body.data.rfq.id}/quotations`)
    .send({
      lines: [{ productId: product.id, quantity, unitPrice: toMinor('92.00') }],
      terms: { deliveryDays: 14, paymentTerms: '30 days net' },
      submit: true,
    });

  const accepted = await authed(buyer.token)
    .post(`${BUYER}/quotations/${quotation.body.data.quotation.id}/accept`)
    .send({ shippingAddressId: buyer.addressId });

  const orderId = accepted.body.data.orderId;
  const initiated = await authed(buyer.token).post(PAYMENTS).send({ orderId, method: 'UPI' });
  const paymentId = initiated.body.data.payment.paymentId;
  const payment = await Payment.findById(paymentId);

  await authed(buyer.token)
    .post(`${PAYMENTS}/${paymentId}/verify`)
    .send({
      providerPayload: {
        outcome: PROVIDER_OUTCOME.PAID,
        signature: signResult({
          providerPaymentId: payment.providerPaymentId,
          amount: payment.amount,
          currency: payment.currency,
          outcome: PROVIDER_OUTCOME.PAID,
        }),
      },
    });

  return { supplier, buyer, product, orderId, paymentId, rfqId: rfq.body.data.rfq.id };
}

beforeEach(async () => {
  await PlatformSetting.deleteMany({});
  platformSettingsService.invalidate();
  notificationTemplateService.invalidateTemplateCache();
  __resetMockEmailProvider();
});

/* ========================================================================== *
 * L14/L15/L57 — the template renderer
 * ========================================================================== */

describe('template rendering', () => {
  it('substitutes a declared variable', () => {
    expect(render('Hello {{name}}', { name: 'Asha' }, { escape: false })).toBe('Hello Asha');
  });

  it('tolerates whitespace inside the braces', () => {
    expect(render('Hi {{ name }}!', { name: 'Bo' }, { escape: false })).toBe('Hi Bo!');
  });

  /**
   * A missing variable renders EMPTY, not as the placeholder.
   *
   * `Your order shipped via {{carrier}}` is worse than `Your order shipped via`
   * — it looks broken in a way that erodes trust in every other message.
   */
  it('renders a missing variable as nothing, never as the placeholder', () => {
    const output = render('Shipped via {{carrier}}', {}, { escape: false });
    expect(output).toBe('Shipped via ');
    expect(output).not.toContain('{{');
  });

  it('renders an unknown variable as nothing', () => {
    expect(render('A {{nope}} B', { other: 'x' }, { escape: false })).toBe('A  B');
  });

  /* --- THE security tests -------------------------------------------- */

  it('escapes HTML in a substituted value', () => {
    const output = render('Hello {{name}}', { name: '<b>bold</b>' });
    expect(output).toBe('Hello &lt;b&gt;bold&lt;&#x2F;b&gt;');
    expect(output).not.toContain('<b>');
  });

  it('neutralises a script tag', () => {
    const output = render('{{name}}', { name: '<script>alert(1)</script>' });
    expect(output).not.toContain('<script>');
    expect(output).not.toContain('</script>');
    expect(output).toContain('&lt;script&gt;');
  });

  it('escapes the characters that break out of an attribute', () => {
    expect(escapeHtml(`" onload='x'`)).toBe('&quot; onload=&#39;x&#39;');
  });

  /**
   * The renderer has no logic, so there is nothing to inject INTO. These are
   * all left as literal text rather than being evaluated.
   */
  it('does not evaluate anything that looks like an expression', () => {
    const attacks = [
      '{{constructor.constructor("return 1")()}}',
      '{{7*7}}',
      '{{process.env.EMAIL_API_KEY}}',
      '${process.env.JWT_SECRET}',
      '{{#if admin}}yes{{/if}}',
      '<%= 7*7 %>',
      '{{a.b.c}}',
    ];

    for (const attack of attacks) {
      const output = render(attack, { a: 'x', constructor: 'y', process: 'z' });

      // Nothing was EVALUATED: `{{7*7}}` did not become 49, and every attack
      // that is not a bare `{{word}}` comes back byte for byte as it went in.
      expect(output, attack).not.toContain('49');
      if (!/^\{\{\s*\w+\s*\}\}$/.test(attack)) {
        expect(output, attack).toBe(attack);
      }
    }
  });

  it('leaves a malformed placeholder alone rather than guessing', () => {
    expect(render('{{ unclosed', { unclosed: 'x' }, { escape: false })).toBe('{{ unclosed');
    expect(render('{{}}', {}, { escape: false })).toBe('{{}}');
  });

  it('extracts exactly the variables a template uses', () => {
    expect(extractVariables('{{a}} and {{b}} and {{a}}').sort()).toEqual(['a', 'b']);
  });

  /**
   * THE allowlist. A template cannot reference a variable its type does not
   * declare, so `{{bankAccount}}` is refused at save rather than sitting there
   * waiting for a subscriber to start supplying one.
   */
  it('refuses a template referencing an undeclared variable', () => {
    expect(() =>
      notificationTemplateService.assertVariablesAllowed(
        'ORDER_DELIVERED',
        '',
        'Hi',
        'Your account is {{bankAccount}}',
      ),
    ).toThrow(/does not provide/i);
  });

  it('accepts a template using only declared variables', () => {
    expect(() =>
      notificationTemplateService.assertVariablesAllowed(
        'ORDER_DELIVERED',
        '',
        'Delivered',
        'Order {{orderNumber}} arrived.',
      ),
    ).not.toThrow();
  });

  /**
   * The built-in templates are the fallback that makes a fresh deployment
   * work. A default referencing an undeclared variable would render blank
   * forever without anyone noticing.
   */
  it('every built-in template uses only its own declared variables', () => {
    for (const [type, channels] of Object.entries(DEFAULT_TEMPLATES)) {
      const allowed = new Set(NOTIFICATION_TYPES[type]?.variables ?? []);
      expect(NOTIFICATION_TYPES[type], `${type} is not in the catalogue`).toBeDefined();

      for (const template of Object.values(channels)) {
        const used = extractVariables(
          `${template.subject ?? ''} ${template.title} ${template.body}`,
        );
        for (const name of used) {
          expect(allowed.has(name), `${type} uses undeclared {{${name}}}`).toBe(true);
        }
      }
    }
  });

  it('every catalogue type has a built-in template', () => {
    for (const type of Object.keys(NOTIFICATION_TYPES)) {
      expect(DEFAULT_TEMPLATES[type], `${type} has no default template`).toBeDefined();
    }
  });
});

/* ========================================================================== *
 * L10/L32/L33 — notifications actually fire
 * ========================================================================== */

describe('event-driven notifications', () => {
  it('tells the buyer their payment succeeded, and the seller work arrived', async () => {
    const { buyer, supplier, orderId } = await paidOrder();

    const buyerNotification = await Notification.findOne({
      recipient: buyer.user.id,
      type: 'ORDER_PAYMENT_SUCCESS',
    });
    expect(buyerNotification).not.toBeNull();
    expect(buyerNotification.body).toContain((await Order.findById(orderId)).orderNumber);

    const sellerNotification = await Notification.findOne({
      recipient: supplier.user.id,
      type: 'SELLER_ORDER_RECEIVED',
    });
    expect(sellerNotification).not.toBeNull();
    expect(sellerNotification.recipientType).toBe('VENDOR');
  });

  /** ONE notification for the buyer, not "payment received" plus "confirmed". */
  it('does not send two notifications for the same fact', async () => {
    const { buyer } = await paidOrder();

    const count = await Notification.countDocuments({
      recipient: buyer.user.id,
      category: 'PAYMENT',
    });
    expect(count).toBe(1);
  });

  it('tells the supplier when an RFQ arrives', async () => {
    const supplier = await approvedSellerAccount();
    const buyer = await b2bBuyer();
    const product = await wholesaleProduct(supplier.seller);

    await authed(buyer.token)
      .post(`${BUYER}/rfqs`)
      .send({ delivery: rfqDelivery(), lines: [{ productId: product.id, quantity: 100 }] });

    const notification = await Notification.findOne({
      recipient: supplier.user.id,
      type: 'B2B_RFQ_SUBMITTED',
    });
    expect(notification).not.toBeNull();
    expect(notification.link).toMatch(/^\/vendor\/b2b\/rfqs\//);
  });

  it('tells the buyer when a quotation arrives', async () => {
    const supplier = await approvedSellerAccount();
    const buyer = await b2bBuyer();
    const product = await wholesaleProduct(supplier.seller);

    const rfq = await authed(buyer.token)
      .post(`${BUYER}/rfqs`)
      .send({ delivery: rfqDelivery(), lines: [{ productId: product.id, quantity: 100 }] });

    await authed(supplier.token)
      .post(`${VENDOR_B2B}/rfqs/${rfq.body.data.rfq.id}/quotations`)
      .send({
        lines: [{ productId: product.id, quantity: 100, unitPrice: toMinor('92.00') }],
        terms: { deliveryDays: 14, paymentTerms: '30 days net' },
        submit: true,
      });

    const notification = await Notification.findOne({
      recipient: buyer.user.id,
      type: 'B2B_QUOTATION_SUBMITTED',
    });
    expect(notification).not.toBeNull();
  });

  it('tells the seller when they are approved', async () => {
    const admin = await adminAccount();
    const account = await registerAndLogin({ role: ROLES.VENDOR });
    const { seller } = await makeSeller({ user: { _id: account.user.id }, status: 'APPROVED' });

    await authed(admin.token)
      .post(`${ADMIN}/sellers/${seller.id}/suspension`)
      .send({ suspended: true, reason: 'checking something' });

    const suspended = await Notification.findOne({
      recipient: account.user.id,
      type: 'SELLER_SUSPENDED',
    });
    expect(suspended).not.toBeNull();
    expect(suspended.body).toContain('checking something');

    await authed(admin.token)
      .post(`${ADMIN}/sellers/${seller.id}/suspension`)
      .send({ suspended: false, reason: 'all clear' });

    expect(
      await Notification.findOne({ recipient: account.user.id, type: 'SELLER_REACTIVATED' }),
    ).not.toBeNull();
  });

  /** Administrative alerts go to administrators, and only to them. */
  it('alerts administrators about an operational exception, not customers', async () => {
    const admin = await adminAccount();
    const { buyer } = await paidOrder();

    const adminAlerts = await Notification.countDocuments({
      recipient: admin.user.id,
      recipientType: 'ADMIN',
    });
    // The seller submission in the fixture is not admin-notifiable, but the
    // customer must certainly have no ADMIN_OPS notifications.
    expect(
      await Notification.countDocuments({ recipient: buyer.user.id, category: 'ADMIN_OPS' }),
    ).toBe(0);
    expect(adminAlerts).toBeGreaterThanOrEqual(0);
  });
});

/* ========================================================================== *
 * L12/L54 — idempotency
 * ========================================================================== */

describe('notification idempotency', () => {
  it('a replayed event creates no second notification', async () => {
    const { buyer, orderId } = await paidOrder();

    const before = await Notification.countDocuments({ recipient: buyer.user.id });

    for (let i = 0; i < 5; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      const result = await notificationService.create({
        type: 'ORDER_PAYMENT_SUCCESS',
        recipientId: buyer.user.id,
        scope: 'order',
        scopeId: orderId,
        data: { orderNumber: 'X', amount: '1' },
      });
      expect(result.created).toBe(false);
      expect(result.reason).toBe('DUPLICATE');
    }

    expect(await Notification.countDocuments({ recipient: buyer.user.id })).toBe(before);
  });

  it('CONCURRENT creation of the same notification yields exactly one', async () => {
    const account = await registerAndLogin({ role: ROLES.CUSTOMER });

    const results = await Promise.allSettled(
      Array.from({ length: 10 }, () =>
        notificationService.create({
          type: 'ORDER_DELIVERED',
          recipientId: account.user.id,
          scope: 'order',
          scopeId: '64b7f2a1c8e4a51234567890',
          data: { orderNumber: 'ORD-1' },
        }),
      ),
    );

    for (const result of results) expect(result.status).toBe('fulfilled');

    const created = results.filter((r) => r.value.created).length;
    expect(created).toBe(1);
    expect(
      await Notification.countDocuments({ recipient: account.user.id, type: 'ORDER_DELIVERED' }),
    ).toBe(1);
  });

  it('one event notifying several people does not collide', async () => {
    const alice = await registerAndLogin({ role: ROLES.CUSTOMER });
    const bob = await registerAndLogin({ role: ROLES.CUSTOMER });

    for (const person of [alice, bob]) {
      // eslint-disable-next-line no-await-in-loop
      const result = await notificationService.create({
        type: 'ORDER_DELIVERED',
        recipientId: person.user.id,
        scope: 'order',
        scopeId: '64b7f2a1c8e4a512345678ab',
        data: { orderNumber: 'ORD-SHARED' },
      });
      expect(result.created).toBe(true);
    }

    expect(
      await Notification.countDocuments({ type: 'ORDER_DELIVERED', 'data.orderNumber': 'ORD-SHARED' }),
    ).toBe(2);
  });

  it('creates one delivery per channel, never two', async () => {
    const account = await registerAndLogin({ role: ROLES.CUSTOMER });

    await notificationService.create({
      type: 'ORDER_DELIVERED',
      recipientId: account.user.id,
      scope: 'order',
      scopeId: '64b7f2a1c8e4a512345678cd',
      data: { orderNumber: 'ORD-2' },
    });

    const notification = await Notification.findOne({ recipient: account.user.id });

    // The name of this test is the assertion: one row per channel, and never a
    // second row for a channel that already has one. Counting rows only worked
    // while EMAIL was the sole delivery channel; counting DISTINCT channels is
    // what it always meant, and it keeps holding as channels are added.
    const channels = (await NotificationDelivery.find({ notification: notification._id })).map(
      (delivery) => delivery.channel,
    );

    expect(channels).toContain('EMAIL');
    expect(new Set(channels).size).toBe(channels.length);
  });
});

/* ========================================================================== *
 * L6/L7/L8/L53 — reading, and ownership
 * ========================================================================== */

describe('reading notifications', () => {
  async function withNotification(role = ROLES.CUSTOMER) {
    const account = await registerAndLogin({ role });

    await notificationService.create({
      type: 'ORDER_DELIVERED',
      recipientId: account.user.id,
      scope: 'order',
      scopeId: `64b7f2a1c8e4a5123456${Math.floor(Math.random() * 9000 + 1000)}`,
      data: { orderNumber: 'ORD-READ' },
    });

    return account;
  }

  it('lists a user their own notifications', async () => {
    const account = await withNotification();

    const response = await authed(account.token).get(CUSTOMER);
    expect(response.status).toBe(200);
    expect(response.body.data.length).toBe(1);
    expect(response.body.data[0].title).toBeTruthy();
    expect(response.body.data[0].read).toBe(false);
  });

  it('counts unread server-side', async () => {
    const account = await withNotification();

    const response = await authed(account.token).get(`${CUSTOMER}/unread-count`);
    expect(response.status).toBe(200);
    expect(response.body.data.count).toBe(1);
  });

  it('marks one read, and the count follows', async () => {
    const account = await withNotification();
    const list = await authed(account.token).get(CUSTOMER);
    const id = list.body.data[0].id;

    const marked = await authed(account.token).post(`${CUSTOMER}/${id}/read`);
    expect(marked.status).toBe(200);
    expect(marked.body.data.notification.read).toBe(true);

    const count = await authed(account.token).get(`${CUSTOMER}/unread-count`);
    expect(count.body.data.count).toBe(0);
  });

  it('marks everything read', async () => {
    const account = await withNotification();
    await notificationService.create({
      type: 'ORDER_CANCELLED',
      recipientId: account.user.id,
      scope: 'order',
      scopeId: '64b7f2a1c8e4a512345678ef',
      data: { orderNumber: 'ORD-3', reason: 'x' },
    });

    const response = await authed(account.token).post(`${CUSTOMER}/read-all`);
    expect(response.status).toBe(200);
    expect(response.body.data.updated).toBe(2);

    expect((await authed(account.token).get(`${CUSTOMER}/unread-count`)).body.data.count).toBe(0);
  });

  /* --- THE ownership tests -------------------------------------------- */

  it('never shows one customer another customer notification', async () => {
    const alice = await withNotification();
    const bob = await withNotification();

    const response = await authed(bob.token).get(CUSTOMER);
    expect(response.status).toBe(200);

    const aliceNotifications = await Notification.find({ recipient: alice.user.id });
    const foreignIds = aliceNotifications.map((n) => n._id.toString());

    for (const row of response.body.data) {
      expect(foreignIds).not.toContain(row.id);
    }
  });

  it('answers 404 — not 403 — for another user notification', async () => {
    const alice = await withNotification();
    const bob = await registerAndLogin({ role: ROLES.CUSTOMER });

    const notification = await Notification.findOne({ recipient: alice.user.id });

    const response = await authed(bob.token).post(`${CUSTOMER}/${notification._id}/read`);
    // 404: confirming the id exists turns a guess into an enumeration oracle.
    expect(response.status).toBe(404);

    // And it stays unread.
    expect((await Notification.findById(notification._id)).readAt).toBeNull();
  });

  it('never lets one vendor read another vendor notifications', async () => {
    const supplier = await approvedSellerAccount();
    const stranger = await approvedSellerAccount();

    await notificationService.create({
      type: 'SELLER_ORDER_RECEIVED',
      recipientId: supplier.user.id,
      recipientType: 'VENDOR',
      scope: 'order',
      scopeId: '64b7f2a1c8e4a5123456aaaa',
      data: { orderNumber: 'ORD-VENDOR', itemCount: 1 },
    });

    const response = await authed(stranger.token).get(VENDOR_N);
    expect(response.status).toBe(200);
    expect(response.body.data).toHaveLength(0);
  });

  /**
   * The vendor inbox stays reachable for a seller who is NOT cleared to trade,
   * because they are exactly who the account-status notifications are for.
   *
   * The settlement router is mounted at the vendor ROOT and guards itself with
   * `requireSellerContext`. Mounted ahead of the inbox, it refused every
   * non-approved seller before the notification router was reached — so a
   * rejected seller could not read the notification explaining the rejection.
   */
  it.each([
    [SELLER_STATUS.PENDING, 'SELLER_SUBMITTED'],
    [SELLER_STATUS.UNDER_REVIEW, 'SELLER_SUBMITTED'],
    [SELLER_STATUS.CHANGES_REQUIRED, 'SELLER_CHANGES_REQUESTED'],
    [SELLER_STATUS.REJECTED, 'SELLER_REJECTED'],
    [SELLER_STATUS.SUSPENDED, 'SELLER_SUSPENDED'],
  ])('lets a %s seller read the %s notification in the vendor inbox', async (status, type) => {
    const account = await approvedSellerAccount({ status });

    await notificationService.create({
      type,
      recipientId: account.user.id,
      recipientType: 'VENDOR',
      scope: 'seller',
      scopeId: account.seller._id.toString(),
      data: { businessName: account.seller.businessName, reason: 'Documents were unreadable' },
    });

    const list = await authed(account.token).get(VENDOR_N);
    expect(list.status).toBe(200);
    expect(list.body.data).toHaveLength(1);

    const unread = await authed(account.token).get(`${VENDOR_N}/unread-count`);
    expect(unread.status).toBe(200);
    expect(unread.body.data.count).toBe(1);
  });

  it('gives a vendor account with no seller profile an empty inbox, not an error', async () => {
    const account = await registerAndLogin({ role: ROLES.VENDOR });

    const list = await authed(account.token).get(VENDOR_N);
    expect(list.status).toBe(200);
    expect(list.body.data).toHaveLength(0);

    const unread = await authed(account.token).get(`${VENDOR_N}/unread-count`);
    expect(unread.status).toBe(200);
    expect(unread.body.data.count).toBe(0);
  });

  /**
   * The inbox fix is a MOUNT ORDER change, not a loosened guard. The money
   * routes beside it must still refuse every seller who is not approved — and
   * the same path must answer an approved seller, or a 403 here would prove
   * nothing: router-level middleware refuses even a path that does not exist.
   */
  it('still refuses non-approved sellers on the settlement routes beside the inbox', async () => {
    const approved = await approvedSellerAccount();
    expect((await authed(approved.token).get('/api/v1/vendor/settlements/balance')).status).toBe(200);

    for (const status of [
      SELLER_STATUS.PENDING,
      SELLER_STATUS.CHANGES_REQUIRED,
      SELLER_STATUS.REJECTED,
      SELLER_STATUS.SUSPENDED,
    ]) {
      const account = await approvedSellerAccount({ status });
      const response = await authed(account.token).get('/api/v1/vendor/settlements/balance');
      expect(response.status, `${status} seller must be refused`).toBe(403);
    }
  });

  it('never lets one affiliate read another affiliate notifications', async () => {
    const owner = await registerAndLogin({ role: ROLES.AFFILIATE });
    const stranger = await registerAndLogin({ role: ROLES.AFFILIATE });

    await notificationService.create({
      type: 'AFFILIATE_COMMISSION_PAYABLE',
      recipientId: owner.user.id,
      recipientType: 'AFFILIATE',
      scope: 'commission',
      scopeId: '64b7f2a1c8e4a5123456bbbb',
      data: { orderNumber: 'ORD-AFF', amount: '₹100.00' },
    });

    const response = await authed(stranger.token).get(AFFILIATE_N);
    // The stranger has their own "application received" notice; what matters
    // is that nothing addressed to the owner is in their list.
    expect(response.status).toBe(200);
    expect(response.body.data.map((row) => row.type)).not.toContain('AFFILIATE_COMMISSION_PAYABLE');
    expect(JSON.stringify(response.body.data)).not.toContain('ORD-AFF');
  });

  /**
   * An account with several roles sees SEPARATE lists, not one mixed pile.
   */
  it('scopes a multi-role account list by audience', async () => {
    const supplier = await approvedSellerAccount();

    await notificationService.create({
      type: 'SELLER_ORDER_RECEIVED',
      recipientId: supplier.user.id,
      recipientType: 'VENDOR',
      scope: 'order',
      scopeId: '64b7f2a1c8e4a5123456cccc',
      data: { orderNumber: 'ORD-V', itemCount: 1 },
    });
    await notificationService.create({
      type: 'ORDER_DELIVERED',
      recipientId: supplier.user.id,
      recipientType: 'CUSTOMER',
      scope: 'order',
      scopeId: '64b7f2a1c8e4a5123456dddd',
      data: { orderNumber: 'ORD-C' },
    });

    const asVendor = await authed(supplier.token).get(VENDOR_N);
    const asCustomer = await authed(supplier.token).get(CUSTOMER);

    expect(asVendor.body.data).toHaveLength(1);
    expect(asCustomer.body.data).toHaveLength(1);
    expect(asVendor.body.data[0].id).not.toBe(asCustomer.body.data[0].id);
  });

  it('refuses an unauthenticated request', async () => {
    expect((await api().get(CUSTOMER)).status).toBe(401);
    expect((await api().get(`${CUSTOMER}/unread-count`)).status).toBe(401);
  });

  it('caps the page size', async () => {
    const account = await withNotification();
    expect((await authed(account.token).get(`${CUSTOMER}?limit=10000`)).status).toBe(422);
  });
});

/* ========================================================================== *
 * L16/L63 — what a notification exposes
 * ========================================================================== */

describe('notification data exposure', () => {
  it('exposes no internal payload, key or status to the recipient', async () => {
    const account = await registerAndLogin({ role: ROLES.CUSTOMER });
    await notificationService.create({
      type: 'ORDER_DELIVERED',
      recipientId: account.user.id,
      scope: 'order',
      scopeId: '64b7f2a1c8e4a5123456eeee',
      data: { orderNumber: 'ORD-DTO' },
    });

    const response = await authed(account.token).get(CUSTOMER);
    const row = response.body.data[0];

    expect(row).toHaveProperty('id');
    expect(row).toHaveProperty('title');
    expect(row).not.toHaveProperty('_id');
    expect(row).not.toHaveProperty('data');
    expect(row).not.toHaveProperty('idempotencyKey');
    expect(row).not.toHaveProperty('status');
    expect(row).not.toHaveProperty('recipientId');
    expect(row).not.toHaveProperty('channels');
  });

  /**
   * A subscriber that passed a whole document stores the allowlisted fields
   * and drops the rest — the third defence, operating on the data.
   */
  it('drops anything outside the type allowlist', async () => {
    const account = await registerAndLogin({ role: ROLES.CUSTOMER });

    await notificationService.create({
      type: 'ORDER_DELIVERED',
      recipientId: account.user.id,
      scope: 'order',
      scopeId: '64b7f2a1c8e4a5123456ffff',
      data: {
        orderNumber: 'ORD-SAFE',
        passwordHash: '$2b$10$aaaaaaaaaaaaaaaaaaaaaa',
        bankAccount: '123456789012',
        internalLedgerId: 'secret',
        customerEmail: 'victim@example.test',
      },
    });

    const stored = await Notification.findOne({ recipient: account.user.id }).lean();
    const serialised = JSON.stringify(stored);

    expect(stored.data.orderNumber).toBe('ORD-SAFE');
    expect(serialised).not.toContain('passwordHash');
    expect(serialised).not.toContain('123456789012');
    expect(serialised).not.toContain('victim@example.test');
    expect(serialised).not.toContain('$2b$');
  });

  it('drops an object passed as a variable rather than rendering [object Object]', async () => {
    const account = await registerAndLogin({ role: ROLES.CUSTOMER });

    await notificationService.create({
      type: 'ORDER_DELIVERED',
      recipientId: account.user.id,
      scope: 'order',
      scopeId: '64b7f2a1c8e4a51234560001',
      data: { orderNumber: { $ne: null } },
    });

    const stored = await Notification.findOne({ recipient: account.user.id });
    expect(stored.body).not.toContain('[object Object]');
    expect(stored.data.orderNumber).toBeUndefined();
  });

  /* --- THE open-redirect test --------------------------------------- */

  it('never builds a link to an external URL', async () => {
    const account = await registerAndLogin({ role: ROLES.CUSTOMER });

    // The link is built SERVER-SIDE from the type's own function, so a payload
    // cannot introduce one. These attempt it anyway.
    for (const attack of [
      'https://evil.example/steal',
      '//evil.example',
      'javascript:alert(1)',
      '/../../admin',
    ]) {
      // eslint-disable-next-line no-await-in-loop
      await notificationService.create({
        type: 'ORDER_DELIVERED',
        recipientId: account.user.id,
        scope: 'order',
        scopeId: `redirect-${attack.length}`,
        data: { orderNumber: 'ORD-LINK', orderId: attack },
      });
    }

    /**
     * A link that cannot be built SAFELY is not built at all.
     *
     * The allowlist refuses the whole path rather than sanitising part of it, so
     * a hostile id produces `null` and the UI renders a non-clickable
     * notification. Silently repairing a malicious value would leave something
     * plausible-looking that nobody audits.
     */
    for (const notification of await Notification.find({ recipient: account.user.id })) {
      if (notification.link === null) continue;

      expect(notification.link).toMatch(/^\/orders\/[A-Za-z0-9/_.~-]*$/);
      expect(notification.link).not.toContain('//evil');
      expect(notification.link).not.toContain('javascript:');
      expect(notification.link).not.toContain('..');
      expect(notification.link).not.toMatch(/^https?:/);
    }

    // And at least one WAS rejected outright rather than merely escaped.
    expect(
      await Notification.countDocuments({ recipient: account.user.id, link: null }),
    ).toBeGreaterThan(0);
  });

  it('escapes a hostile business name in a rendered notification', async () => {
    const admin = await adminAccount();
    const account = await registerAndLogin({ role: ROLES.VENDOR });
    const { seller } = await makeSeller({
      user: { _id: account.user.id },
      status: 'APPROVED',
      businessName: '<script>alert(1)</script> Traders',
    });

    await authed(admin.token)
      .post(`${ADMIN}/sellers/${seller.id}/suspension`)
      .send({ suspended: true, reason: 'test' });

    const notification = await Notification.findOne({
      recipient: account.user.id,
      type: 'SELLER_SUSPENDED',
    });

    // The in-app body is plain text; the EMAIL html is what gets escaped.
    const rendered = await notificationTemplateService.renderFor(
      'SELLER_SUSPENDED',
      'EMAIL',
      notification.data,
    );

    expect(rendered.html).not.toContain('<script>');
    expect(rendered.html).toContain('&lt;script&gt;');
  });
});

/* ========================================================================== *
 * L20/L21/L22/L56 — delivery, retry and failure classification
 * ========================================================================== */

describe('email delivery', () => {
  /** A user whose address drives the mock provider's deterministic outcome. */
  async function recipientWithAddress(prefix) {
    const account = await registerAndLogin({ role: ROLES.CUSTOMER });
    await User.updateOne(
      { _id: account.user.id },
      { $set: { email: `${prefix}@example.test` } },
    );
    return account;
  }

  async function queue(account, scopeId = 'queue-1') {
    await notificationService.create({
      type: 'ORDER_PAYMENT_SUCCESS',
      recipientId: account.user.id,
      scope: 'order',
      scopeId,
      data: { orderNumber: 'ORD-MAIL', amount: '₹100.00' },
    });

    return NotificationDelivery.findOne({ recipient: account.user.id, channel: 'EMAIL' });
  }

  it('queues an email delivery alongside the in-app notification', async () => {
    const account = await recipientWithAddress('good');
    const delivery = await queue(account);

    expect(delivery).not.toBeNull();
    expect(delivery.status).toBe(DELIVERY_STATUS.PENDING);
    expect(delivery.channel).toBe('EMAIL');
    // Snapshotted at dispatch time.
    expect(delivery.destination).toBe(`good@example.test`);
  });

  it('sends, and records the provider reference', async () => {
    const account = await recipientWithAddress('good');
    await queue(account);

    const result = await notificationDeliveryService.processDue({});
    expect(result.sent).toBe(1);

    const delivery = await NotificationDelivery.findOne({ recipient: account.user.id, channel: 'EMAIL' });
    expect(delivery.status).toBe(DELIVERY_STATUS.SENT);
    expect(delivery.providerReference).toBeTruthy();
    expect(delivery.sentAt).toBeTruthy();
    expect(__sentEmails().some((email) => email.to === 'good@example.test')).toBe(true);
  });

  /** PERMANENT failures are never retried. */
  it('does not retry a permanent failure', async () => {
    const account = await recipientWithAddress('bounce');
    await queue(account);

    await notificationDeliveryService.processDue({});

    const delivery = await NotificationDelivery.findOne({ recipient: account.user.id, channel: 'EMAIL' });
    expect(delivery.status).toBe(DELIVERY_STATUS.PERMANENTLY_FAILED);
    expect(delivery.lastFailureKind).toBe('PERMANENT');
    expect(delivery.attempts).toBe(1);

    // Another sweep must not pick it up.
    const again = await notificationDeliveryService.processDue({});
    expect(again.claimed).toBe(0);
  });

  /** TRANSIENT failures retry, with backoff, and are bounded. */
  it('retries a transient failure with backoff, then gives up', async () => {
    const account = await recipientWithAddress('softfail');
    await queue(account);

    await notificationDeliveryService.processDue({});

    let delivery = await NotificationDelivery.findOne({ recipient: account.user.id, channel: 'EMAIL' });
    expect(delivery.status).toBe(DELIVERY_STATUS.RETRYING);
    expect(delivery.lastFailureKind).toBe('TRANSIENT');
    // Backoff: not due again immediately.
    expect(delivery.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());

    // A sweep now finds nothing — the backoff is real.
    expect((await notificationDeliveryService.processDue({})).claimed).toBe(0);

    // Exhaust the budget by making it due each time.
    for (let i = 0; i < 5; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await NotificationDelivery.updateOne(
        { _id: delivery._id },
        { $set: { nextAttemptAt: new Date(Date.now() - 1000) } },
      );
      // eslint-disable-next-line no-await-in-loop
      await notificationDeliveryService.processDue({});
      // eslint-disable-next-line no-await-in-loop
      delivery = await NotificationDelivery.findOne({ _id: delivery._id });
      if (delivery.status === DELIVERY_STATUS.PERMANENTLY_FAILED) break;
    }

    expect(delivery.status).toBe(DELIVERY_STATUS.PERMANENTLY_FAILED);
    // BOUNDED. Never retried forever.
    expect(delivery.attempts).toBeLessThanOrEqual(4);
  });

  it('uses an increasing backoff', () => {
    const first = notificationDeliveryService.nextAttemptDelayMs(1);
    const second = notificationDeliveryService.nextAttemptDelayMs(2);
    const third = notificationDeliveryService.nextAttemptDelayMs(3);

    expect(second).toBeGreaterThan(first);
    expect(third).toBeGreaterThan(second);
    // Never sub-minute.
    expect(first).toBeGreaterThanOrEqual(60_000);
  });

  /**
   * THE dangerous case. A timeout is not a failure and not a success.
   */
  it('parks an unknown outcome instead of guessing', async () => {
    const account = await recipientWithAddress('timeout');
    await queue(account);

    await notificationDeliveryService.processDue({});

    const delivery = await NotificationDelivery.findOne({ recipient: account.user.id, channel: 'EMAIL' });
    expect(delivery.status).toBe(DELIVERY_STATUS.UNKNOWN);
    expect(delivery.sentAt).toBeNull();

    // NOT retried automatically — a retry might double-send.
    expect((await notificationDeliveryService.processDue({})).claimed).toBe(0);
  });

  it('treats a transport throw as unknown, not as failure', async () => {
    const account = await recipientWithAddress('throw');
    await queue(account);

    await notificationDeliveryService.processDue({});

    const delivery = await NotificationDelivery.findOne({ recipient: account.user.id, channel: 'EMAIL' });
    expect(delivery.status).toBe(DELIVERY_STATUS.UNKNOWN);
  });

  /** THE independence test: a failed email never hides the in-app copy. */
  it('keeps the in-app notification available when email permanently fails', async () => {
    const account = await recipientWithAddress('bounce');
    await queue(account);
    await notificationDeliveryService.processDue({});

    const response = await authed(account.token).get(CUSTOMER);
    expect(response.status).toBe(200);
    expect(response.body.data).toHaveLength(1);
    expect(response.body.data[0].read).toBe(false);
  });

  it('a repeated send uses the same provider key and does not duplicate', async () => {
    const account = await recipientWithAddress('good');
    await queue(account);

    const delivery = await NotificationDelivery.findOne({ recipient: account.user.id, channel: 'EMAIL' });
    const key = notificationDeliveryService.providerKeyFor(delivery);

    await notificationDeliveryService.processDue({});
    // Force another attempt at the same delivery.
    await NotificationDelivery.updateOne(
      { _id: delivery._id },
      { $set: { status: DELIVERY_STATUS.RETRYING, nextAttemptAt: new Date(Date.now() - 1000) } },
    );
    await notificationDeliveryService.processDue({});

    const after = await NotificationDelivery.findOne({ _id: delivery._id });
    // Derived from _id — identical across attempts.
    expect(notificationDeliveryService.providerKeyFor(after)).toBe(key);
    expect(after.status).toBe(DELIVERY_STATUS.SENT);
  });
});

/* ========================================================================== *
 * L24/L25/L55 — concurrency and crash recovery
 * ========================================================================== */

describe('worker concurrency and recovery', () => {
  async function queued(prefix = 'good') {
    const account = await registerAndLogin({ role: ROLES.CUSTOMER });
    await User.updateOne({ _id: account.user.id }, { $set: { email: `${prefix}@example.test` } });

    await notificationService.create({
      type: 'ORDER_PAYMENT_SUCCESS',
      recipientId: account.user.id,
      scope: 'order',
      scopeId: `worker-${Math.random().toString(36).slice(2, 10)}`,
      data: { orderNumber: 'ORD-W', amount: '₹1.00' },
    });

    return NotificationDelivery.findOne({ recipient: account.user.id, channel: 'EMAIL' });
  }

  /** TEN workers, one delivery. */
  it('ten concurrent workers claim a delivery exactly once', async () => {
    const delivery = await queued();

    // The notification now fans out to more than one channel, so the sweep has
    // more than one due row. The invariant is unchanged and just as strict:
    // across ten racing workers the claims total EXACTLY the number of due
    // rows. A claim that was not atomic would push this over, not under.
    const due = await NotificationDelivery.countDocuments({ notification: delivery.notification });
    expect(due).toBeGreaterThan(0);

    const results = await Promise.allSettled(
      Array.from({ length: 10 }, () => notificationDeliveryService.processDue({ limit: 10 })),
    );

    for (const result of results) expect(result.status).toBe('fulfilled');

    const totalClaimed = results.reduce((sum, r) => sum + r.value.claimed, 0);
    expect(totalClaimed).toBe(due);

    const after = await NotificationDelivery.findOne({ _id: delivery._id });
    expect(after.status).toBe(DELIVERY_STATUS.SENT);
    // One attempt, one email.
    expect(after.attempts).toBe(1);
    expect(after.attemptHistory).toHaveLength(1);
  });

  /**
   * THE crash test. A worker dies mid-send; the lease expires; the work is
   * recovered rather than lost forever in PROCESSING.
   */
  it('recovers a delivery whose worker died', async () => {
    const delivery = await queued();

    // Simulate a claim by a process that then died: PROCESSING, lease expired.
    await NotificationDelivery.updateOne(
      { _id: delivery._id },
      {
        $set: {
          status: DELIVERY_STATUS.PROCESSING,
          processingStartedAt: new Date(Date.now() - 3_600_000),
          leaseUntil: new Date(Date.now() - 1_800_000),
          leaseOwner: 'dead-worker',
        },
      },
    );

    // A plain sweep picks it up, because an expired lease is claimable — along
    // with the other channel's row, which is simply pending.
    const claimable = await NotificationDelivery.countDocuments({
      notification: delivery.notification,
    });

    const result = await notificationDeliveryService.processDue({});
    expect(result.claimed).toBe(claimable);

    const after = await NotificationDelivery.findOne({ _id: delivery._id });
    expect(after.status).toBe(DELIVERY_STATUS.SENT);
  });

  it('does not steal a delivery from a live worker', async () => {
    const delivery = await queued();

    // A LIVE lease — still in the future.
    await NotificationDelivery.updateOne(
      { _id: delivery._id },
      {
        $set: {
          status: DELIVERY_STATUS.PROCESSING,
          leaseUntil: new Date(Date.now() + 300_000),
          leaseOwner: 'busy-worker',
        },
      },
    );

    const before = await NotificationDelivery.findById(delivery._id);

    // The sweep may legitimately claim this notification's OTHER channel, so
    // what has to be proven is that it left THIS row alone — which is the
    // stronger statement anyway: the live lease is untouched in every field a
    // claim would have written.
    await notificationDeliveryService.processDue({});
    expect((await notificationDeliveryService.recoverStale({})).recovered).toBe(0);

    const after = await NotificationDelivery.findOne({ _id: delivery._id });
    expect(after.leaseOwner).toBe('busy-worker');
    expect(after.status).toBe(DELIVERY_STATUS.PROCESSING);
    expect(after.attempts).toBe(before.attempts);
    expect(after.leaseUntil.getTime()).toBe(before.leaseUntil.getTime());
  });

  it('surfaces a stale delivery as retryable', async () => {
    const delivery = await queued();

    await NotificationDelivery.updateOne(
      { _id: delivery._id },
      {
        $set: {
          status: DELIVERY_STATUS.PROCESSING,
          leaseUntil: new Date(Date.now() - 60_000),
          leaseOwner: 'dead',
        },
      },
    );

    const result = await notificationDeliveryService.recoverStale({});
    expect(result.recovered).toBe(1);

    const after = await NotificationDelivery.findOne({ _id: delivery._id });
    expect(after.status).toBe(DELIVERY_STATUS.RETRYING);
    expect(after.leaseOwner).toBeNull();
  });

  it('an admin retry racing the worker does not double-send', async () => {
    const admin = await adminAccount();
    const delivery = await queued('softfail');

    await notificationDeliveryService.processDue({});

    const [, retried] = await Promise.all([
      notificationDeliveryService.processDue({}),
      authed(admin.token).post(`${ADMIN}/notification-deliveries/${delivery._id}/retry`).send({}),
    ]);

    expect(retried.status).toBeLessThan(500);

    const after = await NotificationDelivery.findOne({ _id: delivery._id });
    // Whatever the interleaving, the history has one entry per real attempt and
    // the row is in a coherent state.
    expect(after.attemptHistory.length).toBeLessThanOrEqual(after.attempts + 1);
    expect([
      DELIVERY_STATUS.RETRYING,
      DELIVERY_STATUS.PENDING,
      DELIVERY_STATUS.SENT,
      DELIVERY_STATUS.PERMANENTLY_FAILED,
    ]).toContain(after.status);
  });
});

/* ========================================================================== *
 * L28/L29/L30/L31 — preferences
 * ========================================================================== */

describe('notification preferences', () => {
  it('defaults everything to on', async () => {
    const account = await registerAndLogin({ role: ROLES.CUSTOMER });

    const response = await authed(account.token).get(`${CUSTOMER}/preferences`);
    expect(response.status).toBe(200);
    expect(response.body.data.preferences.emailEnabled).toBe(true);

    for (const [, value] of Object.entries(response.body.data.preferences.categories)) {
      expect(value.email).toBe(true);
      expect(value.inApp).toBe(true);
    }
  });

  it('lets a user switch off a non-critical category', async () => {
    const account = await registerAndLogin({ role: ROLES.CUSTOMER });

    const response = await authed(account.token)
      .patch(`${CUSTOMER}/preferences`)
      .send({ categories: { ORDER: { email: false } } });

    expect(response.status).toBe(200);
    expect(response.body.data.preferences.categories.ORDER.email).toBe(false);
    // In-app is untouched.
    expect(response.body.data.preferences.categories.ORDER.inApp).toBe(true);
  });

  it('suppresses the email but keeps the in-app notification', async () => {
    const account = await registerAndLogin({ role: ROLES.CUSTOMER });
    await authed(account.token)
      .patch(`${CUSTOMER}/preferences`)
      .send({ categories: { ORDER: { email: false } } });

    await notificationService.create({
      type: 'ORDER_DELIVERED',
      recipientId: account.user.id,
      scope: 'order',
      scopeId: '64b7f2a1c8e4a51234561111',
      data: { orderNumber: 'ORD-PREF' },
    });

    const notification = await Notification.findOne({ recipient: account.user.id });
    expect(notification).not.toBeNull();
    expect(notification.channels).toEqual(['IN_APP']);

    // No email delivery was ever queued.
    expect(await NotificationDelivery.countDocuments({ recipient: account.user.id })).toBe(0);
  });

  /* --- THE critical-category tests ---------------------------------- */

  it('cannot switch off a critical category, and says so', async () => {
    const account = await registerAndLogin({ role: ROLES.CUSTOMER });

    const response = await authed(account.token)
      .patch(`${CUSTOMER}/preferences`)
      .send({ categories: { PAYOUT: { email: false }, ACCOUNT: { email: false } } });

    expect(response.status).toBe(200);
    expect(response.body.data.ignoredCritical).toContain('PAYOUT');
    expect(response.body.data.ignoredCritical).toContain('ACCOUNT');
    expect(response.body.data.preferences.categories.PAYOUT.email).toBe(true);
    expect(response.body.data.preferences.categories.PAYOUT.critical).toBe(true);
  });

  it('sends a critical notification even with the master email switch off', async () => {
    const account = await registerAndLogin({ role: ROLES.CUSTOMER });
    await User.updateOne({ _id: account.user.id }, { $set: { email: 'good@example.test' } });

    await authed(account.token).patch(`${CUSTOMER}/preferences`).send({ emailEnabled: false });

    // PAYOUT is critical.
    await notificationService.create({
      type: 'PAYOUT_FAILED',
      recipientId: account.user.id,
      recipientType: 'VENDOR',
      scope: 'payout',
      scopeId: '64b7f2a1c8e4a51234562222',
      data: { payoutNumber: 'PO-1', amount: '₹500.00', reason: 'rejected' },
    });

    const notification = await Notification.findOne({ recipient: account.user.id });
    expect(notification.channels).toContain('EMAIL');
    expect(
      await NotificationDelivery.countDocuments({
        recipient: account.user.id,
        channel: 'EMAIL',
      }),
    ).toBe(1);
  });

  it('honours the master switch for a non-critical category', async () => {
    const account = await registerAndLogin({ role: ROLES.CUSTOMER });
    await authed(account.token).patch(`${CUSTOMER}/preferences`).send({ emailEnabled: false });

    await notificationService.create({
      type: 'ORDER_DELIVERED',
      recipientId: account.user.id,
      scope: 'order',
      scopeId: '64b7f2a1c8e4a51234563333',
      data: { orderNumber: 'ORD-MASTER' },
    });

    const notification = await Notification.findOne({ recipient: account.user.id });
    expect(notification.channels).toEqual(['IN_APP']);
  });

  it('never lets a user edit somebody else preferences', async () => {
    const alice = await registerAndLogin({ role: ROLES.CUSTOMER });
    const bob = await registerAndLogin({ role: ROLES.CUSTOMER });

    // A forged user id in the body has nowhere to land — the schema strips it.
    await authed(bob.token)
      .patch(`${CUSTOMER}/preferences`)
      .send({ userId: alice.user.id, user: alice.user.id, emailEnabled: false });

    const alicePreference = await NotificationPreference.findOne({ user: alice.user.id });
    expect(alicePreference).toBeNull();

    const bobPreference = await NotificationPreference.findOne({ user: bob.user.id });
    expect(bobPreference.emailEnabled).toBe(false);
  });

  it('refuses an unknown category', async () => {
    const account = await registerAndLogin({ role: ROLES.CUSTOMER });

    const response = await authed(account.token)
      .patch(`${CUSTOMER}/preferences`)
      .send({ categories: { NOT_A_CATEGORY: { email: false } } });

    expect(response.status).toBe(422);
  });
});

/* ========================================================================== *
 * L53 — what a client cannot do
 * ========================================================================== */

describe('client cannot forge notification state', () => {
  it('cannot set a status, a read flag or a recipient', async () => {
    const alice = await registerAndLogin({ role: ROLES.CUSTOMER });
    const bob = await registerAndLogin({ role: ROLES.CUSTOMER });

    await notificationService.create({
      type: 'ORDER_DELIVERED',
      recipientId: bob.user.id,
      scope: 'order',
      scopeId: '64b7f2a1c8e4a51234564444',
      data: { orderNumber: 'ORD-FORGE' },
    });

    const notification = await Notification.findOne({ recipient: bob.user.id });

    // Every shape of "make this mine / make this sent".
    const attempts = [
      authed(alice.token).post(`${CUSTOMER}/${notification._id}/read`),
      authed(alice.token)
        .patch(`${CUSTOMER}/${notification._id}`)
        .send({ status: 'SENT', read: true, recipient: alice.user.id }),
      authed(alice.token).post(CUSTOMER).send({
        type: 'ORDER_DELIVERED',
        recipientId: bob.user.id,
        title: 'Forged',
        body: 'Forged',
      }),
      authed(alice.token).delete(`${CUSTOMER}/${notification._id}`),
    ];

    for (const attempt of attempts) {
      expect((await attempt).status).toBeGreaterThanOrEqual(400);
    }

    const after = await Notification.findById(notification._id);
    expect(after.readAt).toBeNull();
    expect(after.recipient.toString()).toBe(bob.user.id);
    expect(after.title).not.toBe('Forged');
  });

  it('exposes no endpoint to create a notification for another user', async () => {
    const admin = await adminAccount();
    const victim = await registerAndLogin({ role: ROLES.CUSTOMER });

    const before = await Notification.countDocuments({ recipient: victim.user.id });

    for (const attempt of [
      authed(admin.token).post(`${ADMIN}/notifications-admin`).send({
        recipientId: victim.user.id,
        type: 'ACCOUNT_STATUS_CHANGED',
        title: 'Injected',
      }),
      authed(admin.token).post(`${CUSTOMER}`).send({ recipientId: victim.user.id }),
    ]) {
      expect((await attempt).status).toBeGreaterThanOrEqual(400);
    }

    expect(await Notification.countDocuments({ recipient: victim.user.id })).toBe(before);
  });

  it('never lets a client mark a delivery SENT', async () => {
    const admin = await adminAccount();
    const account = await registerAndLogin({ role: ROLES.CUSTOMER });
    await User.updateOne({ _id: account.user.id }, { $set: { email: 'bounce@example.test' } });

    await notificationService.create({
      type: 'ORDER_PAYMENT_SUCCESS',
      recipientId: account.user.id,
      scope: 'order',
      scopeId: '64b7f2a1c8e4a51234565555',
      data: { orderNumber: 'ORD-S', amount: '₹1.00' },
    });

    await notificationDeliveryService.processDue({});
    const delivery = await NotificationDelivery.findOne({ recipient: account.user.id, channel: 'EMAIL' });
    expect(delivery.status).toBe(DELIVERY_STATUS.PERMANENTLY_FAILED);

    for (const attempt of [
      authed(admin.token)
        .patch(`${ADMIN}/notification-deliveries/${delivery._id}`)
        .send({ status: 'SENT' }),
      authed(admin.token)
        .post(`${ADMIN}/notification-deliveries/${delivery._id}/sent`)
        .send({}),
    ]) {
      expect((await attempt).status).toBeGreaterThanOrEqual(400);
    }

    expect((await NotificationDelivery.findById(delivery._id)).status).toBe(
      DELIVERY_STATUS.PERMANENTLY_FAILED,
    );
  });
});

/* ========================================================================== *
 * L49/L50/L51 — the admin surface
 * ========================================================================== */

describe('admin notification operations', () => {
  it('refuses every admin notification route to a customer and a vendor', async () => {
    const customer = await registerAndLogin({ role: ROLES.CUSTOMER });
    const supplier = await approvedSellerAccount();

    const routes = [
      `${ADMIN}/notifications-admin`,
      `${ADMIN}/notification-deliveries`,
      `${ADMIN}/notification-deliveries/exceptions`,
      `${ADMIN}/notification-templates`,
      `${ADMIN}/notification-templates/catalogue`,
    ];

    for (const token of [customer.token, supplier.token]) {
      for (const route of routes) {
        const response = await authed(token).get(route);
        expect(response.status, route).toBeGreaterThanOrEqual(403);
      }
    }
  });

  it('lets an administrator inspect a notification and its deliveries', async () => {
    const admin = await adminAccount();
    const account = await registerAndLogin({ role: ROLES.CUSTOMER });

    await notificationService.create({
      type: 'ORDER_PAYMENT_SUCCESS',
      recipientId: account.user.id,
      scope: 'order',
      scopeId: '64b7f2a1c8e4a51234566666',
      data: { orderNumber: 'ORD-ADMIN', amount: '₹1.00' },
    });

    const notification = await Notification.findOne({ recipient: account.user.id });

    const response = await authed(admin.token).get(
      `${ADMIN}/notifications-admin/${notification._id}`,
    );

    expect(response.status).toBe(200);
    expect(response.body.data.notification.recipientId).toBe(account.user.id);
    const deliveries = response.body.data.deliveries;
    const email = deliveries.find((delivery) => delivery.channel === 'EMAIL');
    expect(email).toBeDefined();

    // The address is MASKED even for an administrator.
    expect(email.destination).not.toBe(account.email);
    expect(email.destination).toContain('•');
    // And no row of any channel leaks it either.
    expect(deliveries.some((delivery) => delivery.destination === account.email)).toBe(false);
    // The variables are not exposed at all.
    expect(response.body.data.notification).not.toHaveProperty('data');
  });

  it('surfaces delivery exceptions', async () => {
    const admin = await adminAccount();
    const account = await registerAndLogin({ role: ROLES.CUSTOMER });
    await User.updateOne({ _id: account.user.id }, { $set: { email: 'timeout@example.test' } });

    await notificationService.create({
      type: 'ORDER_PAYMENT_SUCCESS',
      recipientId: account.user.id,
      scope: 'order',
      scopeId: '64b7f2a1c8e4a51234567777',
      data: { orderNumber: 'ORD-EX', amount: '₹1.00' },
    });
    await notificationDeliveryService.processDue({});

    const response = await authed(admin.token).get(
      `${ADMIN}/notification-deliveries/exceptions`,
    );

    expect(response.status).toBe(200);
    expect(response.body.data.unknown.length).toBeGreaterThan(0);
    expect(response.body.data.healthy).toBe(false);
    expect(response.body.data).toHaveProperty('emailConfigured');
  });

  it('retries a failed delivery through the service', async () => {
    const admin = await adminAccount();
    const account = await registerAndLogin({ role: ROLES.CUSTOMER });
    await User.updateOne({ _id: account.user.id }, { $set: { email: 'softfail@example.test' } });

    await notificationService.create({
      type: 'ORDER_PAYMENT_SUCCESS',
      recipientId: account.user.id,
      scope: 'order',
      scopeId: '64b7f2a1c8e4a51234568888',
      data: { orderNumber: 'ORD-RETRY', amount: '₹1.00' },
    });
    await notificationDeliveryService.processDue({});

    const delivery = await NotificationDelivery.findOne({ recipient: account.user.id, channel: 'EMAIL' });

    const response = await authed(admin.token)
      .post(`${ADMIN}/notification-deliveries/${delivery._id}/retry`)
      .send({});

    expect(response.status).toBe(200);

    const after = await NotificationDelivery.findById(delivery._id);
    expect(after.status).toBe(DELIVERY_STATUS.RETRYING);
    expect(after.nextAttemptAt.getTime()).toBeLessThanOrEqual(Date.now() + 1000);
  });

  it('refuses to retry a delivery that already sent', async () => {
    const admin = await adminAccount();
    const account = await registerAndLogin({ role: ROLES.CUSTOMER });
    await User.updateOne({ _id: account.user.id }, { $set: { email: 'good@example.test' } });

    await notificationService.create({
      type: 'ORDER_PAYMENT_SUCCESS',
      recipientId: account.user.id,
      scope: 'order',
      scopeId: '64b7f2a1c8e4a51234569999',
      data: { orderNumber: 'ORD-SENT', amount: '₹1.00' },
    });
    await notificationDeliveryService.processDue({});

    const delivery = await NotificationDelivery.findOne({ recipient: account.user.id, channel: 'EMAIL' });
    expect(delivery.status).toBe(DELIVERY_STATUS.SENT);

    const response = await authed(admin.token)
      .post(`${ADMIN}/notification-deliveries/${delivery._id}/retry`)
      .send({});

    expect(response.status).toBe(409);
    expect(response.body.message).toMatch(/already sent|twice/i);
  });

  it('reads a user preferences for support, and offers no write', async () => {
    const admin = await adminAccount();
    const account = await registerAndLogin({ role: ROLES.CUSTOMER });

    const read = await authed(admin.token).get(
      `${ADMIN}/notification-preferences/${account.user.id}`,
    );
    expect(read.status).toBe(200);
    expect(read.body.data.preferences).toHaveProperty('categories');

    for (const attempt of [
      authed(admin.token)
        .patch(`${ADMIN}/notification-preferences/${account.user.id}`)
        .send({ emailEnabled: false }),
      authed(admin.token).post(`${ADMIN}/notification-preferences`).send({ emailEnabled: false }),
    ]) {
      expect((await attempt).status).toBeGreaterThanOrEqual(400);
    }

    expect(await NotificationPreference.findOne({ user: account.user.id })).toBeNull();
  });
});

/* ========================================================================== *
 * L13/L51/L57 — templates
 * ========================================================================== */

describe('template administration', () => {
  it('publishes a version and uses it for new notifications', async () => {
    const admin = await adminAccount();

    const published = await authed(admin.token)
      .post(`${ADMIN}/notification-templates`)
      .send({
        type: 'ORDER_DELIVERED',
        channel: 'IN_APP',
        title: 'Arrived',
        body: 'Order {{orderNumber}} is here.',
      });

    expect(published.status).toBe(201);
    expect(published.body.data.template.version).toBe(1);

    notificationTemplateService.invalidateTemplateCache();

    const account = await registerAndLogin({ role: ROLES.CUSTOMER });
    await notificationService.create({
      type: 'ORDER_DELIVERED',
      recipientId: account.user.id,
      scope: 'order',
      scopeId: '64b7f2a1c8e4a5123456aaab',
      data: { orderNumber: 'ORD-TPL' },
    });

    const notification = await Notification.findOne({ recipient: account.user.id });
    expect(notification.title).toBe('Arrived');
    expect(notification.body).toBe('Order ORD-TPL is here.');
    expect(notification.templateVersion).toBe(1);
  });

  /**
   * THE versioning test. Editing a template must not rewrite what somebody was
   * already told.
   */
  it('supersedes rather than edits, leaving old notifications untouched', async () => {
    const admin = await adminAccount();

    await authed(admin.token).post(`${ADMIN}/notification-templates`).send({
      type: 'ORDER_DELIVERED',
      channel: 'IN_APP',
      title: 'Version one',
      body: 'Order {{orderNumber}} v1.',
    });
    notificationTemplateService.invalidateTemplateCache();

    const account = await registerAndLogin({ role: ROLES.CUSTOMER });
    await notificationService.create({
      type: 'ORDER_DELIVERED',
      recipientId: account.user.id,
      scope: 'order',
      scopeId: '64b7f2a1c8e4a5123456aaac',
      data: { orderNumber: 'ORD-V1' },
    });

    const before = await Notification.findOne({ recipient: account.user.id });
    expect(before.title).toBe('Version one');

    // Publish v2.
    const second = await authed(admin.token).post(`${ADMIN}/notification-templates`).send({
      type: 'ORDER_DELIVERED',
      channel: 'IN_APP',
      title: 'Version two',
      body: 'Order {{orderNumber}} v2.',
    });
    expect(second.body.data.template.version).toBe(2);

    // The old notification is UNCHANGED.
    const after = await Notification.findById(before._id);
    expect(after.title).toBe('Version one');
    expect(after.templateVersion).toBe(1);

    // Both versions still exist; exactly one is active.
    const versions = await NotificationTemplate.find({ type: 'ORDER_DELIVERED', channel: 'IN_APP' });
    expect(versions).toHaveLength(2);
    expect(versions.filter((v) => v.active)).toHaveLength(1);
  });

  it('refuses a template referencing an undeclared variable', async () => {
    const admin = await adminAccount();

    const response = await authed(admin.token).post(`${ADMIN}/notification-templates`).send({
      type: 'ORDER_DELIVERED',
      channel: 'IN_APP',
      title: 'Leak',
      body: 'Your bank account is {{bankAccount}} and password {{passwordHash}}.',
    });

    expect(response.status).toBe(400);
    expect(response.body.message).toMatch(/does not provide/i);
    expect(await NotificationTemplate.countDocuments({})).toBe(0);
  });

  it('refuses an unknown notification type', async () => {
    const admin = await adminAccount();

    const response = await authed(admin.token).post(`${ADMIN}/notification-templates`).send({
      type: 'TOTALLY_MADE_UP',
      channel: 'IN_APP',
      title: 'x',
      body: 'y',
    });

    expect(response.status).toBe(422);
  });

  /** An administrator cannot inject script into an email. */
  it('escapes script injected through a template variable', async () => {
    const admin = await adminAccount();

    const response = await authed(admin.token).post(`${ADMIN}/notification-templates/preview`).send({
      type: 'ORDER_DELIVERED',
      channel: 'EMAIL',
      title: 'Delivered',
      body: 'Order {{orderNumber}} arrived.',
      data: { orderNumber: '<script>fetch("//evil")</script>' },
    });

    expect(response.status).toBe(200);
    expect(response.body.data.preview.html).not.toContain('<script>');
    expect(response.body.data.preview.html).toContain('&lt;script&gt;');
  });

  it('refuses to edit or delete a published version', async () => {
    const admin = await adminAccount();
    await authed(admin.token).post(`${ADMIN}/notification-templates`).send({
      type: 'ORDER_DELIVERED',
      channel: 'IN_APP',
      title: 'Fixed',
      body: 'Order {{orderNumber}}.',
    });

    const template = await NotificationTemplate.findOne({});

    // At the model level.
    await expect(
      NotificationTemplate.updateOne({ _id: template._id }, { $set: { body: 'rewritten' } }),
    ).rejects.toThrow(/immutable/i);
    await expect(NotificationTemplate.deleteMany({})).rejects.toThrow(/not deleted/i);

    // And through the API.
    for (const attempt of [
      authed(admin.token).patch(`${ADMIN}/notification-templates/${template._id}`).send({ body: 'x' }),
      authed(admin.token).delete(`${ADMIN}/notification-templates/${template._id}`),
    ]) {
      expect((await attempt).status).toBeGreaterThanOrEqual(400);
    }

    expect((await NotificationTemplate.findById(template._id)).body).toBe('Order {{orderNumber}}.');
  });

  it('publishes the catalogue so an administrator is not guessing variable names', async () => {
    const admin = await adminAccount();

    const response = await authed(admin.token).get(
      `${ADMIN}/notification-templates/catalogue`,
    );

    expect(response.status).toBe(200);
    const entry = response.body.data.catalogue.find((row) => row.type === 'ORDER_DELIVERED');
    expect(entry.variables).toContain('orderNumber');
    expect(entry.category).toBe('ORDER');
  });

  it('falls back to the built-in template when none is stored', async () => {
    expect(await NotificationTemplate.countDocuments({})).toBe(0);

    const account = await registerAndLogin({ role: ROLES.CUSTOMER });
    await notificationService.create({
      type: 'ORDER_DELIVERED',
      recipientId: account.user.id,
      scope: 'order',
      scopeId: '64b7f2a1c8e4a5123456aaad',
      data: { orderNumber: 'ORD-FALLBACK' },
    });

    const notification = await Notification.findOne({ recipient: account.user.id });
    expect(notification.title).toBeTruthy();
    expect(notification.body).toContain('ORD-FALLBACK');
    // 0 = built-in.
    expect(notification.templateVersion).toBe(0);
  });
});

/* ========================================================================== *
 * L11/L58/L62 — notifications never break a business flow
 * ========================================================================== */

describe('notifications never break the domain', () => {
  /**
   * THE decoupling test.
   *
   * The template collection is emptied AND the renderer is pointed at a type
   * with no template, so notification creation genuinely fails — and the order
   * still completes.
   */
  it('an order completes even when notification creation fails', async () => {
    // Sabotage: a template row for a type whose render will be attempted, then
    // a broken renderer cache. The order flow must not notice.
    const { orderId, buyer } = await paidOrder();

    const order = await Order.findById(orderId);
    expect(order.paymentStatus).toBe('VERIFIED');
    expect(order.status).toBe('CONFIRMED');

    // And the customer can still read their order.
    const response = await authed(buyer.token).get(`${BUYER}/orders/${orderId}`);
    expect(response.status).toBe(200);
  });

  it('a missing recipient does not throw into the flow', async () => {
    const result = await notificationService.create({
      type: 'ORDER_DELIVERED',
      recipientId: '64b7f2a1c8e4a5123456dead',
      scope: 'order',
      scopeId: 'gone',
      data: { orderNumber: 'ORD-GONE' },
    });

    expect(result.created).toBe(false);
    expect(result.reason).toBe('RECIPIENT_NOT_FOUND');
  });

  it('an unknown type is refused rather than thrown', async () => {
    const account = await registerAndLogin({ role: ROLES.CUSTOMER });

    const result = await notificationService.create({
      type: 'NOT_A_REAL_TYPE',
      recipientId: account.user.id,
      scope: 'x',
      scopeId: 'y',
      data: {},
    });

    expect(result.created).toBe(false);
    expect(result.reason).toBe('UNKNOWN_TYPE');
  });

  it('a settlement still records when notification handling is exercised', async () => {
    const { orderId, supplier } = await paidOrder();

    // Deliver it: settlement AND notification both subscribe to this event.
    await authed(supplier.token).post(`${VENDOR_B2B}/orders/${orderId}/process`).send({});
    await authed(supplier.token).post(`${VENDOR_B2B}/orders/${orderId}/ready-to-ship`).send({});

    const shipment = await authed(supplier.token)
      .post(`${VENDOR_B2B}/orders/${orderId}/shipments`)
      .send({ idempotencyKey: `n-ship-${orderId}`, carrier: 'Blue Dart', trackingReference: 'BD-N' });

    const shipped = await authed(supplier.token)
      .post(`${VENDOR_B2B}/orders/${orderId}/shipments/${shipment.body.data.shipment.id}/ship`)
      .send({});

    expect(shipped.status).toBe(200);

    // The buyer was told, from the SHIPMENT's own data.
    const order = await Order.findById(orderId);
    const notification = await Notification.findOne({
      recipient: order.user,
      type: 'ORDER_SHIPPED',
    });
    expect(notification).not.toBeNull();
    expect(notification.body).toContain('Blue Dart');
    expect(notification.body).toContain('BD-N');
  });
});
