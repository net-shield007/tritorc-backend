// Pages that are not in the CMS but that the bot should be able to point to. Copied from the website's tool
// cards (tritorc-website/lib/tools.ts); keep the two in step when a tool is added or renamed. Only statements the
// website itself makes belong here.
const STATIC_PAGES = [
  { type: 'tool', url: '/tools/bolt-torquing-calculator', title: 'Bolt torquing calculator', body: 'Torque, tool and pump pressure for every pass when tightening flange studs with hydraulic torque wrenches.' },
  { type: 'tool', url: '/tools/bolt-tensioning-calculator', title: 'Bolt tensioning calculator', body: 'Tensioner, pump pressure and stud groups for every pass when tensioning flange studs.' },
  { type: 'tool', url: '/tools/tube-expander-selector', title: 'Tube expansion calculator and expander selector', body: 'Check the wall reduction of a rolled tube joint and find the right expander for your tube.' },
  { type: 'tool', url: '/tools/engineering-reference-tool', title: 'Engineering reference tool', body: 'Unit conversions, nut and bolt sizes, formulas, checklists and flange tables in one combined report.' },
  { type: 'page', url: '/applications', title: '3D equipment finder (applications)', body: 'Pick your equipment in 3D, see where Tritorc tools fit and which tools suit the job: wells and rigs, aerospace and defence, heat exchangers, flanges and more. Use it to check that a tool fits before you ask for a quotation.' },
  { type: 'tool', url: '/tools/flange-viewer', title: '3D flange viewer and data sheet', body: 'Open a CAD model of your flange, measure bolts, nuts and clearances in 3D, and record them in an application data sheet.' },
  { type: 'tool', url: '/tools/hot-tap-questionnaire', title: 'Hot tap questionnaire', body: 'Tell us about your line, valve and tapping requirements so we can recommend the right hot tapping setup.' },
  { type: 'tool', url: '/tools/pipe-freezing-questionnaire', title: 'Pipe freezing questionnaire', body: 'Share your pipe, fluid and isolation details for a pipe freezing job.' },
  { type: 'tool', url: '/tools/pipe-cutting-beveling-form', title: 'Pipe cutting and beveling machine form', body: 'Give us your pipe size, material, air supply and the space around the pipe so we can recommend and quote the right portable machine.' },
  { type: 'page', url: '/contact-us', title: 'Contact Tritorc', body: 'Contact page: send an enquiry to the Tritorc team, ask for a quotation or ask a question about products and services.' },
  { type: 'page', url: '/our-distributors', title: 'Our distributors', body: 'Distributor page: information for companies that want to distribute Tritorc products, with an application form.' },
  { type: 'page', url: '/careers/jobs', title: 'Careers at Tritorc', body: 'Open roles at Tritorc and how to apply.' },
];

// Paths the bot may always link to, besides what a search returned.
const ALWAYS_LINKABLE = ['/contact-us', '/applications', '/tools/flange-viewer', '/tools/bolt-torquing-calculator', '/tools/bolt-tensioning-calculator', '/tools/tube-expander-selector'];

module.exports = { STATIC_PAGES, ALWAYS_LINKABLE };
