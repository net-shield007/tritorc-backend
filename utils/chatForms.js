// The form assistant: asks a visitor the questions of an enquiry form one at a time in the chat, checks every
// answer in code, shows a summary to confirm, and saves the enquiry exactly where the website's own forms do.
//
// No model is involved in the flow itself, so it is cheap and predictable. A model can optionally pre-fill
// fields from what the visitor already wrote (utils/chatExtract.js), and the same checks apply to those values.
//
//   product  a question about one product (product page context needed) -> product_contact_submissions
//   contact  a general enquiry or quote request                          -> contact_submissions
//
// A draft lives in chat_form_drafts: fields = { step, values, skipped, editing, ctx }.
//   step 'collecting' -> asking; 'review' -> waiting for Confirm; then 'submitting', 'submitted' or 'abandoned'.
// Everything the engine says is a normal bot message whose meta.form tells the widget how to draw it (a question
// with quick replies, the review card, or the "sent" note); the words are always in the message body too.

const { clean, cleanText, asJson } = require('./chat');
const { isValidEmail } = require('./mailer');

const PRIVACY_URL = '/privacy-policy';

// ---- the questions ----------------------------------------------------------------------------------------------
const ok = (value) => ({ ok: true, value });
const bad = (error) => ({ ok: false, error });

const text = (min, max, what) => (raw) => {
  const s = clean(raw, max + 1);
  if (s.length < min) return bad(`Please enter ${what} (at least ${min} characters).`);
  if (s.length > max) return bad(`That is a bit long for this: please keep ${what} under ${max} characters.`);
  return ok(s);
};

const validators = {
  fullName: (raw) => {
    const s = clean(raw, 121).replace(/\s+/g, ' ');
    if (s.length < 2 || !/\p{L}{2}/u.test(s)) return bad('Please enter your name.');
    if (/@|https?:\/\//i.test(s)) return bad('That looks like an address. Please enter your name.');
    return s.length > 120 ? bad('Please keep your name under 120 characters.') : ok(s);
  },
  email: (raw) => {
    const s = clean(raw, 255).toLowerCase();
    return isValidEmail(s) ? ok(s) : bad('That does not look like an email address. Please check it, for example name@company.com.');
  },
  phone: (raw) => {
    const s = clean(raw, 31);
    const digits = s.replace(/\D/g, '');
    if (!/^[+()\d\s.-]+$/.test(s) || digits.length < 7 || digits.length > 15) return bad('Please enter a phone number with the country code, for example +971 4 123 4567.');
    return ok(s);
  },
  message: (raw) => {
    const s = cleanText(raw, 2000);
    return s.length >= 5 ? ok(s) : bad('Please tell me a little more about what you need.');
  },
};

function choice(options) {
  return (raw) => {
    const s = clean(raw, 60).toLowerCase();
    if (!s) return bad(`Please choose one: ${options.map((o) => o.label).join(', ')}.`);
    const byIndex = /^\d$/.test(s) ? options[Number(s) - 1] : null;
    const exact = options.find((o) => o.value === s || o.label.toLowerCase() === s);
    const starts = options.filter((o) => o.label.toLowerCase().startsWith(s) || o.value.startsWith(s));
    const found = byIndex || exact || (starts.length === 1 ? starts[0] : null);
    return found ? ok(found.value) : bad(`Please choose one: ${options.map((o) => o.label).join(', ')}.`);
  };
}

// Day first (this is how Tritorc's customers write dates): 31/12/2027, 31-12-2027, 31.12.2027, or 2027-12-31.
function date(raw, { now = new Date() } = {}) {
  const s = clean(raw, 20);
  let y; let m; let d;
  let match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (match) [, y, m, d] = match;
  else if ((match = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s))) [, d, m, y] = match;
  else return bad('Please give the date as day/month/year, for example 31/03/2027.');
  const when = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  if (when.getUTCFullYear() !== Number(y) || when.getUTCMonth() !== Number(m) - 1 || when.getUTCDate() !== Number(d)) return bad('That date does not exist. Please check it, as day/month/year.');
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  if (when.getTime() < today) return bad('That date has already passed. Please give a date from today on.');
  if (when.getTime() > today + 3 * 365 * 86400000) return bad('That is more than three years away. Please check the date.');
  return ok(`${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`);
}

