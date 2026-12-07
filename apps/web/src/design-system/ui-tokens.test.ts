import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  UI_OPTIONAL_THEME_FALLBACKS,
  UI_TOKEN_NAMES,
} from "./ui-tokens";

const stylesheet = readFileSync(
  resolve(process.cwd(), "src/app/globals.css"),
  "utf8",
);
const rootBlock = stylesheet.match(/:root\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
const declarations = new Map(
  [...rootBlock.matchAll(/--([\w-]+):\s*([^;]+);/g)].map(([, name, value]) => [
    name,
    value.trim(),
  ]),
);

describe("M17 semantic token contract", () => {
  it("declares each typed contract token exactly once with a non-empty default", () => {
    for (const token of UI_TOKEN_NAMES) {
      expect(declarations.get(token), `missing or empty --${token}`).toBeTruthy();
      expect(
        [...rootBlock.matchAll(new RegExp(`--${token}:`, "g"))],
        `duplicate --${token}`,
      ).toHaveLength(1);
    }
  });

  it("keeps every declared UI token in the typed contract inventory", () => {
    const declaredUiTokens = [...declarations.keys()].filter((name) =>
      name.startsWith("ui-"),
    );

    expect(new Set(UI_TOKEN_NAMES)).toEqual(new Set(declaredUiTokens));
  });

  it("covers required interaction and content state roles", () => {
    const required = [
      "ui-color-state-focus",
      "ui-color-state-hover",
      "ui-color-state-pressed",
      "ui-color-state-selected",
      "ui-color-state-disabled",
      "ui-color-state-invalid",
      "ui-color-state-loading",
      "ui-color-surface-default",
      "ui-color-text-primary",
      "ui-color-border-focus",
      "ui-color-border-invalid",
    ];

    for (const token of required) {
      expect(declarations.has(token), `missing required --${token}`).toBe(true);
    }
  });

  it("maps optional theme omissions to existing safe semantic defaults", () => {
    for (const [optionalToken, fallbackToken] of Object.entries(
      UI_OPTIONAL_THEME_FALLBACKS,
    )) {
      expect(declarations.has(optionalToken)).toBe(true);
      expect(declarations.has(fallbackToken)).toBe(true);
      expect(declarations.get(optionalToken)).toBeTruthy();
      expect(declarations.get(fallbackToken)).toBeTruthy();
    }
  });

  it("resolves every custom property referenced by the stylesheet", () => {
    const references = [...stylesheet.matchAll(/var\(--([\w-]+)/g)].map(
      ([, name]) => name,
    );
    const declaredNames = new Set(declarations.keys());

    for (const name of references) {
      expect(declaredNames.has(name), `unresolved CSS variable --${name}`).toBe(
        true,
      );
    }
  });
});
