import type { DemoId } from "@/lib/content/use-cases";
import type { Dictionary } from "@/lib/i18n";
import { CliStream } from "./cli-stream";
import { Collection } from "./collection";
import { OfflineMap } from "./offline-map";
import { PeopleReview } from "./people-review";
import { RenameFolder } from "./rename-folder";
import { Sampling } from "./sampling";
import { TranscriptSearch } from "./transcript-search";
import { Variants } from "./variants";

const demos = {
  rename: RenameFolder,
  sampling: Sampling,
  search: TranscriptSearch,
  collection: Collection,
  map: OfflineMap,
  people: PeopleReview,
  variants: Variants,
  cli: CliStream,
} satisfies Record<DemoId, (props: { dict: Dictionary }) => React.ReactNode>;

export function Demo({ id, dict }: { id: DemoId; dict: Dictionary }) {
  const Component = demos[id];
  return (
    <figure className="demo" data-demo={id}>
      <Component dict={dict} />
      <figcaption>{dict.illustrative}</figcaption>
    </figure>
  );
}
