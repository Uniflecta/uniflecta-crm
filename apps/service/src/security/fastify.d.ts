import "fastify";
import type { ActorContext } from "./tenant-context.js";
import type { OperationContext } from "./operation-context.js";

declare module "fastify" {
  interface FastifyRequest {
    actorContext: ActorContext | null;
    operationContext: OperationContext | null;
  }
}
