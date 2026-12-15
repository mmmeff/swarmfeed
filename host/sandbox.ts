import { execFileSync, spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { mkdir, realpath } from "node:fs/promises";
import { dirname, join, sep } from "node:path";
import { describeFailure } from "./model-stream.ts";

const node =
  process.platform === "darwin"
    ? realpathSync(
        execFileSync("/usr/bin/which", ["node"], { encoding: "utf8" }).trim(),
      )
    : process.execPath;

const seatbelt = `(version 1)
(deny default)
(allow process-fork process-exec)
(allow signal (target same-sandbox))
(allow sysctl-read)
(allow network*)
(allow system-socket)
(allow mach-lookup
  (global-name "com.apple.SystemConfiguration.configd")
  (global-name "com.apple.SystemConfiguration.DNSConfiguration")
  (global-name "com.apple.dnssd.service")
  (global-name "com.apple.SecurityServer")
  (global-name "com.apple.TrustEvaluationAgent")
  (global-name "com.apple.trustd")
  (global-name "com.apple.trustd.agent")
  (global-name "com.apple.ocspd"))
(allow file-read*
  (literal "/private/var/run/mDNSResponder")
  (literal "/private/var/run/resolv.conf") (literal "/private/etc/resolv.conf")
  (literal "/private/etc/hosts") (literal "/private/etc/services") (literal "/private/etc/protocols")
  (subpath "/private/etc/ssl") (literal "/Library/Keychains"))
(allow file-read* (literal "/") (literal "/private/var/select/sh"))
(allow file-read-metadata (literal "/usr") (literal "/dev") (literal "/private"))
(allow file-read-metadata (literal "/var") (literal "/etc"))
(allow file-read-metadata
  (path-ancestors (param "WORKSPACE"))
  (path-ancestors (param "NODE"))
  (path-ancestors (param "NPM_ROOT")))
(allow file-read* file-map-executable
  (literal (param "NODE"))
  (literal (param "NPM")) (subpath (param "NPM_ROOT"))
  (subpath "/Applications/Xcode.app/Contents/Developer/usr")
  (subpath "/bin") (subpath "/sbin") (subpath "/usr/bin") (subpath "/usr/sbin")
  (subpath "/usr/lib") (subpath "/usr/libexec") (subpath "/usr/share") (subpath "/System/Library")
  (subpath "/Library/Developer/CommandLineTools") (subpath "/opt/homebrew/Cellar") (subpath "/opt/homebrew/bin")
  (literal "/dev/urandom") (literal "/dev/random") (literal "/dev/zero") (literal "/dev/fd"))
(allow file-read* file-write* (literal "/dev/null"))
(allow file-read* file-write* file-map-executable (subpath (param "WORKSPACE")))`;

function macProfile(directory: string) {
  return [
    "-D",
    `WORKSPACE=${directory}`,
    "-D",
    `NODE=${node}`,
    "-D",
    `NPM=${join(dirname(node), "npm")}`,
    "-D",
    `NPM_ROOT=${join(dirname(node), "../lib/node_modules/npm")}`,
    "-p",
    seatbelt,
  ];
}

export async function workspace(root: string, directory: string) {
  if (!/^[a-z0-9][a-z0-9._-]*$/iu.test(directory))
    throw new Error("Invalid workspace folder.");

  await mkdir(root, { recursive: true, mode: 0o700 });

  const base = await realpath(root);

  const folder = join(base, directory);

  await mkdir(folder, { recursive: true, mode: 0o700 });

  const path = await realpath(folder);

  const server = await realpath(process.cwd());

  if (
    path !== folder ||
    server === path ||
    server.startsWith(path + sep) ||
    path.startsWith(server + sep)
  )
    throw new Error(
      "Use a dedicated project folder outside the Swarmfeed server, not a symlink.",
    );

  return path;
}

export async function shell(
  directory: string,
  command: string,
  signal: AbortSignal,
  onOutput?: (chunk: string) => Promise<void> | undefined,
) {
  signal.throwIfAborted();

  const mac = process.platform === "darwin";

  if (!mac && process.platform !== "linux")
    throw new Error("No supported project sandbox on this host.");

  const home = mac ? directory : "/work";
  const program = mac ? "/usr/bin/sandbox-exec" : "/usr/bin/bwrap";

  const args = mac
    ? macProfile(directory)
    : [
        "--unshare-all",
        "--share-net",
        "--die-with-parent",
        "--new-session",
        "--ro-bind",
        "/usr",
        "/usr",
        "--ro-bind",
        "/bin",
        "/bin",
        "--ro-bind",
        "/lib",
        "/lib",
        "--ro-bind-try",
        "/lib64",
        "/lib64",
        "--ro-bind-try",
        "/etc/resolv.conf",
        "/etc/resolv.conf",
        "--ro-bind-try",
        "/etc/hosts",
        "/etc/hosts",
        "--ro-bind-try",
        "/etc/ssl",
        "/etc/ssl",
        "--ro-bind-try",
        "/etc/ca-certificates",
        "/etc/ca-certificates",
        "--ro-bind-try",
        "/etc/nsswitch.conf",
        "/etc/nsswitch.conf",
        "--ro-bind-try",
        "/etc/services",
        "/etc/services",
        "--dev",
        "/dev",
        "--proc",
        "/proc",
        "--bind",
        directory,
        home,
        "--chdir",
        home,
      ];

  function spawnFailure(cause: unknown) {
    process.stderr.write(
      JSON.stringify({ event: "shell.spawn_failed", program }) + "\n",
    );

    return new Error(
      `Could not start ${program} in ${directory}: ${describeFailure(cause)}`,
      { cause },
    );
  }

  function launch() {
    try {
      return spawn(program, [...args, "/bin/sh", "-c", command], {
        cwd: directory,
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          PATH: mac
            ? `/Library/Developer/CommandLineTools/usr/bin:/Applications/Xcode.app/Contents/Developer/usr/bin:/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:${dirname(node)}`
            : "/usr/bin:/bin:/usr/sbin:/sbin",
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_ATTR_NOSYSTEM: "1",
          GIT_CEILING_DIRECTORIES: dirname(home),
          HOME: home,
          TMPDIR: home,
          LANG: "C",
        },
      });
    } catch (error) {
      throw spawnFailure(error);
    }
  }

  const child = launch();
  const timeout = AbortSignal.timeout(45_000);
  const cancel = AbortSignal.any([signal, timeout]);

  const { promise, resolve, reject } = Promise.withResolvers<{
    code: number | null;
    termSignal: NodeJS.Signals | null;
  }>();

  function stop() {
    if (!child.pid) return;

    try {
      process.kill(-child.pid, "SIGKILL");
    } catch (error) {
      const code =
        error instanceof Error && "code" in error ? error.code : undefined;

      process.stderr.write(
        JSON.stringify({ event: "shell.stop_failed", pid: child.pid, code }) +
          "\n",
      );

      if (code !== "ESRCH" && code !== "EPERM") reject(error);
    }
  }

  cancel.addEventListener("abort", stop, { once: true });

  let output = "";

  function resume() {
    child.stdout.resume();

    child.stderr.resume();
  }

  function append(chunk: string) {
    const drain = onOutput?.(chunk);

    if (drain) {
      child.stdout.pause();

      child.stderr.pause();

      void drain.then(resume, (error: unknown) => {
        process.stderr.write(
          JSON.stringify({
            event: "shell.recording_failed",
            pid: child.pid,
          }) + "\n",
        );

        stop();

        reject(error);
      });
    }

    output += chunk;

    if (output.length > 32_000)
      output = `${output.slice(0, 16_000)}\n[output truncated]\n${output.slice(-15_980)}`;
  }

  child.stdout.setEncoding("utf8").on("data", append);

  child.stderr.setEncoding("utf8").on("data", append);

  child.once("exit", stop);

  child.once("error", (error) => reject(spawnFailure(error)));

  child.once("close", (code, termSignal) => {
    cancel.removeEventListener("abort", stop);

    resolve({ code, termSignal });
  });

  const { code, termSignal } = await promise;

  signal.throwIfAborted();

  const notice = timeout.aborted
    ? "[command timed out after 45s]"
    : code === null
      ? `[command terminated${termSignal ? ` by ${termSignal}` : " without an exit code"}]`
      : code !== 0 && !output.trim()
        ? `[command exited with code ${code}]`
        : "";

  if (notice) {
    const message = output && !output.endsWith("\n") ? `\n${notice}` : notice;

    output += message;

    await onOutput?.(message);
  }

  return { code: timeout.aborted ? null : code, output };
}
