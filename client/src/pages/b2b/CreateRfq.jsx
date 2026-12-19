import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { PageHeader } from '@/components/ui/PageHeader';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Alert } from '@/components/ui/Alert';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { toMinor } from '@/lib/money';
import { useCreateRfq } from '@/features/b2b/useB2B';
import { WholesaleProductPicker } from '@/features/b2b/WholesaleProductPicker';
import { ContactDetailsNotice, ContactDetailsErrors } from '@/features/b2b/ContactDetailsNotice';
import { LIMITS, checkCity, checkPincode, checkState } from '@/lib/fieldRules';
import { validateForm } from '@/lib/validateForm';

/**
 * Create a request for quotation.
 *
 * THE SUPPLIER IS NEVER CHOSEN HERE
 * ---------------------------------
 * The form collects products — chosen from the wholesale catalogue, never typed
 * as ids — and quantities. The server derives the supplier from the products,
 * and refuses a request that spans two of them. That is why there is no supplier
 * field on this page: adding one would let a request be addressed to a business
 * that never listed the goods. The picker narrows later lines to the supplier of
 * the first, so that refusal is not something a buyer has to run into.
 *
 * PRICES ARE ASPIRATIONS
 * ----------------------
 * `targetUnitPrice` is what the buyer hopes to pay. It is converted to paise
 * once, at this boundary, and nothing in the system charges from it — it opens
 * a negotiation. The page says so, because a field that looks like a price and
 * is not one will otherwise be read as one.
 *
 * MOQ IS NOT ENFORCED ON THIS FORM
 * --------------------------------
 * Asking for less than a supplier's published minimum is a legitimate opening
 * position. The server allows it here and enforces MOQ at order conversion, on
 * the quantity that was actually agreed.
 */

const emptyLine = (productId = '', quantity = '') => ({
  productId,
  sellerId: null,
  quantity,
  targetPrice: '',
  notes: '',
});

