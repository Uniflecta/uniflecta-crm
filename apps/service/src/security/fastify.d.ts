import "fastify";
import type { ActorContext } from "./tenant-context.js";

declare module "fastify" {
  interface FastifyRequest {
    actorContext: ActorContext | null;
  }
}
