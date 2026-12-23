// One team entry per website service (text read from the live service pages, see scripts/tools/fetchServiceText.js),
// and a "What to ask for" entry per service and per product category: what the team needs to know before it can quote.
// Sources: the service pages themselves where they say what to send; the company document "Chat Formats for Chat Channels"
// (TEPL/MKTW/F/01) for bolting, cutting, facing, hot tapping and tube tools; everything marked DRAFT was written from the
// product or service name and normal practice and needs the team to confirm it. Load with: node scripts/chatSeedKnowledge.js
const fs = require('fs');
const path = require('path');

const DOC = 'Chat Formats for Chat Channels (TEPL/MKTW/F/01)';
const DRAFT = 'DRAFT from the product or service name and normal practice: the team should confirm';
const PAGE = 'the website service page';
const TAIL = 'Ask one or two of these at a time, skip what the visitor already told you, and do not block anyone who does not know a detail: the team can fill it in.';

// [service path, name, [questions], source]
const SERVICES = [
  ['/services/onsite-controlled-bolting-services', 'On-site controlled bolting', ['Is it a service (our crew does the bolting) or a product (torque wrenches, tensioners, flange tools)?', 'Joint list, or flange size and class, bolt or stud size and number of bolts per joint', 'Torque or tension target', 'Site location and dates'], PAGE + ' ("a joint list or a few basic details are enough to start")'],
  ['/services/onsite-machining-services/circular-milling', 'Circular milling', ['Ring ID and OD, band width', 'Material', 'How much must be removed, and the flatness or runout needed', 'Drawings and site photos if they have them', 'Location'], PAGE + ' ("What information is needed for a quote?")'],
  ['/services/onsite-machining-services/flange-facing', 'On-site flange facing', ['Pipe outer diameter and pipe material', 'Type of flange, flange class and design standard (for example ANSI B16.5)', 'Damage on the flange face', 'Gasket type', 'Service or machine purchase or rental', 'Location'], DOC + ', Pipe Flange Facing'],
  ['/services/onsite-machining-services/laser-tracking', 'Laser tracking and alignment measurement', ['What must be measured (for example a crane rail, a machine, a structure)', 'Size or length and the accuracy needed', 'Drawings or job details', 'Location'], DRAFT],
  ['/services/onsite-machining-services/line-boring', 'Line boring', ['Bore diameters and how many bores', 'Bore length and whether they must share one centreline', 'Material', 'Is one bore damaged or the whole group?', 'Drawings and location'], PAGE + ' ("a few basic bore details are enough")'],
  ['/services/onsite-machining-services/linear-gantry-cnc-milling', 'Linear gantry CNC milling', ['What must be milled and the dimensions', 'Material', 'Drawings or job details', 'Location'], DRAFT],
  ['/services/onsite-machining-services/magnetic-drilling-machine', 'Magnetic drilling machines', ['Service (our crew drills) or machine supply?', 'Hole sizes and number of holes', 'Material and thickness', 'Location'], PAGE + ' ("tell us the hole sizes and material")'],
  ['/services/onsite-machining-services/on-site-milling', 'On-site milling', ['Features to be milled and their dimensions, or thread details', 'Material', 'Drawings', 'Service or machine purchase or rental', 'Location'], PAGE + ' ("a few basic feature details are enough")'],
  ['/services/onsite-machining-services/onsite-drilling-tapping', 'On-site drilling and tapping', ['Drawings and material', 'Hole quantity and size, depth', 'PCD or hole coordinates, thread details', 'Photos and site access', 'Location'], PAGE + ' ("What should we send for assessment?")'],
  ['/services/onsite-machining-services/pipeline-coldcutting-and-bevelling', 'Pipeline cold cutting and bevelling', ['Pipe diameter', 'Pipe thickness', 'Pipe material', 'Bevel type or angle needed', 'Service or machine purchase or rental', 'Location'], DOC + ', Pipe Cutting and Beveling'],
  ['/services/onsite-machining-services/portable-water-jet-cutting', 'Portable water jet cutting', ['Material and thickness', 'What must be cut: shape, length, quantity', 'Drawings or photos', 'Site conditions and location'], DRAFT],
  ['/services/onsite-machining-services/shaft-turning', 'Shaft turning', ['Journal or shaft diameter and length', 'The damage or what must be restored', 'Material', 'Drawings or job details', 'Location'], PAGE + ' ("a few basic journal details are enough")'],
  ['/services/onsite-machining-services/spark-erosion', 'Spark erosion (broken tap or stud removal)', ['What is stuck or broken (tap, drill, stud, bolt) and its size', 'Material it is stuck in', 'Earlier removal attempts', 'Photos', 'Location'], PAGE + ' ("include earlier attempts")'],
  ['/services/process-and-pipeline-services/dewatering-and-dry-air-flushing-services', 'Dewatering and dry air flushing', ['Pipeline length and diameter', 'What is in the line now and how dry it must be (dew point target)', 'Location'], PAGE + ' ("a few basic pipeline details") plus ' + DRAFT],
  ['/services/process-and-pipeline-services/hydro-jetting-services', 'Hydro jetting', ['What is to be cleaned (tube bundle, pipes, vessel) and its size', 'The type of fouling or deposit', 'Data sheet if they have it', 'Location'], PAGE + ' plus ' + DRAFT],
  ['/services/process-and-pipeline-services/hydro-testing-services', 'Hydro testing', ['Test pressure and the code or standard', 'Pipe or vessel size and length (or volume)', 'Test medium and the water source on site', 'Location and dates'], PAGE + ' ("a few basic test details") plus ' + DRAFT],
  ['/services/process-and-pipeline-services/lube-oil-flushing-services', 'Lube oil flushing', ['Which system (turbine, compressor) and the oil type', 'System drawings', 'The cleanliness target (NAS or ISO class)', 'Location'], PAGE + ' ("share system drawings") plus ' + DRAFT],
  ['/services/process-and-pipeline-services/nitrogen-helium-leak-testing-services', 'Nitrogen and helium leak testing', ['Line list or the lines to be tested and their sizes', 'Test pressure and the leak rate required', 'Location'], PAGE + ' ("a line list or a few basic details") plus ' + DRAFT],
  ['/services/process-and-pipeline-services/nitrogen-purging-preservation-services', 'Nitrogen purging and preservation', ['What is to be purged or preserved (pipeline, vessel) and its size or volume', 'The purity or dew point target and how long it must be preserved', 'Location'], DRAFT],
  ['/services/process-and-pipeline-services/pneumatic-testing', 'Pneumatic testing', ['Test pressure and standard', 'Pipe size and length', 'Location'], DRAFT],
  ['/services/retubing', 'Heat exchanger retubing', ['Tube outer diameter', 'Tube thickness (BWG or mm)', 'Tube sheet thickness', 'Tube material', 'Number of tubes', 'Data sheet if they have it, and location'], DOC + ', Tube Tools, and ' + PAGE],
  ['/services/specialized-engineering-services/emergency-pipeline-repair-clamp', 'Emergency pipeline repair clamps', ['Supply and install, or clamp supply only?', 'Pipe diameter and the defect (leak, crack, corrosion) and its size', 'Line pressure, temperature and medium', 'Location'], PAGE + ' ("Tell us the pipe and defect")'],
  ['/services/specialized-engineering-services/hot-tapping-and-line-stopping', 'Hot tapping and line stopping', ['Service or product (machines, fittings)?', 'Pipe diameter in inches, tap size and number of taps', 'Purpose of the tapping or line stoppling', 'Line pressure and line medium', 'Orientation of the tapping (bottom-up, top-down, angled, horizontal, straight or lateral)'], DOC + ', Hot Tapping'],
  ['/services/specialized-engineering-services/online-leak-sealing', 'Online leak sealing', ['Photos of the leak', 'Where it is leaking (flange, valve, pipe) and the size', 'Medium, pressure and temperature', 'Service or product (enclosures, sealants, injection equipment)?', 'Location'], PAGE + ' ("Photos and a few basic details") plus ' + DRAFT],
  ['/services/specialized-engineering-services/pipe-freezing', 'Pipe freezing', ['Line size', 'Pipe material', 'Fluid in the line', 'Line pressure', 'Location (including offshore)'], PAGE + ' ("Send us the line size, material, fluid, and pressure")'],
  ['/services/tool-calibration', 'Tool calibration', ['Tool type (torque wrench, tensioner, pump, gauge)', 'Brand, model and quantity', 'Capacity or range', 'Which standard or certificate is needed'], PAGE + ' plus ' + DRAFT],
  ['/services/tool-dry-rental', 'Tool dry rental', ['Tool type', 'Bolt or pipe size range', 'Torque or load targets', 'Quantity', 'Start date and duration', 'Site location'], PAGE + ' ("Tell us the tool type, bolt or pipe size range, torque or load targets, quantity, start date and duration")'],
  ['/services/tool-repair', 'Tool repair', ['Brand and model', 'Serial number if known', 'The fault: what is happening with the tool'], PAGE + ' ("brand, model and fault")'],
];

