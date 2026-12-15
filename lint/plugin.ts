import { existsSync, readdirSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { definePlugin, defineRule } from "@oxlint/plugins";

import { useCreateButton } from "./use-create-button.ts";

const unitTestFilePattern =
  /(?:\.(?:test|spec|tests|specs|fixture|test-utils|test-helpers?|mocks?|stubs?)\.[cm]?[jt]sx?$)/u;

const integrationTestPattern = /(?:\.integration\.test\.[cm]?[jt]sx?$)/u;

const bannedTestDirNames = new Set(["test", "tests", "__tests__"]);

const unitTestImportPattern =
  /^(?:vitest(?:\/.*)?|@vitest\/.*|jest(?:\/.*)?|@jest\/.*|node:test|bun:test|ava|tap|mocha|uvu(?:\/.*)?)$/u;

const noUnitTests = defineRule({
  meta: {
    type: "problem",
    schema: [],
    docs: {
      description:
        "Ban unit tests and unit test frameworks. Verify behavior through integration suites under verify/.",
    },
    messages: {
      testFile:
        "Unit test file {{file}} is banned. Place integration suites under verify/ as *.integration.test.*.",
      testImport:
        "Importing unit test runner '{{source}}' is banned. Do not introduce unit test frameworks; use integration suites under verify/.",
    },
  },
  create(context) {
    const filename = context.physicalFilename;
    const relPath = relative(context.cwd, filename);
    const parts = relPath.split(sep);
    const topDir = parts[0];
    const file = basename(filename);

    const isVerifyIntegration =
      topDir === "verify" && integrationTestPattern.test(file);

    const inBannedTestDir = parts
      .slice(0, -1)
      .some((part) => bannedTestDirNames.has(part));

    const isBannedTestFile =
      !isVerifyIntegration &&
      (inBannedTestDir || unitTestFilePattern.test(file));

    return {
      Program(node) {
        if (isBannedTestFile) {
          context.report({
            node,
            messageId: "testFile",
            data: { file: relPath },
          });
        }
      },
      ImportDeclaration(node) {
        if (
          unitTestImportPattern.test(node.source.value) &&
          !(isVerifyIntegration && node.source.value === "bun:test")
        ) {
          context.report({
            node: node.source,
            messageId: "testImport",
            data: { source: node.source.value },
          });
        }
      },
    };
  },
});

const reactEffectNames = new Set([
  "useEffect",
  "useLayoutEffect",
  "useInsertionEffect",
]);

const noUseEffect = defineRule({
  meta: {
    type: "problem",
    schema: [],
    docs: {
      description:
        "Ban React effect hooks everywhere. Derive state during render, subscribe through Convex queries, or run side effects in event handlers and server actions.",
    },
    messages: {
      banned:
        "{{name}} is banned across the codebase. Derive values during render, read live data with Convex queries, or trigger side effects from event handlers.",
    },
  },
  create(context) {
    return {
      ImportSpecifier(node) {
        const importedName =
          node.imported.type === "Identifier"
            ? node.imported.name
            : node.imported.value;

        if (reactEffectNames.has(importedName)) {
          context.report({
            node,
            messageId: "banned",
            data: { name: importedName },
          });
        }
      },
      CallExpression(node) {
        if (
          node.callee.type === "Identifier" &&
          reactEffectNames.has(node.callee.name)
        ) {
          context.report({
            node: node.callee,
            messageId: "banned",
            data: { name: node.callee.name },
          });

          return;
        }

        if (
          node.callee.type === "MemberExpression" &&
          !node.callee.computed &&
          node.callee.property.type === "Identifier" &&
          reactEffectNames.has(node.callee.property.name)
        ) {
          context.report({
            node: node.callee.property,
            messageId: "banned",
            data: { name: node.callee.property.name },
          });
        }
      },
    };
  },
});

const allowedMarkdownRoots = new Set([
  "README.md",
  "AGENTS.md",
  "web/AGENTS.md",
  "PRODUCT.md",
  "DESIGN.md",
  "docs/architecture.md",
  "docs/verticals.md",
  "docs/implementation-plan.md",
]);

const skippedWalkDirs = new Set([
  ".git",
  ".next",
  ".convex",
  ".agents",
  ".impeccable",
  "node_modules",
  "dist",
  "cdk.out",
  "coverage",
]);

function findGitRoot(startDir: string) {
  let current = startDir;

  while (!existsSync(join(current, ".git"))) {
    const parent = dirname(current);

    if (parent === current) {
      return startDir;
    }

    current = parent;
  }

  return current;
}

function collectUnsolicitedMarkdown(root: string) {
  const unexpected: string[] = [];
  const pending = [root];

  for (let current = pending.pop(); current; current = pending.pop()) {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (
          !skippedWalkDirs.has(entry.name) &&
          !entry.name.startsWith(".next-verify-")
        ) {
          pending.push(join(current, entry.name));
        }

        continue;
      }

      if (!entry.isFile() || !/\.(?:md|mdx)$/iu.test(entry.name)) {
        continue;
      }

      const relPath = relative(root, join(current, entry.name))
        .split(sep)
        .join("/");

      if (!allowedMarkdownRoots.has(relPath)) {
        unexpected.push(relPath);
      }
    }
  }

  return unexpected.toSorted();
}

