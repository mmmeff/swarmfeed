import { spawn } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { constants, globSync, lstatSync, statSync } from "node:fs";
import { mkdir, mkdtemp, open, realpath, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";

type Options = {
  target: string;
  output?: string | null;
  width?: number | null;
  height?: number | null;
  waitMs?: number | null;
  script?: string | null;
};

function executable(path: string) {
  const info = statSync(path, { throwIfNoEntry: false });

  return info?.isFile() && (info.mode & 0o111) !== 0;
}

function browser() {
  const installed = [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].find(executable);

  if (installed) return installed;

  const base = process.platform === "darwin" ? "Library/Caches" : ".cache";
  const cache = join(homedir(), base, "ms-playwright");

  const paths = [
    "chromium-*/chrome-mac-*/*.app/Contents/MacOS/Google Chrome for Testing",
    "chromium-*/chrome-mac/Chromium.app/Contents/MacOS/Chromium",
    "chromium-*/chrome-linux*/chrome",
    "chromium_headless_shell-*/*/chrome-headless-shell",
    "chromium_headless_shell-*/*/headless_shell",
  ];

  const cached = globSync(paths, { cwd: cache })
    .map((file) => join(cache, file))
    .find(executable);

  if (!cached) throw new Error("Install Chrome or Chromium to use screen.");

  return cached;
}

const types = new Map([
  [".html", "text/html; charset=utf-8"],
  [".js", "text/javascript"],
  [".mjs", "text/javascript"],
  [".css", "text/css"],
  [".json", "application/json"],
  [".svg", "image/svg+xml"],
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".webp", "image/webp"],
  [".gif", "image/gif"],
  [".wasm", "application/wasm"],
  [".woff2", "font/woff2"],
  [".txt", "text/plain"],
  [".ico", "image/x-icon"],
]);

function workspacePath(root: string, path: string) {
  if (!path.trim() || isAbsolute(path) || /(?:^|\/)\.\.(?:\/|$)|\\/u.test(path))
    throw new Error("Use a relative file path inside the workspace.");

  return join(root, path);
}

async function inside(root: string, path: string) {
  const full = await realpath(path);

  if (full !== root && !full.startsWith(root + sep))
    throw new Error("Screen files must stay inside the workspace.");

  return full;
}

async function outputPath(root: string, output: string) {
  const path = workspacePath(root, output);
  const parent = dirname(path);
  let ancestor = parent;

  while (!lstatSync(ancestor, { throwIfNoEntry: false }))
    ancestor = dirname(ancestor);

  await inside(root, ancestor);

  await mkdir(parent, { recursive: true });

  return join(await inside(root, parent), basename(path));
}

const { O_WRONLY, O_CREAT, O_NOFOLLOW, O_NONBLOCK, O_RDONLY } = constants;

async function save(path: string, bytes: Buffer, signal: AbortSignal) {
  const flags = O_WRONLY | O_CREAT | O_NOFOLLOW | O_NONBLOCK;

  signal.throwIfAborted();

  await using file = await open(path, flags, 0o600);

  const info = await file.stat();

  if (!info.isFile() || info.nlink !== 1)
    throw new Error("Choose a regular screenshot file.");

  await file.truncate();

  await file.writeFile(bytes, { signal });
}

async function serve(root: string, req: IncomingMessage, res: ServerResponse) {
  if (
    req.headers.host !== `127.0.0.1:${req.socket.localPort}` ||
    !req.url?.startsWith("/") ||
    !["GET", "HEAD"].includes(req.method ?? "")
  )
    throw new Error("Invalid screen request.");

  const path = decodeURIComponent(req.url.slice(1).split("?")[0] ?? "");

  const full = await inside(root, workspacePath(root, path));

  await using file = await open(full, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);

  if (!(await file.stat()).isFile()) throw new Error("Not a regular file.");

  const type = types.get(extname(path).toLowerCase());

  res.setHeader("Content-Type", type ?? "application/octet-stream");

  await pipeline(file.createReadStream({ autoClose: false }), res);
}

function staticServer(root: string) {
  return createServer((request, response) => {
    void serve(root, request, response).catch((error: unknown) => {
      const missing =
        error instanceof Error && "code" in error && error.code === "ENOENT";

      const notFound = request.url === "/favicon.ico" ? 204 : 404;
      const status = missing ? notFound : 403;

      process.stderr.write(
        JSON.stringify({ event: "screen.static", status }) + "\n",
      );

      if (!response.headersSent) response.writeHead(status).end();
      else response.destroy();
    });
  });
}

