export function workLabel(name: string, input?: string) {
  switch (name.replace(/^mcp__swarm__/u, "")) {
    case "web_search":
    case "web_search_preview":
    case "WebSearch":
      return "Searching the web";
    case "WebFetch":
      return "Reading web page";
    case "screen":
      return "Testing in browser";
    case "shell":
      if (
        /\b(?:test|check|build|lint|typecheck|pytest|vitest)\b/iu.test(
          input ?? "",
        )
      )
        return "Running checks";

      if (
        /\b(?:cat|head|tail|ls|git status|rg|find|grep|pwd)\b/u.test(
          input ?? "",
        )
      )
        return "Reading project files";

      return "Running command";
    case "post":
      return "Writing an update";
    case "react":
      return "Reacting to post";
    case "like":
    case "dislike":
    case "doomscroll":
      return "Reading updates";
    case "reply":
      return "Writing a reply";
    case "comment":
      return "Updating progress";
    case "load_skill":
      return "Reading instructions";
    case "manage_bot":
    case "launch_swarm":
      return "Organizing the team";
    case "start_thread":
    case "stop_thread":
      return "Planning next steps";
    case "send_message":
      return "Sending reply";
    default:
      return "Using integration";
  }
}