const CONTACT_METHODS = [{ value: 'email', label: 'Email' }, { value: 'phone', label: 'Phone' }];
const PROJECT_STATUS = [
  { value: 'budgetary-quotation-stage', label: 'Budgetary quotation' },
  { value: 'bidding-stage', label: 'Bidding' },
  { value: 'awarded', label: 'Awarded' },
];

const F = {
  message: (prompt) => ({ key: 'message', label: 'What you need', type: 'longtext', required: () => true, prompt, validate: validators.message }),
  fullName: { key: 'fullName', label: 'Name', type: 'text', required: () => true, prompt: 'What is your full name?', validate: validators.fullName },
  email: { key: 'email', label: 'Email', type: 'email', required: () => true, prompt: 'And your email address?', validate: validators.email },
  company: { key: 'company', label: 'Company', type: 'text', required: () => false, prompt: 'Which company are you with? (You can skip this.)', validate: text(2, 200, 'the company name') },
  location: { key: 'location', label: 'Country or city', type: 'text', required: () => false, prompt: 'Which country or city is this for? (You can skip this.)', validate: text(2, 120, 'the place') },
  preferredContactMethod: { key: 'preferredContactMethod', label: 'Preferred contact', type: 'choice', options: CONTACT_METHODS, required: () => true, prompt: 'How would you like us to get back to you?', validate: choice(CONTACT_METHODS) },
  // Needed when the visitor wants a phone call; optional otherwise.
  // Asked only when the visitor wants a phone call (the number is then required); a typed-in number is still kept.
  phone: { key: 'phone', label: 'Phone', type: 'phone', required: (v) => v.preferredContactMethod === 'phone', when: (v) => v.preferredContactMethod === 'phone', prompt: 'What phone number should we call? Please include the country code.', validate: validators.phone },
  projectStatus: { key: 'projectStatus', label: 'Project stage', type: 'choice', options: PROJECT_STATUS, required: () => false, prompt: 'What stage is the project at? (You can skip this.)', validate: choice(PROJECT_STATUS) },
  callbackTime: { key: 'callbackTime', label: 'Best time to call', type: 'text', required: () => false, prompt: 'When is the best time to reach you, and in which time zone? For example "weekdays 10-12 Dubai time". (You can skip this.)', validate: text(2, 120, 'the time') },
  quotationDeadline: { key: 'quotationDeadline', label: 'Quotation needed by', type: 'date', required: () => false, prompt: 'By when do you need the quotation? Day/month/year, for example 31/03/2027. (You can skip this.)', validate: date },
};

const FORMS = {
  // Offered when nobody is available to chat: the team calls or writes back. Saved like a contact enquiry.
  callback: {
    id: 'callback', table: 'contact_submissions', ref: 'TR-C', needsProduct: false,
    intro: 'Sorry, nobody from our team is available to chat right now. I can ask them to get back to you.',
    fields: [
      F.message('What would you like to talk to our team about?'),
      F.fullName, F.email, F.preferredContactMethod, F.phone, F.callbackTime, F.company,
    ],
  },
  product: {
    id: 'product', table: 'product_contact_submissions', ref: 'TR-P', needsProduct: true,
    intro: 'Happy to pass your enquiry to our team.',
    fields: [
      F.message('What would you like to know, or what do you need (sizes, quantity, application)? Our team will use this to prepare a reply.'),
      F.fullName, F.email, F.company, F.preferredContactMethod, F.phone,
    ],
  },
  contact: {
    id: 'contact', table: 'contact_submissions', ref: 'TR-C', needsProduct: false,
    intro: 'Happy to send your enquiry to our team.',
    fields: [
      F.message('What do you need? A few words on the tools or service, sizes and quantity help our team reply faster.'),
      F.fullName, F.email, F.company, F.location, F.preferredContactMethod, F.phone, F.projectStatus, F.quotationDeadline,
    ],
  },
};

// ---- state and steps --------------------------------------------------------------------------------------------
const fresh = (ctx = {}) => ({ step: 'collecting', values: {}, skipped: [], editing: null, ctx });
const readState = (draft) => { const s = asJson(draft.fields, {}); return { ...fresh(), ...s, values: s.values || {}, skipped: s.skipped || [] }; };

