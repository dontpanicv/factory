import daemonArm64 from "../../../node_modules/@earendil-works/pi-env/bin/pi-env-linux-arm64/pi-env" with {
  type: "file",
};
import daemonX64 from "../../../node_modules/@earendil-works/pi-env/bin/pi-env-linux-x64/pi-env" with {
  type: "file",
};
import { isReservedEnv } from "../../shared/server/env.ts";

/**
 * The hands of an agent: a box that runs its tools. The agent itself (Pi Durable, the model calls,
 * the secrets of Factory) stays in the Factory process and reaches the box only through a pi-env
 * daemon. A provider makes boxes and the shared resources that boxes can reach; `docker()` is the
 * first one. All work in a box (checkouts, skills, tools) goes through the daemon, so another
 * provider needs only these methods.
 */

export interface BoxSpec {
  /** Environment variables of the box: the agent's secrets. */
  readonly env: Readonly<Record<string, string>>;
  /** Names the box. The same id gives the same box. */
  readonly id: string;
  /** The image, or empty for the provider's own. */
  readonly image: string;
  /** The shared resources that the box can reach, each by its name as the host name. */
  readonly resources: readonly string[];
}

export interface Box {
  /** The command that starts the pi-env daemon in the box. */
  readonly daemon: readonly string[];
  readonly id: string;
  /** The directory in the box where the repositories are. */
  readonly workspace: string;
}

export interface ResourceSpec {
  readonly command: string;
  /** A container that runs already. Empty: the provider starts a container from `image`. */
  readonly container: string;
  readonly env: Readonly<Record<string, string>>;
  readonly image: string;
  readonly name: string;
}

export interface SandboxProvider {
  /** The host of a box that runs, where this process reaches its ports. Null when it does not run. */
  readonly address: (id: string) => Promise<string | null>;
  /** The ids of the boxes that exist. */
  readonly boxes: () => Promise<string[]>;
  readonly kind: string;
  /** Remove a shared resource and its container, with the data in it. A container that Factory did not start only leaves the resource's network. */
  readonly resourceDown: (spec: ResourceSpec) => Promise<void>;
  /** The state of each shared resource: `running`, `exited`, or `stopped` when sandboxes cannot reach it. */
  readonly resourceStates: (
    specs: readonly ResourceSpec[]
  ) => Promise<Record<string, string>>;
  /** Stop a shared resource and keep its container, so its data stays. A container that Factory did not start only leaves the resource's network. */
  readonly resourceStop: (spec: ResourceSpec) => Promise<void>;
  /** Start a shared resource, if it does not run. A stopped container starts again when it has the same settings; with changed settings it is made again. */
  readonly resourceUp: (spec: ResourceSpec) => Promise<void>;
  /** Make the box, or find it again, with the daemon in it. */
  readonly start: (spec: BoxSpec) => Promise<Box>;
  readonly stop: (id: string) => Promise<void>;
}

export const DEFAULT_IMAGE = "factory-sandbox:3";
const ADDRESS_TTL_MS = 5000;

/** The Factory image: small, with what an agent needs for a Git repository, and Bun and Python for its checks. */
const DOCKERFILE = `FROM debian:bookworm-slim
RUN apt-get update \\
 && apt-get install -y --no-install-recommends git curl ca-certificates openssh-client ripgrep jq unzip python3 iptables \\
 && rm -rf /var/lib/apt/lists/*
RUN curl -fsSL https://bun.sh/install | bash \\
 && ln -s /root/.bun/bin/bun /usr/local/bin/bun \\
 && ln -s /root/.bun/bin/bun /usr/local/bin/bunx
WORKDIR /workspace
CMD ["sleep", "infinity"]
`;

const DAEMON_PATH = "/usr/local/bin/pi-env";
const RESOURCE = "factory-res-";

/** The variables of a box or a resource, without those that would change the `docker` CLI itself (saved before the API refused them). */
const containerEnv = (env: Readonly<Record<string, string>> = {}) =>
  Object.fromEntries(
    Object.entries(env).filter(([name]) => !isReservedEnv(name))
  );

