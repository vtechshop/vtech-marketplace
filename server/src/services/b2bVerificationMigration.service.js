import BusinessBuyerApplication from '../models/BusinessBuyerApplication.js';
import Order from '../models/Order.js';
import User from '../models/User.js';

/**
 * ==========================================================================
 *  MIGRATION 031 — the plan, and applying it (Phase 3)
 * ==========================================================================
 *
 * `planB2bBuyerMigration` is READ-ONLY: it answers "what would migration 031
 * do right now?" — which accounts, their roles before and after, the unpaid
 * wholesale orders that would stay payable, and anything the owner should look
 * at first. `scripts/b2b-migration-031-dry-run.js` prints it.
 *
 * `applyB2bBuyerMigration` is what the migration runs, and it acts on exactly
 * the plan it computes, so the dry-run and the real run cannot drift apart.
 *
 * Selection: every NON-ADMIN account holding B2B_BUYER with no APPROVED
 * application. Unpaid orders: B2B, PENDING or PAYMENT_PENDING, made from a
 * quotation, created up to the moment of the plan (owner's decision 1).
 *
 * REPEAT RUNS are safe: an account moved once no longer holds B2B_BUYER and is
 * not selected again; an application already marked legacy keeps its first
 * migration date, keeps the orders it recorded, and adds only new ones. That is
 * also how an account that became a business buyer AFTER an earlier run (the
 * switch still OFF) is picked up: run it again right before switching ON.
 */

const ROLE = 'B2B_BUYER';
const OPEN = ['DRAFT', 'PENDING', 'CHANGES_REQUESTED'];
const UNPAID = ['PENDING', 'PAYMENT_PENDING'];

/** `asha@example.com` → `a***@example.com`: enough to recognise, not to copy. */
export function maskEmail(email) {
  if (typeof email !== 'string' || !email.includes('@')) return null;
  const [local, domain] = email.split('@');
  return `${local.slice(0, 1)}***@${domain}`;
}

function rolesAfter(roles) {
  const next = roles.filter((role) => role !== ROLE);
  if (!next.includes('CUSTOMER')) next.push('CUSTOMER');
  return next;
}

/**
 * What migration 031 would do now. Writes nothing.
 *
 * `includeOrderIds` is for the migration itself; the printed report lists the
 * orders by number.
 */
