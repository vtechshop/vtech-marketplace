import { z } from 'zod';

const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid id');

export const orderIdSchema = z.object({ orderId: objectId });

export const orderInvoiceParamsSchema = z.object({ orderId: objectId, invoiceId: objectId });

/** `?download=1` asks for an attachment; anything else shows the PDF in place. */
export const pdfQuerySchema = z.object({
  download: z.enum(['0', '1']).optional(),
});

export const fileQuerySchema = z.object({
  token: z.string().min(1).max(2048),
  download: z.enum(['0', '1']).optional(),
});