const noUnsolicitedMarkdown = defineRule({
  meta: {
    type: "problem",
    schema: [],
    docs: {
      description:
        "Ban unsolicited Markdown files outside the explicit allowlist.",
    },
    messages: {
      forbidden: `Unsolicited Markdown file(s): {{files}}. Encode design constraints in types, lint rules, or code instead of prose documents. Allowed paths: ${[...allowedMarkdownRoots].join(", ")}.`,
    },
  },
  create(context) {
    const root = findGitRoot(context.cwd);
    const owner = join(root, "lint", "plugin.ts");

    if (context.physicalFilename !== owner) {
      return {};
    }

    const files = collectUnsolicitedMarkdown(root);

    return {
      Program(node) {
        if (files.length > 0) {
          context.report({
            node,
            messageId: "forbidden",
            data: { files: files.join(", ") },
          });
        }
      },
    };
  },
});

const bannedWebTimers = new Set([
  "setTimeout",
  "setInterval",
  "requestAnimationFrame",
  "requestIdleCallback",
]);

const noWebTimers = defineRule({
  meta: {
    type: "problem",
    schema: [],
    docs: {
      description:
        "Ban imperative browser timers in web/ UI code to prevent ordering hacks and GC churn.",
    },
    messages: {
      banned:
        "{{name}} is banned in web/ UI code. Imperative timers hide state-ordering bugs; model state transitions explicitly or use Convex reactive state.",
    },
  },
  create(context) {
    const relPath = relative(context.cwd, context.physicalFilename);
    const topDir = relPath.split(sep)[0];

    if (topDir !== "web") {
      return {};
    }

    return {
      CallExpression(node) {
        if (
          node.callee.type === "Identifier" &&
          bannedWebTimers.has(node.callee.name)
        ) {
          context.report({
            node: node.callee,
            messageId: "banned",
            data: { name: node.callee.name },
          });

          return;
        }

        if (
          node.callee.type === "MemberExpression" &&
          !node.callee.computed &&
          node.callee.property.type === "Identifier" &&
          bannedWebTimers.has(node.callee.property.name)
        ) {
          context.report({
            node: node.callee.property,
            messageId: "banned",
            data: { name: node.callee.property.name },
          });
        }
      },
    };
  },
});

type BoundaryZone =
  "shared" | "web" | "convex" | "host" | "evals" | "infra" | "verify";

const allowedDependencies: Record<BoundaryZone, ReadonlySet<BoundaryZone>> = {
  shared: new Set(["shared"]),
  web: new Set(["web", "shared", "convex"]),
  convex: new Set(["convex", "shared"]),
  host: new Set(["host", "shared", "convex"]),
  evals: new Set(["evals", "shared", "convex"]),
  infra: new Set(["infra", "shared"]),
  verify: new Set(["verify", "shared", "convex", "web", "host"]),
};

