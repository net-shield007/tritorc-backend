// Company facts for the assistant, drafted from Tritorc's own published catalogues (Company Profile, Overview of the
// Manufacturing Facility, Bolting & Machining and Tube Tool catalogues) and from how the Zendesk agents answered real
// visitors. Each entry says where it comes from in `source` (not stored). Review before loading into a live database:
// what the assistant says to visitors is decided here. Load with: node scripts/chatSeedKnowledge.js
const HQ = 'Tritorc Equipments Pvt. Ltd., Kripam House, Plot No. A-158, Road No. 25, Wagle Industrial Estate, Thane - 400 604, India';
const COUNTRIES = 'Germany, the Netherlands, France, Italy, Turkiye, Kazakhstan, Turkmenistan, Uzbekistan, Azerbaijan, Russia, Iraq, Kuwait, Oman, the UAE, Saudi Arabia (KSA), Qatar, Egypt, Morocco, Algeria, Senegal, Nigeria, Uganda, Tanzania, Angola, Mozambique, South Africa, India, Singapore, Thailand, the Philippines, Australia, Canada, the USA, Colombia and Peru';
const JOBS = 'For job enquiries, please send your updated resume, experience letters, qualifications and identification documents to hr@tritorc.com. If they find a requirement for your profile, they will contact you. Open roles are also listed on the Tritorc careers page.';
const CHAT_DOC = 'Chat Formats for Chat Channels (TEPL/MKTW/F/01, rev 0)';

