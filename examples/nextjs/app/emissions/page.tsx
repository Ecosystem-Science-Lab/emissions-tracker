// A page that shows the public report. It reads the committed data files (emissions-tracker.json at
// the app root) and the collector's store, and passes only the rounded public figures on.
// Style it with your own components; this example keeps the markup minimal.
import { buildReport, loadProjectConfig, publicReport, withSourceOptions } from "emissions-tracker";

export const dynamic = "force-dynamic";

const fmt = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: n < 10 ? 2 : n < 100 ? 1 : 0 });

export default async function EmissionsPage() {
  let cfg = await loadProjectConfig();
  // Read the collector's store as well as the committed AI use files.
  if (process.env.EMISSIONS_TRACKER_STORE) cfg = withSourceOptions(cfg, "ai-use", { liveStore: process.env.EMISSIONS_TRACKER_STORE });
  const pub = publicReport(await buildReport(cfg));
  return (
    <main>
      <h1>Our Emissions</h1>
      <p>{fmt(pub.totals.all.shown)} kg CO₂e up to {pub.as_of}.</p>
      {pub.equivalents && <p>{pub.equivalents}</p>}
      <table>
        <thead>
          <tr>
            <th>Year</th>
            {pub.sources.map((s: string) => <th key={s}>{pub.labels[s]}</th>)}
            <th>Total</th>
          </tr>
        </thead>
        <tbody>
          {pub.years.map((y: { year: string; values: Record<string, number>; total: number }) => (
            <tr key={y.year}>
              <th>{y.year}</th>
              {pub.sources.map((s: string) => <td key={s}>{fmt(y.values[s])}</td>)}
              <td>{fmt(y.total)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </main>
  );
}
