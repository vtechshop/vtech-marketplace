import { useParams } from 'react-router-dom';
import { ReplacementList } from '@/features/replacements/ReplacementList';
import { ReplacementDetail } from '@/features/replacements/ReplacementDetail';
import { useAuth } from '@/features/auth/useAuth';
import { PERMISSIONS } from '@/constants/roles';

/**
 * Every replacement request on the platform. Reading needs ORDER_READ_ANY (the
 * route's gate); changing a status is an override that needs DISPUTE_MANAGE,
 * which is what `POST /admin/replacements/:id/status` checks.
 */
export function AdminReplacements() {
  return <ReplacementList scope="admin" />;
}

export function AdminReplacementDetail() {
  const { replacementId } = useParams();
  const { hasPermission } = useAuth();
  return (
    <ReplacementDetail
      scope="admin"
      id={replacementId}
      canChange={hasPermission(PERMISSIONS.DISPUTE_MANAGE)}
    />
  );
}

export default AdminReplacements;
