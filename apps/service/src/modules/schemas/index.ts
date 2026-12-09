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