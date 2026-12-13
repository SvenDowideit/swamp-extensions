/**
 * Unit tests for the nvm extension's pure helpers: platform detection, paths,
 * version comparison, spec resolution, shell-block maintenance and the NVM for
 * Windows output parsing. No network, no subprocesses.
 *
 * @module
 */
import { assertEquals, assertThrows } from "jsr:@std/assert@1";
import {
  applyShellBlock,
  classifySpec,
  compareVersions,
  defaultAliasTarget,
  defaultNvmDir,
  defaultProfileFiles,
  detectOs,
  distinctVersions,
  expandHome,
  gitCloneArgs,
  installerArch,
  isExactVersion,
  isPosix,
  joinPath,
  needsUpgrade,
  type NodeRelease,
  nodeVersionsDir,
  normaliseVersion,
  nvmExePath,
  nvmShPath,
  parseReleaseIndex,
  parseRemoteTags,
  parseWindowsEnvJson,
  parseWindowsListOutput,
  posixNvmScript,
  pruneCandidates,
  quotePosix,
  resolveSpec,
  resolveSpecs,
  SHELL_BLOCK_BEGIN,
  SHELL_BLOCK_END,
  shellBlock,
  sortVersionsDesc,
  summariseResolutions,
  versionsFromDirNames,
  windowsInstallerArgs,
  windowsInstallerAsset,
  withV,
} from "./nvm_shared.ts";

/** A small slice of the Node.js release index, newest first. */
const INDEX: NodeRelease[] = [
  { version: "23.1.0", date: "2024-10-25", lts: false, security: false },
  { version: "22.22.2", date: "2025-01-01", lts: "Jod", security: true },
  { version: "22.20.0", date: "2024-10-01", lts: "Jod", security: false },
  { version: "21.7.3", date: "2024-04-10", lts: false, security: false },
  { version: "20.19.1", date: "2024-11-20", lts: "Iron", security: false },
  { version: "18.20.8", date: "2024-10-30", lts: "Hydrogen", security: false },
];

Deno.test("detectOs maps the host tokens and rejects the rest", () => {
  assertEquals(detectOs("linux"), "linux");
  assertEquals(detectOs("darwin"), "darwin");
  assertEquals(detectOs("macos"), "darwin");
  assertEquals(detectOs("win32"), "windows");
  assertEquals(detectOs("Windows"), "windows");
  assertEquals(detectOs("freebsd"), null);
  assertEquals(detectOs(""), null);
  assertEquals(isPosix("linux"), true);
  assertEquals(isPosix("darwin"), true);
  assertEquals(isPosix("windows"), false);
});

Deno.test("paths resolve per platform", () => {
  const env = {
    HOME: "/home/me",
    USERPROFILE: "C:\\Users\\me",
    LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local",
  };
  assertEquals(expandHome("~/.nvm", env), "/home/me/.nvm");
  assertEquals(expandHome("~", env), "/home/me");
  assertEquals(expandHome("/opt/nvm", env), "/opt/nvm");
  assertEquals(expandHome("", env), "");
  assertEquals(
    joinPath("linux", "/home/me", ".nvm", "versions"),
    "/home/me/.nvm/versions",
  );
  assertEquals(joinPath("windows", "C:\\nvm", "nvm.exe"), "C:\\nvm\\nvm.exe");
  assertEquals(defaultNvmDir("linux", env), "/home/me/.nvm");
  assertEquals(
    defaultNvmDir("linux", { HOME: "/home/me", NVM_DIR: "/opt/nvm" }),
    "/opt/nvm",
  );
  assertEquals(
    defaultNvmDir("windows", env),
    "C:\\Users\\me\\AppData\\Local\\Author Software\\nvm",
  );
  assertEquals(
    defaultNvmDir("windows", { USERPROFILE: "C:\\Users\\me" }),
    "C:\\Users\\me\\AppData\\Local\\Author Software\\nvm",
  );
  assertEquals(nvmShPath("linux", "/home/me/.nvm"), "/home/me/.nvm/nvm.sh");
  assertEquals(nvmExePath("windows", "C:\\nvm"), "C:\\nvm\\nvm.exe");
  assertEquals(
    nodeVersionsDir("linux", "/home/me/.nvm"),
    "/home/me/.nvm/versions/node",
  );
  assertEquals(nodeVersionsDir("windows", "C:\\nvm"), "C:\\nvm");
});