// [category path, name, [questions], source]
const PRODUCTS = [
  ['/torque-wrenches', 'Torque wrenches', ['Nut across flat size', 'Bolt or stud size', 'Minimum and maximum torque', 'Type of drive: hydraulic, pneumatic, electrical, battery or manual', 'Number of bolts'], DOC + ', Torqueing'],
  ['/bolt-tensioners', 'Bolt tensioners', ['Nut across flat size', 'Bolt or stud size', 'Tensioning force required', 'Number of bolts'], DOC + ', Tensioning'],
  ['/Hydraulic-Torque-and-Tension-Pumps', 'Hydraulic torque and tension pumps and power packs', ['Which tool the pump or power pack will drive (torque wrench or bolt tensioner) and how many at the same time', 'What pressure range you need (for example 700 bar for torque wrenches, up to 1,500 bar for tensioners)', 'Power: electric (voltage and phase) or air-driven (air supply)', 'Where it will be used (on site, workshop, hazardous zone)'], DRAFT],
  ['/cylinder-powerpacks-pumps', 'Cylinder powerpacks and pumps', ['What it will power (cylinders, tools)', 'What pressure range and flow you need', 'Single or double acting', 'Power: electric (voltage and phase), pneumatic or petrol'], DRAFT],
  ['/single-acting-cylinders', 'Single acting cylinders', ['Capacity (tonnes)', 'Stroke', 'Application and working space'], DRAFT],
  ['/double-acting-cylinders', 'Double acting cylinders', ['Capacity (tonnes)', 'Stroke', 'Application and working space'], DRAFT],
  ['/impact-sockets', 'Impact sockets', ['Drive size', 'Nut across flat size and whether it is metric or inch', 'Standard or deep, and the length', 'Quantity'], DRAFT],
  ['/flange-management-tools', 'Flange management tools', ['Which tool (spreader, alignment tool, other)', 'Flange size and class', 'Pipe diameter and the job', 'Quantity'], DRAFT],
  ['/lifting-tools', 'Lifting tools', ['The load to be lifted and the lift height or travel', 'Clearance available at the lifting point', 'Application'], DRAFT],
  ['/on-site-machining-tools-and-accessories', 'On-site machining tools and accessories', ['Which machine or accessory and the job (facing, boring, milling, drilling)', 'Pipe or flange diameter and thickness', 'Material', 'Buy or rent'], DOC + ' (pipe cutting and flange facing) plus ' + DRAFT],
  ['/pipe-accessories', 'Pipe accessories', ['Which item', 'Pipe size and material', 'Pressure class or standard', 'Quantity'], DRAFT],
  ['/tube-and-pipe-beveling-machine', 'Tube and pipe bevelling machines', ['Pipe diameter', 'Pipe thickness', 'Pipe material', 'Bevel type or angle and the drive (pneumatic, electric, hydraulic)'], DOC + ', Pipe Cutting and Beveling'],
  ['/tube-cleaners', 'Tube cleaners', ['Tube outer diameter', 'Tube thickness (BWG or mm)', 'Tube material', 'Type of fouling or deposit', 'Number of tubes'], DOC + ', Tube Tools'],
  ['/tube-expanders', 'Tube expanders', ['Tube outer diameter', 'Tube thickness (BWG or mm)', 'Tube sheet thickness', 'Tube material', 'Number of tubes'], DOC + ', Tube Tools'],
  ['/tube-installation-tools', 'Tube installation tools', ['Tube outer diameter', 'Tube thickness (BWG or mm)', 'Tube sheet thickness', 'Tube material', 'Number of tubes'], DOC + ', Tube Tools'],
  ['/tube-removal-tools', 'Tube removal tools', ['Tube outer diameter', 'Tube thickness (BWG or mm)', 'Tube sheet thickness', 'Tube material', 'Number of tubes'], DOC + ', Tube Tools'],
  ['/tube-tools', 'Tube tools', ['Which job: cleaning, expanding, installing or removing tubes', 'Tube outer diameter', 'Tube thickness (BWG or mm)', 'Tube sheet thickness', 'Tube material', 'Number of tubes'], DOC + ', Tube Tools'],
];

