import { verifyPackage } from "./release/package.mts";
import { readFileSync } from "node:fs";
import { releaseDirectory, verifyArtifacts } from "./release/artifacts.mts";
import { verifyInstaller } from "./release/installer.mts";

const args = process.argv.slice(2);
if (
  args.length > 1 ||
  args.some((arg) => !["--built", "--installer"].includes(arg))
)
  throw new Error("请选择 --built、--installer 或不传参数");

// npm run pack writes to the project's default directory. A stale override
// must never make a fresh build appear verified against a different copy.
const dir = releaseDirectory(
  args.includes("--built") ? undefined : process.env.RELEASE_DIR,
);
verifyPackage(dir);
if (args.length) {
  const { version } = JSON.parse(readFileSync("package.json", "utf8"));
  const assets = verifyArtifacts(dir, version);
  for (const asset of assets) console.log(asset.name, asset.size, asset.digest);
  await verifyInstaller(dir, assets[0].path);
}
