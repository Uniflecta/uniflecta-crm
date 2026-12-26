import { describe, expect, it } from "vitest";
import { findOpenApiCompatibilityIssues } from "./openapi-compatibility.js";

const previousContract = {
  openapi: "3.0.3",
  servers: [{ url: "/" }],
  paths: {
    "/api/v1/contacts": {
      get: {
        operationId: "listContacts",
        parameters: [{ name: "limit", in: "query", schema: { type: "integer" } }],
        responses: {
          "200": {
            description: "Contacts",
            content: { "application/json": { schema: { $ref: "#/components/schemas/ContactList" } } },
          },
        },
      },
    },
  },
  components: {
    schemas: {
      ContactList: {
        type: "object",
        properties: { items: { type: "array", items: { type: "string" } } },
        required: ["items"],
      },
    },
    securitySchemes: {},
  },
};

describe("findOpenApiCompatibilityIssues", () => {
  it("allows a new operation and newly introduced schema without changing existing operations", () => {
    const evolvedContract = {
      ...previousContract,
      paths: {
        ...previousContract.paths,
        "/api/v1/contacts/{contactId}": {
          get: {
            operationId: "getContact",
            responses: { "200": { description: "Contact" } },
          },
        },
      },
      components: {
        ...previousContract.components,
        schemas: {
          ...previousContract.components.schemas,
          Contact: { type: "object", properties: { id: { type: "string" } } },
        },
      },
    };

    expect(findOpenApiCompatibilityIssues(previousContract, evolvedContract)).toEqual([]);
  });

  it("reports removed operations and changes to existing response schemas", () => {
    const incompatibleContract = {
      ...previousContract,
      paths: {
        "/api/v1/contacts": {},
      },
      components: {
        ...previousContract.components,
        schemas: {
          ContactList: {
            type: "object",
            properties: { items: { type: "array", items: { type: "integer" } } },
            required: ["items"],
          },
        },
      },
    };

    expect(findOpenApiCompatibilityIssues(previousContract, incompatibleContract)).toEqual([
      {
        path: "/api/v1/contacts",
        method: "get",
        surface: "operation",
        reason: "Published operation was removed.",
      },
      {
        path: "<components>",
        surface: "schemas.ContactList",
        reason: "Published schemas definition changed.",
      },
    ]);
  });

  it("reports parameter and security changes for existing operations", () => {
    const changedContract = {
      ...previousContract,
      security: [{ bearerAuth: [] }],
      paths: {
        "/api/v1/contacts": {
          get: {
            ...previousContract.paths["/api/v1/contacts"].get,
            parameters: [],
          },
        },
      },
    };

    expect(findOpenApiCompatibilityIssues(previousContract, changedContract).map(({ surface }) => surface))
      .toEqual(["parameters", "security"]);
  });
});
