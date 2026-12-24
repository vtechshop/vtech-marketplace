import { z } from 'zod';
import { FEATURE_KEYS } from '../../../constants/featureSwitches.js';

/** PATCH /admin/features/:key — one switch, named by its key. */
export const featureKeyParamsSchema = z.object({ key: z.enum(FEATURE_KEYS) }).strict();

/** Only the new state. Nothing else is accepted, so nothing else can be written. */
export const setFeatureBodySchema = z.object({ enabled: z.boolean() }).strict();
