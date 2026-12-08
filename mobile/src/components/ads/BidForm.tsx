import React, { useState } from 'react';
import { View } from 'react-native';
import type { ApiError } from '../../api/client';
import { fromMinor, toMinor } from '../../features/ads/amount';
import { usePlaceAdBid, type VendorAuction } from '../../features/spaces/useSpaces';
import { formatMoney } from '../../lib/money';
import { Alert, Button, Input, spacing } from '../../ui';

/**
 * ==========================================================================
 *  ONE BID
 * ==========================================================================
 *
 * WHAT THIS FORM DECIDES: NOTHING.
 *
 * The reserve, the increment, the bidding window and the seller's standing are
 * all applied by `placeBid` on the server. The form checks one thing before
 * sending — that what was typed is a positive amount at all — and otherwise
 * lets the server refuse, in its own words. A copy of the bidding rules here
 * would be a second implementation to keep in step with the first, and the
 * moment they disagreed a seller would be blocked from a bid the server would
 * have accepted, or encouraged into one it rejects.
 *
 * `minimumNextBid` is DISPLAYED, not computed: it arrives worked out by the
 * same expression the server enforces.
 *
 * RE-BIDDING IS ORDINARY, so the form stays open after a successful bid.
 *
 * THE OUTBID RACE IS REPORTED, NOT HIDDEN. Two sellers can bid in the same
 * instant; the loser gets the server's refusal, and the fresh figures are
 * already on screen because the mutation re-reads the auction on the way past.
 *
 * The amount is typed in rupees and sent as integer paise, the unit every money
 * field on the platform uses. It is never re-sent automatically: a bid is money
 * offered.
 */
export function BidForm({ auction, testID = 'bid' }: { auction: VendorAuction; testID?: string }) {
  const placeBid = usePlaceAdBid();
  const [amount, setAmount] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [placed, setPlaced] = useState<number | null>(null);

  const minimum = auction.minimumNextBid ?? auction.reservePrice ?? null;

  const submit = () => {
    setProblem(null);
    setPlaced(null);

    const minor = toMinor(amount);
    if (minor === null || minor <= 0) {
      setProblem('Enter an amount, for example 2500.00');
      return;
    }

    placeBid.mutate(
      { auctionId: auction.id, amount: minor },
      {
        onSuccess: (result) => {
          setPlaced(result?.bid?.amount ?? minor);
          setAmount('');
        },
        // The server's own words. It knows why, and it says so specifically.
        onError: (error) => setProblem((error as ApiError).message || 'That bid was not accepted.'),
      },
    );
  };

  return (
    <View testID={`${testID}-form`}>
      <Input
        label="Your bid (₹)"
        value={amount}
        onChangeText={(text) => {
          setAmount(text);
          setProblem(null);
        }}
        keyboardType="decimal-pad"
        placeholder={minimum === null ? '0.00' : fromMinor(minimum)}
        error={problem ?? undefined}
        hint={
          minimum === null || minimum <= 0
            ? 'Enter the amount you want to bid.'
            : `Must be at least ${formatMoney(minimum)}.`
        }
        editable={!placeBid.isPending}
        testID={`${testID}-amount`}
      />

      <Button
        title={placeBid.isPending ? 'Placing…' : 'Place bid'}
        onPress={submit}
        loading={placeBid.isPending}
        testID={`${testID}-submit`}
      />

      {placed != null && !problem ? (
        // A gap above, since the button it follows carries no margin of its own.
        <View style={{ marginTop: spacing.md }}>
        <Alert tone="success" testID={`${testID}-placed`}>
          {`Bid of ${formatMoney(placed)} placed. You can bid again if somebody outbids you.`}
        </Alert>
        </View>
      ) : null}
    </View>
  );
}

export default BidForm;
