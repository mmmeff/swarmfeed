import { ConvexError } from "convex/values";

export function operator(token: string) {
  if (!token || token !== process.env["SWARMFEED_OPERATOR"])
    throw new ConvexError("Reload Swarmfeed to reconnect to this host.");
}

export function host(token: string) {
  if (!token || token !== process.env["SWARMFEED_HOST"])
    throw new ConvexError("Host authorization required.");
}