const applies = (field, state) => (field.when ? field.when(state.values) : true);
const hasValue = (state, key) => state.values[key] !== undefined && state.values[key] !== null && state.values[key] !== '';
const isRequired = (field, state) => field.required(state.values);

// The next question: a required field with no answer, or an optional one that was neither answered nor skipped.
function nextField(form, state) {
  return form.fields.find((f) => applies(f, state) && !hasValue(state, f.key) && (isRequired(f, state) || !state.skipped.includes(f.key))) || null;
}
const currentField = (form, state) => (state.editing ? form.fields.find((f) => f.key === state.editing) : nextField(form, state));

function askStep(form, state, { first = false, reprompt = false, error = '' } = {}) {
  const field = currentField(form, state);
  const optional = !isRequired(field, state);
  const n = form.fields.findIndex((f) => f.key === field.key) + 1;
  const lines = [];
  if (error) lines.push(error);
  if (reprompt) lines.push('Back to your enquiry form. You can type "cancel" to stop.');
  lines.push(field.prompt);
  if (field.options) lines.push(field.options.map((o, i) => `${i + 1}. ${o.label}`).join('\n'));
  return {
    body: (first ? `${form.intro} I will ask a few short questions, one at a time. You can type "skip" for optional ones, "back" to change the last answer, or "cancel" at any time.\n\n` : '') + lines.join('\n'),
    meta: { form: { type: form.id, step: 'ask', field: { key: field.key, label: field.label, type: field.type, optional }, options: field.options ? field.options.map((o) => ({ label: o.label })) : undefined, canSkip: optional, progress: { n, total: form.fields.length } } },
  };
}

const display = (field, value) => (field.options ? (field.options.find((o) => o.value === value) || { label: value }).label : String(value));

function summary(form, state) {
  return form.fields.filter((f) => hasValue(state, f.key)).map((f) => ({ key: f.key, label: f.label, value: display(f, state.values[f.key]) }));
}

function reviewStep(form, state) {
  const rows = summary(form, state);
  const lines = ['Please check your details:', ...rows.map((r) => `• ${r.label}: ${r.value}`)];
  if (state.ctx.productName) lines.splice(1, 0, `• Product: ${state.ctx.productName}`);
  lines.push('', `By confirming, you agree that Tritorc may contact you about this enquiry. Privacy policy: ${PRIVACY_URL}`,
    'Type "confirm" to send it, "change email" (or another item) to edit, or "cancel".');
  return {
    body: lines.join('\n'),
    meta: { form: { type: form.id, step: 'review', fields: rows, product: state.ctx.productName || undefined, privacyUrl: PRIVACY_URL, actions: [{ id: 'confirm', label: 'Confirm and send' }, { id: 'cancel', label: 'Cancel' }] } },
  };
}