export function CreateRfq() {
  useDocumentTitle('New request for quotation');

  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const createRfq = useCreateRfq();

  // `?productId=` still prefills the first line — the product page links here,
  // with `&quantity=` when the buyer already chose one there. Only a whole
  // number above zero is carried over; anything else leaves the box empty.
  const [lines, setLines] = useState(() => {
    const quantity = searchParams.get('quantity') ?? '';
    return [emptyLine(searchParams.get('productId') ?? '', /^[1-9]\d{0,6}$/.test(quantity) ? quantity : '')];
  });
  const [requirements, setRequirements] = useState('');
  const [delivery, setDelivery] = useState({ city: '', state: '', pincode: '' });
  const [fieldErrors, setFieldErrors] = useState({});

  const updateLine = (index, patch) =>
    setLines((current) => current.map((line, i) => (i === index ? { ...line, ...patch } : line)));

  const addLine = () => setLines((current) => [...current, emptyLine()]);

  const removeLine = (index) =>
    setLines((current) => (current.length === 1 ? current : current.filter((_, i) => i !== index)));

  /** The supplier of any OTHER line that already has a product. */
  const supplierFor = (index) =>
    lines.find((line, i) => i !== index && line.productId && line.sellerId)?.sellerId ?? null;

  const submit = async (event) => {
    event.preventDefault();
    if (createRfq.isPending) return;
    setFieldErrors({});

    // Delivery details are optional; whatever is typed must be valid
    // (lib/fieldRules.js, the server's own rules). Keys match the server's.
    const optional = { required: false };
    const deliveryCheck = validateForm({
      'delivery.city': checkCity(delivery.city, { label: 'Delivery city', ...optional }),
      'delivery.state': checkState(delivery.state, optional),
      'delivery.pincode': checkPincode(delivery.pincode, optional),
    });
    if (!deliveryCheck.ok) {
      setFieldErrors(deliveryCheck.errors);
      return;
    }

    const payload = {
      lines: lines
        .filter((line) => line.productId.trim() && line.quantity)
        .map((line) => ({
          productId: line.productId.trim(),
          quantity: Number(line.quantity),
          // Converted to paise ONCE, here. Omitted entirely when blank —
          // an empty target is "no opinion", not "zero".
          ...(toMinor(line.targetPrice) !== null && { targetUnitPrice: toMinor(line.targetPrice) }),
          ...(line.notes.trim() && { notes: line.notes.trim() }),
        })),
      ...(requirements.trim() && { requirements: requirements.trim() }),
      delivery: Object.fromEntries(
        Object.entries(deliveryCheck.values)
          .filter(([, value]) => value)
          .map(([key, value]) => [key.replace('delivery.', ''), value]),
      ),
      submit: true,
    };

    if (payload.lines.length === 0) {
      setFieldErrors({ lines: 'Choose at least one product and enter a quantity' });
      return;
    }

    try {
      const result = await createRfq.mutateAsync(payload);
      navigate(`/b2b/rfqs/${result.rfq.id}`, { replace: true });
    } catch (error) {
      setFieldErrors(error.fieldErrors ?? {});
    }
  };

  return (
    <Container size="form" className="flex flex-col gap-6">
      <PageHeader
        eyebrow="Wholesale"
        title="Request a quotation"
        description="Your request goes to one supplier. Send a separate request for each supplier you want to hear from — they negotiate independently and never see each other."
      >
        <p className="mt-2 text-sm">
          <Link to="/b2b/products">Browse the wholesale catalogue</Link>
        </p>
      </PageHeader>

      {createRfq.isError && (
        <Alert tone="danger">
          {createRfq.error.message}
          <ContactDetailsErrors error={createRfq.error} />
        </Alert>
      )}

      <form onSubmit={submit} className="flex flex-col gap-4">
        <Card>
          <Card.Header
            title="What you need"
            description="Choose products from the wholesale catalogue, and the quantity you want."
          />
          <Card.Body className="flex flex-col gap-4">
            {fieldErrors.lines && <Alert tone="danger">{fieldErrors.lines}</Alert>}
            <ContactDetailsNotice />

            {lines.map((line, index) => (
              // eslint-disable-next-line react/no-array-index-key
              <fieldset key={index} className="flex flex-col gap-3 rounded-xl border border-border-subtle p-4">
                <legend className="px-1 text-xs font-semibold uppercase tracking-[0.08em] text-muted">
                  Item {index + 1}
                </legend>

                <WholesaleProductPicker
                  value={line.productId}
                  sellerId={supplierFor(index)}
                  onSelect={(productId, product) =>
                    updateLine(index, {
                      productId: productId ?? '',
                      sellerId: product?.seller ?? null,
                    })
                  }
                  onResolved={(product) => updateLine(index, { sellerId: product.seller })}
                />

                <div className="grid gap-3 sm:grid-cols-2">
                  <Input
                    label="Quantity"
                    inputMode="numeric"
                    value={line.quantity}
                    onChange={(event) => updateLine(index, { quantity: event.target.value })}
                    required
                  />
                  <Input
                    label="Target unit price"
                    inputMode="decimal"
                    placeholder="e.g. 90.00"
                    value={line.targetPrice}
                    onChange={(event) => updateLine(index, { targetPrice: event.target.value })}
                    hint="Optional. What you hope to pay — it opens the negotiation, it is not a price."
                  />
                </div>

                <Input
                  label="Notes for this item"
                  value={line.notes}
                  onChange={(event) => updateLine(index, { notes: event.target.value })}
                />

                {lines.length > 1 && (
                  <div className="flex justify-end">
                    <Button type="button" variant="ghost" size="sm" onClick={() => removeLine(index)}>
                      Remove item
                    </Button>
                  </div>
                )}
              </fieldset>
            ))}

            <Button type="button" variant="secondary" size="sm" onClick={addLine}>
              Add another item
            </Button>
          </Card.Body>
        </Card>

        <Card>
          <Card.Header title="Requirements and delivery" description="Optional, but suppliers quote better with it." />
          <Card.Body className="flex flex-col gap-3">
            <ContactDetailsNotice />
            <Input
              label="Requirements"
              value={requirements}
              onChange={(event) => setRequirements(event.target.value)}
              hint="Specification, certification, sampling, packaging."
            />
            <div className="grid gap-3 sm:grid-cols-3">
              <Input
                label="Delivery city"
                value={delivery.city}
                maxLength={LIMITS.city.max}
                error={fieldErrors['delivery.city']}
                onChange={(event) => setDelivery({ ...delivery, city: event.target.value })}
              />
              <Input
                label="State"
                value={delivery.state}
                maxLength={LIMITS.state.max}
                error={fieldErrors['delivery.state']}
                onChange={(event) => setDelivery({ ...delivery, state: event.target.value })}
              />
              <Input
                label="PIN code"
                inputMode="numeric"
                maxLength={6}
                value={delivery.pincode}
                error={fieldErrors['delivery.pincode']}
                onChange={(event) => setDelivery({ ...delivery, pincode: event.target.value })}
              />
            </div>
          </Card.Body>
          <Card.Footer className="flex justify-end gap-2">
            <Link to="/b2b">
              <Button type="button" variant="secondary">
                Cancel
              </Button>
            </Link>
            {/* Disabled while in flight: the plain double-click guard. */}
            <Button type="submit" isLoading={createRfq.isPending} disabled={createRfq.isPending}>
              Send request
            </Button>
          </Card.Footer>
        </Card>
      </form>
    </Container>
  );
}

export default CreateRfq;
