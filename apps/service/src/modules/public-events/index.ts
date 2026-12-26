import { createPublicDomainEventRegistry } from "./registry.js";

export {
  createPublicDomainEventSchema,
  PublicDomainEventOwnerSchema,
  PublicDomainEventSubjectSchema,
  type ParsedPublicDomainEvent,
  type PublicDomainEvent,
  type PublicDomainEventDefinition,
  type PublicDomainEventOwner,
  type PublicDomainEventPrivacy,
  type PublicDomainEventSemantics,
  type PublicDomainEventSubjectDefinition,
} from "./contracts.js";
export {
  createPublicDomainEventRegistry,
  definePublicDomainEvent,
  parsePublicDomainEvent,
  PublicDomainEventRegistry,
  PublicDomainEventValidationError,
  type PublicDomainEventErrorCode,
} from "./registry.js";

/** No owner-approved public event definitions are currently available. */
export const PUBLIC_DOMAIN_EVENT_REGISTRY = createPublicDomainEventRegistry([] as const);