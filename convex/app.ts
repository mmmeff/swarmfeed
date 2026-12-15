import { v } from "convex/values";

import { appName } from "../shared/app.ts";
import { query } from "./_generated/server.js";

export const name = query({
  args: {},
  returns: v.string(),
  handler: () => appName,
});
