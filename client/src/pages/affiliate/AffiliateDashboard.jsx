import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Badge } from '@/components/ui/Badge';
import { Alert } from '@/components/ui/Alert';
import { EmptyState } from '@/components/feedback/EmptyState';
import { PageLoader } from '@/components/feedback/PageLoader';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { useAuth } from '@/features/auth/useAuth';
import { PERMISSIONS } from '@/constants/roles';
import { formatMoney } from '@/lib/money';
import { useAffiliateProfile, useAffiliateDashboard } from '@/features/affiliate/useAffiliate';
import {
  affiliateLabel,
  affiliateTone,
  commissionLabel,
  commissionTone,
  referralLabel,
  referralTone,
  formatRateBasisPoints,
} from '@/features/affiliate/commissionDisplay';

/**
 * The affiliate's home.
 *
 * ONE PAGE, EVERY STATE
 * ---------------------
 * No application, awaiting approval, approved, suspended, rejected and closed.
 * `GET /me` answers for all of them in one call — `isRegistered: false` rather
 * than a 404 — so the page never has to treat an error as a state.
 *
 * NOBODY JOINS FROM HERE. The one place to apply is the Create Account page,
 * so an account without an application is told it has none, and nothing more.
 *
 * Only an APPROVED affiliate holds the role, the link and the earnings. A
 * SUSPENDED one keeps read-only access to what they earned and were paid.
 *
 * WHAT THE EARNINGS BREAKDOWN IS FOR
 * ----------------------------------
 * "Awaiting delivery", "Approved", "Cleared" are not decoration: they are the
 * difference between money an affiliate has earned and money they can be paid.
 * Showing a single total would be friendlier and would produce a support
 * conversation every time a return moved the number.
 */
export function AffiliateDashboard() {
  useDocumentTitle('Affiliate');

  const profileQuery = useAffiliateProfile();
  const { hasPermission } = useAuth();
  const isRegistered = profileQuery.data?.isRegistered ?? false;
  const status = profileQuery.data?.affiliate?.status;
  const isActive = status === 'ACTIVE';
  // The two standings that hold the role, and so can read earnings.
  const hasEarnings = status === 'ACTIVE' || status === 'SUSPENDED';

  // Only fetch the dashboard for someone who can actually read it. Firing it
  // for an applicant would be a 403 on every visit.
  const dashboardQuery = useAffiliateDashboard({ enabled: isRegistered && hasEarnings });

  if (profileQuery.isPending) return <PageLoader label="Loading…" />;

  if (profileQuery.isError) {
    return (
      <Container className="py-10">
        <Alert tone="danger" title="Could not load the affiliate programme">
          <p>{profileQuery.error.message}</p>
          <Button variant="secondary" size="sm" className="mt-2" onClick={() => profileQuery.refetch()}>
            Try again
          </Button>
        </Alert>
      </Container>
    );
  }

  if (!isRegistered) return <NoAffiliateAccount />;

  const profile = profileQuery.data.affiliate;

  return (
    <Container className="flex flex-col gap-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">Affiliate</h1>
            <Badge tone={affiliateTone(profile.status)}>{affiliateLabel(profile.status)}</Badge>
          </div>
          <p className="mt-1 text-sm text-muted">{profile.displayName}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link to="/affiliate/commissions">
            <Button variant="secondary">All commissions</Button>
          </Link>
          {/*
            THE PAYOUTS PAGE HAD NO WAY IN.
            ------------------------------
            The route existed and the API behind it existed, so the only thing
            missing was this link - an affiliate could see what they had earned
            and had nowhere to go to be paid it.

            Gated on PAYOUT_READ_OWN, the permission `GET /affiliate/payouts`
            itself requires, rather than on the affiliate's status. Whether a
            payout may actually be REQUESTED is the server's rule (an ACTIVE
            profile and a payable destination, in payout.service.js
            `assertPayable`), and restating it here would be the same business
            rule kept in two places, free to drift. A suspended affiliate can
            still read the history of what they were already paid.
          */}
          {hasPermission(PERMISSIONS.PAYOUT_READ_OWN) && (
            <Link to="/affiliate/payouts">
              <Button variant="secondary">Payouts</Button>
            </Link>
          )}
        </div>
      </header>

      {profile.status === 'PENDING' && (
        <Alert tone="warning" title="Your application is being reviewed">
          <p>
            We will email you when it has been reviewed. Your referral link and earnings appear here
            once you are approved.
          </p>
        </Alert>
      )}

      {profile.status === 'REJECTED' && (
        <Alert tone="danger" title="Your application was not approved">
          <p>{profile.rejectionReason ?? 'Contact support for details.'}</p>
        </Alert>
      )}

      {profile.status === 'CLOSED' && (
        <Alert tone="info" title="This affiliate account is closed">
          <p>No new referrals or commissions are recorded. Contact support with any questions.</p>
        </Alert>
      )}

      {profile.status === 'SUSPENDED' && (
        <Alert tone="danger" title="Your account is suspended">
          <p>
            {profile.suspensionReason ?? 'Contact support for details.'} New referrals and
            commissions are not being recorded, and changes are paused. Your earnings and payout
            history remain available to view.
          </p>
        </Alert>
      )}

      {isActive && <ReferralCard profile={profile} />}

      {hasEarnings && dashboardQuery.isPending && <PageLoader label="Loading your earnings…" />}

      {hasEarnings && dashboardQuery.isError && (
        <Alert tone="danger" title="Could not load your earnings">
          <p>{dashboardQuery.error.message}</p>
        </Alert>
      )}

      {hasEarnings && dashboardQuery.data && <Earnings data={dashboardQuery.data} />}
    </Container>
  );
}

