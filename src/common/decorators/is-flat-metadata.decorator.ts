import { registerDecorator, ValidationOptions } from 'class-validator';

export const METADATA_LIMITS = {
  maxEntries: 20,
  maxKeyLength: 64,
  maxStringValueLength: 500,
} as const;

export type FlatMetadata = Record<string, string | number | boolean>;

/** Returns a reason the value is not valid flat metadata, or null if it is. */
export function flatMetadataViolation(value: unknown): string | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return 'metadata must be a flat JSON object';
  }
  const entries = Object.entries(value);
  if (entries.length > METADATA_LIMITS.maxEntries) {
    return `metadata must have at most ${METADATA_LIMITS.maxEntries} entries`;
  }
  for (const [key, v] of entries) {
    if (key.length === 0 || key.length > METADATA_LIMITS.maxKeyLength) {
      return `metadata keys must be 1-${METADATA_LIMITS.maxKeyLength} characters`;
    }
    if (typeof v === 'string') {
      if (v.length > METADATA_LIMITS.maxStringValueLength) {
        return `metadata string values must be at most ${METADATA_LIMITS.maxStringValueLength} characters`;
      }
    } else if (typeof v === 'number') {
      if (!Number.isFinite(v)) return 'metadata numbers must be finite';
    } else if (typeof v !== 'boolean') {
      return 'metadata values must be strings, numbers, or booleans';
    }
  }
  return null;
}

/**
 * class-validator rule: the property is a flat object of at most 20 entries
 * whose keys are 1-64 characters and whose values are strings (at most 500
 * characters), finite numbers or booleans.
 */
export function IsFlatMetadata(options?: ValidationOptions): PropertyDecorator {
  return (target, propertyName) => {
    registerDecorator({
      name: 'isFlatMetadata',
      target: target.constructor,
      propertyName: propertyName as string,
      options,
      validator: {
        validate: (value: unknown) => flatMetadataViolation(value) === null,
        defaultMessage: (args) =>
          flatMetadataViolation(args?.value) ?? 'invalid metadata',
      },
    });
  };
}
