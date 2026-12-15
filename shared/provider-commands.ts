import { z } from "zod";

const label = z.string().trim().min(1).max(64);

export const command = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("open-folder"),
    projectId: z.string().min(1).max(128),
  }),
  z.strictObject({
    action: z.literal("key"),
    provider: z.enum(["vercel-gateway", "openrouter"]),
    label,
    key: z.string().trim().min(1).max(4096),
  }),
  z.strictObject({
    action: z.literal("authorize"),
    provider: z.enum(["anthropic", "openai-codex"]),
    label,
    id: z.uuid().optional(),
  }),
  z.strictObject({ action: z.literal("refresh"), id: z.uuid() }),
  z.strictObject({ action: z.literal("remove"), id: z.uuid() }),
]);

export type Command = z.infer<typeof command>;

export const result = z.object({
  message: z.string(),
  redirect: z.url().optional(),
  failed: z.boolean().optional(),
});