export async function planB2bBuyerMigration({ now = new Date() } = {}) {
  const approved = await BusinessBuyerApplication.distinct('user', { status: 'APPROVED' });

  const users = await User.find(
    // Holds B2B_BUYER, and no element of roles is ADMIN.
    { _id: { $nin: approved }, roles: { $all: [ROLE], $ne: 'ADMIN' } },
    { _id: 1, email: 1, roles: 1, createdAt: 1 },
  )
    .sort({ createdAt: 1, _id: 1 })
    .lean();

  const accounts = [];
  const warnings = [];
  let unpaidOrderCount = 0;
  let unpaidOrderAmount = 0;
  let notPayableCount = 0;

  for (const user of users) {
    const unpaid = await Order.find(
      {
        user: user._id,
        channel: 'B2B',
        status: { $in: UNPAID },
        'b2b.quotation': { $ne: null },
        createdAt: { $lte: now },
      },
      { _id: 1, orderNumber: 1, status: 1, 'totals.grandTotal': 1, createdAt: 1 },
    )
      .sort({ createdAt: 1 })
      .lean();

    // Unpaid wholesale orders NOT made from a quotation would not be recorded,
    // so they could not be paid once verification is switched on.
    const notPayable = await Order.countDocuments({
      user: user._id,
      channel: 'B2B',
      status: { $in: UNPAID },
      'b2b.quotation': null,
    });

    const open = await BusinessBuyerApplication.findOne({ user: user._id, status: { $in: OPEN } })
      .sort({ createdAt: -1 })
      .lean();

    unpaidOrderCount += unpaid.length;
    unpaidOrderAmount += unpaid.reduce((sum, order) => sum + (order.totals?.grandTotal ?? 0), 0);
    notPayableCount += notPayable;

    accounts.push({
      userId: String(user._id),
      email: maskEmail(user.email),
      joinedAt: user.createdAt ?? null,
      rolesBefore: user.roles,
      rolesAfter: rolesAfter(user.roles),
      application: open
        ? {
            action: 'MARK_LEGACY',
            id: String(open._id),
            status: open.status,
            alreadyMigrated: Boolean(open.legacy?.migratedAt),
          }
        : { action: 'CREATE_DRAFT', id: null, status: null, alreadyMigrated: false },
      unpaidOrders: unpaid.map((order) => ({
        id: String(order._id),
        orderNumber: order.orderNumber,
        status: order.status,
        grandTotal: order.totals?.grandTotal ?? 0,
        createdAt: order.createdAt,
      })),
      unpaidOrdersNotRecorded: notPayable,
    });
  }

  if (notPayableCount > 0) {
    warnings.push(
      `${notPayableCount} unpaid wholesale order(s) were not made from a quotation and would NOT stay payable once verification is ON.`,
    );
  }
  const adminsWithRole = await User.countDocuments({ roles: { $all: [ROLE, 'ADMIN'] } });
  if (adminsWithRole > 0) {
    warnings.push(
      `${adminsWithRole} administrator account(s) hold B2B_BUYER and are skipped (left unchanged).`,
    );
  }
  const rerun = accounts.filter((account) => account.application.alreadyMigrated).length;
  if (rerun > 0) {
    warnings.push(
      `${rerun} account(s) were already moved by an earlier run and hold B2B_BUYER again.`,
    );
  }

  return {
    generatedAt: now,
    writesNothing: true,
    summary: {
      accountsToMove: accounts.length,
      draftsToCreate: accounts.filter((account) => account.application.action === 'CREATE_DRAFT')
        .length,
      openApplicationsToMark: accounts.filter(
        (account) => account.application.action === 'MARK_LEGACY',
      ).length,
      unpaidOrdersToKeepPayable: unpaidOrderCount,
      unpaidOrdersAmount: unpaidOrderAmount,
      unpaidOrdersNotRecorded: notPayableCount,
      approvedBuyersKept: approved.length,
      administratorsSkipped: adminsWithRole,
    },
    accounts,
    warnings,
  };
}

/**
 * Migration 031 itself: acts on the plan computed at `now`. Changes only
 * applications and the B2B_BUYER/CUSTOMER roles — never orders, payments,
 * quotations, RFQs, conversations, disputes or documents. Nothing is deleted.
 */
export async function applyB2bBuyerMigration({ now = new Date(), logger } = {}) {
  const plan = await planB2bBuyerMigration({ now });

  for (const account of plan.accounts) {
    const orderIds = account.unpaidOrders.map((order) => order.id);

    let application = account.application.id
      ? await BusinessBuyerApplication.findById(account.application.id)
      : null;

    if (!application) {
      application = new BusinessBuyerApplication({
        user: account.userId,
        status: 'DRAFT',
        source: 'MIGRATION',
        statusHistory: [
          {
            status: 'DRAFT',
            at: now,
            by: null,
            note: 'Existing business buyer moved to verification',
          },
        ],
      });
    }

    application.legacy = {
      migratedAt: application.legacy?.migratedAt ?? now,
      payableOrders: [
        ...new Set([...(application.legacy?.payableOrders ?? []).map(String), ...orderIds]),
      ],
      noticeStatus: application.legacy?.noticeStatus === 'SENT' ? 'SENT' : 'PREPARED',
      noticeSentAt: application.legacy?.noticeSentAt ?? null,
    };
    await application.save();

    // Two updates: MongoDB refuses $pull and $addToSet on the same field at once.
    await User.updateOne({ _id: account.userId }, { $pull: { roles: ROLE } });
    await User.updateOne({ _id: account.userId }, { $addToSet: { roles: 'CUSTOMER' } });
  }

  logger?.info?.('Existing business buyers moved to verification', {
    accounts: plan.summary.accountsToMove,
    draftsCreated: plan.summary.draftsToCreate,
    openApplicationsMarked: plan.summary.openApplicationsToMark,
    payableOrdersRecorded: plan.summary.unpaidOrdersToKeepPayable,
    keptApproved: plan.summary.approvedBuyersKept,
  });

  return plan.summary;
}

export default { planB2bBuyerMigration, applyB2bBuyerMigration, maskEmail };
