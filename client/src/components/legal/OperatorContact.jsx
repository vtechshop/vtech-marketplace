import { legal, whatsappUrl } from '@/config/legal';

/**
 * The operator's published details, as the legal pages print them: who runs
 * the marketplace, where, its GST registration, and how to reach support.
 *
 * One block for every page that prints it (Terms, Privacy, Refund, Shipping,
 * Seller Terms), so the pages can never disagree about the address or the
 * number. A detail that is blank in `config/legal.js` is left out, never
 * replaced by a placeholder.
 */
export function OperatorContact() {
  const dialable = legal.supportPhone ? legal.supportPhone.replace(/[^\d+]/g, '') : null;

  return (
    <address
      className="flex flex-col gap-1 text-[0.9375rem] not-italic leading-relaxed text-ink-soft"
      data-testid="operator-contact"
    >
      {legal.entityName && <span className="font-semibold text-ink">{legal.entityName}</span>}
      {legal.address && <span>{legal.address}</span>}
      {legal.gstin && <span>GSTIN: {legal.gstin}</span>}
      {legal.supportEmail && (
        <span>
          Email: <a href={`mailto:${legal.supportEmail}`}>{legal.supportEmail}</a>
        </span>
      )}
      {legal.supportPhone && (
        <span>
          Phone: <a href={`tel:${dialable}`}>{legal.supportPhone}</a>
          {whatsappUrl && (
            <>
              {' '}
              (also on{' '}
              <a href={whatsappUrl} target="_blank" rel="noopener noreferrer">
                WhatsApp
              </a>
              )
            </>
          )}
        </span>
      )}
      {legal.supportHours && <span>Support hours: {legal.supportHours}</span>}
    </address>
  );
}

export default OperatorContact;
