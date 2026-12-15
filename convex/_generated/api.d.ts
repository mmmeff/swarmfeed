/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as access from "../access.js";
import type * as activity from "../activity.js";
import type * as algorithm_activity from "../algorithm/activity.js";
import type * as algorithm_engine from "../algorithm/engine.js";
import type * as algorithm_feedback from "../algorithm/feedback.js";
import type * as app from "../app.js";
import type * as catalog from "../catalog.js";
import type * as chat from "../chat.js";
import type * as cleanup from "../cleanup.js";
import type * as conversation_inbox from "../conversation/inbox.js";
import type * as conversation_journal from "../conversation/journal.js";
import type * as conversation_messages from "../conversation/messages.js";
import type * as conversation_recovery from "../conversation/recovery.js";
import type * as env from "../env.js";
import type * as feed from "../feed.js";
import type * as harness from "../harness.js";
import type * as media_files from "../media/files.js";
import type * as members from "../members.js";
import type * as orchestrator from "../orchestrator.js";
import type * as projects from "../projects.js";
import type * as providers from "../providers.js";
import type * as records from "../records.js";
import type * as runner from "../runner.js";
import type * as settings from "../settings.js";
import type * as threads from "../threads.js";
import type * as timeline from "../timeline.js";
import type * as transcript from "../transcript.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  access: typeof access;
  activity: typeof activity;
  "algorithm/activity": typeof algorithm_activity;
  "algorithm/engine": typeof algorithm_engine;
  "algorithm/feedback": typeof algorithm_feedback;
  app: typeof app;
  catalog: typeof catalog;
  chat: typeof chat;
  cleanup: typeof cleanup;
  "conversation/inbox": typeof conversation_inbox;
  "conversation/journal": typeof conversation_journal;
  "conversation/messages": typeof conversation_messages;
  "conversation/recovery": typeof conversation_recovery;
  env: typeof env;
  feed: typeof feed;
  harness: typeof harness;
  "media/files": typeof media_files;
  members: typeof members;
  orchestrator: typeof orchestrator;
  projects: typeof projects;
  providers: typeof providers;
  records: typeof records;
  runner: typeof runner;
  settings: typeof settings;
  threads: typeof threads;
  timeline: typeof timeline;
  transcript: typeof transcript;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {};
