export const dynamic = "force-dynamic";

import { GROUPS } from "@/lib/downloads";

/** Every download in one place. Each link is a file of every row as of now. */
export default function DownloadsPage() {
  return (
    <>
      <h1>Downloads</h1>
      <p className="small secondary">Every report and table the scout keeps, as a file of every row as of now: CSV opens in Excel, Google Sheets or Numbers; JSON Lines is for reading by an AI. Paper only; not investment advice.</p>
      <p><a className="button primary" href="/api/export/all" download>Download everything (zip)</a> <span className="small muted">· every file below in one zip folder, with a list of what is in it; it takes a minute or two to gather.</span></p>
      {GROUPS.map((g) => (
        <section className="card" key={g.title}>
          <h2>{g.title}</h2>
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            {g.items.map(([href, label, about]) => (
              <li key={href} style={{ margin: "6px 0" }}><a href={href} download>{label}</a> <span className="small muted">· {about}</span></li>
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}