module.exports = [
  { kind: 'article', title: 'About Tritorc', category: 'Company', url: '/about-us', source: 'Company Profile, page 1',
    body: 'Tritorc Equipments was founded in 1989. It is a manufacturer and service provider of industrial MRO (maintenance, repair and overhaul) equipment, specialising in precision engineering for critical infrastructure and industrial operations, for sectors such as energy, oil and gas, manufacturing and construction. Its products include hydraulic torque wrenches, hydraulic bolt tensioners, pipe cutting and bevelling machines, tube tools and on-site machining; its services include on-site machining, hot tapping, pipe freezing, leak sealing, calibration and waterjet cutting.' },
  { kind: 'faq', question: 'Where is your head office?', category: 'Company', url: '/contact-us', source: 'Overview of the Manufacturing Facility, footer; Bolting catalogue',
    body: `Our head office is ${HQ}. You can reach us on 022 - 4126 6025 or at response@tritorc.com.` },
  { kind: 'faq', question: 'Where is your office located?', category: 'Company', url: '/contact-us', source: 'as above; Zendesk agents also answered "office in Thane"',
    body: `Our head office is in Thane, India: ${HQ}. We also have offices in the USA (Pasadena, Texas), the UAE (Sharjah) and Qatar (Doha), and branches and distributors in many other countries.` },
  { kind: 'faq', question: 'Where is your factory?', category: 'Company', url: '/contact-us', source: 'Overview of the Manufacturing Facility, page 2; Zendesk agents answered "factory in Pune"',
    body: 'Our manufacturing facility is in Pune, India. It covers nearly 17,000 sq ft and brings manufacturing and assembly under one roof, with quality inspection to ISO standards, including hardness, chemical, ultrasonic and magnetic particle testing.' },
  { kind: 'article', title: 'Tritorc offices', category: 'Company', url: '/contact-us', source: 'Bolting & Machining and Tube Tool catalogues, Company Profile',
    body: `India (head office): ${HQ}. Tel 022 - 4126 6025, response@tritorc.com.\nUSA: Tritorc Inc., 5041 Spencer Highway, Suite #302, Pasadena, Texas - 77505. Tel +1 (832) 831-4342.\nUAE: Tritorc FZC, P6 - 081, Saif Zone, P.O. Box 513586, Sharjah. Tel +971 65529407.\nQatar: Tritorc Qatar, c/o TRAGS Trading & Agency Services Limited Company W.L.L., P.O. Box 1884, 2nd Floor, Al Manara Building, B-Ring Road, Doha, Qatar.` },
  { kind: 'article', title: 'Where Tritorc has a presence', category: 'Company', url: '/our-distributors', source: 'Company Profile, page 6 ("Our Presence", branches and distributors)',
    body: `Tritorc has a presence through branches and distributors in: ${COUNTRIES}.\nTo be put in touch with the Tritorc branch or distributor for a country, send an enquiry through the contact page and the team will connect you.` },
  { kind: 'faq', question: 'Do you have an agent or distributor in my country?', category: 'Company', url: '/our-distributors', source: 'Company Profile, page 6; Zendesk agents answered with agents in the Philippines, the UAE and Iraq',
    body: `Tritorc has branches and distributors in: ${COUNTRIES}. If your country is on the list, our team can put you in touch with the local branch or distributor. Give us your details and the country and they will contact you.` },
  { kind: 'faq', question: 'Do you have an agent in the Philippines?', category: 'Company', url: '/our-distributors', source: 'Company Profile, page 6; Zendesk agent answered yes',
    body: 'Yes, Tritorc has a presence in the Philippines through a branch or distributor. Give us your details and the team will put you in touch with them.' },
  { kind: 'faq', question: 'Do you have an agent in Iraq or the UAE?', category: 'Company', url: '/our-distributors', source: 'Company Profile, page 6; Zendesk agents answered yes for both',
    body: 'Yes, Tritorc has a presence in Iraq and in the UAE. Give us your details and the team will put you in touch with the local contact.' },
  { kind: 'faq', question: 'What is your contact number?', category: 'Company', url: '/contact-us', source: CHAT_DOC + ', Informative',
    body: 'You can email response@tritorc.com or call or WhatsApp +91 8433708957. Kindly share your details and requirement and we will get back to you soon. Our head office phone is 022 - 4126 6025.' },
  { kind: 'faq', question: 'How can I contact Tritorc by email?', category: 'Company', url: '/contact-us', source: CHAT_DOC + ', Informative',
    body: 'Write to response@tritorc.com with your details and requirement and we will get back to you soon, or I can take them now and pass them to our sales team.' },
  { kind: 'faq', question: 'How do I apply for a job at Tritorc?', category: 'Careers', url: '/careers/jobs', source: CHAT_DOC + ', Job Requirement',
    body: JOBS },
  { kind: 'faq', question: 'Is there any job opening or vacancy at Tritorc?', category: 'Careers', url: '/careers/jobs', source: 'as above',
    body: JOBS },
  { kind: 'faq', question: 'I want to work in your company. How can I join Tritorc and send my CV?', category: 'Careers', url: '/careers/jobs', source: CHAT_DOC + ', Job Requirement',
    body: JOBS },
  { kind: 'faq', question: 'How can I order spare parts for a Tritorc tool?', category: 'Service', url: '/contact-us', source: 'Drafted from how a Zendesk agent handled a spare parts request',
    body: 'Tell us the part you need, the tool model and its serial number (for example the piston assembly of a hydraulic torque wrench). I can pass these with your details to the team, who will coordinate the spare parts with you.' },
  { kind: 'faq', question: 'Can you send me a catalogue or a data sheet?', category: 'Sales', url: '/contact-us', source: 'Drafted from Zendesk agents: "we will forward you our catalog"',
    body: 'Our team sends catalogues and data sheets. Tell me which products you are interested in and give me your details, and I will pass the request to them.' },
  { kind: 'faq', question: 'Can you customize a product for my requirement?', category: 'Sales', url: '/contact-us', source: CHAT_DOC + ', Affirmative',
    body: 'We do provide customization for several customer requirements. Please give us your details so that our engineer can contact you to confirm whether we can provide the customized product you need.' },
  { kind: 'faq', question: 'Can I send you product or service specifications, images or videos by email?', category: 'Sales', url: '/contact-us', source: CHAT_DOC + ', Probing Questions',
    body: 'Yes. Please send the specifications to response@tritorc.com so that we can help you better. You may also send images, photographs or videos of the product or service required.' },
  { kind: 'guidance', title: 'Details to ask for (torque and tensioning)', category: 'Sales', source: CHAT_DOC + ', Probing Questions',
    body: 'For a quotation the team needs: what the visitor needs (product or service), their location and the technical requirement. For services also the time period. Ask one or two questions at a time and skip what you already know. Torque wrenches: nut across flat size, bolt or stud size, minimum and maximum torque, type of drive (hydraulic, pneumatic, electrical, battery, manual), number of bolts. Bolt tensioning: nut across flat size, bolt or stud size, tensioning force required, number of bolts.' },
  { kind: 'guidance', title: 'Details to ask for (cutting, facing, hot tapping, tube tools)', category: 'Sales', source: CHAT_DOC + ', Probing Questions',
    body: 'Pipe cutting and bevelling: pipe diameter, pipe thickness, pipe material. Pipe flange facing: pipe outer diameter, pipe material, type of flange, flange class, design standard, damage on the flange face, gasket type. Hot tapping and line stoppling: pipe diameter in inches, tap size, number of taps, purpose, line pressure and line medium, orientation of the tapping (bottom-up, top-down, angled, horizontal, straight or lateral). Tube tools: tube outer diameter, tube thickness (BWG or mm), tube sheet thickness, tube material, number of tubes. In-situ machining: number of pipes and what must be machined.' },
  { kind: 'guidance', title: 'How to speak', category: 'Style', source: CHAT_DOC + ', Apologetic and Conclusion',
    body: 'Be polite and brief, like the Tritorc support team. If a request is unclear: "Apologies, could you please specify your requirement?" If you cannot answer and are taking the visitor\'s details: "My apologies, let me check with our engineer and ask him to get back to you as soon as possible." When a requirement has been passed on: "We hope to welcome you to our Tritorc family soon." When the question is resolved: "Thank you for your time, we hope to have resolved your query to your satisfaction."' },
  { kind: 'guidance', title: 'Job seekers', category: 'Careers', source: 'Zendesk: about 1 in 7 chats',
    body: 'People asking about jobs, vacancies or applying are job seekers, not customers. Point them to the careers page, never create a sales lead for them, and do not promise a job, a salary or an interview.' },
  { kind: 'guidance', title: 'Figures the assistant must not work out', category: 'Technical', source: 'Zendesk: agents quoted cutting times and a pump pressure',
    body: 'Never state a cutting time, a cycle time, a required torque or a pump pressure yourself: they depend on the material, tool, bolt and lubrication. For torque and pressure send the visitor to the bolt torquing calculator; for anything else say Tritorc\'s engineers will confirm it.' },
  { kind: 'guidance', title: 'Contact details you may give', category: 'Company', source: CHAT_DOC + ', Informative and Job Requirement',
    body: 'You may give: the head office address and phone 022 - 4126 6025; response@tritorc.com for ALL enquiries (the only email address for enquiries; never give any other address for enquiries); +91 8433708957 for calls and WhatsApp; hr@tritorc.com for job applications only. Do not give any other phone number, WhatsApp number or email address. When a visitor wants to be called or messaged on WhatsApp, you may give the WhatsApp number and also offer to take their details for the team.' },
];
