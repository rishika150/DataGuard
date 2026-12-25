import { z } from 'zod';

export const CANONICAL_FIELDS = [
  'row_id',
  'order_id',
  'batch_id',
  'business_date',
  'updated_at',
  'amount_minor',
  'status',
] as const;
export type CanonicalField = (typeof CANONICAL_FIELDS)[number];

/** Type vocabulary shared by both adapters; anything else is reported verbatim as "other". */
export const OBSERVED_TYPES = [
  'string',
  'integer',
  'float',
  'decimal',
  'date',
  'timestamp',
  'timestamp_naive',
  'boolean',
  'object_id',
  'null',
  'missing',
  'other',
] as const;
export type ObservedType = (typeof OBSERVED_TYPES)[number];

const identifier = z.string().regex(/^[a-z_][a-z0-9_]{0,62}$/);

const fieldMapping = z.strictObject({ field: identifier, type: z.enum(OBSERVED_TYPES) });

export const sideMappingSchema = z.strictObject({
  namespace: identifier,
  relation: identifier,
  allowAdditionalFields: z.boolean(),
  fields: z.strictObject({
    row_id: fieldMapping,
    order_id: fieldMapping,
    batch_id: fieldMapping,
    business_date: fieldMapping,
    updated_at: fieldMapping,
    amount_minor: fieldMapping,
    status: fieldMapping,
  }),
});
export type SideMapping = z.infer<typeof sideMappingSchema>;

export const datasetMappingsSchema = z.strictObject({
  reference: sideMappingSchema,
  downstream: sideMappingSchema,
});
export type DatasetMappings = z.infer<typeof datasetMappingsSchema>;