async function resolveTarget(
  root: string,
  target: string,
  server: Server,
  signal: AbortSignal,
) {
  if (/^[a-z][a-z0-9+.-]*:/iu.test(target)) {
    if (!/^http:\/\/(?:127\.0\.0\.1|localhost):\d+(?:[/?#]|$)/iu.test(target))
      throw new Error("Use an HTTP URL on 127.0.0.1 or localhost with a port.");

    return new URL(target).href;
  }

  const full = await inside(root, workspacePath(root, target));

  if (!statSync(full).isFile())
    throw new Error("Choose a workspace HTML file.");

  await once(server.listen(0, "127.0.0.1"), "listening", { signal });

  const address = server.address();

  if (!address || typeof address === "string")
    throw new Error("Could not serve the workspace.");

  return `http://127.0.0.1:${address.port}/${target.split("/").map(encodeURIComponent).join("/")}`;
}

const text = z.string().optional();

const remote = z.object({ value: z.unknown().optional(), description: text });

const exception = z.object({ text: z.string(), exception: remote.optional() });

const log = z.object({ level: z.string(), text: z.string(), url: text });

const message = z.object({
  id: z.number().optional(),
  method: text,
  error: z.object({ message: z.string() }).optional(),
  result: z.unknown().optional(),
  params: z
    .object({
      type: text,
      args: z.array(remote).optional(),
      entry: log.optional(),
      exceptionDetails: exception.optional(),
    })
    .optional(),
});

function protocol(socket: WebSocket, signal: AbortSignal) {
  const events = new EventEmitter();
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  let id = 0;

  function pageError(details: z.infer<typeof exception>) {
    const detail = details.exception?.description ?? details.text;

    if (pageErrors.length < 20) pageErrors.push(detail.slice(0, 1000));
  }

  socket.addEventListener("message", ({ data }) => {
    if (typeof data !== "string") return;

    const msg = message.parse(JSON.parse(data));
    const { method, params } = msg;

    if (msg.id) events.emit(String(msg.id), msg.error?.message, msg.result);

    if (method === "Page.loadEventFired") events.emit("load");

    if (method === "Runtime.exceptionThrown" && params?.exceptionDetails)
      pageError(params.exceptionDetails);

    if (consoleErrors.length >= 20) return;

    if (method === "Runtime.consoleAPICalled" && params?.type === "error") {
      const args = params.args?.map((a) => a.description ?? String(a.value));

      if (args) consoleErrors.push(args.join(" ").slice(0, 1000));
    }

    const entry = params?.entry;

    if (method === "Log.entryAdded" && entry?.level === "error")
      consoleErrors.push(
        `${entry.text} ${entry.url ?? ""}`.trim().slice(0, 1000),
      );
  });

  async function send(method: string, params?: object) {
    const reply = once(events, String(++id), { signal });

    socket.send(JSON.stringify({ id, method, params }));

    const response: unknown[] = await reply;

    if (typeof response[0] === "string")
      throw new Error(`${method}: ${response[0]}`);

    return response[1];
  }

  async function navigate(url: string) {
    const loaded = once(events, "load", { signal });

    const navigation = send("Page.navigate", { url }).then((reply) => {
      const { errorText } = z.object({ errorText: text }).parse(reply);

      if (errorText) throw new Error(`Could not load page: ${errorText}`);

      return reply;
    });

    await Promise.all([loaded, navigation]);
  }

  async function evaluate(expression: string) {
    const reply = await send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });

    const { result, exceptionDetails } = z
      .object({ result: remote, exceptionDetails: exception.optional() })
      .parse(reply);

    if (exceptionDetails) {
      pageError(exceptionDetails);

      return undefined;
    }

    return result.value;
  }

  return { send, navigate, evaluate, consoleErrors, pageErrors };
}

async function pageSocket(port: string, signal: AbortSignal) {
  const response = await fetch(
    `http://127.0.0.1:${port}/json/new?about:blank`,
    { method: "PUT", signal, redirect: "error" },
  );

  const { webSocketDebuggerUrl } = z
    .object({ webSocketDebuggerUrl: z.string() })
    .parse(await response.json());

  return new WebSocket(webSocketDebuggerUrl);
}

function serialize(value: unknown) {
  if (value === undefined) return undefined;

  const json = JSON.stringify(value);

  return Buffer.byteLength(json) <= 8192
    ? json
    : JSON.stringify(`${json.slice(0, 1300)}… [truncated]`);
}

async function render(
  root: string,
  url: string,
  options: Options,
  profile: string,
  cancel: AbortSignal,
) {
  const width = Math.min(1920, Math.max(320, options.width ?? 1280));
  const height = Math.min(1440, Math.max(240, options.height ?? 800));
  const waitMs = Math.min(5000, Math.max(0, options.waitMs ?? 250));
  const disconnected = new AbortController();
  const signal = AbortSignal.any([cancel, disconnected.signal]);

  signal.throwIfAborted();

  const chrome = spawn(
    browser(),
    [
      "--headless=new",
      "--disable-gpu",
      "--enable-webgl",
      "--use-angle=swiftshader-webgl",
      "--disable-dev-shm-usage",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-networking",
      "--password-store=basic",
      "--use-mock-keychain",
      "--proxy-server=http://blocked.invalid",
      "--proxy-bypass-list=<-loopback>;127.0.0.1;localhost",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1",
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      `--window-size=${width},${height}`,
      "about:blank",
    ],
    {
      stdio: ["ignore", "ignore", "pipe"],
      env: { HOME: profile, TMPDIR: profile, PATH: "/usr/bin:/bin" },
    },
  );

  const closed = Promise.withResolvers<void>();

  chrome.once("close", () => {
    disconnected.abort(new Error("Chrome exited."));

    closed.resolve();
  });

  let socket: WebSocket | undefined;

  try {
    const ready = once(chrome, "debugPort", { signal });
    const endpoint = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//u;
    let stderr = "";

    function listen(chunk: string) {
      stderr = (stderr + chunk).slice(-4096);

      const port = endpoint.exec(stderr)?.[1];

      if (port) {
        chrome.stderr.off("data", listen);

        chrome.emit("debugPort", port);
      }
    }

    chrome.stderr.setEncoding("utf8").on("data", listen);

    const [port] = z.tuple([z.string()]).parse(await ready);

    socket = await pageSocket(port, signal);

    socket.addEventListener("close", () =>
      disconnected.abort(new Error("Chrome disconnected.")),
    );

    await once(socket, "open", { signal });

    const page = protocol(socket, signal);
    const metrics = { width, height, deviceScaleFactor: 2, mobile: false };

    await Promise.all([
      page.send("Browser.setDownloadBehavior", { behavior: "deny" }),
      page.send("Page.enable"),
      page.send("Runtime.enable"),
      page.send("Log.enable"),
      page.send("Emulation.setDeviceMetricsOverride", metrics),
    ]);

    await page.navigate(url);

    if (waitMs > 0) await delay(waitMs, undefined, { signal });

    const result = options.script
      ? serialize(await page.evaluate(options.script))
      : undefined;

    const title = await page.evaluate("document.title");

    if (options.output) {
      const png = { format: "png" };

      const reply = await page.send("Page.captureScreenshot", png);

      const { data } = z.object({ data: z.string() }).parse(reply);

      const path = await outputPath(root, options.output);

      await save(path, Buffer.from(data, "base64"), signal);
    }

    return {
      url,
      title: typeof title === "string" ? title : "",
      width,
      height,
      ...(options.output ? { screenshot: options.output } : {}),
      consoleErrors: page.consoleErrors,
      pageErrors: page.pageErrors,
      ...(result !== undefined ? { result } : {}),
    };
  } finally {
    socket?.close();

    chrome.kill("SIGTERM");

    const force = setTimeout(() => chrome.kill("SIGKILL"), 1000);

    await closed.promise;

    clearTimeout(force);
  }
}

export async function captureScreen(
  directory: string,
  options: Options,
  signal: AbortSignal,
) {
  const cancel = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);

  cancel.throwIfAborted();

  const root = await realpath(directory);

  if (options.output) workspacePath(root, options.output);

  const server = staticServer(root);

  const profile = await mkdtemp(join(tmpdir(), "swarmfeed-screen-"));

  try {
    const url = await resolveTarget(root, options.target, server, cancel);

    return await render(root, url, options, profile, cancel);
  } finally {
    if (server.listening) server.close().closeAllConnections();

    await rm(profile, { recursive: true, force: true });
  }
}
