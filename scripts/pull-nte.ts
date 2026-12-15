import { runPhoshcoPuller, type PhoshcoGameConfig } from "./lib/pull-phoshco.ts";

const NTE_CONFIG: PhoshcoGameConfig = {
  game: "nte",
  label: "NTE",
  scriptName: "pull:nte",
  baseCatalogUrl: "https://phoshco.github.io/nte/nte.json",
  skinsCatalogUrl: "https://phoshco.github.io/nte/skins.json",
  repoOwner: "Phoshco",
  repoName: "nte",
  repoBranch: "main",
  directoryPrefix: "nte/",
  starterNames: [],
};

runPhoshcoPuller(NTE_CONFIG, process.argv.slice(2)).catch((err) => {
  console.error(`\n[error] ${(err as Error).message}`);
  process.exitCode = 1;
});
