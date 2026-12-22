// Company facts for the assistant, drafted from Tritorc's own published catalogues (Company Profile, Overview of the
// Manufacturing Facility, Bolting & Machining and Tube Tool catalogues) and from how the Zendesk agents answered real
// visitors. Each entry says where it comes from in `source` (not stored). Review before loading into a live database:
// what the assistant says to visitors is decided here. Load with: node scripts/chatSeedKnowledge.js
const HQ = 'Tritorc Equipments Pvt. Ltd., Kripam House, Plot No. A-158, Road No. 25, Wagle Industrial Estate, Thane - 400 604, India';
const COUNTRIES = 'Germany, the Netherlands, France, Italy, Turkiye, Kazakhstan, Turkmenistan, Uzbekistan, Azerbaijan, Russia, Iraq, Kuwait, Oman, the UAE, Saudi Arabia (KSA), Qatar, Egypt, Morocco, Algeria, Senegal, Nigeria, Uganda, Tanzania, Angola, Mozambique, South Africa, India, Singapore, Thailand, the Philippines, Australia, Canada, the USA, Colombia and Peru';
const JOBS = 'Open roles and how to apply are on the Tritorc careers page. Have your updated CV, experience letters, qualifications and identification documents ready when you apply.';

module.exports = [
  { kind: 'article', title: 'About Tritorc', category: 'Company', url: '/about-us', source: 'Company Profile, page 1',
    body: 'Tritorc Equipments was founded in 1989. It is a manufacturer and service provider of industrial MRO (maintenance, repair and overhaul) equipment, specialising in precision engineering for critical infrastructure and industrial operations, for sectors such as energy, oil and gas, manufacturing and construction. Its products include hydraulic torque wrenches, hydraulic bolt tensioners, pipe cutting and bevelling machines, tube tools and on-site machining; its services include on-site machining, hot tapping, pipe freezing, leak sealing, calibration and waterjet cutting.' },
  { kind: 'faq', question: 'Where is your head office?', category: 'Company', url: '/contact-us', source: 'Overview of the Manufacturing Facility, footer; Bolting catalogue',
    body: `Our head office is ${HQ}. You can reach us on 022 - 4126 6025 or at enquiry@tritorc.com.` },
  { kind: 'faq', question: 'Where is your office located?', category: 'Company', url: '/contact-us', source: 'as above; Zendesk agents also answered "office in Thane"',
    body: `Our head office is in Thane, India: ${HQ}. We also have offices in the USA (Pasadena, Texas), the UAE (Sharjah) and Qatar (Doha), and branches and distributors in many other countries.` },
  { kind: 'faq', question: 'Where is your factory?', category: 'Company', url: '/contact-us', source: 'Overview of the Manufacturing Facility, page 2; Zendesk agents answered "factory in Pune"',
    body: 'Our manufacturing facility is in Pune, India. It covers nearly 17,000 sq ft and brings manufacturing and assembly under one roof, with quality inspection to ISO standards, including hardness, chemical, ultrasonic and magnetic particle testing.' },
  { kind: 'article', title: 'Tritorc offices', category: 'Company', url: '/contact-us', source: 'Bolting & Machining and Tube Tool catalogues, Company Profile',
    body: `India (head office): ${HQ}. Tel 022 - 4126 6025, enquiry@tritorc.com.\nUSA: Tritorc Inc., 5041 Spencer Highway, Suite #302, Pasadena, Texas - 77505. Tel +1 (832) 831-4342.\nUAE: Tritorc FZC, P6 - 081, Saif Zone, P.O. Box 513586, Sharjah. Tel +971 65529407.\nQatar: Tritorc Qatar, c/o TRAGS Trading & Agency Services Limited Company W.L.L., P.O. Box 1884, 2nd Floor, Al Manara Building, B-Ring Road, Doha, Qatar.` },
  { kind: 'article', title: 'Where Tritorc has a presence', category: 'Company', url: '/our-distributors', source: 'Company Profile, page 6 ("Our Presence", branches and distributors)',
    body: `Tritorc has a presence through branches and distributors in: ${COUNTRIES}.\nTo be put in touch with the Tritorc branch or distributor for a country, send an enquiry through the contact page and the team will connect you.` },
  { kind: 'faq', question: 'Do you have an agent or distributor in my country?', category: 'Company', url: '/our-distributors', source: 'Company Profile, page 6; Zendesk agents answered with agents in the Philippines, the UAE and Iraq',
    body: `Tritorc has branches and distributors in: ${COUNTRIES}. If your country is on the list, our team can put you in touch with the local branch or distributor. Give us your details and the country and they will contact you.` },
  { kind: 'faq', question: 'Do you have an agent in the Philippines?', category: 'Company', url: '/our-distributors', source: 'Company Profile, page 6; Zendesk agent answered yes',
    body: 'Yes, Tritorc has a presence in the Philippines through a branch or distributor. Give us your details and the team will put you in touch with them.' },
  { kind: 'faq', question: 'Do you have an agent in Iraq or the UAE?', category: 'Company', url: '/our-distributors', source: 'Company Profile, page 6; Zendesk agents answered yes for both',
    body: 'Yes, Tritorc has a presence in Iraq and in the UAE. Give us your details and the team will put you in touch with the local contact.' },
  { kind: 'faq', question: 'What is your contact number?', category: 'Company', url: '/contact-us', source: 'Overview of the Manufacturing Facility, footer',
    body: 'You can call us on 022 - 4126 6025 (head office, India) or write to enquiry@tritorc.com. If you would like us to call you, I can take your details and pass them to the team.' },
  { kind: 'faq', question: 'How can I contact Tritorc by email?', category: 'Company', url: '/contact-us', source: 'Overview of the Manufacturing Facility, footer',
    body: 'Write to enquiry@tritorc.com, or I can take your details and requirement now and pass them to our sales team.' },
  { kind: 'faq', question: 'How do I apply for a job at Tritorc?', category: 'Careers', url: '/careers/jobs', source: 'Zendesk agents sent the same reply to every job seeker; the careers page is in the website',
    body: JOBS },
  { kind: 'faq', question: 'Is there any job opening or vacancy at Tritorc?', category: 'Careers', url: '/careers/jobs', source: 'as above',
    body: JOBS },
  { kind: 'faq', question: 'I want to work in your company. How can I join Tritorc and send my CV?', category: 'Careers', url: '/careers/jobs', source: 'as above; Zendesk: "I want to work your company"',
    body: JOBS },
  { kind: 'faq', question: 'How can I order spare parts for a Tritorc tool?', category: 'Service', url: '/contact-us', source: 'Drafted from how a Zendesk agent handled a spare parts request',
    body: 'Tell us the part you need, the tool model and its serial number (for example the piston assembly of a hydraulic torque wrench). I can pass these with your details to the team, who will coordinate the spare parts with you.' },
  { kind: 'faq', question: 'Can you send me a catalogue or a data sheet?', category: 'Sales', url: '/contact-us', source: 'Drafted from Zendesk agents: "we will forward you our catalog"',
    body: 'Our team sends catalogues and data sheets. Tell me which products you are interested in and give me your details, and I will pass the request to them.' },
  { kind: 'guidance', title: 'Job seekers', category: 'Careers', source: 'Zendesk: about 1 in 7 chats',
    body: 'People asking about jobs, vacancies or applying are job seekers, not customers. Point them to the careers page, never create a sales lead for them, and do not promise a job, a salary or an interview.' },
  { kind: 'guidance', title: 'Figures the assistant must not work out', category: 'Technical', source: 'Zendesk: agents quoted cutting times and a pump pressure',
    body: 'Never state a cutting time, a cycle time, a required torque or a pump pressure yourself: they depend on the material, tool, bolt and lubrication. For torque and pressure send the visitor to the bolt torquing calculator; for anything else say Tritorc\'s engineers will confirm it.' },
  { kind: 'guidance', title: 'Contact details you may give', category: 'Company', source: 'published in the catalogues',
    body: 'You may give the head office address, the phone number and enquiry@tritorc.com. Do not give any other phone number, WhatsApp number or personal email address. When a visitor wants to be called or messaged on WhatsApp, offer to take their details for the team.' },
];