const run = async (
  args: readonly string[],
  options: {
    readonly env?: Readonly<Record<string, string>>;
    readonly stdin?: Blob;
  } = {}
) => {
  const child = Bun.spawn(["docker", ...args], {
    env: { ...process.env, ...containerEnv(options.env) },
    stderr: "pipe",
    stdin: options.stdin ?? "ignore",
    stdout: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { code, stderr: stderr.trim(), stdout: stdout.trim() };
};

const must = async (
  args: readonly string[],
  options?: Parameters<typeof run>[1]
) => {
  const result = await run(args, options);
  if (result.code !== 0) {
    throw new Error(
      `docker ${args[0]} ${args[1] ?? ""}: ${result.stderr || result.stdout || `exit ${result.code}`}`
    );
  }
  return result.stdout;
};

/** `-e NAME` for each variable: Docker takes the value from its own environment, not from the command line. */
const envFlags = (env: Readonly<Record<string, string>>) =>
  Object.keys(containerEnv(env)).flatMap((name) => ["-e", name]);

const state = async (container: string) => {
  const result = await run([
    "inspect",
    "--format",
    "{{.State.Status}}",
    container,
  ]);
  return result.code === 0 ? result.stdout : null;
};

const ensureImage = async (image: string) => {
  if (
    image === DEFAULT_IMAGE &&
    (await run(["image", "inspect", image])).code !== 0
  ) {
    await must(["build", "-q", "-t", image, "-"], {
      stdin: new Blob([DOCKERFILE]),
    });
  }
};

/** Docker's own address ranges when `docker info` names none (Docker Engine's defaults). */
const DOCKER_POOLS = ["172.16.0.0/12", "192.168.0.0/16"];
const CHAIN = "FACTORY-BOX";
const WHITESPACE = /\s+/u;

/** The address ranges of Docker's networks on this host: the default pools and the default bridge. */
const dockerRanges = async () => {
  const info = await run(["info", "--format", "{{json .DefaultAddressPools}}"]);
  const pools = (JSON.parse(info.stdout || "null") as { Base: string }[] | null)
    ?.map((pool) => pool.Base)
    .filter((base) => base !== "");
  const bridge = await run([
    "network",
    "inspect",
    "bridge",
    "--format",
    "{{range .IPAM.Config}}{{.Subnet}} {{end}}",
  ]);
  return [
    ...(pools === undefined || pools.length === 0 ? DOCKER_POOLS : pools),
    ...bridge.stdout.split(" ").filter((subnet) => subnet !== ""),
  ];
};

/** The subnets of Docker networks, by their names. */
const subnetsOf = async (networks: readonly string[]) =>
  networks.length === 0
    ? []
    : (
        await must([
          "network",
          "inspect",
          ...networks,
          "--format",
          "{{range .IPAM.Config}}{{.Subnet}} {{end}}",
        ])
      )
        .split(WHITESPACE)
        .filter((subnet) => subnet !== "");

/**
 * The firewall of a box, in its network namespace: the box may not open connections to other containers
 * (other boxes, resources of other agents), only to the networks of its own resources and to the internet.
 * Docker networks alone do not do this: OrbStack routes between all of them. A helper container with
 * NET_ADMIN writes the rules; the box itself has no NET_ADMIN, so its code cannot change them.
 */
const firewallScript = (
  blocked: readonly string[],
  allowed: readonly string[]
) =>
  (["iptables", "ip6tables"] as const)
    .flatMap((tool) => {
      const v6 = tool === "ip6tables";
      const only = (ranges: readonly string[]) =>
        ranges.filter((range) => range.includes(":") === v6);
      // No IPv6 range to block (Docker's defaults): no ip6tables, which fails on a host without IPv6.
      if (only(blocked).length === 0) {
        return [];
      }
      return [
        `${tool} -N ${CHAIN} 2>/dev/null || ${tool} -F ${CHAIN}`,
        `${tool} -C OUTPUT -j ${CHAIN} 2>/dev/null || ${tool} -I OUTPUT -j ${CHAIN}`,
        // Answers to connections from outside (the preview from the host) go out.
        `${tool} -A ${CHAIN} -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN`,
        ...only(allowed).map(
          (range) => `${tool} -A ${CHAIN} -d ${range} -j RETURN`
        ),
        ...only(blocked).map(
          (range) => `${tool} -A ${CHAIN} -d ${range} -j REJECT`
        ),
      ];
    })
    .join(" && ");

/** A short hash of what makes a resource's container: a changed one needs a new container. `docker inspect` shows the same values. */
const settingsOf = (spec: ResourceSpec) =>
  new Bun.CryptoHasher("sha256")
    .update(
      JSON.stringify([
        spec.image,
        spec.command,
        Object.entries(spec.env).sort(([a], [b]) => a.localeCompare(b)),
      ])
    )
    .digest("hex")
    .slice(0, 16);

const ensureNetwork = async (
  network: string,
  options: readonly string[] = []
) => {
  if ((await run(["network", "inspect", network])).code === 0) {
    return;
  }
  const made = await run(["network", "create", ...options, network]);
  // Two starts at the same time: the other one made it.
  if (
    made.code !== 0 &&
    (await run(["network", "inspect", network])).code !== 0
  ) {
    throw new Error(`docker network create: ${made.stderr || made.stdout}`);
  }
};

const deployDaemon = async (container: string) => {
  if ((await run(["exec", container, "test", "-x", DAEMON_PATH])).code === 0) {
    return;
  }
  const machine = await must(["exec", container, "uname", "-m"]);
  const daemon =
    machine === "aarch64" || machine === "arm64" ? daemonArm64 : daemonX64;
  await must(
    [
      "exec",
      "-i",
      container,
      "sh",
      "-c",
      `cat > ${DAEMON_PATH} && chmod +x ${DAEMON_PATH}`,
    ],
    { stdin: Bun.file(daemon) }
  );
};

/**
 * Boxes and shared resources as Docker containers on this computer. Each shared resource has its
 * own network, and a box joins only the networks of the resources that its agent can use.
 * `instance` names the Factory whose boxes these are: Factories that share a Docker do not touch
 * each other's boxes.
 */
export const docker = (instance: string): SandboxProvider => {
  // Short: with an OrbStack host name, the container name is one DNS label (63 characters at most).
  const BOX = `fbox-${instance}-`;
  const LABEL = `factory.instance=${instance}`;
  /** The network of all boxes of this Factory. Its boxes cannot reach each other (no inter-container traffic), and they are not on Docker's default bridge with other containers. They reach the internet, and the host reaches them. */
  const BOXES = `fbox-${instance}`;
  let ranges: Promise<string[]> | null = null;
  /** The firewall of a box (`firewallScript`). The Factory image has iptables, so it runs the rules for any image of a box. */
  const isolate = async (container: string, resources: readonly string[]) => {
    await ensureImage(DEFAULT_IMAGE);
    ranges ??= dockerRanges();
    const [blocked, allowed] = await Promise.all([
      ranges,
      subnetsOf(resources.map((name) => `${RESOURCE}${name}`)),
    ]);
    await must([
      "run",
      "--rm",
      "--label",
      "factory=firewall",
      "--network",
      `container:${container}`,
      "--cap-add",
      "NET_ADMIN",
      DEFAULT_IMAGE,
      "sh",
      "-c",
      firewallScript(blocked, allowed),
    ]);
  };
  // OrbStack gives each container a host name on macOS, and does not route the container IPs of Docker.
  const orbstack = run(["info", "--format", "{{.OperatingSystem}}"])
    .then((info) => info.stdout === "OrbStack")
    .catch(() => false);
  // A page of a dev server loads hundreds of files at once: they share one lookup. `stop` forgets the box first.
  const addresses = new Map<
    string,
    { readonly address: Promise<string | null>; readonly at: number }
  >();
  const lookUp = async (id: string) => {
    const container = `${BOX}${id}`;
    const found = await run([
      "inspect",
      "--format",
      "{{if .State.Running}}{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}{{end}}",
      container,
    ]);
    const ip = found.code === 0 ? found.stdout.split(" ")[0] : undefined;
    if (ip === undefined || ip === "") {
      // A box that does not run yet can start at any time.
      addresses.delete(id);
      return null;
    }
    return (await orbstack) ? `${container}.orb.local` : ip;
  };
  return {
    // shortcut: other engines need a route to the container IPs (Linux has one; Docker Desktop does not). Publish ports there.
    address: (id) => {
      const known = addresses.get(id);
      if (known !== undefined && Date.now() - known.at < ADDRESS_TTL_MS) {
        return known.address;
      }
      const address = lookUp(id);
      addresses.set(id, { address, at: Date.now() });
      return address;
    },
    boxes: async () => {
      const names = await must([
        "ps",
        "-a",
        "--filter",
        `label=${LABEL}`,
        "--format",
        "{{.Names}}",
      ]);
      return names === ""
        ? []
        : names.split("\n").map((name) => name.slice(BOX.length));
    },
    kind: "docker",
    resourceDown: async (spec) => {
      const network = `${RESOURCE}${spec.name}`;
      await (spec.container === ""
        ? run(["rm", "-f", network])
        : run(["network", "disconnect", network, spec.container]));
      // The network goes too, when no box is on it.
      await run(["network", "rm", network]);
    },
    resourceStates: async (specs) => {
      const states = await Promise.all(
        specs.map(async (spec) => {
          const network = `${RESOURCE}${spec.name}`;
          if (spec.container === "") {
            return [spec.name, (await state(network)) ?? "stopped"] as const;
          }
          // A container of someone else: sandboxes reach it only while it is on the resource's network.
          const joined = await run([
            "inspect",
            "--format",
            `{{if index .NetworkSettings.Networks "${network}"}}{{.State.Status}}{{end}}`,
            spec.container,
          ]);
          return [
            spec.name,
            joined.stdout === "" ? "stopped" : joined.stdout,
          ] as const;
        })
      );
      return Object.fromEntries(states);
    },
    resourceStop: async (spec) => {
      const network = `${RESOURCE}${spec.name}`;
      await (spec.container === ""
        ? run(["stop", network])
        : run(["network", "disconnect", network, spec.container]));
    },
    resourceUp: async (spec) => {
      const container = `${RESOURCE}${spec.name}`;
      await ensureNetwork(container);
      if (spec.container !== "") {
        const joined = await run([
          "network",
          "connect",
          "--alias",
          spec.name,
          container,
          spec.container,
        ]);
        if (joined.code !== 0 && !joined.stderr.includes("already exists")) {
          throw new Error(`docker network connect: ${joined.stderr}`);
        }
        return;
      }
      const settings = `factory.settings=${settingsOf(spec)}`;
      const now = await state(container);
      if (now !== null) {
        const label = await run([
          "inspect",
          "--format",
          '{{index .Config.Labels "factory.settings"}}',
          container,
        ]);
        // A container from before the label keeps its data: it counts as the same.
        if (
          label.stdout === "" ||
          `factory.settings=${label.stdout}` === settings
        ) {
          if (now !== "running") {
            await must(["start", container]);
          }
          return;
        }
        // The settings changed: a new container. Data that is not in a volume is lost.
        await must(["rm", "-f", container]);
      }
      await must(
        [
          "run",
          "-d",
          "--name",
          container,
          "--label",
          "factory=resource",
          "--label",
          settings,
          "--network",
          container,
          "--network-alias",
          spec.name,
          "--restart",
          "unless-stopped",
          ...envFlags(spec.env),
          spec.image,
          ...(spec.command.trim() === "" ? [] : ["sh", "-c", spec.command]),
        ],
        { env: spec.env }
      );
    },
    start: async (spec) => {
      const container = `${BOX}${spec.id}`;
      const now = await state(container);
      if (now === null) {
        const image = spec.image === "" ? DEFAULT_IMAGE : spec.image;
        await ensureImage(image);
        await ensureNetwork(BOXES, [
          "--opt",
          "com.docker.network.bridge.enable_icc=false",
        ]);
        await must(
          [
            "run",
            "-d",
            "--init",
            "--name",
            container,
            "--label",
            "factory=box",
            "--label",
            LABEL,
            // Docker makes the directory when the image has none.
            "--workdir",
            "/workspace",
            "--network",
            BOXES,
            ...envFlags(spec.env),
            image,
            "sleep",
            "infinity",
          ],
          { env: spec.env }
        );
        await Promise.all(
          spec.resources.map((name) =>
            must(["network", "connect", `${RESOURCE}${name}`, container])
          )
        );
      } else if (now !== "running") {
        await must(["start", container]);
      }
      // Each start: a restarted container has a new network namespace, without the rules.
      await isolate(container, spec.resources);
      await deployDaemon(container);
      return {
        daemon: ["docker", "exec", "-i", container, DAEMON_PATH],
        id: spec.id,
        workspace: "/workspace",
      };
    },
    stop: async (id) => {
      addresses.delete(id);
      await run(["rm", "-f", `${BOX}${id}`]);
    },
  };
};
