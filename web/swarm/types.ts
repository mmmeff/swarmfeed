import type { FunctionReturnType } from "convex/server";
import type { api } from "../../convex/_generated/api.js";

export type WorkspaceData = FunctionReturnType<typeof api.projects.list>;

export type Project = WorkspaceData["projects"][number];

export type Bot = FunctionReturnType<typeof api.projects.members>[number];

export type Post = FunctionReturnType<typeof api.feed.view>[number];

export type Scope = { token: string; projectId: Project["_id"] };

export type StreamItem = FunctionReturnType<typeof api.transcript.read>[number];
