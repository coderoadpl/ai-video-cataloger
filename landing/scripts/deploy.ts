import { $ } from "bun";

await $`pnpm build`;
await $`npx -y firebase-tools deploy --only hosting --account kontakt@coderoad.pl`;
