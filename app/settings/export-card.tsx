import { Card } from "../components/blocks";
import { ListBox } from "../components/lists";

const FILES = [
  { file: "all", name: "All data", kind: "JSON" },
  { file: "meals", name: "Meals", kind: "CSV" },
  { file: "weight", name: "Weight", kind: "CSV" },
  { file: "metrics", name: "Water and steps", kind: "CSV" },
  { file: "gym", name: "Gym sets", kind: "CSV" },
  { file: "tasks", name: "Tasks", kind: "CSV" },
  { file: "shopping", name: "Shopping", kind: "CSV" },
  { file: "wishlist", name: "Wishlist", kind: "CSV" },
] as const;

/** The user's data as downloads (D-087): everything as JSON, or one CSV per area. Plain links to the signed-in export route. */
export function ExportCard() {
  return (
    <Card id="export-title" title="Export">
      <ListBox className="entries">
        {FILES.map(({ file, name, kind }) => (
          <div className="entry-row" key={file}>
            <div>
              <strong className="item-name">{name}</strong> <span className="muted">({kind})</span>
            </div>
            <a className="item-link export-link" href={`/api/export?file=${file}`} download aria-label={`Download ${name} (${kind})`}>
              Download
            </a>
          </div>
        ))}
      </ListBox>
    </Card>
  );
}
