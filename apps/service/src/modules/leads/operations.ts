import type { ServiceDatabase } from "../../persistence/database.js";
import type { AuthorizationPolicy } from "../../security/authorization.js";
import { LeadRepository } from "./repository.js";
import { LeadService } from "./service.js";

/** Composition helper for the M02 route plugin; routes remain unregistered until M09 readiness. */
export function createLeadOperations(
  database: Pick<ServiceDatabase, "orm">,
  authorization: AuthorizationPolicy,
): LeadService {
  return new LeadService(new LeadRepository(database), authorization);
}