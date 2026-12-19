import { useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { PageHeader } from '@/components/ui/PageHeader';
import { Button } from '@/components/ui/Button';
import { Input, Select } from '@/components/ui/Input';
import { Alert } from '@/components/ui/Alert';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { useCreateRfq } from '@/features/b2b/useB2B';
import { WholesaleProductPicker } from '@/features/b2b/WholesaleProductPicker';
import { unitLabel } from '@/features/b2b/wholesale';
import { ContactDetailsNotice, ContactDetailsErrors } from '@/features/b2b/ContactDetailsNotice';
import { LIMITS, findCountry, regionsFor } from '@/lib/fieldRules';
import {
  COUNTRY_NAMES,
  MAX_RFQ_LINES,
  QUANTITY_DIGITS,
  checkLineProduct,
  checkQuantity,
  checkTargetPrice,
  deliveryChecks,
  digitsOnly,
  emptyDelivery,
  emptyLine,
  firstInvalid,
  postalLength,
  quantityForProduct,
  recheck,
  supplierOf,
  validateRfq,
} from '@/features/b2b/rfq/rfqForm';

/**
 * Create a request for quotation.
 *
 * ONE SUPPLIER, NEVER CHOSEN HERE
 * -------------------------------
 * The form collects products — chosen from the wholesale catalogue, never typed
 * as ids — and quantities. The server derives the supplier from the products
 * and refuses a request that spans two of them. Once any item has a product,
 * every search on the page (a new item's, or "Change product") is narrowed to
 * that supplier, and the page says a product from another supplier needs a
 * separate request — so that refusal is not something a buyer runs into.
 *
 * WHAT IS REQUIRED
 * ----------------
 * Every item: a product and a whole quantity within the listing's minimum (and
 * maximum) order. Delivery: city, a state from the list, a valid PIN code; the
 * country is India, the only one offered. Target price, item notes and
 * requirements are optional. The rules live in `features/b2b/rfq/rfqForm.js`;
 * a field shows its own message in red, the message goes as soon as the value
 * is right, and Send takes the buyer to the first problem. Nothing invalid is
 * sent. The server checks it all again and names its own refusals the same way.
 *
 * PRICES ARE ASPIRATIONS
 * ----------------------
 * `targetUnitPrice` is what the buyer hopes to pay. It is converted to paise
 * once, at this boundary, and nothing in the system charges from it — it opens
 * a negotiation. The page says so, because a field that looks like a price and
 * is not one will otherwise be read as one.
 */

/** "Minimum order 50 pieces" (and the maximum, when the listing has one). */
function quantityHint(b2b) {
  if (b2b?.moq == null) return undefined;
  const max = b2b.maxOrderQuantity != null ? `, maximum ${b2b.maxOrderQuantity}` : '';
  return `Minimum order ${b2b.moq} ${unitLabel(b2b, b2b.moq)}${max}.`;
}

export function CreateRfq() {
  useDocumentTitle('New request for quotation');

  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const createRfq = useCreateRfq();
  const formRef = useRef(null);

  // `?productId=` still prefills the first item — the product page links here,
  // with `&quantity=` when the buyer already chose one there. Only a whole
  // number above zero is carried over; anything else leaves the box empty.
  const [lines, setLines] = useState(() => {
    const quantity = searchParams.get('quantity') ?? '';
    return [
      emptyLine({
        productId: searchParams.get('productId') ?? '',
        quantity: /^[1-9]\d{0,6}$/.test(quantity) ? quantity : '',
      }),
    ];
  });
  const [requirements, setRequirements] = useState('');
  const [delivery, setDelivery] = useState(emptyDelivery);
  const [fieldErrors, setFieldErrors] = useState({});

  const supplierId = supplierOf(lines);
  const country = findCountry(delivery.country);
  const states = regionsFor(delivery.country);

  /** Shows these errors, and takes the buyer to the first of them. */
  const showErrors = (errors, current = lines) => {
    setFieldErrors(errors);
    const first = firstInvalid(errors, current);
    if (!first) return;
    requestAnimationFrame(() => {
      const element = formRef.current?.querySelector(`[data-field="${first}"]`);
      element?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
      element?.focus?.({ preventScroll: true });
    });
  };

  /** Change one item, and re-check whichever of its fields is showing an error. */
  const updateLine = (index, patch) => {
    const next = lines.map((line, i) => (i === index ? { ...line, ...patch } : line));
    const line = next[index];
    setLines(next);
    setFieldErrors((current) => {
      let updated = current;
      updated = recheck(updated, `lines.${index}.productId`, checkLineProduct(line));
      updated = recheck(
        updated,
        `lines.${index}.quantity`,
        line.productId ? checkQuantity(line.quantity, line.product?.b2b) : null,
      );
      updated = recheck(updated, `lines.${index}.targetUnitPrice`, checkTargetPrice(line.targetPrice));
      if (updated.lines && next.some((entry) => entry.productId)) {
        updated = { ...updated };
        delete updated.lines;
      }
      return updated;
    });
  };

  /**
   * A product chosen for an item — a first choice or a change. The item keeps
   * its target price and notes; a quantity below the new minimum is raised to it.
   */
  const chooseProduct = (index, productId, product) => {
    const line = lines[index];
    updateLine(index, {
      productId: productId ?? '',
      product: product ?? null,
      // Never silently move the request to another supplier: the picker only
      // offers this supplier's products, and the item keeps the supplier it had
      // until another product of the same supplier replaces it.
      sellerId: product?.seller ?? (productId ? line.sellerId : null),
      quantity: product ? quantityForProduct(line.quantity, product.b2b) : line.quantity,
    });
  };

  /** Items are keyed by position on the server; errors on later items move up with them. */
  const reindexErrors = (errors, removed) =>
    Object.fromEntries(
      Object.entries(errors).flatMap(([name, message]) => {
        const match = /^lines\.(\d+)\.(.+)$/.exec(name);
        if (!match) return [[name, message]];
        const index = Number(match[1]);
        if (index === removed) return [];
        return [[index > removed ? `lines.${index - 1}.${match[2]}` : name, message]];
      }),
    );

  const addLine = () => {
    if (lines.length >= MAX_RFQ_LINES) return;
    setLines((current) => [...current, emptyLine()]);
  };

  const removeLine = (index) => {
    if (lines.length === 1) return;
    setLines((current) => current.filter((_, i) => i !== index));
    setFieldErrors((current) => reindexErrors(current, index));
  };

  const setDeliveryField = (name, raw) => {
    const next = { ...delivery };
    if (name === 'pincode') next.pincode = digitsOnly(raw, postalLength(delivery.country));
    else next[name] = raw;
    // A new country clears the state: its list is another country's.
    if (name === 'country' && raw !== delivery.country) {
      next.state = '';
      next.pincode = digitsOnly(next.pincode, postalLength(raw));
    }
    setDelivery(next);
    const checks = deliveryChecks(next);
    setFieldErrors((current) => {
      let updated = current;
      for (const key of ['city', 'state', 'pincode', 'country']) {
        updated = recheck(updated, `delivery.${key}`, checks[`delivery.${key}`]);
      }
      return updated;
    });
  };

  const submit = async (event) => {
    event.preventDefault();
    if (createRfq.isPending) return;

    const { errors, payload } = validateRfq({ lines, requirements, delivery });
    if (!payload) {
      showErrors(errors);
      return;
    }
    setFieldErrors({});

    try {
      const result = await createRfq.mutateAsync(payload);
      navigate(`/b2b/rfqs/${result.rfq.id}`, { replace: true });
    } catch (error) {
      showErrors(error.fieldErrors ?? {});
    }
  };

  const lineError = (index, field) => fieldErrors[`lines.${index}.${field}`];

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

      <form ref={formRef} onSubmit={submit} noValidate className="flex flex-col gap-4">
        <Card>
          <Card.Header
            title="What you need"
            description="Choose products from the wholesale catalogue, and the quantity you want. Every item in a request comes from the same supplier."
          />
          <Card.Body className="flex flex-col gap-4">
            {fieldErrors.lines && (
              <Alert tone="danger">
                <span data-field="lines" tabIndex={-1}>
                  {fieldErrors.lines}
                </span>
              </Alert>
            )}
            <ContactDetailsNotice />

            {lines.map((line, index) => (
              <fieldset
                key={line.key}
                className="flex flex-col gap-3 rounded-xl border border-border-subtle p-4"
                data-testid={`rfq-line-${index}`}
              >
                <legend className="px-1 text-xs font-semibold uppercase tracking-[0.08em] text-muted">
                  Item {index + 1}
                </legend>

                <WholesaleProductPicker
                  value={line.productId}
                  sellerId={supplierId}
                  excludeIds={lines.filter((_, i) => i !== index).map((other) => other.productId).filter(Boolean)}
                  error={lineError(index, 'productId')}
                  fieldName={`lines.${index}.productId`}
                  onSelect={(productId, product) => chooseProduct(index, productId, product)}
                  onResolved={(product) => updateLine(index, { product, sellerId: product.seller })}
                />

                <div className="grid gap-3 sm:grid-cols-2">
                  <Input
                    label="Quantity"
                    inputMode="numeric"
                    value={line.quantity}
                    maxLength={QUANTITY_DIGITS}
                    data-field={`lines.${index}.quantity`}
                    error={lineError(index, 'quantity')}
                    hint={quantityHint(line.product?.b2b)}
                    onChange={(event) =>
                      updateLine(index, { quantity: digitsOnly(event.target.value, QUANTITY_DIGITS) })
                    }
                    required
                  />
                  <Input
                    label="Target unit price"
                    inputMode="decimal"
                    placeholder="e.g. 90.00"
                    value={line.targetPrice}
                    maxLength={16}
                    data-field={`lines.${index}.targetUnitPrice`}
                    error={lineError(index, 'targetUnitPrice')}
                    onChange={(event) => updateLine(index, { targetPrice: event.target.value })}
                    hint="Optional. What you hope to pay — it opens the negotiation, it is not a price."
                  />
                </div>

                <Input
                  label="Notes for this item"
                  value={line.notes}
                  maxLength={1000}
                  data-field={`lines.${index}.notes`}
                  error={lineError(index, 'notes')}
                  hint="Optional."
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

            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={addLine}
              disabled={lines.length >= MAX_RFQ_LINES}
            >
              Add another item
            </Button>
            {supplierId && (
              <p className="text-xs text-muted">
                Further items come from the same supplier. To ask another supplier, send a separate request.
              </p>
            )}
          </Card.Body>
        </Card>

        <Card>
          <Card.Header
            title="Requirements and delivery"
            description="Delivery city, state and PIN code are required. Requirements are optional, but suppliers quote better with them."
          />
          <Card.Body className="flex flex-col gap-3">
            <ContactDetailsNotice />
            <Input
              label="Requirements"
              value={requirements}
              maxLength={4000}
              data-field="requirements"
              error={fieldErrors.requirements}
              onChange={(event) => setRequirements(event.target.value)}
              hint="Optional. Specification, certification, sampling, packaging."
            />
            <div className="grid gap-3 sm:grid-cols-3">
              <Input
                label="Delivery city"
                name="delivery-city"
                autoComplete="address-level2"
                value={delivery.city}
                maxLength={LIMITS.city.max}
                data-field="delivery.city"
                error={fieldErrors['delivery.city']}
                onChange={(event) => setDeliveryField('city', event.target.value)}
                required
              />
              <Select
                label={country?.regionLabel ?? 'State'}
                name="delivery-state"
                autoComplete="address-level1"
                value={delivery.state}
                data-field="delivery.state"
                error={fieldErrors['delivery.state']}
                disabled={!country}
                onChange={(event) => setDeliveryField('state', event.target.value)}
                options={[
                  {
                    value: '',
                    label: country ? `Select ${country.regionLabel.toLowerCase()}` : 'Select a country first',
                  },
                  ...states.map((name) => ({ value: name, label: name })),
                ]}
                required
              />
              <Input
                label={country?.postalLabel ?? 'PIN code'}
                name="delivery-pincode"
                inputMode="numeric"
                autoComplete="postal-code"
                maxLength={postalLength(delivery.country)}
                placeholder={country ? `${country.postalLength} digits` : undefined}
                value={delivery.pincode}
                data-field="delivery.pincode"
                error={fieldErrors['delivery.pincode']}
                onChange={(event) => setDeliveryField('pincode', event.target.value)}
                required
              />
            </div>
            <Select
              label="Country"
              name="delivery-country"
              autoComplete="country-name"
              value={delivery.country}
              data-field="delivery.country"
              error={fieldErrors['delivery.country']}
              onChange={(event) => setDeliveryField('country', event.target.value)}
              options={COUNTRY_NAMES.map((name) => ({ value: name, label: name }))}
              hint={COUNTRY_NAMES.length === 1 ? `We deliver within ${COUNTRY_NAMES[0]} only.` : undefined}
              required
            />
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