/* -------------------------------------------------------------------------- *
 * No application
 * -------------------------------------------------------------------------- */

/**
 * Deliberately not a form, and not an invitation: applying is done on the
 * Create Account page only.
 */
function NoAffiliateAccount() {
  return (
    <Container size="narrow" className="py-10">
      <EmptyState
        title="No affiliate account"
        description="This account has no affiliate application."
        action={
          <Link to="/">
            <Button variant="secondary">Back to shopping</Button>
          </Link>
        }
      />
    </Container>
  );
}

/* -------------------------------------------------------------------------- *
 * Referral link
 * -------------------------------------------------------------------------- */

/** Shown to an ACTIVE affiliate only; nobody else has a link to share. */
function ReferralCard({ profile }) {
  const [copied, setCopied] = useState(false);
  const shareable = profile.referralUrl ?? profile.referralCode;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(shareable);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard access can be refused; the code is on screen either way.
      setCopied(false);
    }
  };

  return (
    <Card>
      <Card.Header
        title="Your referral link"
        description="Anyone who follows this and signs in is attributed to you."
      />
      <Card.Body className="flex flex-col gap-3">
        <div className="flex flex-wrap items-end gap-2">
          <Input
            label="Referral code"
            value={profile.referralCode}
            readOnly
            containerClassName="w-44"
            className="font-mono tracking-widest"
          />
          {profile.referralUrl && (
            <Input
              label="Link"
              value={profile.referralUrl}
              readOnly
              containerClassName="min-w-64 flex-1"
              className="font-mono text-xs"
            />
          )}
          <Button variant="secondary" onClick={copy}>
            {copied ? 'Copied' : 'Copy'}
          </Button>
        </div>

        {!profile.referralUrl && (
          <p className="text-xs text-muted">
            No public link is configured yet. Share the code — it works on its own.
          </p>
        )}

        <p className="text-xs text-muted">
          {profile.clickCount} {profile.clickCount === 1 ? 'visit' : 'visits'} ·{' '}
          {profile.stats.referrals} referred ·{' '}
          {profile.stats.conversions} converted
          {profile.codeLocked && ' · this code is now in circulation and cannot be changed'}
        </p>
      </Card.Body>
    </Card>
  );
}

