#!/usr/bin/env node
// Command line entry point.
//
//   vdc organize <media-root> [--dry-run]   scan and move duplicates into review folders
//   vdc serve    [media-root] [--port N]    open the review interface
//   vdc status   <media-root>               print what is currently under review
//   vdc report   <media-root>               write a text report next to the state
//   vdc adopt    <media-root> [--apply]     take over an existing _duplicados review layout
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { analyze } from "./dedup.mjs";
import { statePaths } from "./inventory.mjs";
import { organize, readState } from "./organize.mjs";
import { startServer } from "./server.mjs";
import { adoptLegacy, hasLegacyLayout } from "./adopt.mjs";

function parseArgs(argv) {
  const positional = [];
  const flags = new Map();
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token.startsWith("--")) {
      const [key, inline] = token.slice(2).split("=");
      if (inline !== undefined) {
        flags.set(key, inline);
      } else if (argv[index + 1] !== undefined && !argv[index + 1].startsWith("--")) {
        flags.set(key, argv[index + 1]);
        index += 1;
      } else {
        flags.set(key, true);
      }
    } else {
      positional.push(token);
    }
  }
  return { positional, flags };
}

const usage = `video-duplicate-cleaner

  vdc organize <media-root> [--dry-run]   scan and move duplicates into review folders
  vdc serve    [media-root] [--port N]    open the review interface (folder optional)
  vdc status   <media-root>               print what is currently under review
  vdc report   <media-root>               write a text report
  vdc adopt    <media-root> [--apply]     take over an existing _duplicados review layout

Options
  --dry-run   show what organize would move, without moving anything
  --port N    port for serve (default: random free port)
  --host H    interface for serve (default: 127.0.0.1)
`;

const progress = ({ phase, done, total }) => {
  if (total <= 1) return;
  if (done % 50 !== 0 && done !== total) return;
  process.stderr.write(`\r  ${phase}: ${done}/${total}   `);
  if (done === total) process.stderr.write("\n");
};

const formatMb = (bytes) => `${(bytes / 1024 ** 2).toFixed(1)} MB`;

async function commandOrganize(root, flags) {
  const dryRun = flags.get("dry-run") === true;
  process.stderr.write(`Scanning ${root}\n`);
  const analysis = await analyze(root, {}, progress);

  process.stderr.write(
    `Scanned ${analysis.count} files · ${analysis.stats.identicalGroups} identical groups · ` +
      `${analysis.stats.nearGroups} near groups · ${analysis.emptyFiles.length} empty files\n`,
  );

  const result = await organize(root, analysis, { apply: !dryRun, onProgress: progress });

  if (dryRun) {
    console.log(`Dry run: ${result.plan.length} files would move into review folders.`);
    const byGroup = new Map();
    for (const move of result.plan) byGroup.set(move.groupId, (byGroup.get(move.groupId) ?? 0) + 1);
    for (const [groupId, count] of [...byGroup.entries()].slice(0, 20)) console.log(`  ${groupId}: ${count} files`);
    if (byGroup.size > 20) console.log(`  … and ${byGroup.size - 20} more groups`);
    return 0;
  }

  console.log(`Moved ${result.applied} files into ${analysis.groups.length} review folders.`);
  console.log(`State: ${statePaths(root).state}`);
  if (result.missing.length > 0) {
    console.log(`${result.missing.length} files were gone before they could be moved:`);
    for (const entry of result.missing.slice(0, 10)) console.log(`  ${entry.groupId}/${entry.name}`);
  }
  console.log(`\nNext: vdc serve ${root}`);
  return 0;
}

