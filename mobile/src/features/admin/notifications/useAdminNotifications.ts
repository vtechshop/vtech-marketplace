import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../../api/client';
import { fetchPage } from '../finance/shared';
import type { Tone } from '../finance/display';

/**
 * ==========================================================================
 *  NOTIFICATION OPERATIONS — monitoring, retry, and the template library.
 *  The queries the website keeps inside `pages/admin/AdminNotifications.jsx`.
 * ==========================================================================
 *
 * THERE IS NOTHING HERE THAT MARKS A MESSAGE SENT.
 *
 * A delivery becomes SENT when a provider says so and at no other time. What an
 * operator can do is make something eligible to be ATTEMPTED again — a request
 * to the provider, not an assertion about what already happened.
 *
 * ADDRESSES ARE MASKED by the server's DTO, not here.
 *
 * A TEMPLATE IS NEVER EDITED. Publishing creates a new version; a notification
 * records the version it was rendered from, so correcting wording today never
 * changes what somebody was told last month.
 */

const PATHS = {
  deliveries: '/admin/notification-deliveries',
  exceptions: '/admin/notification-deliveries/exceptions',
  process: '/admin/notification-deliveries/process',
  retry: (id: string) => `/admin/notification-deliveries/${id}/retry`,
  templates: '/admin/notification-templates',
  catalogue: '/admin/notification-templates/catalogue',
  preview: '/admin/notification-templates/preview',
};

/* ========================================================================== *
 * Display — `features/notifications/notificationDisplay.js`
 * ========================================================================== */

const DELIVERY_LABELS: Record<string, string> = {
  PENDING: 'Queued',
  PROCESSING: 'Sending',
  SENT: 'Sent',
  RETRYING: 'Retrying',
  PERMANENTLY_FAILED: 'Failed',
  UNKNOWN: 'Needs checking',
  SKIPPED: 'Not sent',
};

const DELIVERY_TONES: Record<string, Tone> = {
  PENDING: 'neutral',
  PROCESSING: 'brand',
  SENT: 'success',
  RETRYING: 'warning',
  PERMANENTLY_FAILED: 'danger',
  // Warning, not danger. UNKNOWN is an open question, not a failure — colouring
  // it red would say the message failed when it may well have arrived.
  UNKNOWN: 'warning',
  SKIPPED: 'neutral',
};

export const deliveryLabel = (status: string): string => DELIVERY_LABELS[status] ?? status;
export const deliveryTone = (status: string): Tone => DELIVERY_TONES[status] ?? 'neutral';

export const DELIVERY_STATUS_FILTERS = [
  { value: '', label: 'All deliveries' },
  { value: 'PENDING', label: 'Queued' },
  { value: 'RETRYING', label: 'Retrying' },
  { value: 'SENT', label: 'Sent' },
  { value: 'PERMANENTLY_FAILED', label: 'Failed' },
  { value: 'UNKNOWN', label: 'Needs checking' },
  { value: 'SKIPPED', label: 'Not sent' },
];

const CHANNEL_LABELS: Record<string, string> = { IN_APP: 'In app', EMAIL: 'Email', PUSH: 'Push' };

export const channelLabel = (channel: string): string => CHANNEL_LABELS[channel] ?? channel;

/* ========================================================================== *
 * Deliveries
 * ========================================================================== */

/** `NotificationDelivery.toAdminJSON()`. `destination` arrives masked. */
export interface AdminDelivery {
  id: string;
  notificationId: string | null;
  channel: string;
  destination: string | null;
  status: string;
  attempts: number;
  provider: string | null;
  providerReference: string | null;
  failureReason: string | null;
  createdAt: string;
}

/** `GET /admin/notification-deliveries/exceptions`. */
export interface DeliveryExceptions {
  unknown: AdminDelivery[];
  permanentlyFailed: AdminDelivery[];
  stuck: AdminDelivery[];
  total: number;
  emailConfigured: boolean;
  healthy: boolean;
}