// The website's service pages still carry layout leftovers: sample-photo captions, "fictional" case studies, placeholder figures
// marked with a double dagger, and button labels. None of it may reach a visitor, so it is removed before the text is loaded.
const JUNK = /sample image|replace with|placeholder|fictional|pending tritorc|\u2021|lorem ipsum|before launch|photo, client permission|^tritorc project photo$/i;
const BUTTON = /^(get a|get your|request|plan a|send your|send us|share|book|download|view all|view details|view case|learn more|read more|contact us|talk to|speak to)\b.{0,50}$/i;
function cleanServiceText(text) {
  const lines = String(text || '').split('\n').map((l) => l.trim());
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    // a case-studies block: drop it up to its closing line (the "fictional" note, or "View all ... case studies")
    if (/case studies$/i.test(line) && !BUTTON.test(line)) {
      let end = lines.findIndex((l, j) => j > i && /^sample case studies/i.test(l));
      if (end < 0 || end - i > 60) end = lines.findIndex((l, j) => j > i && /^view all tritorc case studies/i.test(l));
      i = end > i && end - i <= 60 ? end : i + 1;
      continue;
    }
    if (JUNK.test(line) || BUTTON.test(line) || /^Tritorc \|/.test(line) || /^(Contact Us|Request a Quote)$/i.test(line)) continue;
    // a row of button labels glued together ("Get a rental quote Send your tool list")
    if (/^(get a|request|plan a|send your|share)\b/i.test(line) && line.split(/\s+/).length <= 9) continue;
    out.push(line);
  }
  return out.join('\n');
}

