module.exports = {
  forbidden: [
    {
      name: "no-circular",
      comment: "Prevent dependency cycles within the workspace applications.",
      severity: "error",
      from: {},
      to: { circular: true },
    },
    {
      name: "no-web-to-service-imports",
      comment: "The web app consumes the service only through its HTTP boundary.",
      severity: "error",
      from: { path: "(^|/)apps/web/" },
      to: { path: "(^|/)apps/service/" },
    },
    {
      name: "no-service-to-web-imports",
      comment: "The service must not depend on the web application.",
      severity: "error",
      from: { path: "(^|/)apps/service/" },
      to: { path: "(^|/)apps/web/" },
    },
    {
      name: "m04-persistence-is-private",
      comment: "Only M04 implementation files may import its persistence internals.",
      severity: "error",
      from: { path: "(^|/)apps/service/src/(?!modules/objects/internal/)" },
      to: { path: "(^|/)modules/objects/internal/" },
    },
    {
      name: "m05-persistence-is-private",
      comment: "Only M05 implementation files may import its persistence internals.",
      severity: "error",
      from: { path: "(^|/)apps/service/src/(?!modules/schemas/internal/)" },
      to: { path: "(^|/)modules/schemas/internal/" },
    },
    {
      name: "no-shared-package-to-app-imports",
      comment: "Future shared packages must not depend on either application.",
      severity: "error",
      from: { path: "(^|/)packages/" },
      to: { path: "(^|/)apps/" },
    },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    exclude: { path: "(^|/)(dist|\.next|coverage|node_modules)/" },
    moduleSystems: ["cjs", "es6"],
    tsConfig: { fileName: "tsconfig.base.json" },
    tsPreCompilationDeps: true,
  },
};