Deno.test("version helpers compare and order numerically", () => {
  assertEquals(normaliseVersion(" v22.1.0 "), "22.1.0");
  assertEquals(withV("22.1.0"), "v22.1.0");
  assertEquals(isExactVersion("22.1.0"), true);
  assertEquals(isExactVersion("22.1"), false);
  assertEquals(compareVersions("22.10.0", "22.9.9"), 1);
  assertEquals(compareVersions("v20.1.0", "20.1.0"), 0);
  assertEquals(compareVersions("20.1.0", "20.1.1"), -1);
  assertEquals(sortVersionsDesc(["20.1.0", "22.0.0", "18.20.8"]), [
    "22.0.0",
    "20.1.0",
    "18.20.8",
  ]);
  assertEquals(
    versionsFromDirNames(["v22.20.0", "alias", "v20.19.1", ".cache", "node"]),
    ["22.20.0", "20.19.1"],
  );
});

Deno.test("classifySpec accepts the documented forms and rejects the rest", () => {
  assertEquals(classifySpec("lts")?.kind, "lts");
  assertEquals(classifySpec("LTS/*")?.kind, "lts");
  assertEquals(classifySpec("lts/iron")?.kind, "lts-line");
  assertEquals(classifySpec("lts-iron")?.ltsName, "iron");
  assertEquals(classifySpec("22")?.kind, "major");
  assertEquals(classifySpec("22")?.major, 22);
  assertEquals(classifySpec("22.5")?.kind, "major-minor");
  assertEquals(classifySpec("22.5.1")?.kind, "exact");
  assertEquals(classifySpec("v22.5.1")?.kind, "exact");
  assertEquals(classifySpec("latest")?.kind, "latest");
  assertEquals(classifySpec("node")?.kind, "latest");
  assertEquals(classifySpec("")?.kind, "latest");
  assertEquals(classifySpec("nonsense"), null);
  assertEquals(classifySpec("22.x"), null);
  assertEquals(classifySpec("lts/"), null);
});

Deno.test("parseReleaseIndex keeps real versions newest first", () => {
  const releases = parseReleaseIndex([
    { version: "v20.19.1", date: "2024-11-20", lts: "Iron", security: false },
    { version: "v22.22.2", date: "2025-01-01", lts: "Jod", security: true },
    { version: "not-a-version", lts: false },
    null,
  ]);
  assertEquals(releases.map((r) => r.version), ["22.22.2", "20.19.1"]);
  assertEquals(releases[0].lts, "Jod");
  assertEquals(releases[0].security, true);
  assertEquals(parseReleaseIndex({}), []);
});

Deno.test("resolveSpec resolves every spec kind against the index", () => {
  assertEquals(resolveSpec("latest", INDEX)?.version, "23.1.0");
  assertEquals(resolveSpec("lts", INDEX)?.version, "22.22.2");
  assertEquals(resolveSpec("lts", INDEX)?.lts, "Jod");
  assertEquals(resolveSpec("lts/iron", INDEX)?.version, "20.19.1");
  assertEquals(resolveSpec("lts/hydrogen", INDEX)?.version, "18.20.8");
  assertEquals(resolveSpec("22", INDEX)?.version, "22.22.2");
  assertEquals(resolveSpec("22.20", INDEX)?.version, "22.20.0");
  assertEquals(resolveSpec("v22.20.0", INDEX)?.version, "22.20.0");
  assertEquals(resolveSpec("18.20.8", INDEX)?.version, "18.20.8");
  // An exact version that does not exist must not be invented.
  assertEquals(resolveSpec("22.99.99", INDEX), null);
  assertEquals(resolveSpec("19", INDEX), null);
  assertEquals(resolveSpec("lts/argon", INDEX), null);
});

