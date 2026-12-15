import { useMutation, useQuery } from "convex/react";
import { ExternalLink, KeyRound, LogIn, RefreshCw, X } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { api } from "../../convex/_generated/api.js";
import { providers } from "../../shared/providers.ts";
import type { Command } from "../../shared/provider-commands.ts";
import { Button } from "@/components/ui/button.tsx";
import { focusField, formKeys } from "@/lib/form-keys.ts";
import { fieldValue } from "@/swarm/profile-fields.tsx";
import { useCommand } from "@/swarm/use-command.ts";
import { manageProvider } from "./commands.ts";
import type { GlobalSettingsProps } from "./global-settings.tsx";
import { settingsHref } from "./sections.ts";

export type ProvidersProps = Omit<GlobalSettingsProps, "section">;

type Kind = keyof typeof providers;

const services = [
  "anthropic",
  "openai-codex",
  "vercel-gateway",
  "openrouter",
] as const;

const keys = {
  "vercel-gateway":
    "https://vercel.com/d?to=%2F%5Bteam%5D%2F~%2Fai-gateway%2Fquick-start%3FshowCreateKeyModal%3Dauto&title=Get%20API%20key",
  openrouter: "https://openrouter.ai/settings/keys",
};

export function Providers({ token, projectId, catalog }: ProvidersProps) {
  const accounts = useQuery(api.providers.list, { token });
  const select = useMutation(api.providers.select);
  const [editing, setEditing] = useState<Kind>();
  const [removing, setRemoving] = useState<string>();

  const [feedback, setFeedback] = useState<{
    message: string;
    failed?: boolean | undefined;
  }>();

  const search = useSearchParams();
  const { pending, error, run } = useCommand();

  function submit(input: Command) {
    setFeedback(undefined);

    run(async () => {
      const response = await manageProvider(token, input);

      if (response.redirect) {
        window.location.assign(response.redirect);

        return;
      }

      if (!response.failed) {
        setEditing(undefined);

        setRemoving(undefined);
      }

      setFeedback(response);
    });
  }

  const message = error || feedback?.message;
  const oauth = editing === "anthropic" || editing === "openai-codex";

  return (
    <>
      <main className="surface-raised">
        <div className="core-scroll settings-page">
          <header className="page-header">
            <div>
              <h1>Providers</h1>
              <p className="muted">
                Connect accounts to load their available models. Give each
                subscription a separate name.
              </p>
            </div>
            <Button asChild variant="outline">
              <Link href={settingsHref("harness", projectId)}>
                Harness settings
              </Link>
            </Button>
          </header>
          {search.get("connected") === "codex" &&
            accounts?.some((item) => item.provider === "openai-codex") && (
              <p className="notice">
                You’re using your ChatGPT plan for eligible Codex requests.{" "}
                <a
                  href="https://chatgpt.com/settings/usage"
                  target="_blank"
                  rel="noreferrer"
                >
                  Manage usage
                </a>
              </p>
            )}
          {!editing && message && (
            <p
              role={error || feedback?.failed ? "alert" : undefined}
              className="notice"
            >
              {message}
            </p>
          )}
          <div className="provider-list">
            {services.map((kind) => {
              const connected =
                accounts?.filter((item) => item.provider === kind) ?? [];

              const subscription =
                kind === "anthropic" || kind === "openai-codex";

              const modelCount = catalog.models.filter(
                (model) => model.connection === kind,
              ).length;

              return (
                <section className="provider-group" key={kind}>
                  <div className="provider-title">
                    {subscription ? (
                      <LogIn size={18} />
                    ) : (
                      <KeyRound size={18} />
                    )}
                    <div>
                      <h2>{providers[kind]}</h2>
                      <small>
                        {subscription
                          ? kind === "anthropic"
                            ? "Claude Code OAuth"
                            : "ChatGPT OAuth"
                          : "API key"}
                        {connected.length > 0 && ` · ${modelCount} models`}
                      </small>
                    </div>
                    <div className="actions">
                      {!subscription && (
                        <a
                          className="key-link"
                          href={keys[kind]}
                          rel="noreferrer"
                          target="_blank"
                        >
                          Get API key <ExternalLink size={13} />
                        </a>
                      )}
                      <Button
                        variant={connected.length ? "outline" : "default"}
                        aria-label={`Connect ${providers[kind]}`}
                        disabled={pending}
                        onClick={() => {
                          setFeedback(undefined);

                          setEditing(kind);
                        }}
                      >
                        {connected.length ? "Add account" : "Connect"}
                      </Button>
                    </div>
                  </div>
                  {connected.map((account, index) => (
                    <div className="connection-line" key={account.id}>
                      <div>
                        <strong>{account.label}</strong>{" "}
                        {index === 0 && connected.length > 1 && (
                          <span className="signal">First choice</span>
                        )}
                        <small>
                          {account.models} models ·{" "}
                          {account.limitedUntil === undefined
                            ? "Connected"
                            : account.limitedUntil === 0
                              ? "Usage limit reached. Refresh after reset."
                              : `Limit resets ${new Date(account.limitedUntil).toLocaleString()}`}
                        </small>
                        {kind === "openai-codex" && (
                          <a
                            className="key-link"
                            target="_blank"
                            rel="noreferrer"
                            href="https://chatgpt.com/settings/usage"
                          >
                            Manage usage <ExternalLink size={12} />
                          </a>
                        )}
                      </div>
                      <div className="actions">
                        {removing === account.id ? (
                          <>
                            <Button
                              variant="ghost"
                              onClick={() => setRemoving(undefined)}
                            >
                              Cancel
                            </Button>
                            <Button
                              disabled={pending}
                              onClick={() =>
                                submit({ action: "remove", id: account.id })
                              }
                            >
                              Disconnect {account.label}
                            </Button>
                          </>
                        ) : (
                          <>
                            {index > 0 && (
                              <Button
                                variant="ghost"
                                disabled={pending}
                                onClick={() =>
                                  run(async () => {
                                    await select({ token, id: account.id });
                                  })
                                }
                              >
                                Use first
                              </Button>
                            )}
                            {subscription && (
                              <Button
                                variant="ghost"
                                disabled={pending}
                                onClick={() =>
                                  submit({
                                    action: "authorize",
                                    provider: kind,
                                    id: account.id,
                                    label: account.label,
                                  })
                                }
                              >
                                Sign in again
                              </Button>
                            )}
                            <Button
                              variant="ghost"
                              disabled={pending}
                              onClick={() =>
                                submit({ action: "refresh", id: account.id })
                              }
                            >
                              <RefreshCw />
                              Refresh models
                            </Button>
                            <Button
                              variant="ghost"
                              disabled={pending}
                              onClick={() => setRemoving(account.id)}
                            >
                              Disconnect
                            </Button>
                          </>
                        )}
                      </div>
                    </div>
                  ))}
                  {modelCount > 0 && (
                    <details className="provider-models">
                      <summary>Available models ({modelCount})</summary>
                      <ul>
                        {catalog.models
                          .filter((item) => item.connection === kind)
                          .map((item) => (
                            <li key={item.id}>
                              {item.label}
                              <code>{item.id.slice(kind.length + 1)}</code>
                            </li>
                          ))}
                      </ul>
                    </details>
                  )}
                </section>
              );
            })}
          </div>
          <p className="config-note muted">
            For local or self-hosted endpoints, use{" "}
            <Link href={settingsHref("models", projectId)}>Custom models</Link>.
          </p>
        </div>
      </main>
      {editing && (
        <aside className="inspector" aria-label="Connection details">
          <header className="row">
            <h2>Connect {providers[editing]}</h2>
            <Button
              variant="ghost"
              size="icon"
              aria-label="Close details"
              disabled={pending}
              onClick={() => setEditing(undefined)}
            >
              <X />
            </Button>
          </header>
          <form
            key={editing}
            className="fields"
            ref={focusField}
            onSubmit={(event) => {
              event.preventDefault();

              const data = new FormData(event.currentTarget);
              const label = fieldValue(data, "label");

              if (editing === "anthropic" || editing === "openai-codex")
                submit({ action: "authorize", provider: editing, label });
              else {
                submit({
                  action: "key",
                  provider: editing,
                  key: fieldValue(data, "key"),
                  label,
                });

                event.currentTarget.reset();
              }
            }}
          >
            <label>
              Connection name
              <input
                onKeyDown={(event) =>
                  formKeys(
                    event,
                    pending ? undefined : () => setEditing(undefined),
                  )
                }
                required
                name="label"
                maxLength={64}
                autoComplete="off"
                placeholder="e.g. Work"
              />
            </label>
            {oauth ? (
              <p className="muted">
                {editing === "anthropic"
                  ? "Claude Code opens its sign-in page on this host. Complete authorization in your browser."
                  : "Authorize eligible requests against your ChatGPT plan. You can manage app limits in ChatGPT settings."}
              </p>
            ) : (
              <>
                <label>
                  API key
                  <input
                    onKeyDown={(event) =>
                      formKeys(
                        event,
                        pending ? undefined : () => setEditing(undefined),
                      )
                    }
                    type="password"
                    required
                    name="key"
                    autoComplete="off"
                    maxLength={4096}
                  />
                </label>
                <a
                  className="key-link"
                  target="_blank"
                  rel="noreferrer"
                  href={keys[editing]}
                >
                  Get a {providers[editing]} API key <ExternalLink size={13} />
                </a>
              </>
            )}
            {message && <p role="alert">{message}</p>}
            <Button disabled={pending} type="submit">
              {pending
                ? "Connecting…"
                : editing === "openai-codex"
                  ? "Continue with ChatGPT"
                  : editing === "anthropic"
                    ? "Continue with Claude Code"
                    : "Connect and load models"}
            </Button>
          </form>
        </aside>
      )}
    </>
  );
}
