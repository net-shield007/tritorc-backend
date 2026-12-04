// Safety checks and change comparison for the calculator settings. This is the same file the admin page and
// the calculators use in the browser, taken from the settings manager; keep the two in step.
/* Validation and change comparison for the calculator config.
   Used by the server (the real gate) and by the admin page (instant feedback). */
(function (root) {
  'use strict';

  var HARD_MAX_BAR = 700;          /* torque pumps: the most any Tritorc torque pump can give; change only in code */
  var HARD_MAX_BAR_TENSION = 1500; /* tensioning pumps: working pressure of the TBP-150 and TBE-200; change only in code */
  var TENSION_SERIES = ['BTL', 'SLT'];
  var SERIES = ['TSL', 'THL', 'THL-US'];
  var REQUIRED_TEXTS = ['title', 'intro', 'loadHint', 'lubeHint', 'apiHint', 'companyName', 'address', 'email', 'website', 'disclaimer', 'calculateLabel', 'promptText', 'staleText', 'pdfButton'];
  var REQUIRED_IMAGES = ['logo', 'tsl', 'thl'];
  var REQUIRED_IMAGES_T = ['logo', 'btl', 'slt'];
  var REQUIRED_TEXTS_T = ['title', 'intro', 'loadHint', 'apiHint', 'tensionerHint', 'companyName', 'address', 'email', 'website', 'disclaimer', 'calculateLabel', 'promptText', 'staleText', 'pdfButton'];
  var FIELD_MODES = ['required', 'optional', 'hidden'];

  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function isStr(v) { return typeof v === 'string' && v.trim().length > 0; }


  /* ---------- tube expansion suite ---------- */
  var REQUIRED_TEXTS_E = ['title', 'intro', 'calcPrompt', 'selectorPrompt', 'sheetPrompt', 'staleText', 'companyName', 'address', 'email', 'website', 'disclaimer', 'calculateLabel', 'findLabel', 'sheetLabel', 'pdfButton'];
  var FIELD_TYPES = ['text', 'number', 'select'];
  function validateExpander(cfg) {
    var errors = [], warnings = [];
    function err(path, msg) { errors.push({ path: path, msg: msg }); }
    function warn(path, msg) { warnings.push({ path: path, msg: msg }); }
    ['general', 'series', 'groups', 'catalogue', 'forms', 'images', 'pdf', 'gate', 'texts'].forEach(function (k) {
      if (cfg[k] === undefined || cfg[k] === null) err(k, 'The "' + k + '" section is missing.');
    });
    if (errors.length) return { errors: errors, warnings: warnings };

    /* materials and calculator defaults */
    var g = cfg.general, matIds = {};
    if (!Array.isArray(g.materials) || !g.materials.length) err('general.materials', 'Add at least one tube material.');
    else g.materials.forEach(function (m, i) {
      var p = 'general.materials.' + i + '.';
      if (!isStr(m.id)) err(p + 'id', 'Give the material an id.'); else if (matIds[m.id]) err(p + 'id', 'This id is used twice.'); else matIds[m.id] = true;
      if (!isStr(m.label)) err(p + 'label', 'Give the material a name.');
      if (!isStr(m.short)) err(p + 'short', 'Give the material a short name.');
      if (!isNum(m.min) || !isNum(m.max) || m.min <= 0 || m.max > 30) err(p + 'min', 'Enter the wall reduction range in percent, for example 7 and 8.');
      else if (m.min >= m.max) err(p + 'max', 'The highest wall reduction must be above the lowest.');
    });
    var d = g.defaults || {};
    ['A', 'B', 'D', 'F'].forEach(function (k) { if (!isNum(d[k]) || d[k] <= 0) err('general.defaults.' + k, 'Enter a starting value above zero.'); });
    if (!matIds[d.material]) err('general.defaults.material', 'Choose a material from the list.');
    if (!Number.isInteger(g.pageSize) || g.pageSize < 5 || g.pageSize > 200) err('general.pageSize', 'Enter how many models to show per page, from 5 to 200.');

    /* series */
    var serIds = {};
    if (!Array.isArray(cfg.series) || !cfg.series.length) err('series', 'Add at least one series.');
    else cfg.series.forEach(function (sr, i) {
      var p = 'series.' + i + '.';
      if (!isStr(sr.id)) err(p + 'id', 'Give the series an id.'); else if (serIds[sr.id]) err(p + 'id', 'This id is used twice.'); else serIds[sr.id] = true;
      if (!isStr(sr.label)) err(p + 'label', 'Give the series a name.');
      if (!/^#[0-9a-fA-F]{6}$/.test(sr.color || '')) err(p + 'color', 'Use a colour such as #0b6e99.');
    });
    var grpIds = {};
    cfg.groups.forEach(function (gp, i) {
      var p = 'groups.' + i + '.';
      if (!isStr(gp.id)) err(p + 'id', 'Give the group an id.'); else if (grpIds[gp.id]) err(p + 'id', 'This id is used twice.'); else grpIds[gp.id] = true;
      ['title', 'use', 'desc'].forEach(function (k) { if (!isStr(gp[k])) err(p + k, 'This cannot be empty.'); });
      if (!Array.isArray(gp.series) || !gp.series.length) err(p + 'series', 'List the series ids in this group.');
      else gp.series.forEach(function (sid) { if (!serIds[sid]) err(p + 'series', 'Series "' + sid + '" is not in the series list.'); });
    });

    /* catalogue */
    var seen = {};
    if (!Array.isArray(cfg.catalogue) || !cfg.catalogue.length) err('catalogue', 'The catalogue is empty.');
    else cfg.catalogue.forEach(function (r, i) {
      var p = 'catalogue.' + i + '.';
      if (!serIds[r.series]) err(p + 'series', 'This series is not in the series list.');
      if (!isStr(r.od) || !/^\d+(-\d\/\d+|\/\d+)?"$/.test(r.od)) err(p + 'od', 'Write the tube OD like 1-1/4" or 3/4" or 2", with the inch mark.');
      var okBwg = (Number.isInteger(r.bwg) && r.bwg >= 0 && r.bwg <= 40) || (typeof r.bwg === 'string' && /^\d{1,2}(-\d{1,2})?$/.test(r.bwg));
      if (!okBwg) err(p + 'bwg', 'Write the gauge as a number such as 14 or a range such as 13-16.');
      else if (typeof r.bwg === 'string' && r.bwg.indexOf('-') > 0) { var pr = r.bwg.split('-').map(Number); if (pr[0] >= pr[1]) err(p + 'bwg', 'In a gauge range the first number must be below the second.'); }
      ['idIn', 'minIDIn', 'maxExpIn'].forEach(function (k) { if (r[k] !== null && r[k] !== undefined && (!isNum(r[k]) || r[k] <= 0 || r[k] > 8)) err(p + k, 'Enter the diameter in inches, for example 0.752, or leave it empty.'); });
      if (isNum(r.minIDIn) && isNum(r.maxExpIn) && r.minIDIn >= r.maxExpIn) err(p + 'maxExpIn', 'The maximum expansion must be above the minimum tube ID.');
      if ((r.minIDIn === null || r.minIDIn === undefined) !== (r.maxExpIn === null || r.maxExpIn === undefined)) warn(p + 'minIDIn', 'Only one of minimum ID and maximum expansion is filled in.');
      ['expander', 'rollSet', 'mandrel'].forEach(function (k) { if (!isStr(r[k])) err(p + k, 'This cannot be empty.'); });
      ['alt', 'notes'].forEach(function (k) { if (r[k] !== undefined && typeof r[k] !== 'string') err(p + k, 'This must be text.'); });
      var key = [r.series, r.od, r.bwg, r.expander].join('|');
      if (seen[key] !== undefined) warn(p + 'expander', 'This row repeats row ' + (seen[key] + 1) + ' (same series, size, gauge and model).'); else seen[key] = i;
    });

    /* input sheets */
    var formIds = {};
    cfg.forms.forEach(function (f, i) {
      var p = 'forms.' + i + '.';
      if (!isStr(f.id)) err(p + 'id', 'Give the form an id.'); else if (formIds[f.id]) err(p + 'id', 'This id is used twice.'); else formIds[f.id] = true;
      if (!isStr(f.title)) err(p + 'title', 'Give the form a title.');
      if (!isStr(f.tab)) err(p + 'tab', 'Give the form a short tab name.');
      if (!Array.isArray(f.sections) || !f.sections.length) { err(p + 'sections', 'Add at least one section.'); return; }
      var keys = {}, titles = {};
      f.sections.forEach(function (sec, j) {
        var q = p + 'sections.' + j + '.';
        if (!isStr(sec.title)) err(q + 'title', 'Give the section a title.'); else if (titles[sec.title]) err(q + 'title', 'Two sections have this title.'); else titles[sec.title] = true;
        if (!Array.isArray(sec.fields) || !sec.fields.length) { err(q + 'fields', 'Add at least one field.'); return; }
        sec.fields.forEach(function (fl, k) {
          var r = q + 'fields.' + k + '.';
          if (!isStr(fl.key) || !/^[A-Za-z0-9_]{1,30}$/.test(fl.key)) err(r + 'key', 'Use letters, numbers and underscore for the field key.'); else if (keys[fl.key]) err(r + 'key', 'This key is used twice in this form.'); else keys[fl.key] = true;
          if (!isStr(fl.label)) err(r + 'label', 'Give the field a label.');
          if (FIELD_TYPES.indexOf(fl.type || 'text') < 0) err(r + 'type', 'Type must be text, number or select.');
          if (fl.type === 'select' && (!Array.isArray(fl.options) || !fl.options.length || !fl.options.every(isStr))) err(r + 'options', 'List the choices, separated by commas.');
          if (fl.unit !== undefined && typeof fl.unit !== 'string') err(r + 'unit', 'The unit must be text.');
        });
      });
    });

    /* pictures, PDF, form and texts */
    var imgIds = {};
    cfg.images.forEach(function (im, i) {
      var p = 'images.' + i + '.';
      if (!isStr(im.id) || !/^[a-z0-9_-]{1,40}$/i.test(im.id)) err(p + 'id', 'Use letters, numbers, dash or underscore for the id.'); else if (imgIds[im.id]) err(p + 'id', 'This id is used twice.'); else imgIds[im.id] = true;
      if (!isStr(im.label)) err(p + 'label', 'Give the image a name.');
      if (!(im.src === 'builtin' || (typeof im.src === 'string' && /^\/media\/[a-f0-9]{16}\.(png|jpg|webp)$/.test(im.src)))) err(p + 'src', 'The picture must be the built-in one or an uploaded file.');
    });
    if (!imgIds.logo) err('images', 'The "logo" image is needed and cannot be removed.');
    var pd = cfg.pdf;
    ['titleExpansion', 'titleSelector', 'subtitle', 'measureTitle'].forEach(function (k) { if (!isStr(pd[k])) err('pdf.' + k, 'This cannot be empty.'); });
    if (!Number.isInteger(pd.maxSelectorRows) || pd.maxSelectorRows < 5 || pd.maxSelectorRows > 200) err('pdf.maxSelectorRows', 'Enter how many models the PDF lists, from 5 to 200.');
    if (!Array.isArray(pd.measureNotes)) err('pdf.measureNotes', 'The measuring notes are missing.'); else pd.measureNotes.forEach(function (l, i) { if (!isStr(l)) err('pdf.measureNotes.' + i, 'A line cannot be empty.'); });
    var gt = cfg.gate;
    ['heading', 'intro', 'consentText', 'buttonLabel', 'thanks'].forEach(function (k) { if (!isStr(gt[k])) err('gate.' + k, 'This text cannot be empty.'); });
    ['company', 'country', 'phone'].forEach(function (k) { if (FIELD_MODES.indexOf(gt[k]) < 0) err('gate.' + k, 'Choose required, optional or hidden.'); });
    REQUIRED_TEXTS_E.forEach(function (k) { if (!isStr(cfg.texts[k])) err('texts.' + k, 'This text cannot be empty.'); });
    return { errors: errors, warnings: warnings };
  }


  /* ---------- engineering reference tool ---------- */
  var REF_TABS = ['convert', 'impmm', 'boltnut', 'formulas', 'checklists', 'bolttables', 'flangedims'];
  var REQUIRED_TEXTS_R = ['title', 'intro', 'companyName', 'address', 'email', 'website', 'disclaimer', 'ppeWarning', 'addLabel', 'reportLabel', 'pdfButton', 'emptyReport', 'imageHint'];
  function fracVal(str) {
    var t = String(str).replace(/"/g, '').trim(); if (!t) return NaN;
    return t.split(/[ -]/).reduce(function (a, part) {
      var m = part.match(/^(\d+)\/(\d+)$/); if (m) return a + (+m[1]) / (+m[2]);
      return /^\d+(\.\d+)?$/.test(part) ? a + parseFloat(part) : NaN;
    }, 0);
  }
  function validateReference(cfg) {
    var errors = [], warnings = [];
    function err(path, msg) { errors.push({ path: path, msg: msg }); }
    function warn(path, msg) { warnings.push({ path: path, msg: msg }); }
    ['tabs', 'conversion', 'imperial', 'nuts', 'formulas', 'checklists', 'flange', 'images', 'pdf', 'gate', 'texts'].forEach(function (k) {
      if (cfg[k] === undefined || cfg[k] === null) err(k, 'The "' + k + '" section is missing.');
    });
    if (errors.length) return { errors: errors, warnings: warnings };
    /* tabs */
    var seenTab = {};
    if (!Array.isArray(cfg.tabs)) err('tabs', 'The tabs are missing.'); else {
      cfg.tabs.forEach(function (t, i) {
        var p = 'tabs.' + i + '.';
        if (REF_TABS.indexOf(t.id) < 0) err(p + 'id', 'Unknown tab.'); else if (seenTab[t.id]) err(p + 'id', 'This tab appears twice.'); else seenTab[t.id] = true;
        if (!isStr(t.tab)) err(p + 'tab', 'Give the tab a name.');
        if (!isStr(t.title)) err(p + 'title', 'Give the page a heading.');
      });
      REF_TABS.forEach(function (id) { if (!seenTab[id]) err('tabs', 'The tab "' + id + '" is missing.'); });
    }
    /* unit conversion */
    var cv = cfg.conversion, catIds = {}, unitsOf = {};
    if (!Array.isArray(cv.categories) || !cv.categories.length) err('conversion.categories', 'Add at least one kind of unit.');
    else cv.categories.forEach(function (c, i) {
      var p = 'conversion.categories.' + i + '.';
      if (!isStr(c.id) || !/^[a-z0-9_-]{1,20}$/.test(c.id) || c.id === 'temperature' || c.id === 'currency') err(p + 'id', 'Use lower case letters or numbers. "temperature" and "currency" are built in.'); else if (catIds[c.id]) err(p + 'id', 'This id is used twice.'); else catIds[c.id] = true;
      if (!isStr(c.label)) err(p + 'label', 'Give it a name.');
      var us = {};
      if (!Array.isArray(c.units) || c.units.length < 2) err(p + 'units', 'List at least two units.');
      else c.units.forEach(function (u, j) {
        var q = p + 'units.' + j + '.';
        if (!isStr(u.u)) err(q + 'u', 'Give the unit a name.'); else if (us[u.u]) err(q + 'u', 'This unit appears twice.'); else us[u.u] = u.f;
        if (!isNum(u.f) || u.f <= 0) err(q + 'f', 'Enter how many base units make one of these, above zero.');
      });
      if (!isStr(c.base) || us[c.base] === undefined) err(p + 'base', 'The base unit must be one of the units in the list.');
      unitsOf[c.id] = us;
    });
    var UNIT_ALIAS = { 'kg/cm²': 'kgf/cm²', 'ton': 'ton-force', 'psi': 'psi' };
    if (!Array.isArray(cv.quick)) err('conversion.quick', 'The quick tables are missing.'); else cv.quick.forEach(function (t, i) {
      var p = 'conversion.quick.' + i + '.';
      if (!isStr(t.id)) err(p + 'id', 'Give the table an id.');
      if (!isStr(t.title)) err(p + 'title', 'Give the table a title.');
      if (!Array.isArray(t.rows)) { err(p + 'rows', 'The rows are missing.'); return; }
      t.rows.forEach(function (r, j) {
        var q = p + 'rows.' + j + '.';
        if (!isStr(r.from) || !isStr(r.to)) err(q + 'from', 'Name both units.');
        if (!isNum(r.factor) || r.factor <= 0) err(q + 'factor', 'Enter a factor above zero.');
        var us = unitsOf[t.id]; if (us && isNum(r.factor) && r.factor > 0) {
          var a = us[r.from] !== undefined ? r.from : UNIT_ALIAS[r.from], b = us[r.to] !== undefined ? r.to : UNIT_ALIAS[r.to];
          if (us[a] !== undefined && us[b] !== undefined) { var exact = us[a] / us[b]; if (Math.abs(r.factor - exact) / exact > 0.002) warn(q + 'factor', r.from + ' to ' + r.to + ' is ' + r.factor + ' here, but the unit list gives ' + exact.toPrecision(7) + '.'); }
        }
      });
    });
    var cu = cv.currency;
    if (typeof cu.enabled !== 'boolean') err('conversion.currency.enabled', 'Choose on or off.');
    if (cu.liveUrl !== '' && !(isStr(cu.liveUrl) && /^https:\/\/[^\s]+$/.test(cu.liveUrl))) err('conversion.currency.liveUrl', 'Use an https address, or leave it empty to use only the rates below.');
    var cur = {};
    if (!Array.isArray(cu.rates) || cu.rates.length < 2) err('conversion.currency.rates', 'Add at least two currencies.');
    else cu.rates.forEach(function (r, i) {
      var p = 'conversion.currency.rates.' + i + '.';
      if (!isStr(r.code) || !/^[A-Z]{3}$/.test(r.code)) err(p + 'code', 'Use the three letter code, for example EUR.'); else if (cur[r.code]) err(p + 'code', 'This currency appears twice.'); else cur[r.code] = r.rate;
      if (!isNum(r.rate) || r.rate <= 0) err(p + 'rate', 'Enter how many of this currency make one US dollar.');
    });
    if (cur.USD !== 1) err('conversion.currency.rates', 'USD must be in the list with a rate of 1.');
    /* inch to mm */
    if (!Array.isArray(cfg.imperial.rows) || !cfg.imperial.rows.length) err('imperial.rows', 'Add at least one row.');
    else cfg.imperial.rows.forEach(function (r, i) {
      var p = 'imperial.rows.' + i + '.';
      if (!Array.isArray(r) || r.length !== 2 || !isStr(r[0]) || !isStr(r[1])) { err(p + '0', 'Each row needs a fraction and a size in mm.'); return; }
      var v = fracVal(r[0]), mm = parseFloat(r[1]);
      if (isNaN(v)) err(p + '0', 'Write the size like 1/2 or 1 1/4.');
      if (!isFinite(mm) || mm <= 0) err(p + '1', 'Enter the size in mm.');
      else if (!isNaN(v) && Math.abs(v * 25.4 - mm) > 0.06) warn(p + '1', r[0] + ' inch is ' + (v * 25.4).toFixed(1) + ' mm, but this row says ' + r[1] + '.');
    });
    if (!Array.isArray(cfg.imperial.constants)) err('imperial.constants', 'The key constants are missing.'); else cfg.imperial.constants.forEach(function (c, i) { if (!Array.isArray(c) || c.length !== 2 || !isStr(c[0]) || !isStr(c[1])) err('imperial.constants.' + i, 'Each constant needs a name and a value.'); });
    /* nuts */
    if (!Array.isArray(cfg.nuts.metric) || !cfg.nuts.metric.length) err('nuts.metric', 'Add at least one row.'); else cfg.nuts.metric.forEach(function (r, i) {
      if (!Array.isArray(r) || r.length !== 2 || !/^M\d+$/.test(r[0] || '')) err('nuts.metric.' + i + '.0', 'Write the bolt size like M24.');
      else if (!(parseFloat(r[1]) > 0)) err('nuts.metric.' + i + '.1', 'Enter the nut size across flats in mm.');
    });
    if (!Array.isArray(cfg.nuts.imperial) || !cfg.nuts.imperial.length) err('nuts.imperial', 'Add at least one row.'); else cfg.nuts.imperial.forEach(function (r, i) {
      if (!Array.isArray(r) || r.length !== 2 || isNaN(fracVal(r[0])) || isNaN(fracVal(r[1]))) { err('nuts.imperial.' + i + '.0', 'Write both sizes like 1-1/8" or 2".'); return; }
      var exp = fracVal(r[0]) * 1.5 + 0.125;
      if (Math.abs(exp - fracVal(r[1])) > 0.01) warn('nuts.imperial.' + i + '.1', 'For a ' + r[0] + ' bolt the usual heavy hex nut is ' + exp.toFixed(3) + ' inch across flats, but this says ' + r[1] + '.');
    });
    /* formulas */
    if (!Array.isArray(cfg.formulas) || !cfg.formulas.length) err('formulas', 'Add at least one group of formulas.'); else cfg.formulas.forEach(function (c, i) {
      var p = 'formulas.' + i + '.';
      if (!isStr(c.category)) err(p + 'category', 'Give the group a name.');
      if (!Array.isArray(c.formulas) || !c.formulas.length) { err(p + 'formulas', 'Add at least one formula.'); return; }
      c.formulas.forEach(function (f, j) { ['name', 'formula', 'desc', 'example'].forEach(function (k) { if (!isStr(f[k])) err(p + 'formulas.' + j + '.' + k, 'This cannot be empty.'); }); });
    });
    /* checklists */
    var clIds = {};
    if (!Array.isArray(cfg.checklists) || !cfg.checklists.length) err('checklists', 'Add at least one checklist.'); else cfg.checklists.forEach(function (c, i) {
      var p = 'checklists.' + i + '.';
      if (!isStr(c.id) || !/^[a-z0-9_-]{1,20}$/.test(c.id)) err(p + 'id', 'Use lower case letters or numbers.'); else if (clIds[c.id]) err(p + 'id', 'This id is used twice.'); else clIds[c.id] = true;
      if (!isStr(c.title)) err(p + 'title', 'Give the list a title.');
      if (!isStr(c.tab)) err(p + 'tab', 'Give the list a short button name.');
      if (!Array.isArray(c.items) || !c.items.length) err(p + 'items', 'Add at least one line.'); else c.items.forEach(function (it, j) { if (!isStr(it)) err(p + 'items.' + j, 'A line cannot be empty.'); });
    });
    /* flange tables */
    var fl = cfg.flange;
    var cls = fl.boltClasses;
    if (!Array.isArray(cls) || !cls.length || !cls.every(isStr)) err('flange.boltClasses', 'List the pressure classes.');
    var ansiHoles = {};
    var an = fl.ansi, ap = fl.api;
    if (!an || !Array.isArray(an.headers) || an.headers.length < 7 || !an.headers.every(isStr)) err('flange.ansi.headers', 'List the column headings.');
    else {
      var clsSeen = {};
      (an.classes || []).forEach(function (c, i) {
        var p = 'flange.ansi.classes.' + i + '.';
        if (!isStr(c.id)) err(p + 'id', 'Give the class a name.'); else if (clsSeen[c.id]) err(p + 'id', 'This class appears twice.'); else clsSeen[c.id] = true;
        if (!Array.isArray(c.rows) || !c.rows.length) { err(p + 'rows', 'Add at least one row.'); return; }
        ansiHoles[c.id] = {};
        c.rows.forEach(function (r, j) {
          var q = p + 'rows.' + j + '.';
          if (!Array.isArray(r) || r.length !== an.headers.length || !r.every(function (x) { return typeof x === 'string'; })) { err(q + '0', 'Each row needs ' + an.headers.length + ' boxes.'); return; }
          if (!/^\d+×\d+(\.\d+)?$/.test(r[5])) err(q + '5', 'Write the holes like 8×0.88.');
          else ansiHoles[c.id][r[0]] = { n: parseInt(r[5], 10), h: parseFloat(r[5].split('×')[1]) };
        });
      });
      if (!an.classes || !an.classes.length) err('flange.ansi.classes', 'Add at least one class.');
    }
    if (!ap || !Array.isArray(ap.headers) || ap.headers.length < 5 || !ap.headers.every(isStr)) err('flange.api.headers', 'List the column headings.');
    else {
      var rSeen = {};
      (ap.ratings || []).forEach(function (c, i) {
        var p = 'flange.api.ratings.' + i + '.';
        if (!isStr(c.id)) err(p + 'id', 'Give the rating a name.'); else if (rSeen[c.id]) err(p + 'id', 'This rating appears twice.'); else rSeen[c.id] = true;
        if (!Array.isArray(c.rows) || !c.rows.length) { err(p + 'rows', 'Add at least one row.'); return; }
        c.rows.forEach(function (r, j) { if (!Array.isArray(r) || r.length !== ap.headers.length || !r.every(function (x) { return typeof x === 'string'; })) err(p + 'rows.' + j + '.0', 'Each row needs ' + ap.headers.length + ' boxes.'); });
      });
      if (!ap.ratings || !ap.ratings.length) err('flange.api.ratings', 'Add at least one rating.');
    }
    ['boltNote'].forEach(function (k) { if (!isStr(fl[k])) err('flange.' + k, 'This cannot be empty.'); });
    ['unitsNote', 'footNote', 'toleranceTitle', 'imageTitle', 'imageNote'].forEach(function (k) { if (an && !isStr(an[k])) err('flange.ansi.' + k, 'This cannot be empty.'); });
    ['unitsNote', 'footNote', 'compareTitle', 'imageTitle', 'imageNote'].forEach(function (k) { if (ap && !isStr(ap[k])) err('flange.api.' + k, 'This cannot be empty.'); });
    if (an && (!Array.isArray(an.tolerances) || !an.tolerances.every(isStr))) err('flange.ansi.tolerances', 'The tolerance notes are missing.');
    if (ap && (!Array.isArray(ap.compareHeaders) || !Array.isArray(ap.compare) || !ap.compare.every(function (r) { return Array.isArray(r) && r.length === ap.compareHeaders.length && r.every(isStr); }))) err('flange.api.compare', 'Each comparison row needs a box for every heading.');
    /* flange bolt table, with cross-checks against the dimension tables and the nut rule */
    var seenNps = {};
    if (!Array.isArray(fl.bolt) || !fl.bolt.length) err('flange.bolt', 'Add at least one row.');
    else fl.bolt.forEach(function (r, i) {
      var p = 'flange.bolt.' + i + '.';
      if (!isStr(r.nps)) err(p + 'nps', 'Give the pipe size.'); else if (seenNps[r.nps]) err(p + 'nps', 'This size appears twice.'); else seenNps[r.nps] = true;
      if (!Array.isArray(r.cells) || !Array.isArray(cls) || r.cells.length !== cls.length) { err(p + 'cells', 'Each row needs a box for every class.'); return; }
      r.cells.forEach(function (c, j) {
        var q = p + 'cells.' + j;
        if (c === null) return;
        if (!Array.isArray(c) || c.length !== 3 || !/^\d+$/.test(c[0]) || isNaN(fracVal(c[1])) || isNaN(fracVal(c[2]))) { err(q, 'Write quantity, bolt diameter and nut size, for example 8, 7/8, 1-7/16, or leave it empty.'); return; }
        var exp = fracVal(c[1]) * 1.5 + 0.125; if (Math.abs(exp - fracVal(c[2])) > 0.01) warn(q, 'A ' + c[1] + ' bolt normally has a ' + exp.toFixed(3) + ' inch across flats nut, but this says ' + c[2] + '.');
        var key = String(cls[j]).replace(/\D/g, ''), hole = ansiHoles[key] && ansiHoles[key][r.nps];
        if (hole) {
          if (hole.n !== parseInt(c[0], 10)) warn(q, 'NPS ' + r.nps + ' class ' + key + ' has ' + c[0] + ' bolts here, but ' + hole.n + ' holes in the flange dimension tables.');
          else if (Math.abs((fracVal(c[1]) + 0.125) - hole.h) > 0.02) warn(q, 'NPS ' + r.nps + ' class ' + key + ' uses a ' + c[1] + ' bolt here, but the holes in the flange dimension tables are ' + hole.h + ' inch, which fit a ' + (hole.h - 0.125).toFixed(3) + ' inch bolt.');
        }
      });
    });
    /* pictures, PDF, form, texts */
    var imgIds = {};
    cfg.images.forEach(function (im, i) {
      var p = 'images.' + i + '.';
      if (!isStr(im.id) || !/^[a-z0-9_-]{1,40}$/i.test(im.id)) err(p + 'id', 'Use letters, numbers, dash or underscore for the id.'); else if (imgIds[im.id]) err(p + 'id', 'This id is used twice.'); else imgIds[im.id] = true;
      if (!isStr(im.label)) err(p + 'label', 'Give the image a name.');
      if (!(im.src === 'builtin' || (typeof im.src === 'string' && /^\/media\/[a-f0-9]{16}\.(png|jpg|webp)$/.test(im.src)))) err(p + 'src', 'The picture must be the built-in one or an uploaded file.');
    });
    ['logo', 'flange-ansi', 'flange-api'].forEach(function (id) { if (!imgIds[id]) err('images', 'The "' + id + '" picture slot is needed and cannot be removed.'); });
    ['title', 'subtitle'].forEach(function (k) { if (!isStr(cfg.pdf[k])) err('pdf.' + k, 'This cannot be empty.'); });
    if (typeof cfg.pdf.showSignoff !== 'boolean') err('pdf.showSignoff', 'Choose on or off.');
    var gt = cfg.gate;
    ['heading', 'intro', 'consentText', 'buttonLabel', 'thanks'].forEach(function (k) { if (!isStr(gt[k])) err('gate.' + k, 'This text cannot be empty.'); });
    ['company', 'country', 'phone'].forEach(function (k) { if (FIELD_MODES.indexOf(gt[k]) < 0) err('gate.' + k, 'Choose required, optional or hidden.'); });
    REQUIRED_TEXTS_R.forEach(function (k) { if (!isStr(cfg.texts[k])) err('texts.' + k, 'This text cannot be empty.'); });
    return { errors: errors, warnings: warnings };
  }

  function validateConfig(cfg, opts) {
    if (cfg && typeof cfg === 'object' && cfg.kind === 'expander') return validateExpander(cfg);
    if (cfg && typeof cfg === 'object' && cfg.kind === 'reference') return validateReference(cfg);
    opts = opts || {};
    var T = !!(cfg && cfg.kind === 'tension');
    var hard = opts.hardMaxBar || (T ? HARD_MAX_BAR_TENSION : HARD_MAX_BAR);
    var errors = [], warnings = [];
    function err(path, msg) { errors.push({ path: path, msg: msg }); }
    function warn(path, msg) { warnings.push({ path: path, msg: msg }); }

    if (!cfg || typeof cfg !== 'object') return { errors: [{ path: '', msg: 'The settings are not a valid object.' }], warnings: [] };
    (T ? ['general', 'passRule', 'tsa', 'grades', 'tensioners', 'pumps', 'asme', 'api', 'texts', 'images', 'pdf', 'gate']
       : ['general', 'passes', 'tsa', 'grades', 'kChoices', 'tools', 'pumps', 'asme', 'api', 'sequences', 'texts', 'images', 'pdf', 'gate']).forEach(function (k) {
      if (cfg[k] === undefined || cfg[k] === null) err(k, 'The "' + k + '" section is missing.');
    });
    if (errors.length) return { errors: errors, warnings: warnings };

    /* general */
    if (T) {
    var g = cfg.general;
    var tl = g.targetLoad || {};
    if (!isNum(tl.min) || !isNum(tl.max) || !isNum(tl.default)) err('general.targetLoad', 'Enter the minimum, default and maximum target load.');
    else {
      if (tl.min < 10 || tl.max > 100) err('general.targetLoad.min', 'Target load must stay between 10 and 100% of yield.');
      if (!(tl.min <= tl.default && tl.default <= tl.max)) err('general.targetLoad.default', 'The default must sit between the minimum and maximum.');
    }
    if (!isNum(g.maxBar) || g.maxBar <= 0) err('general.maxBar', 'Enter the highest pressure in bar.');
    else if (g.maxBar > hard) err('general.maxBar', 'The pressure limit cannot be above ' + hard + ' bar. That is the working pressure of the Tritorc tensioning pumps.');
    if (!isNum(g.topUpPsi) || g.topUpPsi < 0 || g.topUpPsi > 6000) err('general.topUpPsi', 'Enter how many psi pass A is above the final pressure, from 0 to 6000. The thumb rule is 3000.');
    if (!Number.isInteger(g.defaultTensioners) || g.defaultTensioners < 1 || g.defaultTensioners > 32) err('general.defaultTensioners', 'Enter a whole number of tensioners from 1 to 32.');
    var pr = cfg.passRule || {};
    ['2', '3', '4'].forEach(function (k) {
      var a = pr[k], n = +k;
      if (!Array.isArray(a) || a.length !== n || !a.every(isNum)) { err('passRule.' + k, 'Give ' + n + ' numbers for a ' + n + ' pass job.'); return; }
      if (a[0] !== 0 || Math.abs(a[n - 1] - 1) > 1e-9) err('passRule.' + k, 'The first number must be 0 (pass A) and the last 1 (the final pressure).');
      for (var i = 1; i < n; i++) if (!(a[i] > a[i - 1])) { err('passRule.' + k, 'The numbers must go up from pass to pass.'); break; }
    });
    } else {
    var g = cfg.general;
    if (!isNum(g.pumpMaxBar) || g.pumpMaxBar <= 0) err('general.pumpMaxBar', 'Enter the pump limit in bar.');
    else if (g.pumpMaxBar > hard) err('general.pumpMaxBar', 'The pump limit cannot be above ' + hard + ' bar. That is the most any Tritorc pump can give.');
    if (!isNum(g.ratedBar) || g.ratedBar <= 0) err('general.ratedBar', 'Enter the pressure the tool ratings are given at, in bar.');
    else if (isNum(g.pumpMaxBar) && g.pumpMaxBar > g.ratedBar && g.pumpMaxBar <= hard) err('general.pumpMaxBar', 'The pump limit cannot be above the pressure the tool ratings are given at (' + g.ratedBar + ' bar), because the tools have no rating beyond it.');
    if (!isNum(g.toolMinBar) || g.toolMinBar <= 0) err('general.toolMinBar', 'Enter the lowest chart pressure in bar.');
    else if (isNum(g.ratedBar) && g.toolMinBar >= g.ratedBar) err('general.toolMinBar', 'The lowest chart pressure must be below the rated pressure.');
    var tl = g.targetLoad || {};
    if (!isNum(tl.min) || !isNum(tl.max) || !isNum(tl.default)) err('general.targetLoad', 'Enter the minimum, default and maximum target load.');
    else {
      if (tl.min < 10 || tl.max > 100) err('general.targetLoad.min', 'Target load must stay between 10 and 100% of yield.');
      if (!(tl.min <= tl.default && tl.default <= tl.max)) err('general.targetLoad.default', 'The default must sit between the minimum and maximum.');
    }

    /* passes */
    if (!Array.isArray(cfg.passes) || cfg.passes.length < 2) err('passes', 'Add at least two passes.');
    else {
      var prev = 0;
      cfg.passes.forEach(function (p, i) {
        if (!isNum(p.pct) || p.pct <= 0 || p.pct > 100) err('passes.' + i + '.pct', 'Pass percentage must be between 1 and 100.');
        else if (p.pct <= prev) err('passes.' + i + '.pct', 'Each pass must be higher than the one before.');
        else prev = p.pct;
        if (!isStr(p.name)) err('passes.' + i + '.name', 'Give the pass a name.');
        if (!isStr(p.how)) err('passes.' + i + '.how', 'Describe how this pass is done.');
      });
      if (cfg.passes[cfg.passes.length - 1].pct !== 100) err('passes.' + (cfg.passes.length - 1) + '.pct', 'The last pass must be 100%.');
    }

    }

    /* stress areas */
    var diaSet = {};
    if (!Array.isArray(cfg.tsa) || !cfg.tsa.length) err('tsa', 'Add stud sizes.');
    else cfg.tsa.forEach(function (r, i) {
      if (!isNum(r.dia) || r.dia <= 0) err('tsa.' + i + '.dia', 'Enter the stud diameter in inches.');
      else if (diaSet[r.dia]) err('tsa.' + i + '.dia', 'This stud size is listed twice.');
      else diaSet[r.dia] = true;
      if (!isNum(r.area) || r.area <= 0) err('tsa.' + i + '.area', 'Enter the stress area in square inches.');
      else if (isNum(r.dia) && (r.area > Math.PI / 4 * r.dia * r.dia || r.area < 0.5 * Math.PI / 4 * r.dia * r.dia)) warn('tsa.' + i + '.area', 'This area looks wrong for a ' + r.dia + ' in stud. Check it.');
    });

    /* grades */
    var gradeIds = {};
    if (!Array.isArray(cfg.grades) || !cfg.grades.length) err('grades', 'Add at least one material grade.');
    else cfg.grades.forEach(function (gr, i) {
      if (!isStr(gr.id)) err('grades.' + i + '.id', 'Give the grade a short id.');
      else if (gradeIds[gr.id]) err('grades.' + i + '.id', 'This grade id is used twice.');
      else gradeIds[gr.id] = true;
      if (!isStr(gr.label)) err('grades.' + i + '.label', 'Give the grade a name customers will see.');
      if (!Array.isArray(gr.tiers) || !gr.tiers.length) { err('grades.' + i + '.tiers', 'Add at least one yield strength row.'); return; }
      var last = 0;
      gr.tiers.forEach(function (t, j) {
        if (!isNum(t.psi) || t.psi < 10000 || t.psi > 250000) err('grades.' + i + '.tiers.' + j + '.psi', 'Yield strength should be in psi, for example 105000.');
        var isLast = j === gr.tiers.length - 1;
        if (isLast) { if (t.maxDia !== null) err('grades.' + i + '.tiers.' + j + '.maxDia', 'The last row must apply to all larger sizes. Leave the size empty.'); }
        else if (!isNum(t.maxDia)) err('grades.' + i + '.tiers.' + j + '.maxDia', 'Enter the largest stud size for this row.');
        else if (t.maxDia <= last) err('grades.' + i + '.tiers.' + j + '.maxDia', 'Sizes must go up from row to row.');
        else last = t.maxDia;
      });
    });

    if (T) {
    var tIds = {}, tCount = {};
    if (!Array.isArray(cfg.tensioners) || !cfg.tensioners.length) err('tensioners', 'Add tensioners.');
    else cfg.tensioners.forEach(function (t, i) {
      var p = 'tensioners.' + i + '.';
      if (!isStr(t.id)) err(p + 'id', 'Give the tensioner an id.');
      else if (tIds[t.id]) err(p + 'id', 'This id is used twice.');
      else tIds[t.id] = true;
      if (TENSION_SERIES.indexOf(t.series) < 0) err(p + 'series', 'Series must be BTL or SLT.');
      else tCount[t.series] = (tCount[t.series] || 0) + 1;
      if (!isStr(t.model)) err(p + 'model', 'Give the tensioner a model name.');
      if (!isNum(t.areaCm2) || t.areaCm2 <= 0) err(p + 'areaCm2', 'Enter the hydraulic area in cm2.');
      if (!isNum(t.maxKN) || t.maxKN <= 0) err(p + 'maxKN', 'Enter the maximum load in kN.');
      if (isNum(t.areaCm2) && isNum(t.maxKN) && t.areaCm2 > 0 && isNum(g.maxBar)) {
        var expect = t.areaCm2 * 1500 / 100;                       /* load at the 1500 bar rating: area in cm2 x 15 kN */
        if (Math.abs(t.maxKN - expect) / expect > 0.02) warn(p + 'maxKN', (t.model || t.id) + ': a hydraulic area of ' + t.areaCm2 + ' cm2 gives about ' + expect.toFixed(1) + ' kN at 1500 bar, but the maximum load says ' + t.maxKN + ' kN. One of the two numbers may have a typo.');
      }
      if (!Array.isArray(t.studs) || !t.studs.length || !t.studs.every(isNum)) err(p + 'studs', 'List the stud sizes in inches, separated by commas.');
      else t.studs.forEach(function (d) { if (!diaSet[d]) warn(p + 'studs', (t.model || t.id) + ': stud size ' + d + ' is not in the stud size table, so it cannot be calculated.'); });
    });
    TENSION_SERIES.forEach(function (sr) { if (!tCount[sr]) err('tensioners', 'There are no tensioners in the ' + sr + ' series.'); });

    } else {
    /* nut factors */
    var kIds = {};
    if (!Array.isArray(cfg.kChoices) || !cfg.kChoices.length) err('kChoices', 'Add at least one nut factor.');
    else cfg.kChoices.forEach(function (c, i) {
      if (!isStr(c.id)) err('kChoices.' + i + '.id', 'Give it a short id.');
      else if (kIds[c.id]) err('kChoices.' + i + '.id', 'This id is used twice.');
      else kIds[c.id] = true;
      if (!isStr(c.name)) err('kChoices.' + i + '.name', 'Give it a name.');
      if (c.id === 'custom') { if (c.k !== null) err('kChoices.' + i + '.k', 'The "custom" row must have no K value.'); }
      else if (!isNum(c.k) || c.k < 0.05 || c.k > 0.6) err('kChoices.' + i + '.k', 'K is normally between 0.05 and 0.60.');
    });

    /* tools */
    var toolIds = {}, seriesCount = {};
    if (!Array.isArray(cfg.tools) || !cfg.tools.length) err('tools', 'Add tools.');
    else cfg.tools.forEach(function (t, i) {
      var p = 'tools.' + i + '.';
      if (!isStr(t.id)) err(p + 'id', 'Give the tool an id.');
      else if (toolIds[t.id]) err(p + 'id', 'This tool id is used twice.');
      else toolIds[t.id] = true;
      if (SERIES.indexOf(t.series) < 0) err(p + 'series', 'Series must be TSL, THL or THL-US.');
      else seriesCount[t.series] = (seriesCount[t.series] || 0) + 1;
      if (!isStr(t.model)) err(p + 'model', 'Give the tool a model name.');
      if (!isStr(t.drive)) err(p + 'drive', 'Describe the drive.');
      if (!isNum(t.min) || t.min <= 0) err(p + 'min', 'Enter the torque at the lowest chart pressure, in Nm.');
      if (!isNum(t.max) || t.max <= 0) err(p + 'max', 'Enter the torque at the pump limit, in Nm.');
      if (isNum(t.min) && isNum(t.max)) {
        if (t.max <= t.min) err(p + 'max', 'Maximum torque must be higher than the minimum.');
        else {
          var ratio = t.max / t.min, expect = (isNum(g.ratedBar) && isNum(g.toolMinBar)) ? g.ratedBar / g.toolMinBar : 10;
          if (ratio < expect * 0.9 || ratio > expect * 1.1) warn(p + 'max', (t.model || t.id) + ': maximum is ' + ratio.toFixed(1) + ' times the minimum. Torque rises in step with pressure, so about ' + expect.toFixed(0) + ' is expected. One of the two numbers may have a typo.');
        }
      }
      if (t.series === 'THL-US') {
        if (!Array.isArray(t.hexes) || !t.hexes.length || !t.hexes.every(isNum)) err(p + 'hexes', 'List the hex sizes in mm, separated by commas.');
      } else if (SERIES.indexOf(t.series) >= 0) {
        if (!isNum(t.afMin) || !isNum(t.afMax)) err(p + 'afMin', 'Enter the smallest and largest nut size in mm.');
        else if (t.afMin >= t.afMax) err(p + 'afMin', 'The smallest nut size must be below the largest.');
      }
    });
    SERIES.forEach(function (s) { if (!seriesCount[s]) err('tools', 'There are no tools in the ' + s + ' series.'); });

    }

    /* images */
    var imgIds = {};
    if (!Array.isArray(cfg.images)) err('images', 'The image list is missing.');
    else {
      cfg.images.forEach(function (im, i) {
        if (!isStr(im.id) || !/^[a-z0-9_-]{1,32}$/i.test(im.id)) err('images.' + i + '.id', 'Use letters, numbers, dash or underscore for the id.');
        else if (imgIds[im.id]) err('images.' + i + '.id', 'This id is used twice.');
        else imgIds[im.id] = true;
        if (!isStr(im.label)) err('images.' + i + '.label', 'Give the image a name.');
        if (im.alt !== undefined && typeof im.alt !== 'string') err('images.' + i + '.alt', 'Description must be text.');
        if (!(im.src === 'builtin' || (typeof im.src === 'string' && /^\/media\/[a-f0-9]{16}\.(png|jpg|webp)$/.test(im.src)))) err('images.' + i + '.src', 'The picture must be the built-in one or an uploaded file.');
      });
      (T ? REQUIRED_IMAGES_T : REQUIRED_IMAGES).forEach(function (id) { if (!imgIds[id]) err('images', 'The "' + id + '" image is needed and cannot be removed.'); });
    }

    /* pumps */
    var pumpIds = {};
    if (!Array.isArray(cfg.pumps) || !cfg.pumps.length) err('pumps', 'Add at least one pump.');
    else cfg.pumps.forEach(function (p, i) {
      if (!isStr(p.id)) err('pumps.' + i + '.id', 'Give the pump an id.');
      else if (pumpIds[p.id]) err('pumps.' + i + '.id', 'This pump id is used twice.');
      else pumpIds[p.id] = true;
      if (!isStr(p.name)) err('pumps.' + i + '.name', 'Give the pump a name.');
      if (!isStr(p.kind)) err('pumps.' + i + '.kind', 'Describe the pump type.');
      if (T) { if (!isNum(p.maxBar) || p.maxBar <= 0) err('pumps.' + i + '.maxBar', 'Enter the highest working pressure of this pump in bar.'); else if (p.maxBar > hard) err('pumps.' + i + '.maxBar', 'A pump cannot be set above ' + hard + ' bar.'); }
      if (!isStr(p.image)) err('pumps.' + i + '.image', 'Choose a photo.');
      else if (!imgIds[p.image]) err('pumps.' + i + '.image', 'This photo is not in the Images list.');
      if (!Array.isArray(p.facts)) err('pumps.' + i + '.facts', 'Add the specification lines.');
      else p.facts.forEach(function (f, j) {
        if (!Array.isArray(f) || !isStr(f[0]) || !isStr(f[1])) err('pumps.' + i + '.facts.' + j + '.0', 'Fill in both the label and the value.');
        else if (/(\d[\d,\.]*)\s*bar/i.test(f[1]) && /working pressure|highest pressure|^max/i.test(f[0]) && !/outlet/i.test(f[0])) {
          var m = f[1].match(/(\d[\d,\.]*)\s*bar/gi).map(function (x) { return parseFloat(x.replace(/[^\d\.]/g, '')); });
          m.forEach(function (v) { if (v > hard) warn('pumps.' + i + '.facts.' + j + '.1', 'This pump line mentions ' + v + ' bar, above the ' + hard + ' bar limit.'); });
        }
      });
    });

    /* flange tables */
    function checkStud(path, n, d) {
      if (!Number.isInteger(n) || n < 4 || n > 80) err(path + '.0', 'The number of studs should be a whole number from 4 to 80.');
      if (!isNum(d) || !diaSet[d]) err(path + '.1', 'Stud size ' + d + ' is not in the stud size table, so it cannot be calculated.');
    }
    if (!Array.isArray(cfg.asme.classes) || !cfg.asme.classes.length) err('asme.classes', 'List the flange classes.');
    var rows = cfg.asme.rows || {};
    Object.keys(rows).forEach(function (nps) {
      var key = nps.replace(/\./g, '_');          /* 0.5 becomes 0_5 so that paths stay unambiguous */
      if (!isNum(parseFloat(nps))) err('asme.rows.' + key, '"' + nps + '" is not a pipe size.');
      Object.keys(rows[nps]).forEach(function (cl) {
        var c = rows[nps][cl];
        if (cfg.asme.classes.indexOf(parseInt(cl, 10)) < 0) err('asme.rows.' + key + '.' + cl, 'Class ' + cl + ' is not in the class list.');
        else if (!Array.isArray(c)) err('asme.rows.' + key + '.' + cl, 'Enter studs and size.');
        else checkStud('asme.rows.' + key + '.' + cl, c[0], c[1]);
      });
    });
    if (!Array.isArray(cfg.api.types)) err('api.types', 'The API list is missing.');
    else {
      var typeIds = {};
      cfg.api.types.forEach(function (t, i) {
        if (!isStr(t.id)) err('api.types.' + i + '.id', 'Give the type an id.');
        else if (typeIds[t.id]) err('api.types.' + i + '.id', 'This id is used twice.');
        else typeIds[t.id] = true;
        if (!isStr(t.label)) err('api.types.' + i + '.label', 'Give the type a name.');
        (t.rows || []).forEach(function (r, j) {
          if (!isNum(r[0]) || r[0] <= 0) err('api.types.' + i + '.rows.' + j + '.0', 'Enter the bore size in inches.');
          checkStud('api.types.' + i + '.rows.' + j + '.', r[1], r[2]);
        });
      });
    }

    if (!T) {
    /* tightening orders */
    var s = cfg.sequences;
    Object.keys(s.pcc1 || {}).forEach(function (nk) {
      var n = parseInt(nk, 10), seen = {}, count = 0, ok = true;
      (s.pcc1[nk] || []).forEach(function (grp) { (grp || []).forEach(function (b) { count++; if (!Number.isInteger(b) || b < 1 || b > n || seen[b]) ok = false; seen[b] = true; }); });
      if (!ok || count !== n) err('sequences.pcc1.' + nk, 'The order for ' + n + ' studs must list every stud from 1 to ' + n + ' exactly once.');
    });

    }

    /* pdf report */
    var pd = cfg.pdf || {};
    if (!isStr(pd.title)) err('pdf.title', 'Give the report a title.');
    if (!isStr(pd.subtitle)) err('pdf.subtitle', 'Give the report a subtitle.');
    if (!Array.isArray(pd.checklist)) err('pdf.checklist', 'The checklist is missing.');
    else pd.checklist.forEach(function (l, i) { if (!isStr(l)) err('pdf.checklist.' + i, 'A checklist line cannot be empty.'); });
    if (pd.footerNote !== undefined && typeof pd.footerNote !== 'string') err('pdf.footerNote', 'The footer note must be text.');

    /* download form */
    var gt = cfg.gate || {};
    ['heading', 'intro', 'consentText', 'buttonLabel', 'thanks'].forEach(function (k) { if (!isStr(gt[k])) err('gate.' + k, 'This text cannot be empty.'); });
    ['company', 'country', 'phone'].forEach(function (k) { if (FIELD_MODES.indexOf(gt[k]) < 0) err('gate.' + k, 'Choose required, optional or hidden.'); });

    /* texts */
    (T ? REQUIRED_TEXTS_T : REQUIRED_TEXTS).forEach(function (k) { if (!isStr(cfg.texts[k])) err('texts.' + k, 'This text cannot be empty.'); });

    return { errors: errors, warnings: warnings };
  }

  /* Change list between two configs. Lists with ids are matched by id so that
     inserting a row does not look like every later row changed. */
  function keyed(arr) {
    if (!Array.isArray(arr) || !arr.length || !arr.every(function (x) { return x && typeof x === 'object' && !Array.isArray(x) && x.id !== undefined; })) return null;
    var m = {}; arr.forEach(function (x) { m[x.id] = x; }); return m;
  }
  function diffConfig(a, b) {
    var out = [];
    function walk(x, y, path) {
      if (out.length > 600) return;
      if (JSON.stringify(x) === JSON.stringify(y)) return;
      var kx = keyed(x), ky = keyed(y);
      if (kx && ky) {
        Object.keys(Object.assign({}, kx, ky)).forEach(function (id) { walk(kx[id], ky[id], path + '[' + id + ']'); });
        return;
      }
      if (x && y && typeof x === 'object' && typeof y === 'object' && Array.isArray(x) === Array.isArray(y)) {
        var keys = Array.isArray(x) ? Array.from({ length: Math.max(x.length, y.length) }, function (_, i) { return i; }) : Object.keys(Object.assign({}, x, y));
        keys.forEach(function (k) { walk(x[k], y[k], path ? path + '.' + k : String(k)); });
        return;
      }
      out.push({ path: path, from: x, to: y });
    }
    walk(a, b, '');
    return out;
  }
  function describeValue(v) {
    if (v === undefined) return '(none)';
    if (v === null) return '(empty)';
    if (typeof v === 'object') { var s = JSON.stringify(v); return s.length > 80 ? s.slice(0, 77) + '...' : s; }
    return String(v);
  }

  /* Which admin section does a path belong to? */
  function sectionOf(path) {
    var root = String(path).split('.')[0];
    if (/^general\.(materials|defaults|pageSize)\b/.test(String(path))) return 'materials';
    var RM = { tabs: 'texts', conversion: 'conversions', imperial: 'reftables', nuts: 'reftables', formulas: 'formulas', checklists: 'checklists', flange: 'flangedata' };
    if (RM[root]) return RM[root];
    return { general: 'limits', passes: 'limits', tools: 'tools', pumps: 'pumps', tsa: 'studs', grades: 'studs',
             kChoices: 'lube', passRule: 'limits', tensioners: 'tensioners', series: 'series', groups: 'series', catalogue: 'catalogue', forms: 'forms', asme: 'flanges', api: 'flanges', sequences: 'orders', texts: 'texts', images: 'images', pdf: 'pdf', gate: 'pdf' }[root] || 'overview';
  }

  /* Bring settings saved by an older version up to date by filling in anything missing from the starting values.
     Returns true if something was added. Never overwrites a value that exists. */
  function fillDefaults(cfg, def) {
    if (!cfg || typeof cfg !== 'object' || !def) return false;
    var changed = false;
    function copy(o) { return JSON.parse(JSON.stringify(o)); }
    Object.keys(def).forEach(function (k) { if (cfg[k] === undefined || cfg[k] === null) { cfg[k] = copy(def[k]); changed = true; } });
    ['general', 'texts', 'gate', 'pdf'].forEach(function (k) {
      if (cfg[k] && typeof cfg[k] === 'object' && def[k]) Object.keys(def[k]).forEach(function (kk) { if (cfg[k][kk] === undefined) { cfg[k][kk] = copy(def[k][kk]); changed = true; } });
    });
    if (Array.isArray(cfg.pumps) && Array.isArray(cfg.images)) cfg.pumps.forEach(function (p) {
      if (!cfg.images.some(function (i) { return i.id === p.image; })) { p.image = def.pumps && def.pumps[0] ? def.pumps[0].image : 'twp3'; changed = true; }
    });
    return changed;
  }

  var api = { fillDefaults: fillDefaults, validateConfig: validateConfig, diffConfig: diffConfig, describeValue: describeValue, sectionOf: sectionOf, HARD_MAX_BAR: HARD_MAX_BAR, HARD_MAX_BAR_TENSION: HARD_MAX_BAR_TENSION };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.TCValidate = api;
})(typeof window !== 'undefined' ? window : this);