Deno.test("resolveSpecs dedupes, keeps order and reports each miss", () => {
  const { resolutions, errors } = resolveSpecs(
    ["lts", "22", "bogus", "19"],
    INDEX,
  );
  assertEquals(resolutions.map((r) => r.spec), ["lts", "22"]);
  assertEquals(resolutions.map((r) => r.version), ["22.22.2", "22.22.2"]);
  assertEquals(distinctVersions(resolutions), ["22.22.2"]);
  assertEquals(errors.length, 2);
  assertEquals(errors[0].spec, "bogus");
  assertEquals(errors[1].spec, "19");
  assertEquals(
    summariseResolutions(resolutions),
    "lts -> v22.22.2 (Jod), 22 -> v22.22.2 (Jod)",
  );
});

Deno.test("pruneCandidates keeps the wanted set only", () => {
  assertEquals(
    pruneCandidates(["22.22.2", "20.19.1", "18.20.8"], ["22.22.2"]),
    ["20.19.1", "18.20.8"],
  );
  assertEquals(pruneCandidates([], ["22.22.2"]), []);
  assertEquals(pruneCandidates(["22.22.2"], ["22.22.2"]), []);
});

Deno.test("defaultAliasTarget reads the first meaningful line", () => {
  assertEquals(defaultAliasTarget("# comment\nlts/*\n"), "lts/*");
  assertEquals(defaultAliasTarget("v22.22.2\n"), "v22.22.2");
  assertEquals(defaultAliasTarget(""), "");
});

Deno.test("defaultProfileFiles follows the current shell", () => {
  assertEquals(
    defaultProfileFiles("linux", { HOME: "/home/me", SHELL: "/bin/bash" }),
    ["/home/me/.bashrc"],
  );
  assertEquals(
    defaultProfileFiles("darwin", { HOME: "/Users/me", SHELL: "/bin/zsh" }),
    ["/Users/me/.zshrc"],
  );
  assertEquals(
    defaultProfileFiles("linux", { HOME: "/home/me", SHELL: "/usr/bin/fish" }),
    ["/home/me/.zshrc", "/home/me/.bashrc"],
  );
  assertEquals(defaultProfileFiles("windows", { HOME: "C:\\me" }), []);
});

Deno.test("shellBlock is delimited and applyShellBlock is idempotent", () => {
  const block = shellBlock("/home/me/.nvm");
  assertEquals(block.startsWith(SHELL_BLOCK_BEGIN), true);
  assertEquals(block.endsWith(SHELL_BLOCK_END), true);
  assertEquals(block.includes('export NVM_DIR="/home/me/.nvm"'), true);
  // The block must not break out of its own quoting.
  assertEquals(shellBlock("/home/me/.nvm").includes("$HOME"), false);

  const added = applyShellBlock("export EDITOR=vim\n", block);
  assertEquals(added.action, "added");
  assertEquals(added.text.includes("export EDITOR=vim"), true);
  assertEquals(added.text.includes(SHELL_BLOCK_BEGIN), true);

  const again = applyShellBlock(added.text, block);
  assertEquals(again.action, "unchanged");
  assertEquals(again.text, added.text);

  const moved = applyShellBlock(added.text, shellBlock("/opt/nvm"));
  assertEquals(moved.action, "replaced");
  assertEquals(moved.text.includes("/opt/nvm"), true);
  assertEquals(moved.text.includes("/home/me/.nvm"), false);
  assertEquals(moved.text.split(SHELL_BLOCK_BEGIN).length, 2);
});

Deno.test("parseWindowsEnvJson digs out the install root and versions", () => {
  const parsed = parseWindowsEnvJson({
    installation: { version: "v2.0.1", installPath: "C:\\Program Files\\nvm" },
    versionManagement: {
      mode: "Shim",
      activeVersion: "v22.22.2",
      installRoot: "C:\\Users\\me\\AppData\\Local\\Author Software\\nvm",
    },
  });
  assertEquals(parsed.nvmVersion, "2.0.1");
  assertEquals(parsed.activeVersion, "22.22.2");
  assertEquals(
    parsed.installRoot,
    "C:\\Users\\me\\AppData\\Local\\Author Software\\nvm",
  );
  assertEquals(parsed.mode, "shim");
  assertEquals(parseWindowsEnvJson(null).installRoot, "");
  assertEquals(
    parseWindowsEnvJson({ installation: { version: "junk" } }).nvmVersion,
    "",
  );
});