const cut = (s, n) => { if (s.length <= n) return s; const t = s.slice(0, n); return t.slice(0, t.lastIndexOf('\n') > n * 0.6 ? t.lastIndexOf('\n') : n); };
const ask = (name, qs) => `What the Tritorc team needs to know to quote for ${name}:\n${qs.map((q, i) => `${i + 1}. ${q}`).join('\n')}\n${TAIL}`;

function build(dataDir = __dirname) {
  const entries = [];
  let pages = [];
  try { pages = JSON.parse(fs.readFileSync(path.join(dataDir, 'chat-services.json'), 'utf8')); } catch { /* run fetchServiceText.js first */ }
  const text = Object.fromEntries(pages.map((p) => [p.path, p.text]));
  for (const [p, name, qs, source] of SERVICES) {
    const body = cleanServiceText(text[p]);
    if (body.length > 200) entries.push({ kind: 'article', title: `Service: ${name}`, category: 'Services', url: p, body: cut(`${name}, a Tritorc service.\n${body}`, 7900), source: `${PAGE} ${p}` });
    entries.push({ kind: 'article', title: `What to ask for: ${name}`, category: 'Questions to ask', url: p, body: ask(name, qs), source });
  }
  for (const [p, name, qs, source] of PRODUCTS) entries.push({ kind: 'article', title: `What to ask for: ${name}`, category: 'Questions to ask', url: p, body: ask(name, qs), source });
  return entries;
}

module.exports = { build, cleanServiceText, SERVICES, PRODUCTS };
