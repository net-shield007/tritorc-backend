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

## Content to write (the team must supply the facts; none of it is in the repository)
1. **Job applications** (question and answer): how to apply and where to send a CV. The careers page `/careers/jobs`
   is already known to the assistant.
2. **Office and factory locations.**
3. **Agents and distributors by country** (the agents' own replies mention agents in several countries).
4. **Company contact details** (e-mail, phone, WhatsApp) and whether the assistant may give them out.
5. **Minimum order policy** (an agent mentioned a minimum order quantity for some tools).
6. **Spare parts and service**: who to contact, what the team needs (model and serial number).
7. **Data sheets, catalogues and CAD (STEP) files**: what can be shared and how.
8. **Guidance** (always in front of the assistant): never state cutting times, torque values or pump pressures; send
   those to the calculators or an engineer; job seekers are not sales leads.

## Things the agents said that the assistant must NOT repeat unless the team confirms them
A cutting time estimate for a pipe cutting machine, and a pump pressure worked out for a torque value. These came from
individual agents and depend on material, tool and lubrication.

## The quote form the agents used
Name, e-mail, contact number, company, location and the technical requirement; for torque work also nut across flat,
bolt or stud size, minimum and maximum torque. The assistant's enquiry form asks for the same kind of details.
