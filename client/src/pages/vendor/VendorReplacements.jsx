import { useParams } from 'react-router-dom';
import { ReplacementList } from '@/features/replacements/ReplacementList';
import { ReplacementDetail } from '@/features/replacements/ReplacementDetail';

/**
 * The seller's replacement desk. The API shows a seller only the requests on
 * their own order lines (anything else is a 404), and the actions offered are
 * the server's `allowedTransitions` for the seller.
 */
export function VendorReplacements() {
  return <ReplacementList scope="vendor" />;
}

export function VendorReplacementDetail() {
  const { replacementId } = useParams();
  return <ReplacementDetail scope="vendor" id={replacementId} canChange />;
}

export default VendorReplacements;