const boundaryRemediation: Record<BoundaryZone, string> = {
  shared:
    "shared/ must stay pure and runtime-agnostic. Move runtime code out of shared/ or invert the dependency through a shared contract.",
  web: "web/ may only import shared/ contracts and convex/_generated/ API bindings. Call Convex queries, mutations, actions, or HTTP endpoints instead of importing infra/ or evals/.",
  convex:
    "convex/ runs in the Convex runtime and may only import shared/ pure contracts. Call external services via Convex actions or HTTP actions.",
  host: "host/ runs on the server. Use shared/ contracts and convex/_generated/ API bindings.",
  evals:
    "evals/ may import shared/ and convex/_generated/ contracts, never web/ UI internals or infra/ CDK stacks.",
  infra:
    "infra/ (AWS CDK) may only import shared/ config contracts, never runtime application code from web/, convex/, or evals/.",
  verify:
    "verify/ may not import infra/ CDK stacks directly; drive deployed or local runtimes through their external interfaces.",
};

function zoneForPath(root: string, filePath: string) {
  const rel = relative(root, filePath);

  if (rel.startsWith("..")) {
    return undefined;
  }

  switch (rel.split(sep)[0]) {
    case "shared":
      return "shared" satisfies BoundaryZone;
    case "web":
      return "web" satisfies BoundaryZone;
    case "convex":
      return "convex" satisfies BoundaryZone;
    case "host":
      return "host" satisfies BoundaryZone;
    case "evals":
      return "evals" satisfies BoundaryZone;
    case "infra":
      return "infra" satisfies BoundaryZone;
    case "verify":
      return "verify" satisfies BoundaryZone;
    default:
      return undefined;
  }
}

function isAllowedConvexImport(
  fromZone: BoundaryZone,
  root: string,
  targetPath: string,
) {
  if (fromZone === "convex") {
    return true;
  }

  const rel = relative(root, targetPath).split(sep).join("/");

  return rel.startsWith("convex/_generated/");
}

const enforceBoundaries = defineRule({
  meta: {
    type: "problem",
    schema: [],
    docs: {
      description:
        "Enforce top-level runtime import boundaries across web, convex, host, shared, evals, infra, and verify.",
    },
    messages: {
      forbiddenZone:
        "{{fromZone}}/ cannot import from {{toZone}}/ ('{{source}}'). {{guidance}}",
      convexInternal:
        "{{fromZone}}/ cannot import Convex server implementation '{{source}}'. Import typed references from convex/_generated/api or shared/ contracts instead.",
    },
  },
  create(context) {
    const filename = context.physicalFilename;
    const detectedZone = zoneForPath(context.cwd, filename);

    if (detectedZone === undefined) {
      return {};
    }

    const fromZone = detectedZone;
    const fileDir = dirname(filename);

    function checkSpecifier(
      node: NonNullable<Parameters<typeof context.report>[0]["node"]>,
      source: string,
    ) {
      if (!source.startsWith(".")) {
        return;
      }

      const targetPath = resolve(fileDir, source);
      const toZone = zoneForPath(context.cwd, targetPath);

      if (toZone === undefined || toZone === fromZone) {
        return;
      }

      if (!allowedDependencies[fromZone].has(toZone)) {
        context.report({
          node,
          messageId: "forbiddenZone",
          data: {
            fromZone,
            toZone,
            source,
            guidance: boundaryRemediation[fromZone],
          },
        });

        return;
      }

      if (
        toZone === "convex" &&
        !isAllowedConvexImport(fromZone, context.cwd, targetPath)
      ) {
        context.report({
          node,
          messageId: "convexInternal",
          data: { fromZone, source },
        });
      }
    }

    return {
      ImportDeclaration(node) {
        checkSpecifier(node.source, node.source.value);
      },
      ExportNamedDeclaration(node) {
        if (node.source !== null) {
          checkSpecifier(node.source, node.source.value);
        }
      },
      ExportAllDeclaration(node) {
        checkSpecifier(node.source, node.source.value);
      },
    };
  },
});

const plugin = definePlugin({
  meta: { name: "project" },
  rules: {
    "enforce-boundaries": enforceBoundaries,
    "no-unit-tests": noUnitTests,
    "no-unsolicited-markdown": noUnsolicitedMarkdown,
    "no-use-effect": noUseEffect,
    "no-web-timers": noWebTimers,
    "use-create-button": useCreateButton,
  },
});

export default plugin;