Deno.test("parseWindowsListOutput reads versions, active and default", () => {
  const parsed = parseWindowsListOutput(
    "* 24.1.0    (default)\n  22.14.0\n  20.19.1\n\n  no installs\n",
  );
  assertEquals(parsed.installed, ["24.1.0", "22.14.0", "20.19.1"]);
  assertEquals(parsed.activeVersion, "24.1.0");
  assertEquals(parsed.defaultVersion, "24.1.0");
  const empty = parseWindowsListOutput("No versions installed.");
  assertEquals(empty.installed, []);
  assertEquals(empty.defaultVersion, "");
});

Deno.test("Windows installer argv is silent and never passes /DIR", () => {
  const args = windowsInstallerArgs({
    allowDegradedAcls: true,
    officialNode: "adopt",
  });
  assertEquals(args.includes("/VERYSILENT"), true);
  assertEquals(args.includes("/SUPPRESSMSGBOXES"), true);
  assertEquals(args.includes("/NORESTART"), true);
  assertEquals(args.includes("/OFFICIALNODE=adopt"), true);
  assertEquals(args.includes("/ALLOWDEGRADEDACLS=1"), true);
  // /DIR is ignored by the community installer and stops it with NVM4100.
  assertEquals(args.some((a) => a.startsWith("/DIR")), false);

  const drop = windowsInstallerArgs({
    allowDegradedAcls: false,
    officialNode: "drop",
  });
  assertEquals(drop.includes("/OFFICIALNODE=drop"), true);
  assertEquals(drop.includes("/ALLOWDEGRADEDACLS=1"), false);
});

Deno.test("installer asset names and architectures match the release", () => {
  assertEquals(
    windowsInstallerAsset("2.0.1", "x86_64"),
    "nvm-2.0.1-x64-setup.exe",
  );
  assertEquals(
    windowsInstallerAsset("v2.0.1", "aarch64"),
    "nvm-2.0.1-arm64-setup.exe",
  );
  assertEquals(installerArch("aarch64"), "arm64");
  assertEquals(installerArch("arm64"), "arm64");
  assertEquals(installerArch("x86_64"), "x64");
  assertEquals(installerArch(""), "x64");
});

Deno.test("parseRemoteTags orders nvm tags and ignores other refs", () => {
  const output = [
    "abc\trefs/tags/v0.40.4",
    "def\trefs/tags/v0.42.0",
    "ghi\trefs/tags/v0.4.0",
    "jkl\trefs/heads/master",
    "mno\trefs/tags/vnext",
  ].join("\n");
  assertEquals(parseRemoteTags(output), ["0.42.0", "0.40.4", "0.4.0"]);
  assertEquals(parseRemoteTags(""), []);
});

Deno.test("posixNvmScript sources nvm.sh and never activates implicitly", () => {
  const script = posixNvmScript("/home/me/.nvm", ["install", "22.22.2"]);
  assertEquals(script.includes("export NVM_DIR='/home/me/.nvm'"), true);
  assertEquals(script.includes(". '/home/me/.nvm/nvm.sh' --no-use"), true);
  assertEquals(script.endsWith("nvm install 22.22.2"), true);
  // A path with a space must stay quoted.
  const spaced = posixNvmScript("/home/me/my nvm", ["install", "22.22.2"]);
  assertEquals(spaced.includes("'/home/me/my nvm'"), true);
  assertEquals(quotePosix("it's"), "'it'\\''s'");
});

Deno.test("git clone argv pins the tag and needsUpgrade compares versions", () => {
  assertEquals(
    gitCloneArgs(
      "https://github.com/nvm-sh/nvm.git",
      "/home/me/.nvm",
      "0.42.0",
    ),
    [
      "clone",
      "--depth",
      "1",
      "--branch",
      "v0.42.0",
      "https://github.com/nvm-sh/nvm.git",
      "/home/me/.nvm",
    ],
  );
  assertEquals(needsUpgrade("", "2.0.1"), true);
  assertEquals(needsUpgrade("2.0.0", "2.0.1"), true);
  assertEquals(needsUpgrade("2.0.1", "2.0.1"), false);
  assertEquals(needsUpgrade("2.1.0", "2.0.1"), false);
  assertEquals(needsUpgrade("2.0.1", ""), false);
});

Deno.test("assertThrows is wired for a negative control", () => {
  assertThrows(() => {
    throw new Error("nope");
  });
});
