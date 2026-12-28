// Reads the text of the website's service pages (public pages, GET only) so the assistant can answer from them.
//   node scripts/tools/fetchServiceText.js http://localhost:3020 [--show /services/retubing]
// Writes scripts/data/chat-services.json: [{ path, title, text }]. Run it again after the services pages change.
const fs = require('fs');
const path = require('path');
const ROUTES = `/onsite-controlled-bolting-services /onsite-machining-services /onsite-machining-services/circular-milling /onsite-machining-services/flange-facing /onsite-machining-services/laser-tracking /onsite-machining-services/line-boring /onsite-machining-services/linear-gantry-cnc-milling /onsite-machining-services/magnetic-drilling-machine /onsite-machining-services/on-site-milling /onsite-machining-services/onsite-drilling-tapping /onsite-machining-services/pipeline-coldcutting-and-bevelling /onsite-machining-services/portable-water-jet-cutting /onsite-machining-services/shaft-turning /onsite-machining-services/spark-erosion /process-and-pipeline-services /process-and-pipeline-services/dewatering-and-dry-air-flushing-services /process-and-pipeline-services/hydro-jetting-services /process-and-pipeline-services/hydro-testing-services /process-and-pipeline-services/lube-oil-flushing-services /process-and-pipeline-services/nitrogen-helium-leak-testing-services /process-and-pipeline-services/nitrogen-purging-preservation-services /process-and-pipeline-services/pneumatic-testing /retubing /specialized-engineering-services /specialized-engineering-services/emergency-pipeline-repair-clamp /specialized-engineering-services/hot-tapping-and-line-stopping /specialized-engineering-services/online-leak-sealing /specialized-engineering-services/pipe-freezing /tool-calibration /tool-dry-rental /tool-repair`.split(' ');

const dec = (s) => s.replace(/&amp;/g, '&').replace(/&#x27;|&apos;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ');
function extract(html) {
  const title = dec((/<title>([^<]*)<\/title>/i.exec(html) || [])[1] || '').replace(/\s*\|.*$/, '').trim();
  let main = (/<main[\s\S]*?<\/main>/i.exec(html) || [html])[0];
  main = main.replace(/<(script|style|svg|noscript|nav|footer|header|form|button|select)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/(p|div|li|h[1-6]|section|tr|br)>/gi, '\n').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ' ');
  const lines = dec(main).split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter((l) => l.length > 1);
  const seen = new Set();
  const out = lines.filter((l) => (seen.has(l) ? false : seen.add(l)));
  return { title, text: out.join('\n') };
}

(async () => {
  const origin = process.argv[2] || 'http://localhost:3020';
  const showArg = process.argv.includes('--show') ? process.argv[process.argv.indexOf('--show') + 1] : '';
  const show = showArg && '/' + showArg.replace(/^.*?(services\/)/, '$1');
  const list = show ? [show] : ROUTES.map((r) => `/services${r}`);
  const rows = [];
  for (const p of list) {
    const res = await fetch(origin + p, { headers: { 'user-agent': 'tritorc-chat-indexer' } });
    if (!res.ok) { console.error(p, res.status); continue; }
    const { title, text } = extract(await res.text());
    rows.push({ path: p, title, text });
    if (show) { console.log(title, '\n', text); return; }
    console.log(p, text.length);
  }
  fs.writeFileSync(path.join(__dirname, '..', 'data', 'chat-services.json'), JSON.stringify(rows, null, 1));
})().catch((e) => { console.error(e.message); process.exit(1); });
