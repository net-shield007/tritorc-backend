// The bot's brain. Phase 1 ships a placeholder so the whole pipeline (message in, streamed reply out) can be
// built and tested before the real model and the knowledge search arrive.
//
// A bot is an async function:
//   bot({ session, text, history, onToken }) -> { text, usage?: { input, output }, sources?: [{ title, url }] }
// It calls onToken(chunk) as text is produced and returns the whole reply when done.

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function placeholderBot({ onToken }) {
  const reply = 'Thanks for your message. Our assistant is still being set up, so for now please use the contact form, or ask to talk to a person.';
  for (const word of reply.split(/(?<=\s)/)) {
    onToken(word);
    await sleep(15);
  }
  return { text: reply, usage: { input: 0, output: 0 } };
}

const CAPPED_REPLY = 'Our assistant is taking a break right now. Please leave your details through the contact form and our team will get back to you, or ask to talk to a person.';
const SESSION_CAPPED_REPLY = 'This chat has reached its length limit. Please start a new chat, or leave your details through the contact form and our team will get back to you.';

module.exports = { placeholderBot, CAPPED_REPLY, SESSION_CAPPED_REPLY };