/* -------------------------------------------------------------------------- *
 * Earnings
 * -------------------------------------------------------------------------- */

function Earnings({ data }) {
  const { affiliate, effectiveRateBasisPoints, holdDays, attributionWindowDays } = data;
  const { stats } = affiliate;

  return (
    <>
      <Card>
        <Card.Header
          title="Earnings"
          description={`${formatRateBasisPoints(effectiveRateBasisPoints)} of the goods value on eligible orders.`}
        />
        <Card.Body>
          <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Stat
              label="Awaiting delivery"
              value={stats.pendingAmount}
              note="Confirmed once the goods arrive"
            />
            <Stat
              label="Approved"
              value={stats.approvedAmount}
              note={`Clears ${holdDays} days after delivery`}
            />
            <Stat label="Cleared" value={stats.payableAmount} note="Ready to be paid" emphasis />
            <Stat label="Paid" value={stats.paidAmount} note="Settled" />
          </dl>

          {stats.reversedAmount > 0 && (
            <p className="mt-4 border-t border-border-subtle pt-3 text-sm text-muted">
              {formatMoney(stats.reversedAmount)} was reversed from cancelled or refunded orders.
            </p>
          )}

          <p className="mt-3 text-xs text-muted">
            A referral keeps tracking for {attributionWindowDays} days, and a newer link replaces an
            older one. Commission is calculated on the goods value — not tax or delivery.
          </p>
        </Card.Body>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <Card.Header title="Recent referrals" />
          <Card.Body className="flex flex-col gap-2">
            {data.recentReferrals.length === 0 ? (
              <EmptyState
                title="No referrals yet"
                description="Share your link and they will appear here."
              />
            ) : (
              data.recentReferrals.map((referral) => (
                <div
                  key={referral.id}
                  className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle pb-2 last:border-0"
                >
                  <div className="min-w-0">
                    <p className="text-sm text-ink">Customer …{referral.customerRef}</p>
                    <p className="text-xs text-muted">
                      {new Date(referral.attributedAt).toLocaleDateString()}
                      {referral.source ? ` · ${referral.source}` : ''}
                    </p>
                  </div>
                  <Badge tone={referralTone(referral.status)}>
                    {referralLabel(referral.status)}
                  </Badge>
                </div>
              ))
            )}
          </Card.Body>
        </Card>

        <Card>
          <Card.Header title="Recent commissions" />
          <Card.Body className="flex flex-col gap-2">
            {data.recentCommissions.length === 0 ? (
              <EmptyState
                title="Nothing earned yet"
                description="A commission appears when a referred order is paid for."
              />
            ) : (
              data.recentCommissions.map((commission) => (
                <Link
                  key={commission.id}
                  to={`/affiliate/commissions/${commission.id}`}
                  className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle pb-2 no-underline last:border-0"
                >
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-ink">{commission.orderNumber}</p>
                    <p className="text-xs text-muted">
                      {new Date(commission.createdAt).toLocaleDateString()}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="tabular-nums text-sm font-semibold text-ink">
                      {formatMoney(commission.netAmount)}
                    </span>
                    <Badge tone={commissionTone(commission.status)}>
                      {commissionLabel(commission.status)}
                    </Badge>
                  </div>
                </Link>
              ))
            )}
          </Card.Body>
        </Card>
      </div>
    </>
  );
}

function Stat({ label, value, note, emphasis }) {
  return (
    <div>
      <dt className="text-xs font-semibold uppercase tracking-[0.08em] text-muted">{label}</dt>
      <dd
        className={`mt-0.5 tabular-nums ${
          emphasis ? 'font-display text-[1.75rem] font-semibold tracking-tight tabular-nums text-ink' : 'font-display text-xl font-semibold text-ink'
        }`}
      >
        {formatMoney(value)}
      </dd>
      {note && <p className="mt-0.5 text-xs text-muted">{note}</p>}
    </div>
  );
}

export default AffiliateDashboard;
