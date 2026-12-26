import { useQuery } from '@tanstack/react-query';
import { api } from '../../api/client';
import { ENDPOINTS } from '../../api/endpoints';

/**
 * SaaS S3. Which platform feature switches are on — the website's
 * `usePlatformFeatures`, against the same public `GET /platform/features`.
 *
 * Only for showing or hiding a way in: the server refuses a switched-off
 * feature whatever a screen shows. While loading, or if the answer cannot be
 * read, every feature counts as OFF here, so nothing appears that may not work.
 */

export type PlatformFeatures = Record<string, boolean>;

export const platformKeys = {
  features: ['platform', 'features'] as const,
};

export function usePlatformFeatures() {
  return useQuery({
    queryKey: platformKeys.features,
    queryFn: ({ signal }) => api.get<{ features: PlatformFeatures }>(ENDPOINTS.platform.features, { signal }),
    staleTime: 60_000,
    select: (data) => data?.features ?? {},
  });
}

/** Is one feature on? False until known. */
export function useFeatureOn(key: string): boolean {
  const { data } = usePlatformFeatures();
  return data?.[key] === true;
}