// ---- what the visitor typed -------------------------------------------------------------------------------------
const WORDS = {
  cancel: /^(cancel|stop|quit|exit|never ?mind|forget it|no thanks)\W*$/i,
  back: /^(back|go back|previous)\W*$/i,
  skip: /^(skip|pass|none|n\/a|no|nothing|-)\W*$/i,
  skipAll: /^(skip (all|the rest|rest)|that'?s all|done|finish|no more)\W*$/i,
  confirm: /^(confirm|yes|yes[, ]+(send|confirm)( it)?|send( it)?|submit|ok(ay)?|correct|looks good|all good)\W*$/i,
  edit: /^(?:change|edit|fix|correct|update)\s+(?:my\s+|the\s+)?(.+?)\W*$/i,
};
// A question for the bot rather than an answer for the form.
const looksLikeQuestion = (s) => /\?\s*$/.test(s) || (/^(what|how|why|when|where|which|can|could|do|does|is|are|will|would)\b/i.test(s) && s.split(/\s+/).length >= 4);

function findField(form, query) {
  const q = query.toLowerCase().replace(/\s+/g, ' ').trim();
  return form.fields.find((f) => f.key.toLowerCase() === q || f.label.toLowerCase() === q)
    || form.fields.find((f) => f.label.toLowerCase().includes(q) || q.includes(f.label.toLowerCase()) || f.key.toLowerCase().includes(q.replace(/ /g, '')));
}

// One step of the conversation. Pure: takes a state and the visitor's words, changes the state, and says what to
// do next: { replies, action } with action 'cancel', 'submit', 'pass' (it was a question for the bot) or none.
function handle(form, state, input, { now = new Date() } = {}) {
  const raw = cleanText(input, 2000);
  const say = (...replies) => ({ replies });
  if (WORDS.cancel.test(raw)) return { replies: [{ body: 'No problem, I have cancelled this enquiry. Is there anything else I can help you with?', meta: { form: { type: form.id, step: 'cancelled' } } }], action: 'cancel' };

  if (state.step === 'review') {
    if (WORDS.confirm.test(raw)) return { replies: [], action: 'submit' };
    const m = WORDS.edit.exec(raw);
    const field = m && findField(form, m[1]);
    if (field) { state.step = 'collecting'; state.editing = field.key; return say(askStep(form, state)); }
    return say({ body: 'Type "confirm" to send this to our team, "change email" (or another item) to edit it, or "cancel".', meta: reviewStep(form, state).meta });
  }

  if (WORDS.back.test(raw)) {
    const answered = form.fields.filter((f) => hasValue(state, f.key) || state.skipped.includes(f.key));
    const last = state.editing ? null : answered[answered.length - 1];
    if (!last) return say(askStep(form, state, { error: 'That is the first question, so there is nothing to go back to.' }));
    delete state.values[last.key];
    state.skipped = state.skipped.filter((k) => k !== last.key);
    return say(askStep(form, state));
  }

  const field = currentField(form, state);
  const optional = !isRequired(field, state);

  if (WORDS.skipAll.test(raw)) {
    if (!optional) return say(askStep(form, state, { error: 'I still need this one before we can finish.' }));
    for (const f of form.fields) if (applies(f, state) && !hasValue(state, f.key) && !isRequired(f, state) && !state.skipped.includes(f.key)) state.skipped.push(f.key);
    state.editing = null;
    return advance(form, state);
  }
  // "yes" or "ok" while a question is open is not an answer to it (and must not become someone's name).
  if (WORDS.confirm.test(raw) && field.type !== 'choice') return say(askStep(form, state, { error: 'Let me first get the rest of your details.' }));
  if (WORDS.skip.test(raw)) {
    if (!optional) return say(askStep(form, state, { error: 'I do need this one to send your enquiry.' }));
    if (!state.skipped.includes(field.key)) state.skipped.push(field.key);
    state.editing = null;
    return advance(form, state);
  }

  // A question is for the bot, not an answer: "what is the delivery time for a 3 inch wrench?" must not become a name.
  if (field.type !== 'longtext' && looksLikeQuestion(raw)) return { replies: [], action: 'pass' };
  const result = field.validate(raw, { now });
  if (!result.ok) return say(askStep(form, state, { error: result.error }));
  state.values[field.key] = result.value;
  state.skipped = state.skipped.filter((k) => k !== field.key);
  state.editing = null;
  return advance(form, state);
}

function advance(form, state) {
  if (nextField(form, state)) return { replies: [askStep(form, state)] };
  state.step = 'review';
  return { replies: [reviewStep(form, state)] };
}

// ---- starting, saving and sending -------------------------------------------------------------------------------
const ACTIVE = ['collecting', 'review'];

async function activeDraft(db, sessionId) {
  return db('chat_form_drafts').where({ session_id: sessionId }).whereIn('status', ACTIVE).orderBy('id', 'desc').first();
}

const saveState = (db, draft, state) =>
  db('chat_form_drafts').where({ id: draft.id }).update({ fields: JSON.stringify(state), status: state.step, updated_at: db.fn.now() });

// Starts a form for a session. Returns { draft, replies, usage }. `prefill` and `extract` fill what is already
// known; every value goes through the same checks as a typed answer.
async function start({ db, session, formType, productName, extract, text, now = new Date() }) {
  const form = FORMS[formType];
  if (!form) throw Object.assign(new Error('Unknown form'), { code: 'unknown_form' });
  const productSlug = session.product_slug || null;
  if (form.needsProduct && !productSlug) throw Object.assign(new Error('That form needs a product page'), { code: 'no_product' });

  await db('chat_form_drafts').where({ session_id: session.id }).whereIn('status', ACTIVE).update({ status: 'abandoned', updated_at: db.fn.now() });

  const state = fresh({ productSlug, productName: productName || (productSlug ? humanise(productSlug) : null) });
  const known = { fullName: session.visitor_name, email: session.visitor_email, phone: session.visitor_phone, company: session.visitor_company };
  let usage = { input: 0, output: 0 };
  if (extract && text) {
    try {
      const got = await extract({ formType, text, fields: form.fields.map((f) => ({ key: f.key, label: f.label, type: f.type, options: f.options && f.options.map((o) => o.value) })) });
      Object.assign(known, got.values || {});
      usage = got.usage || usage;
    } catch { /* pre-filling is a convenience: ignore a failure */ }
  }
  for (const field of form.fields) {
    const value = known[field.key];
    if (value == null || value === '') continue;
    const r = field.validate(String(value), { now });
    if (r.ok) state.values[field.key] = r.value;
  }

  const first = nextField(form, state);
  const replies = first ? [askStep(form, state, { first: true })] : [reviewStep(form, state)];
  if (!first) state.step = 'review';
  const [draft] = await db('chat_form_drafts').insert({ session_id: session.id, form_type: formType, fields: JSON.stringify(state), status: state.step }).returning('*');
  return { draft, replies, usage };
}

const humanise = (slug) => String(slug).replace(/-/g, ' ').replace(/\b\p{L}/gu, (c) => c.toUpperCase());

// The visitor typed something while a form is open. Returns { replies } or { pass: true, reprompt } when the
// words were a question for the bot (the caller answers it, then shows the reprompt).
async function handleMessage({ db, session, draft, text, now = new Date(), ...deps }) {
  const form = FORMS[draft.form_type];
  const state = readState(draft);
  const out = handle(form, state, text, { now });
  if (out.action === 'pass') return { pass: true, reprompt: askStep(form, state, { reprompt: true }) };
  if (out.action === 'cancel') {
    await db('chat_form_drafts').where({ id: draft.id }).update({ status: 'abandoned', updated_at: db.fn.now() });
    return { replies: out.replies };
  }
  await saveState(db, draft, state);
  if (out.action === 'submit') return submit({ db, session, draft: { ...draft, fields: state }, now, ...deps });
  return { replies: out.replies };
}

// What the chat widget shows again when someone reopens the chat in the middle of a form.
function currentPrompt(draft) {
  const form = FORMS[draft.form_type];
  const state = readState(draft);
  return state.step === 'review' ? reviewStep(form, state) : askStep(form, state);
}

const SIGNATURE = (session) =>
  `\n\n— Sent through the website chat (chat #${session.id})${session.page_url ? `, from ${String(session.page_url).slice(0, 200)}` : ''}.`;

const NOT_GIVEN = 'Not provided';
function rowFor(form, state, session) {
  const v = state.values;
  const base = {
    full_name: v.fullName, email: v.email, phone: v.phone || NOT_GIVEN, company: v.company || NOT_GIVEN, // the website's tables require both: a visitor who did not give them still gets saved
    message: `${v.message}${SIGNATURE(session)}`, preferred_contact_method: v.preferredContactMethod || 'email',
    subscribe_newsletter: false, source: 'chatbot', chat_session_id: session.id,
  };
  if (form.id === 'product') {
    return { ...base, product_name: state.ctx.productName, product_slug: state.ctx.productSlug, subject: `Enquiry about ${state.ctx.productName}` };
  }
  if (form.id === 'callback') {
    return {
      ...base, subject: 'Call-back request from the website chat', location: 'Not Specified',
      message: `${v.message}${v.callbackTime ? `\n\nBest time to reach me: ${v.callbackTime}` : ''}${SIGNATURE(session)}`,
      product_name: state.ctx.productName || null, product_slug: state.ctx.productSlug || null,
    };
  }
  return {
    ...base, subject: 'Website chat enquiry', location: v.location || 'Not Specified',
    project_status: v.projectStatus || null, quotation_deadline: v.quotationDeadline || null,
    product_name: state.ctx.productName || null, product_slug: state.ctx.productSlug || null,
  };
}

// Saves the enquiry, once. Two quick Confirm taps cannot save it twice: only the request that moves the draft
// from "review" to "submitting" goes on. If saving fails the draft goes back to "review" with everything kept.
async function submit({ db, session, draft, sendMail, log = console, notifyTo = process.env.CHAT_LEAD_NOTIFY_TO, now = new Date() }) {
  const form = FORMS[draft.form_type];
  const state = readState(draft);
  const claimed = await db('chat_form_drafts').where({ id: draft.id, status: 'review' }).update({ status: 'submitting' });
  if (!claimed) {
    const current = await db('chat_form_drafts').where({ id: draft.id }).first();
    if (current && current.status === 'submitted') return { replies: [{ body: `Your enquiry was already sent. Reference: ${current.submitted_ref}.`, meta: { form: { type: form.id, step: 'done', ref: current.submitted_ref } } }] };
    return { replies: [] };
  }
  let ref;
  try {
    const rows = await db(form.table).insert(rowFor(form, state, session)).returning('id');
    const first = rows[0];
    ref = `${form.ref}${typeof first === 'object' && first !== null ? first.id : first}`;
  } catch (err) {
    log.error('chat form: could not save the enquiry:', err.message);
    await db('chat_form_drafts').where({ id: draft.id }).update({ status: 'review', updated_at: db.fn.now() });
    return { replies: [{ body: 'Sorry, I could not send your enquiry just now. Your details are still here: type "confirm" to try again, or use the contact form at /contact-us.', meta: { form: { type: form.id, step: 'error' } } }] };
  }
  await db('chat_form_drafts').where({ id: draft.id }).update({ status: 'submitted', submitted_ref: ref, updated_at: db.fn.now() });
  if (form.id === 'callback') {
    // The agents' portal lists call-backs from the handoff row, so a person can tick them off.
    await db('chat_handoffs').where({ session_id: session.id, status: 'callback' }).update({ callback: JSON.stringify({ ref, name: state.values.fullName, email: state.values.email, phone: state.values.phone || null, prefers: state.values.preferredContactMethod, time: state.values.callbackTime || null, message: state.values.message }) });
  }
  await db('chat_sessions').where({ id: session.id }).update({
    visitor_name: state.values.fullName, visitor_email: state.values.email, visitor_phone: state.values.phone || session.visitor_phone || null, visitor_company: state.values.company || session.visitor_company || null, lead_ref: ref, consent_at: now,
  });

  const v = state.values;
  let mailed = false;
  if (sendMail) {
    await sendMail({
      to: v.email, subject: `We received your enquiry (${ref})`,
      text: `Hello ${v.fullName},\n\nThank you for contacting Tritorc. We have received your enquiry and our team will get back to you${v.preferredContactMethod === 'phone' ? ' by phone' : ' by email'}.\n\nYour reference: ${ref}\n\nYour message:\n${v.message}\n\nTritorc`,
    }).then(() => { mailed = true; }, (err) => log.error('chat form: confirmation email failed:', err.message));
    if (notifyTo) {
      await sendMail({
        to: notifyTo, subject: `New chat enquiry ${ref}: ${v.fullName}`,
        text: [`${form.id === 'product' ? `Product: ${state.ctx.productName}\n` : ''}Name: ${v.fullName}`, `Email: ${v.email}`, `Phone: ${v.phone || '-'}`, `Company: ${v.company || '-'}`,
          `Location: ${v.location || '-'}`, `Prefers: ${v.preferredContactMethod}`, `Project stage: ${v.projectStatus || '-'}`, `Needed by: ${v.quotationDeadline || '-'}`, '', v.message, '', `Chat #${session.id}`].join('\n'),
      }).catch((err) => log.error('chat form: team notification failed:', err.message));
    }
  }
  return {
    submitted: { ref },
    replies: [{ body: `Thank you, ${v.fullName.split(' ')[0]}. Your enquiry has been sent to our team. Your reference is ${ref}${mailed ? `, and a confirmation is on its way to ${v.email}` : ''}. We hope to welcome you to our Tritorc family soon. Is there anything else I can help you with?`, meta: { form: { type: form.id, step: 'done', ref } } }],
  };
}

// ---- a lead the assistant qualified ------------------------------------------------------------------------------
// The visitor gave their name, email and consent when the chat started, so a qualified enquiry needs no form: the
// assistant describes the need, and this saves it exactly where the website's own forms save theirs, once per
// chat, then emails the visitor a receipt and the sales team a note. Returns { ref } or { existing: ref }.
const INTENTS = ['quote_request', 'purchase_intent', 'project'];
const INTENT_LABEL = { quote_request: 'asked for a quotation', purchase_intent: 'wants to buy', project: 'has a project that needs our tools or services' };

// `by` is set when a person on the team created the lead from the chat (their name); `confirmVisitor` false skips the
// receipt to the visitor (when they never agreed to be contacted).
async function createLead({ db, session, summary, intent, sendMail, log = console, notifyTo = process.env.CHAT_LEAD_NOTIFY_TO, by = null, confirmVisitor = true }) {
  if (!session.visitor_email || !session.visitor_name || !session.consent_at) return { error: 'no_details' };
  const text = cleanText(summary, 1500);
  if (text.length < 10) return { error: 'no_summary' };
  let already;
  try {
    already = session.lead_ref
      || (await db('contact_submissions').where({ chat_session_id: session.id }).first('id'))
      || (await db('product_contact_submissions').where({ chat_session_id: session.id }).first('id'));
  } catch (err) {
    log.error('chat lead: could not check for an earlier lead:', err.message);
    return { error: 'save_failed' }; // the visitor is told, not left with silence
  }
  if (already) return { existing: session.lead_ref || true };

  const why = INTENT_LABEL[intent] || INTENT_LABEL.quote_request;
  const product = session.product_slug ? humanise(session.product_slug) : null;
  const form = session.product_slug ? FORMS.product : FORMS.contact;
  const state = fresh({ productSlug: session.product_slug || null, productName: product });
  state.values = { fullName: session.visitor_name, email: session.visitor_email, phone: session.visitor_phone || undefined, company: session.visitor_company || undefined, message: `${text}\n\n${by ? `Created by ${by} from the website chat` : 'Qualified by the chat assistant'}: the visitor ${why}.`, preferredContactMethod: 'email' };
  const row = rowFor(form, state, session);
  if (form.id === 'contact') { row.location = session.country || 'Not Specified'; row.subject = by ? 'Lead created from the website chat' : 'Qualified lead from the website chat'; }
  let ref;
  try {
    const rows = await db(form.table).insert(row).returning('id');
    const first = rows[0];
    ref = `${form.ref}${typeof first === 'object' && first !== null ? first.id : first}`;
  } catch (err) {
    log.error('chat lead: could not save the lead:', err.message);
    return { error: 'save_failed' };
  }
  await db('chat_sessions').where({ id: session.id }).update({ lead_ref: ref });
  if (sendMail) {
    if (confirmVisitor) await sendMail({
      to: session.visitor_email, subject: `We received your enquiry (${ref})`,
      text: `Hello ${session.visitor_name},\n\nThank you for contacting Tritorc. We have received your enquiry and our team will get back to you by email.\n\nYour reference: ${ref}\n\nWhat we noted:\n${text}\n\nTritorc`,
    }).catch((err) => log.error('chat lead: confirmation email failed:', err.message));
    if (notifyTo) {
      await sendMail({
        to: notifyTo, subject: `Qualified chat lead ${ref}: ${session.visitor_name}`,
        text: [`${product ? `Product: ${product}\n` : ''}Name: ${session.visitor_name}`, `Email: ${session.visitor_email}`, `Phone: ${session.visitor_phone || '-'}`, `Company: ${session.visitor_company || '-'}`,
          `Country: ${session.country || '-'}`, `Why qualified: the visitor ${why}.`, '', text, '', `Chat #${session.id}`].join('\n'),
      }).catch((err) => log.error('chat lead: team notification failed:', err.message));
    }
  }
  return { ref };
}

module.exports = {
  createLead, INTENTS,
  FORMS, validators, date, choice, handle, readState, fresh, nextField, askStep, reviewStep, rowFor, currentPrompt,
  activeDraft, start, handleMessage, submit, PRIVACY_URL, looksLikeQuestion,
};
