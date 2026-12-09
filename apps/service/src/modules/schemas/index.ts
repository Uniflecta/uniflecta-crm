export {
  M05SchemaIdentitySchema,
  M05SchemaRevisionReferenceSchema,
  type M05SchemaIdentity,
  type M05SchemaOperations,
  type M05SchemaRevisionReference,
  type M05TenantOperation,
} from "./contracts.js";
export {
  createM05AuthorizationResource,
  decideM05FieldAccess,
  requireM05Authorization,
  type M05AuthorizationAction,
} from "../../security/authorization.js";
export {
  M05_FIELD_TYPE_REGISTRY,
  M05_FIELD_TYPE_SYSTEM_VERSION,
  M05FieldTypeError,
  M05FieldTypeKeySchema,
  getM05FieldTypeDescriptor,
  normalizeM05FieldValue,
  parseM05FieldValue,
  serializeM05FieldValue,
  validateM05FieldTypeConfiguration,
  type M05CanonicalConfiguration,
  type M05CanonicalValue,
  type M05FieldTypeCapabilities,
  type M05FieldTypeDescriptor,
  type M05FieldTypeErrorCode,
  type M05FieldTypeKey,
  type M05SupportedFieldTypeKey,
} from "./type-system.js";