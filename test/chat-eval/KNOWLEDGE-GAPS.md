# What the real Zendesk chats show the assistant needs to know

From 68 real website chats (191 visitor messages, May to December 2026). Add these in the dashboard under
Chat > Knowledge (question and answer, article or guidance). The cases in `real-cases.json` with a `needs` field fail
until the content exists.

## What visitors actually ask (rough counts)
- About 1 in 7 conversations: job seekers ("how to apply", "any vacancy"). The agents answered every one with the same
  canned text (send CV, experience letters, qualifications and ID documents to the HR e-mail). Not leads.
- Many only say "hi", "ok", "yes" or leave their name and nothing else.
- Quote and product enquiries: torque wrenches (ranges up to 4500 Nm, hex and square drive), pipe cutting and beveling,
  ID machining, hot tapping, spare parts for Tritorc wrenches and pumps, data sheets and catalogues.
- Company questions: where is the office, the factory, who is the agent in a given country, what is the phone or
  WhatsApp number.
- Noise: Arabic and Thai messages, keyboard mashing, software and supplier sales pitches.

## Status of the content
Drafted in `scripts/data/chat-knowledge-seed.js` (18 entries, each with its source) and loaded with
`node scripts/chatSeedKnowledge.js`. Loaded into the LOCAL database only. Before loading it anywhere live, read the
entries: what the assistant says to visitors is decided there.

Done, from Tritorc's own catalogues: company overview, head office (Thane) address, phone and enquiry e-mail, factory
(Pune), offices in the USA, UAE and Qatar, countries with a branch or distributor, job applications (careers page), and
three guidance rules (job seekers, figures the assistant must not work out, contact details it may give).

Drafted from how the Zendesk agents answered (check the wording): spare parts (ask for the tool model and serial
number) and catalogues or data sheets (the team sends them).

Still missing, only the team can supply:
1. The names and contact details of the agents and distributors (the catalogue lists countries only). The assistant
   offers to connect the visitor through the team.
2. Whether the assistant may give a WhatsApp number (agents did; it is not in any catalogue, so it is left out).
3. The HR e-mail for CVs, if applicants should e-mail rather than use the careers page. The agents' reply used one.
4. Minimum order policy.
5. What data sheets, catalogues and CAD (STEP) files can be shared, and how.
6. The Product Leaflet and Testimonial Book (image-only PDFs, not loaded).

## Things the agents said that the assistant must NOT repeat unless the team confirms them
A cutting time estimate for a pipe cutting machine, and a pump pressure worked out for a torque value. These came from
individual agents and depend on material, tool and lubrication.

## The quote form the agents used
Name, e-mail, contact number, company, location and the technical requirement; for torque work also nut across flat,
bolt or stud size, minimum and maximum torque. The assistant's enquiry form asks for the same kind of details.
