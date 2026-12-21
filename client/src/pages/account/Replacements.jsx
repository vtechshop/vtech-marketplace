import { useParams } from 'react-router-dom';
import { ReplacementList } from '@/features/replacements/ReplacementList';
import { ReplacementDetail } from '@/features/replacements/ReplacementDetail';

/**
 * The customer's own replacement requests: the list, and one request.
 * Requests are made from the order's page (/orders/:orderId); customers never
 * change a request's status.
 */
export function CustomerReplacements() {
  return <ReplacementList scope="customer" />;
}

export function CustomerReplacementDetail() {
  const { replacementId } = useParams();
  return <ReplacementDetail scope="customer" id={replacementId} />;
}

export default CustomerReplacements;
