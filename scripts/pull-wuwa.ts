import { runPhoshcoPuller, type PhoshcoGameConfig } from "./lib/pull-phoshco.ts";

const WUWA_CONFIG: PhoshcoGameConfig = {
  game: "wuwa",
  label: "WuWa",
  scriptName: "pull:wuwa",
  baseCatalogUrl: "https://phoshco.github.io/ww/wuwa.json",
  skinsCatalogUrl: "https://phoshco.github.io/ww/skins.json",
  repoOwner: "Phoshco",
  repoName: "ww",
  repoBranch: "main",
  directoryPrefix: "ww/",
  starterNames: ["Yangyang", "Yangyang Xuanling"],
};

runPhoshcoPuller(WUWA_CONFIG, process.argv.slice(2)).catch((err) => {
  console.error(`\n[error] ${(err as Error).message}`);
  process.exitCode = 1;
});