export interface DeliveryListParams {
  page: number;
  limit: number;
  status?: string;
}

export const adminNotificationKeys = {
  all: ['admin', 'notifications'] as const,
  deliveries: (params: DeliveryListParams) => ['admin', 'notifications', 'deliveries', params] as const,
  exceptions: () => ['admin', 'notifications', 'exceptions'] as const,
  templates: (params: { page: number; limit: number }) => ['admin', 'notifications', 'templates', params] as const,
  catalogue: () => ['admin', 'notifications', 'catalogue'] as const,
};

export function useDeliveryExceptions(enabled = true) {
  return useQuery({
    queryKey: adminNotificationKeys.exceptions(),
    enabled,
    queryFn: ({ signal }) => api.get<DeliveryExceptions>(PATHS.exceptions, { signal }),
    staleTime: 15_000,
  });
}

export function useDeliveries(params: DeliveryListParams, enabled = true) {
  return useQuery({
    queryKey: adminNotificationKeys.deliveries(params),
    enabled,
    queryFn: ({ signal }) => fetchPage<AdminDelivery>(PATHS.deliveries, { ...params }, signal),
    placeholderData: keepPreviousData,
  });
}

/** Make one delivery eligible to be attempted again. `notification:manage`. */
export function useRetryDelivery() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: { deliveryId: string }) =>
      api.post<{ delivery: AdminDelivery }>(PATHS.retry(input.deliveryId), {}),
    retry: 0,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: adminNotificationKeys.all }),
  });
}

/** Run the delivery sweep now, for what is already due. `notification:manage`. */
export function useProcessDueDeliveries() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (_input: void) => api.post<{ result: unknown }>(PATHS.process, { limit: 200 }),
    retry: 0,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: adminNotificationKeys.all }),
  });
}

/* ========================================================================== *
 * Templates
 * ========================================================================== */

/** `NotificationTemplate.toAdminJSON()`. */
export interface AdminTemplate {
  id: string;
  type: string;
  channel: string;
  version: number;
  subject: string | null;
  title: string;
  body: string;
  variables: string[];
  active: boolean;
}

/** One notification the platform can send, and the variables its wording may use. */
export interface CatalogueEntry {
  type: string;
  category: string;
  channels: string[];
  variables: string[];
}

/** `publishTemplateSchema`. `subject` is for email only. */
export interface TemplatePayload {
  type: string;
  channel: string;
  subject?: string;
  title: string;
  body: string;
}

export interface TemplatePreview {
  subject: string | null;
  title: string;
  body: string;
}

export function useTemplateCatalogue(enabled = true) {
  return useQuery({
    queryKey: adminNotificationKeys.catalogue(),
    enabled,
    queryFn: ({ signal }) =>
      api.get<{ catalogue: CatalogueEntry[]; emailConfigured: boolean }>(PATHS.catalogue, { signal }),
  });
}

/** Every published version, live and superseded. */
export function useTemplates(params: { page: number; limit: number }, enabled = true) {
  return useQuery({
    queryKey: adminNotificationKeys.templates(params),
    enabled,
    queryFn: ({ signal }) => fetchPage<AdminTemplate>(PATHS.templates, { ...params, activeOnly: false }, signal),
    placeholderData: keepPreviousData,
  });
}

/** Publish a NEW VERSION. Nothing already sent is rewritten. */
export function usePublishTemplate() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (payload: TemplatePayload) => api.post<{ template: AdminTemplate }>(PATHS.templates, payload),
    retry: 0,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: adminNotificationKeys.all }),
  });
}

/**
 * Render the wording with sample values. Writes nothing.
 *
 * The sample values are filtered to the type's allowlist by the server.
 */
export function usePreviewTemplate() {
  return useMutation({
    mutationFn: (payload: TemplatePayload & { data: Record<string, string> }) =>
      api.post<{ preview: TemplatePreview }>(PATHS.preview, payload),
    retry: 0,
  });
}
