'use strict';

// Nut across flat (A/F) sizes by bolt size, from Tritorc's bolting catalogue (Torque Specifications page). The socket size equals the nut
// A/F size. Metric bolts in mm (nut in mm); imperial studs in inches (heavy hex nut in inches).
const METRIC = [[16, 24], [18, 27], [20, 30], [22, 32], [24, 36], [27, 41], [30, 46], [33, 50], [36, 55], [39, 60], [42, 65], [45, 70], [48, 75], [52, 80], [56, 85], [60, 90], [64, 95], [68, 100], [72, 105], [76, 110], [80, 115], [85, 120], [90, 130], [95, 135], [100, 145], [105, 150], [110, 155]];
const IMPERIAL = [['5/8', '1-1/16'], ['3/4', '1-1/4'], ['7/8', '1-7/16'], ['1', '1-5/8'], ['1-1/8', '1-13/16'], ['1-1/4', '2'], ['1-3/8', '2-3/16'], ['1-1/2', '2-3/8'], ['1-5/8', '2-9/16'], ['1-3/4', '2-3/4'], ['1-7/8', '2-15/16'], ['2', '3-1/8'], ['2-1/4', '3-1/2'], ['2-1/2', '3-7/8'], ['2-3/4', '4-1/4'], ['3', '4-5/8'], ['3-1/4', '5'], ['3-1/2', '5-3/8'], ['3-3/4', '5-3/4'], ['4', '6-1/8']];

const SOCKET_NOTE = 'The socket across flat size equals the nut across flat size. Tritorc makes heavy duty impact sockets for hydraulic torque wrenches (square drive 3/4" to 2-1/2"), and hexagon reducer bushes to fit a smaller nut. The torque a bolt needs is not worked out from the nut size.';

// "M30", "1-1/8 inch stud" or "46 mm nut" -> { text, nuts: [{ bolt, nut }] } or null.
function lookupNut(input) {
  const t = String(input || '');
  const m = /\bM\s?(\d{2,3})\b/i.exec(t);
  if (m) {
    const row = METRIC.find(([d]) => d === Number(m[1]));
    if (row) return { nuts: [{ bolt: `M${row[0]}`, nut: `${row[1]} mm` }], text: `An M${row[0]} bolt or stud has a ${row[1]} mm across flat nut, so it takes a ${row[1]} mm socket.` };
    return { nuts: [], text: `M${m[1]} is not in Tritorc's nut size table (M16 to M110).` };
  }
  const inch = /(\d+(?:[- ]\d\/\d)?|\d\/\d)\s*(?:"|”|''|in\b|inch(?:es)?\b)/i.exec(t);
  if (inch) {
    const size = inch[1].replace(/\s+/, '-');
    const row = IMPERIAL.find(([d]) => d === size);
    if (row) return { nuts: [{ bolt: `${row[0]}"`, nut: `${row[1]}"` }], text: `A ${row[0]}" stud has a ${row[1]}" across flat heavy hex nut, so it takes a ${row[1]}" socket.` };
  }
  const mm = /(\d{2,3})\s*mm/i.exec(t);
  if (mm && /\b(nut|socket|a\/f|af|across|flat|spanner|hex)\b/i.test(t)) {
    const n = Number(mm[1]);
    const rows = METRIC.filter(([, a]) => a === n);
    if (rows.length) return { nuts: rows.map(([d, a]) => ({ bolt: `M${d}`, nut: `${a} mm` })), text: `A ${n} mm across flat nut belongs to an M${rows[0][0]} bolt or stud, and takes a ${n} mm socket.` };
    return { nuts: [], text: `A ${n} mm nut is not a standard size in Tritorc's table. Socket sizes are made on request.` };
  }
  return null;
}

// The whole table as text lines, for the knowledge base.
const tableLines = () => ({
  metric: METRIC.map(([d, a]) => `- M${d} bolt or stud: nut ${a} mm across flat (A/F), so a ${a} mm socket`).join('\n'),
  imperial: IMPERIAL.map(([d, a]) => `- ${d}" bolt or stud: nut ${a}" across flat (A/F), so a ${a}" socket`).join('\n'),
});

module.exports = { METRIC, IMPERIAL, SOCKET_NOTE, lookupNut, tableLines };
