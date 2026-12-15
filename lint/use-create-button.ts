import { defineRule } from "@oxlint/plugins";

function readField(node: unknown, key: string) {
  if (typeof node !== "object" || node === null) {
    return undefined;
  }

  const value: unknown = Reflect.get(node, key);

  return value;
}

function jsxName(node: unknown) {
  const name = readField(
    readField(readField(node, "openingElement"), "name"),
    "name",
  );

  return typeof name === "string" ? name : undefined;
}

function containsJsxElement(root: unknown, target: string) {
  const pending: unknown[] = [root];

  while (pending.length > 0) {
    const node = pending.pop();

    if (typeof node !== "object" || node === null) {
      continue;
    }

    if (readField(node, "type") === "JSXElement" && jsxName(node) === target) {
      return true;
    }

    for (const [key, value] of Object.entries(node)) {
      if (key !== "parent" && typeof value === "object" && value !== null) {
        pending.push(value);
      }
    }
  }

  return false;
}

/**
 * `project/use-create-button`: flags a `<Button>` wrapping a `<Plus>` icon,
 * the shape of an ad hoc "New ..." action, and points to `CreateButton`.
 */
export const useCreateButton = defineRule({
  meta: {
    type: "problem",
    schema: [],
    docs: {
      description:
        "Require CreateButton for create actions so every 'New ...' button shares one style.",
    },
    messages: {
      adhocCreate:
        "A <Button> with a <Plus> icon is an ad hoc create action. Use <CreateButton label=... href|onClick=... /> from @/components/ui/create-button.tsx so every 'New ...' action looks the same.",
    },
  },
  create(context) {
    return {
      JSXElement(node) {
        if (
          jsxName(node) === "Button" &&
          containsJsxElement(node.children, "Plus")
        ) {
          context.report({ messageId: "adhocCreate", node });
        }
      },
    };
  },
});
