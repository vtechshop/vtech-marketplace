import { useQuery } from '@tanstack/react-query';
import { api } from '@/api/client';
import { ENDPOINTS } from '@/api/endpoints';

/**
 * SaaS S3. Which platform feature switches are on, from the public
 * `GET /platform/features` (`{ features: { key: boolean } }`).
 *
 * Only for showing or hiding a way in: the server refuses a switched-off
 * feature whatever a screen shows. While loading, or if the answer cannot be
 * read, every feature counts as OFF here, so nothing appears that may not work.
 */

export const platformKeys = {
  features: ['platform', 'features'],
};

export function usePlatformFeatures() {
  return useQuery({
    queryKey: platformKeys.features,
    queryFn: () => api.get(ENDPOINTS.platform.features),
    staleTime: 60_000,
    select: (data) => data?.features ?? {},
  });
}

/** Is one feature on? False until known. */
export function useFeatureOn(key) {
  const { data } = usePlatformFeatures();
  return data?.[key] === true;
}
