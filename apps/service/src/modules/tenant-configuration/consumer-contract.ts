import type { ActorContext } from "../../security/tenant-context.js";

/**
 * M18-02 contract surface only. This module has no persistence, routes, or production
 * authorization adapter; using it does not make tenant configuration production-ready.
 */
export const TENANT_CONFIGURATION_CONTRACT_VERSION =
  "m18.tenant-configuration.v1" as const;

export interface ConfigurationIdentity {
  readonly namespace: string;
  readonly key: string;
}

export type ConfigurationSelection =
  | { readonly kind: "revision"; readonly revisionId: string }
  | { readonly kind: "default" };

export type ConfigurationResolutionOrigin =
  | "tenant_override"
  | "tenant_default"
  | "owner_default";

export type TenantConfigurationKind = "shared_setting" | "owner_definition";

/** A bounded JSON-compatible value owned and decoded by its definition module. */
export interface ConfigurationValueContract<T> {
  readonly schemaVersion: string;
  /** Finite, owner-defined maximum serialized size for this definition. */
  readonly maxEncodedBytes: number;
  decode(value: unknown): T;
}

/** Safe resolution metadata; never expose storage rows or private owner payloads. */
export interface PublishedConfiguration<T> {
  readonly contractVersion: typeof TENANT_CONFIGURATION_CONTRACT_VERSION;
  readonly kind: TenantConfigurationKind;
  readonly identity: ConfigurationIdentity;
  readonly revisionId: string;
  readonly schemaVersion: string;
  readonly compatibilityVersion: string;
  readonly ownerModule: string;
  readonly sourceRevision: string;
  readonly releaseId: string;
  readonly tenantId: string;
  readonly resolutionOrigin: ConfigurationResolutionOrigin;
  readonly value: T;
}

/** Adapter seam; implementations must return published revisions only. */
export interface PublishedConfigurationSource {
  resolvePublished(input: {
    readonly tenantId: string;
    readonly identity: ConfigurationIdentity;
    readonly selection: ConfigurationSelection;
  }): Promise<PublishedConfiguration<unknown> | null>;
}

/** M09-owned policy seam; actor context must come from verified request context. */
export interface ConfigurationReadAuthorizer {
  requireRead(
    actor: ActorContext,
    identity: ConfigurationIdentity,
  ): Promise<void>;
}

export type ConfigurationResolutionFailure =
  | "not_available"
  | "incompatible"
  | "invalid_value";

/** Stable, non-disclosing failure: does not reveal whether another tenant has a key. */
export class ConfigurationResolutionError extends Error {
  constructor(readonly code: ConfigurationResolutionFailure) {
    super("The requested tenant configuration is unavailable.");
    this.name = "ConfigurationResolutionError";
  }
}

export interface TenantConfigurationConsumer {
  resolve<T>(input: ConfigurationResolveInput<T>): Promise<PublishedConfiguration<T>>;
}

export interface ConfigurationResolveInput<T> {
    readonly actor: ActorContext;
    readonly identity: ConfigurationIdentity;
    readonly kind: TenantConfigurationKind;
    readonly selection: ConfigurationSelection;
    readonly valueContract: ConfigurationValueContract<T>;
}

/**
 * Creates a narrow consumer seam. The tenant is always taken from verified M09
 * context; authorization runs before lookup, and no latest-revision fallback exists.
 */
export function createTenantConfigurationConsumer(dependencies: {
  readonly authorizer: ConfigurationReadAuthorizer;
  readonly source: PublishedConfigurationSource;
}): TenantConfigurationConsumer {
  return {
    async resolve<T>(input: ConfigurationResolveInput<T>) {
      const { actor, identity, kind, selection, valueContract } = input;
      if (!isValidIdentity(identity) || !isValidSelection(selection)) {
        throw new ConfigurationResolutionError("not_available");
      }
      if (
        !Number.isSafeInteger(valueContract.maxEncodedBytes) ||
        valueContract.maxEncodedBytes <= 0 ||
        valueContract.schemaVersion.trim().length === 0
      ) {
        throw new ConfigurationResolutionError("incompatible");
      }

      try {
        await dependencies.authorizer.requireRead(actor, identity);
      } catch {
        throw new ConfigurationResolutionError("not_available");
      }

      let published: PublishedConfiguration<unknown> | null;
      try {
        published = await dependencies.source.resolvePublished({
          tenantId: actor.tenantId,
          identity,
          selection,
        });
      } catch {
        throw new ConfigurationResolutionError("not_available");
      }

      if (
        published === null ||
        published.tenantId !== actor.tenantId ||
        published.identity.namespace !== identity.namespace ||
        published.identity.key !== identity.key
      ) {
        throw new ConfigurationResolutionError("not_available");
      }
      if (
        published.contractVersion !== TENANT_CONFIGURATION_CONTRACT_VERSION ||
        published.kind !== kind ||
        published.schemaVersion !== valueContract.schemaVersion ||
        (selection.kind === "revision" && published.revisionId !== selection.revisionId)
      ) {
        throw new ConfigurationResolutionError("incompatible");
      }

      let encoded: string | undefined;
      try {
        encoded = JSON.stringify(published.value);
      } catch {
        throw new ConfigurationResolutionError("invalid_value");
      }
      if (
        encoded === undefined ||
        new TextEncoder().encode(encoded).byteLength > valueContract.maxEncodedBytes
      ) {
        throw new ConfigurationResolutionError("invalid_value");
      }

      let value: T;
      try {
        value = valueContract.decode(published.value);
      } catch {
        throw new ConfigurationResolutionError("invalid_value");
      }

      return {
        contractVersion: published.contractVersion,
        kind: published.kind,
        identity: { namespace: published.identity.namespace, key: published.identity.key },
        revisionId: published.revisionId,
        schemaVersion: published.schemaVersion,
        compatibilityVersion: published.compatibilityVersion,
        ownerModule: published.ownerModule,
        sourceRevision: published.sourceRevision,
        releaseId: published.releaseId,
        tenantId: published.tenantId,
        resolutionOrigin: published.resolutionOrigin,
        value,
      };
    },
  };
}

function isValidIdentity(identity: ConfigurationIdentity): boolean {
  const segment = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/;
  return segment.test(identity.namespace) && segment.test(identity.key);
}

function isValidSelection(selection: ConfigurationSelection): boolean {
  return selection.kind === "default"
    ? true
    : selection.kind === "revision" && selection.revisionId.trim().length > 0;
}
