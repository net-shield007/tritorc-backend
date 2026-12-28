require('dotenv').config();
const express = require('express');
const cors = require('cors');
const bodyParser = require("body-parser");
const logger = require('./middleware/logger');
const errorHandler = require('./middleware/errorHandler');
const knexConfig = require('./knexfile').development;
const knex = require('knex')(knexConfig);

// Fail at startup, not on the first login, if the JWT secret is missing.
require('./utils/jwtSecret').getJwtSecret();

const app = express();
const PORT = process.env.PORT || 4000;

// Behind App Runner / Cloudflare: lets req.ip and forwarded headers reflect the real client.
app.set('trust proxy', true);

// Middleware
app.use(cors());
// Public calculator lead form: mounted before the 100 MB body parser so it can enforce its own small limit.
app.use('/api/lead', logger, require('./routes/lead')());
// Key to the encrypted 3D models of the flange viewer, for visitors who gave their details.
app.use('/api/viewer-key', logger, require('./routes/viewerKey')());
// Website questionnaires (answers plus attached drawings): own 25 MB limit, also before the global parser.
app.use('/api/questionnaire', logger, require('./routes/questionnaire')());
// Packaging page: quote requests and its catalogue (stickers are pictures, so it has its own body limits).
app.use('/api/packaging', logger, require('./routes/packaging')());
// Calculator settings: the live settings and pictures the website reads, and the staff editing endpoints.
const calculatorRouters = require('./routes/calculatorSettings')();
app.use('/api/config', logger, calculatorRouters.config);
app.use('/api/image', logger, calculatorRouters.image);
app.use('/api/admin', logger, calculatorRouters.admin);

// Careers portal: public site and candidate area, and the HR area. Own body limits (a CV travels as base64).
app.use('/api/careers', logger, require('./routes/careers')());
app.use('/api/hr', logger, require('./routes/hrCareers')());

// Website chat (visitors). Off unless CHAT_ENABLED=true. Realtime goes through Postgres LISTEN/NOTIFY so any
// instance can reach any visitor's stream; the listener keeps its own connection outside the pool.
if (process.env.CHAT_ENABLED === 'true') {
  const chatBus = require('./utils/chatBus').createPgBus({ db: knex, connection: knexConfig.connection });
  const kb = require('./utils/chatSearch').createKnowledgeBase({ db: knex });
  // The real bot needs an Anthropic key and a CMS to read; without a key the placeholder answers.
  let bot;
  let extractFields; // pre-fills the enquiry form from what the visitor already wrote; optional
  if (process.env.ANTHROPIC_API_KEY) {
    const Anthropic = require('@anthropic-ai/sdk');
    const client = new Anthropic();
    bot = require('./utils/chatBot').createClaudeBot({ client, kb, db: knex, model: process.env.CHAT_MODEL || undefined });
    extractFields = require('./utils/chatExtract').createExtractor({ client, model: process.env.CHAT_MODEL || undefined });
  } else if (process.env.CHAT_SCRIPTED_BOT === 'yes' && process.env.NODE_ENV !== 'production') {
    bot = require('./utils/chatScriptedBot').createScriptedBot({ kb }); // local testing only: keyword replies, no model, no cost
    console.warn('CHAT_SCRIPTED_BOT=yes: the chat uses the scripted test bot, not the model.');
  } else {
    console.warn('CHAT_ENABLED but ANTHROPIC_API_KEY is not set: the chat bot will use its placeholder answer.');
  }
  const locales = (process.env.CHAT_KB_LOCALES || 'en').split(',').map((s) => s.trim()).filter(Boolean);
  const reindex = () => require('./utils/chatIndexer').reindex({ db: knex, locales });
  app.use('/api/chat', logger, require('./routes/chat')({ db: knex, bus: chatBus, bot, reindex, extractFields }));
  // The agents' side: login, queue, replies. Its own tokens, its own table of logins.
  app.use('/api/chat-admin', logger, require('./routes/chatAdmin')({ db: knex, bus: chatBus, kb }));
}

app.use(bodyParser.json({ limit: '100mb' }));
app.use(bodyParser.urlencoded({ limit: '100mb', extended: true }));
app.use(logger);

// Routes
app.get('/', (req, res) => res.send('Welcome To Tritorc'));
app.use('/api/auth', require('./routes/auth'));
app.use('/api/distribution', require('./routes/distribution'));
app.use('/api/contact', require('./routes/contact'));
app.use('/api/product', require('./routes/product'));
app.use('/api/ppc', require('./routes/ppc'));
// Read-only leads feed for the marketing terminal; a machine key, not a user login.
app.use('/api/marketing', require('./routes/marketing'));
app.use('/api/visit', require('./routes/visit'));
app.use('/api/dashboard', require('./routes/dashboard'));
app.use('/api/blog', require('./routes/blog'));

// Error handler (last)
app.use(errorHandler);

// Prevent server from exiting unexpectedly
process.on('uncaughtException', err => {
  console.error('Uncaught Exception:', err);
  process.exit(1);
});
process.on('unhandledRejection', reason => {
  console.error('Unhandled Rejection:', reason);
  process.exit(1);
});

// Check DB connection before starting server
(async () => {
  try {
    await knex.raw('SELECT 1+1 AS result'); // simple query to verify DB connection
    console.log('✅ Database connection successful');

    app.listen(PORT, () => {
      console.log(`Server listening on port ${PORT}`);
    });
  } catch (err) {
    console.error('❌ Database connection failed:', err.message);
    process.exit(1); // stop process if DB is not connected
  }
})();