async function commandServe(rootOrNull, flags) {
  const port = Number(flags.get("port") ?? 0);
  const host = String(flags.get("host") ?? "127.0.0.1");
  const instance = await startServer({ root: rootOrNull, port, host, logRequests: flags.get("quiet") !== true });

  if (rootOrNull === null) {
    console.log("No folder chosen yet — pick one in the interface.");
  } else {
    const state = await readState(rootOrNull);
    if (state.groups.length === 0) {
      console.log(`No review groups in ${rootOrNull} yet: press "Scan folder" in the interface.`);
    } else {
      console.log(`Reviewing ${state.groups.length} groups from ${rootOrNull}`);
    }
  }

  console.log(`Open ${instance.url}`);
  console.log("Press Ctrl+C to stop.");
  const shutdown = async () => {
    await instance.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  return new Promise(() => {});
}

async function commandStatus(root) {
  const state = await readState(root);
  const files = state.groups.reduce((sum, group) => sum + group.members.length, 0);
  const bytes = state.groups.reduce((sum, group) => sum + group.members.reduce((inner, member) => inner + (member.size ?? 0), 0), 0);
  console.log(`root:        ${root}`);
  console.log(`groups:      ${state.groups.length}`);
  console.log(`files:       ${files}`);
  console.log(`under review: ${formatMb(bytes)}`);
  console.log(`in trash:    ${state.trash.length} files (${formatMb(state.trash.reduce((sum, entry) => sum + (entry.size ?? 0), 0))})`);
  for (const group of state.groups.slice(0, 15)) {
    console.log(`  ${group.id}  ${group.kind}  ${group.members.length} copies  suggested: ${group.suggestion}`);
  }
  if (state.groups.length > 15) console.log(`  … and ${state.groups.length - 15} more groups`);
  return 0;
}

async function commandReport(root) {
  const state = await readState(root);
  const lines = [
    "video-duplicate-cleaner report",
    `root: ${root}`,
    `generated: ${new Date().toISOString()}`,
    "",
    `groups: ${state.groups.length}`,
  ];
  for (const group of state.groups) {
    lines.push("", `${group.id} | ${group.kind} | suggested: ${group.suggestion}`, `  ${group.evidence}`);
    for (const member of group.members) {
      lines.push(`    ${formatMb(member.size ?? 0).padStart(10)}  ${member.name}`);
    }
  }
  const paths = statePaths(root);
  await mkdir(paths.base, { recursive: true });
  const target = join(paths.base, "report.txt");
  await writeFile(target, lines.join("\n"));
  console.log(`Wrote ${target}`);
  return 0;
}

async function commandAdopt(root, flags) {
  if (!hasLegacyLayout(root)) {
    console.error(`No _duplicados/restructure-manifest.json under ${root}`);
    return 1;
  }
  const apply = flags.get("apply") === true;
  const result = await adoptLegacy(root, { apply });
  const files = result.state.groups.reduce((sum, group) => sum + group.members.length, 0);
  console.log(`Adopted ${result.state.groups.length} groups (${files} files).`);
  if (result.skipped.length > 0) {
    console.log(`${result.skipped.length} entries skipped:`);
    for (const entry of result.skipped.slice(0, 10)) console.log(`  ${entry.groupId}/${entry.name} (${entry.reason})`);
  }
  if (!apply) {
    console.log(`Dry run: ${result.moves.length} files would move into .vdc/review/. Re-run with --apply.`);
    return 0;
  }
  console.log(`Moved ${result.applied} files into .vdc/review/.`);
  console.log(`\nNext: vdc serve ${root}`);
  return 0;
}

async function main() {
  const { positional, flags } = parseArgs(process.argv.slice(2));
  const [command, target] = positional;

  if (command === undefined || flags.has("help") || command === "help") {
    console.log(usage);
    return 0;
  }
  if (target === undefined && command !== "serve") {
    console.error("A media root is required.\n");
    console.log(usage);
    return 2;
  }

  // `serve` may start with no folder: the interface then asks for one.
  const root = target === undefined ? null : resolve(target);
  if (root !== null && !existsSync(root)) {
    console.error(`No such directory: ${root}`);
    return 2;
  }

  switch (command) {
    case "organize":
      return commandOrganize(root, flags);
    case "serve":
      return commandServe(root, flags);
    case "status":
      return commandStatus(root);
    case "report":
      return commandReport(root);
    case "adopt":
      return commandAdopt(root, flags);
    default:
      console.error(`Unknown command: ${command}\n`);
      console.log(usage);
      return 2;
  }
}

main()
  .then((code) => {
    if (typeof code === "number") process.exitCode = code;
  })
  .catch((error) => {
    console.error(error.stack ?? error.message);
    process.exitCode = 1;
  });
